// 오류 → 사람 말(한국어). 카드 · 미니 창 · 에이전트가 같이 쓴다(26.11.2301~ ChatArea 에서 옮김). UI · 스토어를 들이지 말 것.

import { PERSONAL } from './edition';
import { brandOf } from './model-access';
import { MM_REFUSED_CODES } from './minimax';
import { KL_REFUSED_CODES } from './kling';
import { flKeyBad } from './flux';
import { mtKeyBad } from './meta';

const ASSET_GONE_RE = /asset\s+asset-[A-Za-z0-9._-]+\s+is\s+not\s+found/i;

// 실사 얼굴 차단 때 쓸 수 있는 길(BytePlus 문서 seedance-portrait-asset-guide, 2026-11-19 — 오류 코드
// InputImageSensitiveContentDetected.PrivacyInformation · InputVideoSensitiveContentDetected.PrivacyInformation, HTTP 400).
// 실존 인물만이 아니다 — GPT 이미지로 만든 실사풍 AI 인물도 막혔다(11/23 실측). 가장 쉬운 길(라이브러리 인증)을 먼저 적는다.
// 실존 인물(배우 본인) 에셋을 만드는 곳 — BytePlus 콘솔 Model Playground › 아래 My assets › Real-human(문서 upload-real-person-portrait-assets 의 링크, 11/24).
export const REAL_HUMAN_URL = 'https://ai.byteplus.com/ark/region:ap-southeast-1/experience/gen_video?model=dreamina-seedance-2-0-260128';
const FACE_WAYS = (personal: boolean) => [
  ...(personal ? [] : ['AI 로 만든 인물 — 레퍼런스 칸이나 어셋 라이브러리 카드의 방패를 눌러 직접 인증할 수도 있어요(한 번 하면 계속).']),
  'BytePlus 에셋 ID — 설정 패널 "URL / Asset ID로 추가" 에 asset-… 를 넣으세요(지금 키의 BytePlus 프로젝트에 등록된 것만).',
  '같은 계정이 30일 안에 만든 원본 — Seedance 영상 · 그 영상의 마지막 프레임 · Seedream 5.0 텍스트→이미지. 받은 그대로여야 해요(캡처 · 편집 · 재압축 안 됨).',
  '실사가 아닌(스타일라이즈) 캐릭터 이미지.',
  `실존 배우 본인 — BytePlus 콘솔 Model Playground › My assets › Real-human 에서 그룹을 만들고 배우가 QR 로 본인 인증 · 업로드한 뒤 그 asset ID 를 넣으세요(${REAL_HUMAN_URL}).`,
];
// 자동 인증을 못 한 이유는 원문 뒤에 이 표로 붙는다(send-request failed).
const NO_CERT = '[자동 인증 못 함]';
/** 실사 얼굴 차단(Seedance 2.0 · 2.5 공통)이면 카드가 나눠 그릴 조각 — 한 줄 설명 · 다음에 할 일(또는 자동 인증을 못 한 이유) · 다른 길 · 원문. 아니면 null. */
export function faceBlock(error: string): { head: string; next: string; ways: string[]; raw: string } | null {
  if (!/real person|PrivacyInformation/.test(error || '')) return null;
  const [raw, why] = error.split(NO_CERT).map((x) => x.trim());
  // 코드에 Image / Video 가 들어 있어 어느 쪽 레퍼런스인지 말해 준다.
  const which = /InputVideo|input video/i.test(raw) ? '레퍼런스 영상' : /InputImage|input image/i.test(raw) ? '레퍼런스 이미지' : '레퍼런스';
  return {
    head: `${which}에 실사 얼굴이 있어 BytePlus 가 막았어요(AI 로 만든 실사풍 인물도 포함 · 과금 없음).`,
    // 이유가 없는 카드 = 자동 인증이 생기기 전(26.11.1802 까지)에 막힌 카드이거나 만드는 도중 실패 — 다시 만들면 자동 인증을 거친다. 개인판에는 자동 인증이 없다.
    next: why ? `자동 인증도 하지 못했어요 — ${why}` : PERSONAL ? '아래 방법 가운데 하나로 넣어 주세요.' : '재생성(✦)하면 앱이 자동으로 인증해서 보내요.',
    ways: FACE_WAYS(PERSONAL), raw,
  };
}

/** BytePlus 응답 몸통 → 카드에 남길 오류 글. 코드가 메시지에 없으면 '코드: 메시지' 로 — 원인(PrivacyInformation 등)은 코드에 있다(26.11.2301~). */
export function byteplusErrorText(data: any): string {
  const e = data?.error;
  if (e && typeof e === 'object' && typeof e.message === 'string' && e.message) {
    return typeof e.code === 'string' && e.code && !e.message.includes(e.code) ? `${e.code}: ${e.message}` : e.message;
  }
  return (typeof data?.msg === 'string' && data.msg) || (typeof e === 'string' && e) || JSON.stringify(data);
}

/** ctx.hasAsset — 그 요청에 BytePlus 에셋(asset://) 레퍼런스가 있었나. 에셋 쪽 오류 문구는 BytePlus 가 정확히 밝히지 않아 이것으로 덧붙인다.
 *  ctx.model — 카드의 모델. 알리바바(HappyWan) 카드는 BytePlus 문구('BytePlus 가 막았어요' · 에셋 인증)를 타지 않고 hwErrorText 로만 읽는다. */
export function translateError(error: string, ctx?: { hasAsset?: boolean; model?: string; atlas?: boolean }): string {
  if (!error) return '알 수 없는 오류가 발생했습니다.';
  // 개인판 서버가 '지금 고른 보내는 길이 아니라서' · '키를 아직 읽는 중이라서' 보내지 않은 것(server.ts personalRouteRefusal) — 글이 곧 안내다. 어느 길 카드든 같다.
  if (/^(route_mismatch|keys_pending): /.test(error)) return error.replace(/^(route_mismatch|keys_pending): /, '');
  // Atlas Cloud 로 보낸 카드(작업 번호 atlas-…, 개인판 26.12.9~)는 모델과 상관없이 Atlas 문구로 — BytePlus · 알리바바 안내가 섞이지 않게.
  if (ctx?.atlas) return atlasErrorText(error);
  if (ctx?.model && brandOf(ctx.model) === 'alibaba') return hwErrorText(error);
  if (ctx?.model && brandOf(ctx.model) === 'minimax') return mmErrorText(error);
  if (ctx?.model && brandOf(ctx.model) === 'kling') return klErrorText(error);
  if (ctx?.model && brandOf(ctx.model) === 'bfl') return flErrorText(error);
  if (ctx?.model && brandOf(ctx.model) === 'meta') return mtErrorText(error);
  // 에셋을 썼는데 '못 받음 · 잘못된 값' 류로 거절되면 흔한 원인을 덧붙인다(정확한 문구는 아직 본 적 없음 — 단정하지 않는다).
  // 좁게: 에셋 · 레퍼런스 주소(…_url) · 리소스를 말하는 오류만 — 비율 · 길이 · 4K 같은 다른 거절에는 붙이지 않는다.
  const assetHint = ctx?.hasAsset && !ASSET_GONE_RE.test(error) && /asset|_url|resource|not found|NotFound|permission|Forbidden|access denied/i.test(error)
    ? '\n\nBytePlus 에셋(asset://)을 넣었다면: ID 가 맞는지 · 에셋이 Active 인지(처리 중 · 실패 · 거절이면 못 씀) · 지금 프로젝트 코드의 BytePlus 프로젝트에 등록된 것인지 확인해 주세요. 에셋은 등록한 프로젝트의 키로만 써져요.'
    : '';
  return translateErrorBase(error) + assetHint;
}

