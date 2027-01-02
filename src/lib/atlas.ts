// Atlas Cloud(올인원 API) 길 — 개인판에서 '보내는 길' 을 Atlas Cloud 로 고르면 영상 요청이 여기로 간다(26.12.9~).
//
// 화면 · 서버가 같이 읽는다 — React · 스토어를 들이지 말 것(server.ts 번들에 화면이 딸려 간다).
//
// 근거(2026-12-09 확인, 저장소 tests/harness/atlas/schemas.json 에 원본 스키마):
//   · 모델 페이지 https://www.atlascloud.ai/models/<id> 에 묻힌 OpenAPI Input 스키마 — 요청 칸 · 값 범위의 원본.
//   · 문서 /docs/en/predictions · /docs/en/errors · /docs/en/data-retention · /docs/billing/refunds.
//   · MAGI-2 프롬프트: Sand AI 공식 가이드(sand.ai/resource/magi-2-prompt-guide) · 원본 API 예시(sandbase) — @Image1 · @Video1 · @Audio1.
//   · MiniMax H3(26.12.14 받음): minimax/h3/* · minimax/h3-fast/* 모델 페이지 스키마(같은 schemas.json). 아래 ATLAS_MM 주석.
//   · Muse Video 2(27.1.2 받음): meta/muse-video-2/* 스키마 · 설명(같은 schemas.json). 아래 ATLAS_MUSE 주석.
//
// 흐름: POST https://api.atlascloud.ai/api/v1/model/generateVideo { model: '<회사>/<모델>/<작업>', ...칸 }
//       → { code:200, data:{ id, status } }  (문서 예시는 data 로 감싸고, 모델 페이지 스키마는 맨 위 — 둘 다 읽는다)
//       GET /api/v1/model/prediction/{id} → status created · queued · processing · completed · failed · timeout · unknown, outputs[] (결과 URL)
// 실패(시간 초과 포함)는 청구하지 않는다(/docs/billing/refunds). 결과 파일은 기본 14일(/docs/en/data-retention). 취소 API 는 없다.
//
import { mmPromptText, MM_TEXT_MAX, MM_CAPS } from './minimax';
import { swapTags, hwPromptText } from './prompt-tags';
import { mtPayload, mtPromptText } from './meta';

// 앱 카드의 작업 번호는 'atlas-<예측 id>' 다 — 이 접두어 하나로 조회 · 본편이 Atlas 로 간다(토글을 나중에 바꿔도 그 카드는 Atlas 에 묻는다).

export const ATLAS_ID_PREFIX = 'atlas-';
export const isAtlasTaskId = (id?: string | null): boolean => typeof id === 'string' && id.startsWith(ATLAS_ID_PREFIX);
/** Atlas 예측 id 모양 — 문서(/docs/en/predictions)가 적은 범위 전부: 1–128 글자 · 숫자 · 점 · 밑줄 · 콜론 · 하이픈.
 *  ★ 좁게 잡지 말 것 — 만들기가 받아들여진 뒤에 이 검사에서 떨어지면 과금된 작업을 '모름' 으로 닫는다(12/9 검수). */
export const ATLAS_PID_RE = /^[A-Za-z0-9._:-]{1,128}$/;
/** 앱 작업 번호 ↔ 예측 id. 콜론은 Windows 파일 이름(받은 영상 이름)에 못 써서 '~' 로 바꿔 싣고, 조회할 때 되돌린다('~' 는 Atlas id 에 없다). */
export const atlasTaskIdOf = (pid: string): string => ATLAS_ID_PREFIX + pid.replace(/:/g, '~');
export const atlasPidOf = (taskId: string): string => taskId.slice(ATLAS_ID_PREFIX.length).replace(/~/g, ':');

