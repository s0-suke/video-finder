// 掲載元サイトごとの WordPress の持ち方の違い。
// 多くのサイトは標準の「投稿」（posts / tags / categories）だが、動画専用のテーマは
// 独自の投稿タイプ（例: justthegays.com の video / video_tag / video_category）に入れている。

const STANDARD = { type: 'posts', tagTax: 'tags', catTax: 'categories', tagField: 'tags', catField: 'categories' };

const KINDS = {
  'justthegays.com': { type: 'video', tagTax: 'video_tag', catTax: 'video_category', tagField: 'video_tag', catField: 'video_category', region: 'overseas' },
  // スタジオ公式サイト。無料の予告編・舞台裏映像が付くカテゴリだけを取る。タグは出演者名ではないので使わない。
  'ayorstudios.com': { ...STANDARD, tagField: null, catField: null, region: 'overseas', query: { categories: '17,34' } }, // SCENES, DVD
  // bentleyrace の動画 URL は署名付きで 30 分で切れる（volatile: 本文を毎回取り直す）
  'bentleyrace.com': { ...STANDARD, tagField: null, catField: null, region: 'overseas', query: { categories: '528' }, volatile: true }, // Behind the scenes
};

/** サイト（URL 文字列、または { url }）の持ち方。知らないサイトは標準の投稿 */
export function siteKind(site) {
  const url = typeof site === 'string' ? site : site && site.url;
  let host = '';
  try { host = new URL(url).hostname.replace(/^www\./, ''); } catch { /* 不正な URL は標準扱い */ }
  return KINDS[host] || STANDARD;
}

/** 大きな区分。'overseas'（海外の掲載元）か 'japan' */
export const siteRegion = (site) => siteKind(site).region || 'japan';

/** 取得した 1 件から、タグ・カテゴリの ID を取り出す */
export function termIds(site, raw) {
  const k = siteKind(site);
  return { tags: raw[k.tagField] || [], cats: raw[k.catField] || [] };
}

/** 取得するフィールド（_fields）。標準と同じ形にそろえるため、独自のフィールド名も含める */
export function listFields(site) {
  const k = siteKind(site);
  return ['id', 'date', 'link', 'title', 'featured_media', k.tagField, k.catField].filter(Boolean).join(',');
}
