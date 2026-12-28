// テレビ（Google TV の Video Finder アプリ）用の、お気に入りだけを並べて再生する画面
//
// - iPhone の PWA が同期サーバーに預けたお気に入り（暗号化済み）を、同期コードで読んで並べるだけ。収集はしない。
// - 同期コードは iPhone から受け取る: この画面に出す 8 桁の数字を iPhone で入力すると、サーバー経由で届く。
// - 再生は、お気に入りの行に入っている掲載元（WordPress）から本文を取り、埋め込みプレイヤーを画面いっぱいに開く。
// - 操作は方向キーと決定・戻るだけ。アプリの戻るキーは window.vfBack を呼ぶ（ブラウザでは history の戻るで閉じる）。
// - アプリ 0.6 以降はネイティブ再生: iframe を隠したまま読み込み、アプリがプレイヤーの動画（.m3u8）を拾えたら
//   アプリの再生画面で流す（window.vfNative に watch を送る）。数秒で拾えなければ iframe をそのまま見せる。

import { SYNC_URL, newPairCode, normalizeSecret, docIdOf, keyOf, decryptDoc } from '../js/sync-core.js';
import { scriptPlayerOf, videopackUrls, isMediaFile, secureMedia } from '../js/embed-core.js';
import { siteKind, siteRegion } from '../js/site-kinds.js';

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
// 1 つのプレイヤーで待つ時間。JW Player 系は 3 秒ほど、dood 系は 5 秒ほどで拾える
const NATIVE_WAIT_MS = 8000;
let nativeTimer = 0;
// 開いたときに自動で選んだプレイヤーで拾えなければ、次のプレイヤーを自動で試す（利用者がボタンで選んだときはしない）
let autoTry = false;
let curEmbeds = [];
let watchIdx = -1; // アプリに拾ってもらっているプレイヤーの番号（curEmbeds の何番目か）
const tellNative = (o) => { try { window.vfNative?.postMessage(JSON.stringify(o)); } catch { /* 古いアプリ */ } };

