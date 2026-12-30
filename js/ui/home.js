// ホーム（#home）: 動画の一覧。すべての動画を新しい順に並べる（新着には NEW の印）。チップ・絞り込み・検索で自分の興味のある動画だけにできる
//
//   チップ: すべて / ★お気に入りスタジオ / 上位のスタジオ… / スタジオ一覧…
//   絞り込みシート: 日付の基準・並び順・スタジオ・取得元サイト・サムネなし（サムネのない動画は、はじめは隠す）
//   検索欄: 動画のタイトル・品番・タグ・スタジオ名。右のボタンで 1 列 / 2 列の表示を切り替える（ui/layout.js）
// 条件は端末に覚える（検索語は覚えない）。一番上で下に引っ張ると新着を取りに行く。

import { $, esc, toast, debounce, haptic, setChips } from '../util.js';
import { state, on, isNew, regionOf, hasOverseas } from '../data.js';
import { crawl, collectWithResult, backfillProgress } from '../crawler.js';
import { descendantKeys } from '../studios.js';
import { favStudioKeys, isFavStudio, toggleFavStudio } from '../studio-favs.js';
import { track, trackView } from '../analytics.js';
import { createFeed, bindSearch, videoMatcher } from './feed.js';
import { openFilters, openStudioPicker } from './filters.js';
import { isSheetOpen } from './sheet.js';
import { getRegion, setRegion, syncRegionToggles } from './region.js';
import { actorNav, restoreActorNav } from './actors.js';
import { switchHash } from './tabbar.js';
import { saveSnapshot } from './snapshot.js';

const CHIP_STUDIOS = 12;
const KEY = 'homeFilters2';
const DEFAULTS = { view: 'all', studio: '', site: '', sort: 'new', dateBy: 'post', hideNoThumb: true };

const saved = (() => { try { return JSON.parse(localStorage.getItem(KEY) || '{}') || {}; } catch { return {}; } })();
// view: 'all' = すべて / 'fav' = お気に入りのスタジオ
export const filters = { ...DEFAULTS, ...saved, q: '' };
if (!['all', 'fav'].includes(filters.view)) filters.view = 'all';
filters.region = getRegion(); // 出演者タブと共通（ui/region.js）

let feed = null;
let search = null;
let dirty = true; // 隠れているあいだにデータが変わった（開いたときに作り直す）
let shuffleSeed = String(Math.random());
const trail = []; // タグやスタジオから開く前の画面（「前の一覧に戻る」で使う）
let moving = false; // 自分で区分を切り替えている間（trail を消さない）

const save = () => { try { const { q, ...rest } = filters; localStorage.setItem(KEY, JSON.stringify(rest)); } catch { /* 保存できなくても動く */ } };

