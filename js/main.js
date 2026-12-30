// 起動処理とルーティング（#home / #actors / #history / #favs / #settings / #actor/<id>）

import { $, initImageFade } from './util.js';
import { openDB } from './db.js';
import { state, loadAll, rebuild, rebuildAsync, on } from './data.js';
import { crawl, initCrawler, maybeAutoCollect, backfillProgress, repairCodes } from './crawler.js';
import * as player from './player.js';
import * as favorites from './favorites.js';
import * as sync from './sync.js';
import * as details from './details.js';
import * as history from './history.js';
import { initAnalytics, trackView } from './analytics.js';
import { initActors } from './actors.js';
import { initRelease, loadRelease, collectRelease } from './release.js';
import * as version from './version.js';
import * as performers from './performers.js';
import { initSheet, hide as hideSheet } from './ui/sheet.js';
import { initSettings, openSettings } from './ui/settings.js';
import { initTabbar, pageOf, switchHash, renderTabs } from './ui/tabbar.js';
import { initLayout } from './ui/layout.js';
import { initHeadroom } from './ui/headroom.js';
import { initRegion } from './ui/region.js';
import { openHome, filters } from './ui/home.js';
import { openHistory } from './ui/history-view.js';
import { openFavs, favSegment } from './ui/favs.js';
import { openActors, renderActorPage, initActorPage, actorIdFromHash, actorBack, actorFrom, dropSnapshots, takePush, enterActor } from './ui/actors.js';
import { slideOut, settle } from './ui/nav.js';
import { showSnapshot, takeTap } from './ui/snapshot.js';
import { initPeek } from './ui/peek.js';
import { initZoom } from './ui/zoom.js';
import { openDetail } from './ui/detail.js';

// 開いているページだけを表示する。ページは URL のハッシュで決まる（ui/tabbar.js の pageOf）
const PAGES = { home: '#view-home', actors: '#view-actors', history: '#view-history', favs: '#view-favs', actor: '#view-actor', settings: '#view-settings' };
let lastPage = '';
const scrollAt = {}; // ページごとのスクロール位置（タブを行き来しても、見ていた位置に戻る）

/** アクセス解析に残す画面の名前 */
const surfaceOf = (page) => (page === 'home' ? `home:${filters.view}` : page === 'favs' ? `favs:${favSegment()}` : page);

let underPage = ''; // 出演者のページ（重ねる層）の下に見えているタブのページ

/** タブのページを 1 つだけ表示して、中身を開く */
function showPage(page) {
  for (const [p, sel] of Object.entries(PAGES)) if (p !== 'actor') $(sel).classList.toggle('hidden', p !== page);
  if (page === 'settings') openSettings();
  else if (page === 'home') openHome();
  else if (page === 'actors') openActors();
  else if (page === 'history') openHistory();
  else if (page === 'favs') openFavs();
}

// 位置の復元は自分で行う（ブラウザの自動復元が、検索結果の先頭へ移したあとに上書きしないように）
window.history.scrollRestoration = 'manual';

function route() {
  const page = pageOf();
  if (lastPage && lastPage !== 'actor') scrollAt[lastPage] = window.scrollY;
  hideSheet();
  const changed = page !== lastPage;
  const from = lastPage;
  lastPage = page;
  trackView(surfaceOf(page));
  renderTabs();
  const layer = $(PAGES.actor);
  if (page === 'actor') {
    // 下のページは消さずに、出演者のページを重ねる
    if (from && from !== 'actor') underPage = from;
    if (!underPage) { underPage = pageOf(actorFrom) === 'actor' ? 'actors' : pageOf(actorFrom); showPage(underPage); }
    const push = takePush();
    layer.classList.remove('hidden');
    renderActorPage(actorIdFromHash());
    if (push && from) enterActor();
    return;
  }
  // 同じタブの下へ戻るときは、そのまま見せる（位置も変えない）。別のタブへ移るときは切り替える
  // （下のページは作り直さない。作り直すと、見ていた位置や読み込んだ分が失われる）
  const back = from === 'actor' && page === underPage;
  if (!back) showPage(page);
  else if (page !== 'settings') {
    // 出演者のページを見ているあいだの変化（視聴履歴・お気に入りなど）があれば作り直し、見ていた位置に戻す
    const y = window.scrollY;
    showPage(page);
    if (window.scrollY !== y) restoreScroll(y);
  }
  if (from === 'actor') {
    dropSnapshots();
    const close = () => { layer.classList.add('hidden'); settle(layer, $(PAGES[page])); };
    // ‹ 戻る・スワイプは先に層を出し終えている。タブを押して戻ったときは、ここで出す
    if (back && !layer.style.transform) slideOut(layer, $(PAGES[page])).then(() => { if (pageOf() !== 'actor') close(); });
    else close();
  }
  underPage = '';
  // 別のページから来たときは、そのページで見ていた位置へ
  if (!back) restoreScroll(changed ? scrollAt[page] || 0 : 0);
}

