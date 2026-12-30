// 一覧の検索欄（と絞り込みのチップ）は、下へ読み進めると引っ込み、少し戻すと出る（YouTube のように一覧を広く使う）
//
// ホーム・出演者・履歴・お気に入りで同じ動き。引っ込めるときは、ヘッダーの下端を上の安全領域の高さだけ残して中身を消す
// （時計や電池の裏に一覧が透けないように）。

import { isSheetOpen } from './sheet.js';

const STEP = 12; // px。指のわずかな揺れでは切り替えない

export function initHeadroom() {
  const headers = [...document.querySelectorAll('.tab-page > header.top')];
  const current = () => headers.find((h) => h.parentElement.id === `view-${location.hash.slice(1)}`);
  let from = window.scrollY; // 向きが変わった位置
  let last = from;
  let settling = false; // 画面を切り替えた直後の位置の復元は、指の操作ではないので数えない
  addEventListener('scroll', () => {
    // 端で引っ張ったときの跳ね返り（iOS）は、向きが変わったと数えない
    const y = Math.max(0, Math.min(window.scrollY, document.documentElement.scrollHeight - innerHeight));
    const header = current();
    // 詳細を開いて画面を固定しているあいだの位置の変化は数えない
    if (settling || !header || isSheetOpen()) { last = from = y; return; }
    if ((y - last) * (last - from) < 0) from = last;
    last = y;
    const set = (tucked) => header.classList.toggle('tucked', tucked);
    if (y < header.offsetHeight) set(false);
    else if (y - from > STEP) set(!header.contains(document.activeElement));
    else if (from - y > STEP) set(false);
  }, { passive: true });
  addEventListener('hashchange', () => {
    for (const h of headers) h.classList.remove('tucked');
    settling = true;
    requestAnimationFrame(() => requestAnimationFrame(() => { settling = false; last = from = window.scrollY; }));
  });
  for (const h of headers) h.addEventListener('focusin', () => h.classList.remove('tucked'));
}
