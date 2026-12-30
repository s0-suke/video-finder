// 下から出るシート（詳細・絞り込み）
// 開いたときに履歴を 1 つ積むので、iPhone の戻るスワイプ / 戻るボタンで閉じられる
//
// ミニプレイヤー
//   再生中の動画の詳細シートを閉じる（下スワイプ・外側のタップ・戻る操作）と、閉じずにタブバーの上の小さな帯に縮める。
//   再生していない詳細は、一覧の元のサムネイルへ縮んで閉じる（zoom.js）。
//   iframe は DOM 上で動かすと読み込み直しになるので、シートの要素ごと縮めて（id を #mini に変え）、
//   以降のシート用に空の #sheet を新しく作る。帯をタップすると、その要素を #sheet に戻して全体表示に戻す。

import { $ } from '../util.js';
import { emit } from '../data.js';
import { canZoom, takeSource, visibleRect, zoomIn, zoomOut, dragTransform, CLOSE_MS } from './zoom.js';

const sheet = () => $('#sheet');
let onClose = null;
let mini = null; // 縮めて再生を続けているシートの要素

export const isSheetOpen = () => sheet().classList.contains('open');
export const miniPlayer = () => mini;

/** 再生中の詳細が開いていれば、ミニプレイヤーに回して再生を続ける（このあと別の動画の詳細を開くとき）。戻る履歴はそのまま */
export function minimizePlaying() {
  const el = sheet();
  if (!isSheetOpen() || !isDetail(el) || !isPlaying(el)) return;
  el.classList.remove('open');
  el.style.transform = '';
  minimize(el);
  sheet().classList.add('open'); // 開いたままの扱いにして、次の中身を入れる
  placeMini();
}

// tall: 高さを一定（ほぼ全画面）にする。中身が変わってもボタンの位置が動かないように
export function openSheet(content, { onClose: cb, tall = false } = {}) {
  const el = sheet();
  el.classList.toggle('tall', tall);
  if (onClose) onClose();
  onClose = cb || null;
  el.__restore = null;
  delete el.dataset.key;
  el.innerHTML = '<div class="grabber"></div>';
  if (typeof content === 'string') el.insertAdjacentHTML('beforeend', content);
  else el.appendChild(content);
  el.scrollTop = 0;
  const source = takeSource();
  if (tall && !isSheetOpen() && source && canZoom(el)) grow(el, source);
  else show(el);
  return el;
}

// 押したサムネイルから、詳細の画像が重なるように全画面へ広げる
function grow(el, source) {
  const thumb = source.querySelector('.thumb');
  if (!thumb) return show(el);
  const from = thumb.getBoundingClientRect();
  el.style.transition = 'none';
  show(el);
  thumb.style.visibility = 'hidden';
  zoomIn(el, from, el.querySelector('.hero')).then(() => {
    // 広がる途中で閉じたときは、縮む側（shrink）がこのサムネイルを隠し続けることがある
    if (el.__hiding !== thumb) thumb.style.visibility = '';
    if (!el.classList.contains('closing')) el.style.transition = '';
  });
}

const isPlaying = (el) => !!el.querySelector('.hero iframe, .hero video');