// ── HappyWan(알리바바 Model Studio, 26.12.08~) 오류 ──
// 만들기 거절은 '코드: 메시지'(서버가 알리바바의 code · message 를 그대로 싣는다), 생성 실패는 조회의 output.code · message, 앱이 붙인 것은
// no_happywan_key · TaskNotFound(UNKNOWN — 24시간 지남) · Canceled. 코드 이름은 문서 error-code(12/8)에서: InvalidApiKey 401 · AccessDenied 403 ·
// Arrearage · InvalidParameter · DataInspectionFailed · InvalidFile.* · InvalidURL.* 400 · Throttling.* 429 · InternalError(.Timeout) 500 · ServiceUnavailable 503.
// 알리바바는 실패한 작업을 과금하지 않는다(문서) — 만들기 거절도 작업이 안 생겨 과금이 없다. TaskNotFound 만 모른다.
// ── Atlas Cloud(개인판 26.12.9~) 오류 ──
// 만들기 거절은 서버가 사람 말로 만들어 'atlas_http_<HTTP>: 글' 로 싣는다(server.ts atlasCreateText — 401 · 402 · 403 · 404 · 413 · 429 · 451).
// 생성 실패는 조회의 error · error_code → 'atlas_<코드>: 글'(1039 = 콘텐츠 검수, /docs/en/errors). 시간 초과 'Timeout'. Atlas 는 실패 · 시간 초과를 청구하지 않는다.
export function atlasErrorText(error: string): string {
  const has = (re: RegExp) => re.test(error);
  if (has(/no_atlas_key/)) return 'Atlas Cloud 키가 없어요 — 설정 › 내 키 에서 본인 Atlas Cloud 키를 넣어 주세요.';
  const madeByApp = /^atlas_http_\d+: ([\s\S]+)$/.exec(error);
  if (madeByApp) return madeByApp[1];
  if (has(/atlas_1039|moderat|content (policy|safety)|sensitive|inappropriate/i)) return 'Atlas 콘텐츠 검수에 걸렸어요(청구 없음) — 프롬프트나 레퍼런스(이미지 · 영상 · 오디오)를 바꿔 다시 보내 주세요. 실존 인물 사진은 막힐 수 있어요.';
  if (has(/^Timeout\b/)) return 'Atlas 가 시간 안에 끝내지 못해 닫았어요(청구 없음) — 다시 보내 주세요.';
  if (has(/^(MediaExpired|TaskNotFound): /)) return error.replace(/^\w+: /, '');
  if (has(/Failed to fetch|NetworkError/)) return '네트워크 오류: 인터넷 연결을 확인해 주세요.';
  const failed = /^(atlas_\d+|Failed): ([\s\S]*)$/.exec(error);
  if (failed) return `Atlas Cloud 에서 생성에 실패했어요(청구 없음).${failed[2] ? `\n(Atlas: ${failed[2]})` : ''}`;
  return /^[A-Za-z][\w.]*(: |$)/.test(error) ? `Atlas Cloud 오류: ${error}` : error;
}

// 26.12.12 — 알리바바 오류 표 전체(alibabacloud.com/help/en/model-studio/error-code, 12/11 판)와 한 줄씩 맞췄다. 시험: tests/harness/errors/happywan.ts.
//   · 이름에 data_inspection 이 붙어도 throttling. · timeout. · internal_error. 는 검열이 아니다(한도 · 검사 시간 초과 · 검사 서버 오류) — 검열보다 먼저 거른다.
//   · 사람 말 뒤에 원래 글(코드: 메시지)을 붙여, 어떤 규격 · 어떤 까닭에 걸렸는지 잃지 않게 한다(파일 · 값 · 서버 오류).
//   · 모르는 코드는 원래 글 그대로 보여 준다(숨기지 않는다).
const hwAdmin = () => PERSONAL ? '알리바바 Model Studio 콘솔에서 확인해 주세요.' : '관리자에게 알려 주세요.';
export function hwErrorText(error: string): string {
  const has = (re: RegExp) => re.test(error);
  const raw = `\n(알리바바: ${error.length > 300 ? error.slice(0, 300) + '…' : error})`;
  if (has(/no_happywan_key/)) return PERSONAL ? 'HappyWan 키가 없어요 — 설정 › 내 키 에서 본인 알리바바 키를 넣어 주세요.' : '이 팀에는 HappyWan 키가 아직 없어요 — 관리자에게 알려 주세요.';
  if (has(/TaskNotFound/)) return '알리바바에서 이 작업을 더는 찾을 수 없어요 — 작업 기록은 24시간만 남아요.\n그 안에 끝났다면 과금됐을 수 있어요(청구서로 확인).';
  if (has(/^Canceled\b/)) return '작업이 취소됐어요(과금 없음).';
  // 키 · 워크스페이스
  if (has(/InvalidApiKey|invalid_api_key|invalid access token|^http_401\b/i)) return PERSONAL ? 'HappyWan 키가 거부됐어요(과금 없음) — 설정 › 내 키 에서 키와 워크스페이스 주소를 다시 넣어 주세요.' : 'HappyWan 키가 거부됐어요(과금 없음). 앱이 새 키를 받아 오고 있어요 — 잠시 뒤 다시 보내고, 그래도 같으면 관리자에게 알려 주세요.';
  if (has(/NOT AUTHORIZED|WorkSpaceNotFound|Workspace\.AccessDenied/i)) return (PERSONAL ? '이 키로 그 워크스페이스에 들어갈 수 없어요(과금 없음) — 설정 › 내 키 에서 워크스페이스 주소(지역)와 키가 짝이 맞는지 확인해 주세요.' : '이 팀 키로 알리바바 워크스페이스에 들어갈 수 없어요(과금 없음) — 관리자에게 알려 주세요.') + raw;
  // 돈 · 구매 · 예산
  if (has(/Arrearage|overdue|good standing|OUT_OF_SERVICE/i)) return `알리바바 계정의 잔액 · 결제 문제로 거절됐어요(과금 없음) — ${hwAdmin()}`;
  if (has(/BudgetLimitExceeded/)) return `알리바바 계정에 정해 둔 예산을 다 써서 멈췄어요 — ${hwAdmin()}\n(알리바바: 멈추기까지 걸린 사이에 쓴 것은 청구될 수 있어요)`;
  if (has(/AllocationQuota\.FreeTierOnly|CommodityNotPurchased|AccessDenied\.Unpurchased/)) return `알리바바 계정에서 이 모델을 유료로 쓰게 켜져 있지 않아요(무료 한도만 쓰기 · 미구매 · 과금 없음) — ${hwAdmin()}` + raw;
  if (has(/Endpoint\.AccessDenied/)) return `알리바바가 이 모델을 더는 받지 않아요(종료된 모델 · 과금 없음) — ${hwAdmin()}`;
  if (has(/AccessDenied|access_denied|ModelNotFound|model_not_found/i)) return `이 키로는 이 HappyWan 모델을 쓸 수 없어요(과금 없음) — ${hwAdmin()}` + raw;
  // 저작권 · 검열 — 검열이 아닌 data_inspection(한도 · 시간 초과 · 검사 서버 오류)을 먼저 거른다
  if (has(/IPInfringementSuspect/)) return '알리바바가 지식재산권(저작권 · 캐릭터 · 상표) 침해가 의심된다고 거절했어요(과금 없음) — 프롬프트나 레퍼런스에서 유명 캐릭터 · 브랜드 · 작품을 빼고 다시 보내 주세요.';
  if (has(/Throttling|rate_limit_exceeded|insufficient_quota|LimitRequests|ResourceExhausted|Too many requests|(?<![0-9A-Za-z])429(?![0-9A-Za-z])/i)) return `알리바바 요청 한도에 걸렸어요(과금 없음) — 잠시 뒤 다시 보내 주세요. 계속되면 ${PERSONAL ? '알리바바 콘솔에서 한도를 확인해 주세요.' : '관리자에게 알려 주세요.'}`;
  if (has(/(timeout|internal_error)\.data_inspection/i)) return '알리바바 콘텐츠 검사 단계가 제때 끝나지 못했어요(검사에 걸린 건 아니에요) — 잠시 뒤 다시 보내 주세요.' + raw;
  if (has(/DataInspectionFailed|data_inspection_failed|inappropriate/i)) return '알리바바 콘텐츠 검사에 걸렸어요(과금 없음) — 프롬프트나 레퍼런스(이미지 · 영상 · 오디오)를 바꿔 다시 보내 주세요.';
  if (has(/mutually exclusive/i)) return '첫(끝) 프레임과 레퍼런스는 같이 보낼 수 없어요(과금 없음) — 모드에 맞게 칸을 정리해 주세요.';
  // 파일 — 사람 조건(얼굴 · 몸)은 따로, 나머지 규격 · 받기 실패는 하나로(원래 글이 어느 규격인지 말한다)
  if (has(/InvalidFile\.(NoHuman|BodyProportion|FacePose|FrontBody|FullFace|FaceNotMatch|Content|FullBody|BodyPose|MultiHuman)|InvalidPerson|InvalidImage\.NoHumanFace/)) return '알리바바가 사람(얼굴 · 몸) 조건에 맞지 않는 사진이라고 거절했어요(과금 없음) — 사진을 바꿔 다시 보내 주세요.' + raw;
  if (has(/InvalidFile|InvalidURL|InvalidImage|DownloadFailed|TooLarge|download/i)) return '알리바바가 레퍼런스 파일을 받지 못했거나 규격이 맞지 않아요(과금 없음).\n이미지 240~8000px · 30MB · 영상 mp4/mov 2~45초 · 24~60fps · 변 240~4096px · 200MB · 오디오 wav/mp3 2~45초 · 15MB 인지 확인해 주세요.' + raw;
  if (has(/InternalError\.Timeout/)) return '알리바바가 3시간 안에 끝내지 못해 실패로 닫았어요(과금 없음) — 다시 보내 주세요.';
  if (has(/InvalidParameter|BadRequest|InvalidSchema|InvalidInputLength|invalid_request/)) return `알리바바가 값이 맞지 않는다고 거절했어요(과금 없음):\n${error}`;
  if (has(/InternalError|internal_error|ServiceUnavailable|service_unavailable|SystemError|ModelServiceFailed|ModelUnavailable|ResponseTimeout|RequestTimeOut|cuda_error|Embedding_pipeline_Error|^http_5\d\d\b/i)) return '알리바바 쪽 오류로 실패했어요 — 잠시 뒤 다시 보내 주세요.' + raw;
  if (has(/Failed to fetch|NetworkError/)) return '네트워크 오류: 인터넷 연결을 확인해 주세요.';
  if (has(/^http_4\d\d\b/)) return '알리바바가 요청을 거절했어요(과금 없음).' + raw;
  return /^[A-Za-z][\w.]*(: |$)/.test(error) ? `HappyWan(알리바바) 오류: ${error}` : error;
}

