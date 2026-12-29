// 出演者のページを、いまのページの上に重ねて出し入れする（iOS の画面の push / pop と同じ動き）
//
// - 重ねる層（#view-actor）は画面に固定し、自分の中でスクロールする。ページ全体は横に広がらない
//   （以前はページそのものを右へずらしていたので、iPhone が全体を縮小して表示してしまった）
// - 下のページは消さずに残すので、戻ったときは見ていた位置のまま。指で払っている間も下に見える
// - 出演者から出演者へ移ったときは、前のページの写し（snapshot）を層の下に残す

const EASE = 'cubic-bezier(.32,.72,0,1)';
const MS = 320;
const PARALLAX = 0.25; // 下のページは、上の層の 1/4 だけ左へずれる

const still = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

function animate(el, from, to, ms) {
  if (!el) return Promise.resolve();
  if (still() || !el.animate) { el.style.transform = to; return Promise.resolve(); }
  return new Promise((resolve) => {
    const a = el.animate([{ transform: from }, { transform: to }], { duration: ms, easing: EASE, fill: 'forwards' });
    const end = () => { el.style.transform = to; a.cancel(); resolve(); };
    a.onfinish = end;
    a.oncancel = () => resolve();
    // 画面が裏に回っていると onfinish が来ないことがあるので、時間でも終える
    setTimeout(() => { if (a.playState !== 'idle') end(); }, ms + 120);
  });
}

const shift = (dx, width) => `translateX(${-PARALLAX * (width - dx)}px)`;

/** 下のページ（under）のずれを戻す */
export function settle(layer, under) {
  layer.style.transform = '';
  layer.classList.remove('moving');
  if (under) under.style.transform = '';
}

/** 右から入ってくる */
export async function slideIn(layer, under) {
  const w = layer.clientWidth || innerWidth;
  layer.classList.add('moving');
  await Promise.all([
    animate(layer, 'translateX(100%)', 'translateX(0px)', MS),
    animate(under, 'translateX(0px)', shift(0, w), MS),
  ]);
  settle(layer, under);
}

/** 右へ出ていく。from: いま指でずらしている距離（px）。終わっても位置は戻さない（settle は呼ぶ側で） */
export function slideOut(layer, under, from = 0) {
  const w = layer.clientWidth || innerWidth;
  const ms = Math.max(160, Math.round(MS * (1 - from / w)));
  layer.classList.add('moving');
  return Promise.all([
    animate(layer, `translateX(${from}px)`, `translateX(${w}px)`, ms),
    animate(under, shift(from, w), 'translateX(0px)', ms),
  ]);
}

/**
 * 画面のどこからでも右へ払うと戻る。指に合わせて層がずれ、一定以上か勢いがあれば戻る。
 *   getUnder(): 下に見えるもの
 *   onBack(from): 戻ると決まった（from = いまのずれ px）
 */
export function bindSwipeBack(layer, { getUnder, onBack }) {
  let start = null, locked = false, dx = 0, samples = [];
  const cancel = () => {
    const under = getUnder();
    const w = layer.clientWidth;
    const from = dx;
    start = null; locked = false; dx = 0;
    if (!from) return settle(layer, under);
    Promise.all([
      animate(layer, `translateX(${from}px)`, 'translateX(0px)', 200),
      animate(under, shift(from, w), shift(0, w), 200),
    ]).then(() => settle(layer, under));
  };
  layer.addEventListener('touchstart', (e) => {
    if (locked && e.touches.length > 1) return cancel(); // 引いている途中で 2 本目の指が触れたら、元へ戻す
    start = null; locked = false; dx = 0;
    if (e.touches.length !== 1) return;
    start = { x: e.touches[0].clientX, y: e.touches[0].clientY };
    samples = [{ x: start.x, t: e.timeStamp }];
  }, { passive: true });
  layer.addEventListener('touchmove', (e) => {
    if (!start) return;
    const x = e.touches[0].clientX - start.x, y = e.touches[0].clientY - start.y;
    if (!locked) {
      if (Math.abs(x) < 10 && Math.abs(y) < 10) return;
      if (x <= 0 || Math.abs(y) > x * 0.8) { start = null; return; } // 縦のスクロールや左向きは、そのまま
      locked = true;
      layer.classList.add('moving');
    }
    if (e.cancelable) e.preventDefault();
    dx = Math.max(0, x);
    samples.push({ x: e.touches[0].clientX, t: e.timeStamp });
    if (samples.length > 5) samples.shift();
    layer.style.transform = `translateX(${dx}px)`;
    const under = getUnder();
    if (under) under.style.transform = shift(dx, layer.clientWidth);
  }, { passive: false });
  layer.addEventListener('touchend', (e) => {
    if (!start || !locked) { start = null; return; }
    const first = samples[0], last = samples[samples.length - 1];
    const v = (last.x - first.x) / Math.max(1, last.t - first.t); // px/ms
    const idle = e.timeStamp - last.t > 100; // 指を止めてから離した
    const go = idle ? dx > layer.clientWidth * 0.4 : v < -0.2 ? false : dx > layer.clientWidth * 0.33 || (dx > 40 && v > 0.4);
    if (!go) return cancel();
    const from = dx;
    start = null; locked = false; dx = 0;
    onBack(from);
  });
  layer.addEventListener('touchcancel', cancel);
}
