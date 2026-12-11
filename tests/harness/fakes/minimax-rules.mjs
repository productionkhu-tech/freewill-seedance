// 가짜 MiniMax 의 요청 검사(26.12.12~) — 문서(platform.minimax.io, 12/12 읽음)의 규칙. 가짜 서버(fakes/byteplus.mjs)와 요청 모양 시험(minimax/payload-check.ts)이 같이 쓴다.
// 어기면 그 까닭(글), 맞으면 ''. 진짜 MiniMax 로 확인한 규칙이 아니다 — 문서대로다(HANDOFF §5-11 미확인).
export const MM_RES_OF = { 'MiniMax-H3': ['480P', '768P', '2K'], 'MiniMax-H3-Highspeed': ['480P', '768P'] };
export const MM_RATIOS = ['adaptive', '21:9', '16:9', '4:3', '1:1', '3:4', '9:16'];
const ROLES = { image_url: ['first_frame', 'last_frame', 'reference_image'], video_url: ['reference_video'], audio_url: ['reference_audio'] };
// 문서에 있는 칸만 — 모르는 칸(watermark · seed · return_last_frame · draft · 앱 칸 project 등)은 거절한다(서버가 떼어 내는지 본다).
const KEYS = new Set(['model', 'content', 'resolution', 'duration', 'ratio', 'generate_audio', 'callback_url', 'response_format']);
export function mmInvalid(p, rawBytes = 0) {
  if (rawBytes > 64 * 1024 * 1024) return 'request body too large (max 64MB)';
  if (!p || typeof p !== 'object' || Array.isArray(p)) return 'body must be an object';
  for (const k of Object.keys(p)) if (!KEYS.has(k)) return `unknown field ${k}`;
  if (!MM_RES_OF[p.model]) return `model ${p.model} not found`;
  if (!Array.isArray(p.content)) return 'content must be an array';
  const texts = p.content.filter((c) => c && c.type === 'text');
  if (texts.length !== 1) return 'content must have exactly one text item';
  if (typeof texts[0].text !== 'string' || !texts[0].text.trim() || texts[0].text.length > 7000) return 'text must be 1~7000 chars';
  const media = p.content.filter((c) => !c || c.type !== 'text');
  for (const c of media) {
    if (!c || !ROLES[c.type]) return `content type ${c && c.type} not supported`;
    const url = c[c.type] && c[c.type].url;
    if (typeof url !== 'string' || !/^(https?:\/\/|mm_file:\/\/|data:)/.test(url)) return `${c.type}.url must be a url, mm_file:// or data uri`;
    if (!ROLES[c.type].includes(c.role)) return `role ${c.role} is not valid for ${c.type}`;
  }
  const roles = media.map((c) => c.role);
  const n = (r) => roles.filter((x) => x === r).length;
  const frames = roles.filter((r) => r.endsWith('_frame')), refs = roles.filter((r) => r.startsWith('reference_'));
  if (frames.length && refs.length) return 'first_frame/last_frame and reference_* cannot be mixed';
  if (n('first_frame') > 1 || n('last_frame') > 1) return 'at most one first_frame and one last_frame';
  if (n('reference_image') > 9) return 'reference_image at most 9';
  if (n('reference_video') > 3) return 'reference_video at most 3';
  if (n('reference_audio') > 3) return 'reference_audio at most 3';
  if (refs.length > 12) return 'references at most 12 in total';
  if (!(MM_RES_OF[p.model] || []).includes(p.resolution)) return `resolution ${p.resolution} is not supported by ${p.model}`;
  if (!Number.isInteger(p.duration) || p.duration < 4 || p.duration > 15) return 'duration must be an integer 4~15';
  if (p.ratio !== undefined && !MM_RATIOS.includes(p.ratio)) return `ratio ${p.ratio} not supported`;
  if (!media.length && (p.ratio === undefined || p.ratio === 'adaptive')) return 'ratio is required for text-to-video and cannot be adaptive';
  if (p.generate_audio !== undefined && typeof p.generate_audio !== 'boolean') return 'generate_audio must be boolean';
  return '';
}