// iframe を隠して「準備中」を出し、アプリに動画を拾ってもらう。拾えなければ iframe を見せる
function watchNative() {
  if (!window.vfNative || webOnly) return false;
  clearTimeout(nativeTimer);
  $('player').classList.add('waiting');
  document.title = 'Video Finder TV 準備中'; // 準備中は決定キーを iframe に送らない（アプリは「再生中」の間だけ送る）
  tellNative({ t: 'watch', title: curRow?.title || '', key: curRow?.key || '', shelf: shelfData() });
  const u = $('frame').querySelector('iframe')?.dataset.u;
  const i = curEmbeds.indexOf(u);
  watchIdx = i;
  $('wait-sub').textContent = curEmbeds.length > 1 && i >= 0 ? `再生の準備中…（プレイヤー ${i + 1}）` : '再生の準備中…';
  nativeTimer = setTimeout(() => {
    tellNative({ t: 'unwatch' });
    if (autoTry && i >= 0 && i + 1 < curEmbeds.length) { mount(curEmbeds[i + 1], true); return; } // 次のプレイヤーへ
    autoTry = false;
    stopWaiting();
    if (curRow) forgetEmbeds(curRow.key); // 古い一覧かもしれないので、次は取り直す
    if (showChooser()) return;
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
  if (curRow && curEmbeds[watchIdx]) rememberPlayer(curRow.key, curEmbeds[watchIdx]);
  stopWaiting();
  if (!$('player').hidden) closePlayer();
};

// アプリで再生できなかった: iframe のプレイヤーで開き直す
// 次のプレイヤーがあれば、先にそれをアプリの再生画面で試す
window.vfNativeFailed = () => {
  if (!curRow) return;
  if (watchIdx >= 0 && watchIdx + 1 < curEmbeds.length) openPlayer(curRow, lastFocus, false, watchIdx + 1);
  else openPlayer(curRow, lastFocus, true);
};

// 再生画面の棚で選んだ動画を開く（アプリ 0.10 以降）。一覧のフォーカスもその動画へ移す
window.vfPlayKey = (key) => {
  const row = items.find((r) => r.key === key);
  if (!row) return;
  for (let r = 0; r < rows.length; r++) {
    const c = rows[r].list.findIndex((x) => x.key === key);
    if (c >= 0) { focusAt(r, c); break; }
  }
  openPlayer(row, cardAt(cur.r, cur.c));
};

// アプリの再生画面の「他の動画」の棚: 一覧と同じ列を、題名・サムネイルだけにして渡す
function shelfData() {
  return rows.map((row) => ({
    title: row.title,
    list: row.list.map((r) => ({ k: r.key, t: r.title || r.code || '', i: (r.thumb && safeUrl(r.thumb)) || '' })),
  }));
}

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

// 一覧は今どきのテレビアプリの形: 上にフォーカス中の動画の大きな紹介（ヒーロー）、下に横並びの列。
// 列は「続きから見る」「最近お気に入りに追加」、スタジオごと、「その他」。
// フォーカスは自前で動かす（列 r と列内の位置 c）。列は縦に、カードは横に transform で送る（スクロールは使わない）
let rows = [];                 // [{ id, title, list: [row] }]
const cur = { r: 0, c: 0 };    // フォーカス中の列・位置
const colMem = new Map();      // 列 id -> 最後にいた位置（列を行き来しても戻る）
let resume = {};               // アプリが渡す「続きから」: key -> { p: 位置ms, d: 長さms, t: 最後に見た時刻 }

const isOverseas = (r) => (r.src || []).some((s) => siteRegion(s.u) === 'overseas');
const isStudio = (s) => s && !/^[\d\s-]+$/.test(s);
const fmtTime = (ms) => {
  const t = Math.floor(ms / 1000), h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = t % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
};

function buildRows() {
  const out = [];
  const byKey = new Map(items.map((r) => [r.key, r]));
  const cont = Object.entries(resume).filter(([k]) => byKey.has(k)).sort((a, b) => b[1].t - a[1].t).map(([k]) => byKey.get(k));
  if (cont.length) out.push({ id: 'resume', title: '続きから見る', list: cont });
  out.push({ id: 'new', title: '最近お気に入りに追加', list: items.slice(0, 20) });
  const abroad = items.filter(isOverseas);
  if (abroad.length) out.push({ id: 'overseas', title: '海外', list: abroad });
  const groups = new Map();
  for (const r of items.filter((x) => !isOverseas(x))) {
    const s = isStudio(r.studio) ? r.studio : '';
    if (!groups.has(s)) groups.set(s, []);
    groups.get(s).push(r);
  }
  const other = [];
  for (const [s, list] of [...groups].sort((a, b) => b[1].length - a[1].length)) {
    if (s && list.length >= 2) out.push({ id: 's:' + s, title: s, list });
    else other.push(...list);
  }
  if (other.length) out.push({ id: 'other', title: 'その他', list: other });
  return out;
}

function cardHtml(r, ri, ci) {
  const rs = resume[r.key];
  const pct = rs && rs.d > 0 ? Math.min(100, Math.round((rs.p / rs.d) * 100)) : 0;
  return `<button class="card" tabindex="-1" data-r="${ri}" data-c="${ci}">
      <div class="thumb">${r.thumb ? `<img src="${esc(safeUrl(r.thumb) || '')}" loading="lazy" alt="">` : ''}${pct ? `<i class="prog"><b style="width:${pct}%"></b></i>` : ''}</div>
      <div class="t">${esc(r.title || r.code || '（無題）')}</div>
    </button>`;
}

function render() {
  const keepKey = rows[cur.r]?.list[cur.c]?.key;
  const keepRow = rows[cur.r]?.id;
  rows = buildRows();
  $('rows-inner').innerHTML = rows.map((row, ri) => `
    <section class="row" data-r="${ri}">
      <h3>${esc(row.title)} <span class="muted">${row.list.length}</span></h3>
      <div class="track">${row.list.map((r, ci) => cardHtml(r, ri, ci)).join('')}</div>
    </section>`).join('');
  $('list-state').textContent = items.length ? '' : 'お気に入りがまだありません。iPhone でお気に入りに追加すると、ここに出ます。';
  // 前にいた列・動画にできるだけ戻す
  const r = Math.max(0, rows.findIndex((x) => x.id === keepRow));
  let c = rows[r] ? rows[r].list.findIndex((x) => x.key === keepKey) : -1;
  if (c < 0) c = Math.min(colMem.get(rows[r]?.id) || 0, (rows[r]?.list.length || 1) - 1);
  cur.r = r; cur.c = Math.max(0, c);
}

const cardAt = (r, c) => $('rows-inner').querySelector(`.card[data-r="${r}"][data-c="${c}"]`);

function focusAt(r, c) {
  if (!rows.length || !items.length) { $('reload').focus(); return; }
  r = Math.max(0, Math.min(rows.length - 1, r));
  c = Math.max(0, Math.min(rows[r].list.length - 1, c));
  const dir = r === cur.r ? Math.sign(c - cur.c) : 0; // 横に動いたときだけ、紹介欄をその向きからすべらせる
  cur.r = r; cur.c = c;
  colMem.set(rows[r].id, c);
  const card = cardAt(r, c);
  if (!card) return;
  card.focus({ preventScroll: true });
  // 縦: フォーカス中の列を一番上に。横: フォーカス中のカードを左端に（右端を越えて送らない）
  const rowEl = card.closest('.row');
  $('rows-inner').style.transform = `translateY(${-rowEl.offsetTop}px)`;
  const track = rowEl.querySelector('.track');
  const pad = track.firstElementChild.offsetLeft;
  const max = Math.max(0, track.scrollWidth - rowEl.clientWidth);
  track.style.transform = `translateX(${-Math.min(max, card.offsetLeft - pad)}px)`;
  setHero(rows[r].list[c], dir);
}
const focusCard = () => focusAt(cur.r, cur.c);

let heroTimer = 0;
let heroKey = '';
let heroAt = 0;   // 前に紹介欄を替えようとした時刻（押し続けているかの判定）
const EASE = 'cubic-bezier(.2,0,0,1)';   // 動きのカーブ（Material の emphasized decelerate。速く動き出し、ゆっくり止まる）
// 大きな画像の切り替え: 新しい画像を読み終えて（decode）から、押した方向から少しすべり込ませつつ前の画像の上にフェードで重ねる。
// 読み終わる前に重ねると、テレビでは描画が一瞬止まってカクつくため。
function heroImage(src, dx = 0) {
  const box = $('hero-pic');
  if (box.dataset.src === src) return;
  box.dataset.src = src;
  const retire = (keep) => [...box.children].forEach((o) => {
    if (o === keep || o.classList.contains('off')) return;
    o.classList.remove('on'); o.classList.add('off');
    setTimeout(() => o.remove(), 450);
  });
  if (!src) return retire(null);
  const img = new Image();
  img.className = 'hero-img';
  img.alt = '';
  img.style.setProperty('--dx', `${dx}px`);
  img.src = src;
  const show = () => {
    if (box.dataset.src !== src) return; // 待つ間に別の動画へ移った
    box.appendChild(img);
    retire(img);
    requestAnimationFrame(() => requestAnimationFrame(() => img.classList.add('on')));
  };
  (img.decode ? img.decode() : new Promise((ok, ng) => { img.onload = ok; img.onerror = ng; }))
    .then(show, () => { if (box.dataset.src === src) retire(null); });
}
function setHero(r, dir = 0) {
  clearTimeout(heroTimer);
  // 1 回ずつ押したときはすぐ替える。押し続けているときは、止まってから替える（毎回大きな画像を読まない）
  const now = performance.now();
  const wait = now - heroAt < 220 ? 160 : 0;
  heroAt = now;
  heroTimer = setTimeout(() => {
    const same = heroKey === (r ? r.key : '');
    heroKey = r ? r.key : '';
    const thumb = (r && r.thumb && safeUrl(r.thumb)) || '';
    const saved = r ? readLs(LS_INFO)[r.key] : null;
    heroImage((saved && saved.i) || thumb, dir * 28);
    $('hero-desc').textContent = (saved && saved.d) || '';
    if (r) {
      prefetchEmbeds(r);
      infoOf(r).then((v) => {
        if (heroKey !== r.key) return;
        if (v.i) heroImage(v.i);   // 同じ動画の画像の差し替えは、すべらせずにフェードだけ
        if ($('hero-desc').textContent !== (v.d || '')) {
          $('hero-desc').textContent = v.d || '';
          $('hero-desc').animate([{ opacity: 0 }, { opacity: 1 }], { duration: 260, easing: 'ease-out' });
        }
      }).catch(() => {});
    }
    $('hero-title').textContent = r ? (r.title || r.code || '') : '';
    $('hero-meta').textContent = r ? [r.code, isStudio(r.studio) ? r.studio : ''].filter(Boolean).join('　·　') : '';
    const rs = r && resume[r.key];
    $('hero-sub').textContent = rs && rs.d > 0 ? `▶ 続きから再生　${fmtTime(rs.p)} / ${fmtTime(rs.d)}` : '';
    // 文字も同じ向きから少しすべり込ませる（画像より短く、先に落ち着く）
    if (!same) $('hero-body').animate(
      [{ opacity: 0, transform: `translateX(${dir * 14}px)` }, { opacity: 1, transform: 'none' }],
      { duration: 300, easing: EASE });
  }, wait);
}

// アプリ（PlayerActivity）が覚えている「続きから」を受け取る（アプリ 0.7 以降が、起動時と再生画面から戻ったときに呼ぶ）
window.vfSetResume = (map) => {
  resume = map && typeof map === 'object' ? map : {};
  if ($('list').hidden) return;
  const onCard = document.activeElement?.classList.contains('card');
  render();
  // 一覧を開いてまだ動かしていなければ、先頭（続きから見る）から始める
  if (!touched && onCard && $('player').hidden) focusAt(0, 0);
  else if (onCard && $('player').hidden) focusCard();
};
let touched = false; // 一覧を開いてから矢印・決定キーを押したか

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
    render();
    if (onCard && $('player').hidden) focusCard();
    setTimeout(warmInfo, 2000); // 増えた動画のぶん
  } catch (err) {
    $('list-state').textContent = err.message || '読み込めませんでした';
  }
}

