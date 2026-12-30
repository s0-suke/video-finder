// 履歴タブ（#history）: 再生した動画を、見た日の新しい順に並べる。日付ごとに区切り、検索欄でこの中だけを絞れる

import { $ } from '../util.js';
import { state, on } from '../data.js';
import { viewedAt, recentKeys, historyRow, removeView } from '../history.js';
import { createFeed, bindSearch, videoMatcher, missingVideo } from './feed.js';
import { isSheetOpen } from './sheet.js';
import { dayLabel } from '../list-core.js';

let feed = null;
let query = '';
let dirty = true;

function render({ keep = false } = {}) {
  dirty = false;
  const match = videoMatcher(query);
  const list = recentKeys().map((k) => state.byKey.get(k) || missingVideo(k, historyRow(k))).filter(match);
  feed.setList(list, { keep });
  $('#history-meta').textContent = `${list.length.toLocaleString()} 本${query ? '（検索中）' : ''}`;
}

function init() {
  feed = createFeed({
    grid: $('#history-grid'),
    sentinel: $('#history-sentinel'),
    stateEl: $('#history-state'),
    group: (v) => dayLabel(viewedAt(v.key)),
    onMissing: (v) => {
      if (confirm(`「${v.title}」は、いまの一覧にありません（掲載元を外したか、掲載が終わっています）。\n履歴から削除しますか？`)) removeView(v.key);
    },
    empty: () => (query ? '該当する動画がありません' : '再生した動画がここに並びます'),
  });
  bindSearch($('#hq'), $('#hq-clear'), (q) => { query = q; render(); window.scrollTo(0, 0); }); // 結果は先頭から見せる
  // 開いたまま削除したときや、詳細から再生し直して閉じたときは、その場で並べ直す
  const refresh = () => {
    if (!dirty || location.hash !== '#history') return;
    const y = window.scrollY;
    render({ keep: true });
    window.scrollTo(0, y);
  };
  on('history', () => { dirty = true; if (!isSheetOpen()) refresh(); });
  on('sheetclose', refresh);
  on('data', () => { dirty = true; });
}

export function openHistory() {
  if (!feed) init();
  if (dirty) render();
}
