// 各サイトからの収集
//
// - 新着側から、既知の投稿が 1 ページ丸ごと続くまで取得する（差分収集）
// - 初回の全件取得が終わっていなければ、前回の続きのページから最後まで取得する
// - 通信量を抑えるため本文は取らない（本文は詳細を開いたときに source.js が取る）

import * as db from './db.js';
import { clearSnapshot } from './ui/snapshot.js';
import { state, emit, rebuild, rebuildAsync, saveSite, forgetPost, DEFAULT_SITES } from './data.js';
import { wpGet } from './wp.js';
import { videoFileNumbers, videoFileUrl, parseVideoSitemap } from './sitemap.js';
import { siteKind, termIds, listFields } from './site-kinds.js';
import { sleep, decodeEntities } from './util.js';
import { IS_TV, TV_MAX_PAGE } from './tv.js';
import { extractCode, stripCode, groupKey, pickStudio, safeUrl } from './matching.js';

const PER_PAGE = 100;
const PAGE_DELAY_MS = 300;
// 動画サイトマップの収集: 一度に読むファイル数（1 ファイル約 2000 件・2MB）と、保存する投稿の上限
const SITEMAP_FILES = 3;
const SITEMAP_MAX_POSTS = 6000;

export const crawl = { running: false, added: 0, generation: 0 };

// 収集中にサイトの削除や収集データの削除が起きたら、走っている収集を打ち切るための目印
class Aborted extends Error {}
const checkAlive = (site, gen) => {
  if (gen !== crawl.generation || site.removed || !state.sites.includes(site)) throw new Aborted();
};

// 開発用: URL に ?dev を付けると、各サイト 1 ページ目だけ取って全件取得はしない
const DEV = new URLSearchParams(location.search).has('dev');

const termCache = new Map(); // `${siteId}:${termId}` -> name

// 1.12 より前の版の既定のサイト（seededDefaults を持たない端末は、これを登録済みとして扱う）
const LEGACY_DEFAULTS = ['https://gayvidsclub.com/', 'https://poapan.xyz/', 'https://javboys.com/'];

export async function initCrawler() {
  for (const t of await db.getAll('terms')) termCache.set(t.key, t.name);
  // 収集の途中でアプリが終了すると「収集中」の表示が残るので、直しておく
  for (const s of state.sites) if (s.status && /^(収集中|順番待ち)/.test(s.status)) s.status = '中断（次回続きから）';
  // 既定サイトの登録に失敗しても、起動は続ける（次の起動でもう一度試す）
  try { await seedDefaultSites(); } catch (e) { console.warn('既定のサイトを登録できませんでした', e); }
}

// 既定のサイトを登録する。「登録したことのある既定のサイト」を覚えておき、まだのものだけを足す。
// （以前は初回だけだったので、あとから既定に足しても、既に使っている端末には届かなかった）
// 利用者が削除したサイトは、覚えているので戻さない。
// 既定から外したサイト。自動で登録した端末からは、収集データごと削除する
const RETIRED_SITES = ['https://ayorstudios.com/', 'https://bentleyrace.com/', 'https://www.gayporntube.com/'];

async function seedDefaultSites() {
  let seeded = await db.kvGet('seededDefaults', null);
  if (!seeded) {
    // 古い版から上がってきた端末: 初期化済みなら、そのときの既定 3 つは登録したことにする（削除されていても戻さない）
    seeded = (await db.kvGet('initialized', false)) || state.sites.length ? LEGACY_DEFAULTS.slice() : [];
  }
  for (const u of RETIRED_SITES.filter((x) => seeded.includes(x))) {
    const site = state.sites.find((s) => s.url === u);
    if (site) await removeSite(site.id);
    seeded = seeded.filter((x) => x !== u); // 利用者があとで自分で追加した場合は消さない
    await db.kvSet('seededDefaults', seeded);
  }
  const todo = DEFAULT_SITES.filter((u) => !seeded.includes(u));
  if (!todo.length && (await db.kvGet('seededDefaults', null))) return;
  for (const u of todo) {
    if (!state.sites.some((s) => s.url === u)) {
      // 登録に失敗したもの（書き込みエラーなど）は「登録済み」にしない。次の起動でもう一度試す
      try { await addSite(u, { verify: false }); } catch (e) { if (!/登録済み/.test(String(e && e.message))) continue; }
    }
    seeded.push(u);
  }
  await db.kvSet('seededDefaults', seeded);
  await db.kvSet('initialized', true);
}

