// 出演者の画面
//
// - 出演者タブ（#actors）: 正方形の写真を 2 列に並べたグリッド。名前・特徴での検索、体型・特徴タグ・名前あり・お気に入りでの絞り込み、並び順
// - mountActorGrid: そのグリッドの部品（お気に入りのタブの「出演者」でも使う）
// - 詳細ページ（#actor/<id>）: 写真・別名・身長/体重/年齢・タグ・出演作
// - 写真は、一覧に出てきたカードから少しずつ取る（actors.js の enrich。出演作のアイキャッチ画像）
// - カードと詳細の本数は、手元の動画の本数（actors.js の localCountOf / videosOf）
// - お気に入りは actors.js の isFavActor / toggleFavActor。♥ を押すと全部の画面の ♥ が合う（'favactors' イベント）

import { $, esc, toast, wasLoaded, setChips } from '../util.js';
import { on } from '../data.js';
import { actorSummary } from '../actors-core.js';
import {
  allActors, getActor, searchActors, enrich, videosOf, ageOf, isFavActor, toggleFavActor, photoOf,
  localCountOf, isHeadshot, localCountsReady, refreshLocalCounts, syncIndex, loadTagList, actorsWithTag, hasIndex } from '../actors.js';
import { openDetail } from './detail.js';
import { bindSearch, cardHTML } from './feed.js';
import { toggleFav } from '../favorites.js';
import { showHome } from './home.js';
import { activeRegion, syncRegionToggles } from './region.js';
import { bindSwipeBack, slideIn, slideOut, settle } from './nav.js';
import { takeSource, visibleRect, canZoom, zoomIn, zoomOut } from './zoom.js';

const PAGE = 40;
const initial = (a) => (a.display || '?').replace(/[^\p{L}\p{N}]/gu, '').slice(0, 1) || '?';

/** 出演者のタブ・お気に入りなど、出演者のページをたどり始めたページ。どのタブを選んだ表示にするかに使う */
export let actorFrom = '#actors';
let trail = []; // 戻り先 [{ hash, reopen, snap, top }]。reopen は、動画の詳細から来たときにその詳細を開き直す。snap / top は前の出演者のページの写しと位置
let restoreTop = 0; // 戻って描き直すときのスクロール位置
let pushed = false; // 次の描画は、先へ進んだもの（右から入ってくる動きをつける）
let zoomSource = null; // 一覧の写真を押して開くときの、その写真の位置と画像
let zoomedId = null; // 写真から広がって開いたページの出演者（戻るときは、その写真へ縮める）

/** 直前の移動が、出演者のページへ進むものだったか（一度読むと消える） */
export const takePush = () => { const p = pushed; pushed = false; return p; };

const layer = () => $('#view-actor');

/** いまの出演者のページの写しを、層のすぐ下に置く（次のページがこの上に重なる。戻るときに下に見える） */
function makeSnapshot() {
  const el = layer();
  const snap = el.cloneNode(true);
  snap.removeAttribute('id');
  for (const x of snap.querySelectorAll('[id]')) x.removeAttribute('id');
  snap.classList.remove('moving');
  snap.classList.add('snapshot');
  for (const x of snap.querySelectorAll('.thumb, .ag-photo')) x.style.visibility = ''; // 閉じる動きで隠している途中のものは出す
  snap.setAttribute('aria-hidden', 'true');
  snap.inert = true;
  el.before(snap);
  snap.scrollTop = el.scrollTop;
  return snap;
}

/** 出演者のページを離れたら、たどった写しを片づける */
export function dropSnapshots() {
  for (const x of document.querySelectorAll('.actor-layer.snapshot')) x.remove();
  for (const t of trail) t.snap = null;
}

/** 層の下に見えているもの（前の出演者の写し。なければ、開いた元のページ） */
export function underActor() {
  const prev = trail[trail.length - 1];
  return (prev && prev.snap) || document.querySelector('.tab-page:not(.hidden)');
}

