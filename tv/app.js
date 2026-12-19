// テレビ（Google TV の Video Finder アプリ）用の、お気に入りだけを並べて再生する画面
//
// - iPhone の PWA が同期サーバーに預けたお気に入り（暗号化済み）を、同期コードで読んで並べるだけ。収集はしない。
// - 同期コードは iPhone から受け取る: この画面に出す 8 桁の数字を iPhone で入力すると、サーバー経由で届く。
// - 再生は、お気に入りの行に入っている掲載元（WordPress）から本文を取り、埋め込みプレイヤーを画面いっぱいに開く。
// - 操作は方向キーと決定・戻るだけ。アプリの戻るキーは window.vfBack を呼ぶ（ブラウザでは history の戻るで閉じる）。
// - アプリ 0.6 以降はネイティブ再生: iframe を隠したまま読み込み、アプリがプレイヤーの動画（.m3u8）を拾えたら
//   アプリの再生画面で流す（window.vfNative に watch を送る）。数秒で拾えなければ iframe をそのまま見せる。

import { SYNC_URL, newPairCode, normalizeSecret, docIdOf, keyOf, decryptDoc } from '../js/sync-core.js';
import { scriptPlayerOf } from '../js/embed-core.js';

const LS_SECRET = 'vf-tv-secret';
const LS_CACHE = 'vf-tv-cache';
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const safeUrl = (u, base) => {
  try { const x = new URL(String(u || '').trim(), base); return /^https?:$/.test(x.protocol) ? x.href : null; } catch { return null; }
};

let items = [];
let lastFocus = null;
let lastKey = '';
let curRow = null;

// ---- アプリ（ネイティブ再生）とのやり取り ----
// window.vfNative はアプリが GitHub Pages のこの画面にだけ用意する連絡口（ブラウザで開いたときは無い）
const NATIVE_WAIT_MS = 10000;
let nativeTimer = 0;
const tellNative = (o) => { try { window.vfNative?.postMessage(JSON.stringify(o)); } catch { /* 古いアプリ */ } };

// iframe を隠して「準備中」を出し、アプリに動画を拾ってもらう。拾えなければ iframe を見せる
function watchNative() {
  if (!window.vfNative || webOnly) return false;
  clearTimeout(nativeTimer);
  $('player').classList.add('waiting');
  document.title = 'Video Finder TV 準備中'; // 準備中は決定キーを iframe に送らない（アプリは「再生中」の間だけ送る）
  tellNative({ t: 'watch', title: curRow?.title || '', key: curRow?.key || '' });
  nativeTimer = setTimeout(() => {
    tellNative({ t: 'unwatch' });
    stopWaiting();
    setPlaying(true);
    $('frame').querySelector('iframe')?.focus();
  }, NATIVE_WAIT_MS);
  return true;
}

function stopWaiting() {
  clearTimeout(nativeTimer);
  $('player').classList.remove('waiting');
}

// アプリの再生画面が開いた: この画面は一覧へ戻しておく（戻ってきたら一覧）
window.vfNativeOpened = () => {
  stopWaiting();
  if (!$('player').hidden) closePlayer();
};

// アプリで再生できなかった: iframe のプレイヤーで開き直す
window.vfNativeFailed = () => {
  if (curRow) openPlayer(curRow, lastFocus, true);
};

// ---- つなぐ ----

let pairTimer = 0;
function showPair() {
  $('list').hidden = true;
  $('pair').hidden = false;
  let code = newPairCode();
  let startedAt = Date.now();
  $('pair-code').textContent = code.replace(/(\d{4})(\d{4})/, '$1 $2');
  clearInterval(pairTimer);
  pairTimer = setInterval(async () => {
    if (Date.now() - startedAt > 290000) { // サーバーのメモは 5 分で消えるので、その前に数字を変える
      code = newPairCode(); startedAt = Date.now();
      $('pair-code').textContent = code.replace(/(\d{4})(\d{4})/, '$1 $2');
    }
    try {
      const res = await fetch(`${SYNC_URL}/v1/pair/${code}`, { cache: 'no-store' });
      if (!res.ok) return;
      const secret = normalizeSecret((await res.json()).secret);
      if (!secret) return;
      clearInterval(pairTimer);
      localStorage.setItem(LS_SECRET, secret);
      showList();
    } catch {
      $('pair-state').textContent = '通信できません。ネットワークを確かめてください';
    }
  }, 3000);
}

// ---- 一覧 ----