/** y へスクロールする。一覧が作り直されて高さが足りないときは、末尾に着くたびに続きが読み込まれるので、届くまで繰り返す */
let restoreToken = 0;
function restoreScroll(y) {
  const mine = ++restoreToken;
  let n = 0;
  const step = () => {
    if (mine !== restoreToken) return; // 別のページに移った
    window.scrollTo(0, y);
    if (Math.abs(window.scrollY - y) < 4 || n++ > 25) return;
    setTimeout(step, 80);
  };
  step();
}

// iPhone の Safari で開いているときだけ、ホーム画面への追加を案内する（閉じたら出さない）
function installTip() {
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent);
  const standalone = navigator.standalone || matchMedia('(display-mode: standalone)').matches;
  let dismissed = false;
  try { dismissed = localStorage.getItem('installTipDismissed') === '1'; } catch { /* 無視 */ }
  if (!ios || standalone || dismissed) return;
  const el = $('#install-tip');
  el.innerHTML = '<b>ホーム画面に追加すると、アプリとして全画面で使えます</b><br>共有ボタン →「ホーム画面に追加」。収集したデータも消えにくくなります。<button class="close" aria-label="閉じる">×</button>';
  el.classList.remove('hidden');
  el.querySelector('.close').onclick = () => {
    el.classList.add('hidden');
    try { localStorage.setItem('installTipDismissed', '1'); } catch { /* 無視 */ }
  };
}

async function boot() {
  initImageFade();
  document.documentElement.classList.add('fade-img');
  initLayout(); // 列数を先に決めてから、前回の先頭を出す
  showSnapshot();
  // 読み込み中でもタブは押せるようにする（行き先だけ覚えて、できあがったら開く。initTabbar が置き換える）
  $('#tabbar').onclick = (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    window.history.replaceState(window.history.state, '', `${location.pathname}${location.search}#${b.dataset.tab}`);
    for (const x of $('#tabbar').querySelectorAll('button')) x.classList.toggle('on', x === b);
  };
  await openDB();
  // 投稿と発売日の対応表を読んでから、一覧を 1 回だけ作る（6 万件の作り直しは iPhone で 1 秒前後かかる）
  await Promise.all([loadAll(), loadRelease()]);
  // 区切りながら作る（作っているあいだも、タップの手応えを返せるように）
  if (!(await rebuildAsync())) rebuild();
  await initCrawler();
  await Promise.all([favorites.init().then(() => sync.init()), history.init(), player.init(), details.init(), initRelease(), initActors(), initAnalytics(), performers.init()]);

  version.init();
  initSheet();
  initPeek();
  initZoom();
  initSettings();
  initTabbar();
  initRegion();
  initHeadroom();
  initActorPage({ onBack: () => {
    const { hash, reopen } = actorBack();
    switchHash(hash);
    if (reopen) reopen();
  } });
  // 国内/海外を切り替えたら、別の区分の位置には戻さない
  on('region', () => { scrollAt.home = 0; scrollAt.actors = 0; });
  on('progress', () => {
    $('#progress').classList.toggle('on', crawl.running);
    // 初回の全件取得中は一覧の上に進み具合を出す
    const p = crawl.running ? backfillProgress() : null;
    $('#banner').classList.toggle('hidden', p == null);
    if (p != null) {
      $('#banner').innerHTML = `<b>はじめての取得中… ${Math.floor(p * 100)}%</b> 開いたままにすると早く終わります<div class="bar"><span style="width:${(p * 100).toFixed(1)}%"></span></div>`;
    }
  });

  installTip();
  // はじめに開くのはホーム（ハッシュがなければ、ホームにする。昔の形のハッシュも）
  if (pageOf() === 'home' && location.hash !== '#home') window.history.replaceState(window.history.state, '', `${location.pathname}${location.search}#home`);
  route();
  addEventListener('hashchange', route);
  // 読み込み中に押されたカードがあれば開く
  const tapped = takeTap();
  if (tapped && pageOf() === 'home') {
    const card = document.querySelector(`#home-grid .card[data-key="${CSS.escape(tapped)}"]`);
    if (card) card.click();
    else if (state.byKey.has(tapped)) openDetail(state.byKey.get(tapped));
  }
  // ホームを検索語などを指定して開くとき（ui/home.js の showHome）は、下に残っているホームを使わず、先頭から作り直す
  addEventListener('vfshowhome', () => { underPage = ''; scrollAt.home = 0; });
  addEventListener('vfrestore', (e) => restoreScroll(e.detail)); // 「前の一覧に戻る」で、見ていた位置へ

  // 各サイトの収集が終わってから、発売日の目安（otokoki）の差分を取る
  const auto = () => {
    performers.matchPerformers(); // 収集と並行して、海外の出演者を照合する
    return maybeAutoCollect().then(() => collectRelease()).then(() => repairCodes());
  };
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') auto(); });
  addEventListener('online', () => auto()); // 通信が戻ったら、止まっていた分を取りに行く
  setInterval(auto, 60 * 1000);
  auto();
}

if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch(() => {});
// ホーム画面に追加したアプリのデータを iOS が勝手に消さないよう、永続化をお願いする
if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});

boot().then(() => {
  // ?selftest: 画面の自動テスト（開発用）
  if (new URLSearchParams(location.search).has('selftest')) import('./selftest.js').then((m) => m.runSelftest());
});