// ── MiniMax(26.12.12~) 오류 — 어느 길로 와도 한국어 한 줄 + 할 일 + (MiniMax 원문 코드 · 글) ──
// 카드 오류 글의 앞말이 길을 말한다(서버 · src/lib/minimax.ts):
//   mm_<코드>: 글      만들기 거절(오류 모양 {type:'error', error:{message:'… (코드)', http_code}} · 옛 base_resp.status_code) — 작업이 안 생겼다.
//   mmtask_<코드>: 글  생성 실패(조회의 task.error.code · message) — 작업은 생겼고 끝이 실패. 과금은 MiniMax 문서에 없다.
//   http_<HTTP>: 글    JSON 이 아닌 답(중간 서버의 502 · 504 HTML 등) · 모양을 모르는 답.
//   앱 코드: no_minimax_key · TaskNotFound(7일 지남 = 'invalid task_id') · MediaExpired · Canceled · mm_url_expired · route_mismatch · keys_pending ·
//   bad_model · powershell_object · too_large · wrong_provider(서버가 한국어 글을 같이 싣는다). 끊김 · 시간 초과 · 화면이 만든 거절은 처음부터 한국어 글이다.
// ★ 과금 문구: '과금 없음' 은 확실할 때만 — 만들기 전 거절 코드(MM_REFUSED_CODES — 작업이 안 생김) · 대기 중 취소. 생성 실패 · 검수 · 서버 일시 오류 · 모르는 코드는
//   '과금 여부는 MiniMax 청구 내역으로 확인'. 모르는 코드도 원문 코드 · 글을 그대로 보인다(뭉뚱그린 '알 수 없는 오류' 로 감추지 않는다).
// 코드 뜻은 MiniMax 오류 코드 표(platform.minimax.io/docs/api-reference/errorcode, 2026-12-12)의 글 — src/lib/minimax.ts 머리 주석에 원문.
type MmKind = 'server' | 'rate' | 'busy' | 'key' | 'money' | 'in' | 'out' | 'identity' | 'param' | 'model' | 'plan';
export const MM_CODE_INFO: Record<string, { kind: MmKind; what: string }> = {
  '1000': { kind: 'server', what: 'MiniMax 쪽 알 수 없는 오류(unknown error)' },
  '1001': { kind: 'server', what: 'MiniMax 쪽 요청 시간 초과' },
  '1024': { kind: 'server', what: 'MiniMax 내부 오류' },
  '2064': { kind: 'server', what: 'MiniMax 서버가 붐벼요(high load)' },
  '2066': { kind: 'server', what: 'MiniMax 가 처리하다 시간이 넘었어요' },
  '1002': { kind: 'rate', what: 'MiniMax 요청 한도(분당 요청 수)에 걸렸어요' },
  '1039': { kind: 'rate', what: 'MiniMax 토큰 한도에 걸렸어요' },
  '2062': { kind: 'rate', what: 'MiniMax 요금제(M Plan) 요청 한도에 걸렸어요' },
  '1045': { kind: 'busy', what: 'MiniMax 동시 작업 한도(계정)에 걸렸어요' },
  '1004': { kind: 'key', what: 'MiniMax 가 키를 받지 않아요(인증 실패)' },
  '2049': { kind: 'key', what: 'MiniMax 가 키를 받지 않아요(잘못된 API 키)' },
  '1008': { kind: 'money', what: 'MiniMax 계정 잔액이 부족해요' },
  '2053': { kind: 'money', what: 'MiniMax 크레딧이 부족해요' },
  '2067': { kind: 'money', what: 'MiniMax 사용 한도에 닿았고 크레딧 자동 사용이 꺼져 있어요' },
  '1026': { kind: 'in', what: '넣은 내용(프롬프트 · 레퍼런스)이 MiniMax 검수에 걸렸어요' },
  '1027': { kind: 'out', what: '만들어진 영상이 MiniMax 검수에 걸렸어요' },
  '1046': { kind: 'identity', what: 'MiniMax 신원 정책에 걸린 프롬프트예요' },
  '2013': { kind: 'param', what: 'MiniMax 가 값이 맞지 않는다고 거절했어요' },
  '2022': { kind: 'model', what: '이 계정에 없는 MiniMax 모델이에요' },
  '2069': { kind: 'model', what: '더는 제공되지 않는 MiniMax 모델이에요' },
  '2061': { kind: 'plan', what: '지금 요금제(토큰 플랜)로는 이 MiniMax 모델을 쓸 수 없어요' },
  '2068': { kind: 'plan', what: '지금 요금제 등급으로는 이 MiniMax 모델을 쓸 수 없어요' },
};
const MM_NEXT = (kind: MmKind, personal: boolean): string => ({
  server: '잠시 뒤 다시 보내 주세요.',
  rate: '잠시 뒤 다시 보내 주세요(한꺼번에 많이 보내지 말 것).',
  busy: '돌던 작업이 끝난 뒤 다시 보내 주세요 — 같은 것을 여러 번 보내지 마세요.',
  key: personal ? '설정 › 내 키 에서 MiniMax 키를 다시 넣어 주세요.' : '앱이 새 키를 받아 오고 있어요 — 잠시 뒤 다시 보내고, 그래도 같으면 관리자에게 알려 주세요.',
  money: personal ? 'MiniMax 콘솔에서 충전 · 요금제를 확인한 뒤 다시 보내 주세요.' : '관리자에게 알려 주세요(MiniMax 충전 · 요금제).',
  in: '프롬프트나 레퍼런스(이미지 · 영상 · 오디오)를 바꿔 다시 보내 주세요. 실존 인물 사진은 막힐 수 있어요.',
  out: '프롬프트나 레퍼런스를 바꿔 다시 만들어 주세요 — 다시 만들면 달라질 수 있어요.',
  identity: '실존 인물 · 특정인이라고 밝히는 표현을 빼고 다시 보내 주세요.',
  param: '해상도 · 길이 · 비율 · 레퍼런스를 확인해 주세요(아래 원문이 어느 값인지 말해요).',
  model: personal ? '다른 모델을 골라 주세요.' : '다른 모델을 골라 주세요 — 계속되면 관리자에게 알려 주세요.',
  plan: personal ? '요금제를 올리거나 다른 모델을 골라 주세요.' : '다른 모델을 골라 주세요 — 관리자에게 알려 주세요(MiniMax 요금제).',
}[kind]);
const MM_BILL_NONE = '만들기 전에 거절 — 과금 없음';
const MM_BILL_ASK = '과금 여부는 MiniMax 청구 내역으로 확인';
export function mmErrorText(error: string, personal: boolean = PERSONAL): string {
  const e = String(error || '').trim();
  if (!e) return 'MiniMax 오류(내용 없음) — 과금 여부는 MiniMax 청구 내역으로 확인해 주세요.';
  // 앱이 붙인 코드
  if (/no_minimax_key/.test(e)) return personal ? 'MiniMax 키가 없어요 — 설정 › 내 키 에서 본인 MiniMax 키를 넣어 주세요(보내지 않아 과금 없음).' : '이 팀에는 MiniMax 키가 아직 없어요 — 관리자에게 알려 주세요(보내지 않아 과금 없음).';
  if (/^TaskNotFound\b/.test(e)) return `MiniMax 에서 이 작업을 더는 찾을 수 없어요 — 작업 기록은 7일만 남아요(또는 키가 다른 계정으로 바뀜). 그 안에 끝났다면 과금됐을 수 있어요(${MM_BILL_ASK}).\n(MiniMax: This task_id does not exist)`;
  if (/^MediaExpired\b/.test(e)) return `${e.replace(/^\w+: /, '')} — 성공한 작업이라 과금됐을 수 있어요(${MM_BILL_ASK}).`;
  if (/^Canceled\b/.test(e)) return '작업이 취소됐어요(대기 중 취소 — 과금 없음).';
  if (/^mm_url_expired\b/.test(e)) return e.replace(/^mm_url_expired: ?/, '') || 'MiniMax 결과 주소가 만료됐고 새 주소를 받지 못했어요.';
  const app = /^(route_mismatch|keys_pending|bad_model|powershell_object|too_large|wrong_provider|bad_id|MiniMax\w*): ([\s\S]+)$/.exec(e);
  if (app) return app[2];
  // MiniMax 코드 — 만들기 거절(mm_) · 생성 실패(mmtask_)
  const m = /^(mm_|mmtask_)(\d+|failed): ?([\s\S]*)$/.exec(e);
  if (m) {
    const task = m[1] === 'mmtask_', code = m[2], raw = m[3].trim();
    const info = MM_CODE_INFO[code];
    const rawLine = `\n(MiniMax 코드 ${code === 'failed' ? '없음' : code}${raw ? `: ${raw}` : ''})`;
    const bill = task ? `생성은 시작됐다가 실패 — ${MM_BILL_ASK}` : MM_REFUSED_CODES.has(code) ? MM_BILL_NONE : `작업이 생겼는지 몰라요 — ${MM_BILL_ASK}`;
    if (!info) return `MiniMax 가 ${task ? '생성에 실패했어요' : '요청을 받지 않았어요'}(모르는 코드 ${code === 'failed' ? '없음' : code}) — ${bill}.${rawLine}`;
    return `${info.what} — ${bill}.\n${MM_NEXT(info.kind, personal)}${rawLine}`;
  }
  // JSON 이 아닌 답 · 모양을 모르는 답(중간 서버의 502 · 504 HTML 등)
  const h = /^http_(\d{3}): ?([\s\S]*)$/.exec(e);
  if (h) {
    const s = Number(h[1]), raw = h[2].trim();
    const sure = s >= 400 && s < 500 && s !== 408;
    const head = s === 200 ? 'MiniMax 가 작업 번호 없이 답했어요' : `MiniMax(또는 가운데 서버)가 HTTP ${s} 로 답했어요${s >= 500 ? ' — 잠시 뒤 다시 보내 주세요' : ''}`;
    return `${head} — ${sure ? '만들기 전에 거절 — 과금 없음' : `작업이 생겼는지 몰라요(${MM_BILL_ASK} · 바로 다시 보내지 말 것)`}.${raw ? `\n(원문: ${raw.slice(0, 300)})` : ''}`;
  }
  if (/Failed to fetch|NetworkError/.test(e)) return '네트워크 오류: 이 PC 의 앱 서버에 닿지 않았어요 — 앱 · 인터넷을 확인해 주세요. 다시 보내기 전에 카드 · 청구 내역을 확인해 주세요.';
  // 그 밖에 영문 코드 모양 — 원문을 그대로 보인다
  if (/^[A-Za-z][\w.]*(: |$)/.test(e)) return `MiniMax 오류(모르는 모양) — ${MM_BILL_ASK}.\n(원문: ${e.slice(0, 300)})`;
  return e;   // 서버 · 화면이 만든 한국어 글(끊김 · 시간 초과 · 보내기 전 거절)은 그대로
}

