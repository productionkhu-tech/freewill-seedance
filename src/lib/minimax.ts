// ─── MiniMax H3(26.12.12~) — 네 번째 제공처. 요청 몸통 · 응답 바꾸기 · 오류 코드 ───────────────────────────────────────────
// 화면(send-request) · 서버(server.ts) · 시험(tests/harness)이 같이 쓴다 — React · 스토어를 들이지 말 것(atlas.ts 와 같은 까닭).
// 문서(platform.minimax.io, 2026-12-12 · 12/14 읽음). 12/14 진짜 한 편(H3 768P 4초 · 사진 1장) — 확인한 것은 '실측' 으로 적었다. 나머지 '미확인' 은 문서 그대로.
//   주소 https://api.minimax.io · 헤더 Authorization: Bearer <키>(GroupId 없음) · 쓴 만큼 내는 키.
//   만들기 POST /v2/video_generation { model, content[], resolution '480P'|'768P'|'2K'(H3 480P 는 앱이 안 보냄 — RunningHub), duration 4~15(정수 · 자동 없음),
//          ratio 'adaptive'(기본)|'21:9'|'16:9'|'4:3'|'1:1'|'3:4'|'9:16', generate_audio(기본 true) } → { task_id }
//          callback_url · response_format 은 보내지 않는다. seed · watermark · return_last_frame · draft · prompt_optimizer · 카메라 칸은 없다.
//   content: text 하나(7000자까지) · image_url / video_url / audio_url { url } + role. url = 공개 주소 · mm_file://{id} · data URI(앱은 R2 서명 주소).
//   모드: 글→영상(비율 꼭 · adaptive 안 됨) · 첫 프레임(first_frame — 비율은 늘 adaptive) · 첫+끝(first_frame · last_frame) ·
//         레퍼런스(reference_image 9 · reference_video 3 · reference_audio 3 · 모두 12개까지 · 비율 기본 adaptive). 프레임과 레퍼런스는 못 섞는다. 편집 · 연장 없음.
//   조회 GET /v2/query/video_generation/{id} → task { id, model, status queued|running|succeeded|failed|cancelled, error{code,message}, created_at, updated_at,
//        content.url(문서는 '시간 제한 · 다시 물으면 새 주소' — 실측은 쿼리 없는 맨 주소 · 다시 물어도 같음), resolution, duration, ratio,
//        usage{ total_seconds, input_seconds, output_seconds, input_image_count, total_tokens, prompt_tokens, completion_tokens }(실측) } · 7일 지나면 'invalid task_id'.
//   실측(12/14): 작업 번호 숫자 15자리 · 768P 16:9 = 1344×768 H.264 24fps + AAC 32kHz · 4초를 골라도 4.458초(과금 4초) · 4초 한 편 178초 · R2 서명 주소 받아 감.
//   취소 DELETE /v2/video_generation/{id} — queued 만(무료). running 은 오류. succeeded · failed 에 부르면 기록을 지운다(부르지 않는다).
//   오류 모양 { type:'error', error:{ type, message:'… (코드)', http_code }, request_id } — 기본 코드는 메시지 끝 괄호.
// 미확인: 프롬프트에서 'reference image N' 의 N 을 종류마다 세는지 · 전체 순서로 세는지(종류마다로 둔다 — 앱의 [Image N] 과 같은 규칙. 사진 1장은 실측으로 먹음) ·
//   조회 응답이 { task:{…} } 로 감싸 오는지 맨 위인지(둘 다 읽는다) · 시각 모양(초 · 밀리초 · ISO 모두 읽는다) · 주소가 언제 죽는지 ·
//   실패 · 검수에 걸린 작업이 과금되는지(문서에 없다 — '과금 없음' 이라고 말하지 않는다) · 2K 의 화소 · 코덱.