function showList() {
  $('pair').hidden = true;
  $('list').hidden = false;
  try { items = JSON.parse(localStorage.getItem(LS_CACHE) || '[]'); } catch { items = []; }
  render();
  focusAt(0, 0);
  touched = false;
  tellNative({ t: 'resume' }); // アプリに「続きから見る」の位置を教えてもらう
  refresh();
  setTimeout(warmInfo, 3000);
}

document.addEventListener('keydown', (e) => {
  if (!$('player').hidden || $('list').hidden) return;
  touched = true;
  const dir = { ArrowLeft: 'l', ArrowRight: 'r', ArrowUp: 'u', ArrowDown: 'd' }[e.key];
  if (!dir) return;
  e.preventDefault();
  const a = document.activeElement;
  if (!a || !a.classList.contains('card')) {
    // 上のボタン（更新。接続を解除は隠している）
    const btns = [$('reload'), $('unpair')].filter((b) => !b.hidden);
    const i = btns.indexOf(a);
    if (dir === 'l' && i > 0) btns[i - 1].focus();
    else if (dir === 'r' && i >= 0 && i < btns.length - 1) btns[i + 1].focus();
    else if (dir === 'd' || i < 0) focusCard();
    return;
  }
  if (dir === 'l') focusAt(cur.r, cur.c - 1);
  else if (dir === 'r') focusAt(cur.r, cur.c + 1);
  else if (dir === 'u') { if (cur.r === 0) $('reload').focus(); else focusAt(cur.r - 1, colMem.get(rows[cur.r - 1].id) || 0); }
  else if (cur.r < rows.length - 1) focusAt(cur.r + 1, colMem.get(rows[cur.r + 1].id) || 0);
});