// ── Kling(26.12.15~) 오류 — MiniMax 와 같은 짜임: 한국어 한 줄 + 할 일 + (Kling 원문 코드 · 글) ──
// 카드 오류 글의 앞말(서버 · src/lib/kling.ts):
//   kl_<코드>: 글       만들기 · 조회 거절({code, message, request_id} + HTTP) — 만들기 거절이면 작업이 안 생겼다.
//   kltask_failed: 글   생성 실패(조회의 status 'failed' · message) — 작업은 생겼고 끝이 실패. 과금은 Kling 문서에 없다.
//   http_<HTTP>: 글     JSON 이 아닌 답 · 모양을 모르는 답.
//   앱 코드: no_kling_key · TaskNotFound(30일 지남) · MediaExpired · kl_url_expired · KlingNoCancel · bad_kind · bad_model …(서버가 한국어 글을 같이 싣는다).
// ★ '과금 없음' 은 만들기 전 거절 코드(KL_REFUSED_CODES)일 때만. 생성 실패 · 서버 오류(5000~5002) · 모르는 코드는 '과금 여부는 Kling 차감 내역으로 확인'.
// 코드 뜻은 Kling 오류 코드 표(kling.ai/document-api › 오류 코드, 2026-12-15).
type KlKindE = 'server' | 'rate' | 'busy' | 'key' | 'money' | 'perm' | 'param' | 'model' | 'policy' | 'ip';
export const KL_CODE_INFO: Record<string, { kind: KlKindE; what: string }> = {
  '1000': { kind: 'key', what: 'Kling 인증에 실패했어요' },
  '1001': { kind: 'key', what: 'Kling 에 키가 가지 않았어요(Authorization 비어 있음)' },
  '1002': { kind: 'key', what: 'Kling 이 키를 받지 않아요(옛 AK/SK 이거나 잘못된 키)' },
  '1003': { kind: 'key', what: 'Kling 키가 아직 쓸 수 있는 때가 아니에요' },
  '1004': { kind: 'key', what: 'Kling 키가 만료됐어요' },
  '1100': { kind: 'money', what: 'Kling 계정에 문제가 있어요(계정 예외)' },
  '1101': { kind: 'money', what: 'Kling 계정이 미납 상태예요' },
  // 이 모델을 받는 팩이 아예 없을 때도 이 코드로 본다(팩은 모델 계열마다 따로 — 12/30 3.0 팩 충전 전에 열었다).
  '1102': { kind: 'money', what: '지금 쓸 수 있는 Kling 리소스 팩이 없어요(아직 충전 전이거나, 다 썼거나, 기간이 끝남)' },
  '1103': { kind: 'perm', what: '이 키로는 이 Kling 기능 · 모델을 쓸 수 없어요(권한 없음)' },
  '1200': { kind: 'param', what: 'Kling 이 요청 값이 맞지 않는다고 거절했어요' },
  '1201': { kind: 'param', what: 'Kling 이 값이 맞지 않는다고 거절했어요' },
  '1202': { kind: 'param', what: 'Kling 이 요청 방식을 받지 않았어요' },
  '1203': { kind: 'model', what: 'Kling 에 없는 모델 · 기능이에요' },
  '1300': { kind: 'policy', what: 'Kling 플랫폼 정책에 걸렸어요' },
  '1301': { kind: 'policy', what: '넣은 내용(프롬프트 · 레퍼런스)이 Kling 콘텐츠 검수에 걸렸어요' },
  '1302': { kind: 'rate', what: 'Kling 요청이 너무 빨라요(속도 제한)' },
  '1303': { kind: 'busy', what: 'Kling 동시 작업 한도(리소스 팩)에 걸렸어요' },
  '1304': { kind: 'ip', what: 'Kling 이 이 PC 의 IP 를 받지 않아요(IP 허용 목록)' },
  '1305': { kind: 'ip', what: 'Kling 이 이 IP 를 막았어요' },
  '5000': { kind: 'server', what: 'Kling 서버 내부 오류' },
  '5001': { kind: 'server', what: 'Kling 서버를 잠시 쓸 수 없어요(점검 · 일시 중단)' },
  '5002': { kind: 'server', what: 'Kling 서버 안에서 시간이 넘었어요' },
};
const KL_NEXT = (kind: KlKindE, personal: boolean): string => ({
  server: '잠시 뒤 다시 보내 주세요 — 바로 여러 번 보내지 마세요(작업이 생겼을 수 있어요).',
  rate: '잠시 뒤 다시 보내 주세요(한꺼번에 많이 보내지 말 것).',
  busy: '돌던 Kling 작업이 끝난 뒤 다시 보내 주세요 — 같은 것을 여러 번 보내지 마세요.',
  key: personal ? '설정 › 내 키 에서 Kling API 키(새 키)를 다시 넣어 주세요.' : '앱이 새 키를 받아 오고 있어요 — 잠시 뒤 다시 보내고, 그래도 같으면 관리자에게 알려 주세요.',
  money: personal ? 'Kling 콘솔에서 리소스 팩 · 결제를 확인한 뒤 다시 보내 주세요.' : '관리자에게 알려 주세요(Kling 리소스 팩 · 결제).',
  perm: personal ? 'Kling 콘솔에서 이 모델이 열려 있는지 확인하거나 다른 모델을 골라 주세요.' : '다른 모델을 골라 주세요 — 관리자에게 알려 주세요(Kling 권한).',
  param: '해상도 · 길이 · 비율 · 레퍼런스 · 소리 설정을 확인해 주세요(아래 원문이 어느 값인지 말해요).',
  model: '다른 모델을 골라 주세요 — 계속되면 관리자에게 알려 주세요.',
  policy: '프롬프트나 레퍼런스(이미지 · 영상)를 바꿔 다시 보내 주세요. 실존 인물 사진은 막힐 수 있어요.',
  ip: personal ? 'Kling 콘솔의 IP 허용 목록을 확인해 주세요.' : '관리자에게 알려 주세요(Kling 키의 IP 설정).',
}[kind]);
const KL_BILL_NONE = '만들기 전에 거절 — 과금 없음';
const KL_BILL_ASK = '과금 여부는 Kling 차감 내역으로 확인';
export function klErrorText(error: string, personal: boolean = PERSONAL): string {
  const e = String(error || '').trim();
  if (!e) return `Kling 오류(내용 없음) — ${KL_BILL_ASK}해 주세요.`;
  if (/no_kling_key/.test(e)) return personal ? 'Kling 키가 없어요 — 설정 › 내 키 에서 본인 Kling API 키를 넣어 주세요(보내지 않아 과금 없음).' : '이 팀에는 Kling 키가 아직 없어요 — 관리자에게 알려 주세요(보내지 않아 과금 없음).';
  if (/^TaskNotFound\b/.test(e)) return `Kling 에서 이 작업을 더는 찾을 수 없어요 — 결과는 30일만 남아요(또는 키가 다른 계정으로 바뀜). 그 안에 끝났다면 과금됐을 수 있어요(${KL_BILL_ASK}).`;
  if (/^MediaExpired\b/.test(e)) return `${e.replace(/^\w+: /, '')} — 성공한 작업이라 과금됐을 수 있어요(${KL_BILL_ASK}).`;
  if (/^kl_url_expired\b/.test(e)) return e.replace(/^kl_url_expired: ?/, '') || 'Kling 결과 주소가 만료됐고 새 주소를 받지 못했어요.';
  const app = /^(route_mismatch|keys_pending|bad_model|bad_kind|powershell_object|too_large|wrong_provider|bad_id|Kling\w*): ([\s\S]+)$/.exec(e);
  if (app) return app[2];
  const m = /^(kl_|kltask_)(\d+|failed): ?([\s\S]*)$/.exec(e);
  if (m) {
    const task = m[1] === 'kltask_', code = m[2], raw = m[3].trim();
    const info = KL_CODE_INFO[code];
    const rawLine = `\n(Kling ${code === 'failed' ? '' : `코드 ${code}`}${raw ? `${code === 'failed' ? '' : ': '}${raw}` : code === 'failed' ? '이유 없음' : ''})`;
    const bill = task ? `생성은 시작됐다가 실패 — ${KL_BILL_ASK}` : KL_REFUSED_CODES.has(code) ? KL_BILL_NONE : `작업이 생겼는지 몰라요 — ${KL_BILL_ASK}`;
    if (task) return `Kling 이 생성에 실패했어요 — ${bill}.\n프롬프트 · 레퍼런스를 바꿔 다시 만들어 주세요(검수에 걸렸을 수 있어요).${rawLine}`;
    if (!info) return `Kling 이 요청을 받지 않았어요(모르는 코드 ${code}) — ${bill}.${rawLine}`;
    return `${info.what} — ${bill}.\n${KL_NEXT(info.kind, personal)}${rawLine}`;
  }
  const h = /^http_(\d{3}): ?([\s\S]*)$/.exec(e);
  if (h) {
    const s = Number(h[1]), raw = h[2].trim();
    const sure = s >= 400 && s < 500 && s !== 408;
    const head = s === 200 ? 'Kling 이 작업 번호 없이 답했어요' : `Kling(또는 가운데 서버)이 HTTP ${s} 로 답했어요${s >= 500 ? ' — 잠시 뒤 다시 보내 주세요' : ''}`;
    return `${head} — ${sure ? KL_BILL_NONE : `작업이 생겼는지 몰라요(${KL_BILL_ASK} · 바로 다시 보내지 말 것)`}.${raw ? `\n(원문: ${raw.slice(0, 300)})` : ''}`;
  }
  if (/Failed to fetch|NetworkError/.test(e)) return '네트워크 오류: 이 PC 의 앱 서버에 닿지 않았어요 — 앱 · 인터넷을 확인해 주세요. 다시 보내기 전에 카드 · 차감 내역을 확인해 주세요.';
  if (/^[A-Za-z][\w.]*(: |$)/.test(e)) return `Kling 오류(모르는 모양) — ${KL_BILL_ASK}.\n(원문: ${e.slice(0, 300)})`;
  return e;
}