// タグ・カテゴリ名とサムネイル URL を、投稿 100 件分まとめて引く
async function resolveTerms(site, ids, taxonomy) {
  const missing = [...new Set(ids)].filter((id) => !termCache.has(`${site.id}:${id}`));
  for (let i = 0; i < missing.length; i += 100) {
    const chunk = missing.slice(i, i + 100);
    const { data } = await wpGet(site.url, taxonomy, { per_page: 100, include: chunk.join(','), _fields: 'id,name' });
    const rows = data.map((t) => ({ key: `${site.id}:${t.id}`, name: decodeEntities(t.name) }));
    for (const r of rows) termCache.set(r.key, r.name);
    for (const id of chunk) if (!termCache.has(`${site.id}:${id}`)) termCache.set(`${site.id}:${id}`, '');
    await db.putAll('terms', rows);
  }
}

async function resolveMedia(site, ids) {
  const map = {};
  const uniq = [...new Set(ids.filter(Boolean))];
  for (let i = 0; i < uniq.length; i += 100) {
    const { data } = await wpGet(site.url, 'media', { per_page: 100, include: uniq.slice(i, i + 100).join(','), _fields: 'id,source_url' });
    for (const m of data) map[m.id] = m.source_url;
  }
  return map;
}

// 投稿のタグの持ち方の版（2: 品番だけのタグも残す）。これより古い投稿は repairCodes でタグを取り直す
const TERMS_VERSION = 2;

// WordPress の投稿 1 件から、タイトル・品番・タグなど収集で決まる項目を作る（toPosts と repairCodes で共通）
function postFields(site, key, p) {
  const title = decodeEntities(p.title && p.title.rendered);
  const ids = termIds(site, p);
  const tags = ids.tags.map((id) => termCache.get(`${site.id}:${id}`)).filter(Boolean);
  const cats = ids.cats.map((id) => termCache.get(`${site.id}:${id}`)).filter(Boolean);
  const code = extractCode(title, tags);
  const clean = stripCode(title, code);
  return {
    title: clean,
    // スタジオは仮の値（一覧ではタグ・カテゴリから選び直す: data.js の rebuild）
    code, group: groupKey(code, clean, key), studio: pickStudio(tags, cats),
    // 品番だけのタグも残す（別の番号での統合と検索に使う。表示では除く）
    tags: [...new Set([...cats, ...tags])],
    termsV: TERMS_VERSION,
  };
}

const sameValue = (x, y) => x === y
  || (Array.isArray(x) && Array.isArray(y) && x.length === y.length && x.every((v, i) => v === y[i]));
const samePost = (a, b) => Object.keys(b).every((key) => sameValue(a[key], b[key]));

async function toPosts(site, raw, { backfill }) {
  const [media] = await Promise.all([
    resolveMedia(site, raw.map((p) => p.featured_media)),
    resolveTerms(site, raw.flatMap((p) => termIds(site, p).tags), siteKind(site).tagTax),
    resolveTerms(site, raw.flatMap((p) => termIds(site, p).cats), siteKind(site).catTax),
  ]);
  return raw.map((p) => {
    const key = `${site.id}:${p.id}`;
    const prev = state.posts.get(key) || {};
    return {
      ...prev, // 詳細を開いたときに取った本文由来の情報（embeds など）を残す
      key, siteId: site.id, postId: p.id, link: safeUrl(p.link, site.url) || '', date: p.date,
      thumb: media[p.featured_media] || prev.thumb || null,
      // 新着表示用。初回の全件取得で入った分は 0（NEW にしない）
      seenAt: prev.key ? prev.seenAt || 0 : backfill ? 0 : Date.now(),
      ...postFields(site, key, p),
    };
  });
}