export const MM_MODELS = ['MiniMax-H3', 'MiniMax-H3-Highspeed'] as const;
export const MM_MODEL_RE = /^MiniMax-H3(-Highspeed)?$/;
// 작업 번호 모양은 문서에 예시가 없다 — 경로에 넣어도 되는 글자만 넓게 받는다.
export const MM_TASK_RE = /^[A-Za-z0-9_.-]{4,96}$/;
// 앱 해상도(소문자) → API 값. 모델마다 받는 것(서버 · 가짜 서버가 같이 본다).
export const MM_RES: Record<string, string> = { '480p': '480P', '768p': '768P', '2k': '2K' };
// H3 480P 는 API 가 받지만 RunningHub(다른 회사)가 돌린다 — 앱은 보내지 않는다(사용자 26.12.14). 가짜 서버 규칙(fakes/minimax-rules.mjs)은 API 그대로 둔다.
export const MM_RES_OF: Record<string, string[]> = { 'MiniMax-H3': ['768P', '2K'], 'MiniMax-H3-Highspeed': ['480P', '768P'] };
export const MM_RATIOS = ['adaptive', '21:9', '16:9', '4:3', '1:1', '3:4', '9:16'];
export const MM_DUR: [number, number] = [4, 15];
export const MM_TEXT_MAX = 7000;
export const MM_CAPS = { image: 9, video: 3, audio: 3, total: 12 };
// 작업 기록은 7일 — 그 뒤엔 결과 주소를 새로 받을 수 없다.
export const MM_KEEP_MS = 7 * 24 * 3600_000;
// 결과 주소 호스트 — 실측(12/14)은 video-product.cdn.minimax.io. hailuoai 는 문서 예시. 받기(다운로드) 허용은 이 둘만 점 경계 없이 정확히.
export const MM_RESULT_HOSTS = ['cdn.hailuoai.com', 'video-product.cdn.minimax.io'];
export const mmResultHostOk = (h: string) => MM_RESULT_HOSTS.includes(String(h || '').toLowerCase());

/** 앱 프롬프트의 [Image N] · [Video N] · [Audio N] → 'reference image N' 처럼(문서 예시 글). 첫 · 끝 프레임 칸 이름은 말로. */
export function mmPromptText(text: string): string {
  return String(text || '')
    .replace(/\[(Image|Video|Audio) (\d+)\]/g, (_m, k: string, n: string) => `reference ${k.toLowerCase()} ${n}`)
    .replace(/\[Start Frame\]/g, 'the first frame').replace(/\[End Frame\]/g, 'the last frame');
}