// ── FLUX(26.12.25~) 오류 — MiniMax · Kling 과 같은 짜임. BFL 은 오류 코드가 없어 HTTP 번호와 원문 글로 가른다 ──
//   fl_<HTTP>: 글        만들기 · 조회 거절(detail) — 만들기 4xx(408 빼고)면 작업이 안 생겼다.
//   fltask_input_moderated · output_moderated · failed: 글   작업은 생겼고 끝이 실패 — 실패 · 검수에 걸린 작업은 청구하지 않는다(bfl.ai/pricing).
//   앱 코드: no_bfl_key · TaskNotFound · MediaExpired · fl_lost · fl_url_expired · FluxNoCancel · bad_model · bad_request …(서버가 한국어 글을 같이 싣는다).
const FL_BILL_NONE = '만들기 전에 거절 — 과금 없음';
const FL_BILL_ASK = '과금 여부는 BFL 사용 내역으로 확인';
export function flErrorText(error: string, personal: boolean = PERSONAL): string {
  const e = String(error || '').trim();
  if (!e) return `FLUX 오류(내용 없음) — ${FL_BILL_ASK}해 주세요.`;
  if (/no_bfl_key/.test(e)) return personal ? 'FLUX 키가 없어요 — 설정 › 내 키 에서 본인 FLUX(BFL) 키를 넣어 주세요(보내지 않아 과금 없음).' : '이 팀에는 FLUX 키가 아직 없어요 — 관리자에게 알려 주세요(보내지 않아 과금 없음).';
  if (/^TaskNotFound\b/.test(e)) return `FLUX 에서 이 작업을 더는 찾을 수 없어요 — 작업 기록이 지워졌거나 키가 다른 계정으로 바뀌었어요. 그 안에 끝났다면 과금됐을 수 있어요(${FL_BILL_ASK}).`;
  if (/^MediaExpired\b/.test(e)) return `${e.replace(/^\w+: /, '')} — 성공한 작업이라 과금됐을 수 있어요(${FL_BILL_ASK}).`;
  if (/^fl_lost\b/.test(e)) return `FLUX 결과를 받지 못했어요 — FLUX 는 완성된 영상을 30분쯤만 내주는데, 그동안 앱이 꺼져 있었거나 인터넷이 끊겨 있었어요.\n완성됐다면 과금됐을 수 있어요(${FL_BILL_ASK}).`;
  if (/^fl_url_expired\b/.test(e)) return e.replace(/^fl_url_expired: ?/, '') || 'FLUX 결과 주소가 만료됐고 새 주소를 받지 못했어요.';
  const app = /^(route_mismatch|keys_pending|bad_model|bad_request|powershell_object|too_large|wrong_provider|bad_id|Flux\w*): ([\s\S]+)$/.exec(e);
  if (app) return app[2];
  const t = /^fltask_(\w+): ?([\s\S]*)$/.exec(e);
  if (t) {
    const raw = t[2].trim(), rawLine = raw ? `\n(FLUX: ${raw})` : '';
    if (t[1] === 'input_moderated') return `넣은 내용(프롬프트 · 레퍼런스)이 FLUX 검수에 걸렸어요 — 과금 없음.\n프롬프트나 레퍼런스를 바꿔 다시 보내 주세요. 실존 인물 · 미성년자 사진은 막힐 수 있어요.${rawLine}`;
    if (t[1] === 'output_moderated') return `만들어진 영상이 FLUX 검수에 걸렸어요 — 과금 없음.\n프롬프트나 레퍼런스를 바꿔 다시 만들어 주세요 — 다시 만들면 달라질 수 있어요.${rawLine}`;
    return `FLUX 가 생성에 실패했어요 — 실패한 작업은 과금하지 않아요.\n다시 만들어 주세요. 되풀이되면 레퍼런스 영상 · 오디오 수나 길이를 줄여 주세요(한 번에 다룰 수 있는 양을 넘으면 실패해요).${rawLine}`;
  }
  const h = /^fl_(\d{3}): ?([\s\S]*)$/.exec(e);
  if (h) {
    const s = Number(h[1]), raw = h[2].trim(), rawLine = `\n(FLUX HTTP ${s}${raw ? `: ${raw.slice(0, 300)}` : ''})`;
    if (s === 402) return `FLUX 크레딧이 모자라요 — ${FL_BILL_NONE}.\n${personal ? 'BFL 콘솔에서 크레딧을 충전한 뒤 다시 보내 주세요.' : '관리자에게 알려 주세요(BFL 크레딧 충전).'}${rawLine}`;
    if (flKeyBad(s, raw)) return `FLUX 가 이 키를 받지 않아요 — ${FL_BILL_NONE}.\n${personal ? '설정 › 내 키 에서 FLUX 키를 다시 넣어 주세요.' : '앱이 새 키를 받아 오고 있어요 — 잠시 뒤 다시 보내고, 그래도 같으면 관리자에게 알려 주세요.'}${rawLine}`;
    if (s === 429) return `FLUX 동시 작업이 꽉 찼어요 — ${FL_BILL_NONE}.\n돌던 작업이 끝난 뒤 다시 보내 주세요.${rawLine}`;
    if (s === 400 || s === 422) return `FLUX 가 값이 맞지 않는다고 거절했어요 — ${FL_BILL_NONE}.\n해상도 · 길이 · 비율 · 레퍼런스를 확인해 주세요(아래 원문이 어느 값인지 말해요).${rawLine}`;
    if (s >= 400 && s < 500 && s !== 408) return `FLUX 가 요청을 받지 않았어요 — ${FL_BILL_NONE}.${rawLine}`;
    return `${s === 200 ? 'FLUX 가 작업 번호 없이 답했어요' : 'FLUX 서버가 답을 못 했어요'} — 작업이 생겼는지 몰라요(${FL_BILL_ASK} · 바로 다시 보내지 말 것).${rawLine}`;
  }
  if (/Failed to fetch|NetworkError/.test(e)) return '네트워크 오류: 이 PC 의 앱 서버에 닿지 않았어요 — 앱 · 인터넷을 확인해 주세요. 다시 보내기 전에 카드를 확인해 주세요.';
  if (/^[A-Za-z][\w.]*(: |$)/.test(e)) return `FLUX 오류(모르는 모양) — ${FL_BILL_ASK}.\n(원문: ${e.slice(0, 300)})`;
  return e;
}

