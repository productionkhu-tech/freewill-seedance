// ─── FLUX 3.1 Video(Black Forest Labs, 26.12.25~) — 여섯 번째 제공처. 요청 몸통 · 응답 바꾸기 · 오류 ───────────────────────────────
// 화면(send-request) · 서버(server.ts) · 시험(tests/harness)이 같이 쓴다 — React · 스토어를 들이지 말 것(minimax.ts 와 같은 까닭).
// 문서(docs.bfl.ai · OpenAPI, 2026-12-25 읽음). '실측' 은 26.12.25 에 진짜 키로 만든 720p 네 편(글 · 첫 프레임 · 레퍼런스 · 편집)과 돈 안 드는 호출로 본 것.
//   주소 https://api.bfl.ai · 헤더 x-key: <키>.
//   만들기 POST /v1/flux-3.1-video { prompt(꼭), mode 'quality'(기본)|'fast', start_frame(사진 주소 하나), references[1~8]{ type image|video|audio, url },
//          aspect_ratio 'auto'(기본)|'21:9'|'2:1'|'16:9'|'4:3'|'1:1'|'3:4'|'9:16'|'9:21', duration 5~20(정수)|'auto'(기본), resolution 'hd'(기본)|'fhd'|'qhd'|'uhd',
//          safety_tolerance 0~4(기본 2 — 앱은 안 보냄) } → { id, polling_url, cost }. 모르는 칸은 422(additionalProperties false) — 앱 칸은 서버가 뗀다.
//          webhook_url 을 보내면 polling_url 이 안 온다 — 쓰지 않는다. user(사용자 식별자)도 보내지 않는다.
//   모드: 글→영상 · 첫 프레임(start_frame — references 와 같이 못 보냄) · 레퍼런스(references) · 편집(원본을 video 1 로 넣고 글로 시킴 — 따로 칸이 없다).
//         끝 프레임 · 연장 · 초안 · 시드 · 마지막 프레임 반환 · 소리 끄기는 없다(MP4 24fps · 늘 소리).
//   파일: 사진 · 오디오 20MB · 영상 50MB · 영상 · 오디오는 앞 20초만 쓴다. 변 · 비율 한도는 문서에 없다.
//   조회 GET <polling_url>(x-key) → { id, status, result{ sample }, progress, details, preview, cost(정산 크레딧) }. 준 주소 그대로 물어야 한다(문서).
//        status: Pending · Reasoning · Generating · Ready · Error · Request Moderated · Content Moderated · Task not found · No Card Generated.
//        ★ 실패한 작업은 HTTP 503 으로 올 수 있다(문서) — HTTP 보다 몸통의 status 를 먼저 읽는다.
//   결과 주소 result.sample — 서명 주소, 1시간 뒤 만료(delivery.<지역>.bfl.ai). 영상 길이 · 끝난 시각 칸은 없다 → 길이는 보낸 값, 시각은 앱이 처음 본 때.
//   실패 · 검수에 걸린 작업은 청구하지 않는다(bfl.ai/pricing). 취소 API 없음 · 같은 요청 거르기(idempotency) 없음.
//   동시 한도를 넘으면 429 로 거절(줄을 세우지 않는다 — 작업이 안 생김). 402 = 크레딧 부족.
//   실측(12/25): 없는 작업 = HTTP 404 { status:'Task not found' } · 모양이 틀린 키 = HTTP 422 { detail:'Invalid API key format' }.
//   해상도: 1080p · 2k · 4k 는 BFL 의 업스케일러로 마무리한 결과다(OpenAPI resolution 설명 — 'finished by the video upsampler') — 고르는 칸은 resolution 하나뿐.
//   완성 30분쯤 뒤부터는 다시 물어도 주소를 주지 않고 'Generating' 이라고만 답한다(실측 12/25 — 이미 받은 주소는 1시간 산다) — flLost 가 나이로 가른다.
// 미확인: 이 모델의 동시 한도.

import { swapTags } from './prompt-tags';

