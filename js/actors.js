// 出演者データベース
//
// otokoki.net（WordPress。CORS 可）の「出演者」カテゴリ（親 4877。約 2,000 件）を索引にして、IndexedDB の actors に持つ。
//   索引（syncIndex）: 22 ページ（100 件ずつ）。名前・作品数・リンクと、名前から読み取った別名・レーベル・身長・体重・年齢（actors-core.js）。7 日に 1 回。
//   プロフィール（enrich）: その人の出演作の記事（新しい順）から、代表画像（最新作のアイキャッチ）・体型などのタグ・年齢の手がかり・作品の照合材料を取る。
//     一覧に出てきた人から少しずつ（brief）、詳細を開いたときは多めに（full）。結果は actors に残し、14 日は取り直さない。
// 出演者のお気に入りは localStorage の vfFavActors（{ 出演者 id: 表示名 }）。スタジオのお気に入りと同じ作り。
//
// 注意: 取れるのは otokoki が公開している情報だけ。顔写真ではなく、出演作のアイキャッチ画像を「代表画像」として使う
// 公式サイトの写真は、アプリ版が端末の中だけで読み取ったものを使う（下の officialPhotoOf。リポジトリ・サーバーには置かない）。

import * as db from './db.js';
import { wpGet } from './wp.js';
import { state, emit, on, regionOf } from './data.js';
import { nameMatcher, nameIndex, overseasNames, normName as matchName } from './actor-match-core.js';
import { normalizeCode, releaseCode, releaseTitleKey } from './matching.js';
import { decodeEntities, sleep, haptic } from './util.js';
import { parseActorName, ageFromTitles, countTags, actorHay } from './actors-core.js';
import { normalizeNameMap, mergeNameMaps } from './backup-core.js';

const OTOKOKI = 'https://otokoki.net/';
const ACTOR_ROOT = 4877;
const TAG_ROOTS = [4899, 4880]; // 体型・特徴 / プレイ（カテゴリ名を、記事のカテゴリ id から引くため）
const DAY = 24 * 60 * 60 * 1000;
const INDEX_TTL = 7 * DAY;
const PROFILE_TTL = 14 * DAY;

/** id -> 出演者の行（メモリ上。state.actors） */
state.actors = new Map();
let sorted = []; // 作品数の多い順

const clean = (s) => String(s || '').replace(/^[_＿◆■●]+/, '').trim();

// ───────────── 読み込み・索引 ─────────────

/** 海外の出演者（performers.js が照合結果から作る）を入れ替える */
export async function replaceOverseasActors(rows) {
  const keep = new Set(rows.map((r) => r.id));
  const gone = [...state.actors.values()].filter((a) => a.overseas && !keep.has(a.id)).map((a) => a.id);
  for (const id of gone) state.actors.delete(id);
  if (gone.length) await db.deleteKeys('actors', gone);
  await db.putAll('actors', rows);
  for (const r of rows) state.actors.set(r.id, r);
  resort();
  emit('actors');
}

/** 保存済みの出演者を読み込む（起動時）。なければ空 */
export async function initActors() {
  try {
    for (const r of await db.getAll('actors')) if (r && r.id) state.actors.set(r.id, r);
    indexedAt = await db.kvGet('actorIndexAt', 0);
  } catch (e) {
    console.warn('出演者を読み込めませんでした', e);
  }
  resort();
}

function resort() {
  shared = null;
  countsStale = true;
  sorted = [...state.actors.values()].sort((a, b) => (b.count || 0) - (a.count || 0) || a.display.localeCompare(b.display, 'ja'));
}

/** 名前（別名を含む）が一致する出演者。表記のゆれ（全角半角・大文字小文字・空白）は無視。同名が複数なら作品数の多い人 */
export function findActor(name) {
  const norm = (s) => String(s || '').normalize('NFKC').toLowerCase().replace(/\s+/g, '');
  const w = norm(name);
  if (!w) return null;
  for (const a of sorted) {
    if (norm(a.display) === w || norm(a.name) === w || (a.aliases || []).some((x) => norm(x) === w)) return a;
  }
  return null;
}