// ── Muse Video 2(Meta, 26.12.25~) 오류 — FLUX 와 같은 짜임. 메타는 오류 코드를 준다(없으면 HTTP 번호) ──
//   mt_<코드 또는 HTTP>: 글     만들기 · 조회 거절 — 만들기 4xx(408 빼고)면 작업이 안 생겼다.
//   mttask_<코드>: 글           작업은 생겼고 끝이 실패 — 이때 청구하는지는 메타 문서에 없다('과금 없음' 이라고 말하지 않는다).
//   앱 코드: no_meta_key · bad_video · fit_failed · TaskNotFound · mt_url_expired · MetaNoCancel · bad_model · bad_request …(서버가 한국어 글을 같이 싣는다).
const MT_BILL_NONE = '만들기 전에 거절 — 과금 없음';
const MT_BILL_ASK = '과금 여부는 Meta 사용 내역으로 확인';
const MT_POLICY = '프롬프트나 레퍼런스를 바꿔 다시 보내 주세요. 유명인 · 유명 캐릭터 · 실존 인물을 닮은 사진은 막혀요.';
export function mtErrorText(error: string, personal: boolean = PERSONAL): string {
  const e = String(error || '').trim();
  if (!e) return `Muse Video 2 오류(내용 없음) — ${MT_BILL_ASK}해 주세요.`;
  if (/no_meta_key/.test(e)) return personal ? 'Meta 키가 없어요 — 설정 › 내 키 에서 본인 Meta API 키를 넣어 주세요(보내지 않아 과금 없음).' : '이 팀에는 Meta 키가 아직 없어요 — 관리자에게 알려 주세요(보내지 않아 과금 없음).';
  if (/^TaskNotFound\b/.test(e)) return `메타에서 이 작업을 더는 찾을 수 없어요 — 보관 30일이 지났거나 키가 다른 계정으로 바뀌었어요. 그 안에 끝났다면 과금됐을 수 있어요(${MT_BILL_ASK}).`;
  if (/^MediaExpired\b/.test(e)) return `${e.replace(/^\w+: /, '')} — 성공한 작업이라 과금됐을 수 있어요(${MT_BILL_ASK}).`;
  const app = /^(route_mismatch|keys_pending|bad_model|bad_request|bad_video|fit_failed|powershell_object|too_large|wrong_provider|bad_id|mt_url_expired|mt_unavailable|Meta\w*): ([\s\S]+)$/.exec(e);
  if (app) return app[2];
  const t = /^mttask_(\w+): ?([\s\S]*)$/.exec(e);
  if (t) {
    const raw = t[2].trim(), rawLine = raw ? `\n(Meta: ${raw})` : '';
    if (/content_policy|moderat|safety|block/i.test(`${t[1]} ${raw}`)) return `내용이 메타의 검수에 걸려 영상이 나오지 않았어요(${MT_BILL_ASK}).\n${MT_POLICY}${rawLine}`;
    if (t[1] === 'invalid_request') return `메타가 넣은 값으로 만들지 못했어요(${MT_BILL_ASK}).\n레퍼런스 수 · 길이를 줄이거나 프롬프트를 확인해 주세요(아래 원문이 까닭을 말해요).${rawLine}`;
    return `메타가 생성에 실패했어요(${MT_BILL_ASK}).\n다시 만들어 주세요. 되풀이되면 레퍼런스 수나 길이를 줄여 주세요.${rawLine}`;
  }
  const h = /^mt_(\w+): ?([\s\S]*)$/.exec(e);
  if (h) {
    const c = h[1].toLowerCase(), http = /^\d{3}$/.test(c) ? Number(c) : 0, raw = h[2].trim(), rawLine = `\n(Meta ${http ? `HTTP ${http}` : c}${raw ? `: ${raw.slice(0, 300)}` : ''})`;
    if (http === 402 || /billing|insufficient|credit|balance|quota/.test(c)) return `Meta 결제 설정이나 잔액 문제예요 — ${MT_BILL_NONE}.\n${personal ? 'dev.meta.ai 에서 결제 수단을 확인한 뒤 다시 보내 주세요.' : '관리자에게 알려 주세요(Meta 결제 확인).'}${rawLine}`;
    if (mtKeyBad(http) || /api_key|unauthor/.test(c)) return `메타가 이 키를 받지 않아요 — ${MT_BILL_NONE}.\n${personal ? '설정 › 내 키 에서 Meta 키를 다시 넣어 주세요.' : '앱이 새 키를 받아 오고 있어요 — 잠시 뒤 다시 보내고, 그래도 같으면 관리자에게 알려 주세요.'}${rawLine}`;
    if (http === 429 || /rate_limit/.test(c)) return `메타의 분당 요청 한도에 걸렸어요 — ${MT_BILL_NONE}.\n1분쯤 뒤 다시 보내 주세요.${rawLine}`;
    if (/content_policy|moderat|safety/.test(c)) return `넣은 내용(프롬프트 · 레퍼런스)이 메타 검수에 걸렸어요 — ${MT_BILL_NONE}.\n${MT_POLICY}${rawLine}`;
    if (http >= 500 || http === 408 || http === 200 || /server_error|overload|unavailable|internal|timeout/.test(c)) return `${http === 200 ? '메타가 작업 번호 없이 답했어요' : '메타 서버가 답을 못 했어요'} — 작업이 생겼는지 몰라요(${MT_BILL_ASK} · 바로 다시 보내지 말 것).${rawLine}`;
    return `메타가 요청을 받지 않았어요 — ${MT_BILL_NONE}.\n길이 · 비율 · 레퍼런스를 확인해 주세요(아래 원문이 어느 값인지 말해요).${rawLine}`;
  }
  if (/Failed to fetch|NetworkError/.test(e)) return '네트워크 오류: 이 PC 의 앱 서버에 닿지 않았어요 — 앱 · 인터넷을 확인해 주세요. 다시 보내기 전에 카드를 확인해 주세요.';
  if (/^[A-Za-z][\w.]*(: |$)/.test(e)) return `Muse Video 2 오류(모르는 모양) — ${MT_BILL_ASK}.\n(원문: ${e.slice(0, 300)})`;
  return e;
}

