// 一覧から詳細への「広がる」遷移（iPhone のミュージックや TV と同じ動き）
//
// 押したサムネイルがそのまま詳細の画像になるように、重ねる側（詳細のシート・出演者の層）を
// サムネイルの位置と大きさから全画面へ広げる。閉じるときは、逆に元のサムネイルへ縮める。
// 引いているあいだは、指に付いて画面が小さくなる（dragTransform）。

const EASE = 'cubic-bezier(.25,.9,.3,1)';
export const OPEN_MS = 400;
export const CLOSE_MS = 380;
const CARD_RADIUS = 12; // 一覧のサムネイルの角
const PAGE_RADIUS = 40; // 広がりきる直前の角（端末の画面の角に合わせる）

const still = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
export const canZoom = (el) => !!el.animate && !still();

// 直前に押したカード（開く側が、広がる元として使う）
let source = null;
let sourceAt = 0;
export function noteSource(el) { source = el; sourceAt = Date.now(); }
export function initZoom() {
  document.addEventListener('click', (e) => {
    const c = e.target.closest?.('.card[data-key], .rel[data-related], .ag-card[data-actor]');
    if (c) noteSource(c);
  }, true);
}
export function takeSource() {
  const el = source && source.isConnected && Date.now() - sourceAt < 800 ? source : null;
  source = null;
  return el;
}

/** 画面に見えている要素の中から、selector に当たるものの画像の枠を返す */
export function visibleRect(selector, within = document) {
  for (const el of within.querySelectorAll(selector)) {
    const box = el.querySelector('.thumb, .ag-photo') || el;
    const r = box.getBoundingClientRect();
    if (r.width && r.bottom > 60 && r.top < innerHeight - 60 && r.right > 0 && r.left < innerWidth) return { rect: r, el: box };
  }
  return null;
}

// page の置き場所（ずらしていないとき）
function restRect(page) {
  const { transform, transition } = page.style;
  page.style.transition = 'none';
  page.style.transform = 'none';
  const r = page.getBoundingClientRect();
  page.style.transform = transform;
  page.style.transition = transition;
  return r;
}

// サムネイル from の位置・大きさに、page の中の anchor（なければ page の上端いっぱい）が重なる形
function shrunk(page, from, anchor) {
  const p = restRect(page);
  let a;
  if (anchor) {
    const r = anchor.getBoundingClientRect(), now = page.getBoundingClientRect();
    const k = now.width / p.width || 1;
    a = { x: (r.left - now.left) / k, y: (r.top - now.top) / k, w: r.width / k };
  } else a = { x: 0, y: 0, w: p.width };
  const s = from.width / a.w;
  const tx = from.left - p.left - s * a.x;
  const ty = from.top - p.top - s * a.y;
  const h = from.height / s; // 見せる高さ（page の中の長さ）
  const clip = `inset(${a.y}px ${Math.max(0, p.width - a.x - a.w)}px ${Math.max(0, p.height - a.y - h)}px ${a.x}px round ${CARD_RADIUS / s}px)`;
  return { transform: `translate(${tx}px, ${ty}px) scale(${s})`, clipPath: clip };
}

const full = () => ({ transform: 'translate(0px, 0px) scale(1)', clipPath: `inset(0px 0px 0px 0px round ${PAGE_RADIUS}px)` });

// 出演者の写真のように、広がる元の画像が詳細の中に同じ形で無いとき: 写しを page の上端いっぱいに重ね、広がりながら消す（縮むときは現れる）
function cover(page, img, frames, ms) {
  if (!img) return null;
  const box = document.createElement('div');
  box.className = 'zoom-cover';
  box.style.top = `${page.scrollTop}px`;
  box.append(img.cloneNode(false));
  box.firstChild.classList.add('ld');
  page.append(box);
  box.animate(frames, { duration: ms, easing: 'ease-out', fill: 'both' });
  return box;
}

function run(page, frames, ms, hold) {
  return new Promise((resolve) => {
    const a = page.animate(frames, { duration: ms, easing: EASE, fill: 'both' });
    let done = false;
    const end = () => {
      if (done) return;
      done = true;
      if (!hold) a.cancel();
      resolve();
    };
    a.onfinish = end;
    a.oncancel = () => { done = true; resolve(); };
    setTimeout(end, ms + 150); // 画面が裏に回っていると onfinish が来ないことがある
  });
}

/** サムネイル from から広げる。anchor: page の中で、そのサムネイルにあたる要素。img: anchor が無いときに重ねる画像 */
export async function zoomIn(page, from, anchor, img) {
  const start = shrunk(page, from, anchor);
  const box = cover(page, img, [{ opacity: 1 }, { opacity: 1, offset: 0.2 }, { opacity: 0 }], OPEN_MS);
  await run(page, [{ ...start, transformOrigin: '0 0' }, { ...full(), transformOrigin: '0 0' }], OPEN_MS);
  box?.remove();
}

/** サムネイル to へ縮める。いま指でずらしている位置から始める。終わったあとも縮んだまま（片付けは呼ぶ側） */
export async function zoomOut(page, to, anchor, img) {
  let now = page.style.transform && page.style.transform !== 'none' ? page.style.transform : 'translate(0px, 0px) scale(1)';
  let clip = full().clipPath;
  // 広がる途中で閉じたときは、いまの形を控えて開く動きを止めてから縮める（止めないと、行き先を測り違える）
  if (page.getAnimations?.().length) {
    const cs = getComputedStyle(page);
    if (cs.transform !== 'none') now = cs.transform;
    if (cs.clipPath !== 'none') clip = cs.clipPath;
    page.getAnimations().forEach((a) => a.cancel());
  }
  const end = shrunk(page, to, anchor);
  const box = cover(page, img, [{ opacity: 0 }, { opacity: 1, offset: 0.8 }, { opacity: 1 }], CLOSE_MS);
  await run(page, [{ clipPath: clip, transform: now, transformOrigin: '0 0' }, { ...end, transformOrigin: '0 0' }], CLOSE_MS, true);
  if (box) setTimeout(() => box.remove(), 60); // 呼ぶ側が page を隠してから
}

/** 指で引いているあいだの形。(x, y): 触れた場所、(dx, dy): 動いた量 */
export function dragTransform(x, y, dx, dy) {
  const k = 1 - Math.min(0.3, Math.hypot(dx, Math.max(0, dy)) / 1100);
  return `translate(${x * (1 - k) + dx * 0.7}px, ${y * (1 - k) + dy * 0.7}px) scale(${k})`;
}