let rebuildTimer;
function scheduleRebuild() {
  if (rebuildTimer) return;
  // 収集中の作り直しは重いので、間隔をあけてまとめて行う
  // 初回の全件取得中は件数が一気に増え、全件の作り直し（iPhone で 1 秒前後）が頻繁だとスクロールが引っかかるので間隔を広げる
  const backfilling = state.sites.some((s) => s.enabled && !s.backfillDone);
  rebuildTimer = setTimeout(() => { rebuildTimer = null; rebuildAsync().then((ok) => { if (ok) emit('data'); }); }, backfilling ? 15000 : 8000);
}

async function crawlPages(site, start, { stopWhenKnown, track, maxPage = Infinity, gen }) {
  let page = start, total = start;
  while (page <= Math.min(total, maxPage)) {
    site.status = `収集中 ${page}/${total} ページ`;
    // 全件取得の進み具合（差分パスで 1 ページ目に戻っても、バナーの % が跳ねないよう大きいほうを使う）
    // テレビは新しい側の TV_MAX_PAGE ページまでしか取らないので、% の分母もそこまでにする
    site.progress = { page: Math.max(page, site.backfillDone ? 0 : site.backfillPage || 0), total: IS_TV ? Math.min(total, maxPage) : total };
    emit('progress');
    const { data, totalPages } = await wpGet(site.url, siteKind(site).type, {
      per_page: PER_PAGE, page, _fields: listFields(site),
    });
    total = totalPages;
    if (track) site.totalPages = totalPages;
    if (!data.length) break;
    const rows = await toPosts(site, data, { backfill: !!track });
    checkAlive(site, gen);
    let known = 0;
    const changed = [];
    for (const p of rows) {
      const old = state.posts.get(p.key);
      if (old) known++; else crawl.added++;
      // 中身が同じなら前のオブジェクトを残す（作り直しで「変わっていない」と分かり、保存も要らない）
      if (old && samePost(old, p)) continue;
      state.posts.set(p.key, p);
      changed.push(p);
    }
    if (changed.length) await db.putAll('posts', changed);
    checkAlive(site, gen); // 保存の間に削除されたサイトを、書き戻さない
    site.count = (site.count || 0) + rows.length - known;
    if (track) site.backfillPage = Math.max(site.backfillPage || 1, page);
    await saveSite(site);
    scheduleRebuild();
    if (stopWhenKnown && known === data.length) break;
    page++;
    await sleep(PAGE_DELAY_MS);
  }
}

async function fetchText(url) {
  let res;
  try {
    res = await fetch(url, { signal: AbortSignal.timeout(60000), referrerPolicy: 'no-referrer' });
  } catch {
    throw new Error('取得できません（ボット対策・ブラウザからのアクセス不可・通信エラーのいずれか）');
  }
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.text();
}

const sitemapNumbers = async (url) => {
  const numbers = videoFileNumbers(await fetchText(new URL('sitemap.xml', url).href));
  if (!numbers.length) throw new Error('動画サイトマップが見つかりません');
  return numbers;
};

// 新しいファイルから順に読む。全件取得の後は、知っている投稿だけのファイルに当たったら終わる
async function crawlSitemap(site, { full, gen }) {
  const limit = DEV || IS_TV ? 1 : SITEMAP_FILES;
  const track = !site.backfillDone;
  site.status = '収集中';
  emit('progress');
  const numbers = (await sitemapNumbers(site.url)).slice(0, limit);
  for (let i = 0; i < numbers.length; i++) {
    site.status = `収集中 ${i + 1}/${numbers.length} ファイル`;
    site.progress = { page: i + 1, total: numbers.length };
    emit('progress');
    let items = parseVideoSitemap(await fetchText(videoFileUrl(site.url, numbers[i])));
    if (DEV) items = items.slice(0, 100);
    checkAlive(site, gen);
    let known = 0;
    const rows = items.map((v) => {
      const key = `${site.id}:${v.id}`;
      const prev = state.posts.get(key);
      if (prev) known++;
      const title = decodeEntities(v.title);
      const embed = safeUrl(v.embed, site.url);
      const thumb = safeUrl(v.thumb, site.url);
      return {
        key, siteId: site.id, postId: v.id, link: safeUrl(v.link, site.url) || '', date: v.date,
        thumb, title, code: null, group: 'post:' + key, studio: '', tags: v.tags, termsV: TERMS_VERSION,
        solo: true, embeds: embed ? [embed] : [], images: thumb ? [thumb] : [], description: decodeEntities(v.description),
        seenAt: prev ? prev.seenAt || 0 : track ? 0 : Date.now(),
      };
    });
    for (const p of rows) state.posts.set(p.key, p);
    crawl.added += rows.length - known;
    await db.putAll('posts', rows);
    await trimSitemapSite(site);
    await saveSite(site);
    scheduleRebuild();
    if (!full && !track && known === rows.length) break;
    await sleep(PAGE_DELAY_MS);
  }
}

