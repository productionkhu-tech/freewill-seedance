// ─── Kling(26.12.15~) — 다섯 번째 제공처. 모델 × 모드 규칙 · 요청 몸통 · 응답 바꾸기 · 오류 코드 ───────────────────────────────────────────
// 화면(send-request · SettingsPanel) · 서버(server.ts) · 시험(tests/harness)이 같이 쓴다 — React · 스토어를 들이지 말 것(minimax.ts 와 같은 까닭).
// 문서(kling.ai/document-api, 2026-12-15 읽음 — 사본은 저장소 밖 '시댄스 api\kling_문서사본_20261215'). 진짜 키로 한 편도 안 만들었다(키 없음).
//   주소 https://api-singapore.klingai.com(옛 api.klingai.com 아님) · 헤더 Authorization: Bearer <API 키>(옛 AK/SK JWT 는 새 API 가 401 1002 로 거절 — 12/15 실측).
//   만들기(모델 이름이 주소 끝):
//     POST /text-to-video/{model}   { prompt, settings{…}, options{…} }                     — kling-4.0 · kling-4.0-flash · kling-3.0
//     POST /image-to-video/{model}  { contents[prompt · first_frame · (middle_frame) · last_frame], settings, options } — 같은 셋
//     POST /omni-video/{model}      { contents[prompt · first/middle/last_frame · refer_image · feature_video · base_video · element · voice], settings, options }
//                                   — kling-4.0 · kling-4.0-flash · kling-3.0-omni(3.0 Omni 는 이 길 하나)
//     → { code:0, message, request_id, data:{ id(18자리 숫자 글자), status:'submitted', create_time(ms), update_time, external_id } }
//   조회 GET /tasks?task_ids=a,b(쉼표로 여럿) → data[]{ id, status submitted|processing|succeeded|failed, message(실패 까닭), create_time, update_time(ms),
//        outputs[]{ type:'video', id, url(도용 방지 · 30일 보관 · 주소는 만료될 수 있어 다시 물으면 새 주소), watermark_url, duration(실제 파일 초) },
//        usage{ input_duration, output_duration }(글자 · 4.0 · Flash 만 · 끝난 뒤에만), billing[]{ charge_type, amount, … } }. 조회는 QPS 한도 없음.
//   취소 API 는 없다. 실패 작업의 과금은 문서에 없다(모름 — '과금 없음' 이라고 말하지 않는다).
//   options.external_task_id(계정 안에서 하나뿐) — 만들기 답이 끊겼을 때 이 값으로 다시 물어 작업 번호를 찾는다(서버). watermark_info.enabled 기본 false.
//   오류 { code(4자리), message, request_id } + HTTP: 401 1000~1004(인증) · 429 1100~1102(계정 · 연체 · 팩 소진/만료) · 403 1103(권한) · 400 1200 · 1201(값) ·
//        404 1202 · 1203(방법 · 모델 없음) · 400 1300 · 1301(정책 · 검수) · 429 1302(속도) · 429 1303(동시 한도 넘음 — 줄 서지 않고 거절) · 429 1304 · 403 1305(IP) ·
//        500 5000 · 503 5001 · 504 5002(서버).
//
// ★ 모델 × 모드(문서 그대로 — '미확인' 은 문서가 말하지 않은 것):
//   kling-4.0        해상도 720p · 1080p(기본) · 4k · HDR(1080p · 4k 만, settings.dynamic_range) · 길이 3~30(빼면 프롬프트 → 원본 영상 → 10초) · 소리 늘 있음
//                    글→영상 비율 21:9 · 16:9 · 9:16 · 1:1 · 4:3 · 3:4(adaptive 없음 · 기본 16:9)
//                    첫/첫+끝 프레임(image-to-video) — 비율 칸이 없다(첫 사진을 따른다) · 사진 10장까지 · jpg/png 30MB · 300px 이상 · 2:5~5:2
//                    레퍼런스 · 편집(omni-video) — 비율 adaptive(기본: 프롬프트 → base_video → 키프레임 → 참고 영상 하나 → 16:9) · 소리 native | original(영상 필요)
//                      사진 10 · 영상 5(base_video 1) · 모두 15개 · 영상 mp4/mov 300MB · 700~4553px · 8,294,400px 이하 · 2:5~5:2 · 24~60fps · 각 3~30초 · 합계 30초
//                    멀티샷(한 편 안에서 컷 나눔)과 소리 · 입 맞춤은 늘 켜져 있다(칸 없음 — 프롬프트로 컷을 적는다). 결과 24fps.
//                    프롬프트 한도: 영문 글자/26000 + 그 밖 글자/11000 ≤ 1(약 8000토큰).
//   kling-4.0-flash  720p 만 · HDR 없음 · 3~20초 · 첫 프레임만(끝 프레임 없음) · 레퍼런스 · 편집은 omni(영상 합계 20초) · 소리 native | original
//   kling-3.0        720p(기본) · 1080p · 4k · 3~15초(기본 5 · 자동 없음) · 비율 16:9 · 9:16 · 1:1 · 소리 native | off(기본 off) · 멀티샷 칸(기본 true)
//                    글→영상(프롬프트 3072자) · 첫/첫+끝 프레임(비율 칸 없음 · 끝만은 안 됨 · 사진 50MB · 1:2.5~2.5:1). 레퍼런스 · 편집 없음.
//   kling-3.0-omni   omni-video 하나. 글→영상 없음(능력표). 3.0 과 같은 해상도 · 길이 · 비율 · 멀티샷 · 소리 native | original | off.
//                    비율: 첫 프레임도 참고 영상도 없으면 꼭 적는다. 참고 영상(feature_video)이 있으면 멀티샷은 true 만 · 소리는 off 만.
//                    편집 영상(base_video)이 있으면 첫/끝 프레임 ✗ · 멀티샷 ✗(false) · 소리 native ✗(off | original).
//                    영상 1개 · 200MB · 3~15.5초 · 비율 0.4~2 · 사진은 영상이 없으면 7 · 있으면 4.
//
// 앱 프롬프트의 [Image N] · [Video N] · [Start Frame] · [End Frame] 은 보낼 때 @image_NN · @video_N · @start_frame · @end_frame 으로 바뀌고, 같은 id 가 contents 에 붙는다.
//   사진 id 는 두 자리(image_01 ~ image_10) — 문서가 '서로의 일부인 이름(@Zhang · @ZhangSan)을 피하라' 고 해서 @image_1 이 @image_10 의 앞부분이 되지 않게.
//   프레임 모드의 [Image N](역할 없이 넣은 첫 프레임 사진)은 그 프레임 id 로. 3.0 · 4.0 Flash 의 image-to-video 는 id 칸이 없어(문서 JSON) 태그를 'the first frame' 같은 말로 바꾼다.