/** 作品数の多い順の出演者（配列。呼び出し側で変更しない） */
export const allActors = () => sorted;
export const getActor = (id) => state.actors.get(+id) || null;

let syncing = null;
let indexedAt = 0; // 索引を最後まで取れた時刻（0 なら、まだ一度も取り終えていない）
export const hasIndex = () => indexedAt > 0;

/** 索引を取る（7 日に 1 回。保存済みがなければ必ず）。同時に 2 回走らない。進み具合は onProgress(取得済みの件数) */
export function syncIndex({ force = false, onProgress } = {}) {
  if (syncing) return syncing;
  syncing = (async () => {
    const last = await db.kvGet('actorIndexAt', 0);
    if (!force && sorted.some((a) => !a.overseas) && Date.now() - last < INDEX_TTL) return false;
    const rows = [];
    const first = !last; // はじめての取得（途中で切れた場合を含む）は、取れた分から画面に出す
    for (let page = 1, total = 1; page <= total; page++) {
      const { data, totalPages } = await wpGet(OTOKOKI, 'categories', {
        parent: ACTOR_ROOT, per_page: 100, page, orderby: 'count', order: 'desc', _fields: 'id,name,count,slug,link',
      });
      total = totalPages;
      const added = (data || []).map(toRow);
      rows.push(...added);
      if (first) {
        for (const r of added) state.actors.set(r.id, { ...(state.actors.get(r.id) || {}), ...r });
        resort();
      }
      if (onProgress) onProgress(rows.length);
      await sleep(250); // 続けて取りすぎない
    }
    // 既に持っているプロフィール（代表画像・タグなど）は残して、索引の部分だけ更新する
    const merged = rows.map((r) => ({ ...(state.actors.get(r.id) || {}), ...r }));
    await db.putAll('actors', merged);
    for (const r of merged) state.actors.set(r.id, r);
    resort();
    indexedAt = Date.now();
    await db.kvSet('actorIndexAt', indexedAt);
    emit('actors');
    return true;
  })().finally(() => { syncing = null; });
  return syncing;
}

function toRow(c) {
  const p = parseActorName(decodeEntities(c.name));
  return {
    id: c.id,
    name: p.raw,
    count: c.count || 0,
    slug: c.slug,
    link: c.link,
    display: p.display,
    aliases: p.aliases,
    label: p.label,
    height: p.height,
    weight: p.weight,
    age: p.age,
    anonymous: p.anonymous,
    descriptor: p.descriptor,
    hay: actorHay(p),
  };
}

// ───────────── プロフィール（代表画像・タグ・作品） ─────────────

let tagNames = null; // 記事のカテゴリ id -> 名前（体型・特徴・プレイ）

async function loadTagNames() {
  if (tagNames) return tagNames;
  const cached = await db.kvGet('otokokiTagNames', null);
  if (cached && Date.now() - cached.at < 30 * DAY) return (tagNames = new Map(cached.rows));
  const rows = [];
  for (const root of TAG_ROOTS) {
    const { data } = await wpGet(OTOKOKI, 'categories', { parent: root, per_page: 100, _fields: 'id,name' });
    for (const c of data || []) rows.push([c.id, clean(decodeEntities(c.name))]);
  }
  await db.kvSet('otokokiTagNames', { at: Date.now(), rows });
  return (tagNames = new Map(rows));
}

const inflight = new Map(); // id -> Promise

/**
 * 出演者のプロフィールを取る（取得済み・新しければ何もしない）。
 * mode 'brief': 最新の数件（代表画像・タグ・年齢の手がかり）だけ。一覧に出てきたとき。
 * mode 'full' : 出演作を最大 300 件（照合の材料・タグ・年齢）。詳細を開いたとき。
 */
