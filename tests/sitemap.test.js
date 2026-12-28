import test from 'node:test';
import assert from 'node:assert/strict';
import { videoFileNumbers, videoFileUrl, parseVideoSitemap } from '../js/sitemap.js';

const item = (id, title) => `<url>
  <loc>https://www.example.com/video/${id}/slug</loc><lastmod>2026-12-27</lastmod>
  <image:image><image:loc>https://img.example.com/${id}.jpg</image:loc></image:image>
  <video:video>
    <video:thumbnail_loc>https://img.example.com/${id}.jpg</video:thumbnail_loc>
    <video:title><![CDATA[${title}]]></video:title>
    <video:description><![CDATA[説明]]></video:description>
    <video:player_loc>https://www.example.com/embed/${id}</video:player_loc>
    <video:publication_date>2026-12-20</video:publication_date>
    <video:category><![CDATA[Movies]]></video:category>
  </video:video>
</url>`;

test('索引から動画のファイル番号を新しい順に取る', () => {
  const xml = '<loc>https://x/sitemap/?type=other</loc><loc>https://x/sitemap/?type=videos&amp;from_links_videos=2</loc><loc>https://x/sitemap/?type=videos&amp;from_links_videos=10</loc>';
  assert.deepEqual(videoFileNumbers(xml), [10, 2]);
  assert.equal(videoFileUrl('https://x/', 10), 'https://x/sitemap/?type=videos&from_links_videos=10');
});

test('動画のファイルを新しい順に読み取る', () => {
  const rows = parseVideoSitemap(`<urlset>${item(5, 'Old one')}${item(9, 'New <one>')}</urlset>`);
  assert.deepEqual(rows.map((r) => r.id), [9, 5]);
  assert.deepEqual(rows[0], {
    id: 9, link: 'https://www.example.com/video/9/slug', title: 'New <one>', thumb: 'https://img.example.com/9.jpg',
    embed: 'https://www.example.com/embed/9', description: '説明', date: '2026-12-20T00:00:00', tags: ['Movies'],
  });
});