export const KL_MODELS = ['kling-4.0', 'kling-4.0-flash', 'kling-3.0', 'kling-3.0-omni'] as const;
export type KlModel = typeof KL_MODELS[number];
export const KL_MODEL_RE = /^kling-(4\.0(-flash)?|3\.0(-omni)?)$/;
// 작업 번호는 18자리 숫자 글자(문서 예시 893605946402811985). 경로 · 쿼리에 넣어도 되는 글자만 넓게 받는다.
export const KL_TASK_RE = /^[A-Za-z0-9_-]{6,64}$/;
export const KL_BASE_DEFAULT = 'https://api-singapore.klingai.com';
export type KlKind = 'text-to-video' | 'image-to-video' | 'omni-video';
// 결과는 30일 보관(문서) — 그 뒤엔 새 주소를 받을 수 없다.
export const KL_KEEP_MS = 30 * 24 * 3600_000;
// 4.0 계열의 시트 보고는 usage(값 매기는 초)를 기다린다 — 끝난 지 이만큼 지나도 없으면 실제 파일 초로.
export const KL_USAGE_WAIT_MS = 30 * 60_000;
// 결과 주소 호스트 — 문서 예시는 거의 *.klingai.com(s15-kling · p2-kling · v1-kling …), 그 밖에 콜백 문서의 결과 예시 h1.inkwai.com ·
// 모션 예시 v4-kling.kechuangai.com(둘 다 Kuaishou). 진짜 결과 호스트는 미확인 — 받기 허용은 이 세 도메인 아래만(점 경계).
const KL_HOSTS = ['klingai.com', 'inkwai.com', 'kechuangai.com'];
export const klResultHostOk = (h: string) => { const x = String(h || '').toLowerCase(); return KL_HOSTS.some(d => x === d || x.endsWith('.' + d)); };

type AppMode = 'text_to_video' | 'image_to_video_first' | 'image_to_video_first_last' | 'multimodal_reference' | 'edit_video' | 'extend_video';
export type KlAudio = 'native' | 'off' | 'original';