$('rows-inner').addEventListener('click', (e) => {
  const card = e.target.closest('.card');
  if (!card) return;
  focusAt(+card.dataset.r, +card.dataset.c);
  openPlayer(rows[cur.r].list[cur.c], card);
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
    ...videopackUrls(html).map((u) => safeUrl(u, base)), // 動画ファイルの直リンク
    ...[...doc.querySelectorAll('video[src], video source[src]')].map((v) => safeUrl(v.getAttribute('src'), base)),
  ].filter(Boolean).map(secureMedia);
}

// プレイヤー一覧の保存（動画ごと）。開くたびに掲載元の記事を取りにいかずに済むようにする。
// 7 日で取り直す。全部のプレイヤーで再生できなかったときも捨てる（forgetEmbeds）
const LS_EMBEDS = 'vf-tv-embeds';
const EMBEDS_TTL = 7 * 24 * 3600 * 1000;
const embedMem = new Map(); // key -> Promise<string[]>（取得中も含む）
const readLs = (k) => { try { return JSON.parse(localStorage.getItem(k) || '{}') || {}; } catch { return {}; } };
function saveEmbeds(key, list) {
  const all = readLs(LS_EMBEDS);
  all[key] = { e: list, t: Date.now() };
  // お気に入りから外れた動画の分は捨てる
  const keep = new Set(items.map((r) => r.key));
  for (const k of Object.keys(all)) if (!keep.has(k)) delete all[k];
  try { localStorage.setItem(LS_EMBEDS, JSON.stringify(all)); } catch { /* 容量オーバーは諦める */ }
}
function forgetEmbeds(key) {
  embedMem.delete(key);
  const all = readLs(LS_EMBEDS);
  if (all[key]) { delete all[key]; localStorage.setItem(LS_EMBEDS, JSON.stringify(all)); }
}
// 動画の URL に期限があるサイトは、保存を使わず毎回取り直す
const isVolatile = (row) => (row.src || []).some((s) => siteKind(s.u).volatile);
function cachedEmbeds(row) {
  if (isVolatile(row)) return fetchEmbeds(row);
  if (embedMem.has(row.key)) return embedMem.get(row.key);
  const saved = readLs(LS_EMBEDS)[row.key];
  let p;
  if (saved && Array.isArray(saved.e) && saved.e.length && Date.now() - saved.t < EMBEDS_TTL) p = Promise.resolve(saved.e);
  else {
    p = fetchEmbeds(row).then((list) => { if (list.length) saveEmbeds(row.key, list); else embedMem.delete(row.key); return list; });
  }
  embedMem.set(row.key, p);
  return p;
}
// フォーカスが止まった動画のぶんを先に取っておく（方向キーを押し続けている間は取らない）
let prefetchTimer = 0;
function prefetchEmbeds(row) {
  clearTimeout(prefetchTimer);
  if (!row.src || !row.src.length || embedMem.has(row.key)) return;
  prefetchTimer = setTimeout(() => cachedEmbeds(row).catch(() => embedMem.delete(row.key)), 400);
}
const embedsOf = (row) => cachedEmbeds(row);