// 再生していない詳細は、一覧の元のサムネイルへ縮めて閉じる（見えていなければ下へ落とす）。
// 次の詳細がすぐ開けるように、閉じる要素は切り離して、新しい #sheet を用意する
function shrink(el) {
  const fresh = freshSheet(el);
  const key = el.dataset.key;
  el.removeAttribute('id');
  el.classList.add('closing');
  const sel = key ? `.card[data-key="${CSS.escape(key)}"], .rel[data-related="${CSS.escape(key)}"]` : '';
  const layer = document.querySelector('#view-actor:not(.hidden)');
  // 別のページへ移るために閉じるときは、前のページのカードへは縮めず、下へ落とす
  const drop = dropNext;
  dropNext = false;
  const target = !drop && sel && el.scrollTop < 200 ? visibleRect(sel, layer || document.querySelector('.tab-page:not(.hidden)') || document) : null;
  let done;
  if (target && canZoom(el) && !el.__slideOut) {
    el.style.transition = 'none';
    el.scrollTop = 0;
    target.el.style.visibility = 'hidden';
    el.__hiding = target.el;
    done = zoomOut(el, target.rect, el.querySelector('.hero')).then(() => { target.el.style.visibility = ''; });
  } else if (el.__slideOut) { // 左端から払って閉じたときは、そのまま右へ出す
    el.style.transition = `transform ${CLOSE_MS}ms ease-out`;
    el.style.transform = 'translateX(100%)';
    done = new Promise((r) => setTimeout(r, CLOSE_MS));
  } else {
    el.getAnimations?.().forEach((a) => a.cancel()); // 広がる途中なら、開く動きを止めてから落とす
    el.style.transition = '';
    el.classList.remove('open');
    el.style.transform = '';
    done = new Promise((r) => setTimeout(r, CLOSE_MS));
  }
  done.then(() => el.remove());
  return fresh;
}

function freshSheet(el) {
  const fresh = document.createElement('div');
  fresh.className = 'sheet';
  fresh.id = 'sheet';
  el.before(fresh);
  bindSheetGestures(fresh);
  return fresh;
}

const setBehind = (on) => {
  for (const x of document.querySelectorAll('.tab-page, #view-actor, #dock')) x.inert = on;
};

function show(el) {
  if (!isSheetOpen()) history.pushState({ sheet: true }, '');
  el.style.transform = '';
  el.classList.add('open');
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-modal', 'true');
  setBehind(true);
  $('#backdrop').classList.add('open');
  document.body.style.overflow = 'hidden';
  placeMini();
}

// 動画の詳細のシートは、再生の有無に関わらず、閉じずにミニプレイヤー（タブバーの上の小さな帯）にする。絞り込みなどのシートは、そのまま閉じる
const isDetail = (el) => !!el.querySelector('.detail');

// 履歴を戻さずに閉じる（画面の切り替え時など、別の遷移の途中で使う）
export function hide() {
  if (!isSheetOpen()) return;
  const el = sheet();
  closing = false;
  // 再生中なら、いま映像がある位置（指で引いた位置）から、下の帯へ縮める
  const from = isDetail(el) && isPlaying(el) ? el.querySelector('.hero').getBoundingClientRect() : null;
  el.removeAttribute('role');
  el.removeAttribute('aria-modal');
  setBehind(false);
  // 画面の切り替え（ディープリンクなど）でシートを履歴を戻さずに閉じたとき、残ったシートの印を外す（次のシートの戻る操作が空振りしないように）
  if (history.state && history.state.sheet) history.replaceState({ ...history.state, sheet: false }, '');
  const backdrop = $('#backdrop');
  backdrop.classList.remove('open');
  backdrop.style.opacity = '';
  backdrop.style.transition = '';
  document.body.style.overflow = '';
  if (onClose) { onClose(); onClose = null; }
  emit('sheetclose');
  if (isDetail(el) && !isPlaying(el)) { shrink(el); return placeMini(); }
  dropNext = false;
  el.classList.remove('open');
  el.style.transform = '';
  el.style.borderRadius = '';
  if (isDetail(el)) {
    el.getAnimations?.().forEach((a) => a.cancel()); // 広がる途中で閉じたときの動きを、帯に持ち込まない
    minimize(el);
    return morphToMini(el, from);
  }
  placeMini();
  // 閉じるアニメーションの後に中身を消す
  setTimeout(() => { if (!el.classList.contains('open') && !el.classList.contains('mini')) el.innerHTML = ''; }, 300);
}

let dropNext = false; // 次に閉じる詳細は、カードへ縮めない
let closing = false; // 閉じる「戻る」（履歴）の popstate を待っている間は、もう一度戻らない
export function closeSheet() {
  if (!isSheetOpen() || closing) return;
  if (history.state && history.state.sheet) { closing = true; history.back(); } // popstate で hide される
  else hide();
}