type Settings = { model: string; mode: string; resolution?: string; ratio?: string; duration?: number; generate_audio?: boolean };
/** 앱이 만든 BytePlus 모양 content(0번은 글, 패널 순서 + @이름 사진) → MiniMax 만들기 몸통. 못 보내는 조합이면 body 없이 error(과금 없음 — 나가지 않는다). */
export function mmPayload(s: Settings, content: any[]): { body?: Record<string, unknown>; error?: string } {
  if (!MM_MODEL_RE.test(String(s.model))) return { error: `MiniMax 모델이 아니에요(${s.model}).` };
  const text = mmPromptText(String(content?.[0]?.text || ''));
  if (!text.trim()) return { error: '프롬프트가 비어 있어요.' };
  if (text.length > MM_TEXT_MAX) return { error: `MiniMax 프롬프트는 ${MM_TEXT_MAX.toLocaleString()}자까지예요(지금 ${text.length.toLocaleString()}자).` };
  const media = (content || []).slice(1).filter((c: any) => c && (c.type === 'image_url' || c.type === 'video_url' || c.type === 'audio_url'));
  const items: any[] = [{ type: 'text', text }];
  const mode = String(s.mode);
  if (mode === 'text_to_video') {
    if (media.length) return { error: '글→영상에는 레퍼런스를 보낼 수 없어요 — 레퍼런스 칸을 비우거나 모드를 바꿔 주세요.' };
  } else if (mode === 'image_to_video_first' || mode === 'image_to_video_first_last') {
    const imgs = media.filter((c: any) => c.type === 'image_url');
    if (imgs.length !== media.length) return { error: '프레임 모드에는 사진만 보낼 수 있어요.' };
    if (mode === 'image_to_video_first' && imgs.length !== 1) return { error: '첫 프레임 사진은 하나예요.' };
    if (mode === 'image_to_video_first_last' && imgs.length !== 2) return { error: '첫 · 끝 프레임 사진 두 장이 필요해요.' };
    // 첫 프레임 모드는 앱이 role 을 싣지 않는다(사진 하나 = 첫 프레임). 첫+끝은 보내는 사본이 Start → End 로 줄 서 있다(send-request FRAME_RANK).
    imgs.forEach((c: any, i: number) => items.push({ type: 'image_url', image_url: { url: c.image_url?.url },
      role: mode === 'image_to_video_first' ? 'first_frame' : (c.role === 'last_frame' || c.role === 'first_frame' ? c.role : (i === 0 ? 'first_frame' : 'last_frame')) }));
    if (mode === 'image_to_video_first_last' && items[1].role === items[2].role) return { error: '첫 프레임과 끝 프레임을 하나씩 넣어 주세요.' };
  } else if (mode === 'multimodal_reference') {
    const n = { image: 0, video: 0, audio: 0 };
    for (const c of media) {
      const kind = c.type === 'image_url' ? 'image' : c.type === 'video_url' ? 'video' : 'audio';
      n[kind]++;
      items.push({ type: c.type, [c.type]: { url: c[c.type]?.url }, role: `reference_${kind}` });
    }
    if (!media.length) return { error: '레퍼런스 모드인데 레퍼런스가 없어요 — 넣거나 글→영상으로 바꿔 주세요.' };
    if (n.image > MM_CAPS.image || n.video > MM_CAPS.video || n.audio > MM_CAPS.audio || media.length > MM_CAPS.total) {
      return { error: `MiniMax 레퍼런스는 이미지 ${MM_CAPS.image} · 영상 ${MM_CAPS.video} · 오디오 ${MM_CAPS.audio}, 모두 ${MM_CAPS.total}개까지예요(지금 ${n.image} · ${n.video} · ${n.audio}).` };
    }
  } else {
    return { error: 'MiniMax 에는 이 모드(편집 · 연장)가 없어요.' };
  }
  if (items.slice(1).some((c: any) => typeof c?.[c.type]?.url !== 'string' || !c[c.type].url)) return { error: '레퍼런스 주소를 만들지 못했어요(R2).' };
  const res = MM_RES[String(s.resolution || '').toLowerCase()];
  if (!res || !(MM_RES_OF[s.model] || []).includes(res)) return { error: `${s.model} 에 없는 해상도예요(${s.resolution}).` };
  const dur = Number(s.duration);
  if (!Number.isInteger(dur) || dur < MM_DUR[0] || dur > MM_DUR[1]) return { error: `MiniMax 길이는 ${MM_DUR[0]}~${MM_DUR[1]}초(정수)예요 — 자동(-1)은 없어요.` };
  const ratio = String(s.ratio || '');
  if (!MM_RATIOS.includes(ratio)) return { error: `MiniMax 에 없는 비율이에요(${ratio}).` };
  if (mode === 'text_to_video' && ratio === 'adaptive') return { error: '글→영상은 비율을 꼭 골라야 해요(adaptive 안 됨).' };
  return { body: { model: s.model, content: items, resolution: res, duration: dur, ratio, generate_audio: s.generate_audio !== false } };
}