/** 앱 모델 id → Atlas 모델 묶음. 여기 없는 모델(옴니)은 Atlas 로 못 보낸다 — Atlas 모드에서 목록에 안 보인다. */
type Kind = 'seedance' | 'happywan' | 'magi' | 'minimax' | 'muse';
const FAMILY: Record<string, { family: string; kind: Kind; v25?: boolean; draft?: boolean }> = {
  'dreamina-seedance-2-5-260628': { family: 'bytedance/seedance-2.5', kind: 'seedance', v25: true, draft: true },
  'dreamina-seedance-2-5-flash-261115': { family: 'bytedance/seedance-2.5-flash', kind: 'seedance', v25: true },
  'dreamina-seedance-2-0-260128': { family: 'bytedance/seedance-2.0', kind: 'seedance' },
  'dreamina-seedance-2-0-fast-260128': { family: 'bytedance/seedance-2.0-fast', kind: 'seedance' },
  'dreamina-seedance-2-0-mini-260615': { family: 'bytedance/seedance-2.0-mini', kind: 'seedance' },
  'happywan': { family: 'alibaba/happywan', kind: 'happywan' },
  'happywan-prime': { family: 'alibaba/happywan-prime', kind: 'happywan' },
  'magi-2': { family: 'sand-ai/magi-2', kind: 'magi' },
  // MiniMax(26.12.14~) — Highspeed 자리는 Atlas 의 'H3 Fast'(같은 H3 의 빠르고 싼 판 · 480P 만 · 값 $0.0437/초 ≈ 원천 Highspeed 480P $0.04).
  // Atlas 에만 있는 H3 Max($0.38/초 · 즉시) · H3-Developer(자체 호스팅)는 앱 모델이 아니라 넣지 않는다.
  'MiniMax-H3': { family: 'minimax/h3', kind: 'minimax' },
  'MiniMax-H3-Highspeed': { family: 'minimax/h3-fast', kind: 'minimax' },
  // Muse Video 2(Meta, 27.1.2~) — 작업은 글→영상 · 레퍼런스 둘뿐(이어 만들기 · 프레임 작업이 없다).
  'muse-video-2.0': { family: 'meta/muse-video-2', kind: 'muse' },
};

// ── MiniMax 를 Atlas 로(26.12.14~, 모델 페이지 스키마 2026-12-14 — tests/harness/atlas/schemas.json) ───────────────────────────
//   요청 칸: prompt(필수) · resolution(필수 '480P'|'768P'|'2K'|…-esr) · duration(필수 · 숫자 목록) · ratio · prompt_expansion(기본 false, 켜면 $0.117/회 더).
//   첫(+끝) 프레임 = image-to-video 의 image · end_image(끝은 선택) · ratio 는 'adaptive' 하나.
//   레퍼런스 = reference-to-video 의 refers: [{ url, type:'image'|'video'|'audio' }] 1~12개(이미지 9 · 영상 3 · 오디오 3) · 이미지나 영상이 하나는 있어야 함.
//     type 은 빼면 주소 끝 확장자로 짐작한다 — R2 서명 주소는 확장자를 믿을 수 없어 늘 적는다.
//   글→영상 ratio 는 6가지(adaptive 없음) · 레퍼런스는 adaptive + 6가지.
//   generate_audio 칸이 없다 — 소리는 늘 들어간다(페이지: "24fps with audio"). watermark · output_format · return_last_frame 도 없다.
//   H3: 해상도 480P · 768P · 2K(+ 768P 를 키우는 -esr) 중 앱은 원천과 같게 768P · 2K 만(480P 는 원천에서 RunningHub 라 뺀 것과 같은 뜻) · 길이 4~15초.
//   H3 Fast(= Highspeed 자리): 480P 만 · 길이 5~15초 · 레퍼런스 ratio 도 6가지뿐(adaptive 없음 — H3 레퍼런스는 adaptive 있음).
//   프롬프트 글은 원천과 같게(Atlas 가 MiniMax 에 넘긴다) — [Image 1] → reference image 1 · 7000자(MiniMax 문서: 모든 모드).
//   값: H3 768P $0.08/초(원천과 같음) · Fast 480P $0.0437/초. 2K 값은 페이지에 안 보였다(원천 $0.13). 실측 전(잔액 0 키).
// 화면 한도(store MODELS 의 atlasCaps)가 이 표를 읽는다 — 한 곳.
// noAdaptive = 비율 adaptive 를 안 받는 모드(store 의 noAdaptive 와 같은 뜻 — Atlas 길에서는 이 목록이 대신한다).
export const ATLAS_MM: Record<string, { res: Record<string, string>; dur: [number, number]; noAdaptive: string[] }> = {
  'MiniMax-H3': { res: { '768p': '768P', '2k': '2K' }, dur: [4, 15], noAdaptive: ['text_to_video'] },
  'MiniMax-H3-Highspeed': { res: { '480p': '480P' }, dur: [5, 15], noAdaptive: ['text_to_video', 'multimodal_reference'] },
};
const MM_T2V_RATIOS = ['21:9', '16:9', '4:3', '1:1', '3:4', '9:16'];

