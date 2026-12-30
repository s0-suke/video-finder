// 出演者の名前で動画を紐付ける判定の、DOM・通信に依存しない部分（tests/actor-match.test.js）

import { nameCandidates } from './performers-core.js';

export const normName = (s) => String(s || '').normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();

// 動画のタイトル・タグは何度も照合するので、正規化の結果を覚えておく
const normMemo = new Map();
function normCached(s) {
  let r = normMemo.get(s);
  if (r === undefined) { if (normMemo.size > 200000) normMemo.clear(); normMemo.set(s, (r = normName(s))); }
  return r;
}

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

// otokoki の「出演者」には、人名ではなく特徴やプレイを表す項目もある（潮吹き・ゴリマッチョ・サッカー部員など）。名前での紐付けに使わない
const GENERIC = /筋|マッチョ|部員|学生|大生|青年|男子|男優|ノンケ|イケメン|巨根|マラ|亀頭|責め|潮吹|射精|色白|短髪|爽やか|体型|スリム|先生|マスク|リーマン|ボクサー|フィジーカー|童貞|[系顔]$|^next door$/;

// 英字・カタカナの名前は、前後に同じ種類の文字が続くものを除く（「バキ」が「バキバキ」に当たらないように）
const sameKind = (edge, next) => !!next && ((/[a-z0-9]/.test(edge) && /[a-z0-9]/.test(next)) || (KATA.test(edge) && KATA.test(next)));

const boundedAt = (text, n, i) => !sameKind(n[0], text[i - 1]) && !sameKind(n[n.length - 1], text[i + n.length]);

// 1 人分の、探す語。tags はタグの完全一致に、words は本文中の検索に使う
function nameTerms(names, shared) {
  const tags = [];
  const words = [];
  const display = normName(names[0]);
  for (const n of new Set(names.map(normName))) {
    if (n.length < 2 || GENERIC.test(n) || shared(n)) continue;
    const alias = n !== display;
    const ok = usable(n, alias);
    if (alias && !ok) continue;
    tags.push(n);
    words.push(ok ? n : `【${n}】`);
  }
  return { tags, words };
}

/**
 * 国内の出演者たちの名前に当たる動画を調べる索引。entries: [{ id, names: [表示名, ...別名] }]。
 * shared(正規化した名前) が true の名前（別の人も使う名前）は使わない。短い表示名は、タグの完全一致か【名前】の形だけ。短い別名は使わない。
 * 返す関数は (タイトルの配列, タグの配列) -> 当たった id の Set。全員ぶんを 1 回の走査で調べる（語の先頭 2 文字で引く）
 */
export function nameIndex(entries, shared = () => false) {
  const byTag = new Map();
  const byHead = new Map();
  const push = (map, k, v) => { const l = map.get(k); if (l) l.push(v); else map.set(k, [v]); };
  for (const { id, names } of entries) {
    const { tags, words } = nameTerms(names, shared);
    for (const t of tags) push(byTag, t, id);
    for (const w of words) push(byHead, w.slice(0, 2), { w, id });
  }
  return (titles, videoTags = []) => {
    const out = new Set();
    for (const t of videoTags) for (const id of byTag.get(normCached(t)) || []) out.add(id);
    for (const title of titles) {
      const text = normCached(title);
      for (let i = 0; i + 1 < text.length; i++) {
        const list = byHead.get(text.slice(i, i + 2));
        if (!list) continue;
        for (const { w, id } of list) if (text.startsWith(w, i) && boundedAt(text, w, i)) out.add(id);
      }
    }
    return out;
  };
}

/** 1 人分の判定（nameIndex と同じ結果）。当たるかを返す関数。探せる名前がなければ null */
export function nameMatcher(names, shared = () => false) {
  const { tags, words } = nameTerms(names, shared);
  if (!tags.length) return null;
  const tagSet = new Set(tags);
  // 1 人だけなら、本文を 1 文字ずつ調べるより indexOf で探すほうがずっと速い（全件の照合は画面を開くたびに走る）
  const inText = (text, w) => {
    for (let i = text.indexOf(w); i >= 0; i = text.indexOf(w, i + 1)) if (boundedAt(text, w, i)) return true;
    return false;
  };
  return (titles, videoTags = []) => videoTags.some((t) => tagSet.has(normCached(t)))
    || titles.some((title) => { const text = normCached(title); return words.some((w) => inText(text, w)); });
}

/** 海外の動画に出ている人名の候補（正規化済み）。タイトルの人名らしい部分・タグ・照合した名前 */
export function overseasNames(titles, tags = [], perf = []) {
  const out = new Set();
  for (const n of [...tags, ...perf, ...titles.flatMap(nameCandidates)]) out.add(normName(n));
  return out;
}