/** MiniMax 오류 몸통 → 기본 코드(4자리 등) · 글 · HTTP. 새 모양(error.message 끝 괄호) · 옛 모양(base_resp.status_code)을 다 읽는다. */
export function mmErrorOf(j: any, httpStatus: number): { code: string; message: string; http: number } | null {
  const e = j && typeof j === 'object' ? j.error : undefined;
  if (e && typeof e === 'object') {
    const message = String(e.message || e.type || '').trim();
    const code = String(e.code ?? '').match(/^\d+$/) ? String(e.code) : (/\((\d{3,5})\)\s*$/.exec(message)?.[1] || '');
    return { code, message, http: Number(e.http_code) || httpStatus };
  }
  const br = j && typeof j === 'object' ? j.base_resp : undefined;
  if (br && typeof br === 'object' && Number(br.status_code)) return { code: String(br.status_code), message: String(br.status_msg || ''), http: httpStatus };
  if (httpStatus >= 400) return { code: '', message: typeof j === 'string' ? j.slice(0, 200) : '', http: httpStatus };
  return null;
}
// 오류 코드 표(platform.minimax.io/docs/api-reference/errorcode, 2026-12-12 — 그 표의 글 그대로):
//   1000 unknown error · 1001 request timeout · 1002 rate limit · 1004 not authorized · 1008 insufficient balance · 1024 internal error ·
//   1026 input content flagged as sensitive · 1027 output content flagged as sensitive · 1039 token limit · 1045 rate limit exceeded(task concurrency) ·
//   1046 prompt rejected by identity policy · 2013 invalid parameters · 2022 model is not exist · 2049 invalid API Key · 2053 insufficient credit ·
//   2061 token plan not support model · 2062 M Plan rate limit reached · 2064 server cluster under high load · 2066 request timed out while processing ·
//   2067 usage limit reached and credit auto consumption is off · 2068 plan tier does not support this model · 2069 model is no longer available.
// 만들기 전에 거절되는 코드(작업이 안 생김 — 과금 없음): 한도 · 키 · 잔액 · 입력 검수 · 동시 한도 · 신원 주장 · 값 틀림 · 모델 없음 · 요금제.
export const MM_REFUSED_CODES = new Set(['1002', '1039', '2062', '1004', '2049', '1008', '2053', '2067', '1026', '1045', '1046', '2013', '2022', '2069', '2061', '2068']);
// 서버 쪽 일시 오류(다시 해 볼 만함) — 만들기에서 나오면 작업이 생겼는지 모른다.
export const MM_RETRY_CODES = new Set(['1000', '1001', '1024', '2064', '2066']);
// 카드 오류 글의 앞말 — 만들기 거절은 'mm_<코드>', 생성 실패(조회의 task.error)는 'mmtask_<코드>'. 과금 문구가 둘이 다르다(translate-error mmErrorText).
export const MM_TASK_ERR = 'mmtask_';
/** 만들기 실패의 과금 판정 — 문서의 거절 코드 · 4xx(408 빼고)만 none, 서버 일시 오류 · 5xx · 408 · 200 인데 번호 없음은 unknown. */
export function mmCreateCharged(httpStatus: number, code: string): 'none' | 'unknown' {
  if (code && MM_REFUSED_CODES.has(code)) return 'none';
  if (code && MM_RETRY_CODES.has(code)) return 'unknown';
  // 1027(결과 검수)은 결과가 있어야 나오는 코드 — 만들기 답에 오면 무엇이 돌았는지 모른다.
  if (code === '1027') return 'unknown';
  return httpStatus >= 400 && httpStatus < 500 && httpStatus !== 408 ? 'none' : 'unknown';
}

const STATUS: Record<string, string> = { queued: 'queued', pending: 'queued', preparing: 'queued', running: 'running', processing: 'running',
  succeeded: 'succeeded', success: 'succeeded', failed: 'failed', fail: 'failed', cancelled: 'failed', canceled: 'failed' };
// 시각 — 초 · 밀리초 · ISO 글자 모두 받는다(모양 미확인). 밀리초로.
export const mmTimeMs = (v: unknown): number => {
  if (typeof v === 'number' && Number.isFinite(v) && v > 0) return v > 1e12 ? v : v * 1000;
  if (typeof v === 'string' && v.trim()) { const n = Number(v); if (Number.isFinite(n) && n > 0) return n > 1e12 ? n : n * 1000; const t = Date.parse(v); return Number.isFinite(t) ? t : 0; }
  return 0;
};
export type MmUsage = { model: string; resolution: string; ratio: string; inSec: number; outSec: number; endAt: number; images?: number };
/** 조회 응답 → BytePlus 모양(status 소문자 · content.video_url · error{code,message}) — 카드 · 폴링 · 보관 · 시트 길이 그대로 탄다.
 *  성공인데 결과 주소가 없으면 running 으로 두고(no_url) 서버가 나이를 보고 정한다. 사용량(나온 초)이 있으면 hw 로(시트 usage_sec). */