// ── Muse Video 2 를 Atlas 로(27.1.2~, 스키마 static.atlascloud.ai/model/schema/meta-muse-video-2-*.json · 설명 …/readme/*.md) ──────────────────────
//   요청 칸: prompt(필수 · 10,000자 — 메타 직통은 32,000) · duration 4~30 정수 · aspect_ratio 여섯(adaptive 없음) · 레퍼런스면 reference_images[20] · reference_videos[5] ·
//   reference_audios[5](주소 글자 목록 — 셋 가운데 하나는 꼭). 그 밖의 칸은 없다: 해상도(늘 720p) · 소리(늘 들어감) · 시드 · 앞 영상(previous_video — 이어 만들기) · 첫 · 끝 프레임.
//   편집은 메타 문서대로 레퍼런스 영상 하나 + 글이라 같은 작업으로 간다(메타 직통과 같은 요청). Atlas 설명에는 편집 이야기가 없다 — 진짜 결과는 아직 못 봤다.
//   넣는 영상은 메타와 같이 24fps · 여섯 크기 정확히 · 하나 4초부터 · 합계 30초 — 서버(server.ts mtFitAll)가 보내기 직전에 맞춘다. 편집 비율은 'auto' 로 두고 서버가 맞춘 영상의 비율을 적는다.
//   안 넣은 번호(@Image3)를 불러도 Atlas 는 거절하지 않고 만들어 청구한다(설명 글) → mtPayload 가 보내기 전에 막는다.
//   값: 만든 초 + 넣은 영상의 초(사진 · 소리는 없음). 4초에 2~4분쯤.
export const ATLAS_MUSE = { modes: ['text_to_video', 'multimodal_reference', 'edit_video'], textMax: 10_000 };
/** Atlas 로 가는 Muse 요청인가 — 서버가 넣는 영상을 맞출지 가른다. */
export const isAtlasMuse = (atlasModel: string): boolean => atlasModel.startsWith('meta/muse-video-2/');
export const ATLAS_DRAFT_COMPLETE = 'bytedance/seedance-2.5/draft-complete';

export function atlasHasModel(model: string): boolean { return !!FAMILY[model]; }
/** 프롬프트 태그가 여러 장일 때 띄어 쓰는가(@이름 사진 여러 장) — MAGI-2 는 @Image8 @Image9, HappyWan 은 Image 8 Image 9, MiniMax · Muse 는 원천과 같게 띄운다. 시댄스는 원천과 같게 붙인다. */
export function atlasSpacedTags(model: string): boolean { const k = FAMILY[model]?.kind; return !!k && k !== 'seedance'; }

/** 모드 → Atlas 작업 이름. 그 모델이 그 모드를 Atlas 에서 못 하면 null. */
export function atlasEndpoint(model: string, mode: string): string | null {
  const f = FAMILY[model];
  if (!f) return null;
  if (f.kind === 'muse' && !ATLAS_MUSE.modes.includes(mode)) return null;
  const ep = mode === 'text_to_video' ? 'text-to-video'
    : mode === 'image_to_video_first' || mode === 'image_to_video_first_last' ? 'image-to-video'
    : mode === 'multimodal_reference' ? 'reference-to-video'
    : mode === 'edit_video' ? (f.kind === 'seedance' || f.kind === 'muse' ? 'reference-to-video' : f.kind === 'happywan' ? 'video-edit' : null)
    : mode === 'extend_video' ? (f.kind === 'seedance' ? 'reference-to-video' : f.kind === 'happywan' ? 'video-extend' : null)
    : null;
  return ep ? `${f.family}/${ep}` : null;
}