function hash(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

// ───────────── 並べる動画 ─────────────

function compute() {
  const match = videoMatcher(filters.q);
  const region = hasOverseas() ? filters.region : ''; // 海外のサイトがなければ区分で分けない
  const siteId = filters.site ? +filters.site : null;
  const studioSet = filters.studio ? descendantKeys(state.studios, filters.studio) : null;
  let favSet = null;
  if (filters.view === 'fav') {
    favSet = new Set();
    for (const k of favStudioKeys()) for (const x of descendantKeys(state.studios, k)) favSet.add(x);
  }
  let out = state.videos.filter((v) =>
    (!favSet || favSet.has(v.studioKey)) &&
    (!studioSet || studioSet.has(v.studioKey)) &&
    (!siteId || v.siteIds.has(siteId)) &&
    (!region || regionOf(v) === region) &&
    (!filters.hideNoThumb || v.thumb) &&
    match(v));
  if (filters.sort === 'random') {
    const r = new Map(out.map((v) => [v.key, hash(v.key + shuffleSeed)]));
    out.sort((a, b) => r.get(a.key) - r.get(b.key));
  } else if (filters.dateBy === 'release') {
    // 発売日の分かるものだけを並べ替え、不明なものは（掲載日の順で）後ろに回す
    const known = out.filter((v) => v.release).sort((a, b) => (a.release < b.release ? 1 : a.release > b.release ? -1 : 0));
    if (filters.sort === 'old') known.reverse();
    out = [...known, ...out.filter((v) => !v.release)];
  } else if (filters.sort === 'old') out.reverse(); // state.videos は掲載日の新しい順
  return out;
}

// ───────────── 表示 ─────────────

function renderChips() {
  const two = hasOverseas();
  syncRegionToggles();
  // スタジオは国内の掲載元の分類なので、海外では出さない
  if (two && filters.region === 'overseas') { $('#home-chips').innerHTML = ''; $('#filter-btn').classList.toggle('active', !!(filters.site || filters.sort !== 'new' || !filters.hideNoThumb)); return; }
  const roots = state.studios.filter((s) => !s.parent);
  const top = roots.slice(0, CHIP_STUDIOS);
  // 選んでいるスタジオが上位に入っていなくても（子のスタジオでも）チップに出す
  if (filters.studio && !top.some((s) => s.key === filters.studio)) {
    const cur = state.studios.find((s) => s.key === filters.studio);
    if (cur) top.unshift(cur);
  }
  const chip = (on, attrs, label) => `<button class="chip ${on ? 'on' : ''}" ${attrs}>${label}</button>`;
  const html =
    chip(filters.view === 'all' && !filters.studio, 'data-all', 'すべて') +
    chip(filters.view === 'fav', 'data-view="fav"', '★ お気に入りスタジオ') +
    top.map((s) => chip(filters.studio === s.key, `data-studio="${esc(s.key)}"`, esc(s.name))).join('') +
    (state.studios.length ? '<button class="chip more" data-more>スタジオ一覧…</button>' : '');
  setChips($('#home-chips'), html, '.chip.on:not([data-view])');
  $('#filter-btn').classList.toggle('active', !!(filters.site || filters.sort !== 'new' || filters.dateBy !== 'post' || !filters.hideNoThumb));
}

// 効いている条件（view 以外）。件数の横に × 付きで出し、押すと外せる
function conditions() {
  const c = [];
  if (filters.dateBy === 'release') c.push({ id: 'dateBy', label: '発売日順' });
  if (filters.sort === 'old') c.push({ id: 'sort', label: '古い順' });
  if (filters.sort === 'random') c.push({ id: 'sort', label: 'ランダム' });
  if (filters.site) c.push({ id: 'site', label: (state.sites.find((s) => String(s.id) === String(filters.site)) || {}).name || 'サイト' });
  if (!filters.hideNoThumb) c.push({ id: 'hideNoThumb', label: 'サムネなしも表示' });
  if (filters.studio) c.push({ id: 'studio', label: (state.studios.find((x) => x.key === filters.studio) || {}).name || 'スタジオ' });
  return c;
}

function renderMeta(count) {
  const star = filters.studio
    ? `<button class="cond star ${isFavStudio(filters.studio) ? 'on' : ''}" data-favstudio aria-pressed="${isFavStudio(filters.studio)}">${isFavStudio(filters.studio) ? '★ お気に入り中' : '☆ お気に入りにする'}</button>`
    : '';
  const back = trail.length ? '<button class="cond back" data-back>‹ 前の一覧に戻る</button>' : '';
  // 取得できないサイトがあるときは知らせる（押すと設定で理由が分かる）。収集中は結果がまだなので出さない
  const failed = crawl.running ? 0 : state.sites.filter((s) => s.enabled && s.error).length;
  const fail = failed ? `<button class="cond fail" data-settings>⚠ ${failed} サイト取得できません ›</button>` : '';
  $('#home-meta').innerHTML = `${back}<span>${count.toLocaleString()} 件</span>` + fail +
    conditions().map((c) => `<button class="cond" data-clear="${c.id}" aria-label="${esc(c.label)}を外す">${esc(c.label)} <b>×</b></button>`).join('') + star;
}

const emptyText = () => {
  if (!state.posts.size) return crawl.running ? '収集中です。少し待つと表示されます…' : 'まだデータがありません。設定から収集してください';
  if (filters.view === 'fav' && !favStudioKeys().length) return 'お気に入りのスタジオがありません。「スタジオ一覧…」の ☆ で追加できます';
  if (filters.q || filters.studio || filters.site || filters.view !== 'all' || !filters.hideNoThumb) {
    // 検索は選んでいる区分（国内 / 海外）の中だけ。もう一方にあれば、そちらへ移れるようにする
    const other = filters.region === 'overseas' ? 'japan' : 'overseas';
    let found = 0;
    if (filters.q && hasOverseas()) {
      const match = videoMatcher(filters.q);
      for (const v of state.videos) if (regionOf(v) === other && (!filters.hideNoThumb || v.thumb) && match(v)) found++;
    }
    const jump = found ? `<button class="btn primary" data-other="${other}">${other === 'overseas' ? '海外' : '国内'}の ${found.toLocaleString()} 件を見る</button>` : '';
    return `該当する動画がありません<div class="btn-row" style="justify-content:center">${jump}<button class="btn" data-clear="all">すべての条件を外す</button></div>`;
  }
  if (crawl.running && backfillProgress() !== null) return '収集中です。少し待つと表示されます…';
  return '該当する動画がありません';
};

/** 一覧を作り直す。keepScroll: いまの位置を保つ（収集で増えたとき） */
function render({ keepScroll = false } = {}) {
  dirty = false;
  const y = window.scrollY;
  const list = compute();
  hidePill();
  $('#home-grid').classList.remove('stale');
  feed.setList(list, { keep: keepScroll }); // 位置を保つときは、読み進めた分まで描く
  renderMeta(list.length);
  renderChips();
  saveSnapshot($('#home-grid'), $('#home-meta'), filters.q);
  if (keepScroll) window.scrollTo(0, y); else window.scrollTo(0, 0);
}

const hidePill = () => $('#new-pill').classList.add('hidden');

/** 読み進めている途中で新しい動画が届いたら、一覧は入れ替えずに知らせる（押すと先頭から作り直す） */
function showPill() {
  if (filters.q || filters.sort !== 'new') return;
  const have = new Set(feed.list().map((v) => v.key));
  const newest = feed.list()[0]?.date || '';
  // 全件取得中は古い動画も届くので、いま先頭にある動画より新しいものだけを数える
  const n = compute().filter((v) => !have.has(v.key) && v.date >= newest).length;
  if (!n) return hidePill();
  const pill = $('#new-pill');
  pill.textContent = `↑ 新しい動画 ${n.toLocaleString()} 本`;
  pill.style.setProperty('--head', `${document.querySelector('#view-home header').offsetHeight}px`); // 位置は css がヘッダーの出し入れに合わせる
  pill.classList.remove('hidden');
}

/** 引っ張って新着を確認して、結果を知らせる */
async function refresh() {
  if (!navigator.onLine) return toast('インターネットに接続されていません');
  // 収集中なら、輪を出したままその終わりを待って知らせる
  const { n, text } = await collectWithResult({ join: true });
  toast(text);
  if (n && location.hash === '#home' && window.scrollY < 300 && !isSheetOpen()) render({ keepScroll: true });
}

const commit = () => { trail.length = 0; save(); trackView(`home:${filters.view}`); render(); };

// ───────────── 外から ─────────────

/** ホームを、検索語・スタジオを指定して開く（詳細のタグ・スタジオから）。タブの切り替えは main.js のハッシュで行う */
export function showHome({ q = '', studio = '', region = studio ? 'japan' : getRegion() } = {}) {
  const hash = location.hash || '#home';
  trail.push({ hash, filters: { ...filters }, y: window.scrollY, actor: hash.startsWith('#actor/') ? actorNav() : null });
  if (trail.length > 20) trail.shift();
  moving = true;
  setRegion(region);
  moving = false;
  // 並び順などの自分で選んだ条件は保ち、ここで指定した絞り込みは保存しない（次に開くと元の条件に戻る）
  Object.assign(filters, { region, view: 'all', studio, site: '' });
  filters.q = q;
  if (search) search.put(q); // 描き直しは、ページを移したあとの route が 1 回だけ行う
  dirty = true;
  dispatchEvent(new Event('vfshowhome'));
  goHash('#home');
}

function goHash(hash) {
  history.replaceState(history.state, '', `${location.pathname}${location.search}${hash}`);
  dispatchEvent(new HashChangeEvent('hashchange'));
}

/** タグやスタジオから開く前の画面へ、条件と見ていた位置ごと戻る */
function goBack() {
  const prev = trail.pop();
  if (!prev) return;
  moving = true;
  setRegion(prev.filters.region);
  moving = false;
  Object.assign(filters, prev.filters);
  if (search) search.put(filters.q);
  if (!trail.length) save(); // 区分の切り替えで消えた、自分で選んだ条件を残し直す
  dirty = true;
  dispatchEvent(new Event('vfshowhome'));
  // 出演者のページへ戻るときは、先に下にあったタブを出してから重ねる
  goHash(prev.actor ? prev.actor.from : prev.hash);
  dispatchEvent(new CustomEvent('vfrestore', { detail: prev.y }));
  if (prev.actor) {
    restoreActorNav(prev.actor);
    goHash(prev.hash);
  }
}

/** タブバーのホームをもう一度押したとき: 先頭へ。先頭なら、絞り込みを外して「すべて」へ */
export function homeToTop() {
  if (window.scrollY > 60) return window.scrollTo({ top: 0, behavior: 'smooth' });
  if (!$('#new-pill').classList.contains('hidden')) return render(); // 新着があれば、もう一度押して出す
  trail.length = 0;
  $('#home-meta [data-back]')?.remove();
  if (filters.view !== 'all' || filters.studio || filters.q) {
    Object.assign(filters, { view: 'all', studio: '' });
    if (search) search.set(''); else filters.q = '';
    commit();
  }
}

function clearCondition(id) {
  if (id === 'all') { Object.assign(filters, { view: 'all', studio: '', site: '', hideNoThumb: true }); if (search) search.set(''); else filters.q = ''; }
  else filters[id] = DEFAULTS[id];
  if (id === 'sort') shuffleSeed = String(Math.random());
  commit();
}

// ───────────── 起動 ─────────────

function init() {
  feed = createFeed({ grid: $('#home-grid'), sentinel: $('#home-sentinel'), stateEl: $('#home-state'), empty: emptyText, dateBy: () => filters.dateBy });
  // 起動中に打ち始めた文字は消さずに、そのまま絞り込みに使う
  if ($('#q').value) filters.q = $('#q').value.trim(); else $('#q').value = filters.q;
  search = bindSearch($('#q'), $('#q-clear'), (q) => {
    trail.length = 0;
    filters.q = q;
    render();
    if (q) setTimeout(() => { if (filters.q === q) track('search', { len: q.length, n: feed.list().length, at: 'home' }); }, 1200);
  });

  on('region', (region) => {
    if (!moving) trail.length = 0;
    // 区分を変えたら、その区分に無いスタジオ・サイトの絞り込みは外す
    Object.assign(filters, { region, view: 'all', studio: '', site: '' });
    save();
    if (location.hash === '#home') { trackView(`home:${filters.view}`); render(); } else dirty = true;
  });
  $('#home-chips').onclick = (e) => {
    const b = e.target.closest('.chip');
    if (!b) return;
    if (b.dataset.more !== undefined) return openStudioPicker({ current: filters.studio, onPick: (key) => { filters.studio = key; commit(); } });
    if (b.dataset.all !== undefined) { Object.assign(filters, { view: 'all', studio: '' }); return commit(); } // 「すべて」は、スタジオの絞り込みも外す
    if (b.dataset.view) { filters.view = b.dataset.view; return commit(); }
    if (b.dataset.studio) { filters.studio = filters.studio === b.dataset.studio ? '' : b.dataset.studio; commit(); }
  };
  $('#filter-btn').onclick = () => openFilters(filters, (v) => { if (v.sort === 'random') shuffleSeed = String(Math.random()); Object.assign(filters, v); commit(); });
  const onClick = (e) => {
    if (e.target.closest('[data-back]')) return goBack();
    if (e.target.closest('[data-settings]')) return switchHash('#settings');
    const other = e.target.closest('[data-other]');
    if (other) { // 「前の一覧に戻る」は残したまま、区分だけ移る
      moving = true;
      setRegion(other.dataset.other);
      moving = false;
      return;
    }
    const c = e.target.closest('[data-clear]');
    if (c) return clearCondition(c.dataset.clear);
    const v = e.target.closest('[data-view]');
    if (v) { filters.view = v.dataset.view; return commit(); }
    if (e.target.closest('[data-favstudio]')) {
      const s = state.studios.find((x) => x.key === filters.studio);
      const added = toggleFavStudio(filters.studio, s ? s.name : filters.studio);
      toast(added ? `★ ${s ? s.name : ''} をお気に入りにしました` : `${s ? s.name : ''} をお気に入りから外しました`);
      renderMeta(feed.list().length);
    }
  };
  $('#home-meta').addEventListener('click', onClick);
  $('#home-state').addEventListener('click', onClick);

  // 一番上で下に引っ張ると新着を取りに行く（ホーム画面アプリには標準の引っ張って更新がないため）
  const ptr = $('#ptr');
  let pullStart = null, pulled = 0;
  addEventListener('touchstart', (e) => {
    pullStart = location.hash === '#home' && !e.target.closest('#dock, input') && window.scrollY <= 0 && !isSheetOpen() ? e.touches[0].clientY : null;
  }, { passive: true });
  addEventListener('touchmove', (e) => {
    if (pullStart == null) return;
    pulled = Math.max(0, e.touches[0].clientY - pullStart);
    if (ptr.classList.contains('busy')) return;
    ptr.style.transition = 'none';
    ptr.style.height = Math.min(pulled * 0.5, 60) + 'px';
    ptr.firstElementChild.style.transform = `rotate(${pulled * 2.4}deg)`;
    if (pulled > 110 && !ptr.classList.contains('armed')) haptic(); // 離せば確認する、という手応え
    ptr.classList.toggle('armed', pulled > 110);
  }, { passive: true });
  const endPull = () => {
    pullStart = null; pulled = 0;
    ptr.style.transition = '';
    ptr.classList.remove('armed');
    if (!ptr.classList.contains('busy')) ptr.style.height = '0px';
  };
  addEventListener('touchcancel', endPull);
  addEventListener('touchend', () => {
    if (pullStart == null) return;
    if (pulled > 110 && !ptr.classList.contains('busy')) {
      ptr.style.transition = '';
      ptr.style.height = '48px';
      ptr.firstElementChild.style.transform = '';
      ptr.classList.add('busy');
      refresh().catch(() => toast('取得できませんでした')).finally(() => { ptr.classList.remove('busy'); ptr.style.height = '0px'; });
    }
    endPull();
  });

  // データが増えたら、先頭付近を見ているときだけ作り直す（読み進めている途中で入れ替わらないように）
  const onData = debounce(() => {
    if (location.hash !== '#home') { dirty = true; return; }
    if (window.scrollY < 300 && !isSheetOpen()) render({ keepScroll: true }); else { renderChips(); showPill(); }
  });
  $('#new-pill').onclick = () => { render(); };
  on('sites', () => { if (location.hash === '#home') render({ keepScroll: true }); else dirty = true; });
  on('data', () => { if (location.hash !== '#home') dirty = true; else onData(); });
  // 一覧が空のあいだは、収集の始まりに合わせて案内を書き直す（はじめての起動で「データがありません」のままにしない）
  let running = false;
  on('progress', () => {
    if (!feed.list().length) $('#home-state').innerHTML = emptyText();
    if (running !== crawl.running) { running = crawl.running; renderMeta(feed.list().length); } // 取得の失敗の知らせを出し入れする
  });
  let favDirty = false;
  on('favstudios', () => { if (filters.view === 'fav') { dirty = true; favDirty = true; } if (location.hash === '#home') renderMeta(feed.list().length); });
  on('sheetclose', () => { if (favDirty && location.hash === '#home') { favDirty = false; render({ keepScroll: true }); } });
}

/** ページを開いたとき（route から）。作ってあって変わっていなければ、そのまま見せる */
export function openHome() {
  if (!feed) init();
  if (filters.region !== getRegion()) { Object.assign(filters, { region: getRegion(), view: 'all', studio: '', site: '' }); dirty = true; }
  if (dirty || !feed.list().length) render({ keepScroll: true }); else renderChips();
}