export const FL_MODELS = ['flux-3.1-video', 'flux-3.1-video-fast'] as const;
export const FL_MODEL_RE = /^flux-3\.1-video(-fast)?$/;
export const FL_BASE_DEFAULT = 'https://api.bfl.ai';
export const FL_PATH = '/v1/flux-3.1-video';
// 앱에서는 두 모델이지만 BFL 은 주소 하나에 mode 만 다르다.
export const flModeOf = (model: string): 'quality' | 'fast' => (/-fast$/.test(String(model)) ? 'fast' : 'quality');
// 작업 번호 모양은 문서에 예시뿐이다(UUID) — 경로에 넣어도 되는 글자만 넓게 받는다.
export const FL_TASK_RE = /^[A-Za-z0-9_-]{6,96}$/;
// 앱 해상도 → API 값. 두 모델이 같다. 실제 화면은 32의 배수라 방송 규격과 조금 다르다(16:9 hd = 1280×704 · fhd = 1920×1088 · uhd = 3840×2176).
export const FL_RES: Record<string, string> = { '720p': 'hd', '1080p': 'fhd', '2k': 'qhd', '4k': 'uhd' };
export const flAppRes = (v: unknown): string => Object.keys(FL_RES).find(k => FL_RES[k] === v) || '';
// 앱 비율 → API 값. API 는 2:1 · 9:21 도 받지만 앱에 없는 값이라 안 보낸다.
export const FL_RATIOS: Record<string, string> = { adaptive: 'auto', '21:9': '21:9', '16:9': '16:9', '4:3': '4:3', '1:1': '1:1', '3:4': '3:4', '9:16': '9:16' };
export const FL_DUR: [number, number] = [5, 20];
export const FL_REF_MAX = 8;
// 결과 주소가 사는 시간(문서 1시간).
export const FL_URL_MS = 3600_000;
// '없는 작업' 이라는 답을 믿기까지 — 기록을 얼마나 두는지는 문서에 없다. 만든 지 이만큼 지나야 닫는다(그 전엔 다른 까닭일 수 있어 계속 묻는다).
export const FL_KEEP_MS = 24 * 3600_000;
// '생성 중' 이라는 답을 믿는 나이 — BFL 은 결과를 지운 작업(완성 30분쯤 뒤 — 이미 받은 주소는 1시간 산다)을 'Task not found' 가 아니라 'Generating' 이라고 답한다(실측 12/25, 네 편 모두 · 새 주소도 안 줌).
// 그대로 믿으면 앱을 껐다 켠 카드가 끝없이 돈다. 진짜 생성은 1~2분(4K 82초)이고 BFL 은 줄을 세우지 않으므로(꽉 차면 429) 두 시간이면 넉넉하다.
export const FL_STALE_MS = 2 * 3600_000;
// 결과 · 조회 주소 호스트 — bfl.ai 와 그 아래만(점 경계). 조회 주소로는 키가 나가므로 https 만.
export const flHostOk = (h: string) => { const x = String(h || '').toLowerCase(); return x === 'bfl.ai' || x.endsWith('.bfl.ai'); };
/** 만들기 답의 polling_url 을 써도 되나 — https · bfl.ai 아래만. testBase(격리 시험의 가짜 서버)와 같은 곳이면 받는다. */
export function flPollUrlOk(url: unknown, testBase = ''): boolean {
  if (typeof url !== 'string' || url.length > 2000) return false;
  try {
    const u = new URL(url);
    if (u.username || u.password) return false;
    if (testBase && u.origin === new URL(testBase).origin) return true;
    return u.protocol === 'https:' && (!u.port || u.port === '443') && flHostOk(u.hostname);
  } catch { return false; }
}

/** 앱 프롬프트의 [Image N] · [Video N] · [Audio N] → 'image N' 처럼(문서 예시 글 — 종류마다 따로 센다, 앱과 같은 규칙). */
export function flPromptText(text: string): string {
  return swapTags(text, { ref: (k, n) => `${k.toLowerCase()} ${n}`, start: 'the first frame', end: 'the last frame' });
}

/** 편집 길이 — 원본에 맞춘다. FLUX 에는 '원본 길이대로' 가 없어(auto 는 모델이 정하고 나온 초를 알려 주지 않는다) 앱이 원본을 재서 정수로 적는다.
 *  0.25초까지는 버리고 넘으면 한 초 올린다(5.04초 → 5 · 7.4초 → 8). 5초보다 짧으면 5, 20초를 넘으면 20(앞 20초만 쓴다). */
export const flEditSec = (srcSec: number): number => Math.max(FL_DUR[0], Math.min(FL_DUR[1], Math.ceil(srcSec - 0.25)));

type Settings = { model: string; mode: string; resolution?: string; ratio?: string; duration?: number };
export type FlUsed = { duration: number; inSec: number };
/** 앱이 만든 BytePlus 모양 content(0번은 글, 패널 순서 + @이름 사진) → FLUX 만들기 몸통. 못 보내는 조합이면 body 없이 error(과금 없음 — 나가지 않는다).
 *  videoSecs: 넣은 영상들의 길이(패널에서 잰 값, 모르면 0) — 편집 길이와 시트의 넣은 영상 초. used.duration = 실제로 나간 길이(카드 기록). */