export function mmNormalize(j: any, fallbackModel: string): any {
  const t = j && typeof j === 'object' && j.task && typeof j.task === 'object' ? j.task : (j || {});
  const raw = String(t.status || '').toLowerCase();
  // 모르는 상태는 '진행 중' — 끝난 것으로 잘못 닫으면 과금된 영상을 버린다.
  let status = STATUS[raw] || 'running';
  const model = typeof t.model === 'string' && t.model ? t.model : fallbackModel;
  const url = t.content && typeof t.content === 'object' ? (t.content.url || t.content.video_url) : (t.video_url || t.file_url);
  const out: any = { id: String(t.id ?? t.task_id ?? ''), model, status, provider: 'minimax', raw_status: raw };
  if (status === 'succeeded') {
    if (typeof url === 'string' && /^https?:\/\//.test(url)) out.content = { video_url: url };
    else { status = 'running'; out.status = 'running'; out.no_url = true; }
  }
  if (status === 'failed') {
    if (raw === 'cancelled' || raw === 'canceled') {
      out.error = { code: 'Canceled', message: '작업이 취소됐어요(대기 중 취소 — 과금 없음).' };
      out.charged = 'none'; out.canceled = 'task';
    } else {
      const e = t.error && typeof t.error === 'object' ? t.error : {};
      const msg = String(e.message || t.error_message || '생성에 실패했어요.');
      const code = /^\d+$/.test(String(e.code ?? '')) ? String(e.code) : (/\((\d{3,5})\)\s*$/.exec(msg)?.[1] || '');
      // 실패 작업의 과금은 문서에 없다 — charged 를 싣지 않는다(모름). 앞말 mmtask_ 로 '생성 실패' 임을 글에 남긴다(만들기 거절 mm_ 과 과금 문구가 다르다).
      out.error = { code: `${MM_TASK_ERR}${code || 'failed'}`, message: msg };
    }
  }
  const res = String(t.resolution || '').toLowerCase();
  if (res) out.resolution = res;
  const created = mmTimeMs(t.created_at), updated = mmTimeMs(t.updated_at);
  if (created) out.created_at = Math.floor(created / 1000);
  if (updated) out.updated_at = Math.floor(updated / 1000);
  const u = t.usage && typeof t.usage === 'object' ? t.usage : {};
  out.usage = { total_seconds: Number(u.total_seconds) || 0, output_seconds: Number(u.output_seconds) || 0, input_image_count: Number(u.input_image_count) || 0 };
  // 0초 줄이 시트에 영구히 남지 않게 — 나온 초가 있어야 싣는다(없으면 다음 조회가 다시 본다).
  const outSec = Number(u.output_seconds) || Number(t.duration) || 0;
  if (out.status === 'succeeded' && outSec > 0) {
    // 넣은 레퍼런스 영상 초 — 문서 칸은 input_seconds(12/14 확인 · 출력 값으로 과금된다). 예전에 읽던 input_video_seconds 는 문서에 없는 이름이라 늘 0 이었다.
    out.hw = { model, resolution: res, ratio: String(t.ratio || ''), inSec: Number(u.input_seconds ?? u.input_video_seconds) || 0, outSec, endAt: updated || 0,
      ...(Number.isFinite(Number(u.input_image_count)) && u.input_image_count !== undefined ? { images: Number(u.input_image_count) } : {}) } as MmUsage;
  }
  return out;
}
/** 조회 오류가 '그런 작업 없음(7일 지남 · 다른 계정)' 인가. 실측(12/12, 진짜 키 · 없는 번호): HTTP 400 · 2013 · 'invalid params, This task_id does not exist (2013)'.
 *  문서 글('invalid task_id')도 받는다. 같은 2013 이라도 다른 값 오류('invalid params' 만)는 아니다. */
export const mmNotFound = (e: { code: string; message: string } | null): boolean => !!e && /invalid task[_ ]?id|task[_ ]?id does not exist|task not found/i.test(e.message || '');
