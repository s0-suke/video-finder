// テレビ（Google TV のアプリ）で動いているときの設定
//
// アプリ（video-finder-tv）は WebView のユーザーエージェントの末尾に「VideoFinderTV/<版>」を付ける。
// 開発中は URL に ?tv を付けても同じ扱いになる。iPhone・PC では IS_TV が偽で、ここの設定は何も効かない。
//
// テレビは 32 ビットで RAM が 2GB 台の機種もあり、全件（4 万件超）の保存・統合は重い（起動に約 20 秒、
// WebView が 400MB 前後まで膨らむ）。そこで、テレビでは各サイトの新しい側だけを持つ。

const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
const query = typeof location !== 'undefined' ? location.search : '';

export const IS_TV = /VideoFinderTV\//.test(ua) || new URLSearchParams(query).has('tv');

/** 各サイトで、新しい側から取るページ数の上限（1 ページ 100 件） */
export const TV_MAX_PAGE = 10;

/** 保存・表示する投稿の上限。超えたら古い順に捨てる（お気に入り・履歴は登録時の情報を持っているので残る） */
export const TV_MAX_POSTS = 6000;
