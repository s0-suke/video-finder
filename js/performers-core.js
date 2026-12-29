// 海外の出演者照合の、DOM・通信に依存しない部分（tests/performers.test.js）

/** タイトルから人名の候補（大文字で始まる語が 2〜3 語続く部分）を抜き出す */
export function nameCandidates(title) {
  const runs = String(title || '').replace(/[’']s\b/g, ',').split(/[^\p{L}\p{M} .’'-]+|\b(?:and|with|by|the|a|in|on|his|her|to|of)\b/iu);
  const out = new Set();
  for (const run of runs) {
    const words = run.trim().split(/\s+/);
    for (let i = 0; i < words.length; i++) {
      for (const n of [3, 2]) {
        const part = words.slice(i, i + n);
        if (part.length === n && part.every((w) => /^\p{Lu}/u.test(w))) out.add(part.join(' '));
      }
    }
  }
  return [...out];
}

/** タグが人名の形（大文字で始まる語が 2〜3 語）か。1 語のタグはジャンル名と区別できないので使わない */
export const isNameTag = (t) => /^\p{Lu}[\p{L}\p{M}.’'-]*( \p{Lu}[\p{L}\p{M}.’'-]*){1,2}$/u.test(String(t || '').trim());

const norm = (s) => String(s || '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

/** ThePornDB の検索結果から、候補と名前が完全に一致する男性を選ぶ。なければ null */
export function pickPerformer(candidate, list) {
  const p = (list || []).find((x) => norm(x.name) === norm(candidate) && /^male$/i.test((x.extras && x.extras.gender) || '') && x._id);
  return p ? { id: p._id, name: p.name, slug: p.slug || '', photo: p.thumbnail || p.image || '' } : null;
}