export function enrich(id, mode = 'brief') {
  const a = state.actors.get(+id);
  if (!a) return Promise.resolve(null);
  if (a.overseas) return Promise.resolve(a); // 海外の出演者は performers.js が作る（otokoki にはいない）
  const have = a.profile;
  if (have && Date.now() - have.at < PROFILE_TTL && (mode === 'brief' || have.full)) return Promise.resolve(a);
  const k = `${a.id}:${mode}`;
  if (!inflight.has(k)) inflight.set(k, doEnrich(a, mode).finally(() => inflight.delete(k)));
  return inflight.get(k);
}

async function doEnrich(a, mode) {
  const full = mode === 'full';
  const names = await loadTagNames();
  const pages = full ? 6 : 1;
  const per = full ? 100 : 6;
  const posts = [];
  for (let page = 1, total = 1; page <= Math.min(total, pages); page++) {
    const { data, totalPages } = await wpGet(OTOKOKI, 'posts', {
      categories: a.id, per_page: per, page, _fields: 'id,date,title,categories,featured_media,link',
    });
    total = totalPages;
    posts.push(...(data || []));
    if (page < Math.min(total, pages)) await sleep(250);
  }
  const titles = posts.map((p) => decodeEntities(p.title && p.title.rendered));
  const codes = new Set(), tkeys = new Set();
  for (const t of titles) {
    const c = releaseCode(t), k = releaseTitleKey(t);
    if (c) codes.add(c);
    if (k) tkeys.add(k);
  }
  // 代表画像: 最新の記事のアイキャッチ（取れなければ次の記事）
  let photo = (a.profile && a.profile.photo) || null;
  if (!photo) {
    for (const p of posts.slice(0, 3)) {
      if (!p.featured_media) continue;
      try {
        const { data } = await wpGet(OTOKOKI, `media/${p.featured_media}`, { _fields: 'source_url,media_details' });
        const sz = data && data.media_details && data.media_details.sizes;
        photo = (sz && ((sz.medium && sz.medium.source_url) || (sz.large && sz.large.source_url))) || (data && data.source_url) || null;
        if (photo) break;
      } catch { /* 次の記事で */ }
    }
  }
  const tags = countTags(posts.map((p) => p.categories), names).slice(0, 8);
  const row = {
    ...a,
    profile: {
      at: Date.now(),
      full: full || !!(a.profile && a.profile.full),
      photo,
      tags,
      age: a.age || ageFromTitles(titles),
      latest: posts[0] ? posts[0].date : (a.profile && a.profile.latest) || null,
      latestTitle: titles[0] || '',
      codes: full ? [...codes] : (a.profile && a.profile.codes) || [],
      tkeys: full ? [...tkeys] : (a.profile && a.profile.tkeys) || [],
    },
  };
  try { await db.put('actors', row); } catch (e) { console.warn('出演者を保存できませんでした', e); }
  state.actors.set(row.id, row);
  if (full && counts) { counts.set(row.id, videosOf(row).length); emit('actorcounts'); } // 照合材料が増えたぶん
  emit('actors');
  return row;
}

/** 年齢（名前に書かれていればそれ。なければ作品のタイトルから） */
export const ageOf = (a) => a.age || (a.profile && a.profile.age) || null;

// ───────────── 手元の動画との照合 ─────────────

// 2 人以上が使っている名前（名前での紐付けに使わない）。resort() で作り直す
let shared = null;
function isSharedName(n) {
  if (!shared) {
    const seen = new Set();
    shared = new Set();
    for (const a of state.actors.values()) {
      if (a.overseas) continue;
      for (const x of new Set([a.display, ...(a.aliases || [])].map(matchName))) {
        if (seen.has(x)) shared.add(x); else seen.add(x);
      }
    }
  }
  return shared.has(n);
}