type Spec = {
  family: '4' | '3';
  res: string[]; defRes: string; hdr: boolean;
  dur: [number, number]; auto: boolean; defDur: number;
  ratios: string[];                       // adaptive 를 뺀 실제 비율
  kinds: Partial<Record<AppMode, KlKind>>;
  imgMax: number; vidMax: number; totalMax: number; vidTotalSec: number; vidSec: [number, number];
  promptChars?: number;                   // 3.0 계열 3072자
};
const RATIOS_4 = ['21:9', '16:9', '9:16', '1:1', '4:3', '3:4'];
const RATIOS_3 = ['16:9', '9:16', '1:1'];
export const KL_SPEC: Record<KlModel, Spec> = {
  'kling-4.0': { family: '4', res: ['720p', '1080p', '4k'], defRes: '1080p', hdr: true, dur: [3, 30], auto: true, defDur: 10, ratios: RATIOS_4,
    kinds: { text_to_video: 'text-to-video', image_to_video_first: 'image-to-video', image_to_video_first_last: 'image-to-video', multimodal_reference: 'omni-video', edit_video: 'omni-video' },
    imgMax: 10, vidMax: 5, totalMax: 15, vidTotalSec: 30, vidSec: [3, 30] },
  'kling-4.0-flash': { family: '4', res: ['720p'], defRes: '720p', hdr: false, dur: [3, 20], auto: true, defDur: 10, ratios: RATIOS_4,
    kinds: { text_to_video: 'text-to-video', image_to_video_first: 'image-to-video', multimodal_reference: 'omni-video', edit_video: 'omni-video' },
    imgMax: 10, vidMax: 5, totalMax: 15, vidTotalSec: 20, vidSec: [3, 20] },
  'kling-3.0': { family: '3', res: ['720p', '1080p', '4k'], defRes: '720p', hdr: false, dur: [3, 15], auto: false, defDur: 5, ratios: RATIOS_3,
    kinds: { text_to_video: 'text-to-video', image_to_video_first: 'image-to-video', image_to_video_first_last: 'image-to-video' },
    imgMax: 2, vidMax: 0, totalMax: 2, vidTotalSec: 0, vidSec: [0, 0], promptChars: 3072 },
  'kling-3.0-omni': { family: '3', res: ['720p', '1080p', '4k'], defRes: '720p', hdr: false, dur: [3, 15], auto: false, defDur: 5, ratios: RATIOS_3,
    kinds: { image_to_video_first: 'omni-video', image_to_video_first_last: 'omni-video', multimodal_reference: 'omni-video', edit_video: 'omni-video' },
    imgMax: 7, vidMax: 1, totalMax: 8, vidTotalSec: 15.5, vidSec: [3, 15.5], promptChars: 3072 },
};
const specOf = (model: string): Spec | undefined => (KL_SPEC as Record<string, Spec>)[model];
export const isKlingModel = (model: string) => KL_MODEL_RE.test(String(model || ''));
/** 이 모델 · 모드가 가는 길(만들기 주소의 앞부분). 없으면 그 모드가 없다. */
export const klKindOf = (model: string, mode: string): KlKind | undefined => specOf(model)?.kinds[mode as AppMode];
/** 서버 검사용 — 이 모델이 받는 길인가. */
export const klKindOk = (model: string, kind: string) => !!specOf(model) && Object.values(specOf(model)!.kinds).includes(kind as KlKind);

// ── 화면 · 보내기가 같이 읽는 '고를 수 있는 것' ─────────────────────────────────────────────
// 넣은 것(패널 레퍼런스)에 따라 달라지는 규칙이 있다 — has 로 넘긴다. feature = 참고 영상(레퍼런스 모드의 영상), base = 편집할 영상(편집 모드의 영상).
export type KlHas = { feature: boolean; base: boolean };
export function klHasOf(mode: string, videos: number): KlHas {
  return { feature: mode === 'multimodal_reference' && videos > 0, base: mode === 'edit_video' && videos > 0 };
}
/** 소리 선택지(첫 값이 기본). 하나뿐이면 고정. 문서: 4.0 계열 t2v · i2v 는 칸 없이 늘 native · omni 는 native | original(영상 있을 때) ·
 *  3.0 은 off | native · 3.0 Omni 는 참고 영상이면 off 만 · 편집이면 off | original. */
export function klAudioChoices(model: string, mode: string, has: KlHas): KlAudio[] {
  const s = specOf(model); if (!s) return [];
  const kind = s.kinds[mode as AppMode];
  if (s.family === '4') {
    if (kind !== 'omni-video') return ['native'];
    return has.feature || has.base || mode === 'edit_video' ? ['native', 'original'] : ['native'];
  }
  if (model === 'kling-3.0-omni') {
    if (mode === 'edit_video') return ['off', 'original'];
    if (has.feature) return ['off'];
  }
  return ['off', 'native'];
}
/** 실제로 보낼 소리 — 고른 값이 선택지에 없으면 첫 값(기본). */
export function klAudioFor(model: string, mode: string, has: KlHas, chosen?: string): KlAudio {
  const c = klAudioChoices(model, mode, has);
  return (c.includes(chosen as KlAudio) ? chosen : c[0]) as KlAudio;
}
/** 멀티샷 칸 — 3.0 계열만(4.0 계열은 늘 켜짐 · 칸 없음). fixed 가 있으면 그 값만 된다. */
export function klMultiShot(model: string, mode: string, has: KlHas): { shown: boolean; fixed?: boolean } {
  const s = specOf(model);
  if (!s || s.family !== '3') return { shown: false };
  if (model === 'kling-3.0-omni') {
    if (mode === 'edit_video') return { shown: true, fixed: false };
    if (has.feature) return { shown: true, fixed: true };
  }
  return { shown: true };
}
export const klMultiShotFor = (model: string, mode: string, has: KlHas, chosen?: boolean): boolean | undefined => {
  const m = klMultiShot(model, mode, has);
  if (!m.shown) return undefined;
  return m.fixed ?? (chosen !== false);
};
/** 고른 소리가 이 자리에서 안 되는 까닭(되면 null) — 에이전트(klPayload strict)만 이 글로 거절한다(시킨 값과 다른 결과를 조용히 만들지 않게).
 *  화면은 12/15 사용자 "버튼 자체를 막아두는 게 낫지 않아?" 로 바꿨다 — 안 되는 칸은 잠근 체크박스(보이는 값 = 나가는 값 = klAudioFor)로 보이고 그대로 보낸다.
 *  고를 수 없는 자리(선택지 하나 — 4.0 계열 글→영상 · 프레임은 늘 소리, 3.0 Omni 참고 영상은 소리 없음)는 그 값으로 간다 — 패널이 고정으로 보인다.
 *  예외: 3.0 Omni 참고 영상에 '소리 만들기' 를 골라 둔 것은 거절(문서가 막는 조합 — 말없이 소리를 빼지 않는다). */