// 新着が積み上がり続けないように、古い投稿から捨てる（お気に入り・履歴は登録時の情報を持っているので残る）
async function trimSitemapSite(site) {
  const mine = [...state.posts.values()].filter((p) => p.siteId === site.id).sort((a, b) => b.postId - a.postId);
  const old = mine.slice(SITEMAP_MAX_POSTS).map((p) => p.key);
  for (const k of old) state.posts.delete(k);
  if (old.length) await db.deleteKeys('posts', old);
  site.count = mine.length - old.length;
}

async function crawlSite(site, { full = false } = {}) {
  const gen = crawl.generation;
  try {
    const track = !site.backfillDone;
    if (siteKind(site).sitemap) {
      await crawlSitemap(site, { full, gen });
      checkAlive(site, gen);
      if (!DEV) site.backfillDone = true;
      site.progress = null;
      site.status = DEV ? 'OK（開発モード: 先頭の 100 件のみ）' : 'OK';
      site.error = false;
    } else if (DEV) {
      // 開発モードでも、初回の取得分は NEW にしない（track のときだけ backfill 扱い）
      await crawlPages(site, 1, { stopWhenKnown: true, track, maxPage: 1, gen });
      site.status = 'OK（開発モード: 1 ページ目のみ）';
      site.error = false;
      site.lastRun = new Date().toISOString();
      checkAlive(site, gen);
      await saveSite(site);
      return emit('progress');
    } else {
      const maxPage = IS_TV ? TV_MAX_PAGE : Infinity; // テレビは新しい側だけ（tv.js）
      await crawlPages(site, 1, { stopWhenKnown: !full, track, maxPage, gen });
      if (!full && !site.backfillDone) {
        await crawlPages(site, site.backfillPage || 1, { stopWhenKnown: false, track, maxPage, gen });
      }
      checkAlive(site, gen);
      site.backfillDone = true;
      site.progress = null;
      site.status = 'OK';
      site.error = false;
    }
  } catch (e) {
    if (e instanceof Aborted) return; // 削除されたサイト・消されたデータは書き戻さない
    site.status = 'エラー: ' + e.message;
    site.error = true;
  }
  if (site.removed) return;
  site.lastRun = new Date().toISOString();
  await saveSite(site);
  emit('progress');
}

/** 収集して、結果を知らせる文にする（手で始めたとき用）。収集中なら null（join なら、その終わりを待って知らせる） */
export async function collectWithResult({ join = false, ...opts } = {}) {
  if (crawl.running && !join) return null;
  // 収集の途中から待つときは、始まる前の一覧と比べる（途中の作り直しで入った分も新着に数える）
  const before = (crawl.running && startKeys) || videoKeys();
  if (!crawl.running) collect(opts);
  do { await current; } while (crawl.running); // 順番待ちのサイトが集め終わるまで
  const n = state.videos.filter((v) => !before.has(v.key)).length;
  const failed = state.sites.filter((s) => (opts.siteId ? s.id === opts.siteId : s.enabled) && s.error).length;
  const note = failed ? `（${failed} サイトは取得できませんでした）` : '';
  return { n, text: (n ? `${n.toLocaleString()} 本の動画が増えました` : '新着はありません') + note };
}