async function load(secret) {
  const [id, key] = await Promise.all([docIdOf(secret), keyOf(secret)]);
  const res = await fetch(`${SYNC_URL}/v1/doc/${id}`, { cache: 'no-store' });
  if (!res.ok) throw new Error(`同期サーバーに接続できません（HTTP ${res.status}）`);
  const cur = await res.json();
  if (!cur.blob) return [];
  const doc = await decryptDoc(key, cur.blob);
  return Object.values(doc.items).sort((a, b) => b.addedAt - a.addedAt);
}

function render() {
  $('count').textContent = items.length ? `${items.length} 件` : '';
  const grid = $('grid');
  grid.innerHTML = items.map((r, i) => `
    <button class="card" data-i="${i}">
      ${r.thumb ? `<img class="thumb" src="${esc(safeUrl(r.thumb) || '')}" loading="lazy" alt="">` : '<div class="thumb"></div>'}
      <div class="t">${esc(r.title || r.code || '（無題）')}</div>
      <div class="c">${esc([r.code, r.studio].filter(Boolean).join(' · '))}</div>
    </button>`).join('');
  if (!items.length) $('list-state').textContent = 'お気に入りがまだありません。iPhone でお気に入りに追加すると、ここに出ます。';
}

async function refresh() {
  const secret = localStorage.getItem(LS_SECRET);
  if (!secret) return showPair();
  $('list-state').textContent = '更新中…';
  try {
    // カードにいた（または一覧が空でボタンにいた）ときだけ、読み直したあとにカードへフォーカスを戻す
    const wasEmpty = !items.length;
    const onCard = wasEmpty || !document.activeElement || document.activeElement === document.body || document.activeElement.classList.contains('card');
    items = await load(secret);
    localStorage.setItem(LS_CACHE, JSON.stringify(items));
    $('list-state').textContent = '';
    render();
    if (onCard && $('player').hidden) focusCard(Math.max(0, items.findIndex((r) => r.key === lastKey)));
  } catch (err) {
    $('list-state').textContent = err.message || '読み込めませんでした';
  }
}

function focusCard(i) {
  const cards = $('grid').querySelectorAll('.card');
  const el = cards[Math.max(0, Math.min(cards.length - 1, i))];
  (el || $('reload')).focus();
}

function showList() {
  $('pair').hidden = true;
  $('list').hidden = false;
  try { items = JSON.parse(localStorage.getItem(LS_CACHE) || '[]'); } catch { items = []; }
  render();
  focusCard(0);
  refresh();
}

// 方向キー: カードの格子を自前で動かす（WebView の自動移動は大きな格子で飛びやすい）
function cols() {
  const cards = $('grid').querySelectorAll('.card');
  if (cards.length < 2) return 1;
  const top = cards[0].offsetTop;
  let n = 0;
  for (const c of cards) { if (c.offsetTop !== top) break; n++; }
  return n || 1;
}

document.addEventListener('keydown', (e) => {
  if (!$('player').hidden) return;
  const a = document.activeElement;
  if (!a || !a.classList.contains('card')) {
    if (e.key === 'ArrowDown' && !$('list').hidden) { e.preventDefault(); focusCard(0); }
    return;
  }
  const i = +a.dataset.i, n = cols();
  const move = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -n, ArrowDown: n }[e.key];
  if (move === undefined) return;
  e.preventDefault();
  const j = i + move;
  if (j < 0) { $('reload').focus(); return; }
  if (j < items.length) focusCard(j);
  const f = document.activeElement;
  if (f && f.classList.contains('card')) f.scrollIntoView({ block: 'nearest' });
});

$('grid').addEventListener('click', (e) => {
  const card = e.target.closest('.card');
  if (card) openPlayer(items[+card.dataset.i], card);
});
$('reload').onclick = refresh;
$('unpair').onclick = () => {
  if (!confirm('このテレビの接続を解除しますか？（iPhone のお気に入りは消えません）')) return;
  localStorage.removeItem(LS_SECRET);
  localStorage.removeItem(LS_CACHE);
  items = [];
  showPair();
};

// ---- 再生 ----

function parseEmbeds(html, base) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  // iframe のほか、切り替えボタンの data-source に書くサイトもある（PWA の source.js と同じ）
  return [
    ...[...doc.querySelectorAll('iframe')].map((f) => safeUrl(f.getAttribute('data-src') || f.getAttribute('data-lazy-src') || f.getAttribute('src'), base)),
    ...[...doc.querySelectorAll('[data-source]')].map((b) => safeUrl(b.getAttribute('data-source'), base)),
    ...[...doc.querySelectorAll('div[id^="07b"]')].map((d) => scriptPlayerOf(d.id)), // スクリプトが差し込む hqq.tv
  ].filter(Boolean);
}

