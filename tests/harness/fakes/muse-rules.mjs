// 메타 Muse Video 2 만들기 요청의 문서 규칙(26.12.25~) — ★ 앱 코드(src/lib/meta.ts)를 읽지 않는다. 문서를 사람이 옮긴 표다.
//   dev.meta.ai/docs/muse-video · /docs/api-reference/videos/schemas(CreateVideoRequest) · /docs/error-handling (2026-12-25 읽음)
// 가짜 서버(muse-fake.mjs)와 앱을 안 띄우는 조합 시험(meta/payload-check.ts)이 같이 쓴다.
const FIELDS = ['model', 'prompt', 'reference_images', 'reference_videos', 'reference_audios', 'previous_video', 'duration', 'resolution', 'ratio', 'moderation', 'safety_identifier'];
const RATIOS = ['16:9', '4:3', '1:1', '3:4', '9:16', '21:9'];   // 'auto' 는 모델에 따라 거절 — 이 모델의 문서에는 여섯 값뿐이다
export const MUSE_SIZES = { '16:9': '1280x720', '9:16': '720x1280', '4:3': '960x720', '3:4': '720x960', '1:1': '720x720', '21:9': '1680x720' };
const MAX = { reference_images: 20, reference_videos: 5, reference_audios: 5 };
const URL_OF = { reference_images: 'image_url', reference_videos: 'video_url', reference_audios: 'audio_url' };

const bad = (param, message, code = null) => ({ status: 400, error: { message, type: 'invalid_request_error', param, code } });
function item(x, key, param) {
  if (!x || typeof x !== 'object' || Array.isArray(x)) return bad(param, `${param}: must be an object.`);
  const other = Object.keys(x).filter((k) => ![key, 'file_id', 'video_id'].includes(k) || (k === 'video_id' && key !== 'video_url'));
  if (other.length) return bad(`${param}.${other[0]}`, `Unknown parameter: ${param}.${other[0]}.`);
  if (Object.keys(x).length !== 1) return bad(param, `${param}: give exactly one of ${key} or file_id.`);
  const u = x[key];
  if (u !== undefined && (typeof u !== 'string' || !/^(https?:\/\/|data:)/.test(u))) return bad(`${param}.${key}`, `${param}.${key}: must be an http(s) URL or a data URL.`);
  return null;
}
/** 문서를 어기면 { status, error }, 지키면 null. */
export function museInvalid(b) {
  if (!b || typeof b !== 'object' || Array.isArray(b)) return bad(null, 'Invalid JSON body.');
  for (const k of Object.keys(b)) if (!FIELDS.includes(k)) return bad(k, `Unknown parameter: ${k}.${k === 'seconds' ? ' Use duration.' : ''}`);
  if (typeof b.model !== 'string' || !b.model) return bad('model', 'model is required.');
  if (b.model !== 'muse-video-2.0') return { status: 404, error: { message: `The model \`${b.model}\` does not exist or is not available`, type: 'invalid_request_error', param: null, code: 'model_not_found' } };
  if (typeof b.prompt !== 'string' || !b.prompt.trim()) return bad('prompt', 'prompt must not be empty.');
  if (b.prompt.length > 32000) return bad('prompt', 'prompt must be at most 32000 characters.');
  for (const k of Object.keys(MAX)) {
    if (b[k] === undefined) continue;
    if (!Array.isArray(b[k])) return bad(k, `${k} must be an array.`);
    if (b[k].length > MAX[k]) return bad(k, `${k}: at most ${MAX[k]} items.`);
    for (let i = 0; i < b[k].length; i++) { const e = item(b[k][i], URL_OF[k], `${k}[${i}]`); if (e) return e; }
  }
  if (b.previous_video !== undefined) { const e = item(b.previous_video, 'video_url', 'previous_video'); if (e) return e; }
  if (b.duration !== undefined && (!Number.isInteger(b.duration) || b.duration < 4 || b.duration > 30)) return bad('duration', 'duration must be a whole number from 4 to 30.');
  if (b.resolution !== undefined && b.resolution !== '720p') return bad('resolution', 'resolution must be 720p.');
  if (b.ratio !== undefined && !RATIOS.includes(b.ratio)) return bad('ratio', `Unsupported ratio ${JSON.stringify(b.ratio)}.`, b.ratio === 'auto' ? 'unsupported_value' : null);
  const n = { Image: (b.reference_images || []).length, Video: (b.reference_videos || []).length + (b.previous_video ? 1 : 0), Audio: (b.reference_audios || []).length };
  for (const m of b.prompt.matchAll(/@(Image|Video|Audio)(\d+)/g)) if (+m[2] < 1 || +m[2] > n[m[1]]) return bad('prompt', `prompt names ${m[0]}, but the request has ${n[m[1]]} ${m[1].toLowerCase()}(s).`);
  if (/@(image|video|audio)\d+/.test(b.prompt)) return bad('prompt', 'Reference tags are case-sensitive.');   // 문서: 대소문자를 가린다 — 소문자 태그는 묶이지 않으므로 앱이 보내면 잘못이다
  return null;
}
/** 넣은 영상이 규칙을 지키나 — info { width, height, fps, sec, rotate, bytes }[] (보낸 순서, 마지막이 previous_video). */
export function museVideosInvalid(infos, b) {
  let sum = 0;
  for (const [i, v] of infos.entries()) {
    const at = b.previous_video && i === infos.length - 1 ? 'previous_video' : `reference_videos[${i}]`;
    const size = `${v.width}x${v.height}`;
    if (!Object.values(MUSE_SIZES).includes(size)) return bad(at, `${at}: ${size} is not one of ${Object.values(MUSE_SIZES).join(', ')}.`);
    if (at === 'previous_video' && size !== MUSE_SIZES[b.ratio || '16:9']) return bad(at, `${at}: must be ${MUSE_SIZES[b.ratio || '16:9']}, got ${size}.`);
    if (Math.abs(v.fps - 24) > 0.001) return bad(at, `${at}: must be exactly 24 fps, got ${v.fps}.`);
    if (v.rotate) return bad(at, `${at}: must not carry rotation metadata.`);
    if (v.bytes > 50 * 1024 * 1024) return bad(at, `${at}: larger than 50 MiB.`);
    if (v.sec < 4 - 0.001) return bad(at, `${at}: must be at least 4 seconds.`);
    sum += v.sec;
  }
  return sum > 30 + 0.001 ? bad('reference_videos', `input video totals ${sum.toFixed(2)}s, more than 30s.`) : null;
}
