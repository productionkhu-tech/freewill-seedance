// ─── Muse Video 2(Meta, 26.12.25~) — 일곱 번째 제공처. 요청 몸통 · 응답 바꾸기 · 오류 ───────────────────────────────
// 화면(send-request) · 서버(server.ts) · 시험(tests/harness)이 같이 쓴다 — React · 스토어를 들이지 말 것(flux.ts 와 같은 까닭).
// 문서(dev.meta.ai/docs, 2026-12-25 읽음). 진짜 키로 한 편도 안 만들었다.
//   주소 https://api.meta.ai · 헤더 Authorization: Bearer <키>.
//   만들기 POST /v1/videos (JSON) { model(꼭), prompt(꼭 · 32,000자), reference_images[~20]{ image_url }, reference_videos[~5]{ video_url }, reference_audios[~5]{ audio_url },
//          previous_video{ video_url }, duration 4~30(정수 · 기본 10), ratio '16:9'(기본)|'9:16'|'4:3'|'3:4'|'1:1'|'21:9', resolution '720p'(하나뿐), safety_identifier(앱은 안 보냄) }
//          → { id, status, size, seconds, created_at }. 모르는 칸은 400 — 앱 칸은 서버가 뗀다. ratio · duration 의 'auto' 는 모델에 따라 거절이라 안 쓴다.
//   모드: 글→영상 · 레퍼런스 · 편집(reference_videos 하나 + 글로 시킴 — 따로 칸이 없다) · 이어 만들기(previous_video — ★ 결과는 '새로 만든 부분' 만 온다).
//         첫 · 끝 프레임 칸은 없다(문서: 레퍼런스 사진을 넣고 글로 "opens on @Image1" 이라 적는다). 초안 · 시드 · 마지막 프레임 반환 · 소리 끄기도 없다.
//   프롬프트: @Image1 · @Video1 · @Audio1(대소문자 가림 · 종류마다 1부터). 없는 것을 부르면 400. 이어 만들기의 앞 영상은 "the previous video" 라고 부른다.
//   넣는 영상: MP4 · MOV, 24fps 정확히, 아래 MT_SIZE 여섯 크기 중 하나 정확히, 회전 정보 없음, 하나 4초 이상, 모두 합쳐 30초까지, 주소로 보내면 50MiB 까지.
//         앱이 안 맞춰 주면 거의 다 거절된다 — 서버(server.ts mtFitVideo)가 보내기 직전에 맞춘다. 이어 만들기 · 편집의 결과 비율은 넣은 영상을 따른다.
//   사진: JPEG · PNG · GIF · WebP, 50,000,000바이트, 변 16~16,384px. 소리: MP3 · WAV · OGG · FLAC · M4A, 모두 합쳐 128MiB.
//   조회 GET /v1/videos/{id} → { status: queued | in_progress | completed | failed, seconds(글자), size, created_at · completed_at(초), error{ code, message, retryable, block_reasons } }.
//   결과 GET /v1/videos/{id}/content — ★ 받을 때도 키가 필요하다(서명 주소가 아니다). 앱은 이 주소를 그대로 들고 다니고 키는 서버가 받을 때만 붙인다(server.ts srcFetch).
//         끝난 뒤 30일 보관. MP4 H.264 24fps · AAC.
//   값: 만든 초 + 넣은 영상의 초(사진 · 소리는 따로 없음). 실패 · 검수에 걸린 작업을 청구하는지는 문서에 없다 → '과금 없음' 이라고 말하지 않는다.
//   한도: 팀에 분당 20요청(모든 키가 같이 쓴다). 넘으면 429(작업이 안 생김). 조회는 10~20초마다. 취소 API 없음 · 같은 요청 거르기 없음.
//   오류: { error{ message, type, param, code } } — 401 invalid_api_key · 402 billing_not_configured · 403 · 404 · 429 rate_limit_exceeded · 5xx.
// 미확인: 작업 번호 모양 · R2 서명 주소를 받아 가는지 · /content 의 Range 지원 · 실패 과금 · 진짜 걸리는 시간(문서 1~4분).

