// Kling 만들기 요청 규칙(26.12.15~) — Kling 문서(kling.ai/document-api, 2026-12-15 읽음 · 사본 시댄스 api\kling_문서사본_20261215)를
// 사람이 옮긴 것. ★ 앱의 src/lib/kling.ts 를 import 하지 않는다 — 앱 규칙이 틀려도 여기서 걸리게 따로 적는다.
// klDocInvalid(path, body, videoSecs) → 어긋난 까닭('' = 문서에 맞음). path 는 'text-to-video/kling-4.0' 처럼 주소 끝 · videoSecs 가 null 이면 영상 길이는 안 본다.
// tests/harness/kling/payload-check.ts(verify 의 kl-payload)와 가짜 Kling 서버가 같이 쓴다.

const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
const R6 = ['21:9', '16:9', '9:16', '1:1', '4:3', '3:4'];
const RES3 = ['720p', '1080p', '4k'];
// 주소마다 settings 칸 · 값 목록, contents 종류, 프레임 사진에 id 칸이 있나(문서의 JSON 모양).
export const KL_DOC = {
  'text-to-video/kling-4.0': { settings: { resolution: RES3, dynamic_range: ['sdr', 'hdr'], aspect_ratio: R6, duration: range(3, 30) }, prompt: true },
  'image-to-video/kling-4.0': { settings: { resolution: RES3, dynamic_range: ['sdr', 'hdr'], duration: range(3, 30) }, contents: ['prompt', 'first_frame', 'middle_frame', 'last_frame'], frameId: true },
  'omni-video/kling-4.0': { settings: { audio: ['native', 'original'], resolution: RES3, dynamic_range: ['sdr', 'hdr'], aspect_ratio: [...R6, 'adaptive'], duration: range(3, 30) },
    contents: ['prompt', 'first_frame', 'middle_frame', 'last_frame', 'refer_image', 'feature_video', 'base_video', 'element', 'voice'], frameId: true,
    images: 10, videos: 5, total: 15, vidSec: [3, 30] },
  'text-to-video/kling-4.0-flash': { settings: { resolution: ['720p'], aspect_ratio: R6, duration: range(3, 20) }, prompt: true },
  'image-to-video/kling-4.0-flash': { settings: { resolution: ['720p'], duration: range(3, 20) }, contents: ['prompt', 'first_frame'], frameId: false },
  'omni-video/kling-4.0-flash': { settings: { audio: ['native', 'original'], resolution: ['720p'], aspect_ratio: [...R6, 'adaptive'], duration: range(3, 20) },
    contents: ['prompt', 'first_frame', 'refer_image', 'feature_video', 'base_video', 'element'], frameId: true,
    images: 10, videos: 5, total: 15, vidSec: [3, 20] },
  'text-to-video/kling-3.0': { settings: { multi_shot: 'bool', audio: ['native', 'off'], resolution: RES3, aspect_ratio: ['16:9', '9:16', '1:1'], duration: range(3, 15) }, prompt: true, promptMax: 3072 },
  'image-to-video/kling-3.0': { settings: { multi_shot: 'bool', audio: ['native', 'off'], resolution: RES3, duration: range(3, 15) }, contents: ['prompt', 'first_frame', 'last_frame', 'element'], frameId: false },
  'omni-video/kling-3.0-omni': { settings: { multi_shot: 'bool', audio: ['native', 'original', 'off'], resolution: RES3, aspect_ratio: ['16:9', '9:16', '1:1'], duration: range(3, 15) },
    contents: ['prompt', 'first_frame', 'last_frame', 'refer_image', 'feature_video', 'base_video', 'element'], frameId: true,
    images: 7, imagesWithVideo: 4, videos: 1, vidSec: [3, 15.5] },
};
const OPTIONS = ['external_task_id', 'watermark_info', 'callback_url'];