/** 서버가 받는 모델 id(Atlas 쪽) — 이 목록 밖은 보내지 않는다. */
export function atlasModelAllowed(atlasModel: string): boolean {
  if (atlasModel === ATLAS_DRAFT_COMPLETE) return true;
  return Object.values(FAMILY).some(f => atlasModel.startsWith(f.family + '/')
    && /^(text-to-video|image-to-video|reference-to-video|video-edit|video-extend)$/.test(atlasModel.slice(f.family.length + 1)));
}
/** Atlas 모델 id → 앱 모델 id(카드 · 썸네일 이름). 본편은 2.5. */
export function appModelOfAtlas(atlasModel: string): string {
  if (atlasModel === ATLAS_DRAFT_COMPLETE) return 'dreamina-seedance-2-5-260628';
  // 긴 묶음부터 — 'bytedance/seedance-2.5' 가 'bytedance/seedance-2.5-flash/…' 에 먼저 걸리지 않게
  const hit = Object.entries(FAMILY).sort((a, b) => b[1].family.length - a[1].family.length)
    .find(([, f]) => atlasModel.startsWith(f.family + '/'));
  return hit ? hit[0] : '';
}

const MAGI_RATIOS = ['16:9', '9:16', '21:9', '4:3', '3:4', '1:1'];
const HW_RATIOS = ['21:9', '16:9', '4:3', '1:1', '3:4', '9:16'];

/** 프롬프트 태그 바꾸기. 앱은 [Image N] · [Video N] · [Audio N] · [Start Frame] · [End Frame] 를 쓴다(종류마다 목록 순서 — 원천과 같은 번호). */
export function atlasPromptText(model: string, text: string): string {
  const k = FAMILY[model]?.kind;
  if (k === 'magi') {
    // Sand AI 공식: @Image1 · @Video1 · @Audio1(올린 순서). 첫 · 끝 프레임은 이름 없이 말로.
    return swapTags(text, { ref: (kind, n) => `@${kind}${n}`, start: 'the first frame', end: 'the last frame' });
  }
  // MiniMax 는 원천(MiniMax 직통) 길과 같은 글 — reference image 1 · the first frame(src/lib/minimax.ts mmPromptText 그대로).
  if (k === 'minimax') return mmPromptText(text);
  // Muse 도 원천(메타 직통)과 같은 글 — @Image1(src/lib/meta.ts).
  if (k === 'muse') return mtPromptText(text);
  if (k === 'happywan') {
    // 원천(알리바바 직통) 길과 같은 글 — 같은 모델이 받는다(send-request hwPayload 와 같은 규칙).
    return hwPromptText(text);
  }
  // 시댄스는 원천(BytePlus 직통)과 한 글자도 다르지 않게 — Atlas 가 BytePlus 에 그대로 넘긴다. 같은 글 = 같은 결과.
  return text;
}

export type AtlasSettings = {
  resolution?: string; ratio?: string; duration?: number;
  generate_audio?: boolean; return_last_frame?: boolean; draft?: boolean;
};
type ContentItem = { type?: string; role?: string; text?: string; [k: string]: any };

/**
 * 앱의 BytePlus 모양 요청(content: 0번 글 + 패널 순서 항목 + @이름 사진)을 Atlas 요청으로 바꾼다.
 * 같은 목록에서 바꾸므로 [Image N] 번호와 배열 순서가 어긋나지 않는다(종류마다 센다 — 이미지 · 영상 · 오디오 따로).
 * refTaskType = 원천 길이 보냈을 omni_reference_task_type(refTaskTypeFor) — 2.5 · 2.5 Flash 만 싣는다.
 * videoSecs = 넣은 영상들의 길이(패널에서 잰 값, 모르면 0) — Muse 만 본다. 답의 duration = 앱이 정한 길이(Muse 편집 — 원본에 맞춘 초)라 카드 기록에 남긴다.
 * error = 이 조합은 Atlas 로 못 보낸다(보내지 말고 그 글을 보여 준다).
 */
