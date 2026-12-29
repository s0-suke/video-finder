// 海外の動画の出演者を、ThePornDB で照合する
//
// - トークンは利用者が設定画面で入れ、この端末の IndexedDB にだけ保存する（リポジトリ・バックアップには入れない）
// - 対象は、収集している海外の掲載元の全部の投稿。件数の上限はない（問い合わせた名前は残すので、2 回目からは速い）
// - 順番: ① タグにある人名（多いものから） → ② タイトルの人名らしい部分（新しい投稿から）
// - 動画の詳細を開いたときは、その動画の名前を先に問い合わせる（matchVideo）
// - 投稿に perf（名前の配列）を付け、出演者タブの行（id は負の数。overseas: true）を作る

import * as db from './db.js';
import { state, rebuildAsync, emit, forgetPost } from './data.js';
import { siteRegion } from './site-kinds.js';
import { replaceOverseasActors, countOverseasVideos, getActor } from './actors.js';
import { normName } from './actor-match-core.js';
import { registerSettingsSection } from './ui/settings.js';
import { nameCandidates, pickPerformer, isNameTag } from './performers-core.js';
import { safeUrl } from './matching.js';
import { sleep, toast, esc } from './util.js';

const API = 'https://api.theporndb.net/performers';
const MAX_POSTS = new URLSearchParams(location.search).has('dev') ? 30 : 3000;
const DELAY_MS = 800;
const RETRY_MS = 5 * 60 * 1000;
const BATCH = 40; // 何件問い合わせるごとに、結果を画面に反映するか
const ON_DEMAND_MAX = 12;

let running = false;
let failedAt = 0;
let generation = 0; // トークンを変えたら、走っている照合を打ち切る
let status = '';

const setStatus = (s) => {
  status = s;
  const el = document.querySelector('[data-section="performers"] [data-status]');
  if (el) el.textContent = s;
};

const targets = () => {
  const sites = new Set(state.sites.filter((s) => s.enabled && siteRegion(s) === 'overseas').map((s) => s.id));
  const posts = [...state.posts.values()].filter((p) => sites.has(p.siteId)).sort((a, b) => (a.date < b.date ? 1 : -1));
  return posts.slice(0, MAX_POSTS);
};

let cache = null; // 問い合わせた名前 -> 結果（いなければ null）。全件の照合と、詳細を開いたときの照合で共有する
const loadCache = async () => cache || (cache = await db.kvGet('tpdbNames', {}));

const namesIn = (post) => [...new Set([...(post.tags || []).filter(isNameTag), ...nameCandidates(post.title)])];

/** 問い合わせ済みの結果を投稿に付けて保存し、出演者の行を作り直す。done の投稿は、タイトルまで照合済みにする */
async function apply(posts, done = new Set()) {
  const names = await loadCache();
  const rows = [];
  for (const post of posts) {
    const latest = state.posts.get(post.key); // 収集で行が差し替わっていたら、最新の行に付ける
    if (!latest) continue;
    const found = [...new Set(namesIn(latest).map((c) => names[c] && names[c].name).filter(Boolean))];
    const perf = [...new Set([...(latest.perf || []), ...found])];
    const finished = latest.perfDone || done.has(latest.key);
    if (perf.length === (latest.perf || []).length && finished === !!latest.perfDone) continue;
    Object.assign(latest, { perf, perfDone: finished });
    rows.push(latest);
  }
  await db.kvSet('tpdbNames', names);
  if (rows.length) {
    await db.putAll('posts', rows);
    rows.forEach(forgetPost);
    if (await rebuildAsync()) emit('data');
  }
  await publishActors(names);
}

// 照合済みの投稿から、出演者タブの行を作り直す
async function publishActors(names) {
  const info = new Map(Object.values(names).filter(Boolean).map((p) => [p.name, p]));
  const found = new Set();
  for (const post of state.posts.values()) for (const n of post.perf || []) found.add(n);
  // 本数は、照合していない投稿や他の海外サイトも含めて、名前が出てくる動画を数える（出演者のページと同じ）
  const counts = countOverseasVideos(new Map([...found].map((n) => [normName(n), n])));
  const rows = [];
  for (const name of found) {
    const count = counts.get(name) || 0;
    const p = info.get(name);
    if (!p) continue;
    rows.push({
      id: -p.id, overseas: true, name, display: name, aliases: [name], count, hay: name.toLowerCase(),
      label: '', height: null, weight: null, age: null, anonymous: false, descriptor: '',
      link: p.slug ? `https://theporndb.net/performers/${encodeURIComponent(p.slug)}` : '',
      profile: { at: Date.now(), full: true, photo: safeUrl(p.photo), tags: [], codes: [], tkeys: [], latest: null },
    });
  }
  await replaceOverseasActors(rows);
}

