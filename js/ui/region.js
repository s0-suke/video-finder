// 国内 / 海外の切り替え（ホームと出演者のタブで共通）。検索欄の右の [data-region-toggle] に置く
//
// 選んだ区分は端末に覚え、変わると 'region' イベントで知らせる。海外の掲載元がないときは出さず、いつも国内。

import { $$, debounce } from '../util.js';
import { emit, on, hasOverseas } from '../data.js';

const KEY = 'vfRegion';
const valid = (r) => r === 'japan' || r === 'overseas';

function load() {
  try {
    const r = localStorage.getItem(KEY) || (JSON.parse(localStorage.getItem('homeFilters2') || '{}') || {}).region; // 以前はホームの条件に持っていた
    return valid(r) ? r : 'japan';
  } catch { return 'japan'; }
}

let region = load();

export const getRegion = () => region;

/** いま一覧に使う区分 */
export const activeRegion = () => (hasOverseas() ? region : 'japan');

export function syncRegionToggles() {
  const show = hasOverseas();
  for (const box of $$('[data-region-toggle]')) {
    box.hidden = !show;
    for (const b of box.querySelectorAll('button')) {
      const sel = b.dataset.region === region;
      b.classList.toggle('on', sel);
      b.setAttribute('aria-pressed', String(sel));
    }
  }
}

export function setRegion(next) {
  if (!valid(next) || next === region) return syncRegionToggles();
  region = next;
  try { localStorage.setItem(KEY, next); } catch { /* 保存できなくても、このあいだは効く */ }
  syncRegionToggles();
  emit('region', next);
}

export function initRegion() {
  document.addEventListener('click', (e) => {
    const b = e.target.closest('[data-region-toggle] [data-region]');
    if (b) setRegion(b.dataset.region);
  });
  on('data', debounce(syncRegionToggles, 500));
  syncRegionToggles();
}