const namesCache = new WeakMap(); // 動画 -> 海外の人名の候補
const overseasNamesOf = (v) => {
  let c = namesCache.get(v);
  if (!c) namesCache.set(v, (c = overseasNames(v.sources.map((s) => s.title || ''), v.tags, v.sources.flatMap((s) => s.perf || []))));
  return c;
};

/** 海外の動画のうち、名前（wanted のキー = 正規化した名前）に当たる本数。Map(名前 -> 本数) */
export function countOverseasVideos(wanted) {
  const counts = new Map();
  for (const v of state.videos) {
    if (regionOf(v) !== 'overseas') continue;
    for (const n of overseasNamesOf(v)) if (wanted.has(n)) counts.set(wanted.get(n), (counts.get(wanted.get(n)) || 0) + 1);
  }
  return counts;
}

/** 出演作の照合材料か名前に当たる、手元の動画（新しい順。state.videos は新しい順） */
// 同じ人の照合を画面のたびに繰り返さない（動画の一覧・照合材料・同名の表が変わったらやり直す）
const videosMemo = new WeakMap();
export function videosOf(a) {
  if (!a) return [];
  const c = videosMemo.get(a);
  if (c && c.videos === state.videos && c.profile === a.profile && (a.overseas || c.shared === shared)) return c.out.slice();
  const out = matchVideos(a);
  videosMemo.set(a, { videos: state.videos, profile: a.profile, shared, out });
  return out.slice();
}

function matchVideos(a) {
  if (a.overseas) {
    const n = matchName(a.name);
    return state.videos.filter((v) => regionOf(v) === 'overseas' && overseasNamesOf(v).has(n));
  }
  const p = a.profile;
  const C = new Set(p ? p.codes : []), T = new Set(p ? p.tkeys : []);
  const byName = a.anonymous ? null : nameMatcher([a.display, ...(a.aliases || [])], isSharedName);
  if (!C.size && !T.size && !byName) return [];
  const out = [];
  for (const v of state.videos) {
    const hit = v.sources.some((s) => (s.code && C.has(normalizeCode(s.code))) || (T.size && T.has(releaseTitleKey(s.title || ''))))
      || (byName && regionOf(v) !== 'overseas' && byName(v.sources.map((s) => s.title || ''), v.tags));
    if (hit) out.push(v);
  }
  return out;
}


// ───────────── 手元の本数（一覧のカード用） ─────────────

let counts = null; // 国内の出演者 id -> 本数（videosOf と同じ判定を、全員ぶんまとめて数える）
let countsStale = true;
let counting = null;
on('data', () => { countsStale = true; });

/** 手元の動画の本数。まだ数えていなければ null（海外の行は、作るときに数えてある） */
export const localCountOf = (a) => (a.overseas ? a.count : counts ? counts.get(a.id) || 0 : null);
export const localCountsReady = () => !!counts;

/** 本数が古ければ数え直す。終わったら 'actorcounts' を知らせる */
export function refreshLocalCounts() {
  if (!countsStale || counting || !state.videos.length || !state.actors.size) return;
  counting = countAll()
    .then((next) => { counts = next; emit('actorcounts'); })
    .catch((e) => console.warn('出演者の本数を数えられませんでした', e))
    .finally(() => { counting = null; refreshLocalCounts(); });
}

/** 国内の出演者全員ぶんの判定をまとめて作る。返す関数は 動画 -> 出ている人の id の Set */
function domesticMatcher() {
  const byCode = new Map(), byTitle = new Map();
  const push = (map, k, id) => { const l = map.get(k); if (l) l.push(id); else map.set(k, [id]); };
  const jp = [...state.actors.values()].filter((a) => !a.overseas);
  for (const a of jp) {
    for (const c of (a.profile && a.profile.codes) || []) push(byCode, c, a.id);
    for (const k of (a.profile && a.profile.tkeys) || []) push(byTitle, k, a.id);
  }
  const byName = nameIndex(jp.filter((a) => !a.anonymous).map((a) => ({ id: a.id, names: [a.display, ...(a.aliases || [])] })), isSharedName);
  return (v) => {
    const ids = regionOf(v) !== 'overseas' ? byName(v.sources.map((s) => s.title || ''), v.tags) : new Set();
    for (const s of v.sources) {
      if (s.code) for (const id of byCode.get(normalizeCode(s.code)) || []) ids.add(id);
      if (byTitle.size) for (const id of byTitle.get(releaseTitleKey(s.title || '')) || []) ids.add(id);
    }
    return ids;
  };
}

