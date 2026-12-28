// 動画サイトマップ（Google の video sitemap 形式）を公開しているサイトからの取得
//
// WordPress ではないサイト向け。gayporntube.com は、番号の大きいファイルほど新しい（1 ファイル約 2000 件）。
// 全部で 80 万件を超えるので、新しい側だけを取る（crawler.js の SITEMAP_FILES）。
// 解析は DOM に依存しない純粋関数（tests/sitemap.test.js）。

const tag = (block, name) => {
  const m = block.match(new RegExp(`<${name}(?:\\s[^>]*)?>\\s*(?:<!\\[CDATA\\[([\\s\\S]*?)\\]\\]>|([^<]*))`));
  return m ? (m[1] ?? m[2]).trim() : '';
};
const tags = (block, name) => [...block.matchAll(new RegExp(`<${name}(?:\\s[^>]*)?>\\s*(?:<!\\[CDATA\\[([\\s\\S]*?)\\]\\]>|([^<]*))`, 'g'))]
  .map((m) => (m[1] ?? m[2]).trim()).filter(Boolean);
const unescapeXml = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');

/** 索引（sitemap.xml）から、動画のファイルの番号を新しい順で返す */
export function videoFileNumbers(xml) {
  return [...String(xml).matchAll(/type=videos&(?:amp;)?from_links_videos=(\d+)/g)].map((m) => +m[1]).sort((a, b) => b - a);
}

export const videoFileUrl = (base, n) => new URL(`sitemap/?type=videos&from_links_videos=${n}`, base).href;

/** 動画のファイル 1 つを読み取る。新しい順 */
export function parseVideoSitemap(xml) {
  const out = [];
  for (const block of String(xml).split('<url>').slice(1)) {
    const link = unescapeXml(tag(block, 'loc'));
    const id = link.match(/\/video\/(\d+)\//);
    if (!id) continue;
    const day = tag(block, 'video:publication_date').slice(0, 10);
    out.push({
      id: +id[1],
      link,
      title: tag(block, 'video:title'),
      thumb: unescapeXml(tag(block, 'video:thumbnail_loc')),
      embed: unescapeXml(tag(block, 'video:player_loc')),
      description: tag(block, 'video:description'),
      date: /^\d{4}-\d\d-\d\d$/.test(day) ? `${day}T00:00:00` : '',
      tags: [...new Set([...tags(block, 'video:category'), ...tags(block, 'video:tag')])],
    });
  }
  return out.sort((a, b) => b.id - a.id);
}