/** シートを閉じて、閉じる「戻る」（履歴）が済んでから fn を呼ぶ（先にページを移すと、あとから届く「戻る」で元のページに引き戻される） */
export function afterClose(fn) {
  if (closing) return; // 閉じている途中の 2 回目のタップ
  dropNext = isSheetOpen();
  if (isSheetOpen() && history.state && history.state.sheet) { addEventListener('popstate', fn, { once: true }); closeSheet(); } else { closeSheet(); fn(); }
}

// ---- ミニプレイヤー ----

// 映像が from の位置から縮んで帯に収まる動き。iframe は大きさが変わるだけで、読み込み直しにはならない
function morphToMini(el, from) {
  if (!from || !el.animate || innerWidth >= 720 || from.top > innerHeight - 100) return;
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  el.style.animation = 'none';
  el.style.transition = 'none'; // 指で引いた分の transform が戻る動きと重なると、帯が画面の外から始まって一瞬消える
  const to = el.getBoundingClientRect();
  const box = (r) => ({ left: `${r.left}px`, right: `${innerWidth - r.right}px`, bottom: `${innerHeight - r.bottom}px`, height: `${r.height}px` });
  const timing = { duration: 320, easing: 'cubic-bezier(.32,.72,0,1)' };
  el.animate([box(from), box(to)], timing);
  // 縮んでいる間は、後ろの一覧が透けて重ならないように下地を塗っておく
  const solid = getComputedStyle(document.body).backgroundColor;
  el.animate([{ backgroundColor: solid }, { backgroundColor: solid, offset: 0.7 }, { backgroundColor: getComputedStyle(el).backgroundColor }], timing);
  const hero = el.querySelector('.hero');
  hero.animate([{ width: `${from.width}px`, height: `${from.height}px` }, { width: `${hero.offsetWidth}px`, height: `${hero.offsetHeight}px` }], timing);
  el.querySelector('.mini-bar')?.animate([{ opacity: 0 }, { opacity: 0, offset: 0.65 }, { opacity: 1 }], timing);
}

function minimize(el) {
  if (mini) closeMini();
  mini = el;
  // 以降のシート（絞り込み・別の動画の詳細）は新しい #sheet で開く
  freshSheet(el);

  el.id = 'mini';
  el.classList.add('mini');
  el.scrollTop = 0;
  const title = el.querySelector('h2')?.textContent || '';
  const bar = document.createElement('div');
  bar.className = 'mini-bar';
  bar.innerHTML = `
    <button class="mini-info" type="button" aria-label="プレイヤーを大きく表示"><span class="mini-title"></span><span class="mini-sub">タップで大きく表示</span></button>
    <button class="mini-close" type="button" aria-label="再生を終了">×</button>`;
  bar.querySelector('.mini-title').textContent = title;
  el.appendChild(bar);
  placeMini();
  document.body.classList.add('has-mini');
  emit('mini');
}

// タブバーのすぐ上に置く（タブバーの高さは端末の安全領域で変わるので実測する）。
// 詳細などのシートが開いているあいだは、その上に画面の下端へ置く（流れている動画が隠れないように）
function placeMini() {
  if (!mini) return;
  const over = isSheetOpen();
  mini.classList.toggle('over', over);
  mini.style.bottom = over ? 'calc(var(--safe-bottom) + 8px)' : `${Math.round($('#dock').getBoundingClientRect().height) + 6}px`;
}

export function closeMini() {
  if (!mini) return;
  mini.remove(); // 再生中なら、iframe ごと消して再生を止める
  mini = null;
  document.body.classList.remove('has-mini');
  emit('mini');
}