async function countAll() {
  countsStale = false;
  const idsOf = domesticMatcher();
  const next = new Map();
  const videos = state.videos;
  let at = Date.now();
  for (const v of videos) {
    for (const id of idsOf(v)) next.set(id, (next.get(id) || 0) + 1);
    if (Date.now() - at > 12) { await sleep(0); at = Date.now(); } // 画面を固めない
  }
  return next;
}

/** この動画に出ている出演者（出演者データベースにいる人）。出演作の多い順 */
export function performersOf(video) {
  if (!video) return [];
  if (regionOf(video) === 'overseas') {
    const names = overseasNamesOf(video);
    return sorted.filter((a) => a.overseas && names.has(matchName(a.name)));
  }
  const ids = domesticMatcher()(video);
  return sorted.filter((a) => ids.has(a.id));
}

// ───────────── 体型・特徴タグでの絞り込み ─────────────

const TAG_LIST_TTL = 30 * DAY;
const TAG_ACTORS_TTL = 7 * DAY;
const TAG_PAGES = 8; // 100 件 × 8 ページ（そのタグの新しい作品 800 本ぶんの出演者）

/** 絞り込みに使う体型・特徴のタグ [{ id, name }]（otokoki の「体型・特徴」。作品の多い順。30 日に 1 回取る） */
export async function loadTagList() {
  const cached = await db.kvGet('actorTagList', null);
  if (cached && Date.now() - cached.at < TAG_LIST_TTL) return cached.rows;
  const { data } = await wpGet(OTOKOKI, 'categories', { parent: TAG_ROOTS[0], per_page: 100, orderby: 'count', order: 'desc', _fields: 'id,name,count' });
  const rows = (data || []).map((c) => ({ id: c.id, name: clean(decodeEntities(c.name)) }));
  if (rows.length) await db.kvSet('actorTagList', { at: Date.now(), rows });
  return rows;
}

/** そのタグの付いた作品の出演者の id（Set）。7 日は取り直さない。onProgress(取得済みのページ数) */
export async function actorsWithTag(tagId, onProgress) {
  const k = `actorTag:${tagId}`;
  // 保存するのは、作品に付いていたカテゴリの id すべて（出演者に限らない）。読むときに出演者で絞るので、
  // 出演者の一覧が揃う前に取っても、あとから増えた出演者が出なくなっても、結果が欠けない
  const only = (all) => new Set(all.filter((id) => state.actors.has(id)));
  const cached = await db.kvGet(k, null);
  if (cached && cached.all && Date.now() - cached.at < TAG_ACTORS_TTL) return only(cached.all);
  const all = new Set();
  let got = 0;
  for (let page = 1, total = 1; page <= Math.min(total, TAG_PAGES); page++) {
    let res;
    try { res = await wpGet(OTOKOKI, 'posts', { categories: tagId, per_page: 100, page, _fields: 'categories' }); } catch (e) { if (got) break; throw e; } // 途中から失敗したら、取れたところまで使う
    const { data, totalPages } = res;
    total = totalPages;
    got += (data || []).length;
    for (const p of data || []) for (const c of p.categories || []) all.add(c);
    if (onProgress) onProgress(page);
    if (page < Math.min(total, TAG_PAGES)) await sleep(250);
  }
  if (!got) throw new Error('作品を取得できませんでした'); // 取れなかった結果は残さない
  await db.kvSet(k, { at: Date.now(), all: [...all] });
  return only(all);
}