function translateErrorBase(error: string): string {
  // Windows runs the packaged exe (start.bat); Mac runs from source (start.command).
  // Naming the wrong one is a dead end for whoever reads it.
  if (error.includes('API Key is required'))
    return `API 키 오류: 서버를 재시작해주세요. (${navigator.platform.startsWith('Mac') ? 'start.command' : 'start.bat'})`;
  if (error.includes('Payload Too Large')) return '파일 크기 초과: 이미지 개당 30MB, 전체 요청 64MB 이하여야 합니다.';
  // Gemini Omni's input filter. Its wording ("sensitive words that violate Google's
  // Prohibited Use policy") sends people hunting for a forbidden word, and that is not
  // what it keys on. Measured 2026-08-28 on one unchanged clip: asking for the
  // OPERATION is refused in any language (연장 · 확장 · 늘려줘 · 뒤에 이어붙여줘 ·
  // extend the video · lengthen · extension), while a scene description passed
  // (강아지가 고개를 돌린다 · 카메라가 천천히 뒤로 빠진다 · Continue.).
  // ★ But that is a tendency, not the rule: a plain scene description was blocked in
  // real use and the SAME sentence then passed against a different source clip. So the
  // filter reads the whole request, video included, and is not reproducible from the
  // text alone. Say both, or the message sends someone to rewrite a prompt that was
  // already fine.
  // Gemini rejects the key itself. The raw string names no cause, and the cause here is
  // almost never a bad key on disk: the server reads NANOBANANA_STUDIO_KEY from the
  // process environment ONCE at launch, and an auto-updated app inherits its environment
  // block from the process it replaced — so a key rotated at any point keeps travelling
  // as the old value through every later update until someone starts the app fresh.
  if (error.includes('API key not valid') || error.includes('API_KEY_INVALID'))
    return 'Gemini API 키가 거부되었습니다.\n앱은 켤 때 환경변수(NANOBANANA_STUDIO_KEY)를 한 번만 읽고, 자동 업데이트는 이전 프로세스의 환경을 그대로 물려받습니다. 키를 바꾼 적이 있다면 앱이 옛 값을 계속 쓰고 있을 수 있습니다.\n→ 작업 관리자에서 앱을 완전히 종료한 뒤 다시 실행해보세요. 그래도 같으면 키가 만료·삭제된 것입니다.';
  if (error.includes('Input blocked') || error.includes('Prohibited Use'))
    return '프롬프트가 Google 정책 필터에 막혔습니다. (생성 전 단계라 과금은 없습니다.)\n"연장 / 늘려줘 / extend" 처럼 작업을 지시하면 거의 항상 막힙니다 — 이어질 장면을 묘사로 적어주세요.\n장면 묘사인데도 막혔다면 필터가 원본 영상까지 함께 본 경우입니다. 같은 문장이 다른 영상에서는 통과하니, 문장을 조금 바꾸거나 다시 시도해보세요.';
  if (error.includes('resource download failed')) return '리소스 다운로드 실패: BytePlus 가 레퍼런스 파일(이미지 · 영상 · 오디오)을 받아 가지 못했어요. 파일을 다시 넣어 주세요.';
  const face = faceBlock(error);
  if (face) return [face.head, face.next, '다른 방법:', ...face.ways.map((w) => `  · ${w}`)].join('\n');
  const sense = senseOf(error);
  if (sense) return senseText(sense);
  // 지워진 에셋(보관함 정리 · 구독 만료)을 보냄 — 실측 문구 "… is not valid: The specified asset asset-… is not found"(11/24). 보통은 보내기가 알아서
  // 다시 등록해 다시 보내 카드에 안 남는다(send-request fixPlan 'gone'). 남았다면 이 PC 에 원본이 없는 칸이다. 예전엔 '잘못된 파라미터' 로 나갔다(12/1).
  if (ASSET_GONE_RE.test(error)) return '레퍼런스에 넣은 에셋이 BytePlus 보관함에서 지워졌어요(오래 안 써서 자동 정리됐거나 구독 만료).\n원본이 이 PC 에 있으면 재생성(✦)할 때 앱이 다시 등록해서 보내요. 원본이 없으면 그 사진 · 영상을 다시 넣어 주세요.';
  if (/rate ?limit|RateLimitExceeded|Too ?Many ?Requests|(?<![0-9A-Za-z])429(?![0-9A-Za-z])/i.test(error)) return 'API 요청 한도 초과: 잠시 후 다시 시도해주세요.';
  if (error.includes('No task ID')) return 'Task ID를 받지 못했습니다. API 응답을 확인해주세요.';
  if (error.includes('1080p is not supported for this account')) return '1080p는 현재 계정에서 사용할 수 없습니다. BytePlus 콘솔에서 1080p 권한을 활성화하거나 480p/720p를 사용해주세요.';
  if (error.includes('4k is not supported for this account')) return '4K는 현재 팀의 API 키에서 사용할 수 없습니다. BytePlus 콘솔에서 4K를 활성화하거나 1080p 이하를 사용해주세요.';
  if (error.includes('not supported for this account')) return `현재 계정에서 사용할 수 없는 옵션입니다: ${error}`;
  // 2.5 re-classifies the task from the PROMPT TEXT, not from the mode we send, and the
  // label varies — "video editing", "video extension", possibly others. Whatever it picks,
  // the output must inherit framing (and sometimes length) from the source clip, so `ratio`
  // has to be `adaptive` and `duration` sometimes -1. Match the family, not one label, and
  // read the required values out of the API's own "Issues:" list so the guidance is exactly
  // what this request needs. (Seen 2026-07-29: editing → ratio+duration, extension → ratio.)
  if (error.includes('identified your task as')) {
    const kind = /identified your task as ([a-z ]+?) based/i.exec(error)?.[1] || '';
    const ko = kind.includes('editing') ? '영상 편집' : kind.includes('extension') ? '영상 연장' : kind || '다른 작업';
    const fixes: string[] = [];
    if (/`ratio` must be `adaptive`/.test(error)) fixes.push('  · Ratio → adaptive');
    if (/`duration` must be -1/.test(error)) fixes.push('  · Duration → Auto');
    const what = fixes.length ? fixes.join('\n') : '  · Ratio → adaptive';
    return `프롬프트가 "${ko}"으로 해석되었습니다.\n이 작업은 비율·길이를 원본 영상에서 그대로 가져가므로 아래를 바꿔주세요.\n${what}\n(레퍼런스로 쓰려던 거라면 프롬프트에서 "원본 영상을 그대로/이어서 사용" 같은 표현을 빼주세요.)`;
  }

  // 초안 → 본편 거절. 만료된 초안의 정확한 문구는 아직 본 적이 없다(일부러 만들 수가 없다).
  // 그래서 원인을 단정하지 않고 규칙만 말한다 — 원문은 카드에 그대로 한 줄 더 남는다.
  // 'draft task' 를 말하는 거절만 받는다. 그냥 'draft' 로 잡으면 초안 '생성' 쪽 거절까지
  // 본편 이야기로 둔갑한다. 'not valid' 규칙보다 먼저 와야 한다 — 실측한 본편 거절이 모두
  // 그 문구를 달고 온다 (2026-09-23, 둘 다 동기 400 · 태스크 안 생김):
  //   물려받는 값 재전송 → "generate_audio is not supported for draft_task"
  //   없는 초안 id     → "`content[0].draft_task.id` ... is not valid: the parameter
  //                       'draft_task_id' must be a draft task with status 'succeeded'"
  if (/draft[_ ]?task/i.test(error)) return 'Draft → 본편 요청이 거절되었습니다.\nDraft는 만든 뒤 14일(2026-10-29 오전 9시 전에 만든 Draft는 7일)까지만 본편으로 만들 수 있습니다. 아래 원문을 확인해주세요.';
  // 4k is flagship-only: Fast/Mini reject it at parameter validation, before a task exists.
  if (error.includes('parameter resolution') && error.includes('not valid')) return '이 모델은 선택한 해상도를 지원하지 않습니다. 4K는 Seedance 2.0(플래그십) 전용입니다.';
  // 2.5 에 넣은 4096×2160 영상을 그대로 두고 2.0 으로 바꿔 보냈을 때(붙일 때의 검사를 지나간 것) — 생성 전 거절이라 과금 없음.
  const px = /video pixel count[^.]*less than or equal to (\d+)/i.exec(error);
  if (px) return `레퍼런스 영상 해상도 초과: 이 모델은 ${Number(px[1]) >= 8847360 ? '4096x2160' : '3840x2160'} 상당까지 받아요.${Number(px[1]) < 8847360 ? ' Seedance 2.5 는 4096x2160 까지예요.' : ''}`;
  if (error.includes('not valid')) return `잘못된 파라미터: ${error}`;
  if (error.includes('timeout') || error.includes('ETIMEDOUT')) return '요청 시간 초과: 네트워크 연결을 확인해주세요.';
  if (error.includes('Failed to fetch') || error.includes('NetworkError')) return '네트워크 오류: 인터넷 연결을 확인해주세요.';
  return error;
}