// 前回アプリの再生画面で開けたプレイヤー（動画ごと）。次はそれを先に試す
const LS_PLAYER = 'vf-tv-player';
function rememberPlayer(key, url) {
  const all = readLs(LS_PLAYER);
  all[key] = url;
  const keep = new Set(items.map((r) => r.key));
  for (const k of Object.keys(all)) if (!keep.has(k)) delete all[k];
  try { localStorage.setItem(LS_PLAYER, JSON.stringify(all)); } catch { /* 諦める */ }
}
function withLastFirst(key, embeds) {
  const last = readLs(LS_PLAYER)[key];
  const i = embeds.indexOf(last);
  return i > 0 ? [last, ...embeds.slice(0, i), ...embeds.slice(i + 1)] : embeds;
}

// ---- 紹介欄の説明文と大きい画像 ----
// 説明文: otokoki.net（PWA の詳細と同じ情報源。CORS 可）を品番で探す。なければ掲載元の本文の段落。
// 画像: 掲載元のサムネイルは 750px の正方形などもあり、大きく出すと粗い。掲載元・otokoki のアイキャッチ・
//   レーベル公式（MEN'S RUSH の 800×450）を実際に読んで、16:9 に切ったときに一番大きいものを使う。
// 結果は動画ごとに保存（見つかれば 14 日、なければ 3 日）
const LS_INFO = 'vf-tv-info';
const OTOKOKI = 'https://otokoki.net/wp-json/wp/v2/';
const infoMem = new Map(); // key -> Promise<{ d, i }>
const htmlDoc = (html) => {
  const doc = new DOMParser().parseFromString(String(html || ''), 'text/html');
  doc.querySelectorAll('br').forEach((br) => br.replaceWith('\n'));
  return doc;
};
const plainUpper = (html) => (htmlDoc(html).body.textContent || '').normalize('NFKC').toUpperCase();
function codeRe(code) {
  const body = [...String(code).normalize('NFKC').toUpperCase().replace(/[^A-Z0-9]/g, '')].join('[-_ ]?');
  return new RegExp('(?:^|[^A-Z0-9])' + body + '(?![0-9])', 'i');
}
const linkOnly = (p) => {
  const links = [...p.querySelectorAll('a')];
  return links.length > 0 && p.textContent.trim().length - links.reduce((n, a) => n + a.textContent.trim().length, 0) < 6;
};
// 段落を説明文に。リンクだけの段落・短い英字・末尾の「【レーベル】品番」は省く
function paragraphs(html) {
  const doc = htmlDoc(html);
  doc.querySelectorAll('noscript, script, style, button').forEach((el) => el.remove()); // プレイヤー切り替えの案内などは説明ではない
  const out = [...doc.querySelectorAll('p')]
    .filter((p) => !p.querySelector('iframe') && !linkOnly(p))
    .map((p) => p.textContent.replace(/\s+/g, ' ').trim())
    .filter((t) => t.length > 1 && !/^(links?v?\d*|link\s*\|.*|download|streaming|mirror\s*\d*|[a-z]{1,12}\d*|no playback sources available.*)$/i.test(t));
  if (out.length) out[out.length - 1] = out[out.length - 1].replace(/\s*(?:【[^】]*】)?\s*(?=[A-Z0-9_-]*\d)[A-Z]{2,}[A-Z0-9]*(?:[-_][A-Z0-9]+)+\s*$/i, '').trim();
  return out.filter(Boolean).join(' ');
}
const getJson = async (url) => {
  const res = await fetch(url, { referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  return res.json();
};
// 画像を読んで、16:9 に切り抜いたときの横幅を返す（読めなければ 0）
const probeImage = (u) => new Promise((ok) => {
  if (!u) return ok(0);
  const im = new Image();
  const t = setTimeout(() => ok(0), 10000);
  im.referrerPolicy = 'no-referrer';
  im.onload = () => { clearTimeout(t); ok(Math.min(im.naturalWidth, Math.round(im.naturalHeight * 16 / 9))); };
  im.onerror = () => { clearTimeout(t); ok(0); };
  im.src = u;
});
// 品番からレーベル公式の大きい画像の URL（PWA の details/previews.js と同じ規則）
function officialImage(rawCode) {
  const m = String(rawCode || '').normalize('NFKC').toUpperCase().replace(/[_-]DL$/, '')
    .match(/^([A-Z]{2,8})[-_ ]?([A-Z]{0,6}[-_]?\d{2,8})$/);
  if (!m) return '';
  const code = m[1].toLowerCase() + '-' + m[2].toLowerCase().replace(/_/g, '-');
  return `https://img.mensrush.tv/goods/${code}_dl/${code}_dl.webp`;
}
async function bestImage(cands) {
  const list = [...new Set(cands.filter(Boolean))];
  const sizes = await Promise.all(list.map(probeImage));
  let best = '', w = 0;
  list.forEach((u, k) => { if (sizes[k] > w) { w = sizes[k]; best = u; } });
  return best;
}
async function fetchInfo(row) {
  let d = '', i = '', hit = false;
  if (row.code) {
    const url = new URL(OTOKOKI + 'posts');
    url.searchParams.set('search', row.code);
    url.searchParams.set('per_page', '5');
    url.searchParams.set('_fields', 'title,content,featured_media');
    const re = codeRe(row.code);
    const post = (await getJson(url)).find((p) => re.test(plainUpper(p.title.rendered + '\n' + p.content.rendered)));
    if (post) {
      hit = true;
      d = paragraphs(post.content.rendered);
      if (post.featured_media) {
        try { i = safeUrl((await getJson(`${OTOKOKI}media/${post.featured_media}?_fields=source_url`)).source_url) || ''; } catch { /* 画像なし */ }
      }
    }
  }
  if (!d) {
    for (const s of (row.src || []).filter((x) => siteRegion(x.u) !== 'overseas')) { // 海外の掲載元の本文は宣伝文だけ
      try {
        const url = new URL('wp-json/wp/v2/posts/' + s.p, s.u.endsWith('/') ? s.u : s.u + '/');
        url.searchParams.set('_fields', 'content');
        d = paragraphs(((await getJson(url)).content || {}).rendered);
        if (d) break;
      } catch { /* 次の掲載元 */ }
    }
  }
  const thumb = (row.thumb && safeUrl(row.thumb)) || '';
  const best = await bestImage([thumb, i, officialImage(row.code)]);
  return { d: d.slice(0, 400), i: best !== thumb ? best : '', ok: hit || !!d };
}
function infoOf(row) {
  if (infoMem.has(row.key)) return infoMem.get(row.key);
  const saved = readLs(LS_INFO)[row.key];
  let p;
  if (saved && Date.now() - saved.t < (saved.ok ? 14 : 3) * 24 * 3600 * 1000) p = Promise.resolve(saved);
  else {
    p = fetchInfo(row).then((v) => {
      const all = readLs(LS_INFO);
      all[row.key] = { ...v, t: Date.now() };
      const keep = new Set(items.map((r) => r.key));
      for (const k of Object.keys(all)) if (!keep.has(k)) delete all[k];
      try { localStorage.setItem(LS_INFO, JSON.stringify(all)); } catch { /* 諦める */ }
      return v;
    }, (e) => { infoMem.delete(row.key); throw e; });
  }
  infoMem.set(row.key, p);
  return p;
}
// 一覧を開いたら、まだの動画のぶんを裏で 1 件ずつ取っておく（フォーカスしたときにすぐ出せるように）
let warming = false;
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
async function warmInfo() {
  if (warming) return;
  warming = true;
  try {
    for (const r of [...new Set(rows.flatMap((x) => x.list))]) {
      while (!$('player').hidden) await sleep(3000); // 再生中は通信を譲る
      if (infoMem.has(r.key)) continue;
      try { await infoOf(r); } catch { /* 次へ */ }
      await sleep(150);
    }
  } finally { warming = false; }
}

async function fetchEmbeds(row) {
  const out = [];
  for (const s of row.src || []) {
    try {
      const url = new URL(`wp-json/wp/v2/${siteKind(s.u).type}/${s.p}`, s.u.endsWith('/') ? s.u : s.u + '/');
      url.searchParams.set('_fields', 'content,playbacks');
      const res = await fetch(url, { referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(20000) });
      if (!res.ok) continue;
      const data = await res.json();
      const html = ((data.content && data.content.rendered) || '') + '\n' + (typeof data.playbacks === 'string' ? data.playbacks : '');
      for (const u of parseEmbeds(html, s.l || s.u)) if (!out.includes(u)) out.push(u);
    } catch { /* 次の掲載元を試す */ }
  }
  return out;
}

// 再生が始まるまでの速さの順（2026-12 に実機の TV で測った値）。小さいほど先に試し、「プレイヤー 1」にする。
//  0: JW Player（excellentpeacock / voe / morencius）。アプリが JS から再生を始めて HLS を拾う（約 2.6 秒）
//  1: dood 系。video に入る MP4 を拾う。Cloudflare の確認が挟まって約 5 秒かかり、削除済みのことも多い
//  2: streamtape。再生ボタンを押してから MP4 を読む（約 3 秒）
//  4: 一覧にないプレイヤー
//  9: netu 系（hqq.tv と、その見た目違いの v.gayvidsclub / player.javboys.net）。アプリの再生画面では拾えず、iframe でも遅い
const PLAYER_SPEED = [
  [/(^|\.)(excellentpeacock\.site|voe\.sx|morencius\.com)$/, 0],
  [/(^|\.)(dood\.[a-z]+|doodstream\.com|d000d\.com|ds2play\.com|playmogo\.com|my3cloud\.com)$/, 1],
  [/(^|\.)streamtape\.(com|to|net)$/, 2],
  [/(^|\.)(hqq\.(tv|to)|netu\.tv|v\.gayvidsclub\.com|player\.javboys\.net)$/, 9],
];
function playerSpeed(u) {
  let host = '';
  try { host = new URL(u).hostname; } catch { return 4; }
  for (const [re, n] of PLAYER_SPEED) if (re.test(host)) return n;
  return 4;
}
const bySpeed = (embeds) => embeds.map((u, i) => [playerSpeed(u), i, u]).sort((a, b) => a[0] - b[0] || a[1] - b[1]).map((x) => x[2]);

let playToken = 0;
let webOnly = false; // true: アプリの再生画面を使わない（そちらで再生できなかったとき）
async function openPlayer(row, card, web = false, start = 0) {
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
  const thumb = (row.thumb && safeUrl(row.thumb)) || '';
  const bg = thumb ? `url("${thumb.replace(/["\\]/g, '')}")` : '';
  $('wait-bg').style.backgroundImage = bg;
  $('wait-thumb').style.backgroundImage = bg;
  // アプリで開くときは、プレイヤー一覧を取る間から準備中の画面を出す
  if (window.vfNative && !web) $('player').classList.add('waiting');
  $('wait-title').textContent = row.title || row.code || '';
  $('wait-sub').textContent = '再生の準備中…';
  $('bar').innerHTML = '';
  if (!history.state?.player) history.pushState({ player: true }, '');
  if (!row.src || !row.src.length) {
    stopWaiting();
    $('frame').innerHTML = '<div class="msg">再生先の情報がありません。iPhone で一度この動画を開いてから、同期し直してください</div>';
    return;
  }
  // 前回開けたプレイヤー → 速く再生できるプレイヤーの順
  const embeds = withLastFirst(row.key, bySpeed(await embedsOf(row)));
  if (token !== playToken || $('player').hidden) return;
  if (!embeds.length) {
    stopWaiting();
    $('frame').innerHTML = '<div class="msg">プレイヤーが見つかりませんでした（戻るで一覧へ）</div>';
    return;
  }
  // プレイヤーが複数あるときは、切り替えボタンにフォーカスを置いて選ばせる（決定でプレイヤーへ移る）。
  // プレイヤーへ移ったらボタンを隠す（#player.playing）。選び直すには戻るで一覧から開き直す
  const many = embeds.length > 1;
  const auto = !many || (!!window.vfNative && !webOnly);
  curEmbeds = embeds;
  autoTry = auto && many;
  if (auto) setPlaying(true);
  mount(embeds[Math.min(start, embeds.length - 1)], auto);
  if (many) {
    $('bar').innerHTML = embeds.map((u, i) => `<button class="btn" data-u="${esc(u)}">プレイヤー ${i + 1}</button>`).join('');
    $('bar').querySelectorAll('.btn').forEach((b) => {
      b.onclick = () => {
        autoTry = false;
        const f = $('frame').querySelector('iframe');
        setPlaying(true);
        if (isMediaFile(b.dataset.u)) return mountMedia(b.dataset.u);
        if (f && f.dataset.u === b.dataset.u) { if (!watchNative()) f.focus(); } else mount(b.dataset.u, true);
      };
    });
    if (!auto) $('bar').querySelector('.btn').focus();
  }
}

// プレイヤーの切り替えボタンを出して選ばせる（ボタンが無ければ false）。
// 今のプレイヤーの次のボタンにフォーカスを置く
function showChooser() {
  const btns = [...$('bar').querySelectorAll('.btn')];
  if (!btns.length) return false;
  setPlaying(false);
  const u = $('frame').querySelector('iframe')?.dataset.u;
  const i = btns.findIndex((b) => b.dataset.u === u);
  btns[(i + 1) % btns.length].focus();
  return true;
}

// 再生中（プレイヤーにフォーカスがある）ことを、アプリ（MainActivity）に題名で知らせる。
// アプリは再生中の決定ボタンを画面中央のタップに変える
function setPlaying(on) {
  $('player').classList.toggle('playing', on);
  document.title = on ? 'Video Finder TV 再生中' : 'Video Finder TV';
}

// 動画ファイルをアプリの再生画面で直接流せるのは、アプリ 0.13 以降
const APP_VERSION = +((navigator.userAgent.match(/VideoFinderTV\/0\.(\d+)/) || [])[1] || 0);
const canPlayDirect = () => !!window.vfNative && APP_VERSION >= 13 && !webOnly;

function mountMedia(url) {
  stopWaiting();
  tellNative({ t: 'mount' });
  if (canPlayDirect()) {
    watchIdx = curEmbeds.indexOf(url);
    $('player').classList.add('waiting');
    document.title = 'Video Finder TV 準備中';
    $('wait-sub').textContent = '再生の準備中…';
    tellNative({ t: 'play', url, title: curRow?.title || '', key: curRow?.key || '', shelf: shelfData() });
    $('frame').innerHTML = '';
    return;
  }
  // ブラウザ・古いアプリ: このページの video で再生する（決定キーは画面の中央を押すので、再生・一時停止になる）
  const v = document.createElement('video');
  v.controls = true; v.autoplay = true; v.playsInline = true;
  v.addEventListener('error', () => { $('frame').innerHTML = '<div class="msg">この動画は再生できませんでした（戻るで一覧へ）</div>'; });
  v.dataset.u = url;
  v.src = url;
  $('frame').replaceChildren(v);
  setPlaying(true);
  v.focus();
}

function mount(url, focus) {
  if (isMediaFile(url)) return mountMedia(url);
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
  autoTry = false;
  stopWaiting();
  tellNative({ t: 'unwatch' });
  $('player').hidden = true;
  document.body.classList.remove('player-open');
  setPlaying(false);
  $('frame').innerHTML = '';
  $('bar').innerHTML = '';
  focusCard(); // 開く前にいたカードへ戻る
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