export function flPayload(s: Settings, content: any[], videoSecs: number[] = []): { body?: Record<string, unknown>; used?: FlUsed; error?: string } {
  if (!FL_MODEL_RE.test(String(s.model))) return { error: `FLUX 모델이 아니에요(${s.model}).` };
  const prompt = flPromptText(String(content?.[0]?.text || ''));
  if (!prompt.trim()) return { error: '프롬프트가 비어 있어요.' };
  const media = (content || []).slice(1).filter((c: any) => c && (c.type === 'image_url' || c.type === 'video_url' || c.type === 'audio_url'));
  const urlOf = (c: any): string => (typeof c?.[c.type]?.url === 'string' ? c[c.type].url : '');
  if (media.some((c: any) => !/^https?:\/\//.test(urlOf(c)))) return { error: '레퍼런스 주소를 만들지 못했어요(R2).' };
  const mode = String(s.mode);
  const body: Record<string, unknown> = { prompt, mode: flModeOf(s.model) };
  const nVideo = media.filter((c: any) => c.type === 'video_url').length;
  if (mode === 'text_to_video') {
    if (media.length) return { error: '글→영상에는 레퍼런스를 보낼 수 없어요 — 레퍼런스 칸을 비우거나 모드를 바꿔 주세요.' };
  } else if (mode === 'image_to_video_first') {
    if (media.length !== 1 || media[0].type !== 'image_url') return { error: '첫 프레임 모드에는 사진 한 장만 보낼 수 있어요.' };
    body.start_frame = urlOf(media[0]);
  } else if (mode === 'multimodal_reference' || mode === 'edit_video') {
    if (!media.length) return { error: '레퍼런스 모드인데 레퍼런스가 없어요 — 넣거나 글→영상으로 바꿔 주세요.' };
    if (media.length > FL_REF_MAX) return { error: `FLUX 레퍼런스는 이미지 · 영상 · 오디오를 합쳐 ${FL_REF_MAX}개까지예요(지금 ${media.length}개).` };
    if (mode === 'edit_video' && nVideo !== 1) return { error: `FLUX 편집은 영상 하나를 고쳐요(지금 ${nVideo}개) — 영상 여러 개는 레퍼런스 모드로 보내 주세요.` };
    body.references = media.map((c: any) => ({ type: c.type === 'image_url' ? 'image' : c.type === 'video_url' ? 'video' : 'audio', url: urlOf(c) }));
  } else {
    return { error: 'FLUX 에는 이 모드(첫+끝 프레임 · 연장)가 없어요.' };
  }
  const res = FL_RES[String(s.resolution || '').toLowerCase()];
  if (!res) return { error: `FLUX 에 없는 해상도예요(${s.resolution}).` };
  const secs = videoSecs.slice(0, nVideo).map(v => (Number(v) > 0 ? Number(v) : 0));
  let dur = Number(s.duration);
  if (mode === 'edit_video') {
    if (!secs[0]) return { error: '편집할 영상의 길이를 읽지 못했어요 — 영상을 파일로 다시 넣거나, 레퍼런스 모드에서 길이를 직접 골라 보내 주세요.' };
    dur = flEditSec(secs[0]);
  }
  if (!Number.isInteger(dur) || dur < FL_DUR[0] || dur > FL_DUR[1]) return { error: `FLUX 길이는 ${FL_DUR[0]}~${FL_DUR[1]}초(정수)예요 — 자동(-1)은 없어요.` };
  const ratio = FL_RATIOS[String(s.ratio || '')];
  if (!ratio) return { error: `FLUX 에 없는 비율이에요(${s.ratio}).` };
  body.aspect_ratio = ratio;
  body.duration = dur;
  body.resolution = res;
  return { body, used: { duration: dur, inSec: Math.round(secs.reduce((a, b) => a + b, 0) * 100) / 100 } };
}

// 시트 · 조회에 필요한데 조회 답에는 없는 것 — 만들 때 디스크(task-project.json)에 남긴다. poll 은 만들기 답의 polling_url.
export type FlReq = { res: string; dur: number; ratio: string; refs: number; inSec: number; poll?: string; cost?: number };

/** 서버 — 화면이 보낸 몸통에서 문서에 있는 칸만 골라 다시 짠다(모르는 칸은 422). 품질(mode)은 모델이 정한다. 길이가 정수가 아니면 보내지 않는다 —
 *  'auto' 는 나온 초를 알려 주지 않아 시트에 적을 수 없고 접수할 때 20초치를 잡는다. */
export function flSendBody(model: string, b: any, inSec: number): { send?: Record<string, unknown>; req?: FlReq; error?: string } {
  const src = b && typeof b === 'object' ? b : {};
  const prompt = typeof src.prompt === 'string' ? src.prompt : '';
  if (!prompt.trim()) return { error: '프롬프트가 비어 있어요.' };
  const refs = Array.isArray(src.references) ? src.references.map((r: any) => ({ type: r?.type, url: r?.url })) : [];
  if (refs.some((r: any) => !['image', 'video', 'audio'].includes(r.type) || typeof r.url !== 'string' || !r.url)) return { error: '레퍼런스 모양이 맞지 않아요.' };
  if (refs.length > FL_REF_MAX) return { error: `FLUX 레퍼런스는 합쳐 ${FL_REF_MAX}개까지예요(지금 ${refs.length}개).` };
  const start = typeof src.start_frame === 'string' && src.start_frame ? src.start_frame : '';
  if (start && refs.length) return { error: '첫 프레임과 레퍼런스는 같이 보낼 수 없어요.' };
  const dur = Number(src.duration);
  if (!Number.isInteger(dur) || dur < FL_DUR[0] || dur > FL_DUR[1]) return { error: `FLUX 길이는 ${FL_DUR[0]}~${FL_DUR[1]}초(정수)예요.` };
  const res = flAppRes(src.resolution);
  if (!res) return { error: 'FLUX 에 없는 해상도예요.' };
  const ratioApp = Object.keys(FL_RATIOS).find(k => FL_RATIOS[k] === src.aspect_ratio);
  if (!ratioApp) return { error: 'FLUX 에 없는 비율이에요.' };
  return {
    send: { prompt, mode: flModeOf(model), ...(start ? { start_frame: start } : {}), ...(refs.length ? { references: refs } : {}),
      aspect_ratio: src.aspect_ratio, duration: dur, resolution: src.resolution },
    req: { res, dur, ratio: ratioApp, refs: refs.length, inSec: Number.isFinite(inSec) && inSec > 0 ? Math.round(inSec * 100) / 100 : 0 },
  };
}

/** FLUX 오류 몸통 → 글. detail 이 글이거나 [{ loc, msg }](값 틀림)이다. */
export function flErrorMessage(j: any): string {
  const d = j && typeof j === 'object' ? (j.detail ?? j.message ?? j.error) : undefined;
  if (typeof d === 'string') return d.trim().slice(0, 400);
  if (Array.isArray(d)) {
    return d.map((x: any) => {
      const at = Array.isArray(x?.loc) ? x.loc.filter((p: unknown) => p !== 'body').join('.') : '';
      return `${at ? `${at}: ` : ''}${String(x?.msg || '')}`.trim();
    }).filter(Boolean).join(' · ').slice(0, 400);
  }
  if (d && typeof d === 'object') return String((d as any).message || (d as any).msg || '').slice(0, 400);
  return '';
}
/** 키가 틀렸다는 답인가 — 401 · 403, 또는 422 'Invalid API key format'(실측 12/25). */
export const flKeyBad = (httpStatus: number, message: string): boolean => httpStatus === 401 || httpStatus === 403 || (httpStatus === 422 && /api key/i.test(message));
/** 만들기 실패의 과금 판정 — 4xx(408 빼고)는 작업이 안 생긴 거절이라 none, 5xx · 408 · 200 인데 번호 없음은 unknown. */
export const flCreateCharged = (httpStatus: number): 'none' | 'unknown' => (httpStatus >= 400 && httpStatus < 500 && httpStatus !== 408 ? 'none' : 'unknown');

// 카드 오류 글의 앞말 — 만들기 거절은 'fl_<HTTP>', 생성이 실패로 끝난 것은 'fltask_<까닭>'(translate-error flErrorText).
export const FL_TASK_ERR = 'fltask_';
const STATUS: Record<string, 'queued' | 'running' | 'succeeded' | 'failed' | 'missing'> = {
  'pending': 'queued', 'reasoning': 'running', 'generating': 'running', 'ready': 'succeeded',
  'request moderated': 'failed', 'content moderated': 'failed', 'error': 'failed', 'failed': 'failed', 'no card generated': 'failed', 'task not found': 'missing',
};
const FAIL_CODE: Record<string, string> = { 'request moderated': 'input_moderated', 'content moderated': 'output_moderated' };
const rawStatus = (j: any): string => String(j && typeof j === 'object' ? j.status ?? '' : '').trim().toLowerCase();
/** 이 답이 작업 상태를 말하나 — HTTP 가 503 · 404 여도 몸통에 아는 status 가 있으면 그것을 믿는다(문서). */
export const flHasStatus = (j: any): boolean => rawStatus(j) in STATUS;
export const flNotFound = (j: any): boolean => STATUS[rawStatus(j)] === 'missing';
/** 아직 안 끝났다는데 결과가 이미 사라진 작업인가(FL_STALE_MS). 대기 · 모르는 상태는 하루까지 기다린다 — 사라진 작업이 그렇게 답하는 것은 본 적이 없다. */
export const flLost = (j: any, ageMs: number, staleMs: number = FL_STALE_MS): boolean => {
  const raw = rawStatus(j), known = STATUS[raw];
  if (!raw || (known && known !== 'queued' && known !== 'running')) return false;
  return ageMs > (raw === 'generating' ? staleMs : FL_KEEP_MS);
};
/** 실패라는 답을 이 작업의 끝으로 믿어도 되나 — 'error' · 'failed' 는 앞단(프록시)의 일시 오류 몸통에도 흔한 말이라({"status":"error"}) 작업 번호가 같을 때만.
 *  잘못 닫으면 과금된 영상과 시트 줄을 함께 잃는다(12/25 검수). 검수 상태('… moderated')는 BFL 만의 말이라 그대로 믿는다. */
export const flFailTrusted = (j: any, taskId: string): boolean => !['error', 'failed'].includes(rawStatus(j)) || String(j?.id ?? '') === taskId;

export type FlUsage = { model: string; resolution: string; ratio: string; inSec: number; outSec: number; endAt: number; refs: number; credits?: number };
/** 조회 답 → BytePlus 모양(status 소문자 · content.video_url · error{code,message}) — 카드 · 폴링 · 보관 · 시트 길이 그대로 탄다.
 *  '없는 작업' 은 부르는 쪽(서버)이 나이를 보고 정한다 — 여기서는 진행 중으로 둔다. 성공인데 주소가 없으면 진행 중(no_url) — 그래도 값은 청구됐으므로 시트 값(hw)은 싣는다.
 *  나온 초는 답에 없어 보낸 값(req.dur)으로 적는다 — 길이를 늘 정수로 보내므로 그 값이 청구된다. endAt 은 서버가 넣는다(끝난 시각 칸이 없다). */
export function flNormalize(j: any, model: string, req?: FlReq): any {
  const raw = rawStatus(j);
  // 모르는 상태는 '진행 중' — 끝난 것으로 잘못 닫으면 과금된 영상을 버린다.
  const known = STATUS[raw];
  let status: string = !known || known === 'missing' ? 'running' : known;
  const out: any = { id: String(j?.id ?? ''), model, status, provider: 'bfl', raw_status: raw };
  if (status === 'succeeded') {
    const url = j?.result && typeof j.result === 'object' ? j.result.sample : undefined;
    if (typeof url === 'string' && /^https?:\/\//.test(url)) out.content = { video_url: url };
    else { status = 'running'; out.status = 'running'; out.no_url = true; }
  }
  if (status === 'failed') {
    const d = j?.details && typeof j.details === 'object' ? j.details : {};
    const reasons = Array.isArray(d['Moderation Reasons']) ? d['Moderation Reasons'].map((x: unknown) => String(x)).filter(Boolean).slice(0, 8).join(', ') : '';
    const said = reasons || String(d.message || d.error || d.detail || (typeof j?.result === 'string' ? j.result : '') || flErrorMessage(j) || '').slice(0, 300);
    out.error = { code: `${FL_TASK_ERR}${FAIL_CODE[raw] || 'failed'}`, message: said || String(j?.status || 'Error') };
    // 실패 · 검수에 걸린 작업은 청구하지 않는다(bfl.ai/pricing).
    out.charged = 'none';
  }
  if (req?.res) out.resolution = req.res;
  if (known === 'succeeded' && req && req.dur > 0) {
    // 진짜 답(26.12.25 네 편 시험)에는 끝난 뒤의 cost 가 없다 — 접수할 때 준 cost 가 실제로 빠진 크레딧과 같았다(길이를 늘 숫자로 보내므로).
    // 끝난 뒤 값이 오면 그것을, 없으면 접수 값(req.cost)을 적는다.
    const said = j?.cost ?? req.cost, cost = Number(said);
    out.hw = { model, resolution: req.res, ratio: req.ratio, inSec: req.inSec, outSec: req.dur, endAt: 0, refs: req.refs,
      ...(said !== undefined && said !== null && Number.isFinite(cost) && cost >= 0 ? { credits: cost } : {}) } as FlUsage;
  }
  return out;
}