export const MT_MODELS = ['muse-video-2.0'] as const;
export const MT_MODEL_RE = /^muse-video-2\.0$/;
export const MT_BASE_DEFAULT = 'https://api.meta.ai';
export const MT_PATH = '/v1/videos';
// 작업 번호 모양은 문서에 예시뿐이다(video_abc123) — 경로에 넣어도 되는 글자만 넓게 받는다.
export const MT_TASK_RE = /^[A-Za-z0-9_-]{6,128}$/;
export const MT_DUR: [number, number] = [4, 30];
export const MT_IMG_MAX = 20, MT_VID_MAX = 5, MT_AUD_MAX = 5;
export const MT_PROMPT_MAX = 32_000;
/** 넣는 영상 — 하나의 가장 짧은 길이 · 모두 합친 길이 · 주소로 보낼 때 용량. */
export const MT_IN_MIN_SEC = 4, MT_IN_SUM_SEC = 30, MT_IN_MAX_BYTES = 50 * 1024 * 1024, MT_FPS = 24;
// 결과를 두는 기간(문서 30일).
export const MT_KEEP_MS = 30 * 24 * 3600_000;
// 720p 의 비율별 크기 — 결과도, 넣는 영상도 이 값 그대로여야 한다.
export const MT_SIZE: Record<string, [number, number]> = {
  '16:9': [1280, 720], '9:16': [720, 1280], '4:3': [960, 720], '3:4': [720, 960], '1:1': [720, 720], '21:9': [1680, 720],
};
export const MT_RATIOS = Object.keys(MT_SIZE);
/** 이 화면 모양(가로 · 세로 — 회전 · 픽셀 비를 먹인 보이는 크기)에 맞는 비율. 문서 권고대로 5% 안이면 채우고 가장자리를 자른다. 어디에도 안 맞으면 '' —
 *  자를지 검은 띠를 넣을지는 사람이 정할 일이라 앱이 몰래 고르지 않는다. */
export function mtRatioFor(w: number, h: number): string {
  if (!(w > 0) || !(h > 0)) return '';
  let best = '', off = Infinity;
  for (const k of MT_RATIOS) {
    const want = MT_SIZE[k][0] / MT_SIZE[k][1], d = Math.max((w / h) / want, want / (w / h)) - 1;
    if (d < off) { off = d; best = k; }
  }
  return off <= 0.05 + 1e-9 ? best : '';
}
export const MT_SHAPE_WHY = 'Muse Video 2 는 16:9 · 9:16 · 4:3 · 3:4 · 1:1 · 21:9 영상만 받아요';

/** 앱 프롬프트의 [Image N] · [Video N] · [Audio N] → '@Image N' 이 아니라 '@ImageN'(문서 — 붙여 쓰고 대소문자를 가린다).
 *  이어 만들기의 영상은 앞 영상(previous_video) 하나뿐이라 "the previous video" 로 부른다(문서 권고). */
export function mtPromptText(text: string, mode = ''): string {
  let t = String(text || '');
  if (mode === 'extend_video') t = t.replace(/\[Video 1\]/g, 'the previous video');
  // 바로 뒤에 숫자 · 영문이 붙으면 한 칸 띄운다 — '[Image 1]2명' 이 '@Image12명'(12번 사진)이 되지 않게.
  return t.replace(/\[(Image|Video|Audio) (\d+)\](?=(\w)?)/g, (_m, k: string, n: string, next?: string) => `@${k}${n}${next ? ' ' : ''}`);
}
/** 프롬프트가 부르는데 안 넣은 것 — 메타가 400 으로 거절한다. 없으면 ''. */
export function mtMissingTag(prompt: string, have: { Image: number; Video: number; Audio: number }): string {
  for (const m of String(prompt || '').matchAll(/@(Image|Video|Audio)(\d+)/g)) {
    const n = Number(m[2]);
    if (n < 1 || n > have[m[1] as 'Image' | 'Video' | 'Audio']) return m[0];
  }
  return '';
}

/** 편집 길이 — 원본에 맞춘다(문서: 결과 길이는 duration 을 따른다 — 같은 길이를 원하면 맞춰 적으라). 0.25초까지는 버리고 넘으면 한 초 올린다. */
export const mtEditSec = (srcSec: number): number => Math.max(MT_DUR[0], Math.min(MT_DUR[1], Math.ceil(srcSec - 0.25)));