export function atlasPayload(model: string, mode: string, s: AtlasSettings, content: ContentItem[],
  opt: { outFmt?: string; refTaskType?: string; videoSecs?: number[] } = {}): { body?: Record<string, unknown>; error?: string; duration?: number } {
  const f = FAMILY[model];
  const id = atlasEndpoint(model, mode);
  if (!f || !id) return { error: f ? '이 모드는 Atlas Cloud 로 보낼 수 없어요.' : '이 모델은 Atlas Cloud 에 없어요.' };
  const text = atlasPromptText(model, String(content[0]?.text || ''));
  const items = content.slice(1);
  const urlOf = (c: ContentItem) => String(c?.[c.type as string]?.url || '');
  const images = items.filter(c => c.type === 'image_url');
  const videos = items.filter(c => c.type === 'video_url').map(urlOf);
  const audios = items.filter(c => c.type === 'audio_url').map(urlOf);
  const frameMode = mode === 'image_to_video_first' || mode === 'image_to_video_first_last';
  let first = '', last = '';
  if (frameMode) {
    // 첫 프레임 모드는 role 을 싣지 않는다(send-request content) — 사진 하나가 곧 첫 프레임. 첫+끝은 칸의 역할을 따른다(Start → End 로 줄 세운 뒤).
    images.forEach((c, i) => {
      const isLast = c.role === 'last_frame' || (mode === 'image_to_video_first_last' && c.role !== 'first_frame' && i > 0);
      if (isLast) { if (!last) last = urlOf(c); } else if (!first) first = urlOf(c);
    });
  }
  const refImgs = frameMode ? [] : images.map(urlOf);
  const body: Record<string, unknown> = { model: id };
  const dur = Math.round(Number(s.duration));

  if (f.kind === 'seedance') {
    // 원천(BytePlus 직통) 요청과 같은 값 — 같은 모델이 받는다. 다른 것은 칸 이름뿐(image · reference_images 등).
    if (text) body.prompt = text;
    if (frameMode) {
      if (!first) return { error: '첫 프레임 이미지가 없어요.' };
      body.image = first;
      if (last) body.last_image = last;
    } else if (id.endsWith('/reference-to-video')) {
      if (refImgs.length) body.reference_images = refImgs;
      if (videos.length) body.reference_videos = videos;
      if (audios.length) body.reference_audios = audios;
    }
    body.duration = Number.isFinite(dur) ? dur : 5;
    body.resolution = String(s.resolution || '720p');
    body.ratio = String(s.ratio || 'adaptive');
    body.generate_audio = s.return_last_frame ? false : !!s.generate_audio;   // 원천 길과 같은 규칙(마지막 프레임이면 소리 끔)
    body.watermark = false;
    if (s.return_last_frame) body.return_last_frame = true;
    if (f.v25 && opt.outFmt) body.output_format = opt.outFmt;
    if (f.v25 && id.endsWith('/reference-to-video') && opt.refTaskType) body.omni_reference_task_type = opt.refTaskType;
    if (f.draft && s.draft) body.draft = true;
    return { body };
  }

  if (f.kind === 'happywan') {
    const ratio = s.ratio === 'adaptive' || !HW_RATIOS.includes(String(s.ratio)) ? 'auto' : String(s.ratio);
    if (text) body.prompt = text;
    if (mode === 'edit_video' || mode === 'extend_video') {
      // Atlas 는 편집 · 연장할 영상을 하나(video)만 받는다 — 원천(알리바바 직통)은 여러 개.
      if (videos.length !== 1) return { error: `Atlas Cloud 의 HappyWan ${mode === 'edit_video' ? '편집' : '연장'}은 영상 1개만 받아요(지금 ${videos.length}개).` };
      if (!text) return { error: '프롬프트가 필요해요.' };
      body.video = videos[0];
      if (refImgs.length) body.reference_images = refImgs;
      if (audios.length) body.reference_audios = audios;
      if (mode === 'extend_video') body.duration = Number.isFinite(dur) ? dur : -1;
      else body.duration = -1;
      body.aspect_ratio = 'auto';
    } else {
      if (frameMode) {
        if (!first && !last) return { error: '첫 프레임(또는 끝 프레임) 이미지가 없어요.' };
        if (first) body.image = first;
        if (last) body.last_image = last;
      } else if (mode === 'multimodal_reference') {
        if (!text) return { error: '프롬프트가 필요해요.' };
        if (refImgs.length) body.reference_images = refImgs;
        if (videos.length) body.reference_videos = videos;
        if (audios.length) body.reference_audios = audios;
      } else if (!text) return { error: '프롬프트가 필요해요.' };
      body.duration = Number.isFinite(dur) ? dur : -1;
      body.aspect_ratio = ratio;
    }
    body.resolution = String(s.resolution || '720p').toLowerCase();
    body.generate_audio = !!s.generate_audio;   // HappyWan 은 마지막 프레임과 소리가 따로다(원천 길과 같음)
    body.watermark = false;
    if (s.return_last_frame) body.return_last_frame = true;
    if (opt.outFmt) body.output_format = opt.outFmt;
    return { body };
  }

  if (f.kind === 'minimax') {
    const caps = ATLAS_MM[model];
    if (!text.trim()) return { error: '프롬프트가 비어 있어요.' };
    if (text.length > MM_TEXT_MAX) return { error: `MiniMax 프롬프트는 ${MM_TEXT_MAX.toLocaleString()}자까지예요(지금 ${text.length.toLocaleString()}자).` };
    body.prompt = text;
    if (frameMode) {
      if (videos.length || audios.length) return { error: '프레임 모드에는 사진만 보낼 수 있어요.' };
      if (!first) return { error: '첫 프레임 이미지가 없어요.' };
      if (mode === 'image_to_video_first_last' && !last) return { error: '첫 · 끝 프레임 사진 두 장이 필요해요.' };
      body.image = first;
      if (last && mode === 'image_to_video_first_last') body.end_image = last;
    } else if (mode === 'multimodal_reference') {
      // 패널 순서 그대로(종류마다 번호 — [Image N] 과 같은 규칙). type 은 늘 적는다.
      const refers = items.filter(c => c.type === 'image_url' || c.type === 'video_url' || c.type === 'audio_url')
        .map(c => ({ url: urlOf(c), type: c.type === 'image_url' ? 'image' : c.type === 'video_url' ? 'video' : 'audio' }));
      if (!refers.length) return { error: '레퍼런스 모드인데 레퍼런스가 없어요 — 넣거나 글→영상으로 바꿔 주세요.' };
      if (!refImgs.length && !videos.length) return { error: 'MiniMax 는 오디오만으로는 못 만들어요 — 이미지나 영상을 함께 넣어 주세요.' };
      if (refImgs.length > MM_CAPS.image || videos.length > MM_CAPS.video || audios.length > MM_CAPS.audio || refers.length > MM_CAPS.total) {
        return { error: `MiniMax 레퍼런스는 이미지 ${MM_CAPS.image} · 영상 ${MM_CAPS.video} · 오디오 ${MM_CAPS.audio}, 모두 ${MM_CAPS.total}개까지예요(지금 ${refImgs.length} · ${videos.length} · ${audios.length}).` };
      }
      if (refers.some(r => !r.url)) return { error: '레퍼런스 주소를 만들지 못했어요(R2).' };
      body.refers = refers;
    } else if (items.length) return { error: '글→영상에는 레퍼런스를 보낼 수 없어요 — 레퍼런스 칸을 비우거나 모드를 바꿔 주세요.' };
    const res = caps.res[String(s.resolution || '').toLowerCase()];
    if (!res) return { error: `Atlas Cloud 의 ${model === 'MiniMax-H3' ? 'MiniMax H3' : 'MiniMax H3 Fast(Highspeed)'} 에 없는 해상도예요(${s.resolution}) — ${Object.keys(caps.res).join(' · ')} 중에서 골라 주세요.` };
    if (!Number.isInteger(dur) || dur < caps.dur[0] || dur > caps.dur[1]) return { error: `Atlas Cloud 의 이 MiniMax 모델은 길이 ${caps.dur[0]}~${caps.dur[1]}초(정수)예요 — 자동(-1)은 없어요.` };
    const ratio = String(s.ratio || '');
    if (frameMode) body.ratio = 'adaptive';
    else if (caps.noAdaptive.includes(mode)) {
      if (!MM_T2V_RATIOS.includes(ratio)) return { error: mode === 'text_to_video' ? '글→영상은 비율을 꼭 골라야 해요(adaptive 안 됨).' : 'Atlas Cloud 의 MiniMax H3 Fast(Highspeed) 레퍼런스는 비율을 꼭 골라야 해요(adaptive 안 됨).' };
      body.ratio = ratio;
    } else body.ratio = ratio === 'adaptive' || MM_T2V_RATIOS.includes(ratio) ? ratio : 'adaptive';
    body.resolution = res;
    body.duration = dur;
    body.prompt_expansion = false;   // 켜면 회당 값이 더 붙고 프롬프트가 바뀐다 — 원천 길에도 없는 칸
    return { body };
  }

  if (f.kind === 'muse') {
    // 개수 · 길이 · 비율 · 안 넣은 번호 검사는 메타 직통과 같은 함수로 — 두 길의 규칙이 갈라지지 않게. 칸 이름만 Atlas 것으로 바꾼다.
    if (text.length > ATLAS_MUSE.textMax) return { error: `Atlas Cloud 의 Muse Video 2 프롬프트는 ${ATLAS_MUSE.textMax.toLocaleString('en-US')}자까지예요(지금 ${text.length.toLocaleString('en-US')}자).` };
    const made = mtPayload({ model, mode, resolution: s.resolution, ratio: s.ratio, duration: s.duration }, content, opt.videoSecs);
    if (!made.body || !made.used) return { error: made.error || 'Muse Video 2 로 보낼 수 없는 조합이에요.' };
    body.prompt = made.body.prompt;
    if (refImgs.length) body.reference_images = refImgs;
    if (videos.length) body.reference_videos = videos;
    if (audios.length) body.reference_audios = audios;
    body.duration = made.body.duration;
    body.aspect_ratio = made.body.ratio;
    return { body, duration: made.used.duration };
  }

  // MAGI-2 — 1080p 고정 · 소리 늘 포함 · 길이 5~30(자동 없음) · 비율 6가지(첫 프레임이면 그 사진 비율). 프롬프트는 늘 필요.
  if (!text.trim()) return { error: 'MAGI-2 는 프롬프트가 필요해요.' };
  body.prompt = text;
  if (frameMode) {
    if (!first) return { error: '첫 프레임 이미지가 없어요(MAGI-2 는 끝 프레임만으로는 못 만들어요).' };
    body.image = first;
    if (last) body.last_image = last;
  } else if (mode === 'multimodal_reference') {
    if (!refImgs.length && !videos.length && !audios.length) return { error: 'MAGI-2 레퍼런스 모드는 이미지 · 영상 · 오디오 중 하나 이상이 필요해요.' };
    if (refImgs.length) body.reference_images = refImgs;
    if (videos.length) body.reference_videos = videos;
    if (audios.length) body.reference_audios = audios;
  }
  body.duration = Math.max(5, Math.min(30, Number.isFinite(dur) && dur > 0 ? dur : 5));
  if (!frameMode) body.aspect_ratio = MAGI_RATIOS.includes(String(s.ratio)) ? String(s.ratio) : '16:9';
  return { body };
}