export function klAudioProblem(model: string, mode: string, has: KlHas, wanted?: string): string | null {
  // 4.0 계열 글→영상 · 사진→영상은 소리 칸 자체가 없다(늘 소리) — 남아 있던 값(off · original)은 상관없다. 패널은 '소리는 늘 함께 만들어져요'.
  if (specOf(model)?.family === '4' && klKindOf(model, mode) !== 'omni-video') return null;
  const choices = klAudioChoices(model, mode, has);
  if (!wanted || choices.includes(wanted as KlAudio)) return null;
  // 3.0 Omni 참고 영상 — 소리는 off 만(문서). 소리 만들기 · 원본 소리 유지를 골라 뒀으면 거절.
  if (model === 'kling-3.0-omni' && has.feature && choices.length === 1) return '3.0 Omni 는 참고 영상이 있으면 소리를 못 만들어요 — Generate Audio 를 꺼 주세요.';
  // 원본 소리 유지는 넣은 영상(참고 · 편집)이 있어야 — 영상을 뺀 뒤 남은 값이면 거절(조용히 '소리 만들기' 로 바꾸지 않는다).
  if (wanted === 'original') return '원본 소리는 넣은 영상이 있어야 써요 — 영상을 넣거나 Keep Original Audio 를 꺼 주세요.';
  // 4.0 계열은 소리를 끌 수 없다 — 'off' 는 패널이 '소리는 늘 함께' 로 보이고 그대로 소리를 만든다(모델의 성질이라 고를 칸이 없다).
  if (choices.length === 1) return null;
  if (wanted === 'native' && model === 'kling-3.0-omni' && mode === 'edit_video') return '3.0 Omni 편집은 소리를 새로 못 만들어요 — Generate Audio 를 꺼 주세요.';
  return null;
}
/** 고른 멀티샷이 이 자리에서 안 되는 까닭(되면 null) — 고정 자리(3.0 Omni 참고 영상 = 켜짐 · 편집 = 꺼짐)에서 반대 값을 골라 둔 것만. 안 고른 값(undefined)은 고정 값으로 간다. */
export function klMultiShotProblem(model: string, mode: string, has: KlHas, chosen?: boolean): string | null {
  const ms = klMultiShot(model, mode, has);
  if (!ms.shown || ms.fixed === undefined || chosen === undefined || chosen === ms.fixed) return null;
  return ms.fixed ? '3.0 Omni 는 참고 영상이 있으면 멀티샷을 끌 수 없어요 — Multi-shot 을 켜 주세요.' : '3.0 Omni 편집은 멀티샷을 못 써요 — Multi-shot 을 꺼 주세요.';
}
/** HDR 을 고를 수 있나 — 4.0 의 1080p · 4k 만. */
export const klHdrModel = (model: string) => !!specOf(model)?.hdr;
export const klHdrOk = (model: string, res: string) => klHdrModel(model) && (res === '1080p' || res === '4k');
/** 비율 칸이 없는(첫 사진 · 원본을 따르는) 모드인가 — 화면은 'adaptive 고정' 으로 보인다. */
export function klRatioFromSource(model: string, mode: string): boolean {
  const kind = klKindOf(model, mode);
  if (kind === 'image-to-video') return true;
  if (kind === 'omni-video' && (mode === 'image_to_video_first' || mode === 'image_to_video_first_last' || mode === 'edit_video')) return true;
  return false;
}