// 公式サイトの写真（アプリ版だけ）。iOS アプリが、端末の中で公式サイトの出演者一覧を読み取って、
// この端末の localStorage の vfOfficialPhotos（{ at, photos: { 照合キー: 画像の URL } }）に置く（ios の BrowserModel+Photos.swift）。
// サーバー・リポジトリには置かない（各サイトの規約のため、端末の中だけで使う）。照合キーは NFKC・小文字・空白なしの名前。
const normName = (s) => String(s || '').normalize('NFKC').toLowerCase().replace(/\s+/g, '');
let official = null; // 照合キー -> 画像の URL
function loadOfficial() {
  try {
    const o = JSON.parse(localStorage.getItem('vfOfficialPhotos') || 'null');
    official = new Map(o && o.photos ? Object.entries(o.photos) : []);
  } catch { official = new Map(); }
}
addEventListener('vfPhotosChanged', () => { official = null; emit('actors'); });

/** 公式サイトの写真（なければ null）。3 文字以上の名前（別名を含む）が一致したときだけ */
export function officialPhotoOf(a) {
  if (!official) loadOfficial();
  if (!official.size) return null;
  for (const n of [a.display, ...(a.aliases || [])]) {
    const k = normName(n);
    if (k.length >= 3 && official.has(k)) return official.get(k);
  }
  return null;
}

/** 表示する写真: 公式サイトの写真 → 出演作のサムネイル */
/** 人物の宣材写真か（海外の出演者と公式サイトの写真。作品のサムネイルではないもの） */
export const isHeadshot = (a) => !!(a.overseas || officialPhotoOf(a));
export const photoOf = (a) => officialPhotoOf(a) || (a.profile && a.profile.photo) || null;

// ───────────── お気に入り ─────────────

const FAV_KEY = 'vfFavActors';
// お気に入りは、読むたびに localStorage から取る（別のウインドウで変えた分や、アプリ側の変更とずれないように。数が少ないので軽い）
function loadFavs() { try { return JSON.parse(localStorage.getItem(FAV_KEY) || '{}') || {}; } catch { return {}; } }

export const isFavActor = (id) => String(id) in loadFavs();
export const favActorIds = () => Object.keys(loadFavs()).map(Number);

/** お気に入りの付け外し。付けたら true */
export function toggleFavActor(id) {
  const a = state.actors.get(+id);
  const favs = loadFavs();
  const key = String(id);
  const on = !(key in favs);
  if (on) favs[key] = a ? a.display : key; else delete favs[key];
  try { localStorage.setItem(FAV_KEY, JSON.stringify(favs)); } catch { /* 保存できなくても、このあいだは効かない（案内は呼び出し側） */ }
  haptic();
  emit('favactors', +id);
  return on;
}

// ───────────── 一覧用の探し方 ─────────────

/** 名前・別名・レーベル・特徴・数値で絞る。空なら全員（作品数の多い順）。minCount 未満は除く */
export function searchActors(q, { minCount = 1 } = {}) {
  const w = (q || '').normalize('NFKC').toLowerCase().trim();
  const words = w.split(/\s+/).filter(Boolean);
  return sorted.filter((a) => a.count >= minCount && words.every((x) => a.hay.includes(x)));
}

/** 書き出し用: お気に入りの出演者 { id: 名前 } */
export const favActorsMap = () => loadFavs();

/** 読み込み: お気に入りの出演者に足し合わせる（既にいる人は変えない）。足した人数を返す */
export function importFavActors(obj) {
  const { merged, added } = mergeNameMaps(loadFavs(), normalizeNameMap(obj, { numericKeys: true }));
  if (added) {
    try { localStorage.setItem(FAV_KEY, JSON.stringify(merged)); } catch { /* 保存できなければ足せない */ return 0; }
    emit('favactors');
  }
  return added;
}