export function klDocInvalid(path, body, videoSecs = []) {
  const d = KL_DOC[path];
  if (!d) return `없는 주소 ${path}`;
  if (!body || typeof body !== 'object') return '몸통 없음';
  const top = d.prompt ? ['prompt', 'settings', 'options'] : ['contents', 'settings', 'options'];
  for (const k of Object.keys(body)) if (!top.includes(k)) return `모르는 칸 ${k}`;
  const st = body.settings || {};
  for (const [k, v] of Object.entries(st)) {
    const allow = d.settings[k];
    if (!allow) return `settings.${k} 는 이 주소에 없음`;
    if (allow === 'bool' ? typeof v !== 'boolean' : !allow.includes(v)) return `settings.${k}=${JSON.stringify(v)} 목록 밖`;
  }
  for (const k of Object.keys(body.options || {})) if (!OPTIONS.includes(k)) return `options.${k} 모름`;
  // HDR 은 1080p · 4k 만(문서: 720p 는 SDR 만). 해상도를 안 적으면 4.0 기본 1080p.
  if (st.dynamic_range === 'hdr' && (st.resolution || '1080p') === '720p') return '720p 에 hdr';
  let text = '';
  const items = [];
  if (d.prompt) {
    if (typeof body.prompt !== 'string' || !body.prompt.trim()) return 'prompt 없음';
    text = body.prompt;
    if (d.promptMax && text.length > d.promptMax) return `prompt ${text.length}자`;
  } else {
    if (!Array.isArray(body.contents)) return 'contents 없음';
    for (const it of body.contents) {
      if (!d.contents.includes(it?.type)) return `contents.type ${it?.type} 는 이 주소에 없음`;
      const keys = Object.keys(it);
      const allowKeys = it.type === 'prompt' ? ['type', 'text'] : /_frame$/.test(it.type) && !d.frameId ? ['type', 'url'] : ['type', 'url', 'id'];
      for (const k of keys) if (!allowKeys.includes(k)) return `${it.type} 에 모르는 칸 ${k}`;
      if (it.type !== 'prompt' && (typeof it.url !== 'string' || !it.url)) return `${it.type}.url 없음`;
      if (it.type === 'prompt') text += it.text || ''; else items.push(it);
    }
    if (body.contents.filter((x) => x.type === 'prompt').length !== 1) return 'prompt 가 하나가 아님';
    if (!text.trim()) return 'prompt 비었음';
    if (/kling-3\.0/.test(path) && text.length > 3072) return `prompt ${text.length}자(3.0 은 3072자까지)`;
    const n = (t) => items.filter((x) => x.type === t).length;
    const imgs = n('first_frame') + n('middle_frame') + n('last_frame') + n('refer_image');
    const vids = n('feature_video') + n('base_video');
    if (n('first_frame') > 1 || n('last_frame') > 1) return '첫 · 끝 프레임이 둘';
    if (n('last_frame') && !n('first_frame')) return '끝 프레임만(문서: 안 됨)';
    if (n('base_video') > 1) return 'base_video 둘';
    if (d.images !== undefined) {
      const imgMax = vids && d.imagesWithVideo !== undefined ? d.imagesWithVideo : d.images;
      if (imgs > imgMax) return `사진 ${imgs}장(최대 ${imgMax})`;
      if (vids > d.videos) return `영상 ${vids}개(최대 ${d.videos})`;
      if (d.total !== undefined && imgs + vids > d.total) return `모두 ${imgs + vids}개(최대 ${d.total})`;
    }
    // videoSecs = null — 길이를 모름(가짜 서버는 파일을 안 열어 본다) → 길이 검사는 건너뛴다.
    if (d.vidSec && vids && videoSecs) {
      const [lo, hi] = d.vidSec;
      if (videoSecs.length !== vids) return `영상 길이 ${videoSecs.length}개 ≠ 영상 ${vids}개(시험 입력 오류)`;
      if (videoSecs.some((x) => x < lo || x > hi)) return `영상 하나가 ${lo}~${hi}초 밖`;
      if (videoSecs.reduce((a, b) => a + b, 0) > hi) return `영상 합계가 ${hi}초 넘음`;
    }
    // 소리 'original' 은 넣은 영상의 소리 — 영상이 있어야.
    if (st.audio === 'original' && !vids) return 'original 인데 영상 없음';
    // 3.0 Omni — 참고 영상이면 멀티샷 true 만 · 소리 off 만, 편집 영상이면 프레임 없음 · 멀티샷 안 됨 · native 안 됨.
    if (path === 'omni-video/kling-3.0-omni') {
      if (n('feature_video')) {
        if (st.multi_shot === false) return '3.0 Omni 참고 영상 + multi_shot false';
        if ((st.audio || 'off') !== 'off') return '3.0 Omni 참고 영상 + 소리';
      }
      if (n('base_video')) {
        if (n('first_frame') || n('last_frame')) return '3.0 Omni 편집 + 프레임';
        if (st.multi_shot !== false) return '3.0 Omni 편집 + 멀티샷(기본 true 라 false 를 적어야)';
        if (st.audio === 'native') return '3.0 Omni 편집 + native';
      }
      if (!n('first_frame') && !vids && !st.aspect_ratio) return '3.0 Omni — 첫 프레임 · 영상이 없으면 aspect_ratio 필수';
    }
    if (path === 'omni-video/kling-4.0-flash' && (n('middle_frame') || n('last_frame'))) return 'Flash 는 첫 프레임만';
  }
  // 프롬프트의 @id 는 contents 의 id 여야(문서 — id 로 부른다). 3.0 · Flash 의 image-to-video 는 id 가 없으니 @ 도 없어야.
  const ids = new Set(items.map((x) => x.id).filter(Boolean));
  for (const m of text.matchAll(/@([A-Za-z][\w]*)/g)) if (!ids.has(m[1])) return `프롬프트의 @${m[1]} 이 contents 에 없음`;
  // id 끼리 앞부분이 겹치면 안 된다(문서: @Zhang · @ZhangSan 금지).
  const idl = [...ids];
  for (const a of idl) for (const b of idl) if (a !== b && b.startsWith(a)) return `id ${a} 가 ${b} 의 앞부분`;
  if (new Set(items.filter((x) => x.id).map((x) => x.id)).size !== items.filter((x) => x.id).length) return 'id 겹침';
  return '';
}