/** 앱 프롬프트의 자리 표시 → Kling @id. */
export function klPromptText(text: string): string {
  return String(text || '')
    .replace(/\[Image (\d+)\]/g, (_m, n: string) => `@${klImageId(Number(n))}`)
    .replace(/\[Video (\d+)\]/g, (_m, n: string) => `@video_${Number(n)}`)
    .replace(/\[Start Frame\]/g, '@start_frame').replace(/\[End Frame\]/g, '@end_frame');
}
export const klImageId = (n: number) => `image_${String(n).padStart(2, '0')}`;
/** 4.0 계열 프롬프트 한도 — 영문(아스키) 글자/26000 + 그 밖 글자/11000 ≤ 1(문서). 넘는 비율을 돌려준다(1 넘으면 거절). */
export function klPromptLoad(text: string): number {
  let e = 0, n = 0;
  for (const ch of String(text || '')) { if (ch.charCodeAt(0) < 128) e++; else n++; }
  return e / 26000 + n / 11000;
}

type Settings = { model: string; mode: string; resolution?: string; ratio?: string; duration?: number; generate_audio?: boolean; audio_mode?: string; hdr?: boolean; multi_shot?: boolean };
export type KlUsed = { audio: KlAudio; hdr: boolean; multi_shot?: boolean; inSec: number };
/** 앱이 만든 BytePlus 모양 content(0번은 글, 패널 순서 + @이름 사진) → Kling 만들기 몸통.
 *  videoSecs = 넣은 영상 길이(초, 패널에서 잰 값 — 문서의 영상 길이 · 합계 검사와 시트의 넣은 영상 초에 쓴다).
 *  못 보내는 조합이면 body 없이 error(나가지 않는다 — 과금 없음). used = 실제로 나간 소리 · HDR · 멀티샷(카드 기록 · 시트).
 *  strict(에이전트 — send-request 의 strictResolution) = 소리 · 멀티샷이 이 자리에서 안 되는 값이면 거절. 아니면(화면) 패널이 잠가 보이는 값으로 보낸다. */