export function expandMini() {
  if (!mini) return;
  const el = mini;
  // 帯の映像の位置から、全体表示へ広げる
  const hero = el.querySelector('.hero');
  const from = hero?.getBoundingClientRect();
  el.getAnimations?.().forEach((a) => a.cancel());
  hero?.getAnimations?.().forEach((a) => a.cancel()); // 縮む途中で押されたときも、帯の大きさを基準にする
  el.style.transform = ''; // 上へ払った指に付いていた分を戻す
  mini = null;
  // 開いている別のシートがあれば閉じずに置き換える（戻る履歴は 1 つのまま）
  const cur = sheet();
  const wasOpen = isSheetOpen();
  if (wasOpen && onClose) { onClose(); onClose = null; }
  cur.remove();
  el.querySelector('.mini-bar')?.remove();
  el.classList.remove('mini', 'over');
  el.style.bottom = '';
  el.style.transition = '';
  el.style.animation = '';
  el.style.opacity = '';
  el.id = 'sheet';
  document.body.classList.remove('has-mini');
  if (typeof el.__restore === 'function') el.__restore();
  const zoom = from && el.classList.contains('tall') && canZoom(el) && innerWidth < 720;
  if (zoom) el.style.transition = 'none';
  if (wasOpen) el.classList.add('open'); else show(el);
  if (zoom) zoomIn(el, from, hero).then(() => { if (!el.classList.contains('closing')) el.style.transition = ''; });
  emit('mini');
}

function bindMiniGestures() {
  // ミニプレイヤーは #mini として作り直されるので、document で受ける
  let sy = null;
  document.addEventListener('click', (e) => {
    if (!mini || !mini.contains(e.target)) return;
    if (e.target.closest('.mini-close')) return closeMini();
    if (e.target.closest('.mini-info, .hero')) return expandMini(); // 映像を押しても大きくする
  });
  // 帯は指に付いて動く。下へは薄れながら下がり、上へは少しだけ持ち上がる
  const settle = () => {
    if (!mini) return;
    mini.style.transition = 'transform .25s cubic-bezier(.32,.72,0,1), opacity .25s';
    mini.style.transform = '';
    mini.style.opacity = '';
  };
  let dy = 0;
  document.addEventListener('touchstart', (e) => {
    if (sy != null) settle(); // 引いている最中に 2 本目の指が触れた
    sy = mini && mini.contains(e.target) ? e.touches[0].clientY : null;
    dy = 0;
  }, { passive: true });
  document.addEventListener('touchmove', (e) => {
    if (sy == null || !mini) return;
    dy = e.touches[0].clientY - sy;
    if (Math.abs(dy) < 4) return;
    mini.style.animation = 'none';
    mini.style.transition = 'none';
    mini.style.transform = `translateY(${dy > 0 ? dy : dy * 0.35}px)`;
    mini.style.opacity = dy > 0 ? String(Math.max(0.3, 1 - dy / 140)) : '';
  }, { passive: true });
  document.addEventListener('touchend', (e) => {
    if (sy == null || !mini) return;
    dy = e.changedTouches[0].clientY - sy;
    sy = null;
    if (dy > 40) { // 下へ払うと終了
      const el = mini;
      el.style.transition = 'transform .18s ease-in, opacity .18s ease-in';
      el.style.transform = 'translateY(100px)';
      el.style.opacity = '0';
      setTimeout(() => { if (mini === el) closeMini(); }, 180);
    } else if (dy < -30) expandMini(); // 上へ払うと大きく表示
    else settle();
  });
  document.addEventListener('touchcancel', () => { sy = null; settle(); });
  addEventListener('resize', placeMini);
}

// 引いて閉じる。詳細（再生していないもの）は、下へ引くと縮みながら指に付いてくる。左端から右へ払うと、縮まずに右へ出る。
// 絞り込みなどのシートと再生中の詳細は、下へ下がる。引いた量か、払う速さで閉じる。
// 上のつまみの辺りは、中をスクロールしていても引いて閉じられる
const EDGE = 24;