/** 2.5 초안 → 본편(Atlas draft-complete). draft_id 는 초안의 예측 id(서버가 초안 결과에 draft_id 가 있으면 그것으로 바꾼다). */
export function atlasDraftCompletePayload(draftTaskId: string, resolution: string, opt: { outFmt?: string; returnLastFrame?: boolean } = {}): Record<string, unknown> {
  const body: Record<string, unknown> = {
    model: ATLAS_DRAFT_COMPLETE,
    draft_id: draftTaskId.startsWith(ATLAS_ID_PREFIX) ? atlasPidOf(draftTaskId) : draftTaskId,
    resolution,
    watermark: false,
  };
  if (opt.outFmt) body.output_format = opt.outFmt;
  if (opt.returnLastFrame) body.return_last_frame = true;
  return body;
}

// ── 응답 ────────────────────────────────────────────────────────────────────────────────
/** 응답이 data 로 감싸였든 맨 위든 예측 객체를 꺼낸다. */
export function atlasPrediction(j: any): any {
  if (j && typeof j === 'object' && j.data && typeof j.data === 'object' && !Array.isArray(j.data)) return j.data;
  return j && typeof j === 'object' ? j : {};
}
const VIDEO_EXT = /\.(mp4|mov|m4v|webm)$/i;
const IMAGE_EXT = /\.(jpe?g|png|webp)$/i;
const pathOf = (u: string) => { try { return new URL(u).pathname; } catch { return u.split('?')[0]; } };
const DAY = 24 * 3600_000;
/** 결과 파일이 Atlas 에 남는 기간(문서: 만든 때부터 기본 14일). 카드가 원본 링크를 쓸 수 있는가를 이것으로 가린다(여유 하루). */
export const ATLAS_MEDIA_KEEP_MS = 13 * DAY;
/** Atlas 초안을 본편으로 만들 수 있는 기간(draft-complete 문서: 7일 안). */
export const ATLAS_DRAFT_DAYS = 7;

