// 앱 프롬프트의 자리 표시([Image N] · [Video N] · [Audio N] · [Start Frame] · [End Frame])를 회사마다 다른 글로 바꾼다(26.12.25~).
// 괄호가 없는 글(image 1 · @Image1)은 옆 글자에 붙으면 뜻이 바뀐다 — '[Image 1]2명' 이 'image 12명'(12번 사진)이 되던 것.
// 그래서 영문 · 숫자끼리 맞닿는 곳만 한 칸 띄운다. 한글 조사('[Image 1]이')는 붙은 그대로다. 순수 함수 — 화면 · 저장을 읽지 않는다.
const TAG = /\[(?:(Image|Video|Audio) (\d+)|(Start|End) Frame)\]/g;
const WORD = /[A-Za-z0-9_]/;
export type TagWords = { ref: (kind: 'Image' | 'Video' | 'Audio', n: string) => string; start?: string; end?: string };
/** start · end 를 안 주면 프레임 표시는 그대로 둔다. */
export function swapTags(text: string, to: TagWords): string {
  const src = String(text || '');
  let out = '', at = 0;
  const add = (piece: string) => { if (piece) out += (WORD.test(out.slice(-1)) && WORD.test(piece[0]) ? ' ' : '') + piece; };
  for (const m of src.matchAll(TAG)) {
    add(src.slice(at, m.index));
    add(m[1] ? to.ref(m[1] as 'Image' | 'Video' | 'Audio', m[2]) : (m[3] === 'Start' ? to.start : to.end) ?? m[0]);
    at = m.index! + m[0].length;
  }
  add(src.slice(at));
  return out;
}
/** HappyWan 이 부르는 이름(Image 1 — 대괄호 · @ 없음). 원천 길(send-request hwPayload)과 Atlas 길(atlas.ts)이 같이 쓴다. */
export const hwPromptText = (text: string): string => swapTags(text, { ref: (k, n) => `${k} ${n}`, start: 'the first frame', end: 'the last frame' });
