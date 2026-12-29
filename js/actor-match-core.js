// 出演者の名前で動画を紐付ける判定の、DOM・通信に依存しない部分（tests/actor-match.test.js）

import { nameCandidates } from './performers-core.js';

export const normName = (s) => String(s || '').normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();

const LATIN = /^[a-z0-9 .'’_-]+$/;
const KATA = /[ァ-ヴー]/;
const KATA_ONLY = /^[ァ-ヴー・]+$/;
const KANJI = /\p{Script=Han}/u;

// 本文中の名前として探してよいか（短い名前は、別の言葉の一部や別の人に当たりやすい）。
// 別名は通称が多い（MAKOTO など）ので、姓名の形（漢字 4 文字以上か、空白で区切った名前）だけ
function usable(n, alias) {
  if (alias) return (n.includes(' ') && n.length >= 5) || (KANJI.test(n) && n.length >= 4);
  if (LATIN.test(n) || KATA_ONLY.test(n)) return n.length >= 4;
  return KANJI.test(n) && n.length >= 3;
}

// 英字・カタカナの名前は、前後に同じ種類の文字が続くものを除く（「バキ」が「バキバキ」に当たらないように）
const sameKind = (edge, next) => !!next && ((/[a-z0-9]/.test(edge) && /[a-z0-9]/.test(next)) || (KATA.test(edge) && KATA.test(next)));

function contains(text, n) {
  for (let i = text.indexOf(n); i >= 0; i = text.indexOf(n, i + 1)) {
    if (!sameKind(n[0], text[i - 1]) && !sameKind(n[n.length - 1], text[i + n.length])) return true;
  }
  return false;
}

/**
 * 国内の出演者の名前に当たる動画かを返す関数。探せる名前がなければ null。
 * names: [表示名, ...別名]。shared(正規化した名前) が true の名前（別の人も使う名前）は使わない。
 * 短い表示名は、タグの完全一致か【名前】の形だけ。短い別名は使わない
 */
export function nameMatcher(names, shared = () => false) {
  const tags = new Set();
  const words = [];
  const display = normName(names[0]);
  for (const n of new Set(names.map(normName))) {
    if (n.length < 2 || shared(n)) continue;
    const alias = n !== display;
    const ok = usable(n, alias);
    if (alias && !ok) continue;
    tags.add(n);
    words.push(ok ? n : `【${n}】`);
  }
  if (!tags.size) return null;
  return (titles, videoTags = []) => videoTags.some((t) => tags.has(normName(t))) || titles.some((t) => {
    const text = normName(t);
    return words.some((w) => contains(text, w));
  });
}

/** 海外の動画に出ている人名の候補（正規化済み）。タイトルの人名らしい部分・タグ・照合した名前 */
export function overseasNames(titles, tags = [], perf = []) {
  const out = new Set();
  for (const n of [...tags, ...perf, ...titles.flatMap(nameCandidates)]) out.add(normName(n));
  return out;
}