async function lookup(token, name) {
  const url = new URL(API);
  url.searchParams.set('q', name);
  const res = await fetch(url, { headers: { authorization: `Bearer ${token}`, accept: 'application/json' }, referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(30000) });
  if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status });
  return pickPerformer(name, (await res.json()).data);
}

export async function matchPerformers() {
  if (running || !navigator.onLine || Date.now() - failedAt < RETRY_MS) return;
  running = true;
  const gen = generation;
  let pending = 0; // まだ反映していない問い合わせの数
  try {
    const token = await db.kvGet('tpdbToken', '');
    if (!token) return;
    const names = await loadCache();
    const posts = targets();
    const ask = async (c) => {
      names[c] = await lookup(token, c);
      pending++;
      await sleep(DELAY_MS);
    };

    // ① タグの名前（多いものから）
    const tagCount = new Map();
    for (const p of posts) for (const t of p.tags || []) if (isNameTag(t) && !(t in names)) tagCount.set(t, (tagCount.get(t) || 0) + 1);
    const tags = [...tagCount].sort((a, b) => b[1] - a[1]).map(([t]) => t);
    for (let i = 0; i < tags.length; i++) {
      if (!(tags[i] in names)) await ask(tags[i]);
      if (gen !== generation) return;
      setStatus(`タグの名前を照合中 ${i + 1}/${tags.length} 人`);
      if (pending >= BATCH) { pending = 0; await apply(posts); }
    }
    await apply(posts);
    pending = 0;

    // ② タイトルの名前（新しい投稿から）
    const todo = posts.filter((p) => !p.perfDone);
    let batch = [];
    const done = new Set();
    for (let i = 0; i < todo.length; i++) {
      for (const c of namesIn(todo[i])) {
        if (!(c in names)) await ask(c);
        if (gen !== generation) return;
      }
      batch.push(todo[i]);
      done.add(todo[i].key);
      setStatus(`タイトルを照合中 ${i + 1}/${todo.length} 本`);
      if (pending >= BATCH) { pending = 0; await apply(batch, done); batch = []; }
    }
    if (batch.length) await apply(batch, done);
    setStatus('照合済みです');
  } catch (e) {
    failedAt = Date.now();
    setStatus(e.status === 401 || e.status === 403 ? 'トークンが受け付けられません' : '通信できませんでした。あとで自動的に再開します');
    if (pending) await apply(targets()).catch(() => {});
  } finally {
    running = false;
  }
}

/** 開いた動画の出演者を先に照合する（全件の照合が追いついていない人も、すぐ出せるように）。新しく分かった人がいれば true */
export async function matchVideo(video) {
  if (!video || !navigator.onLine) return false;
  const token = await db.kvGet('tpdbToken', '');
  if (!token) return false;
  const posts = video.sources.map((s) => state.posts.get(s.key)).filter(Boolean);
  const names = await loadCache();
  const list = [...new Set(posts.flatMap(namesIn))];
  let found = false;
  let asked = 0;
  try {
    for (const c of list) {
      if (c in names) { found = found || (!!names[c] && !getActor(-names[c].id)); continue; }
      if (asked++ >= ON_DEMAND_MAX) break;
      names[c] = await lookup(token, c);
      found = found || !!names[c];
    }
  } catch { /* 通信できなければ、分かっている分だけ */ }
  if (found || asked) await apply(posts);
  return found;
}

export async function init() {
  const has = !!(await db.kvGet('tpdbToken', ''));
  let saved = has;
  registerSettingsSection({
    id: 'performers',
    title: '海外の出演者（ThePornDB）',
    render(el) {
      // 入力欄は置かず prompt() で受ける（iPhone アプリ版の設定画面は、ボタンと文だけを読み取って描く）
      el.innerHTML = `
        <div class="status" data-status>${esc(status || (saved ? 'トークンは保存済みです' : 'API トークンを入れると、海外の動画の出演者を照合します'))}</div>
        <div class="btn-row">
          <button class="btn" data-act="save">${saved ? 'トークンを変える' : 'トークンを入力'}</button>
          ${saved ? '<button class="btn danger" data-act="delete" style="margin-left:auto">トークンを消す</button>' : ''}
        </div>`;
      el.querySelector('[data-act="save"]').onclick = async () => {
        const v = (prompt('ThePornDB の API トークンを貼り付けてください') || '').trim();
        if (!v) return;
        await db.kvSet('tpdbToken', v);
        saved = true; failedAt = 0; generation++; status = '';
        this.render(el);
        toast('保存しました');
        setTimeout(matchPerformers, 500);
      };
      const del = el.querySelector('[data-act="delete"]');
      if (del) del.onclick = async () => {
        if (!confirm('保存しているトークンを消しますか？海外の出演者の照合が止まります')) return;
        await db.kvSet('tpdbToken', '');
        saved = false; generation++; status = '';
        this.render(el);
      };
    },
  });
}