let current = Promise.resolve(); // 走っている収集
let startKeys = null; // 走っている収集（順番待ちの分まで）が始まる前の動画
const videoKeys = () => new Set(state.videos.map((v) => v.key));
const queued = new Set(); // 収集中に頼まれたサイト（終わったら順に集める）

export function collect({ siteId, full = false } = {}) {
  if (!crawl.running) return (current = runCollect({ siteId, full }));
  const site = state.sites.find((s) => s.id === siteId);
  if (site) {
    queued.add(siteId);
    if (!site.status) site.status = '順番待ち';
    emit('progress');
  }
  return Promise.resolve();
}

async function runCollect({ siteId, full }) {
  crawl.running = true;
  crawl.added = 0;
  startKeys ??= videoKeys();
  emit('progress');
  try {
    const targets = state.sites.filter((s) => (siteId ? s.id === siteId : s.enabled));
    await Promise.all(targets.map((s) => crawlSite(s, { full })));
    // どのサイトも取得できなかったときは「収集した」ことにしない（通信が戻ったら、間隔を待たずに取り直す）
    if (targets.length && targets.every((s) => s.error)) { if (!siteId) lastFail = Date.now(); }
    else await db.kvSet('lastCollect', Date.now());
  } finally {
    clearTimeout(rebuildTimer); rebuildTimer = null;
    // 区切りながら作り直す（収集の終わりに、スクロールやタップが一瞬止まらないように）
    try {
      if (!(await rebuildAsync())) rebuild();
    } finally {
      crawl.running = false; // 作り直しに失敗しても、次の収集ができるように
    }
    emit('data');
    emit('progress');
    const [next] = queued;
    if (next !== undefined) { queued.delete(next); collect({ siteId: next }); }
    else startKeys = null;
  }
}

// アプリを開いたとき・画面に戻ったときに、前回から一定時間経っていれば新着を取りに行く
// 初回の全件取得の進み具合（0〜1）。全件取得中のサイトがなければ null
export function backfillProgress() {
  const pending = state.sites.filter((s) => s.enabled && !s.backfillDone);
  if (!pending.length) return null;
  let done = 0, total = 0;
  for (const s of pending) {
    // まだ 1 ページも読んでいないサイトは、総ページ数が分からない。前回の値（なければ仮の 50）で数える（100% と出ないように）
    const p = s.progress || { page: s.backfillPage || 0, total: 0 };
    done += p.page; total += Math.max(p.total || s.totalPages || 50, p.page);
  }
  return done / total;
}

// 一度だけ動く修復: タイトル・タグ・カテゴリを取り直し、品番とタグを今の収集と同じ形にする。
// - 以前の版は品番だけのタグを捨てていた（別の番号での統合に使えない）
// - 開発中の版で、タイトル先頭・タグからしか取れない形の品番（FC2-PPV-1365684 / COCO566-02 など）を誤って外した投稿がある
//   （タイトルからは収集時に品番を外しているので、取り直さないと戻せない）
// タグの持ち方の版（termsV）が古い投稿だけが対象。収集で取り直した投稿は対象外になる
const REPAIR_KEY = 'repairTerms2';
let repairing = false;
export async function repairCodes() {
  if (repairing || crawl.running || DEV || !navigator.onLine || (await db.kvGet(REPAIR_KEY, false))) return;
  repairing = true;
  const gen = crawl.generation;
  try {
    for (const site of state.sites.filter((s) => s.enabled)) {
      const siteKey = `${REPAIR_KEY}:${site.id}`;
      if (await db.kvGet(siteKey, false)) continue;
      try {
        const ids = [...state.posts.values()].filter((p) => p.siteId === site.id && (p.termsV || 0) < TERMS_VERSION).map((p) => p.postId);
        for (let i = 0; i < ids.length; i += 100) {
          const { data } = await wpGet(site.url, siteKind(site).type, { include: ids.slice(i, i + 100).join(','), per_page: 100, _fields: listFields(site) });
          await Promise.all([
            resolveTerms(site, data.flatMap((p) => termIds(site, p).tags), siteKind(site).tagTax),
            resolveTerms(site, data.flatMap((p) => termIds(site, p).cats), siteKind(site).catTax),
          ]);
          if (gen !== crawl.generation) return;
          const fixed = [];
          for (const raw of data) {
            const post = state.posts.get(`${site.id}:${raw.id}`);
            if (!post || (post.termsV || 0) >= TERMS_VERSION) continue; // その間に収集で取り直した投稿はそのまま
            Object.assign(post, postFields(site, post.key, raw));
            forgetPost(post); // rebuild の覚えておいた材料を作り直させる
            fixed.push(post);
          }
          if (fixed.length) { await db.putAll('posts', fixed); scheduleRebuild(); }
          await sleep(PAGE_DELAY_MS);
        }
        await db.kvSet(siteKey, true); // サイトごとに完了を記録（途中で止まっても次回は続きのサイトから）
      } catch {
        // このサイトは失敗。ほかのサイトは続ける（このサイトは次回やり直す）
      }
    }
    // 有効なサイトがすべて済んだら、修復全体を完了にする
    const done = await Promise.all(state.sites.filter((s) => s.enabled).map((s) => db.kvGet(`${REPAIR_KEY}:${s.id}`, false)));
    if (done.every(Boolean)) await db.kvSet(REPAIR_KEY, true);
  } finally {
    repairing = false;
  }
}