export function klPayload(s: Settings, content: any[], videoSecs: number[] = [], strict = false): { kind?: KlKind; body?: Record<string, unknown>; used?: KlUsed; error?: string } {
  const model = String(s.model);
  const spec = specOf(model);
  if (!spec) return { error: `Kling 모델이 아니에요(${model}).` };
  const mode = String(s.mode);
  const kind = spec.kinds[mode as AppMode];
  if (!kind) return { error: `${model} 에는 이 모드가 없어요 — 모드를 바꿔 주세요.` };
  const raw = String(content?.[0]?.text || '');
  // 프레임 사진의 id — 문서에 id 칸이 있는 곳은 4.0 글·사진→영상(image-to-video/kling-4.0)과 omni-video 뿐. 4.0 Flash · 3.0 의 image-to-video 는
  // { type, url } 만이라 id 를 싣지 않고, 프롬프트의 [Start Frame] · [End Frame] 은 @id 대신 말(the first / last frame)로 바꾼다.
  const frameIds = kind === 'omni-video' || model === 'kling-4.0';
  let text = frameIds ? klPromptText(raw) : klPromptText(raw).replace(/@start_frame\b/g, 'the first frame').replace(/@end_frame\b/g, 'the last frame');
  if (!text.trim()) return { error: '프롬프트가 비어 있어요.' };
  if (spec.promptChars && text.length > spec.promptChars) return { error: `${model} 프롬프트는 ${spec.promptChars.toLocaleString()}자까지예요(지금 ${text.length.toLocaleString()}자).` };
  if (spec.family === '4' && klPromptLoad(text) > 1) return { error: `Kling 4.0 프롬프트가 너무 길어요(영문 26,000자 · 한글 11,000자 기준 ${Math.round(klPromptLoad(text) * 100)}%).` };
  const media = (content || []).slice(1).filter((c: any) => c && (c.type === 'image_url' || c.type === 'video_url' || c.type === 'audio_url'));
  if (media.some((c: any) => c.type === 'audio_url')) return { error: 'Kling 에는 오디오 레퍼런스를 보낼 수 없어요 — 오디오 칸을 지워 주세요.' };
  const urlOf = (c: any) => c?.[c?.type]?.url;
  if (media.some((c: any) => typeof urlOf(c) !== 'string' || !urlOf(c))) return { error: '레퍼런스 주소를 만들지 못했어요(R2).' };
  const imgs = media.filter((c: any) => c.type === 'image_url');
  const vids = media.filter((c: any) => c.type === 'video_url');
  const has = klHasOf(mode, vids.length);
  const contents: any[] = [];
  if (mode === 'text_to_video') {
    if (media.length) return { error: '글→영상에는 레퍼런스를 보낼 수 없어요 — 레퍼런스 칸을 비우거나 모드를 바꿔 주세요.' };
  } else if (mode === 'image_to_video_first' || mode === 'image_to_video_first_last') {
    if (vids.length) return { error: '프레임 모드에는 사진만 보낼 수 있어요.' };
    if (mode === 'image_to_video_first' && imgs.length !== 1) return { error: '첫 프레임 사진은 하나예요.' };
    if (mode === 'image_to_video_first_last' && imgs.length !== 2) return { error: '첫 · 끝 프레임 사진 두 장이 필요해요(끝 프레임만은 안 돼요).' };
    // 첫 프레임 모드는 앱이 role 을 싣지 않는다(사진 하나 = 첫 프레임). 첫+끝은 보내는 사본이 Start → End 로 줄 서 있다(send-request FRAME_RANK).
    const roles = imgs.map((c: any, i: number) => mode === 'image_to_video_first' ? 'first_frame'
      : (c.role === 'last_frame' || c.role === 'first_frame' ? c.role : (i === 0 ? 'first_frame' : 'last_frame')));
    if (mode === 'image_to_video_first_last' && roles[0] === roles[1]) return { error: '첫 프레임과 끝 프레임을 하나씩 넣어 주세요.' };
    // 문서: 첫 → (중간) → 끝 순서로 싣는다.
    const order = imgs.map((c: any, i: number) => ({ c, r: roles[i] })).sort((a: any, b: any) => (a.r === 'first_frame' ? 0 : 1) - (b.r === 'first_frame' ? 0 : 1));
    for (const { c, r } of order) contents.push(frameIds ? { type: r, url: urlOf(c), id: r === 'first_frame' ? 'start_frame' : 'end_frame' } : { type: r, url: urlOf(c) });
    // 역할(role)이 없는 프레임 사진은 패널이 [Image N] 으로 부른다(첫 프레임 모드 — 사진 하나). 그 @image_NN 을 그 프레임으로 바꾼다 —
    // 안 바꾸면 Kling 은 contents 에 없는 @image_01 을 받는다(프레임 id 는 start_frame · end_frame).
    let k = 0;
    imgs.forEach((c: any, i: number) => {
      if (c.role === 'first_frame' || c.role === 'last_frame') return;
      const id = klImageId(++k), r = roles[i];
      const to = frameIds ? `@${r === 'first_frame' ? 'start_frame' : 'end_frame'}` : r === 'first_frame' ? 'the first frame' : 'the last frame';
      text = text.replace(new RegExp(`@${id}(?![0-9])`, 'g'), to);
    });
  } else if (mode === 'multimodal_reference' || mode === 'edit_video') {
    if (!media.length) return { error: mode === 'edit_video' ? '편집할 영상을 넣어 주세요.' : '레퍼런스 모드인데 레퍼런스가 없어요 — 넣거나 글→영상으로 바꿔 주세요.' };
    if (mode === 'edit_video' && vids.length !== 1) return { error: `Kling 편집은 영상 하나를 고쳐요(지금 ${vids.length}개).` };
    if (imgs.length > spec.imgMax) return { error: `${model} 사진은 ${spec.imgMax}장까지예요(지금 ${imgs.length}장).` };
    if (vids.length > spec.vidMax) return { error: `${model} 영상은 ${spec.vidMax}개까지예요(지금 ${vids.length}개).` };
    if (media.length > spec.totalMax) return { error: `${model} 레퍼런스는 모두 ${spec.totalMax}개까지예요(지금 ${media.length}개).` };
    // 3.0 Omni — 영상이 있으면 사진은 4장까지(문서: 참고 영상 + 여러 장 요소 ≤ 4).
    if (model === 'kling-3.0-omni' && vids.length && imgs.length > 4) return { error: `3.0 Omni 는 영상과 같이 넣으면 사진을 4장까지 받아요(지금 ${imgs.length}장).` };
    // 영상 길이 — 패널이 잰 값으로(모르면 넘어간다 · Kling 이 답한다).
    const known = videoSecs.filter(x => Number.isFinite(x) && x > 0);
    if (known.some(x => x < spec.vidSec[0] - 0.05)) return { error: `Kling 에 넣는 영상은 ${spec.vidSec[0]}초 이상이어야 해요.` };
    if (known.some(x => x > spec.vidSec[1] + 0.05)) return { error: `${model} 에 넣는 영상은 하나에 ${spec.vidSec[1]}초까지예요.` };
    if (known.reduce((a, b) => a + b, 0) > spec.vidTotalSec + 0.05) return { error: `${model} 에 넣는 영상은 모두 합쳐 ${spec.vidTotalSec}초까지예요.` };
    let ni = 0, nv = 0;
    for (const c of media) {
      if (c.type === 'image_url') contents.push({ type: 'refer_image', url: urlOf(c), id: klImageId(++ni) });
      else contents.push({ type: mode === 'edit_video' ? 'base_video' : 'feature_video', url: urlOf(c), id: `video_${++nv}` });
    }
  } else {
    return { error: 'Kling 에는 연장(Extend) 모드가 없어요.' };
  }
  // 해상도
  const res = String(s.resolution || '').toLowerCase();
  if (!spec.res.includes(res)) return { error: `${model} 에 없는 해상도예요(${s.resolution}) — ${spec.res.join(' · ')}.` };
  const settings: Record<string, unknown> = { resolution: res };
  // HDR — 4.0 의 1080p · 4k 만. 720p 에 HDR 을 켜 둔 값은 보내지 않는다(문서: 720p hdr 은 거절).
  const hdr = !!s.hdr && klHdrOk(model, res);
  if (hdr) settings.dynamic_range = 'hdr';
  // 길이 — 4.0 계열은 자동(-1 → 빼면 프롬프트 · 원본 영상 · 10초), 3.0 계열은 정수만.
  const dur = Number(s.duration);
  if (dur === -1 && spec.auto) { /* 뺀다 */ }
  else if (!Number.isInteger(dur) || dur < spec.dur[0] || dur > spec.dur[1]) return { error: `${model} 길이는 ${spec.dur[0]}~${spec.dur[1]}초(정수)예요${spec.auto ? '' : ' — 자동(-1)은 없어요'}.` };
  else settings.duration = dur;
  // 비율 — 길마다 다르다(머리 주석). adaptive 는 '안 보냄'(= 문서의 adaptive · 원본 따름).
  const ratio = String(s.ratio || '');
  if (kind === 'text-to-video') {
    if (!spec.ratios.includes(ratio)) return { error: `글→영상은 비율을 골라야 해요(${spec.ratios.join(' · ')}) — adaptive 는 없어요.` };
    settings.aspect_ratio = ratio;
  } else if (kind === 'omni-video') {
    if (model === 'kling-3.0-omni') {
      // 첫 프레임 · 편집 영상이 있으면 원본을 따른다(빼고 보낸다). 레퍼런스는 비율을 꼭 적는다(참고 영상이 있어도 적어 보낸다 — 문서상 받는다).
      if (mode === 'multimodal_reference') {
        if (!spec.ratios.includes(ratio)) return { error: `3.0 Omni 레퍼런스는 비율을 골라야 해요(${spec.ratios.join(' · ')}).` };
        settings.aspect_ratio = ratio;
      }
    } else if (mode === 'multimodal_reference' && ratio !== 'adaptive') {
      if (!spec.ratios.includes(ratio)) return { error: `${model} 에 없는 비율이에요(${ratio}).` };
      settings.aspect_ratio = ratio;
    }
  }
  // 소리 — 길 · 넣은 것에 따라 고를 수 있는 값이 다르다. 고른 값이 그 자리에 안 되면: 에이전트는 거절(klAudioProblem), 화면은 패널이 잠가 보이는 값(klAudioFor).
  const audioWhy = strict ? klAudioProblem(model, mode, has, s.audio_mode) : null;
  if (audioWhy) return { error: audioWhy };
  const audio = klAudioFor(model, mode, has, s.audio_mode);
  // 4.0 계열 t2v · i2v 는 소리 칸이 없다(늘 native) — 보내지 않는다.
  if (!(spec.family === '4' && kind !== 'omni-video')) settings.audio = audio;
  // 멀티샷 — 3.0 계열만(4.0 계열은 늘 켜짐 · 칸 없음). 고정 자리에서 반대 값을 골라 뒀으면: 에이전트는 거절, 화면은 고정 값(패널이 잠가 보인다).
  const multiWhy = strict ? klMultiShotProblem(model, mode, has, s.multi_shot) : null;
  if (multiWhy) return { error: multiWhy };
  const multi = klMultiShotFor(model, mode, has, s.multi_shot);
  if (multi !== undefined) settings.multi_shot = multi;
  const inSec = Math.round(videoSecs.filter(x => Number.isFinite(x) && x > 0).reduce((a, b) => a + b, 0) * 100) / 100;
  const used: KlUsed = { audio, hdr, ...(multi !== undefined ? { multi_shot: multi } : {}), inSec };
  if (kind === 'text-to-video') return { kind, body: { model, prompt: text, settings }, used };
  return { kind, body: { model, contents: [{ type: 'prompt', text }, ...contents], settings }, used };
}