// ── BytePlus 콘텐츠 검사 거절(문서 error-codes, 12/1 다시 읽음) — 코드 이름이 '어디가 · 왜' 를 다 말한다 ──
//   Input{Text,Image,Video,Audio}SensitiveContentDetected  = 넣은 것(프롬프트 · 레퍼런스)이 걸림
//   Output{Text,Image,Video,Audio}SensitiveContentDetected = 다 만든 결과가 걸림
//   꼬리 .PolicyViolation = 저작권 / .PrivacyInformation = 실사 얼굴(입력 이미지 · 영상만 — 위 faceBlock) / 꼬리 없음 = 그 밖의 민감한 내용
//   앞이 없는 SensitiveContentDetected = 프롬프트 글
// 예전엔 하나로 묶어 결과 쪽 · 글 쪽 · 소리까지 '레퍼런스 이미지 또는 프롬프트' 나 얼굴 · 배우 인증 문구로 나갔다(12/1 사용자 "오디오 오류인데
// 왜 이렇게 뜨냐 · 다른 오류들도 저렇게 뜨는 거 아니지"). 코드가 빠지고 영어 문장만 와도 같은 뜻으로 읽는다.
type Sense = { side: 'in' | 'out'; kind: 'Text' | 'Image' | 'Video' | 'Audio' | 'Any'; why: 'copyright' | 'sensitive' };
function senseOf(error: string): Sense | null {
  const copyright = /\.PolicyViolation|copyright restriction/i.test(error);
  const m = /(Input|Output)(Text|Image|Video|Audio)SensitiveContentDetected/.exec(error);
  if (m) return { side: m[1] === 'Input' ? 'in' : 'out', kind: m[2] as Sense['kind'], why: copyright ? 'copyright' : 'sensitive' };
  if (!copyright && !/SensitiveContent|sensitive information/i.test(error)) return null;
  const w = /\b(input|output|generated) (text|image|video|audio)\b/i.exec(error);
  if (w) {
    const k = w[2].toLowerCase();
    return { side: w[1].toLowerCase() === 'input' ? 'in' : 'out', kind: (k[0].toUpperCase() + k.slice(1)) as Sense['kind'], why: copyright ? 'copyright' : 'sensitive' };
  }
  return { side: 'in', kind: /SensitiveContentDetected/.test(error) && !copyright ? 'Text' : 'Any', why: copyright ? 'copyright' : 'sensitive' };
}
// 받침에 따라 이/가 — 마지막 한글 글자로 본다('프롬프트(글)' → 글 → 이). '레퍼런스 영상가' · '결과물가' 처럼 나오던 것.
const iga = (w: string) => { const h = [...w].reverse().find((ch) => ch >= '가' && ch <= '힣'); return h && (h.charCodeAt(0) - 0xac00) % 28 ? '이' : '가'; };
function senseText(s: Sense): string {
  const what = s.side === 'in'
    ? { Text: '프롬프트(글)', Image: '레퍼런스 이미지', Video: '레퍼런스 영상', Audio: '레퍼런스 오디오', Any: '넣은 내용' }[s.kind]
    : { Text: '만들어진 글', Image: '만들어진 이미지', Video: '만들어진 영상', Audio: '만들어진 영상의 소리', Any: '만들어진 결과' }[s.kind];
  const again = '다 만든 결과를 보고 막는 거라 같은 요청도 다시 만들면 달라질 수 있어요.';
  // 소리 — 음악 · 노래 · 목소리 이야기다. 얼굴 · 캐릭터 · 배우 본인 인증을 말하면 엉뚱한 데를 고치게 된다.
  if (s.side === 'out' && s.kind === 'Audio') {
    return [s.why === 'copyright'
      ? '만들어진 영상의 소리가 저작권에 걸릴 수 있다고 BytePlus 가 막았어요(PolicyViolation) — 음악 · 노래 · 목소리가 실제 곡이나 유명인 목소리와 비슷하게 나왔다는 뜻이에요.'
      : '만들어진 영상의 소리에 민감한 내용이 있다고 BytePlus 가 막았어요(콘텐츠 정책).',
    s.why === 'copyright' ? '  · 프롬프트에서 곡 제목 · 가수 이름 · 가사 · "○○ 스타일 노래" 같은 말을 빼 주세요.' : '  · 프롬프트의 대사 · 소리에 관한 표현을 바꿔 주세요.',
    '  · 소리가 필요 없으면 설정의 Generate Audio 를 끄고 다시 만들면 돼요.',
    `  · ${again}`].join('\n');
  }
  if (s.why === 'copyright') {
    const head = `저작권 · 유명인 관련으로 막혔어요: ${what}${iga(what)} 저작권(유명 인물 · 유명 캐릭터 · 영화 장면 등)에 걸릴 수 있다고 BytePlus 가 판단했어요(PolicyViolation).`;
    if (s.side === 'out') return `${head}\n프롬프트나 레퍼런스에서 유명 작품 · 캐릭터 · 인물을 떠올리게 하는 부분을 바꿔 다시 만들어 주세요. ${again}`;
    if (s.kind === 'Text') return `${head}\n프롬프트에서 작품 · 캐릭터 · 유명인 이름을 빼거나 바꿔 주세요.`;
    if (s.kind === 'Audio') return `${head}\n다른 소리로 바꿔 주세요 — 실제 곡이나 유명인 목소리는 에셋 인증으로도 풀리지 않아요.`;
    return `${head}\n실사 얼굴 차단(인증 안 된 인물)과 달리 에셋 인증으로 풀리지 않아요 — 다른 소재로 바꿔 주세요. 실제 배우 본인이라면 본인 인증(Real-human) 에셋으로만 쓸 수 있어요.`;
  }
  if (s.side === 'out') return `민감 콘텐츠 감지: ${what}${iga(what)} BytePlus 콘텐츠 정책에 걸려 막혔어요.\n프롬프트나 레퍼런스를 바꿔 다시 만들어 주세요. ${again}`;
  return `민감 콘텐츠 감지: ${what}${iga(what)} BytePlus 콘텐츠 정책에 걸려 막혔어요 — 바꿔서 다시 보내 주세요.`;
}