/**
 * Atlas 예측 → 앱(BytePlus) 모양: status 소문자(queued · running · succeeded · failed · expired) · content.video_url · error{code,message}.
 * 모르는 상태는 running — 끝난 것으로 잘못 닫으면 과금된 영상을 버린다(HappyWan 길과 같은 원칙).
 * madeAt = 이 PC 가 보낸 때(모르면 0) — 끝났다는데 결과 주소가 없을 때 '아직' 인지 '만료' 인지 가른다.
 */
export function atlasNormalize(j: any, appTaskId: string, appModel: string, madeAt = 0, now = Date.now()): any {
  const p = atlasPrediction(j);
  const raw = String(p?.status || '').toLowerCase();
  const outputs: string[] = Array.isArray(p?.outputs) ? p.outputs.filter((u: unknown) => typeof u === 'string' && u) : [];
  const video = outputs.find(u => VIDEO_EXT.test(pathOf(u))) || outputs.find(u => !IMAGE_EXT.test(pathOf(u))) || '';
  const lastFrame = outputs.find(u => u !== video && IMAGE_EXT.test(pathOf(u))) || '';
  const createdMs = (() => {
    const c = p?.created_at;
    if (typeof c === 'number') return c > 1e12 ? c : c * 1000;
    const t = Date.parse(String(c || ''));
    return Number.isFinite(t) ? t : 0;
  })();
  const out: any = { id: appTaskId, model: appModel, provider: 'atlas', raw_status: raw };
  if (raw === 'created' || raw === 'queued') out.status = 'queued';
  else if (raw === 'completed' || raw === 'succeeded') {
    if (video) out.status = 'succeeded';
    else {
      // 끝났는데 결과 주소가 비었다 — 막 끝나 아직 안 붙었거나(문서: 상태가 앞설 수 있다) 14일이 지나 지워졌다.
      const age = now - (createdMs || madeAt || now);
      out.status = age > ATLAS_MEDIA_KEEP_MS ? 'expired' : 'running';
      if (out.status === 'expired') out.error = { code: 'MediaExpired', message: 'Atlas 에서 결과 파일 보관 기간(14일)이 지나 영상을 더는 받을 수 없어요.' };
    }
  } else if (raw === 'failed' || raw === 'timeout') {
    out.status = 'failed';
    const e = p?.error;
    const code = p?.error_code ?? (e && typeof e === 'object' ? e.code : undefined);
    const msg = e && typeof e === 'object' ? String(e.message || '') : String(e || '');
    out.error = raw === 'timeout'
      ? { code: 'Timeout', message: msg || 'Atlas 가 기다리다 시간 초과로 닫았어요.' }
      : { code: code !== undefined && code !== null && String(code) !== '0' ? `atlas_${code}` : 'Failed', message: msg || '생성에 실패했어요.' };
    // Atlas 는 실패 · 시간 초과를 청구하지 않는다(/docs/billing/refunds — 잡아 둔 금액을 돌려준다).
    out.charged = 'none';
  } else out.status = 'running';   // processing · unknown · 모르는 값
  if (out.status === 'succeeded') out.content = { video_url: video, ...(lastFrame ? { last_frame_url: lastFrame } : {}) };
  if (typeof p?.draft_id === 'string' && p.draft_id) out.draft_id = p.draft_id;
  if (createdMs) out.created_at = Math.floor(createdMs / 1000);
  return out;
}