/** 出演者のページを、重ねた層に入れる。一覧の写真を押したときはその写真から広がり、ほかは右から入る */
export function enterActor() {
  const source = zoomSource;
  zoomSource = null;
  zoomedId = source ? source.id : null;
  if (source && canZoom(layer())) return zoomIn(layer(), source.rect, null, source.img);
  return slideIn(layer(), underActor());
}

/** 出演者のページへ移る（タブの切り替えと同じく、履歴に積まない） */
export function gotoActor(id, reopen) {
  const from = location.hash || '#actors';
  let snap = null, top = 0;
  if (!/^#actor\//.test(from)) { actorFrom = from; dropSnapshots(); trail = []; }
  else { snap = makeSnapshot(); top = layer().scrollTop; }
  trail.push({ hash: from, reopen, snap, top });
  restoreTop = 0;
  pushed = true;
  const card = takeSource();
  const photo = card && card.matches('.ag-card') && +card.dataset.actor === id ? card.querySelector('.ag-photo') : null;
  zoomSource = photo ? { id, rect: photo.getBoundingClientRect(), img: photo.querySelector('img') } : null;
  history.replaceState(history.state, '', `${location.pathname}${location.search}#actor/${id}`);
  dispatchEvent(new HashChangeEvent('hashchange'));
}

/** 出演者のページから 1 つ戻る。{ hash: 移る先, reopen: 移ったあとに呼ぶ（なければ undefined） } */
export function actorBack() {
  const prev = trail.pop();
  if (prev) return prev;
  return { hash: /^#actor\//.test(actorFrom) ? '#actors' : actorFrom };
}

/** いまの出演者ページの戻り先と位置を控える（検索結果へ移ったあと、restoreActorNav で元に戻す） */
export const actorNav = () => ({ from: actorFrom, trail: trail.map((t) => ({ ...t, snap: null })), top: layer().scrollTop });

export function restoreActorNav(s) {
  actorFrom = s.from;
  trail = s.trail;
  restoreTop = s.top;
}

export const actorIdFromHash = () => {
  const m = location.hash.match(/^#actor\/(-?\d+)$/);
  return m ? +m[1] : null;
};

// ───────────── グリッドの部品 ─────────────

export const photoHTML = (a) => {
  const photo = photoOf(a);
  return photo ? `<img${isHeadshot(a) || wasLoaded(photo) ? ` class="${isHeadshot(a) ? 'headshot' : ''}${wasLoaded(photo) ? ' ld' : ''}"` : ''} src="${esc(photo)}" loading="lazy" decoding="async" referrerpolicy="no-referrer" alt="">` : `<span class="av-ph">${esc(initial(a))}</span>`;
};

const heartHTML = (a) => {
  const f = isFavActor(a.id);
  return `<button class="heart-btn ${f ? 'on' : ''}" type="button" data-fav-actor="${a.id}" aria-pressed="${f}" aria-label="${esc(a.display)}をお気に入り${f ? 'から外す' : 'にする'}">${f ? '♥' : '♡'}</button>`;
};

function cardInfo(a) {
  const sum = actorSummary({ ...a, age: ageOf(a) });
  const n = localCountOf(a);
  return [sum || a.descriptor || a.label, n === null ? '' : `${n.toLocaleString()} 本`].filter(Boolean).join(' · ');
}

/** グリッドの 1 枚 */
export function actorCardHTML(a) {
  return `<div class="ag-card" data-actor="${a.id}" role="button" tabindex="0">
    <div class="ag-photo" data-av="${a.id}">${photoHTML(a)}${heartHTML(a)}</div>
    <div class="ag-name">${esc(a.display)}</div>
    <div class="ag-sub">${esc(cardInfo(a))}</div>
  </div>`;
}

/** 写真が読み込めなかったら、公式サイトの写真・出演作のサムネイルの順にやり直し、それも読めなければ頭文字にする */
export function bindAvatarFallback(root) {
  root.addEventListener('error', (e) => {
    const img = e.target;
    if (!img || img.tagName !== 'IMG') return;
    const box = img.closest('[data-av]');
    if (!box) return;
    const a = getActor(+box.dataset.av);
    const next = a && a.profile && a.profile.photo && img.getAttribute('src') !== a.profile.photo ? a.profile.photo : '';
    if (next) { img.classList.remove('headshot'); img.src = next; return; }
    const ph = document.createElement('span');
    ph.className = 'av-ph';
    ph.textContent = a ? initial(a) : '?';
    img.replaceWith(ph);
  }, true);
}

/** 取れた写真・情報に、カードを合わせる（カードごと作り直さない） */
function refreshCard(root, a) {
  const card = root.querySelector(`.ag-card[data-actor="${a.id}"]`);
  if (!card) return;
  const ph = card.querySelector('.ag-photo');
  const photo = photoOf(a);
  if (photo && !ph.querySelector('img')) { ph.querySelector('.av-ph')?.remove(); ph.insertAdjacentHTML('afterbegin', photoHTML(a)); }
  card.querySelector('.ag-sub').textContent = cardInfo(a);
}

// 見えているカードのプロフィールを、2 つずつ取る（取りすぎて otokoki に負担をかけない。いま見えているものから先に）
const queue = [];
let running = 0;
function pump() {
  while (running < 2 && queue.length) {
    const { id, done } = queue.pop();
    running++;
    enrich(id, 'brief').then((a) => done(a)).catch(() => queued.delete(id)).finally(() => { running--; pump(); });
  }
}
const queued = new Set();
function lazyEnrich(id, done) {
  if (queued.has(id)) return;
  const a = getActor(id);
  if (!a || (a.profile && Date.now() - a.profile.at < 14 * 24 * 60 * 60 * 1000)) return;
  queued.add(id);
  queue.push({ id, done });
  pump();
}

function onHeart(id) {
  const a = getActor(id);
  const added = toggleFavActor(id);
  toast(added ? `♥ ${a ? a.display : ''} をお気に入りにしました` : `${a ? a.display : ''} をお気に入りから外しました`);
}

function syncHearts(root) {
  for (const b of root.querySelectorAll('[data-fav-actor]')) {
    const f = isFavActor(+b.dataset.favActor);
    b.classList.toggle('on', f);
    b.textContent = f ? '♥' : '♡';
    b.setAttribute('aria-pressed', String(f));
  }
}

/** container にグリッドを作る。返り値: { setRows(出演者の配列, 0 件のときの案内) }。スクロールで続きを足し、見えたカードの写真を取る */
export function mountActorGrid(container) {
  let rows = [];
  let shown = 0;
  const grid = document.createElement('div');
  grid.className = 'actor-grid';
  const empty = document.createElement('div');
  empty.className = 'state hidden';
  const sentinel = document.createElement('div');
  sentinel.style.height = '1px';
  container.replaceChildren(grid, empty, sentinel);
  bindAvatarFallback(grid);

  const io = new IntersectionObserver((es) => {
    for (const e of es) {
      if (!e.isIntersecting) continue;
      if (e.target === sentinel) { more(); continue; }
      io.unobserve(e.target);
      lazyEnrich(+e.target.dataset.actor, (a) => refreshCard(grid, a));
    }
  }, { rootMargin: '400px' });
  const more = () => {
    if (!grid.offsetParent) return;
    const next = rows.slice(shown, shown + PAGE);
    if (!next.length) return;
    grid.insertAdjacentHTML('beforeend', next.map(actorCardHTML).join(''));
    for (const el of [...grid.querySelectorAll('.ag-card')].slice(shown, shown + next.length)) io.observe(el);
    shown += next.length;
  };
  io.observe(sentinel);

  grid.addEventListener('click', (e) => {
    const heart = e.target.closest('[data-fav-actor]');
    if (heart) { e.stopPropagation(); return onHeart(+heart.dataset.favActor); }
    const card = e.target.closest('.ag-card');
    if (card) gotoActor(+card.dataset.actor);
  });
  grid.addEventListener('keydown', (e) => {
    if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('.ag-card')) { e.preventDefault(); gotoActor(+e.target.dataset.actor); }
  });
  // ♥ が変わったら（別の画面でも）、この一覧の ♥ だけ合わせる（並びはそのまま。押したカードが動かないように）
  on('favactors', () => { if (grid.isConnected) syncHearts(grid); });
  on('actorcounts', () => { for (const card of grid.querySelectorAll('.ag-card')) { const a = getActor(+card.dataset.actor); if (a) refreshCard(grid, a); } });
  on('data', () => { if (grid.offsetParent) refreshLocalCounts(); });

  return {
    // keep: 出している枚数とスクロール位置を保つ（取得の途中で描き直すとき）
    setRows(next, emptyText = '見つかりません', keep = false) {
      refreshLocalCounts();
      const prev = keep ? shown : 0;
      const y = window.scrollY;
      rows = next;
      shown = 0;
      grid.innerHTML = '';
      empty.classList.toggle('hidden', rows.length > 0);
      empty.innerHTML = emptyText;
      more();
      while (shown < Math.min(prev, rows.length) && grid.offsetParent) more();
      if (keep && window.scrollY !== y) window.scrollTo(0, y);
    },
    count: () => rows.length,
  };
}

// ───────────── 出演者タブ（#actors） ─────────────

const AF_KEY = 'actorFilters';
const af = (() => { try { return { mode: 'all', tag: 0, sort: 'count', ...JSON.parse(localStorage.getItem(AF_KEY) || '{}') }; } catch { return { mode: 'all', tag: 0, sort: 'count' }; } })();
if (!['all', 'fav', 'named'].includes(af.mode)) af.mode = 'all';
af.q = '';
const saveAf = () => { try { const { q, ...rest } = af; localStorage.setItem(AF_KEY, JSON.stringify(rest)); } catch { /* 保存できなくても動く */ } };

let actorsGrid = null;
let tags = [];
let tagSet = null; // 選んだタグの付いた作品の出演者 id（取得中は null）
let tagBusy = 0; // 取得の通し番号（選び直したら古い取得の結果は捨てる）
let dirty = true;
let sortedByCount = false; // 手元の本数で並べたか（初めて数え終わったら並べ直す）

function computeActors() {
  let r = searchActors(af.q, { minCount: 1 });
  if (af.mode === 'fav') r = r.filter((a) => isFavActor(a.id));
  const overseas = activeRegion() === 'overseas';
  r = r.filter((a) => !!a.overseas === overseas);
  if (af.mode === 'named') r = r.filter((a) => !a.anonymous); // 「172cm60kg20歳」のような名前のない出演者を除く
  if (af.tag && tagSet && !overseas) r = r.filter((a) => tagSet.has(a.id));
  if (af.sort === 'name') r = [...r].sort((a, b) => a.display.localeCompare(b.display, 'ja'));
  else r = [...r].sort((a, b) => (localCountOf(b) || 0) - (localCountOf(a) || 0) || b.count - a.count); // 手元の本数順
  return r;
}

function renderActorChips() {
  const chip = (f, attrs, label) => `<button class="chip ${f ? 'on' : ''}" ${attrs}>${label}</button>`;
  const overseas = activeRegion() === 'overseas'; // 名前の有無・体型タグは国内の出演者の分類
  const html =
    chip(af.mode !== 'fav' && (overseas || (af.mode === 'all' && !af.tag)), 'data-reset', 'すべて') +
    chip(af.mode === 'fav', 'data-mode="fav"', '♥ お気に入り') +
    (overseas ? '' : chip(af.mode === 'named', 'data-mode="named"', '名前あり') +
      tags.map((t) => chip(af.tag === t.id, `data-tag="${t.id}"`, esc(t.name))).join(''));
  setChips($('#actors-chips'), html, '.chip.on:not([data-reset])');
  $('#actor-sort').textContent = af.sort === 'name' ? '名前順' : '作品数順';
  $('#actor-sort').setAttribute('aria-label', `並び順を切り替え（いまは${af.sort === 'name' ? '名前順' : '作品数順'}）`);
  syncRegionToggles();
}

function renderActorList(keep = false) {
  dirty = false;
  sortedByCount = localCountsReady();
  const rows = computeActors();
  const loadingTag = af.tag && !tagSet && activeRegion() !== 'overseas';
  renderActorChips();
  // 出演者の一覧をまだ取得していないあいだは「0 人」と出さない
  $('#actors-meta').innerHTML = allActors().length ? `<span>${loadingTag ? '調べています…' : `${rows.length.toLocaleString()} 人`}</span>` : '';
  const noOverseas = activeRegion() === 'overseas' && !allActors().some((a) => a.overseas);
  actorsGrid.setRows(loadingTag ? [] : rows, noOverseas ? '海外の出演者はまだいません。設定の「海外の出演者（ThePornDB）」でトークンを入れると、照合した人がここに並びます'
    : !allActors().length ? '' : af.mode === 'fav' ? 'お気に入りの出演者はまだいません。出演者の ♡ を押すと追加されます'
    : af.q ? `見つかりません<div class="btn-row" style="justify-content:center"><button class="btn primary" type="button" data-find>「${esc(af.q)}」の動画を探す</button></div>` : '見つかりません', keep === true);
}

async function pickTag(id) {
  af.tag = af.tag === id ? 0 : id;
  tagSet = null;
  saveAf();
  const mine = ++tagBusy;
  if (!af.tag) { tagSet = null; return renderActorList(); }
  renderActorList();
  try {
    const set = await actorsWithTag(af.tag);
    if (mine !== tagBusy) return;
    tagSet = set;
  } catch {
    if (mine !== tagBusy) return;
    toast('通信できませんでした。あとでもう一度お試しください');
    af.tag = 0; saveAf();
  }
  renderActorList();
}

function initActors() {
  actorsGrid = mountActorGrid($('#actors-list'));
  $('#actors-list').addEventListener('click', (e) => {
    if (e.target.closest('[data-find]')) showHome({ q: af.q, region: activeRegion() });
  });
  bindSearch($('#aq'), $('#aq-clear'), (q) => { af.q = q; renderActorList(); });
  $('#actors-chips').onclick = (e) => {
    const b = e.target.closest('.chip');
    if (!b) return;
    if (b.dataset.reset !== undefined) { Object.assign(af, { mode: 'all', tag: 0 }); tagSet = null; tagBusy++; saveAf(); return renderActorList(); }
    if (b.dataset.mode) { af.mode = af.mode === b.dataset.mode ? 'all' : b.dataset.mode; saveAf(); return renderActorList(); }
    if (b.dataset.tag) pickTag(+b.dataset.tag);
  };
  $('#actor-sort').onclick = () => {
    af.sort = af.sort === 'name' ? 'count' : 'name';
    saveAf();
    renderActorList();
  };
  on('region', () => { if (location.hash === '#actors') { renderActorList(); window.scrollTo(0, 0); } else dirty = true; });
  on('actors', () => { if (location.hash !== '#actors') dirty = true; });
  // 本数を数え直したら、次に開いたとき並べ直す。初めて数えたときは、すぐ並べ直す
  on('actorcounts', () => { if (location.hash !== '#actors') dirty = true; else if (!sortedByCount && af.sort === 'count') renderActorList(); });
  // 公式サイトの写真が届いたら（アプリ版）、いま見ている一覧を描き直す
  addEventListener('vfPhotosChanged', () => { if (location.hash === '#actors') renderActorList(); else dirty = true; });
  tags = [];
  loadTagList().then((rows) => { tags = rows; if (location.hash === '#actors') renderActorChips(); }).catch(() => {});
  // 選んでいたタグがあれば、その出演者を取り直す
  if (af.tag) { const id = af.tag; af.tag = 0; pickTag(id); }
}

/** タブを開いたとき（route から） */
export function openActors() {
  if (!actorsGrid) initActors();
  const empty = !hasIndex(); // まだ最後まで取れていない（途中で切れた一覧は、取り直して埋める）
  const note = $('#actors-note');
  note.classList.add('hidden');
  if (empty) {
    // 海外の一覧を見ているときは、国内の取得の進み具合を出さない
    const show = (text) => { note.textContent = text; note.classList.toggle('hidden', activeRegion() === 'overseas'); };
    show('出演者の一覧を取得しています…（初回だけ）');
    let pages = 0;
    syncIndex({
      onProgress: (n) => {
        show(`出演者の一覧を取得しています… ${n.toLocaleString()} 人`);
        // 最初の 100 人が届いたらすぐ並べる。あとは時々描き直す
        if (location.hash === '#actors' && pages++ % 10 === 0) renderActorList(true);
      },
    })
      .then(() => { note.classList.add('hidden'); if (location.hash === '#actors') renderActorList(true); })
      .catch(() => show('通信できませんでした。あとでもう一度開いてください'));
  } else {
    syncIndex().catch(() => {}); // 古ければ（7 日）裏で更新
  }
  refreshLocalCounts();
  // 出していた枚数は保つ（詳細から戻ったときに、一覧が先頭の分だけに作り直されて跳ねないように）
  if (dirty || empty || !actorsGrid.count()) renderActorList(actorsGrid.count() > 0); else renderActorChips();
}

// ───────────── 詳細ページ ─────────────

const PER_ROW_GRID = 60;

/** 名前の見出しがヘッダーの下に隠れたら、ヘッダーに名前を出す */
function syncNavTitle() {
  const h = $('#view-actor-body h1');
  const nav = $('#actor-nav-title');
  const r = h && h.getBoundingClientRect();
  // 見出しが半分より隠れたら出す
  nav.classList.toggle('show', !!r && r.top + r.height / 2 < nav.getBoundingClientRect().bottom);
}

/** #actor/<id> を描く（route から）。取得中は、いまある情報で先に描き、取れたら描き直す */
export function renderActorPage(id) {
  const root = $('#view-actor-body');
  const a = getActor(id);
  if (!a) {
    root.innerHTML = '<div class="state">出演者が見つかりません</div>';
    $('#actor-nav-title').textContent = '';
    return;
  }
  const draw = (cur) => {
    $('#actor-nav-title').textContent = cur.display;
    queueMicrotask(syncNavTitle); // 描き直したあと（スクロール位置を戻したあと）の位置で決める
    const p = cur.profile || {};
    const age = ageOf(cur);
    const attrs = [cur.height ? `${cur.height}cm` : '', cur.weight ? `${cur.weight}kg` : '', age ? `${age}歳${cur.age ? '' : '（作品名から）'}` : ''].filter(Boolean);
    const vids = videosOf(cur);
    root.innerHTML = `
      <div class="ap-head">
        <span class="av av-lg" data-av="${cur.id}">${photoHTML(cur)}</span>
        <div class="ap-title">
          <h1>${esc(cur.display)}</h1>
          ${cur.aliases.length > 1 ? `<div class="ap-alias">別名: ${esc(cur.aliases.filter((x) => x !== cur.display).join(' / '))}</div>` : ''}
          ${cur.label ? `<div class="ap-alias">${esc(cur.label)}</div>` : ''}
        </div>
        ${heartHTML(cur)}
      </div>
      <div class="ap-attrs">
        ${attrs.length ? attrs.map((t) => `<span class="ap-attr">${esc(t)}</span>`).join('') : '<span class="note">身長・体重・年齢の情報はありません</span>'}
        ${cur.descriptor ? `<span class="ap-attr soft">${esc(cur.descriptor)}</span>` : ''}
      </div>
      ${(p.tags && p.tags.length) ? `<div class="ap-tags">${p.tags.map((t) => `<span class="dt-chip">${esc(t.name)}<small> ${t.n}</small></span>`).join('')}</div>` : ''}
      <div class="ap-stats">
        <span><b>${vids.length.toLocaleString()}</b> 本 <small>手元の動画</small></span>
        ${p.latest ? `<span><small>最新の出演作</small> ${esc(p.latest.slice(0, 10).replace(/-/g, '/'))}</span>` : ''}
      </div>
      <div class="ap-links">
        <button class="btn" type="button" data-act="search-words">名前で動画を探す</button>
        ${cur.link ? `<a class="btn" href="${esc(cur.link)}" target="_blank" rel="noopener noreferrer">${cur.overseas ? 'ThePornDB' : 'otokoki'} で見る ↗</a>` : ''}
      </div>
      <div class="section-title">出演作品</div>
      ${p.full ? '' : '<div class="note" id="ap-loading">出演作を照合しています…</div>'}
      <div class="grid ap-grid" id="ap-grid">${vids.slice(0, PER_ROW_GRID).map((v, i) => cardHTML(v, i)).join('')}</div>
      ${p.full && !vids.length ? '<div class="state">手元の動画に、この人の出演作は見つかりませんでした。「名前で動画を探す」を試してください</div>' : ''}
      ${vids.length > PER_ROW_GRID ? `<div class="state"><small>先頭の ${PER_ROW_GRID} 本を表示（全 ${vids.length.toLocaleString()} 本）</small></div>` : ''}
    `;
    root.dataset.id = String(cur.id);
    root._vids = vids;
  };
  draw(a);
  layer().scrollTop = restoreTop;
  restoreTop = 0;
  // 出演作の照合材料と、代表画像・タグを取って描き直す
  enrich(id, 'full').then((cur) => { if (cur && actorIdFromHash() === id) draw(cur); }).catch(() => {
    const l = $('#ap-loading');
    if (l) l.textContent = '通信できませんでした。あとでもう一度開いてください';
  });
}

export function initActorPage({ onBack }) {
  const root = $('#view-actor-body');
  bindAvatarFallback(root);
  $('#view-actor').addEventListener('scroll', syncNavTitle, { passive: true });
  root.addEventListener('click', (e) => {
    const heart = e.target.closest('[data-fav-actor]');
    if (heart) return onHeart(+heart.dataset.favActor);
    if (e.target.closest('[data-act="search-words"]')) {
      const a = getActor(+root.dataset.id);
      if (a) showHome({ q: a.aliases.find((x) => x.length >= 2) || a.display, ...(a.overseas ? { region: 'overseas' } : {}) });
      return;
    }
    const q = e.target.closest('[data-qfav]');
    if (q) { // 開かずにお気に入りを付け外し
      const v = root._vids && root._vids[+q.closest('.card').dataset.i];
      if (v) toggleFav(v).then((added) => toast(added ? 'お気に入りに追加しました' : 'お気に入りから外しました')).catch(() => {});
      return;
    }
    const card = e.target.closest('.card');
    if (card && root._vids) openDetail(root._vids[+card.dataset.i], { list: root._vids, index: +card.dataset.i });
  });
  // ‹ 戻る・右スワイプ: 層を右へ出してから、前のページへ移る
  let leaving = false;
  const leave = async (from = 0) => {
    if (leaving) return;
    leaving = true;
    const under = underActor();
    const hash = location.hash;
    if (under) under.style.pointerEvents = 'none'; // 出ていくあいだに、下のカードを押せないように
    const release = () => { if (under) under.style.pointerEvents = ''; };
    // 右へ払ったとき（from > 0）は、そのまま右へ出す。戻るボタンと引き下げは、写真へ縮める
    const card = !from && zoomedId === actorIdFromHash() && canZoom(layer()) ? visibleRect(`.ag-card[data-actor="${zoomedId}"]`, under) : null;
    if (card) {
      await zoomOut(layer(), card.rect, null, card.el.querySelector('img'));
      layer().style.transform = 'translateX(100%)'; // 出し終えた印（route がもう一度出し入れしない）
    }
    else await slideOut(layer(), under, from);
    zoomedId = null;
    const done = () => layer().getAnimations().forEach((x) => x.cancel()); // 縮んだまま止めていた動きを解く
    if (location.hash !== hash) { done(); release(); settle(layer(), under); leaving = false; return; } // 出ていくあいだにタブが押された
    const prev = trail[trail.length - 1];
    restoreTop = prev ? prev.top : 0;
    onBack(); // ここで route が前のページを出す
    done();
    prev?.snap?.remove();
    settle(layer(), under);
    release();
    leaving = false;
  };
  $('#actor-back').onclick = () => leave();
  bindSwipeBack(layer(), { getUnder: underActor, onBack: leave, zoomed: () => zoomedId !== null && zoomedId === actorIdFromHash() });
  on('favactors', () => syncHearts(root));
}