type Settings = { model: string; mode: string; resolution?: string; ratio?: string; duration?: number };
export type MtUsed = { duration: number; inSec: number };
/** 앱이 만든 BytePlus 모양 content(0번은 글, 패널 순서 + @이름 사진) → 메타 만들기 몸통. 못 보내는 조합이면 body 없이 error(과금 없음 — 나가지 않는다).
 *  videoSecs: 넣은 영상들의 길이(패널에서 잰 값, 모르면 0) — 서버가 영상을 맞추며 다시 잰다. 편집 · 이어 만들기의 비율은 서버가 영상을 보고 적는다(ratio 'auto' 는 앱끼리의 표시). */
export function mtPayload(s: Settings, content: any[], videoSecs: number[] = []): { body?: Record<string, unknown>; used?: MtUsed; error?: string } {
  if (!MT_MODEL_RE.test(String(s.model))) return { error: `Muse Video 모델이 아니에요(${s.model}).` };
  const mode = String(s.mode);
  const prompt = mtPromptText(String(content?.[0]?.text || ''), mode);
  if (!prompt.trim()) return { error: '프롬프트가 비어 있어요.' };
  if (prompt.length > MT_PROMPT_MAX) return { error: `Muse Video 2 프롬프트는 ${MT_PROMPT_MAX.toLocaleString('en-US')}자까지예요(지금 ${prompt.length.toLocaleString('en-US')}자).` };
  const media = (content || []).slice(1).filter((c: any) => c && (c.type === 'image_url' || c.type === 'video_url' || c.type === 'audio_url'));
  const urlOf = (c: any): string => (typeof c?.[c.type]?.url === 'string' ? c[c.type].url : '');
  if (media.some((c: any) => !/^https?:\/\//.test(urlOf(c)))) return { error: '레퍼런스 주소를 만들지 못했어요(R2).' };
  const of = (t: string): string[] => media.filter((c: any) => c.type === t).map(urlOf);
  const images = of('image_url'), videos = of('video_url'), audios = of('audio_url');
  if (images.length > MT_IMG_MAX) return { error: `Muse Video 2 이미지는 ${MT_IMG_MAX}장까지예요(지금 ${images.length}장).` };
  if (videos.length > MT_VID_MAX) return { error: `Muse Video 2 영상은 ${MT_VID_MAX}개까지예요(지금 ${videos.length}개).` };
  if (audios.length > MT_AUD_MAX) return { error: `Muse Video 2 오디오는 ${MT_AUD_MAX}개까지예요(지금 ${audios.length}개).` };
  const secs = videoSecs.slice(0, videos.length).map(v => (Number(v) > 0 ? Number(v) : 0));
  const body: Record<string, unknown> = { model: s.model, prompt };
  const fromVideo = mode === 'edit_video' || mode === 'extend_video';
  if (mode === 'text_to_video') {
    if (media.length) return { error: '글→영상에는 레퍼런스를 보낼 수 없어요 — 레퍼런스 칸을 비우거나 모드를 바꿔 주세요.' };
  } else if (mode === 'multimodal_reference') {
    if (!media.length) return { error: '레퍼런스 모드인데 레퍼런스가 없어요 — 넣거나 글→영상으로 바꿔 주세요.' };
  } else if (fromVideo) {
    if (videos.length !== 1) return { error: `${mode === 'edit_video' ? '편집은 고칠' : '이어 만들기는 이어 갈'} 영상 하나가 있어야 해요(지금 ${videos.length}개).` };
  } else {
    return { error: 'Muse Video 2 에는 첫 · 끝 프레임 모드가 없어요 — 레퍼런스 모드에 사진을 넣고 프롬프트에 "첫 장면은 [Image 1]" 처럼 적어 주세요.' };
  }
  const miss = mtMissingTag(prompt, { Image: images.length, Video: videos.length, Audio: audios.length });
  if (miss) return { error: `프롬프트가 ${miss} 를 부르는데 그 레퍼런스가 없어요 — 번호를 고치거나 레퍼런스를 넣어 주세요.` };
  if (images.length) body.reference_images = images.map(image_url => ({ image_url }));
  if (videos.length) { if (mode === 'extend_video') body.previous_video = { video_url: videos[0] }; else body.reference_videos = videos.map(video_url => ({ video_url })); }
  if (audios.length) body.reference_audios = audios.map(audio_url => ({ audio_url }));
  if (String(s.resolution || '').toLowerCase() !== '720p') return { error: `Muse Video 2 는 720p 만 만들어요(${s.resolution}).` };
  const short = secs.find(v => v > 0 && v < MT_IN_MIN_SEC - 0.02);
  if (short !== undefined) return { error: `넣는 영상은 하나에 ${MT_IN_MIN_SEC}초 이상이어야 해요(${Math.round(short * 10) / 10}초).` };
  const sum = secs.reduce((a, b) => a + b, 0);
  if (sum > MT_IN_SUM_SEC + 0.2) return { error: `넣는 영상은 모두 합쳐 ${MT_IN_SUM_SEC}초까지예요(지금 ${Math.round(sum * 10) / 10}초).` };
  let dur = Number(s.duration);
  if (mode === 'edit_video') {
    if (!secs[0]) return { error: '편집할 영상의 길이를 읽지 못했어요 — 영상을 파일로 다시 넣거나, 레퍼런스 모드에서 길이를 직접 골라 보내 주세요.' };
    dur = mtEditSec(secs[0]);
  }
  if (!Number.isInteger(dur) || dur < MT_DUR[0] || dur > MT_DUR[1]) return { error: `Muse Video 2 길이는 ${MT_DUR[0]}~${MT_DUR[1]}초(정수)예요 — 자동(-1)은 없어요.` };
  const ratio = fromVideo ? 'auto' : String(s.ratio || '');
  if (!fromVideo && !MT_SIZE[ratio]) return { error: `Muse Video 2 에 없는 비율이에요(${s.ratio}).` };
  body.duration = dur;
  body.ratio = ratio;
  body.resolution = '720p';
  return { body, used: { duration: dur, inSec: Math.round(sum * 100) / 100 } };
}

// 시트 · 조회에 필요한데 조회 답에는 없는 것 — 만들 때 디스크(task-project.json)에 남긴다.
export type MtReq = { dur: number; ratio: string; refs: number; inSec: number };
type Ref = Record<string, string>;
/** 서버 — 화면이 보낸 몸통에서 문서에 있는 칸만 골라 다시 짠다(모르는 칸은 400). 영상을 맞추기 전의 모양이라 ratio 가 'auto'(영상을 따름)일 수 있다 —
 *  서버가 영상을 맞춘 뒤 mtFinish 로 비율 · 초 · 새 주소를 채워야 보낼 수 있다. */
export function mtSendBody(model: string, b: any): { send?: any; videos?: string[]; follow?: boolean; error?: string } {
  const src = b && typeof b === 'object' ? b : {};
  const prompt = typeof src.prompt === 'string' ? src.prompt : '';
  if (!prompt.trim()) return { error: '프롬프트가 비어 있어요.' };
  if (prompt.length > MT_PROMPT_MAX) return { error: `프롬프트는 ${MT_PROMPT_MAX}자까지예요.` };
  const list = (v: unknown, key: string, max: number, what: string): { items: Ref[]; error?: string } => {
    if (v === undefined || v === null) return { items: [] };
    if (!Array.isArray(v)) return { items: [], error: '레퍼런스 모양이 맞지 않아요.' };
    const items = v.map((r: any) => ({ [key]: r?.[key] }));
    if (items.some(r => typeof r[key] !== 'string' || !/^https?:\/\//.test(r[key] as string))) return { items: [], error: '레퍼런스 모양이 맞지 않아요.' };
    if (items.length > max) return { items: [], error: `Muse Video 2 ${what}는 ${max}개까지예요(지금 ${items.length}개).` };
    return { items: items as Ref[] };
  };
  const im = list(src.reference_images, 'image_url', MT_IMG_MAX, '이미지'), vi = list(src.reference_videos, 'video_url', MT_VID_MAX, '영상'), au = list(src.reference_audios, 'audio_url', MT_AUD_MAX, '오디오');
  const pv = list(src.previous_video ? [src.previous_video] : undefined, 'video_url', 1, '앞 영상');
  const bad = im.error || vi.error || au.error || pv.error;
  if (bad) return { error: bad };
  if (pv.items.length && vi.items.length) return { error: '이어 만들기에는 앞 영상 하나만 넣을 수 있어요.' };
  const dur = Number(src.duration);
  if (!Number.isInteger(dur) || dur < MT_DUR[0] || dur > MT_DUR[1]) return { error: `Muse Video 2 길이는 ${MT_DUR[0]}~${MT_DUR[1]}초(정수)예요.` };
  const follow = src.ratio === 'auto';
  if (follow && pv.items.length + vi.items.length !== 1) return { error: '비율을 따를 영상 하나가 있어야 해요.' };
  if (!follow && !MT_SIZE[String(src.ratio)]) return { error: 'Muse Video 2 에 없는 비율이에요.' };
  if (src.resolution !== undefined && src.resolution !== '720p') return { error: 'Muse Video 2 는 720p 만 만들어요.' };
  return {
    send: { model, prompt, ...(im.items.length ? { reference_images: im.items } : {}), ...(vi.items.length ? { reference_videos: vi.items } : {}),
      ...(au.items.length ? { reference_audios: au.items } : {}), ...(pv.items.length ? { previous_video: pv.items[0] } : {}),
      duration: dur, ratio: src.ratio, resolution: '720p' },
    videos: [...vi.items, ...pv.items].map(r => r.video_url), follow,
  };
}
/** 맞춘 영상(보낸 순서 그대로)을 몸통에 채운다. 비율을 따르는 요청은 그 영상의 비율로, 이어 만들기는 앞 영상과 결과 비율이 같아야 한다. */
export function mtFinish(send: any, follow: boolean, fitted: { url: string; ratio: string; sec: number }[]): { send?: any; req?: MtReq; error?: string } {
  const sum = fitted.reduce((a, f) => a + f.sec, 0);
  if (fitted.some(f => f.sec < MT_IN_MIN_SEC - 0.02)) return { error: `넣는 영상은 하나에 ${MT_IN_MIN_SEC}초 이상이어야 해요.` };
  if (sum > MT_IN_SUM_SEC + 0.05) return { error: `넣는 영상은 모두 합쳐 ${MT_IN_SUM_SEC}초까지예요(지금 ${Math.round(sum * 10) / 10}초).` };
  const ratio = follow ? fitted[0]?.ratio : send.ratio;
  if (!ratio || !MT_SIZE[ratio]) return { error: `${MT_SHAPE_WHY}.` };
  if (send.previous_video && fitted[0]?.ratio !== ratio) return { error: `이어 만들기는 앞 영상과 결과의 비율이 같아야 해요(앞 영상 ${fitted[0]?.ratio}).` };
  const out: any = { ...send, ratio };
  if (send.previous_video) out.previous_video = { video_url: fitted[0].url };
  else if (send.reference_videos) out.reference_videos = fitted.map(f => ({ video_url: f.url }));
  const n = (v: unknown) => (Array.isArray(v) ? v.length : 0);
  return { send: out, req: { dur: send.duration, ratio, refs: n(send.reference_images) + fitted.length + n(send.reference_audios), inSec: Math.round(sum * 100) / 100 } };
}

/** 받을 때 키가 필요한 주소인가(결과 /content) — 그 작업의 주소 모양이 정확할 때만 참. 서버는 이때만 Authorization 을 붙인다(다른 곳으로 키가 나가지 않게).
 *  testBase(격리 시험의 가짜 서버)와 같은 곳이면 받는다. */
export function mtContentUrlOk(url: unknown, testBase = ''): boolean {
  if (typeof url !== 'string' || url.length > 400) return false;
  try {
    const u = new URL(url);
    if (u.username || u.password || u.search || u.hash) return false;
    if (u.origin !== new URL(testBase || MT_BASE_DEFAULT).origin) return false;
    const m = /^\/v1\/videos\/([^/]+)\/content$/.exec(u.pathname);
    return !!m && MT_TASK_RE.test(m[1]);
  } catch { return false; }
}
export const mtContentUrl = (base: string, taskId: string): string => `${base}${MT_PATH}/${encodeURIComponent(taskId)}/content`;

/** 메타 오류 몸통 → 글. */
export function mtErrorMessage(j: any): string {
  const e = j && typeof j === 'object' ? j.error : undefined;
  if (typeof e === 'string') return e.trim().slice(0, 400);
  if (e && typeof e === 'object') return `${e.param && !String(e.message || '').includes(String(e.param)) ? `${e.param}: ` : ''}${String(e.message || '')}`.trim().slice(0, 400);
  return typeof j?.message === 'string' ? j.message.slice(0, 400) : '';
}
export const mtErrorCode = (j: any): string => { const c = j?.error?.code; return typeof c === 'string' && /^[a-z0-9_]{2,60}$/i.test(c) ? c : ''; };
/** 키가 틀렸다는 답인가 — 401 만(403 은 권한 · 차단된 사용자라 키를 다시 받아도 그대로다). */
export const mtKeyBad = (httpStatus: number): boolean => httpStatus === 401;
/** 만들기 실패의 과금 판정 — 4xx(408 빼고)는 작업이 안 생긴 거절이라 none, 5xx · 408 · 200 인데 번호 없음은 unknown. */
export const mtCreateCharged = (httpStatus: number): 'none' | 'unknown' => (httpStatus >= 400 && httpStatus < 500 && httpStatus !== 408 ? 'none' : 'unknown');

// 카드 오류 글의 앞말 — 만들기 거절은 'mt_<HTTP 또는 코드>', 생성이 실패로 끝난 것은 'mttask_<까닭>'(translate-error mtErrorText).
export const MT_TASK_ERR = 'mttask_';
const STATUS: Record<string, 'queued' | 'running' | 'succeeded' | 'failed'> = { queued: 'queued', in_progress: 'running', completed: 'succeeded', failed: 'failed' };
const rawStatus = (j: any): string => String(j && typeof j === 'object' ? j.status ?? '' : '').trim().toLowerCase();
/** 이 답이 '그 작업' 의 상태를 말하나 — 번호가 같고 아는 상태일 때만. 앞단(프록시)의 오류 몸통을 작업의 끝으로 읽지 않게. */
export const mtIsJob = (j: any, taskId: string): boolean => rawStatus(j) in STATUS && String(j?.id ?? '') === taskId;

export type MtUsage = { model: string; resolution: string; ratio: string; inSec: number; outSec: number; endAt: number; refs: number };
/** 조회 답 → BytePlus 모양(status 소문자 · content.video_url · error{code,message}) — 카드 · 폴링 · 보관 · 시트 길이 그대로 탄다. contentUrl = 결과를 받을 주소(키는 서버가 붙인다). */
export function mtNormalize(j: any, model: string, contentUrl: string, req?: MtReq): any {
  const raw = rawStatus(j);
  const status = STATUS[raw] || 'running';   // 모르는 상태는 '진행 중' — 끝난 것으로 잘못 닫으면 과금된 영상을 버린다.
  const out: any = { id: String(j?.id ?? ''), model, status, provider: 'meta', raw_status: raw, resolution: '720p' };
  const size = /^(\d{2,5})x(\d{2,5})$/.exec(String(j?.size || ''));
  const ratio = (size && MT_RATIOS.find(k => MT_SIZE[k][0] === Number(size[1]) && MT_SIZE[k][1] === Number(size[2]))) || req?.ratio || '';
  if (ratio) out.ratio = ratio;
  if (status === 'succeeded') {
    out.content = { video_url: contentUrl };
    // 만든 초는 답의 seconds(청구 기준) — 없으면 보낸 값. 끝난 시각은 답에 있다(초).
    const sec = Number(j?.seconds), outSec = Number.isFinite(sec) && sec > 0 ? sec : req?.dur || 0;
    const end = Number(j?.completed_at);
    if (outSec > 0) out.hw = { model, resolution: '720p', ratio, inSec: req?.inSec || 0, outSec, endAt: Number.isFinite(end) && end > 0 ? end * 1000 : 0, refs: req?.refs || 0 } as MtUsage;
  }
  if (status === 'failed') {
    const e = j?.error && typeof j.error === 'object' ? j.error : {};
    const why = Array.isArray(e.block_reasons) ? e.block_reasons.map((x: any) => String(x?.content_type && x.content_type !== 'other' ? x.content_type : x?.rule || '')).filter(Boolean).slice(0, 6).join(', ') : '';
    out.error = { code: `${MT_TASK_ERR}${mtErrorCode(j) || 'failed'}`, message: `${String(e.message || 'failed').slice(0, 300)}${why ? ` [${why}]` : ''}` };
    // 실패 · 검수에 걸린 작업을 청구하는지는 문서에 없다 — charged 를 싣지 않는다(카드에 '과금 없음' 이 뜨지 않게).
  }
  return out;
}