// 全件取得が終わっていないサイトは、自動収集の間隔の設定やエラーに関係なく再開する
// （エラーになったサイトは 5 分おいてから）。それ以外は前回から一定時間経っていれば新着を取りに行く
const RETRY_MS = 5 * 60 * 1000;
let lastFail = 0; // 全サイトが失敗した時刻。続けて取りに行かないように
globalThis.addEventListener?.('online', () => { lastFail = 0; }); // 通信が戻ったら待たない
export async function maybeAutoCollect() {
  if (crawl.running || !navigator.onLine || Date.now() - lastFail < RETRY_MS) return;
  const unfinished = !DEV && state.sites.some((s) => s.enabled && !s.backfillDone &&
    (!s.error || Date.now() - new Date(s.lastRun || 0).getTime() > RETRY_MS));
  const min = await db.kvGet('intervalMin', 30);
  const last = await db.kvGet('lastCollect', 0);
  if (unfinished || (min && Date.now() - last >= min * 60 * 1000)) await collect();
}

export async function addSite(input, { verify = true } = {}) {
  let u;
  try { u = new URL(/^https?:\/\//.test(input) ? input : 'https://' + input); } catch { throw new Error('URL が不正です'); }
  const url = `${u.protocol}//${u.host}/`;
  if (state.sites.some((s) => s.url === url)) throw new Error('登録済みです');
  const site = { url, name: u.hostname, enabled: true, status: null, count: 0, backfillDone: false, backfillPage: 1 };
  // ブラウザから取得できるか確認
  if (verify) await (siteKind(url).sitemap ? sitemapNumbers(url) : wpGet(url, siteKind(url).type, { per_page: 1, _fields: 'id' }));
  site.id = await db.add('sites', site);
  state.sites.push(site);
  return site;
}

export async function removeSite(id) {
  const target = state.sites.find((s) => s.id === id);
  if (target) target.removed = true; // このサイトの収集だけを打ち切る（ほかのサイトは続ける）
  queued.delete(id);
  await db.deleteByIndex('posts', 'site', id);
  await db.del('sites', id);
  state.sites = state.sites.filter((s) => s.id !== id);
  for (const [k, p] of state.posts) if (p.siteId === id) state.posts.delete(k);
  rebuild();
  emit('data');
}

export async function wipeData() {
  crawl.generation++;
  queued.clear(); // 消した直後に、順番待ちの収集が走らないように
  await db.clear('posts');
  await db.clear('terms');
  clearSnapshot(); // 次の起動で、消した動画を出さない
  state.posts.clear();
  termCache.clear();
  for (const s of state.sites) {
    Object.assign(s, { count: 0, backfillDone: false, backfillPage: 1, status: null, error: false, lastRun: null });
    await saveSite(s);
  }
  await db.kvSet('lastCollect', 0);
  rebuild();
  emit('data');
}