// ── 오류 ─────────────────────────────────────────────────────────────────────────
/** Kling 답 → 코드 · 글 · HTTP. 성공(code 0)이면 null. */
export function klErrorOf(j: any, httpStatus: number): { code: string; message: string; http: number } | null {
  if (j && typeof j === 'object' && j.code !== undefined && j.code !== null && String(j.code) !== '0') {
    return { code: String(j.code), message: String(j.message || ''), http: httpStatus };
  }
  if (httpStatus >= 400) return { code: '', message: typeof j === 'string' ? j.slice(0, 200) : String(j?.message || ''), http: httpStatus };
  return null;
}
// 만들기 전에 거절되는 코드(작업이 안 생김 — 과금 없음): 인증 · 계정 · 권한 · 값 · 없는 모델 · 정책 · 검수 · 속도 · 동시 한도 · IP.
export const KL_REFUSED_CODES = new Set(['1000', '1001', '1002', '1003', '1004', '1100', '1101', '1102', '1103', '1200', '1201', '1202', '1203', '1300', '1301', '1302', '1303', '1304', '1305']);
// 서버 오류 — 만들기에서 나오면 작업이 생겼는지 모른다.
export const KL_RETRY_CODES = new Set(['5000', '5001', '5002']);
export const KL_TASK_ERR = 'kltask_';
/** 만들기 실패의 과금 판정 — 문서의 거절 코드 · 4xx(408 빼고)만 none, 서버 오류 · 5xx · 408 · 200 인데 번호 없음은 unknown. */
export function klCreateCharged(httpStatus: number, code: string): 'none' | 'unknown' {
  if (code && KL_REFUSED_CODES.has(code)) return 'none';
  if (code && KL_RETRY_CODES.has(code)) return 'unknown';
  return httpStatus >= 400 && httpStatus < 500 && httpStatus !== 408 ? 'none' : 'unknown';
}

