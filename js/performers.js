// 海外の動画の出演者を、ThePornDB で照合する
//
// - トークンは利用者が設定画面で入れ、この端末の IndexedDB にだけ保存する（リポジトリ・バックアップには入れない）
// - 対象は site-kinds.js で performers のある掲載元の、新しい側 MAX_POSTS 件。タイトルに名前が入っている掲載元だけ
// - 投稿に perf（名前の配列）を付け、出演者タブの行（id は負の数。overseas: true）を作る

import * as db from './db.js';
import { state, rebuildAsync, emit, forgetPost } from './data.js';
import { siteKind } from './site-kinds.js';
import { replaceOverseasActors } from './actors.js';
import { registerSettingsSection } from './ui/settings.js';
import { nameCandidates, pickPerformer } from './performers-core.js';
import { safeUrl } from './matching.js';
import { sleep, toast, esc } from './util.js';

const API = 'https://api.theporndb.net/performers';
const MAX_POSTS = new URLSearchParams(location.search).has('dev') ? 30 : 3000;
const DELAY_MS = 800;
const RETRY_MS = 5 * 60 * 1000;
const BATCH = 20;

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
  const sites = new Set(state.sites.filter((s) => s.enabled && siteKind(s).performers).map((s) => s.id));
  return [...state.posts.values()].filter((p) => sites.has(p.siteId)).sort((a, b) => (a.date < b.date ? 1 : -1)).slice(0, MAX_POSTS);
};

// 照合済みの投稿から、出演者タブの行を作り直す
async function publishActors(names) {
  const info = new Map(Object.values(names).filter(Boolean).map((p) => [p.name, p]));
  const counts = new Map();
  for (const post of state.posts.values()) for (const n of post.perf || []) counts.set(n, (counts.get(n) || 0) + 1);
  const rows = [];
  for (const [name, count] of counts) {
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
  try {
    const token = await db.kvGet('tpdbToken', '');
    if (!token) return;
    const todo = targets().filter((p) => !p.perfDone);
    if (!todo.length) return setStatus('照合済みです');
    const names = await db.kvGet('tpdbNames', {});
    let batch = [];
    const flush = async () => {
      if (!batch.length) return;
      // 照合中に消えた投稿は書き戻さない
      const rows = batch.filter((p) => state.posts.get(p.key) === p);
      batch = [];
      await db.kvSet('tpdbNames', names);
      await db.putAll('posts', rows);
      rows.forEach(forgetPost);
      await publishActors(names);
      if (await rebuildAsync()) emit('data');
    };
    for (let i = 0; i < todo.length; i++) {
      const post = todo[i];
      const found = [];
      for (const c of nameCandidates(post.title)) {
        if (!(c in names)) {
          names[c] = await lookup(token, c);
          await sleep(DELAY_MS);
        }
        if (gen !== generation) return;
        if (names[c] && !found.includes(names[c].name)) found.push(names[c].name);
      }
      // 収集で行が差し替わっていたら、最新の行に付ける
      const latest = state.posts.get(post.key);
      if (!latest) continue;
      Object.assign(latest, { perf: found, perfDone: true });
      batch.push(latest);
      setStatus(`照合中 ${i + 1}/${todo.length} 本`);
      if (batch.length >= BATCH) await flush();
    }
    await flush();
    setStatus('照合済みです');
  } catch (e) {
    failedAt = Date.now();
    setStatus(e.status === 401 || e.status === 403 ? 'トークンが受け付けられません' : '通信できませんでした。あとで自動的に再開します');
  } finally {
    running = false;
  }
}

export async function init() {
  const has = !!(await db.kvGet('tpdbToken', ''));
  let saved = has;
  registerSettingsSection({
    id: 'performers',
    title: '海外の出演者（ThePornDB）',
    render(el) {
      el.innerHTML = `
        <div class="status" data-status>${esc(status || (saved ? 'トークンは保存済みです' : 'API トークンを入れると、justthegays.com の出演者を照合します'))}</div>
        <input type="password" data-token autocomplete="off" autocapitalize="off" spellcheck="false" aria-label="ThePornDB の API トークン" placeholder="${saved ? '保存済み（変えるときだけ入力）' : 'API トークン'}" style="width:100%;margin:8px 0">
        <div class="btn-row">
          <button class="btn" data-act="save">保存</button>
          <button class="btn danger" data-act="delete" style="margin-left:auto">トークンを消す</button>
        </div>`;
      el.querySelector('[data-act="save"]').onclick = async () => {
        const v = el.querySelector('[data-token]').value.trim();
        if (!v) return toast('トークンを入力してください');
        await db.kvSet('tpdbToken', v);
        saved = true; failedAt = 0; generation++; status = '';
        this.render(el);
        toast('保存しました');
        setTimeout(matchPerformers, 500);
      };
      el.querySelector('[data-act="delete"]').onclick = async () => {
        await db.kvSet('tpdbToken', '');
        saved = false; generation++; status = '';
        this.render(el);
      };
    },
  });
}
