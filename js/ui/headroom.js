// ホームの検索欄とチップは、下へ読み進めると引っ込み、少し戻すと出る（YouTube のように一覧を広く使う）
//
// 引っ込めるときは、ヘッダーの下端を上の安全領域の高さだけ残して中身を消す（時計や電池の裏に一覧が透けないように）。

import { isSheetOpen } from './sheet.js';

const STEP = 12; // px。指のわずかな揺れでは切り替えない

export function initHeadroom() {
  const header = document.querySelector('#view-home header.top');
  if (!header) return;
  let from = window.scrollY; // 向きが変わった位置
  let last = from;
  const set = (tucked) => header.classList.toggle('tucked', tucked);
  let settling = false; // 画面を切り替えた直後の位置の復元は、指の操作ではないので数えない
  addEventListener('scroll', () => {
    const y = window.scrollY;
    // ほかのタブや、詳細を開いて画面を固定しているあいだの位置の変化は数えない
    if (settling || location.hash !== '#home' || isSheetOpen()) { last = from = y; return; }
    if ((y - last) * (last - from) < 0) from = last;
    last = y;
    if (y < header.offsetHeight) set(false);
    else if (y - from > STEP) set(!header.contains(document.activeElement));
    else if (from - y > STEP) set(false);
  }, { passive: true });
  addEventListener('hashchange', () => {
    set(false);
    settling = true;
    requestAnimationFrame(() => requestAnimationFrame(() => { settling = false; last = from = window.scrollY; }));
  });
  header.addEventListener('focusin', () => set(false));
}