// ── 조회 응답 → BytePlus 모양 ───────────────────────────────────────────────────────
const STATUS: Record<string, string> = { submitted: 'queued', queued: 'queued', pending: 'queued', processing: 'running', running: 'running',
  succeeded: 'succeeded', succeed: 'succeeded', success: 'succeeded', failed: 'failed', fail: 'failed' };
export type KlUsage = { model: string; resolution: string; ratio: string; inSec: number; outSec: number; endAt: number; sound?: string; dr?: string };
/** 보낼 때 서버가 남긴 값(시트의 3.0 길이 · 소리 · HDR — 조회 답에 없다). */
export type KlReq = { res: string; dur: number; audio: string; dr?: string; inSec: number; ratio?: string };
const num = (v: unknown) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
/** 조회의 한 작업(data[] 한 줄) → BytePlus 모양(status 소문자 · content.video_url · error{code,message}).
 *  성공인데 결과 주소가 없으면 running(no_url) — 서버가 나이를 보고 정한다. 사용량을 셀 수 있으면 hw 로(시트 usage_kl). */
export function klNormalize(t: any, model: string, req?: KlReq): any {
  const r = t && typeof t === 'object' ? t : {};
  const raw = String(r.status || '').toLowerCase();
  // 모르는 상태는 '진행 중' — 끝난 것으로 잘못 닫으면 과금된 영상을 버린다.
  let status = STATUS[raw] || 'running';
  const outs: any[] = Array.isArray(r.outputs) ? r.outputs : [];
  const vid = outs.find(o => o && (o.type === 'video' || (!o.type && typeof o.url === 'string')));
  const url = vid?.url;
  const out: any = { id: String(r.id ?? ''), model, status, provider: 'kling', raw_status: raw };
  if (status === 'succeeded') {
    if (typeof url === 'string' && /^https?:\/\//.test(url)) out.content = { video_url: url };
    else { status = 'running'; out.status = 'running'; out.no_url = true; }
  }
  if (status === 'failed') {
    // 실패 작업의 과금은 문서에 없다 — charged 를 싣지 않는다(모름).
    out.error = { code: `${KL_TASK_ERR}failed`, message: String(r.message || '생성에 실패했어요.') };
  }
  if (req?.res) out.resolution = req.res;
  const created = num(r.create_time), updated = num(r.update_time);
  if (created) out.created_at = Math.floor(created / 1000);
  if (updated) out.updated_at = Math.floor(updated / 1000);
  const u = r.usage && typeof r.usage === 'object' ? r.usage : null;
  const fourFamily = /^kling-4\.0/.test(model);
  // 시트(usage_kl) — 4.0 계열은 조회의 usage.output_duration(값 매기는 초)이 와야 보낸다(없으면 다음 조회). 3.0 계열은 보낼 때 고른 길이(요청값).
  //   요청값이 없으면(옛 기록) 실제 파일 초(outputs[].duration).
  let outSec = 0, inSec = 0;
  if (fourFamily) {
    outSec = num(u?.output_duration); inSec = num(u?.input_duration);
    // usage 는 끝난 뒤에 온다(문서) — 그래서 처음엔 기다린다. 끝난 지 30분이 지나도 없으면 실제 파일 초로(서버 확인이 그때 다시 물어 보고).
    if (!outSec && updated && Date.now() - updated > KL_USAGE_WAIT_MS) { outSec = num(vid?.duration) || (req?.dur && req.dur > 0 ? req.dur : 0); inSec = req?.inSec || 0; }
  }
  else { outSec = req?.dur && req.dur > 0 ? req.dur : num(vid?.duration); inSec = req?.inSec || 0; }
  if (out.status === 'succeeded' && outSec > 0) {
    out.hw = { model, resolution: req?.res || '', ratio: req?.ratio || '', inSec, outSec, endAt: updated || 0,
      sound: req?.audio || (fourFamily ? 'native' : 'off'), ...(fourFamily ? { dr: req?.dr || 'sdr' } : {}) } as KlUsage;
  }
  if (u) out.usage = { output_duration: num(u.output_duration), input_duration: num(u.input_duration) };
  return out;
}
