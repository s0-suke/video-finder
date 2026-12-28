// 投稿本文の中で、スクリプトが後から差し込むプレイヤーの URL を割り出す（DOM に依存しない純粋関数。テレビ用画面 tv/ からも使う）

// gayvidsclub の一部の投稿は、iframe の代わりに
//   <div id="07b02207602203a0220...07d"></div> + 読み込み用スクリプト（loadermain.appspot.com）
// を置き、スクリプトが hqq.tv のプレイヤーを差し込む。id は JSON（{"v":"<動画 ID>"}）の各文字を
// 3 桁の 16 進数にしたもの。スクリプトを動かさずに、id から埋め込み URL を作る
export function scriptPlayerOf(id) {
  const s = String(id || '');
  if (s.length < 15 || s.length % 3 || !/^07b[0-9a-f]+07d$/i.test(s)) return null;
  let json = '';
  for (let i = 0; i < s.length; i += 3) json += String.fromCharCode(parseInt(s.slice(i, i + 3), 16));
  try {
    const v = JSON.parse(json).v;
    return typeof v === 'string' && /^[A-Za-z0-9_-]{4,40}$/.test(v) ? `https://hqq.tv/e/${v}` : null;
  } catch {
    return null;
  }
}

/** 本文の中の、動画ファイルの直リンク（[videopack]URL[/videopack] の形。justthegays など） */
export function videopackUrls(html) {
  return [...String(html || '').matchAll(/\[videopack[^\]]*\]\s*(https?:\/\/[^\s\[<]+)/gi)].map((m) => m[1]);
}

/** iframe ではなく、そのまま再生する動画ファイルの URL か */
export const isMediaFile = (u) => /\.(mp4|m3u8|webm)(\?|#|$)/i.test(String(u || ''));

/** 動画ファイルは https で読む（http のままだとブラウザや TV アプリが止める） */
export const secureMedia = (u) => (u && isMediaFile(u) ? u.replace(/^http:/i, 'https:') : u);