async function embedsOf(row) {
  const out = [];
  for (const s of row.src || []) {
    try {
      const url = new URL('wp-json/wp/v2/posts/' + s.p, s.u.endsWith('/') ? s.u : s.u + '/');
      url.searchParams.set('_fields', 'content');
      const res = await fetch(url, { referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(20000) });
      if (!res.ok) continue;
      const data = await res.json();
      for (const u of parseEmbeds((data.content && data.content.rendered) || '', s.l || s.u)) if (!out.includes(u)) out.push(u);
    } catch { /* 次の掲載元を試す */ }
  }
  return out;
}

let playToken = 0;
let webOnly = false; // true: アプリの再生画面を使わない（そちらで再生できなかったとき）
async function openPlayer(row, card, web = false) {
  if (!row) return;
  curRow = row;
  webOnly = web;
  stopWaiting();
  lastFocus = card;
  lastKey = row.key;
  const token = ++playToken;
  $('player').hidden = false;
  document.body.classList.add('player-open');
  $('frame').innerHTML = '<div class="msg">読み込み中…</div>';
  $('bar').innerHTML = '';
  if (!history.state?.player) history.pushState({ player: true }, '');
  if (!row.src || !row.src.length) {
    $('frame').innerHTML = '<div class="msg">再生先の情報がありません。iPhone で一度この動画を開いてから、同期し直してください</div>';
    return;
  }
  const embeds = await embedsOf(row);
  if (token !== playToken || $('player').hidden) return;
  if (!embeds.length) {
    $('frame').innerHTML = '<div class="msg">プレイヤーが見つかりませんでした（戻るで一覧へ）</div>';
    return;
  }
  // プレイヤーが複数あるときは、切り替えボタンにフォーカスを置いて選ばせる（決定でプレイヤーへ移る）。
  // プレイヤーへ移ったらボタンを隠す（#player.playing）。選び直すには戻るで一覧から開き直す
  const many = embeds.length > 1;
  if (!many) setPlaying(true);
  mount(embeds[0], !many);
  if (many) {
    $('bar').innerHTML = embeds.map((u, i) => `<button class="btn" data-u="${esc(u)}">プレイヤー ${i + 1}</button>`).join('');
    $('bar').querySelectorAll('.btn').forEach((b) => {
      b.onclick = () => {
        const f = $('frame').querySelector('iframe');
        setPlaying(true);
        if (f && f.dataset.u === b.dataset.u) { if (!watchNative()) f.focus(); } else mount(b.dataset.u, true);
      };
    });
    $('bar').querySelector('.btn').focus();
  }
}

// 再生中（プレイヤーにフォーカスがある）ことを、アプリ（MainActivity）に題名で知らせる。
// アプリは再生中の決定ボタンを画面中央のタップに変える
function setPlaying(on) {
  $('player').classList.toggle('playing', on);
  document.title = on ? 'Video Finder TV 再生中' : 'Video Finder TV';
}

function mount(url, focus) {
  const f = document.createElement('iframe');
  f.dataset.u = url;
  f.setAttribute('allow', 'autoplay; fullscreen; encrypted-media');
  f.setAttribute('allowfullscreen', '');
  f.setAttribute('referrerpolicy', 'no-referrer');
  f.src = url;
  stopWaiting();
  tellNative({ t: 'mount' }); // アプリは前の iframe で拾った動画を捨てる
  $('frame').replaceChildren(f);
  if (focus && watchNative()) return;
  if (focus) f.addEventListener('load', () => { if (!$('player').classList.contains('waiting')) f.focus(); }, { once: true });
}

function closePlayer() {
  playToken++;
  stopWaiting();
  tellNative({ t: 'unwatch' });
  $('player').hidden = true;
  document.body.classList.remove('player-open');
  setPlaying(false);
  $('frame').innerHTML = '';
  $('bar').innerHTML = '';
  if (lastFocus && lastFocus.isConnected) lastFocus.focus(); else focusCard(0);
}

addEventListener('popstate', () => { if (!$('player').hidden) closePlayer(); });

// テレビのアプリの戻るキーから呼ばれる（アプリは画面の履歴を使わない。iframe の中の移動で履歴が増えるため）。
// プレイヤーを閉じたら true、閉じるものがなければ false（アプリが終了する）
window.vfBack = () => {
  if ($('player').hidden) return false;
  closePlayer();
  return true;
};

// しばらく裏にいて戻ってきたら、iPhone での変更を取りに行く
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && !$('list').hidden && $('player').hidden) refresh();
});

if (localStorage.getItem(LS_SECRET)) showList(); else showPair();