function bindSheetGestures(el) {
  let start = null, mode = '', dist = 0, samples = [];
  const backdrop = $('#backdrop');
  const release = () => { el.style.transition = ''; backdrop.style.transition = ''; backdrop.style.opacity = ''; };
  const zooms = () => el.classList.contains('tall') && isDetail(el) && !isPlaying(el) && canZoom(el);
  const back = () => { release(); el.style.transform = ''; el.style.borderRadius = ''; };
  el.addEventListener('touchstart', (e) => {
    if (mode) back(); // 引いている途中で 2 本目の指が触れたら、元へ戻す
    start = null; mode = ''; dist = 0;
    if (e.touches.length !== 1) return;
    const t = e.touches[0];
    const grab = t.clientY - el.getBoundingClientRect().top < 36 && !el.classList.contains('tall');
    const edge = t.clientX < EDGE && zooms() && !el.querySelector('[data-act="back"]'); // 戻り先があれば、前後のスワイプ（detail.js）が 1 つ戻る
    const top = (grab || el.scrollTop <= 0) && !e.target.closest('.related, .tags, .cast-row, .perf-row, .dt-carousel, input, select');
    if (!edge && !top) return;
    start = { x: t.clientX, y: t.clientY, edge, top, grab };
    samples = [{ d: 0, t: e.timeStamp }];
  }, { passive: true });
  el.addEventListener('touchmove', (e) => {
    if (!start || !el.classList.contains('open')) return;
    const x = e.touches[0].clientX - start.x, y = e.touches[0].clientY - start.y;
    if (!mode) {
      // 動き始めの向きで決める。左端以外の横向きは、前後の動画へのスワイプや横スクロールに任せる
      if (Math.hypot(x, y) <= 8) { if (start.top && y > Math.abs(x) && e.cancelable) e.preventDefault(); return; }
      if (start.edge && x > Math.abs(y)) mode = 'edge';
      else if (start.top && y > Math.abs(x)) mode = 'down';
      else { start = null; return; }
      // 開く動きの途中で引き始めたら、その場で開ききってから指に付ける（動きが残っていると、ずらしが効かない）
      for (const x of [el, el.querySelector('.hero')]) x?.getAnimations?.().forEach((a) => a.cancel());
    }
    if (mode === 'down' && el.scrollTop > 0 && !start.grab) { back(); dist = 0; return; }
    if (e.cancelable) e.preventDefault(); // 引いている間は、中身をゴムのようにスクロールさせない
    dist = Math.max(0, mode === 'edge' ? x : y);
    samples.push({ d: dist, t: e.timeStamp });
    if (samples.length > 5) samples.shift();
    el.style.transition = 'none';
    backdrop.style.transition = 'none';
    if (mode === 'edge') el.style.transform = `translateX(${dist}px)`; // 戻るスワイプは縮めない
    else if (zooms()) {
      el.style.transform = dragTransform(start.x, start.y - el.offsetTop, x, dist);
      el.style.borderRadius = '40px';
    } else el.style.transform = `translateY(${dist}px)`;
    backdrop.style.opacity = String(Math.max(0, 1 - dist / (el.offsetHeight * 0.7)));
  }, { passive: false });
  const end = (e) => {
    if (!start) return;
    start = null;
    if (!mode) return;
    const side = mode === 'edge';
    mode = '';
    const first = samples[0], last = samples[samples.length - 1];
    const v = e.timeStamp - last.t > 100 ? 0 : (last.d - first.d) / Math.max(1, last.t - first.t); // px/ms
    const close = e.type === 'touchend' && dist > 0 && v > -0.2 && (dist > 120 || (dist > 30 && v > 0.45));
    dist = 0;
    if (!close) return back();
    release(); // ずらした位置はそのままにして、閉じる処理（hide）がそこから動かす
    el.__slideOut = side;
    closeSheet();
  };
  el.addEventListener('touchend', end);
  el.addEventListener('touchcancel', end);
}

export function initSheet() {
  // 戻った先がまだシートの中（拡大表示などを閉じただけ）なら閉じない
  addEventListener('popstate', () => { if (!(history.state && history.state.sheet)) hide(); });
  $('#backdrop').onclick = closeSheet;
  bindSheetGestures(sheet());
  bindMiniGestures();
}
