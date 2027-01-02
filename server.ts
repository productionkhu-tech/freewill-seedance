import express from 'express';
import dotenv from 'dotenv';
import path from 'path';
import fs from 'fs';
import os from 'os';
import crypto from 'crypto';
import https from 'https';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
// Shared with the client store — see src/lib/model-access.ts for why these two facts
// live outside both files.
import { MODEL_GRANTS, FOUR_K_GRANTS, brandOf } from './src/lib/model-access';
import { AgentInputError, agentText, findPowerShellObject, kindOf, AGENT_LIMITS, POWERSHELL_HINT } from './src/lib/agent-input';
import { PERSONAL_BILLING } from './src/lib/edition';
import { atlasModelAllowed, isAtlasMuse, appModelOfAtlas, atlasNormalize, atlasPrediction, isAtlasTaskId, atlasTaskIdOf, atlasPidOf, ATLAS_PID_RE, ATLAS_DRAFT_COMPLETE } from './src/lib/atlas';
import { MM_MODEL_RE, MM_TASK_RE, MM_KEEP_MS, mmNormalize, mmErrorOf, mmNotFound, mmCreateCharged, mmResultHostOk, type MmUsage } from './src/lib/minimax';
import { KL_MODEL_RE, KL_TASK_RE, KL_KEEP_MS, KL_BASE_DEFAULT, klSoonName, klSoonText, klOpenFrom, klKindOk, klNormalize, klErrorOf, klCreateCharged, klResultHostOk, type KlReq } from './src/lib/kling';
import { FL_MODEL_RE, FL_TASK_RE, FL_BASE_DEFAULT, FL_PATH, FL_KEEP_MS, FL_URL_MS, flHostOk, flPollUrlOk, flSendBody, flNormalize, flHasStatus, flNotFound, flLost, FL_STALE_MS, flFailTrusted, flErrorMessage, flKeyBad, flCreateCharged, type FlReq } from './src/lib/flux';
import { MT_MODEL_RE, MT_TASK_RE, MT_BASE_DEFAULT, MT_PATH, MT_KEEP_MS, MT_SIZE, MT_FPS, MT_IN_MIN_SEC, MT_IN_SUM_SEC, MT_IN_MAX_BYTES, MT_SHAPE_WHY, mtRatioFor, mtSendBody, mtFinish, mtIsJob, mtNormalize, mtContentUrl, mtContentUrlOk, mtErrorMessage, mtErrorCode, mtKeyBad, mtCreateCharged, type MtReq } from './src/lib/meta';
import { stripSettingsBoxes } from './src/lib/settings-box-strip';
import { assetImageProblem, ASSET_SPEC_HEAD_BYTES } from './src/lib/asset-image-spec';
import { normalizeAssetRef } from './src/lib/byteplus-asset';
// 생성 결과물의 장기 보관소. R2(입력 임시 저장)와 역할이 겹치지 않는다 — ncp.ts 참고.
import {
  ensureNcp, initNcpIndex, initNcpQueue, enqueueArchive, drain as drainArchive,
  presignArchived, recoverFromHints, lookupArchived, archiveStats, pendingSource,
  backfillPosters,
  posterDir, localPosterPath, savePosterLocal,
  putPoster, presignPoster, hasPoster,
  presignPreview, previewState, previewUsable, localPreviewPath, previewLookup, markPreviewMissing,
  archiveState, gaveUpSource, requeueGaveUp,
  lastNcpError, resetNcpBackoff,
  initC2paIndex, taskIdForC2pa,
  setSourceRefresher, setSourceAccess,
} from './ncp';
import { extractFrame, probeFit, fitsAsIs, fitVideo } from './transcode';

dotenv.config();

// ── 판(26.10.2005~) ── main.cjs 가 설치본의 package.json 을 보고 정해 둔다(개발 실행은 환경변수 — 격리 시험). 개인판은 회사 것을
// 쓰지 않는다: 시트 보고 · 프로젝트 코드 확인 · 게이트웨이 키 · NCP · 회사 R2. 키는 사용자가 넣은 것(personal-keys.bin)만.
const PERSONAL = process.env.SEEDANCE_EDITION === 'personal';
// 회사 키 · 주소가 이 프로세스에 들어와 있으면 지운다 — main.cjs 가 이미 지우지만, 개발 실행의 .env(dotenv) 처럼 뒤에 들어오는 길이 있다.
if (PERSONAL) {
  for (const k of ['SEEDANCE_API_KEY', 'R2_ENDPOINT', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY', 'R2_BUCKET', 'NANOBANANA_STUDIO_KEY', 'SEEDANCE_GEMINI_KEY',
    'SEEDANCE_TRACKER_URL', 'SEEDANCE_TRACKER_SECRET', 'SEEDANCE_TEAM', 'SEEDANCE_TEAM_LABEL',
    'SEEDANCE_NCP_ACCESS_KEY_ID', 'SEEDANCE_NCP_SECRET_ACCESS_KEY', 'SEEDANCE_NCP_ENDPOINT', 'SEEDANCE_NCP_BUCKET',
    'SEEDANCE_HAPPYWAN_KEY', 'SEEDANCE_HAPPYWAN_BASE', 'SEEDANCE_ATLAS_KEY', 'SEEDANCE_MINIMAX_KEY', 'SEEDANCE_KLING_KEY', 'SEEDANCE_BFL_KEY', 'SEEDANCE_META_KEY']) delete process.env[k];
}

// 키 · 주소는 쓸 때마다 process.env 에서 읽는다(26.10.802~). 설치본은 앱을 켤 때 게이트웨이(electron/gateway.cjs)에서
// 묶음을 받아 process.env 에 올리고, 켠 뒤 새 묶음이 오면 같은 실행 안에서 값이 바뀐다 — 상수로 잡아 두면 그 실행 내내 옛 키를 쓴다.
const apiKey = () => process.env.SEEDANCE_API_KEY || '';
const BP_BASE_DEFAULT = 'https://ark.ap-southeast.bytepluses.com/api/v3';
// 게이트웨이가 준 주소를 믿는 모양 — https, 또는 이 PC 안(http://127.0.0.1:포트 — 격리 시험의 가짜 서버). 그 밖이면 기본값.
// ★ 시험에서 가짜 주소가 기본값으로 떨어지면 진짜 시트 · 진짜 BytePlus 로 나간다 — 127.0.0.1 을 받는 이유.
const trustedUrl = (u: string) => /^https:\/\/[^\s/]+(\/[^\s]*)?$/.test(u) || /^http:\/\/127\.0\.0\.1:\d+(\/[^\s]*)?$/.test(u);
// BytePlus 주소도 게이트웨이 값(SEEDANCE_BP_BASE)으로 옮길 수 있다(리전 이전 등).
const bpTasks = () => {
  const b = (process.env.SEEDANCE_BP_BASE || '').trim().replace(/\/+$/, '');
  return `${trustedUrl(b) ? b : BP_BASE_DEFAULT}/contents/generations/tasks`;
};
// HappyWan(알리바바 Model Studio · 26.12.08~) — 팀별 키(SEEDANCE_HAPPYWAN_KEY)와 워크스페이스 주소(SEEDANCE_HAPPYWAN_BASE)는
// 게이트웨이 묶음으로 온다(Cloudflare 비밀값 PC_SEEDANCE_HAPPYWAN_KEY__<팀> · PC_SEEDANCE_HAPPYWAN_BASE — 게이트웨이 코드는 그대로).
// 주소는 워크스페이스 전용 주소({WorkspaceId}.{지역}.maas.aliyuncs.com) 모양만 믿는다. 개인판은 쓰지 않는다(1차).
const hwKey = () => process.env.SEEDANCE_HAPPYWAN_KEY || '';
const hwBase = () => {
  const b = (process.env.SEEDANCE_HAPPYWAN_BASE || '').trim().replace(/\/+$/, '');
  return /^https:\/\/ws-[a-z0-9]+\.[a-z0-9-]+\.maas\.aliyuncs\.com$/.test(b) || /^http:\/\/127\.0\.0\.1:\d+$/.test(b) ? b : '';
};
// 개인판(26.12.801~)은 회사 키를 켤 때 지우고(위 PERSONAL 지우기 목록 · main.cjs COMPANY_ENV), 사용자가 '내 키' 에 넣은 본인 키만 올린다
// (applyPersonalKeys) — 그래서 판을 가르지 않고 키 · 주소가 있는지만 본다.
const hwReady = () => !!(hwKey() && hwBase());
// MiniMax(26.12.12~, src/lib/minimax.ts) — 회사판은 게이트웨이 묶음(Cloudflare 비밀값 PC_SEEDANCE_MINIMAX_KEY 모든 팀 몫 · PC_SEEDANCE_MINIMAX_KEY__<팀> 팀 몫 —
// 게이트웨이 코드는 그대로), 개인판은 '내 키' 파일(applyPersonalKeys). 주소는 하나뿐 — SEEDANCE_MINIMAX_BASE 는 격리 시험의 가짜 서버(127.0.0.1)만 받는다.
const mmKey = () => process.env.SEEDANCE_MINIMAX_KEY || '';
const MM_BASE_DEFAULT = 'https://api.minimax.io';
const mmBase = () => {
  const b = (process.env.SEEDANCE_MINIMAX_BASE || '').trim().replace(/\/+$/, '');
  return /^http:\/\/127\.0\.0\.1:\d+$/.test(b) ? b : MM_BASE_DEFAULT;
};
const mmReady = () => !!mmKey();
// Kling(26.12.15~, src/lib/kling.ts) — MiniMax 와 같은 규칙: 회사판은 게이트웨이 묶음(PC_SEEDANCE_KLING_KEY · PC_SEEDANCE_KLING_KEY__<팀>), 개인판은 '내 키'.
// 주소는 싱가포르 하나(api-singapore.klingai.com) — SEEDANCE_KLING_BASE 는 격리 시험의 가짜 서버(127.0.0.1)만 받는다.
const klKey = () => process.env.SEEDANCE_KLING_KEY || '';
// 출시 예정 잠금(26.12.17~ — src/lib/kling.ts klOpenFrom): 회사판은 게이트웨이 값 SEEDANCE_KLING_OPEN=1 일 때만 열린다. 요청 때마다 읽는다(묶음은 실행 중에도 새로 온다).
const klOpen = () => klOpenFrom(process.env, PERSONAL);
const klBase = () => {
  const b = (process.env.SEEDANCE_KLING_BASE || '').trim().replace(/\/+$/, '');
  return /^http:\/\/127\.0\.0\.1:\d+$/.test(b) ? b : KL_BASE_DEFAULT;
};
const klReady = () => !!klKey();
// FLUX(BFL, 26.12.25~, src/lib/flux.ts) — MiniMax 와 같은 규칙: 회사판은 게이트웨이 묶음(PC_SEEDANCE_BFL_KEY · PC_SEEDANCE_BFL_KEY__<팀>) · 개인판은 '내 키'(applyPersonalKeys).
// SEEDANCE_BFL_BASE 는 격리 시험의 가짜 서버(127.0.0.1)만 받는다.
const flKey = () => process.env.SEEDANCE_BFL_KEY || '';
const flBase = () => {
  const b = (process.env.SEEDANCE_BFL_BASE || '').trim().replace(/\/+$/, '');
  return /^http:\/\/127\.0\.0\.1:\d+$/.test(b) ? b : FL_BASE_DEFAULT;
};
const flTestBase = () => { const b = flBase(); return b === FL_BASE_DEFAULT ? '' : b; };
const flReady = () => !!flKey();
// Muse Video 2(Meta, 26.12.25~, src/lib/meta.ts) — FLUX 와 같은 규칙: 회사판은 게이트웨이 묶음(PC_SEEDANCE_META_KEY · PC_SEEDANCE_META_KEY__<팀>) · 개인판은 '내 키'(applyPersonalKeys).
// SEEDANCE_META_BASE 는 격리 시험의 가짜 서버(127.0.0.1)만 받는다.
const mtKey = () => process.env.SEEDANCE_META_KEY || '';
const mtBase = () => {
  const b = (process.env.SEEDANCE_META_BASE || '').trim().replace(/\/+$/, '');
  return /^http:\/\/127\.0\.0\.1:\d+$/.test(b) ? b : MT_BASE_DEFAULT;
};
const mtTestBase = () => { const b = mtBase(); return b === MT_BASE_DEFAULT ? '' : b; };
const mtReady = () => !!mtKey();
// Atlas Cloud(개인판 · 26.12.9~, src/lib/atlas.ts) — 본인 키는 '내 키' 파일에서만 올린다(applyPersonalKeys). 주소는 하나뿐이다.
// SEEDANCE_ATLAS_BASE 는 격리 시험의 가짜 서버(이 PC 127.0.0.1)만 받는다 — 키가 다른 곳으로 나가지 않게.
const atlasKey = () => process.env.SEEDANCE_ATLAS_KEY || '';
const ATLAS_BASE_DEFAULT = 'https://api.atlascloud.ai';
const atlasBase = () => {
  const b = (process.env.SEEDANCE_ATLAS_BASE || '').trim().replace(/\/+$/, '');
  return /^http:\/\/127\.0\.0\.1:\d+$/.test(b) ? b : ATLAS_BASE_DEFAULT;
};
// Atlas 가 결과로 준 주소의 호스트(받기 허용 — 12/9 검수). 결과가 atlascloud.ai 가 아닌 CDN 에 있으면 받기(다운로드)가 막혀, 보관본이 없는 개인판에서는
// 14일 뒤 영영 잃는다. 화면이 보낸 주소가 아니라 Atlas 응답에서만 배운다(https 만) — 재시작을 넘게 작은 파일에 둔다.
const ATLAS_HOSTS_FILE = path.join(process.env.MEDIA_CACHE_DIR || path.join(process.cwd(), 'media-cache'), 'atlas-result-hosts.json');
const atlasResultHosts: Set<string> = (() => { try { const a = JSON.parse(fs.readFileSync(ATLAS_HOSTS_FILE, 'utf8')); return new Set(Array.isArray(a) ? a.filter((h: unknown) => typeof h === 'string' && /^[a-z0-9.-]+$/i.test(h)) : []); } catch { return new Set<string>(); } })();
function learnAtlasResultHost(url: unknown) {
  try {
    const u = new URL(String(url || ''));
    if (u.protocol !== 'https:' || !/^[a-z0-9.-]+$/i.test(u.hostname) || atlasResultHosts.has(u.hostname)) return;
    atlasResultHosts.add(u.hostname);
    fs.mkdirSync(path.dirname(ATLAS_HOSTS_FILE), { recursive: true });
    fs.writeFileSync(ATLAS_HOSTS_FILE, JSON.stringify([...atlasResultHosts]));
    console.log(`[Atlas] 결과 호스트 ${u.hostname} — 받기 허용에 더함`);
  } catch { /* 주소가 아니면 넘어간다 */ }
}
// 보내는 길(개인판 '내 키' 의 토글) — 새로 보낼 때 화면이 이 값을 따른다. 서버는 보관 · 알려 주기만(어느 길로 보낼지는 요청 주소가 말한다).
let personalRoute: 'direct' | 'atlas' = 'direct';

// BytePlus · R2 가 '키가 틀렸다' 고 하면 게이트웨이에서 한 번 다시 받아 본다 — 관리자가 Cloudflare 에서 키를 바꾼 직후
// 켜 둔 PC 가 멈추지 않게. 평소엔 켤 때만 받는다(사용자 결정 2026-10-08). 설치본에서만 있다(main.cjs 가 단다) —
// 개발 실행 · 맥 소스 실행에선 없고 false.
async function refreshKeys(reason: string): Promise<boolean> {
  const g = (globalThis as any).__seedanceGateway;
  if (!g || typeof g.refresh !== 'function') return false;
  try { const r = await g.refresh(reason); return !!(r && r.changed); } catch { return false; }
}

// ★ 2.5 Demo — 2026-08-14 종료. 별도 키(SEEDANCE_25_DEMO_KEY) · 별도 엔드포인트 ·
// 별도 계약으로 돌던 레인이었고, 키를 읽는 코드부터 모델 id, 요청 분기,
// /api/capabilities 게이트까지 전부 제거했다. 남은 것은 은퇴한 모델 id 를 정식 2.5 로
// 옮기는 매핑 하나뿐이다(src/lib/model-access.ts). 되살릴 일이 생기면 되돌리지 말고
// 새로 설계할 것 — 반쯤 남은 분기가 제일 위험하다.
const r2Endpoint = () => process.env.R2_ENDPOINT || '';
const r2KeyId = () => process.env.R2_ACCESS_KEY_ID || '';
const r2Secret = () => process.env.R2_SECRET_ACCESS_KEY || '';
const r2Bucket = () => process.env.R2_BUCKET || '';
// 네 값이 다 있나 — 회사판은 없으면 켜지지 않고(아래 startServer), 개인판은 R2 가 선택이라 레퍼런스를 보낼 때만 필요하다.
const r2Ready = () => !!(r2Endpoint() && r2KeyId() && r2Secret() && r2Bucket());

// Credit tracker integration — POSTs token usage to a Google Apps Script endpoint
// when a task succeeds. The team name is derived from the SEEDANCE_API_KEY env var
// each user already has set via their team's .bat file: we hash the configured key
// and look it up against a baked-in SHA-256 map of the 13 official team keys.
//
// Why hashes and not the keys themselves? An EXE installed on one team member's PC
// would otherwise expose every other team's API key in the bundled server.cjs. With
// hashes only, the bundle reveals nothing useful — SHA-256 is one-way.
const TRACKER_URL_DEFAULT = 'https://script.google.com/macros/s/AKfycbyC53V4K-CHJnP86qIbBP0WmXZ4cDD9D3CFVmd8otL4ZThzpQ7RKhnCeIXgDu4y7CFrnQ/exec';
// 게이트웨이가 SEEDANCE_TRACKER_URL 을 주면 그걸 쓴다 — GAS 를 새로 배포해 주소가 바뀌어도 앱을 다시 내지 않는다.
const trackerUrl = () => {
  const u = (process.env.SEEDANCE_TRACKER_URL || '').trim();
  return trustedUrl(u) ? u : TRACKER_URL_DEFAULT;
};
const TEAM_KEY_HASHES: Record<string, string> = {
  '75a2bbd0f6a59fabc34712d4d1b70428156930f0a09f15089af5b7f4beff307a': '1팀',
  '276647adf6ebf0cd833aa34d849d15b3284ed620c32db93db8856042cdc110d8': '2팀',
  '75844d45e148d73c3a0688137b00362c6687c7c27bbad3e5edb8a3ebd93f81fe': '3팀',
  'c50dadbb9122af437fc4055818ed8adfaaedf95798f0e49844f975e637219f8a': '4팀',
  '7f386ec974cddc1275fc958610f8f87d89d2545708cafb2c5e7747c2ac09d236': '5팀',
  '46f44ffe5b2d1250afdc432a290090b458d74ba4660bd5ee056b5fe50e166ae9': '6팀',
  'c1b0d1e162f0581baab701c6f3c42d8c22fe4a66cd677d819e84fbf87b167e26': '7팀',
  '2f44415f419f831b005409e2ad102bce3ec02d67a9ace1b0b9f754143a2b5595': '8팀',
  'a363ada0a1c1d39f02ebd47a8e0364ab0de46e127a643dc305d9de3b1701170b': '9팀',
  'a4eccba638ecf60e0bab44575e0ff433938d3290d913b3ad13b2cc0fceccae17': '10팀',
  'a0f79d7874f2e5aabe1db15fc93acdb80512a30326f2fcb9914ae1ee2e9319bb': 'AFX팀',
  // AFX 를 3분야로 쪼개면서 발급한 키들(2026-09-09). 형식이 다르다 — 기존 13개는 맨
  // UUID 인데 이쪽은 'ark-' 접두어가 붙은 신형이다. 해시로만 대조하므로 형식은 상관없다.
  // 구 AFX 키는 남겨둔다: 그 bat 을 이미 돌려둔 PC 가 있고, 지우면 그 PC 들이 조용히
  // UNKNOWN 으로 넘어간다. 안 쓰기로 한 것과 못 쓰게 만드는 것은 다르다.
  '96c54e01db364d162ae628faaad0f5fc1a1dc8933b0b84defcd63bc910612a82': 'AFX_1팀',
  'be80455a50e2aeb7ecd5cab99a48fc68e2d248530b84ddf766531e2876af850e': 'AFX_2팀',
  'c66699dfb03aad9ec1de1f1d2feb315c379f8ec275bce43627aa26a3a3ba0973': 'AFX_3팀',
  'bd0900883cc308becf0fe4e8d629130acea5a59e26b4667bef6f9a861a0e6bbb': 'TA팀',
  '724cf3b6d22b122d01b371eb8e550ffe4053b5eef4731becd3684f5c72bf4d4d': 'Special팀',
  '0e43bc6b870b1d889724d6abe19cf23bda010114b780efcf0635e94964f1e117': 'AIP팀',
};
// 팀 이름 — 게이트웨이가 준 이름(SEEDANCE_TEAM_LABEL)이 먼저다. 게이트웨이는 출입증에 박힌 팀을 주므로 키를 재발급해도,
// 새 팀 키를 발급해도 앱을 고쳐 다시 내지 않아도 된다(예전엔 새 키 = 재배포 전까지 UNKNOWN). 게이트웨이를 못 거친
// 실행(개발 · 맥 · 처음 켰는데 게이트웨이가 안 닿음)은 예전처럼 키 해시 표로.
function teamName(): string {
  const label = (process.env.SEEDANCE_TEAM_LABEL || '').trim();
  if (label) return label;
  const k = apiKey();
  if (!k) return 'UNKNOWN';
  return TEAM_KEY_HASHES[crypto.createHash('sha256').update(k).digest('hex')] || 'UNKNOWN';
}
const reportedTasks = new Set<string>();

// ── 개인판의 키(26.10.2005~) ─────────────────────────────────────────────────────────────────────────────
// 사용자가 설정 › 내 키 에서 넣는다. 확인(무료 호출)을 거친 것만 저장하고, 저장은 이 PC · 이 Windows 계정만 여는 암호 파일
// (safeStorage = DPAPI, main.cjs 가 넘겨준다). 화면은 값을 다시 받지 않는다 — 있는지 · 끝 네 글자만.
// 서버는 다른 키처럼 process.env 에서 읽는다(아래 apiKey · r2* · 옴니) — 넣는 순간 다음 요청부터 그 키다.
type PersonalKeys = { byteplus?: string; gemini?: string; r2?: { endpoint: string; bucket: string; keyId: string; secret: string }; happywan?: { key: string; base: string };
  /** Atlas Cloud API 키(26.12.9~) · 보내는 길 — 앱을 껐다 켜도 · 업데이트해도 그대로(키와 같은 암호 파일). */
  atlas?: string; route?: 'direct' | 'atlas';
  /** MiniMax API 키(26.12.12~) — 원천 길에서만 쓴다(Atlas 길의 MiniMax 는 Atlas 키로 나간다). */
  minimax?: string;
  /** Kling API 키(26.12.15~) — 원천 길에서만(Atlas 에 Kling 이 없다). */
  kling?: string;
  /** FLUX(BFL) API 키(26.12.25~) — 원천 길에서만(Atlas 에 FLUX 가 없다). */
  bfl?: string;
  /** Meta API 키(26.12.25~ Muse Video 2) — 원천 길에서만(Atlas 에 없다). */
  meta?: string };
const personalKeysFile = () => process.env.SEEDANCE_PERSONAL_KEYS_FILE
  || path.join(path.dirname(process.env.MEDIA_CACHE_DIR || path.join(process.cwd(), 'media-cache')), 'personal-keys.bin');
function personalSafeStorage(): any {
  const ss = (globalThis as any).__seedanceSafeStorage;
  try { return ss && typeof ss.isEncryptionAvailable === 'function' && ss.isEncryptionAvailable() ? ss : null; } catch { return null; }
}
// 설치본은 암호화만 — 못 하면 저장하지 않는다. 개발 실행(서버가 따로 뜬 node)은 safeStorage 가 없어 평문 파일(시험용).
function personalStorageKind(): 'encrypted' | 'dev-plain' | 'none' {
  if (personalSafeStorage()) return 'encrypted';
  return process.env.NODE_ENV === 'production' ? 'none' : 'dev-plain';
}
// ok:false = 키 파일은 있는데 지금 못 열었다(암호화가 아직 준비 안 됨 등). 그때 빈 키로 확정하면 그 실행 내내 키가 없는 것처럼 보이고,
// 그 상태로 새 키를 저장하면 남은 키(R2 · Gemini)까지 지운다 — 업데이트 직후 자동으로 다시 켜진 실행에서 실제로 그랬다(26.10.2006 시험:
// 키 파일 · 암호 열쇠는 그대로인데 그 한 번만 '없음'). 그래서 못 열면 확정하지 않고 다시 연다(ensurePersonalKeys · startServer).
// 마지막으로 읽은 모양(값 없이) — 켤 때 기록(personal-boot.log)에 같이 남긴다. '파일이 있는데 없음' 같은 일을 밖에서 볼 수 있게.
let personalReadInfo = '';
function readPersonalKeysResult(): { ok: true; keys: PersonalKeys } | { ok: false; error: string } {
  const file = personalKeysFile();
  if (!fs.existsSync(file)) { personalReadInfo = `파일 없음(${file})`; return { ok: true, keys: {} }; }
  const kind = personalStorageKind();
  if (kind === 'none') return { ok: false, error: '암호화가 아직 준비되지 않음' };
  try {
    const raw = fs.readFileSync(file);
    const text = kind === 'encrypted' ? personalSafeStorage().decryptString(raw) : raw.toString('utf8');
    // ★ 빈 글자는 '못 읽음' 이다. 우리가 쓴 파일은 늘 JSON 객체('{}' 이상)로 풀린다. 업데이트 직후 자동으로 다시 켜진 실행에서
    //   safeStorage 가 오류 없이 빈 글자를 돌려줬다(26.10.2007 시험 — 암호화 '준비됨' · 파일 그대로인데 '없음'). 빈 키로 확정하지 않고 다시 연다.
    if (!text) { personalReadInfo = `${raw.length}B → 빈 글자`; return { ok: false, error: `복호화 결과가 비어 있음(${raw.length}B)` }; }
    const j = JSON.parse(text);
    personalReadInfo = `${raw.length}B → ${text.length}자 · ${j && typeof j === 'object' ? `칸 ${Object.keys(j).join(',') || '없음'}` : typeof j}`;
    return { ok: true, keys: j && typeof j === 'object' ? j : {} };
  } catch (e: any) { return { ok: false, error: String(e?.message || e).slice(0, 160) }; }
}
function readPersonalKeys(): PersonalKeys { const r = readPersonalKeysResult(); return r.ok === true ? (r as { keys: PersonalKeys }).keys : {}; }
let personalLoaded = false;
let personalLoadError = '';
// 켤 때 키를 어떻게 읽었는지 한 줄씩 — 사용자가 "키가 없어졌다" 고 할 때 볼 곳(userData/personal-boot.log, 64KB 넘으면 새로).
function personalBootLog(line: string) {
  try {
    const f = path.join(path.dirname(personalKeysFile()), 'personal-boot.log');
    try { if (fs.statSync(f).size > 64 * 1024) fs.unlinkSync(f); } catch { /* 없음 */ }
    fs.appendFileSync(f, `[${new Date().toISOString()}] ${line}\n`);
  } catch { /* 기록 실패는 넘어간다 */ }
}
// 아직 못 읽었으면 지금 다시 읽어 올린다. 읽었으면 true.
function ensurePersonalKeys(): boolean {
  if (personalLoaded) return true;
  const r = readPersonalKeysResult();
  if (r.ok === false) { personalLoadError = (r as { error: string }).error; return false; }
  applyPersonalKeys((r as { keys: PersonalKeys }).keys);
  personalLoaded = true;
  personalLoadError = '';
  return true;
}
// 개인판 보내는 길 지키기(26.12.9~, 사용자: "키를 골랐을 때 선택한 키만 쓰여야 된다") — 만들기(돈이 드는 요청)는 '내 키' 에서 고른 길로만 나간다.
// 원천 길이면 Atlas 로, Atlas 길이면 BytePlus · 알리바바 · Google 로 만들기를 보내지 않는다. 화면도 보내기 직전에 확인하지만, 대기열에서 기다리던 카드 ·
// 초안 본편 · 길을 바꾸는 사이에 나간 요청 등 어떤 길로 와도 여기서 한 번 더 막는다. 조회 · 취소는 막지 않는다(이미 낸 영상은 받아야 한다).
// 회사판은 길이 없다(null). 저장된 키를 아직 못 열었으면 길을 모르니 보내지 않는다(503).
function personalRouteRefusal(want: 'direct' | 'atlas'): { status: number; code: string; message: string } | null {
  if (!PERSONAL) return null;
  if (!ensurePersonalKeys()) return { status: 503, code: 'keys_pending', message: '저장된 키 · 보내는 길을 아직 읽는 중이에요. 잠시 뒤 다시 보내 주세요.' };
  if (personalRoute === want) return null;
  return { status: 409, code: 'route_mismatch', message: want === 'atlas'
    ? '지금 보내는 길이 원천 API 라서 Atlas Cloud 로는 보내지 않았어요(청구 없음).\n설정 › 내 키 에서 보내는 길을 Atlas Cloud 로 바꾼 뒤 다시 보내 주세요.'
    : '지금 보내는 길이 Atlas Cloud 라서 원천 API(BytePlus · 알리바바 · MiniMax · Kling · FLUX · Meta · Google)로는 보내지 않았어요(청구 없음).\n설정 › 내 키 에서 보내는 길을 원천 API 로 바꾼 뒤 다시 보내 주세요.' };
}
function writePersonalKeys(k: PersonalKeys) {
  const kind = personalStorageKind();
  if (kind === 'none') throw new Error('이 PC 에서 키를 암호화할 수 없어 저장하지 않았어요.');
  const file = personalKeysFile();
  const text = JSON.stringify(k);
  const ss = personalSafeStorage();
  const buf: Buffer = ss ? ss.encryptString(text) : Buffer.from(text, 'utf8');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, buf);
  // 다시 열어 한 글자도 안 다른지 본 뒤에만 바꿔 끼운다(secrets.cjs 와 같은 순서).
  const back = ss ? ss.decryptString(fs.readFileSync(tmp)) : fs.readFileSync(tmp, 'utf8');
  if (back !== text) { fs.rmSync(tmp, { force: true }); throw new Error('키 파일을 다시 읽어 보니 달라서 저장하지 않았어요.'); }
  fs.renameSync(tmp, file);
}
function applyPersonalKeys(k: PersonalKeys) {
  const put = (name: string, v?: string) => { if (v) process.env[name] = v; else delete process.env[name]; };
  put('SEEDANCE_API_KEY', k.byteplus);
  put('SEEDANCE_GEMINI_KEY', k.gemini);
  put('R2_ENDPOINT', k.r2?.endpoint); put('R2_BUCKET', k.r2?.bucket);
  put('R2_ACCESS_KEY_ID', k.r2?.keyId); put('R2_SECRET_ACCESS_KEY', k.r2?.secret);
  // HappyWan(알리바바 · 26.12.801~) — 본인 Model Studio 키와 그 워크스페이스 주소(둘이 같은 워크스페이스 · 지역이어야 한다)
  put('SEEDANCE_HAPPYWAN_KEY', k.happywan?.key); put('SEEDANCE_HAPPYWAN_BASE', k.happywan?.base);
  // Atlas Cloud(26.12.9~) — 키 하나로 시댄스 · HappyWan · MAGI-2 를 보낸다. 길은 키가 없어도 저장된 값 그대로(화면이 '키 넣기' 를 띄운다).
  put('SEEDANCE_ATLAS_KEY', k.atlas);
  // MiniMax(26.12.12~) — 본인 키 하나(GroupId 없음).
  put('SEEDANCE_MINIMAX_KEY', k.minimax);
  // Kling(26.12.15~) — 본인 API 키 하나(옛 AK/SK 는 새 API 가 받지 않는다).
  put('SEEDANCE_KLING_KEY', k.kling);
  // FLUX(26.12.25~) — 본인 BFL API 키 하나.
  put('SEEDANCE_BFL_KEY', k.bfl);
  // Muse Video 2(26.12.25~) — 본인 Meta API 키 하나.
  put('SEEDANCE_META_KEY', k.meta);
  personalRoute = k.route === 'atlas' ? 'atlas' : 'direct';
}
let personalRefused: string | undefined;   // 켤 때 저장된 키를 지운 이유(화면 띠에 한 번)
const tail4 = (v?: string) => (v || '').slice(-4);
function personalStatus() {
  const r2Set = !!(process.env.R2_ENDPOINT && process.env.R2_BUCKET && process.env.R2_ACCESS_KEY_ID && process.env.R2_SECRET_ACCESS_KEY);
  let host = '';
  try { host = r2Set ? new URL(String(process.env.R2_ENDPOINT)).hostname : ''; } catch { /* */ }
  return {
    byteplus: { set: !!process.env.SEEDANCE_API_KEY, tail: tail4(process.env.SEEDANCE_API_KEY) },
    gemini: { set: !!process.env.SEEDANCE_GEMINI_KEY, tail: tail4(process.env.SEEDANCE_GEMINI_KEY) },
    r2: { set: r2Set, bucket: r2Set ? String(process.env.R2_BUCKET) : '', host },
    happywan: { set: hwReady(), tail: tail4(process.env.SEEDANCE_HAPPYWAN_KEY), host: (() => { try { return hwReady() ? new URL(hwBase()).hostname : ''; } catch { return ''; } })() },
    atlas: { set: !!atlasKey(), tail: tail4(atlasKey()) },
    minimax: { set: mmReady(), tail: tail4(mmKey()) },
    kling: { set: klReady(), tail: tail4(klKey()) },
    bfl: { set: flReady(), tail: tail4(flKey()) },
    meta: { set: mtReady(), tail: tail4(mtKey()) },
    route: personalRoute,
    ...(personalRefused ? { refused: personalRefused } : {}),
    ...(personalLoaded ? {} : { pending: true }),   // 저장된 키를 아직 여는 중 — 화면은 '키 넣기' 띠를 띄우지 않는다
    storage: personalStorageKind(),
  };
}
// 회사 팀 키인가 — 앱에 박힌 해시 표(오프라인) + 게이트웨이(/v1/ticket — 새로 발급한 키 · 다시 발급한 옛 키까지 안다).
// 키 원문은 보내지 않는다 — 입장권(HMAC)만(electron/gateway.cjs ticketOf 와 같은 식). true = 회사 키 · false = 아님 · null = 못 물어봄.
const GATEWAY_DEFAULT = 'https://seedance-gateway.production-khu.workers.dev';
async function isCompanyKey(key: string): Promise<boolean | null> {
  if (TEAM_KEY_HASHES[crypto.createHash('sha256').update(key).digest('hex')]) return true;
  const g = (process.env.SEEDANCE_GATEWAY_URL || '').trim().replace(/\/+$/, '');
  const base = trustedUrl(g) ? g : GATEWAY_DEFAULT;
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 8000);
  try {
    const ticket = crypto.createHmac('sha256', key).update('seedance-ticket-v1').digest('hex');
    const r = await fetch(`${base}/v1/ticket`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ticket }), signal: ac.signal });
    const j: any = await r.json().catch(() => ({}));
    if (r.status === 200 && j?.ok) return true;
    if (r.status === 404) return false;
    return null;
  } catch { return null; } finally { clearTimeout(timer); }
}
// 무료 확인들 — 'ok' · 'invalid'(분명히 틀림) · 그 밖의 문자열(확인 못 함 — 이유).
async function verifyBytePlus(key: string): Promise<string> {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 15000);
  try {
    // 작업 목록 한 줄 — 만들지 않으니 과금 0.
    const r = await fetch(`${bpTasks()}?page_num=1&page_size=1`, { headers: { Authorization: `Bearer ${key}` }, signal: ac.signal });
    if (r.ok) return 'ok';
    if (r.status === 401 || r.status === 403) return 'invalid';
    return `HTTP ${r.status}`;
  } catch (e: any) { return e?.name === 'AbortError' ? '응답 없음' : '인터넷 연결'; } finally { clearTimeout(timer); }
}
async function verifyGemini(key: string): Promise<string> {
  const b = (process.env.SEEDANCE_GEMINI_BASE || '').trim().replace(/\/+$/, '');
  const base = trustedUrl(b) ? b : 'https://generativelanguage.googleapis.com/v1beta';
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 15000);
  try {
    const r = await fetch(`${base}/models?pageSize=1`, { headers: { 'x-goog-api-key': key }, signal: ac.signal });
    if (r.ok) return 'ok';
    if (r.status === 400 || r.status === 401 || r.status === 403) return 'invalid';
    return `HTTP ${r.status}`;
  } catch (e: any) { return e?.name === 'AbortError' ? '응답 없음' : '인터넷 연결'; } finally { clearTimeout(timer); }
}
// HappyWan — 없는 작업을 조회해 본다(돈 안 듦). 401 · 403 이면 키 · 워크스페이스가 맞지 않는다. 다시 발급 직후 몇 초는 401 일 수 있어 몇 번 다시 묻는다.
async function verifyHappyWan(key: string, base: string): Promise<string> {
  for (let i = 0; i < 4; i++) {
    if (i) await new Promise((r) => setTimeout(r, 2000));
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 15000);
    try {
      const r = await fetch(`${base}/api/v1/tasks/${crypto.randomUUID()}`, { headers: { Authorization: `Bearer ${key}` }, signal: ac.signal });
      if (r.status !== 401 && r.status !== 403) return r.status < 500 ? 'ok' : `HTTP ${r.status}`;
    } catch (e: any) { return e?.name === 'AbortError' ? '응답 없음' : '인터넷 연결'; } finally { clearTimeout(timer); }
  }
  return 'invalid';
}
// Atlas Cloud — 작업 목록 한 줄(만들지 않으니 과금 0). 401 = 틀린 키, 403 = 관리 키(mgmt-…) · 권한 범위 밖(문서: 관리 키는 이 길을 못 부른다).
async function verifyAtlas(key: string): Promise<string> {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 15000);
  try {
    const r = await fetch(`${atlasBase()}/public/v1/tasks?page_size=1`, { headers: { Authorization: `Bearer ${key}` }, signal: ac.signal });
    if (r.ok) return 'ok';
    if (r.status === 401) return 'invalid';
    if (r.status === 403) return 'scope';
    return `HTTP ${r.status}`;
  } catch (e: any) { return e?.name === 'AbortError' ? '응답 없음' : '인터넷 연결'; } finally { clearTimeout(timer); }
}
// MiniMax(26.12.12~) — 없는 작업을 조회해 본다(만들지 않으니 과금 0). 401 · 403 · 코드 1004/2049(키 틀림)면 틀린 키, 그 밖의 답(없는 작업 등)이면 통하는 키.
// 진짜 MiniMax 의 없는 작업 답(12/12 실측, 15개 키): HTTP 400 · 2013 · 'invalid params, This task_id does not exist' — 키는 통과한 것. 키 오류 코드만 '틀림' 으로 본다.
async function verifyMiniMax(key: string): Promise<string> {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 15000);
  try {
    const r = await fetch(`${mmBase()}/v2/query/video_generation/fw-key-check-${crypto.randomBytes(6).toString('hex')}`, { headers: { Authorization: `Bearer ${key}` }, signal: ac.signal });
    const j: any = await r.json().catch(() => null);
    const e = mmErrorOf(j, r.status);
    if (r.status === 401 || r.status === 403 || (e && (e.code === '1004' || e.code === '2049'))) return 'invalid';
    return r.status < 500 ? 'ok' : `HTTP ${r.status}`;
  } catch (e: any) { return e?.name === 'AbortError' ? '응답 없음' : '인터넷 연결'; } finally { clearTimeout(timer); }
}
// Kling(26.12.15~) — 없는 작업을 조회해 본다(만들지 않으니 과금 0). 401 · 403 · 코드 1000~1004(인증)면 틀린 키, 그 밖의 답이면 통하는 키.
// 키 없이 부른 답(12/15 실측): HTTP 401 · 1002 'current API does not support AK/SK' — 옛 AK/SK 를 넣어도 같은 답이라 '틀림' 으로 본다.
async function verifyKling(key: string): Promise<string> {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 15000);
  try {
    const r = await fetch(`${klBase()}/tasks?task_ids=fw-key-check-${crypto.randomBytes(6).toString('hex')}`, { headers: { Authorization: `Bearer ${key}` }, signal: ac.signal });
    const j: any = await r.json().catch(() => null);
    const e = klErrorOf(j, r.status);
    // 틀린 키는 401 · 1000~1004(인증)뿐. 403 의 1103(API · 모델 권한) · 1305(IP 허용 목록)는 키는 맞고 계정 설정 문제 — 그대로 알린다(저장은 함).
    if (r.status === 401 || (e && /^100[0-4]$/.test(e.code))) return 'invalid';
    if (e?.code === '1305') return 'IP 허용 목록에 이 PC 가 없음 — Kling 콘솔에서 IP 제한 확인(1305)';
    if (e?.code === '1103') return '이 키에 API · 모델 권한이 없음(1103)';
    return r.status < 500 && r.status !== 403 ? 'ok' : `HTTP ${r.status}`;
  } catch (e: any) { return e?.name === 'AbortError' ? '응답 없음' : '인터넷 연결'; } finally { clearTimeout(timer); }
}
// FLUX(26.12.25~) — 남은 크레딧을 물어본다(GET /v1/credits, 만들지 않으니 과금 0). 키 오류(401 · 403 · 422 'Invalid API key format')만 '틀림' 으로 본다.
async function verifyFlux(key: string): Promise<string> {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 15000);
  try {
    const r = await fetch(`${flBase()}/v1/credits`, { headers: { 'x-key': key, accept: 'application/json' }, redirect: 'manual', signal: ac.signal });
    if (r.ok) return 'ok';
    return flKeyBad(r.status, flErrorMessage(await r.json().catch(() => null))) ? 'invalid' : `HTTP ${r.status}`;
  } catch (e: any) { return e?.name === 'AbortError' ? '응답 없음' : '인터넷 연결'; } finally { clearTimeout(timer); }
}
// Meta(26.12.25~) — 이 키로 만든 작업 목록을 하나만 물어본다(GET /v1/videos?limit=1, 만들지 않으니 과금 0). 401 만 '틀림' 으로 본다(403 은 키는 맞고 권한 문제).
async function verifyMeta(key: string): Promise<string> {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 15000);
  try {
    const r = await fetch(`${mtBase()}${MT_PATH}?limit=1`, { headers: { Authorization: `Bearer ${key}`, accept: 'application/json' }, redirect: 'manual', signal: ac.signal });
    try { await r.body?.cancel(); } catch { /* 버림 */ }
    return r.ok ? 'ok' : mtKeyBad(r.status) ? 'invalid' : r.status === 403 ? '이 키에 권한이 없음(403)' : `HTTP ${r.status}`;
  } catch (e: any) { return e?.name === 'AbortError' ? '응답 없음' : '인터넷 연결'; } finally { clearTimeout(timer); }
}
// R2 — 작은 파일을 올리고, 서명 주소로 받아 보고(BytePlus 가 가져가는 길), 지운다. 셋 다 돼야 쓸 수 있다.
async function verifyR2(c: { endpoint: string; bucket: string; keyId: string; secret: string }): Promise<{ ok: boolean; message: string }> {
  const client = new S3Client({ region: 'auto', endpoint: c.endpoint, credentials: { accessKeyId: c.keyId, secretAccessKey: c.secret }, forcePathStyle: true });
  const Key = `seedance-key-check-${Date.now()}.txt`;
  const why = (e: any) => {
    const n = String(e?.name || e?.Code || '');
    if (/InvalidAccessKeyId/.test(n)) return '액세스 키 ID 가 맞지 않아요.';
    if (/SignatureDoesNotMatch/.test(n)) return '비밀 액세스 키가 맞지 않아요.';
    if (/NoSuchBucket/.test(n)) return `버킷 "${c.bucket}" 이 없어요 — 이름을 확인해 주세요.`;
    if (/AccessDenied/.test(n) || e?.$metadata?.httpStatusCode === 403) return '권한이 없어요 — 토큰 권한이 "객체 읽기 및 쓰기" 이고 이 버킷이 범위에 들어 있는지 확인해 주세요.';
    if (/ENOTFOUND|ECONNREFUSED|EAI_AGAIN|fetch failed/i.test(String(e?.message || '') + ' ' + String(e?.code || ''))) return '엔드포인트에 닿지 않아요 — 주소를 확인해 주세요.';
    return `확인하지 못했어요(${n || e?.message || e}).`;
  };
  try {
    await client.send(new PutObjectCommand({ Bucket: c.bucket, Key, Body: Buffer.from('ok'), ContentType: 'text/plain' }));
  } catch (e) { return { ok: false, message: '올려 보기 실패 — ' + why(e) }; }
  try {
    const url = await getSignedUrl(client, new GetObjectCommand({ Bucket: c.bucket, Key }), { expiresIn: 120 });
    const r = await fetch(url);
    if (!r.ok || (await r.text()) !== 'ok') return { ok: false, message: `서명 주소로 받아 보기 실패(HTTP ${r.status}) — BytePlus 가 파일을 못 가져가요.` };
  } catch (e) { return { ok: false, message: '서명 주소로 받아 보기 실패 — ' + why(e) }; }
  try { await client.send(new DeleteObjectCommand({ Bucket: c.bucket, Key })); }
  catch (e) { return { ok: false, message: '지워 보기 실패 — ' + why(e) + ' (생성이 끝난 레퍼런스를 못 지워 쌓여요)' }; }
  return { ok: true, message: '올리기 · 받기 · 지우기 모두 확인했어요 — 저장했어요.' };
}
// 엔드포인트는 주소의 앞부분만 — 콘솔에서 버킷 경로까지 붙여 복사해 와도 받는다.
function normalizeR2Endpoint(raw: string): string {
  try {
    const u = new URL(raw.trim());
    const origin = `${u.protocol}//${u.host}`;
    return trustedUrl(origin) ? origin : '';
  } catch { return ''; }
}

// 트래커에 "우리 앱이 맞다" 고 증명하는 서명.
//
// 왜 필요한가: 이 URL 은 공개 저장소에 적혀 있고 익명 공개였다. 아무나 열면 고객사
// 21곳 이름과 누적 사용량이 보였고(2026-09-09 확인), 가짜 사용량도 넣을 수 있었다.
//
// 비밀은 R2 키에서 한 번 더 유도한 값이다. R2 키 원본을 GAS 스크립트 속성에 두면
// 그쪽이 새는 순간 R2 까지 열린다 — 유도값은 되돌릴 수 없으니 GAS 가 털려도 R2 는
// 안전하다. 그리고 이 값은 모든 PC 가 이미 가진 R2 키에서 스스로 만들 수 있어서,
// 14개 팀에 새로 뿌릴 비밀이 없다(bat 을 안 고쳐도 된다).
//
// 키 자체는 절대 나가지 않는다. 나가는 것은 타임스탬프와 그 서명뿐이고, GAS 는
// 5분 창 안의 서명만 받는다 — 하나를 주워도 오래 못 쓴다.
//
// 26.10.802~ 게이트웨이가 이 값을 그대로 내려준다(SEEDANCE_TRACKER_SECRET) — 처음 한 번 박아 둔 값이라 R2 키를 바꿔도
// 시트 기록이 안 끊긴다(예전엔 R2 키를 바꾸는 순간 서명이 달라져 시트가 거절했다). 없으면 예전처럼 R2 키에서.
function trackerSecret(): string {
  const fromGateway = process.env.SEEDANCE_TRACKER_SECRET || '';
  if (fromGateway) return fromGateway;
  const r = r2Secret();
  return r ? crypto.createHmac('sha256', r).update('seedance-tracker-v1').digest('hex') : '';
}
function trackerAuth(): { ts: string; proof: string } | null {
  const secret = trackerSecret();
  if (!secret) return null;
  const ts = String(Math.floor(Date.now() / 1000));
  return { ts, proof: crypto.createHmac('sha256', secret).update('tracker:' + ts).digest('hex') };
}
// GET 은 쿼리로, POST 는 본문으로 같은 값을 싣는다.
function signedTrackerUrl(base: string): string {
  const a = trackerAuth();
  return a ? `${base}&ts=${a.ts}&proof=${a.proof}` : base;
}

// Map: BytePlus task id → billing/tracking project (from the app's dropdown).
// project 는 보낼 때의 이름(NCP 폴더 이름으로도 쓴다), projectId 는 PM 프로그램(POS)의 영구 ID —
// 트래커는 projectId 로 프로젝트를 찾아 '지금 이름' 으로 기록한다. 트래커 전용 프로젝트는 ''.
// Captured at task-create time (stripped from the BytePlus payload), read at
// report time so the credit tracker can attribute usage to the project.
//
// ★ Mirrored to disk, and that is not belt-and-braces — it is the fix for silent
// mis-billing. A generation outlives the app: it keeps running on BytePlus across a
// quit, a crash and an auto-update. This map used to live only in memory, so any
// restart between "task created" and "task reported" lost the attribution, and the row
// still landed in usage_log — just with a blank project. Nothing errored, nothing was
// logged; the usage simply stopped belonging to anyone.
// Measured 2026-08-11: cgt-20260811142046-7zfj4 and -8tlnn (one send, output_count 2)
// reported ~68 minutes after creation with an empty project, while sends from six
// minutes later reported "TA Test" correctly — the batch boundary is the restart.
// reported: 시트에 보고했다(26.10.2001~ 디스크에 남긴다 — 예전엔 메모리 Set 뿐이라, 보고 직후 몇 초 안에 앱이 꺼지면 다시
//   켰을 때 아직 '생성 중' 인 카드가 같은 작업을 다시 물어 한 번 더, 그것도 보고 뒤 지운 매핑 탓에 빈 프로젝트로 보고했다).
// done: 실패 · 만료로 끝났다(보고할 것 없음 — 서버 확인(sweep)이 더 묻지 않게).
// 매핑은 보고 뒤에도 지우지 않는다(14일 TTL 이 치운다) — 같은 작업을 다시 묻는 일이 있어도 같은 프로젝트를 본다.
// sweep: 26.10.2001 판부터 만든 작업 — 서버 확인(sweepTasks)은 이것만 챙긴다. 이전 판에서 지운 카드의 옛 작업을 올리는 순간
//   몰아서 보고하면 이미 지난 주의 시트가 바뀐다.
// provider: 'happywan' 이면 알리바바 작업이다(없으면 BytePlus — 옛 기록 그대로). 서버 확인(sweep)이 이걸 보고 알맞은 곳에 묻는다
//   (26.12.08 검수: 안 가르면 HappyWan 의 UUID 를 BytePlus 에 물어 404 → '끝남' 으로 찍혀 시트에 영영 안 남는다).
// hw: HappyWan 이 성공했을 때의 사용량(초 · 해상도). 알리바바는 작업 기록을 24시간만 두므로 보고에 필요한 값을 처음 본 순간
//   디스크에 남긴다 — 시트 보고가 늦어져도(GAS 가 아직 안 나감 · 연결 끊김) 알리바바에 다시 묻지 않고 이 값으로 보낸다.
// provider: 'minimax'(26.12.12~)도 같은 모양 — hw 에 MiniMax 사용량(나온 초 · 해상도 · 넣은 사진 수 images)을 남겨 같은 시트 탭(usage_sec)으로 보낸다.
// provider: 'kling'(26.12.15~)도 같은 모양 — hw 에 소리(sound)를 더 남겨 시트 탭 usage_kl 로 보낸다. kl = 보낼 때 고른 값(길이 · 소리 — 조회 답에 없다).
// dr(26.12.18~): HappyWan 의 dynamic_range('sdr' · 'hdr') — 시트 usage_sec 에 싣는다. 조회 답에 없으면 보낼 때 고른 값(hdr)으로.
// provider: 'bfl'(26.12.25~ FLUX)도 같은 모양 — hw 에 레퍼런스 개수(refs — 단가가 갈린다)와 BFL 이 돌려준 정산 크레딧(credits)을 더 남긴다. fl = 보낼 때 고른 값 +
//   조회 주소(poll — 만들기 답의 polling_url. 준 주소로 물어야 한다, 문서). 조회 답에는 해상도 · 길이가 없다.
// provider: 'meta'(26.12.25~ Muse Video 2)도 같은 모양 — 만든 초와 넣은 영상의 초만(단가가 그 둘뿐이다). mt = 보낼 때 고른 값(넣은 초는 조회 답에 없다).
type HwUsage = { model: string; resolution: string; ratio: string; inSec: number; outSec: number; endAt: number; images?: number; sound?: string; dr?: string; refs?: number; credits?: number };
// pair(26.12.18~): 같은 요청을 두 모델로 나란히 보낸 짝 표시(x-seedance-pair) — 시트 보고에 pair_id 로 싣는다. hdr: HappyWan 을 dynamic_range 'hdr' 로 보냄.
type TaskProject = { project: string; projectId: string; reported?: boolean; done?: boolean; sweep?: boolean; reportTries?: number; provider?: 'happywan' | 'atlas' | 'minimax' | 'kling' | 'bfl' | 'meta'; model?: string; hw?: HwUsage; kl?: KlReq; fl?: FlReq; mt?: MtReq; pair?: string; hdr?: boolean };
const taskToProject = new Map<string, TaskProject>();
// 짝 표시(x-seedance-pair) — 화면이 만든 값이라 모양만 믿는다. 맞지 않으면 없는 것으로(보내기는 막지 않는다).
const PAIR_RE = /^pair-[a-z0-9-]{4,40}$/;
const pairOf = (req: express.Request): string | undefined => { const v = req.headers['x-seedance-pair']; return typeof v === 'string' && PAIR_RE.test(v) ? v : undefined; };
// Same directory CACHE_DIR resolves to further down (userData/media-cache in the packaged
// app), resolved independently because that constant is declared inside startServer().
const TASK_PROJECT_DIR = process.env.MEDIA_CACHE_DIR || path.join(process.cwd(), 'media-cache');
const TASK_PROJECT_FILE = path.join(TASK_PROJECT_DIR, 'task-project.json');
// Entries are dropped when the task is reported. This TTL only catches the leftovers —
// tasks that failed, expired, or were abandoned — so the file can't grow forever.
const TASK_PROJECT_TTL_MS = 14 * 24 * 60 * 60 * 1000;
const taskProjectAt = new Map<string, number>();

function loadTaskProjects() {
  try {
    // 옛 모양({ project, at })도 읽는다 — 업데이트 순간 진행 중이던 작업의 보고가 프로젝트를
    // 잃지 않게. 그때는 projectId 가 '' 이고, 트래커는 이름으로 찾는다.
    const raw = JSON.parse(fs.readFileSync(TASK_PROJECT_FILE, 'utf8')) as Record<string, { project?: string; projectId?: string; at: number; reported?: boolean; done?: boolean; sweep?: boolean; reportTries?: number; provider?: string; model?: string; hw?: HwUsage; kl?: KlReq; fl?: FlReq; mt?: MtReq; pair?: string; hdr?: boolean }>;
    const now = Date.now();
    let kept = 0;
    for (const [id, v] of Object.entries(raw || {})) {
      // 보고한 표시는 프로젝트가 비어 있어도 남긴다 — 다시 보고하지 않는 것이 그 줄의 일이다.
      if ((!v?.project && !v?.projectId && !v?.reported && !v?.pair && v?.provider !== 'atlas' && v?.provider !== 'minimax' && v?.provider !== 'kling' && v?.provider !== 'bfl' && v?.provider !== 'meta') || now - (v.at || 0) > TASK_PROJECT_TTL_MS) continue;
      const hw = v.hw && typeof v.hw === 'object' && Number.isFinite(Number(v.hw.outSec)) ? {
        model: String(v.hw.model || ''), resolution: String(v.hw.resolution || ''), ratio: String(v.hw.ratio || ''),
        inSec: Number(v.hw.inSec) || 0, outSec: Number(v.hw.outSec) || 0, endAt: Number(v.hw.endAt) || 0,
        ...(Number.isFinite(Number(v.hw.images)) && v.hw.images !== undefined ? { images: Number(v.hw.images) } : {}),
        ...(typeof v.hw.sound === 'string' && v.hw.sound ? { sound: v.hw.sound } : {}),
        ...(typeof v.hw.dr === 'string' && v.hw.dr ? { dr: v.hw.dr } : {}),
        ...(Number.isFinite(Number(v.hw.refs)) && v.hw.refs !== undefined ? { refs: Number(v.hw.refs) } : {}),
        ...(Number.isFinite(Number(v.hw.credits)) && v.hw.credits !== undefined ? { credits: Number(v.hw.credits) } : {}) } : undefined;
      const kl = v.kl && typeof v.kl === 'object' ? { res: String(v.kl.res || ''), dur: Number(v.kl.dur) || 0, audio: String(v.kl.audio || ''),
        inSec: Number(v.kl.inSec) || 0, ...(typeof v.kl.ratio === 'string' && v.kl.ratio ? { ratio: v.kl.ratio } : {}) } : undefined;
      // 조회 주소는 키가 나가는 곳이라 디스크에서 읽을 때도 다시 본다(flPollUrlOk) — 아니면 버리고 기본 조회 주소로.
      const fl = v.fl && typeof v.fl === 'object' ? { res: String(v.fl.res || ''), dur: Number(v.fl.dur) || 0, ratio: String(v.fl.ratio || ''), refs: Number(v.fl.refs) || 0,
        inSec: Number(v.fl.inSec) || 0, ...(flPollUrlOk(v.fl.poll, flTestBase()) ? { poll: String(v.fl.poll) } : {}), ...(typeof v.fl.cost === 'number' && v.fl.cost >= 0 ? { cost: v.fl.cost } : {}) } : undefined;
      const mt = v.mt && typeof v.mt === 'object' ? { dur: Number(v.mt.dur) || 0, ratio: String(v.mt.ratio || ''), refs: Number(v.mt.refs) || 0, inSec: Number(v.mt.inSec) || 0 } : undefined;
      taskToProject.set(id, { project: String(v.project || ''), projectId: typeof v.projectId === 'string' ? v.projectId : '',
        ...(v.reported ? { reported: true } : {}), ...(v.done ? { done: true } : {}), ...(v.sweep ? { sweep: true } : {}),
        ...(Number(v.reportTries) > 0 ? { reportTries: Number(v.reportTries) } : {}),
        ...(v.provider === 'happywan' ? { provider: 'happywan' as const } : v.provider === 'atlas' ? { provider: 'atlas' as const } : v.provider === 'minimax' ? { provider: 'minimax' as const } : v.provider === 'kling' ? { provider: 'kling' as const } : v.provider === 'bfl' ? { provider: 'bfl' as const } : v.provider === 'meta' ? { provider: 'meta' as const } : {}), ...(typeof v.model === 'string' && v.model ? { model: v.model } : {}), ...(hw ? { hw } : {}), ...(kl ? { kl } : {}), ...(fl ? { fl } : {}), ...(mt ? { mt } : {}),
        ...(typeof v.pair === 'string' && PAIR_RE.test(v.pair) ? { pair: v.pair } : {}), ...(v.hdr === true ? { hdr: true } : {}) });
      taskProjectAt.set(id, v.at);
      if (v.reported) reportedTasks.add(id);
      kept++;
    }
    if (kept) console.log(`[Tracker] restored ${kept} task→project mapping(s) from disk`);
  } catch { /* 없거나 깨졌으면 빈 상태로 시작 — 이 파일은 캐시지 원장이 아니다 */ }
}

// Writes are tiny (a few dozen short strings) and rare (one per task create / report),
// so this stays synchronous: a debounce would reintroduce the exact hole it fixes —
// a task created seconds before the app quits is precisely the one that needs the write.
function saveTaskProjects() {
  try {
    const out: Record<string, { project: string; projectId: string; at: number; reported?: boolean; done?: boolean; sweep?: boolean; reportTries?: number; provider?: string; model?: string; hw?: HwUsage; kl?: KlReq; fl?: FlReq; mt?: MtReq; pair?: string; hdr?: boolean }> = {};
    for (const [id, t] of taskToProject) out[id] = { project: t.project, projectId: t.projectId, at: taskProjectAt.get(id) || Date.now(),
      ...(t.reported ? { reported: true } : {}), ...(t.done ? { done: true } : {}), ...(t.sweep ? { sweep: true } : {}),
      ...(t.reportTries ? { reportTries: t.reportTries } : {}), ...(t.provider ? { provider: t.provider } : {}), ...(t.model ? { model: t.model } : {}), ...(t.hw ? { hw: t.hw } : {}), ...(t.kl ? { kl: t.kl } : {}), ...(t.fl ? { fl: t.fl } : {}), ...(t.mt ? { mt: t.mt } : {}),
      ...(t.pair ? { pair: t.pair } : {}), ...(t.hdr ? { hdr: true } : {}) };
    if (!fs.existsSync(TASK_PROJECT_DIR)) fs.mkdirSync(TASK_PROJECT_DIR, { recursive: true });
    fs.writeFileSync(TASK_PROJECT_FILE, JSON.stringify(out));
  } catch (e: any) {
    console.warn('[Tracker] task→project 저장 실패:', e?.message);
  }
}
loadTaskProjects();

// ── MiniMax 조회 · 새 결과 주소 (26.12.12~) — 라우트(startServer 안)와 보관(ncp.ts) · 받기(/api/download · /api/media)가 같이 쓴다 ──
// 결과 주소는 시간 제한이고 다시 물으면 새 주소를 준다(문서). 그래서 주소가 죽으면(403 · 410) 작업을 다시 물어 새 주소로 받는다 — 작업 기록 7일 안.
type MmQ = { ok: boolean; data?: any; status?: number; error?: { code: string; message: string } };
let mmRefreshAt = 0;
const mmUrlTask = new Map<string, string>();   // 결과 주소(쿼리 뺌) → 작업 번호. 자동 다운로드(/api/download?url=)가 죽은 주소를 받을 때 쓴다(이 실행 안)
const urlKeyOf = (u: string) => { try { const x = new URL(u); return x.origin + x.pathname; } catch { return ''; } };
const mmEndLogged = new Set<string>();   // '[MiniMax] 끝' 로그를 한 번만(이 실행 안)
// hint 는 카드의 모델에서 온 이름이라 Atlas 로 만든 MiniMax · Muse 카드(번호 atlas-…)도 'minimax' · 'meta' 로 온다 — 그 번호는 그 회사 것이 아니다(27.1.2~, 아래 isMtTask 도).
// 예전엔 MiniMax 에 물어보고 '주소가 만료됐다' 고 답해 개인판에서 Atlas 로 만든 MiniMax 영상을 받기 버튼으로 못 받았다.
const isMmTask = (id: string, hint?: unknown) => MM_TASK_RE.test(id) && !isAtlasTaskId(id) && (taskToProject.get(id)?.provider === 'minimax' || hint === 'minimax');
async function mmQuery(taskId: string, timeoutMs: number): Promise<MmQ> {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const r = await fetch(`${mmBase()}/v2/query/video_generation/${encodeURIComponent(taskId)}`, { headers: { Authorization: `Bearer ${mmKey()}` }, signal: ac.signal });
    // 401 — 키가 바뀌었을 수 있다. 다시 받기는 10분에 한 번만(HappyWan 과 같은 까닭 — 게이트웨이 2분 창을 BytePlus · R2 와 같이 쓴다).
    if (r.status === 401 && Date.now() - mmRefreshAt > 10 * 60_000) { mmRefreshAt = Date.now(); refreshKeys('MiniMax 401').catch(() => {}); }
    const j: any = await r.json().catch(() => null);
    const e = mmErrorOf(j, r.status);
    if (e || !r.ok) {
      // 'invalid task_id' — 7일이 지났거나 다른 계정 키. 만든 지 7일(한 시간 여유)이 안 됐으면 다른 까닭이다(키가 바뀜 등) — 닫으면 과금된 영상 ·
      // 보고를 잃는다. 진행 중으로 두고 계속 묻는다. 만든 때를 모르면 만료로.
      if (mmNotFound(e)) {
        const madeAt = taskProjectAt.get(taskId) || 0;
        if (madeAt && Date.now() - madeAt < MM_KEEP_MS - 3600_000) return { ok: true, data: { id: taskId, model: taskToProject.get(taskId)?.model || '', status: 'running', provider: 'minimax', raw_status: 'not_found_young' } };
        return { ok: true, data: { id: taskId, model: taskToProject.get(taskId)?.model || '', status: 'expired', provider: 'minimax', raw_status: 'not_found',
          error: { code: 'TaskNotFound', message: 'MiniMax 에서 이 작업을 더는 찾을 수 없어요(작업 기록 7일 · 다른 계정 키).' } } };
      }
      return { ok: false, status: r.ok ? 502 : (r.status || 502), error: { code: e?.code ? `mm_${e.code}` : `http_${r.status}`, message: e?.message || '' } };
    }
    const data = mmNormalize(j, taskToProject.get(taskId)?.model || '');
    // 처음 성공을 본 때 한 줄 — 회사가 준 해상도 · 길이 · 사용량 칸 이름 · 결과 주소 호스트(주소 전체 · 키는 안 적음). 시트 숫자 · 단가 대조에 쓴다.
    if (data.status === 'succeeded' && !mmEndLogged.has(taskId)) {
      mmEndLogged.add(taskId);
      const t = j?.task || j || {};
      let host = ''; try { host = new URL(String(data.content?.video_url || '')).host; } catch { /* 주소 없음 */ }
      console.log(`[MiniMax] 끝 ${taskId} · ${String(t.resolution || '')} · ${String(t.duration || '')}초 · 사용량 ${JSON.stringify(t.usage || {})} · 주소 ${host || '없음'}`);
    }
    // 성공인데 결과 주소가 없다 — 7일 안은 진행 중(다음 조회가 다시 본다), 넘으면 만료(받을 길이 없다).
    if (data.no_url) {
      const madeAt = taskProjectAt.get(taskId) || 0;
      if (!madeAt || Date.now() - madeAt > MM_KEEP_MS) { data.status = 'expired'; data.error = { code: 'MediaExpired', message: 'MiniMax 가 성공이라고 했지만 결과 주소를 주지 않아요(작업 기록 7일이 지남).' }; }
    }
    if (data.content?.video_url) mmUrlTask.set(urlKeyOf(String(data.content.video_url)), taskId);
    return { ok: true, data };
  } catch (e: any) {
    return { ok: false, status: 502, error: { code: 'network', message: e?.name === 'AbortError' ? 'MiniMax 가 제때 답하지 않았어요' : String(e?.message || e) } };
  } finally { clearTimeout(timer); }
}
// 새 결과 주소 — 성공한 작업이면 다시 물어 받는다(1분 기억, force 면 다시 묻는다). 못 받으면 ''.
const mmFresh = new Map<string, { at: number; url: string }>();
async function mmFreshUrl(taskId: string, force = false): Promise<string> {
  if (!mmReady() || !MM_TASK_RE.test(taskId)) return '';
  const c = mmFresh.get(taskId);
  if (c && !force && Date.now() - c.at < 60_000) return c.url;
  const q = await mmQuery(taskId, 10_000);
  const url = q.ok && q.data?.status === 'succeeded' ? String(q.data?.content?.video_url || '') : '';
  if (url) mmFresh.set(taskId, { at: Date.now(), url });
  return url;
}
// 보관(ncp.ts)이 원본 주소가 죽었다고 하면 — MiniMax 작업만 새 주소를 준다(보관 폴더 이름 = brandOf = 'minimax').
// ── Kling 조회 · 새 결과 주소 (26.12.15~, src/lib/kling.ts) — MiniMax 와 같은 짜임. 결과는 30일 보관 · 주소는 만료될 수 있어 다시 물으면 새 주소(문서) ──
let klRefreshAt = 0;
const klUrlTask = new Map<string, string>();   // 결과 주소(쿼리 뺌) → 작업 번호(이 실행 안) — 자동 다운로드가 죽은 주소를 받을 때
const klEndLogged = new Set<string>();
const isKlTask = (id: string, hint?: unknown) => KL_TASK_RE.test(id) && (taskToProject.get(id)?.provider === 'kling' || hint === 'kling');
async function klQuery(taskId: string, timeoutMs: number, modelHint = ''): Promise<MmQ> {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const r = await fetch(`${klBase()}/tasks?task_ids=${encodeURIComponent(taskId)}`, { headers: { Authorization: `Bearer ${klKey()}` }, signal: ac.signal });
    if (r.status === 401 && Date.now() - klRefreshAt > 10 * 60_000) { klRefreshAt = Date.now(); refreshKeys('Kling 401').catch(() => {}); }
    const j: any = await r.json().catch(() => null);
    const e = klErrorOf(j, r.status);
    if (e || !r.ok) return { ok: false, status: r.ok ? 502 : (r.status || 502), error: { code: e?.code ? `kl_${e.code}` : `http_${r.status}`, message: e?.message || '' } };
    // 문서: 단건 조회는 data[], 목록 조회는 data.result[] — 둘 다 읽는다.
    const list: any[] = Array.isArray(j?.data) ? j.data : Array.isArray(j?.data?.result) ? j.data.result : [];
    const t = list.find((x: any) => String(x?.id ?? '') === taskId);
    const tp = taskToProject.get(taskId);
    const model = tp?.model || (KL_MODEL_RE.test(modelHint) ? modelHint : '');
    if (!t) {
      // 없는 작업 — 30일이 지났거나 다른 계정 키. 만든 지 30일(한 시간 여유)이 안 됐으면 다른 까닭(키가 바뀜 등) — 닫으면 과금된 영상 · 보고를 잃는다.
      // 진행 중으로 두고 계속 묻는다. 만든 때를 모르면 만료로.
      const madeAt = taskProjectAt.get(taskId) || 0;
      if (madeAt && Date.now() - madeAt < KL_KEEP_MS - 3600_000) return { ok: true, data: { id: taskId, model, status: 'running', provider: 'kling', raw_status: 'not_found_young' } };
      return { ok: true, data: { id: taskId, model, status: 'expired', provider: 'kling', raw_status: 'not_found',
        error: { code: 'TaskNotFound', message: 'Kling 에서 이 작업을 더는 찾을 수 없어요(결과 보관 30일 · 다른 계정 키).' } } };
    }
    const data = klNormalize(t, model, tp?.kl);
    // 처음 성공을 본 때 한 줄 — 사용량 · 차감(billing) 모양 · 결과 주소 호스트(주소 전체 · 키는 안 적음). 시트 숫자 · 단가 대조에 쓴다.
    if (data.status === 'succeeded' && !klEndLogged.has(taskId)) {
      klEndLogged.add(taskId);
      let host = ''; try { host = new URL(String(data.content?.video_url || '')).host; } catch { /* 주소 없음 */ }
      const bill = Array.isArray(t.billing) ? t.billing.map((b: any) => `${b?.charge_type || '?'}:${b?.amount ?? '?'}${b?.currency ? ' ' + b.currency : ''}`).join(',') : '';
      console.log(`[Kling] 끝 ${taskId} · ${model} · 사용량 ${JSON.stringify(t.usage || {})} · 차감 ${bill || '없음'} · 주소 ${host || '없음'}`);
    }
    if (data.no_url) {
      const madeAt = taskProjectAt.get(taskId) || 0;
      if (!madeAt || Date.now() - madeAt > KL_KEEP_MS) { data.status = 'expired'; data.error = { code: 'MediaExpired', message: 'Kling 이 성공이라고 했지만 결과 주소를 주지 않아요(결과 보관 30일이 지남).' }; }
    }
    if (data.content?.video_url) klUrlTask.set(urlKeyOf(String(data.content.video_url)), taskId);
    return { ok: true, data };
  } catch (e: any) {
    return { ok: false, status: 502, error: { code: 'network', message: e?.name === 'AbortError' ? 'Kling 이 제때 답하지 않았어요' : String(e?.message || e) } };
  } finally { clearTimeout(timer); }
}
const klFresh = new Map<string, { at: number; url: string }>();
async function klFreshUrl(taskId: string, force = false): Promise<string> {
  if (!klReady() || !KL_TASK_RE.test(taskId)) return '';
  const c = klFresh.get(taskId);
  if (c && !force && Date.now() - c.at < 60_000) return c.url;
  const q = await klQuery(taskId, 10_000);
  const url = q.ok && q.data?.status === 'succeeded' ? String(q.data?.content?.video_url || '') : '';
  if (url) klFresh.set(taskId, { at: Date.now(), url });
  return url;
}
// ── FLUX 조회 · 새 결과 주소 (26.12.25~, src/lib/flux.ts) — MiniMax 와 같은 짜임. 결과 주소는 1시간 뒤 만료(문서) — 처음 성공을 본 순간 NCP 로 옮기므로(handleTaskStatus)
// 평소엔 상관없다. 완성 30분쯤 뒤부터는 다시 물어도 주소를 주지 않고 'Generating' 이라고만 답한다(실측 12/25) — flLostData 가 나이로 갈라 닫는다.
// 조회는 만들기가 준 polling_url 로(문서 — 지역 서버가 갈린다). 없거나 못 쓰는 주소면 /v1/get_result?id= 로.
let flRefreshAt = 0;
const flUrlTask = new Map<string, string>();   // 결과 주소(쿼리 뺌) → 작업 번호(이 실행 안) — 자동 다운로드가 죽은 주소를 받을 때
const flEndLogged = new Set<string>();
const flOddAt = new Map<string, number>();     // 이 작업의 답이 아닌 'error' 를 처음 본 때(이 실행 안)
const flSeenAt = new Map<string, number>();    // 성공을 처음 본 때(이 실행 안) — BFL 은 끝난 시각을 안 준다
const flAskedAt = new Map<string, number>();   // 만든 때를 모르는 작업을 처음 물은 때(이 실행 안)
// 격리 시험(가짜 서버)만 기다리는 시간을 줄일 수 있다.
const flStaleMs = () => (flTestBase() && Number(process.env.SEEDANCE_FL_STALE_MS)) || FL_STALE_MS;
/** 결과가 사라진 작업이면 닫는 답, 아니면 null. */
function flLostData(taskId: string, j: any, model: string): any {
  let from = taskProjectAt.get(taskId) || flAskedAt.get(taskId) || 0;
  if (!from) flAskedAt.set(taskId, from = Date.now());
  if (!flLost(j, Date.now() - from, flStaleMs())) return null;
  const fl = taskToProject.get(taskId)?.fl;
  // 끝났는지 · 값이 나갔는지 이제 알 수 없다 — 사람이 BFL 사용 내역과 맞춰 볼 수 있게 보낸 값을 남긴다.
  if (!flEndLogged.has(taskId)) { flEndLogged.add(taskId); console.warn(`[FLUX] 결과가 사라진 작업 ${taskId} · ${model} · ${fl ? `${fl.res} · ${fl.dur}초 · 레퍼런스 ${fl.refs} · 접수 크레딧 ${fl.cost ?? '모름'}` : '보낸 값 모름'} · 만든 지 ${Math.round((Date.now() - from) / 60_000)}분`); }
  return { id: taskId, model, status: 'expired', provider: 'bfl', raw_status: 'lost', error: { code: 'fl_lost', message: 'FLUX 결과를 받지 못했어요(완성된 영상을 30분쯤만 내줘요).' } };
}
const isFlTask = (id: string, hint?: unknown) => FL_TASK_RE.test(id) && (taskToProject.get(id)?.provider === 'bfl' || hint === 'bfl');
async function flQuery(taskId: string, timeoutMs: number, modelHint = ''): Promise<MmQ> {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const tp = taskToProject.get(taskId);
    const poll = tp?.fl?.poll && flPollUrlOk(tp.fl.poll, flTestBase()) ? tp.fl.poll : `${flBase()}/v1/get_result?id=${encodeURIComponent(taskId)}`;
    // 다른 곳으로 넘기는 답(3xx)은 따라가지 않는다 — 키가 딴 곳으로 나가지 않게.
    const r = await fetch(poll, { headers: { 'x-key': flKey(), accept: 'application/json' }, redirect: 'manual', signal: ac.signal });
    const j: any = await r.json().catch(() => null);
    const model = tp?.model || (FL_MODEL_RE.test(modelHint) ? modelHint : '');
    // ★ HTTP 보다 몸통의 status 가 먼저다 — 실패한 작업이 503 으로 온다(문서). 없는 작업은 404 + 'Task not found'(실측 12/25).
    if (!flHasStatus(j)) {
      const message = flErrorMessage(j);
      if (r.ok && j && typeof j === 'object' && j.status) return { ok: true, data: flLostData(taskId, j, model) || flNormalize(j, model, tp?.fl) };   // 모르는 상태 — 진행 중으로(하루까지)
      if (flKeyBad(r.status, message) && Date.now() - flRefreshAt > 10 * 60_000) { flRefreshAt = Date.now(); refreshKeys(`FLUX ${r.status}`).catch(() => {}); }
      return { ok: false, status: r.status >= 400 ? r.status : 502, error: { code: `fl_${r.status}`, message } };
    }
    // 'error' 라는데 이 작업의 답이 아니다(앞단의 일시 오류 몸통) — 닫지 않고 다시 묻는다. 만든 지 하루가 지났고 30분 넘게 계속 그러면 믿는다(끝없이 묻지 않게) —
    // 나이만 보면 주말에 꺼 뒀다 켠 첫 조회에서 잠깐의 503 하나로 과금된 영상을 버린다(12/25 검수).
    if (flFailTrusted(j, taskId)) flOddAt.delete(taskId);
    else if (!flOddAt.has(taskId)) flOddAt.set(taskId, Date.now());
    if (flOddAt.has(taskId) && (Date.now() - (taskProjectAt.get(taskId) || Date.now()) < FL_KEEP_MS || Date.now() - flOddAt.get(taskId)! < 30 * 60_000)) {
      return { ok: false, status: r.status >= 400 ? r.status : 502, error: { code: `fl_${r.status}`, message: flErrorMessage(j) || 'FLUX 가 잠시 답하지 못했어요' } };
    }
    if (flNotFound(j)) {
      // 막 만든 작업이 아직 안 보이거나 키가 바뀐 것일 수 있다 — 하루가 안 됐으면 진행 중으로 두고 계속 묻는다(닫으면 과금된 영상 · 보고를 잃는다).
      const madeAt = taskProjectAt.get(taskId) || 0;
      if (madeAt && Date.now() - madeAt < FL_KEEP_MS) return { ok: true, data: { id: taskId, model, status: 'running', provider: 'bfl', raw_status: 'not_found_young' } };
      // 만들어졌는지 · 값이 나갔는지 이제 알 수 없다 — 사람이 BFL 사용 내역과 맞춰 볼 수 있게 보낸 값을 남긴다.
      if (!flEndLogged.has(taskId)) { flEndLogged.add(taskId); console.warn(`[FLUX] 없는 작업 ${taskId} · ${model} · ${tp?.fl ? `${tp.fl.res} · ${tp.fl.dur}초 · 레퍼런스 ${tp.fl.refs}` : '보낸 값 모름'} · 만든 때 ${madeAt ? new Date(madeAt).toISOString() : '모름'} — 시트에 못 적음`); }
      return { ok: true, data: { id: taskId, model, status: 'expired', provider: 'bfl', raw_status: 'not_found',
        error: { code: 'TaskNotFound', message: 'FLUX(BFL)에서 이 작업을 더는 찾을 수 없어요(작업 기록이 지워졌거나 다른 계정 키).' } } };
    }
    const lost = flLostData(taskId, j, model);
    if (lost) return { ok: true, data: lost };
    const data = flNormalize(j, model, tp?.fl);
    if (!data.id) data.id = taskId;
    const madeAt = taskProjectAt.get(taskId) || 0;
    if (data.status === 'succeeded' || data.no_url) {
      if (!flSeenAt.has(taskId)) flSeenAt.set(taskId, Date.now());
      // 끝난 시각 칸이 없다 — 처음 본 때로 적는다. 앱을 꺼 뒀다 늦게 본 것(만든 지 1시간 넘음)은 만든 때로: 지금으로 적으면 다른 날 · 다른 주로 들어간다.
      const seen = flSeenAt.get(taskId)!;
      if (data.hw) data.hw.endAt = madeAt && seen - madeAt > FL_URL_MS ? madeAt : seen;
      if (!flEndLogged.has(taskId)) {
        flEndLogged.add(taskId);
        let host = ''; try { host = new URL(String(data.content?.video_url || '')).host; } catch { /* 주소 없음 */ }
        console.log(`[FLUX] 끝 ${taskId} · ${model} · ${tp?.fl ? `${tp.fl.res} · ${tp.fl.dur}초 · 레퍼런스 ${tp.fl.refs}` : '보낸 값 모름'} · 크레딧 ${data.hw?.credits ?? '없음'} · 주소 ${host || '없음'}`);
      }
    }
    if (data.no_url && (!madeAt || Date.now() - madeAt > FL_KEEP_MS)) { data.status = 'expired'; data.error = { code: 'MediaExpired', message: 'FLUX 가 성공이라고 했지만 결과 주소를 주지 않아요.' }; }
    if (data.content?.video_url) flUrlTask.set(urlKeyOf(String(data.content.video_url)), taskId);
    return { ok: true, data };
  } catch (e: any) {
    return { ok: false, status: 502, error: { code: 'network', message: e?.name === 'AbortError' ? 'FLUX 가 제때 답하지 않았어요' : String(e?.message || e) } };
  } finally { clearTimeout(timer); }
}
const flFresh = new Map<string, { at: number; url: string }>();
async function flFreshUrl(taskId: string, force = false): Promise<string> {
  if (!flReady() || !FL_TASK_RE.test(taskId)) return '';
  const c = flFresh.get(taskId);
  if (c && !force && Date.now() - c.at < 60_000) return c.url;
  const q = await flQuery(taskId, 10_000);
  const url = q.ok && q.data?.status === 'succeeded' ? String(q.data?.content?.video_url || '') : '';
  if (url) flFresh.set(taskId, { at: Date.now(), url });
  return url;
}
// ── Muse Video 2 조회 · 결과 받기 (26.12.25~, src/lib/meta.ts) ─────────────────────────────────────────
// 결과는 서명 주소가 아니라 GET /v1/videos/{id}/content — 받을 때마다 키가 필요하다(30일 보관). 그래서 이 주소는 서버 안에서만 쓰고(보관 · 재생 · 첫 장면),
// 화면에는 /api/media/<작업 번호> 를 준다. 키는 srcFetch 한 곳에서만, 그 모양의 주소에만 붙인다.
// 한도가 팀에 분당 20요청(모든 키가 같이 씀)이라 429 를 받으면 그동안 묻지 않는다(mtHoldUntil) — 카드는 '진행 중' 으로 남는다.
let mtRefreshAt = 0, mtHoldUntil = 0;
const mtEndLogged = new Set<string>();
const mtSeenAt = new Map<string, number>();    // 성공을 처음 본 때(이 실행 안) — 답에 끝난 시각이 없을 때만 쓴다
const mtMissAt = new Map<string, number>();    // '없는 작업' 이라는 답을 처음 본 때(이 실행 안)
const isMtTask = (id: string, hint?: unknown) => MT_TASK_RE.test(id) && !isAtlasTaskId(id) && (taskToProject.get(id)?.provider === 'meta' || hint === 'meta');
const mtHold = (r: Response) => {
  const s = Number(r.headers.get('retry-after'));
  mtHoldUntil = Math.max(mtHoldUntil, Date.now() + Math.min(120, Math.max(5, Number.isFinite(s) && s > 0 ? s : 30)) * 1000);
};
/** 결과 파일 받기. 메타의 결과 주소가 아니면 그냥 fetch 다. 다른 곳으로 넘기면(3xx) 키 없이 따라간다 — 키가 딴 곳으로 나가지 않게.
 *  patient: 뒤에서 도는 보관은 한도에 걸려 쉬는 중이거나 429 를 받으면 알려 준 만큼(45초까지) 한 번 기다린다. 더 길면 묻지 않고 429(보관은 다음 차례에 다시 — ncp held). */
async function srcFetch(url: string, init: { headers?: Record<string, string>; signal?: AbortSignal } = {}, patient = false): Promise<Response> {
  if (!mtContentUrlOk(url, mtTestBase()) || !mtReady()) return fetch(url, init);
  const ask = () => fetch(url, { ...init, redirect: 'manual', headers: { ...(init.headers || {}), Authorization: `Bearer ${mtKey()}` } });
  const drop = async (r: Response) => { try { await r.body?.cancel(); } catch { /* 버림 */ } };
  const rest = () => new Promise<void>((ok) => setTimeout(ok, Math.max(0, mtHoldUntil - Date.now())));
  const early = patient && Date.now() < mtHoldUntil;
  if (early) { if (mtHoldUntil - Date.now() > 45_000) return new Response(null, { status: 429 }); await rest(); }
  let r = await ask();
  if (mtKeyBad(r.status) && Date.now() - mtRefreshAt > 10 * 60_000) {
    mtRefreshAt = Date.now();
    if (await refreshKeys(`Meta ${r.status}`) && mtReady()) { await drop(r); r = await ask(); }
  }
  if (r.status === 429) {
    mtHold(r);
    if (patient && !early && mtHoldUntil - Date.now() <= 45_000) { await drop(r); await rest(); r = await ask(); }
  }
  for (let hop = 0; hop < 3 && r.status >= 300 && r.status < 400 && r.headers.get('location'); hop++) {
    const next = new URL(String(r.headers.get('location')), url);
    await drop(r);
    if (next.protocol !== 'https:' && !(mtTestBase() && next.protocol === 'http:' && next.hostname === '127.0.0.1')) throw new Error('Meta 가 받을 수 없는 주소로 넘겼어요');
    r = await fetch(next, { ...init, redirect: 'manual' });
  }
  return r;
}
async function mtQuery(taskId: string, timeoutMs: number, modelHint = ''): Promise<MmQ> {
  const held = { ok: false as const, status: 429, error: { code: 'mt_429', message: '메타의 분당 요청 한도라 잠시 뒤 다시 확인해요.' } };
  if (Date.now() < mtHoldUntil) return held;
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const tp = taskToProject.get(taskId);
    const model = tp?.model || (MT_MODEL_RE.test(modelHint) ? modelHint : '');
    const r = await fetch(`${mtBase()}${MT_PATH}/${encodeURIComponent(taskId)}`, { headers: { Authorization: `Bearer ${mtKey()}`, accept: 'application/json' }, redirect: 'manual', signal: ac.signal });
    const j: any = await r.json().catch(() => null);
    const madeAt = taskProjectAt.get(taskId) || 0;
    if (r.status === 429) { mtHold(r); return held; }
    if (r.status === 404 && (j?.error || !j)) {
      // 막 만든 작업이 아직 안 보이거나 키가 바뀐 것일 수 있다 — 하루가 안 됐거나, 하루가 지났어도 30분 넘게 계속 없다고 할 때까지는 진행 중으로 두고 묻는다(닫으면 과금된 영상을 잃는다).
      if (!mtMissAt.has(taskId)) mtMissAt.set(taskId, Date.now());
      if (madeAt && (Date.now() - madeAt < 24 * 3600_000 || Date.now() - mtMissAt.get(taskId)! < 30 * 60_000)) return { ok: true, data: { id: taskId, model, status: 'running', provider: 'meta', raw_status: 'not_found_young' } };
      if (!mtEndLogged.has(taskId)) { mtEndLogged.add(taskId); console.warn(`[Meta] 없는 작업 ${taskId} · ${model} · ${tp?.mt ? `${tp.mt.ratio} · ${tp.mt.dur}초 · 넣은 영상 ${tp.mt.inSec}초` : '보낸 값 모름'} · 만든 때 ${madeAt ? new Date(madeAt).toISOString() : '모름'} — 시트에 못 적음`); }
      return { ok: true, data: { id: taskId, model, status: 'expired', provider: 'meta', raw_status: 'not_found',
        error: { code: 'TaskNotFound', message: '메타에서 이 작업을 더는 찾을 수 없어요(보관 30일이 지났거나 다른 계정 키).' } } };
    }
    // 다른 작업의 답 · 앞단의 오류 몸통은 이 작업의 상태가 아니다 — 닫지 않고 다음에 다시 묻는다. 번호는 맞는데 모르는 상태면 진행 중으로(mtNormalize).
    if (!r.ok || (!mtIsJob(j, taskId) && String(j?.id ?? '') !== taskId)) {
      if (mtKeyBad(r.status) && Date.now() - mtRefreshAt > 10 * 60_000) { mtRefreshAt = Date.now(); refreshKeys(`Meta ${r.status}`).catch(() => {}); }
      return { ok: false, status: r.status >= 400 ? r.status : 502, error: { code: mtErrorCode(j) || `mt_${r.status}`, message: mtErrorMessage(j) || '메타가 이 작업의 상태를 주지 않았어요' } };
    }
    mtMissAt.delete(taskId);
    const data = mtNormalize(j, model, mtContentUrl(mtBase(), taskId), tp?.mt);
    if (data.status === 'succeeded') {
      if (!mtSeenAt.has(taskId)) mtSeenAt.set(taskId, Date.now());
      const seen = mtSeenAt.get(taskId)!;
      // 끝난 시각은 답의 completed_at. 없거나 말이 안 되면(앞날 · 만들기 전) 처음 본 때 — 앱을 꺼 뒀다 늦게 본 것은 만든 때로(다른 주로 들어가지 않게).
      if (data.hw && !(data.hw.endAt > 0 && data.hw.endAt <= Date.now() + 10 * 60_000 && data.hw.endAt >= madeAt - 10 * 60_000)) data.hw.endAt = madeAt && seen - madeAt > 3600_000 ? madeAt : seen;
      if (!mtEndLogged.has(taskId)) { mtEndLogged.add(taskId); console.log(`[Meta] 끝 ${taskId} · ${model} · ${data.ratio || '-'} · 만든 ${data.hw?.outSec ?? '?'}초 · 넣은 영상 ${data.hw?.inSec ?? '?'}초`); }
    }
    return { ok: true, data };
  } catch (e: any) {
    return { ok: false, status: 502, error: { code: 'network', message: e?.name === 'AbortError' ? '메타가 제때 답하지 않았어요' : String(e?.message || e) } };
  } finally { clearTimeout(timer); }
}
const mtFreshUrl = (taskId: string): string => (mtReady() && MT_TASK_RE.test(taskId) ? mtContentUrl(mtBase(), taskId) : '');
// 보관(ncp.ts)이 받을 때도 같은 길로(키 붙이기). 첫 장면은 ffmpeg 이 주소를 직접 읽으므로 키 대신 이 서버의 /api/media 를 준다(명령줄에 키가 남지 않게).
setSourceAccess({
  keyed: (url) => mtContentUrlOk(url, mtTestBase()),
  fetch: (url, init) => srcFetch(url, init, true),
  local: (taskId) => `http://127.0.0.1:${Number(process.env.PORT) || 3000}/api/media/${encodeURIComponent(taskId)}?provider=meta&ext=.mp4`,
});
// 보관(ncp.ts)이 원본 주소가 죽었다고 하면 — MiniMax · Kling · FLUX 작업만 새 주소를 준다(보관 폴더 이름 = brandOf).
setSourceRefresher(async (taskId, provider) => (provider === 'minimax' ? mmFreshUrl(taskId, true) : provider === 'kling' ? klFreshUrl(taskId, true) : provider === 'bfl' ? flFreshUrl(taskId, true) : ''));

// Map: BytePlus task id → R2 object keys uploaded for this task.
// extend_video can carry up to 3 videos, so this is string[] not string.
// Cleared on any terminal status (succeeded/failed/expired) or user cancel.
// The 1-day R2 lifecycle rule is the backstop if something slips through.
const taskToR2Keys = new Map<string, string[]>();

// Reference count per R2 key. output_count >= 2 sends the SAME R2 URL across N
// parallel tasks; if task A finishes first and we delete the object, tasks B/C
// can still be in BytePlus's internal fetch window and would fail. Each
// taskToR2Keys.set() bumps the count, each terminal-status delete decrements;
// the actual DeleteObject only fires when the count hits 0.
const r2KeyRefCount = new Map<string, number>();

// Where a user is told to go when a key is missing depends entirely on which platform
// they are on: Windows machines get their keys from the team's .bat files, Mac runs from
// source and reads a .env. Telling a Mac user to run "F:\api key\R2.bat" is worse than
// saying nothing — it sends them looking for a drive that does not exist.
const KEY_HELP = process.platform === 'win32'
  ? '  F:\\api key\\R2.bat 을 실행한 뒤 앱을 다시 켜세요.'
  : '  프로젝트 폴더의 .env 파일에 값을 채우세요. (맥_실행_가이드.md 참고)';

async function startServer() {
  if (PERSONAL) {
    const t0 = Date.now();
    const loaded = () => {
      const k = readPersonalKeys();
      const line = `내 키: BytePlus ${k.byteplus ? '있음' : '없음'} · R2 ${k.r2 ? '있음' : '없음'} · Gemini ${k.gemini ? '있음' : '없음'} (${personalStorageKind()}${Date.now() - t0 > 50 ? ` · ${Date.now() - t0}ms 기다림` : ''} · ${personalReadInfo})`;
      console.log(`[Personal] 개인판 — ${line}`);
      personalBootLog(line);
      checkCompanyKeyOnBoot(k);
    };
    if (ensurePersonalKeys()) loaded();
    else {
      // 키 파일을 아직 못 열었다 — 빈 키로 확정하지 않고 0.5초마다 다시(최대 30초). 그 사이 화면은 '불러오는 중'(status.pending).
      console.warn(`[Personal] 키 파일을 아직 못 엶(${personalLoadError}) — 다시 시도`);
      personalBootLog(`키 파일을 아직 못 엶(${personalLoadError}) — 다시 시도`);
      let tries = 0;
      const timer = setInterval(() => {
        tries++;
        if (ensurePersonalKeys()) { clearInterval(timer); personalBootLog(`${tries}번째에 열림`); loaded(); return; }
        if (Date.now() - t0 > 30000) {
          clearInterval(timer);
          // 끝내 못 열었다(다른 PC · 다른 Windows 계정에서 옮겨 온 파일 등) — 빈 키로 두고 다시 넣게 한다. 다시 넣으면 그 파일을 갈아 끼운다.
          personalLoaded = true;
          applyPersonalKeys({});
          personalRefused = '저장된 키를 이 PC 에서 열지 못했어요(다른 PC · 다른 Windows 계정에서 옮겨 온 파일일 수 있어요).\n설정 › 내 키 에서 다시 넣어 주세요.';
          console.warn(`[Personal] 키 파일을 30초 동안 못 엶 — 다시 넣게 함 (${personalLoadError})`);
          personalBootLog(`30초 동안 못 엶 — 다시 넣게 함 (${personalLoadError})`);
        }
      }, 500);
    }
  }
  // 저장된 키가 회사 팀 키면 지운다 — 넣을 때 게이트웨이에 못 물어봤거나(인터넷), 그 뒤 회사 키로 등록된 경우.
  function checkCompanyKeyOnBoot(k: PersonalKeys) {
    if (k.byteplus) void isCompanyKey(k.byteplus).then((company) => {
      if (company !== true) return;
      const cur = readPersonalKeys();
      if (cur.byteplus !== k.byteplus) return;
      delete cur.byteplus;
      try { writePersonalKeys(cur); } catch { /* 지우지 못해도 이번 실행에서는 안 쓴다 */ }
      applyPersonalKeys(cur);
      personalRefused = '저장돼 있던 BytePlus 키가 회사 팀 키여서 지웠어요.\n개인판에는 본인 BytePlus 계정에서 만든 키만 넣을 수 있어요.';
      console.warn('[Personal] 저장된 BytePlus 키가 회사 팀 키 — 지움');
    });
  }
  if (!PERSONAL && !apiKey()) {
    console.error('\n  [ERROR] SEEDANCE_API_KEY 가 설정되지 않았습니다.');
    console.error(KEY_HELP + '\n');
    process.exit(1);
  }
  if (!PERSONAL && !r2Ready()) {
    console.error('\n  [ERROR] R2_* 환경변수가 설정되지 않았습니다.');
    console.error(KEY_HELP);
    console.error('  필요한 변수: R2_ENDPOINT, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET\n');
    process.exit(1);
  }
  if (!PERSONAL) console.log(`[Tracker] Resolved team: ${teamName()}`);

  // R2 (S3-compatible) client. forcePathStyle: true so presigned URLs come out as
  // https://{account}.r2.cloudflarestorage.com/{bucket}/{key}?... — predictable for
  // extractR2Key below and the format Cloudflare recommends.
  // 게이트웨이가 실행 중에 R2 값을 바꾸면(관리자가 키 · 주소를 바꿈) 다음 호출부터 새 클라이언트로.
  let r2Cache: { sig: string; client: S3Client } | null = null;
  const r2 = (): S3Client => {
    const sig = `${r2Endpoint()}|${r2KeyId()}|${r2Secret()}`;
    if (!r2Cache || r2Cache.sig !== sig) {
      r2Cache = {
        sig,
        client: new S3Client({
          region: 'auto',
          endpoint: r2Endpoint(),
          credentials: { accessKeyId: r2KeyId(), secretAccessKey: r2Secret() },
          forcePathStyle: true,
        }),
      };
    }
    return r2Cache.client;
  };
  // R2 가 '키가 틀렸다' 고 했나 — 게이트웨이에서 다시 받아 한 번만 다시 해 본다.
  const r2AuthError = (e: any) => /InvalidAccessKeyId|SignatureDoesNotMatch|InvalidToken|AccessDenied/.test(String(e?.name || e?.Code || '')) || e?.$metadata?.httpStatusCode === 403;

  const r2Hostname = () => {
    try { return new URL(r2Endpoint()).hostname; } catch { return ''; }
  };

  function isR2Url(url: string): boolean {
    try { return new URL(url).hostname === r2Hostname(); } catch { return false; }
  }

  // Pulls the object key from a path-style R2 URL.
  // Returns null for anything that isn't a /{bucket}/{key} layout.
  function extractR2Key(url: string): string | null {
    try {
      const u = new URL(url);
      const prefix = `/${r2Bucket()}/`;
      if (u.pathname.startsWith(prefix)) {
        return decodeURIComponent(u.pathname.slice(prefix.length));
      }
      return null;
    } catch { return null; }
  }

  function scheduleR2Delete(taskId: string) {
    const keys = taskToR2Keys.get(taskId);
    if (!keys || keys.length === 0) return;
    taskToR2Keys.delete(taskId);
    for (const key of keys) {
      const remaining = (r2KeyRefCount.get(key) || 1) - 1;
      if (remaining > 0) {
        r2KeyRefCount.set(key, remaining);
        console.log(`[R2] keep ${key} (still ref'd by ${remaining} task(s))`);
        continue;
      }
      r2KeyRefCount.delete(key);
      r2().send(new DeleteObjectCommand({ Bucket: r2Bucket(), Key: key }))
        .then(() => console.log(`[R2] deleted ${key}`))
        .catch(err => console.warn(`[R2] delete failed for ${key}:`, err.message));
    }
  }

  // 아직 못 보낸 카드가 R2 파일을 붙잡는다(26.11.25~) — ×N 카드는 같은 R2 주소를 쓴다. 하나가 먼저 끝나 파일을 지우면
  // BytePlus 대기열(429)이나 자동 인증을 기다리던 나머지는 '파일을 못 받음' 으로 실패한다. 태스크처럼 센다(열쇠 hold:카드id).
  // 놓을 때: 보냈으면 바로(진짜 태스크가 이미 세고 있다), 못 보내고 끝났으면 1분 뒤(같은 파일로 막 나가던 요청이 있을 수 있다).
  const holdTimers = new Map<string, ReturnType<typeof setTimeout>>();
  function holdR2(id: string, urls: string[]) {
    const t = holdTimers.get(id);
    if (t) { clearTimeout(t); holdTimers.delete(id); }
    if (taskToR2Keys.has(`hold:${id}`)) return;
    const keys = [...new Set(urls.filter(isR2Url).map(extractR2Key).filter((k): k is string => !!k))];
    if (!keys.length) return;
    taskToR2Keys.set(`hold:${id}`, keys);
    for (const k of keys) r2KeyRefCount.set(k, (r2KeyRefCount.get(k) || 0) + 1);
  }
  function releaseR2(id: string, sent: boolean) {
    if (!taskToR2Keys.has(`hold:${id}`) || holdTimers.has(id)) return;
    if (sent) return scheduleR2Delete(`hold:${id}`);
    const t = setTimeout(() => { holdTimers.delete(id); scheduleR2Delete(`hold:${id}`); }, 60_000);
    t.unref?.();
    holdTimers.set(id, t);
  }

  const app = express();
  const PORT = Number(process.env.PORT) || 3000;

  // ★ 다른 출처에서 온 요청은 서버가 거절한다(26.10.301~). 예전에는 cors() 로 아무 웹사이트나 이 로컬 API 를
  //   부를 수 있었다(같은 PC 브라우저에 열린 페이지가 기록을 읽고 · 파일을 쓰고 · 지울 수 있었다). CORS 헤더만
  //   빼면 '응답을 못 읽게' 될 뿐 요청 자체는 실행되므로(단순 POST 는 미리 묻지도 않는다) 여기서 끊는다.
  //   - Origin 이 붙어 오면 이 서버 자신(localhost · 127.0.0.1 + 같은 포트)이어야 한다. 앱 화면이 그렇다.
  //   - Sec-Fetch-Site 가 cross-site · same-site 면 거절(다른 사이트가 <img> · <form> 으로 부르는 경우).
  //   - 둘 다 없으면 통과 — Electron 메인 프로세스의 fetch, 주소창 직접 입력(none), curl 같은 같은 PC 도구.
  const SELF_ORIGINS = new Set([`http://localhost:${PORT}`, `http://127.0.0.1:${PORT}`]);
  app.use((req, res, next) => {
    const origin = req.headers.origin;
    const site = String(req.headers['sec-fetch-site'] || '');
    if ((origin && !SELF_ORIGINS.has(origin)) || site === 'cross-site' || site === 'same-site') {
      console.warn(`[Security] 다른 출처의 요청을 거절: ${req.method} ${req.path} (origin=${origin || '-'}, site=${site || '-'})`);
      return res.status(403).json({ error: 'cross-origin request refused' });
    }
    next();
  });
  // 에이전트 입구(/api/agent/*)는 몸통 1MB 까지(26.11.1802~) — 프롬프트 5만 자(한글이면 약 150KB)를 넉넉히 넘는다. 200MB 를 그대로 받던 때는
  // PowerShell 객체 프롬프트(-Depth 6, 4,700만 자)도 다 읽은 뒤에야 거절했다(나노바나나 11/18 사고, 격리 시험 minitestps-probe.ps1).
  // 여기서 먼저 읽으면 아래 전역 express.json 은 이미 읽은 몸통을 건너뛴다(req._body).
  // ★ 개인판은 에이전트(MCP) 연결을 받지 않는다(26.11.2301~, 사용자 결정 2026-11-23 "개인판엔 MCP 못붙게"). status · manual · jobs ·
  //   commands · sent 전부 — 설명서가 사용법을 스스로 알려 주므로 열어 두면 MCP 가 아니어도 아무 에이전트나 붙는다. 화면도 개인판에선
  //   작업함을 들르지 않는다(ChatArea). MCP 스크립트는 /api/team('개인') · /api/personal/status 로 판을 먼저 가려 멈춘다 — 그 둘의 모양은 바꾸지 말 것.
  if (PERSONAL) {
    app.use('/api/agent', (_req, res) => {
      res.status(403).json({ error: '개인판은 에이전트(MCP) 연결을 받지 않습니다 — 회사판에서 쓰세요.', code: 'personal_edition' });
    });
  }
  app.use('/api/agent', express.json({ limit: '1mb' }));
  app.use('/api/agent', (err: any, _req: any, res: any, next: any) => {
    if (err?.type === 'entity.too.large') return res.status(413).json({ error: `요청이 너무 큽니다(1MB 까지) — 프롬프트는 ${AGENT_LIMITS.prompt.toLocaleString()}자까지입니다. ${POWERSHELL_HINT}`, code: 'body_too_large' });
    if (err?.type === 'entity.parse.failed') return res.status(400).json({ error: '요청 몸통을 JSON 으로 읽지 못했습니다.', code: 'bad_json' });
    next(err);
  });
  app.use(express.json({ limit: '200mb' }));

  // Download proxy (SSRF-safe: BytePlus CDN · 알리바바 결과 저장소만)
  const ALLOWED_DOWNLOAD_HOSTS = ['bytepluses.com', 'byteplus.com', 'bytedance.com', 'volccdn.com', 'volces.com', 'ibytedtos.com', 'volceapplog.com'];
  // 알리바바(HappyWan) 결과 주소 — 실측 12/8: dashscope-463f.oss-accelerate.aliyuncs.com. aliyuncs.com 전체를 열지 않고 결과 버킷 모양만.
  const ALIBABA_RESULT_HOST = /^dashscope-[a-z0-9-]+\.oss[a-z0-9-]*\.aliyuncs\.com$/;
  // 점 경계로 본다(26.12.08~) — 예전 endsWith(d) 는 'evilbyteplus.com' 같은 이름도 통과시켰다.
  // Atlas Cloud(개인판 26.12.9~) 결과 — 모델 페이지 예시 static.atlascloud.ai. atlascloud.ai 아래만(점 경계).
  const ATLAS_RESULT_DOMAIN = 'atlascloud.ai';
  // MiniMax(26.12.12~) 결과 — 문서 예시의 두 호스트만 정확히(mmResultHostOk, 미확인). 격리 시험은 가짜 서버(SEEDANCE_MINIMAX_BASE 가 127.0.0.1 일 때만 그 호스트).
  const mmTestHost = () => { const b = mmBase(); return b === MM_BASE_DEFAULT ? '' : new URL(b).hostname; };
  // Kling(26.12.15~) 결과 — klingai.com 아래만(점 경계, 진짜 호스트 미확인). 격리 시험은 가짜 서버(SEEDANCE_KLING_BASE 가 127.0.0.1 일 때만).
  const klTestHost = () => { const b = klBase(); return b === KL_BASE_DEFAULT ? '' : new URL(b).hostname; };
  const downloadHostOk = (h: string) => ALLOWED_DOWNLOAD_HOSTS.some(d => h === d || h.endsWith('.' + d)) || ALIBABA_RESULT_HOST.test(h)
    || mmResultHostOk(h) || (!!mmTestHost() && h === mmTestHost())
    || klResultHostOk(h) || (!!klTestHost() && h === klTestHost())
    // FLUX(26.12.25~) 결과 — delivery.<지역>.bfl.ai(문서: 지역 이름이 바뀔 수 있음). bfl.ai 아래만(점 경계) · 격리 시험은 가짜 서버.
    || flHostOk(h) || (!!flTestBase() && h === new URL(flTestBase()).hostname)
    || (PERSONAL && (h === ATLAS_RESULT_DOMAIN || h.endsWith('.' + ATLAS_RESULT_DOMAIN) || atlasResultHosts.has(h)));

  // ── 원격 응답을 손님에게 흘려 주기(26.12.18~ /api/download · /api/media · /preview 가 같이 쓴다) ──
  // Readable.fromWeb(body).pipe(res) 는 ~70KB/s 로 막힌다(아래 /api/download 주석) — 1GB mov · 4K 를 그 길로 흘리던 /api/media 가
  // 카드에서 '못 불러옴' 으로 끝나던 까닭 중 하나였다. 손으로 퍼 나르고, 그 밖에 —
  //   · 손님이 끊으면(카드를 넘김 · <video> 가 다른 Range 로 옮김) 원격도 끊는다. 예전엔 원격이 끝까지 흘렀다.
  //   · 원격이 도중에 끊기면 응답을 부순다 — 끝난 척 end() 하면 <video> · 받기가 잘린 파일을 다 받은 줄 안다. 예전 pipe 는 그 오류를
  //     아무도 받지 않았다(응답은 영영 안 끝나고, 처리 안 된 오류).
  //   · idleMs 동안 한 바이트도 안 오면(헤더를 기다리는 동안 포함) 멈춘 것으로 보고 같이 끊는다 — 화면이 다음 단으로 갈 수 있게.
  type Upstream = { signal: AbortSignal; kick: () => void; stop: () => void };
  function upstreamFor(res: express.Response, idleMs: number): Upstream {
    const ac = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = () => clearTimeout(timer);
    const kick = () => { stop(); timer = setTimeout(() => ac.abort(new Error(`원격이 ${idleMs / 1000}초 동안 멈춤`)), idleMs); };
    res.on('close', () => { stop(); if (!res.writableEnded) ac.abort(new Error('손님이 끊음')); });
    kick();
    return { signal: ac.signal, kick, stop };
  }
  // 상태 · 형식 · 길이 · 캐시 헤더는 원격 본문의 첫 조각이 온 뒤에 단다(head) — 첫 바이트 전에 끊기면 502 JSON 에 video/mp4 ·
  // Content-Length · immutable 이 남았다(26.12.18 검수). 502 를 보내기 전에는 미리 단 것도 걷는다.
  const MEDIA_HEADERS = ['content-type', 'content-length', 'content-range', 'accept-ranges', 'etag', 'last-modified', 'cache-control', 'content-disposition'];
  const stripMediaHeaders = (res: express.Response) => { if (!res.headersSent) for (const h of MEDIA_HEADERS) res.removeHeader(h); };
  async function pumpBody(res: express.Response, body: ReadableStream<Uint8Array>, up: Upstream, label: string, head: () => void) {
    const reader = body.getReader();
    let started = false;
    const start = () => { if (!started) { started = true; head(); } };
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        up.kick();
        if (res.destroyed) { try { await reader.cancel(); } catch { /* 버림 */ } return; }
        start();
        if (!res.write(Buffer.from(value))) {
          // 손님이 끊긴 채 drain 을 기다리면 영영 안 온다 — close 도 같이 본다.
          // 손님이 안 읽는 동안(멈춰 둔 <video> 는 버퍼가 차면 읽기를 쉰다)은 원격 멈춤이 아니다 — 시계를 세운다.
          up.stop();
          await new Promise<void>(resolve => {
            const go = () => { res.off('drain', go); res.off('close', go); resolve(); };
            res.on('drain', go); res.on('close', go);
          });
          up.kick();
        }
      }
      up.stop();
      start();   // 빈 본문
      if (!res.destroyed) res.end();
    } catch (e: any) {
      up.stop();
      try { await reader.cancel(); } catch { /* 이미 끊김 */ }
      if (!res.destroyed && !/손님이 끊음/.test(String(e?.message || e?.cause?.message || ''))) console.warn(`[${label}] 원격 끊김: ${e?.message || e}`);
      if (!res.headersSent) { stripMediaHeaders(res); try { res.status(502).json({ error: `${label}: 원격이 끊겼어요` }); } catch { /* 닫힘 */ } }
      else res.destroy();
    }
  }

  app.get('/api/download', async (req, res) => {
    const { url, filename, check } = req.query;
    if (!url || typeof url !== 'string') return res.status(400).json({ error: 'Missing url' });

    try {
      const parsed = new URL(url);
      if (!downloadHostOk(parsed.hostname)) {
        return res.status(403).json({ error: 'Domain not allowed' });
      }
    } catch { return res.status(400).json({ error: 'Invalid URL' }); }

    // Check mode: tiny Range GET to verify URL liveness (BytePlus signed URLs only allow GET)
    if (check) {
      try {
        const probe = await fetch(url, { headers: { Range: 'bytes=0-0' } });
        return res.status(probe.ok || probe.status === 206 ? 200 : probe.status).end();
      } catch { return res.status(502).end(); }
    }

    // 받기는 느린 CDN 도 끝까지 기다린다 — 멈춤 판정은 보관 다운로드와 같은 60초.
    const up = upstreamFor(res, 60_000);
    try {
      let response = await fetch(url, { signal: up.signal });
      // MiniMax 결과 주소가 죽었으면(403 · 410 — 시간 제한) 그 작업을 다시 물어 새 주소로 한 번 더(26.12.12~). 이 실행에서 조회로 본 주소만(mmUrlTask).
      if (response.status === 403 || response.status === 410) {
        const tid = mmUrlTask.get(urlKeyOf(url)), ktid = tid ? '' : klUrlTask.get(urlKeyOf(url)), ftid = tid || ktid ? '' : flUrlTask.get(urlKeyOf(url));
        const fresh = tid ? await mmFreshUrl(tid, true) : ktid ? await klFreshUrl(ktid, true) : ftid ? await flFreshUrl(ftid, true) : '';
        if (fresh && fresh !== url) {
          try { if (downloadHostOk(new URL(fresh).hostname)) { try { await response.body?.cancel(); } catch { /* 버림 */ } response = await fetch(fresh, { signal: up.signal }); } } catch { /* 주소가 아니면 처음 답 그대로 */ }
        }
      }
      if (!response.ok) { up.stop(); try { await response.body?.cancel(); } catch { /* 버림 */ } return res.status(response.status).json({ error: response.statusText }); }

      const ctype = response.headers.get('content-type') || 'application/octet-stream';
      const cl = response.headers.get('content-length');
      const head = () => {
        res.setHeader('Content-Type', ctype);
        res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent((filename as string) || 'download.mp4')}`);
        if (cl) res.setHeader('Content-Length', cl);
      };

      if (!response.body) { up.stop(); return res.status(500).end(); }

      // Pump the web-stream reader MANUALLY to the client (pumpBody). Two constraints must both hold:
      //  1) FULL SPEED — `Readable.fromWeb(response.body).pipe(res)` throttles to ~70KB/s (a
      //     pathology in the web-stream → http.ServerResponse backpressure adapter). Manual
      //     `reader.read()` + `res.write()` avoids that adapter entirely → ~4MB/s.
      //  2) PROGRESSIVE — bytes must start flowing immediately. Buffering the whole file first
      //     (`await response.arrayBuffer()`) delayed the FIRST byte until the entire upstream
      //     download finished. Under Electron `webContents.downloadURL`, the response headers
      //     then arrived only at the very end, so `will-download` never fired early → no progress
      //     gauge, and large/slow videos timed out mid-wait → download silently failed.
      // Manual streaming satisfies both: full speed AND first byte out immediately.
      // 26.12.18~ 도중에 끊기면 end() 가 아니라 부순다(pumpBody) — 예전엔 잘린 파일이 '받기 완료' 로 남았다.
      await pumpBody(res, response.body as any, up, 'Download', head);
    } catch (error: any) {
      up.stop();
      console.error('[Download] fetch error:', error.message);
      if (!res.headersSent) { stripMediaHeaders(res); res.status(500).json({ error: error.message }); }
      else res.destroy();
    }
  });

  // Media cache directory for video/audio reuse. In Electron production, main.cjs
  // injects MEDIA_CACHE_DIR pointing at app.getPath('userData')/media-cache so the
  // cache survives auto-updates. In dev or other runtimes we fall back to cwd.
  const CACHE_DIR = process.env.MEDIA_CACHE_DIR || path.join(process.cwd(), 'media-cache');
  if (!fs.existsSync(CACHE_DIR)) fs.mkdirSync(CACHE_DIR, { recursive: true });
  console.log(`[Cache] Using ${CACHE_DIR}`);

  // ── 어셋 라이브러리 원본 (26.9.3001~) ────────────────────────────────────────
  // 라이브러리 이미지의 원본 바이트는 여기에 파일로 한 번만 둔다. 이름 = 내용 md5 앞 12자리 + 확장자
  // (media-cache 의 cacheId 와 같은 꼴) — 같은 그림은 컬렉션이 몇 개든 파일 하나다.
  // 예전에는 원본을 base64 로 화면(렌더러) 메모리에 통째로 들고 있었다. 2026-09-28 에 112개가
  // 1.38GB 였고, 백업이 돌 때마다 그걸 한 벌 더 만들다 렌더러가 죽었다(최대 5.5GB).
  // ★ media-cache 와 다른 폴더인 이유: 거기는 30일 프루너·"캐시 비우기" 가 통째로 지운다.
  //   이 폴더는 아무도 자동으로 지우지 않는다. 원본이 사는 유일한 곳이기 때문이다.
  // ★ 전송·복사·공유 팩은 언제나 이 원본 바이트 그대로 나간다. preview/ 의 JPG 는 화면용일 뿐이다.
  const LIB_DIR = process.env.ELEMENT_LIBRARY_DIR || path.join(process.cwd(), 'element-library');
  const LIB_PREVIEW_DIR = path.join(LIB_DIR, 'preview');
  fs.mkdirSync(LIB_PREVIEW_DIR, { recursive: true });
  console.log(`[Library] Using ${LIB_DIR}`);

  // ★ media-cache 에는 캐시 파일만 있는 게 아니다. 앱의 작은 원장 네 개가 같이 산다.
  //   30일 프루너와 "캐시 비우기" 버튼은 디렉터리를 통째로 훑어 지우기 때문에, 막아두지
  //   않으면 이것들까지 함께 사라진다. 각각 잃었을 때 실제로 일어나는 일:
  //     task-project.json       크레딧 사용량이 어느 프로젝트 것인지 몰라진다
  //     element-pack-index.json 만료된 R2 공유 팩을 영영 못 지운다 (용량 누수)
  //     media-index.json        taskId → NCP 객체 위치를 잃는다
  //     ncp-archive-queue.json  아직 못 올린 영상을 잊는다 → 24시간 뒤 조용히 유실
  //     ncp-archive-dead.json   만료된 링크를 매 실행마다 다시 두드린다
  //   캐시 파일(영상·이미지 사본)은 지워도 NCP 가 받쳐주지만, 이 원장들은 대체물이 없다.
  const CONTROL_FILES = new Set([
    'task-project.json',
    'element-pack-index.json',
    'media-index.json',
    'ncp-archive-queue.json',
    'ncp-archive-dead.json',
    // 영상 안 C2PA 고유번호 → taskId(26.10.801~, ncp.ts). 영상 사본이 30일 뒤 지워져도 이름 바꾼 옛 영상을 찾는 단서.
    'c2pa-index.json',
  ]);

  initNcpIndex(CACHE_DIR);
  initNcpQueue(CACHE_DIR);
  initC2paIndex(CACHE_DIR);

  // ★ NCP 는 R2 와 같은 급의 필수 의존성으로 취급한다 — 없으면 앱이 켜지지 않는다.
  //
  // 없어도 "생성"은 멀쩡히 되기 때문에 게이트가 없으면 위험하다. R2.bat 을 안 돌린 PC,
  // 옛 R2 키가 남은 PC, 시계가 틀어진 PC 는 아무 경고 없이 잘 돌아가는 것처럼 보이다가
  // 24시간 뒤에 그날 만든 영상이 통째로 사라진다. 그때는 손쓸 방법이 없다.
  // 켜지지 않는 쪽이 조용히 유실되는 쪽보다 낫다.
  //
  // 대신 한 번 실패로 막지는 않는다. R2 검사와 달리 이건 네트워크를 타므로 순간적인
  // 실패가 있을 수 있어, 3초 간격으로 세 번 더 시도한 뒤에 포기한다.
  if (!PERSONAL) {
    let ncpOk = await ensureNcp();
    for (let i = 1; i <= 3 && !ncpOk; i++) {
      console.log(`  [NCP] 보관소 연결 재시도 ${i}/3...`);
      await new Promise(r => setTimeout(r, 3000));
      resetNcpBackoff();
      ncpOk = await ensureNcp();
    }
    if (!ncpOk) {
      console.error('\n  [ERROR] NCP 보관소에 연결하지 못했습니다.');
      console.error(`  ${lastNcpError()}`);
      console.error('\n  이 연결이 없으면 만든 영상이 24시간 뒤 사라집니다.');
      console.error('  그래서 앱을 켜지 않고 멈춥니다.\n');
      process.exit(1);
    }
    void drainArchive();
  } else void drainArchive();
  // 실패한 보관은 큐에 남는다. 다음 생성이 없어도 스스로 다시 시도하도록 주기적으로 깨운다.
  // 로컬 사본이 이미 있으면 원본 URL 이 죽은 뒤에도 성공할 수 있으므로 포기시키지 않는다.
  setInterval(() => { void drainArchive(); }, 10 * 60 * 1000).unref?.();

  // 이미 보관된 것들의 썸네일을 로컬로 확보한다. 영상이 NCP 에서 사라진 뒤에도
  // 무엇이었는지는 남아야 하는데, 사라진 뒤에는 받아올 곳이 없기 때문이다.
  // 기동을 막지 않도록 조금 늦춰 시작하고, 실패해도 조용히 넘어간다.
  if (!PERSONAL) setTimeout(() => { void backfillPosters().catch(() => {}); }, 20000).unref?.();

  // Cleanup files older than 30 days — mtime-based. Every cache READ/dedup-hit
  // refreshes mtime (touchCache below), so actively reused references never
  // age out; only genuinely unused files get pruned here.
  //
  // ★ "Reused" is not the same as "still referenced by the history", and for two months
  // this pruner could not tell the difference. Looking at an old message shows the 80px
  // thumbnail stored ON the message — media-cache is never read, so nothing is touched,
  // so the original ages out while the message that needs it sits right there.
  // Measured on the real library before the fix (2026-07-31): 199 files / 1.76GB, of which
  // 162 were referenced by NOTHING, while 68 of the 105 originals the message history does
  // reference had already been deleted. It was keeping the junk and dropping the record.
  // The fix is /api/cache/keep below: the client tells us, once per launch, which ids the
  // history still points at, and those get their clock reset. Unreferenced staging files
  // still age out exactly as before.
  const CACHE_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
  // ★ 12/21 — 켤 때 그 자리에서 statSync 로 하나씩 훑던 것을 15초 뒤 비동기로 돌린다. 설치본은 서버가 창과 같은 메인 스레드에서
  //   돌아서, 파일 수천 개를 멈춘 채로 훑으면 켜자마자 창 · 서버가 같이 굳었다(사용자 PC 캐시 약 4천 개 — 켜고 약 40초).
  //   자세한 사정은 아래 '캐시 합계' 주석. 15초 뒤라 그사이 화면의 keep(기록이 가리키는 원본 시계 되감기)이 먼저 닿는다.
  setTimeout(() => { void (async () => {
    const now = Date.now();
    let names: string[] = [];
    try { names = await fs.promises.readdir(CACHE_DIR); } catch { return; }
    await eachLimited(names, 2, async (f) => {
      if (CONTROL_FILES.has(f)) return;
      const fp = path.join(CACHE_DIR, f);
      const st = await fs.promises.stat(fp).catch(() => null);
      // 폴더는 건너뛴다. 이유가 둘이다.
      //   1) posters/ 는 여기서 지우면 안 된다 — 썸네일은 영상보다 오래 남아야 한다.
      //   2) unlink 는 폴더에 EPERM 을 던진다 — 예전엔 그 예외가 루프 바깥 try 에 잡혀 나머지 정리가 통째로 멈췄다.
      if (!st || st.isDirectory()) return;
      // 하나를 못 지워도(재생 중인 사본 — 윈도우 EBUSY) 나머지는 계속 지운다(eachLimited 가 하나씩 넘긴다).
      if (now - st.mtimeMs > CACHE_MAX_AGE_MS) { await fs.promises.unlink(fp); console.log(`[Cache] Deleted old file: ${f}`); }
    });
  })(); }, 15_000).unref?.();

  // 일을 동시에 n 개까지만 돌린다 — 파일 수천 개를 비동기로 훑을 때. fs.promises 는 libuv 스레드(기본 4개)에서 도는데,
  // 그걸 다 차지하면 영상 · 썸네일 읽기(/api/cache/:id · /api/media)가 줄을 선다. 하나가 실패해도 나머지는 계속한다.
  async function eachLimited<T>(items: T[], n: number, fn: (x: T) => Promise<void>): Promise<void> {
    let i = 0;
    const worker = async () => { while (i < items.length) { const x = items[i++]; try { await fn(x); } catch { /* 하나 실패는 넘어간다 */ } } };
    await Promise.all(Array.from({ length: Math.max(1, Math.min(n, items.length)) }, worker));
  }

  // LRU lifetime extension: any use of a cache entry resets its 30-day clock
  function touchCache(cachePath: string) {
    try { const now = new Date(); fs.utimesSync(cachePath, now, now); } catch { /* best-effort */ }
  }

  function mimeFromExt(ext: string): string {
    const v = ext.toLowerCase();
    // video
    if (v === '.mp4' || v === '.m4v') return 'video/mp4';
    if (v === '.mov') return 'video/quicktime';
    if (v === '.webm') return 'video/webm';
    // image
    if (v === '.jpg' || v === '.jpeg') return 'image/jpeg';
    if (v === '.png') return 'image/png';
    if (v === '.webp') return 'image/webp';
    if (v === '.gif') return 'image/gif';
    if (v === '.bmp') return 'image/bmp';
    if (v === '.tif' || v === '.tiff') return 'image/tiff';
    // audio
    if (v === '.wav') return 'audio/wav';
    if (v === '.mp3') return 'audio/mpeg';
    if (v === '.m4a') return 'audio/mp4';
    if (v === '.ogg') return 'audio/ogg';
    return 'application/octet-stream';
  }

  // Upload to R2 → returns a presigned GET URL (12h) BytePlus can fetch directly.
  // Key is unique-per-upload: same source video reused across tasks gets fresh keys,
  // so deleting task A's object never breaks task B that hasn't fetched yet.
  // 레퍼런스로 BytePlus 에 보낼 바이트 — 앱이 받은 영상 끝의 생성 설정 상자(FWSD)를 뗀 원본(26.11.2301~, src/lib/settings-box-strip.ts).
  // 실존 인물 얼굴이 든 영상은 '같은 계정의 원본 결과물' 일 때만 받아 준다(신뢰 결과물). 캐시 파일 · cacheId 는 그대로 — 올리는 바이트만.
  function originalBytesForByteplus(buf: Buffer, label: string): Buffer {
    const { bytes, stripped } = stripSettingsBoxes(buf);
    if (stripped) console.log(`[Re-upload] 생성 설정 상자 ${stripped}B 떼고 올림(원본 그대로) — ${label}`);
    return bytes;
  }
  // R2 에 올린 파일이 이 PC 캐시의 무엇인가(이 실행 안, 26.12.25~) — 메타로 보낼 영상을 맞출 때 방금 올린 것을 다시 내려받지 않게.
  const r2LocalFile = new Map<string, string>();
  function rememberR2File(url: string, file: string) {
    const k = extractR2Key(url);
    if (!k) return;
    if (r2LocalFile.size >= 500) r2LocalFile.delete(r2LocalFile.keys().next().value as string);
    r2LocalFile.set(k, file);
  }
  async function uploadToR2(fileBuffer: Buffer, filename: string, opts?: { expiresIn?: number; contentType?: string; contentDisposition?: string }): Promise<string> {
    if (!r2Ready()) throw new Error(PERSONAL ? 'R2 가 없어요 — 설정 패널 › 내 키 › R2 를 넣어 주세요.' : 'R2 설정이 없습니다.');
    const ext = path.extname(filename) || '.mp4';
    const safeBase = path
      .basename(filename, ext)
      .replace(/[^a-zA-Z0-9_-]/g, '_')
      .slice(0, 40) || 'file';
    const hash = crypto.createHash('md5').update(fileBuffer).digest('hex').slice(0, 8);
    const key = `${safeBase}-${hash}-${Date.now()}${ext}`;

    const put = () => r2().send(new PutObjectCommand({
      Bucket: r2Bucket(),
      Key: key,
      Body: fileBuffer,
      ContentType: opts?.contentType || mimeFromExt(ext),
      ...(opts?.contentDisposition ? { ContentDisposition: opts.contentDisposition } : {}),
    }));
    try { await put(); }
    catch (e: any) {
      if (!r2AuthError(e) || !(await refreshKeys('R2 ' + (e?.name || '403')))) throw e;
      await put();
    }

    const url = await getSignedUrl(
      r2(),
      new GetObjectCommand({ Bucket: r2Bucket(), Key: key }),
      { expiresIn: opts?.expiresIn ?? 12 * 60 * 60 }, // default 12h — covers a generation wait
    );
    return url;
  }

  // ─── Element asset-pack sharing ───
  // Client POSTs a JSON bundle (asset metadata + base64 images). We host it on R2
  // under the element-packs/ prefix and return a 24h download link. Two layers of
  // lifecycle: (1) the presigned URL controls ACCESS — dead after 24h, reusable
  // any number of times within; (2) a persisted index + boot/hourly sweep DELETEs
  // the R2 object after 24h so nothing accumulates. The sweep uses the same
  // object-delete permission as upload (more reliable than bucket lifecycle, and
  // no bucket-wide config that could touch generation media).
  const PACK_PREFIX = 'element-packs/';
  const PACK_TTL_MS = 24 * 60 * 60 * 1000;
  const PACK_INDEX = path.join(CACHE_DIR, 'element-pack-index.json');
  const loadPackIndex = (): { key: string; createdAt: number }[] => {
    try { return JSON.parse(fs.readFileSync(PACK_INDEX, 'utf8')); } catch { return []; }
  };
  const savePackIndex = (list: { key: string; createdAt: number }[]) => {
    try { fs.writeFileSync(PACK_INDEX, JSON.stringify(list)); } catch (e: any) { console.warn('[element-pack] index save failed:', e?.message); }
  };
  async function sweepExpiredPacks() {
    if (!r2Ready()) return;
    const list = loadPackIndex();
    if (list.length === 0) return;
    const now = Date.now();
    const keep: { key: string; createdAt: number }[] = [];
    let deleted = 0;
    for (const p of list) {
      if (now - p.createdAt >= PACK_TTL_MS) {
        try { await r2().send(new DeleteObjectCommand({ Bucket: r2Bucket(), Key: p.key })); deleted++; }
        catch { keep.push(p); /* delete failed (offline?) → retry next sweep */ }
      } else keep.push(p);
    }
    if (keep.length !== list.length) savePackIndex(keep);
    if (deleted) console.log(`[element-pack] swept ${deleted} expired pack(s) from R2`);
  }
  sweepExpiredPacks().catch(() => {});                                   // on boot
  setInterval(() => { sweepExpiredPacks().catch(() => {}); }, 60 * 60 * 1000); // hourly

  // 500mb, not 120. An element pack carries every image at FULL resolution as base64
  // (~12MB per asset, measured), so a 20-asset collection is ~240MB and was rejected with a
  // bare "Payload Too Large" — under the cache route's own 220mb and the backup route's
  // 400mb, which handle the same data. The client refuses anything larger before it builds
  // the string, so this ceiling is the backstop, not the gate.
  app.post('/api/element-pack', express.raw({ type: '*/*', limit: '500mb' }), async (req, res) => {
    try {
      const buf = Buffer.from(req.body as Buffer);
      if (!buf.length) return res.status(400).json({ error: 'empty body' });
      const key = `${PACK_PREFIX}${crypto.randomBytes(8).toString('hex')}-${Date.now()}.fwsl.json`;
      await r2().send(new PutObjectCommand({
        Bucket: r2Bucket(),
        Key: key,
        Body: buf,
        ContentType: 'application/json',
        ContentDisposition: 'attachment; filename="asset-pack.fwsl.json"',
      }));
      const url = await getSignedUrl(r2(), new GetObjectCommand({ Bucket: r2Bucket(), Key: key }), { expiresIn: 24 * 60 * 60 }); // 24h
      const list = loadPackIndex(); list.push({ key, createdAt: Date.now() }); savePackIndex(list);
      res.json({ url, expiresInHours: 24 });
    } catch (e: any) {
      console.error('[element-pack] upload failed:', e?.message || e);
      res.status(500).json({ error: e?.message || 'upload failed' });
    }
  });

  // Import-by-link: fetch a shared pack URL server-side (no browser CORS) and
  // return the JSON. SSRF-guarded — only our own R2 host is allowed. Body is the
  // raw URL string (text/plain so the json parser skips it).
  app.post('/api/element-pack/fetch', express.raw({ type: '*/*', limit: '64kb' }), async (req, res) => {
    try {
      const url = Buffer.from(req.body as Buffer).toString('utf8').trim();
      if (!url) return res.status(400).json({ error: 'no url' });
      let host = '';
      try { host = new URL(url).hostname; } catch { return res.status(400).json({ error: '잘못된 링크' }); }
      const r2Host = r2Hostname();
      if (!r2Host || host !== r2Host) return res.status(403).json({ error: '지원하지 않는 링크입니다 (Freewill 공유 링크만 가능)' });
      const r = await fetch(url);
      if (!r.ok) return res.status(502).json({ error: `링크를 불러올 수 없습니다 (${r.status}) — 만료됐거나 잘못된 링크` });
      const text = await r.text();
      // Must match the UPLOAD ceiling. This was 120MB while the upload route allowed the
      // same, so raising only one side would have let a pack be shared and then refused on
      // import — the worse failure, because by then the sender believes it worked. And
      // 'pack too large' told the receiver neither the size nor the limit.
      const packMB = text.length / (1024 * 1024);
      if (packMB > 500) return res.status(413).json({ error: `받은 묶음이 ${packMB.toFixed(0)}MB로 한도(500MB)를 넘습니다. 보낸 쪽에서 나눠서 공유해달라고 요청해주세요.` });
      res.type('application/json').send(text);
    } catch (e: any) {
      console.error('[element-pack/fetch] failed:', e?.message || e);
      res.status(500).json({ error: e?.message || 'fetch failed' });
    }
  });

  // Cache file locally (for image/audio reuse) → returns { cacheId }
  // 100mb was below what the app itself accepts: BytePlus allows video up to 200MB and
  // validateVideoFile() lets it through, so a 100–200MB clip passed client validation and
  // then died here with a 413 whose body is HTML — cacheFile() did res.json() on that and
  // threw a parse error instead of anything actionable. Reported from the field and
  // reproduced with a 114.9MB clip. 220mb leaves headroom over the 200MB asset cap.
  app.post('/api/cache', express.raw({ type: '*/*', limit: '220mb' }), (req, res) => {
    const filename = decodeURIComponent((req.headers['x-filename'] as string) || 'file');
    const ext = path.extname(filename) || '';
    const hash = crypto.createHash('md5').update(req.body).digest('hex').slice(0, 12);
    const cacheId = `${hash}${ext}`;
    const cachePath = path.join(CACHE_DIR, cacheId);
    if (!fs.existsSync(cachePath)) fs.writeFileSync(cachePath, req.body);
    else touchCache(cachePath); // dedup hit = 재사용 → 30일 시계 리셋
    res.json({ cacheId });
  });

  // Cache stats (count + bytes) — 사이드바 '캐시 정리' 버튼의 합계 · 정리창.
  // NOTE: must be registered BEFORE /api/cache/:cacheId or it matches as cacheId.
  //
  // ★ 12/21 설치본이 통째로 굳었다(창 응답 없음 · 바로가기를 눌러도 안 켜짐). 멈춘 앱의 메인 스레드를 세 번 찍어 보니 세 번 다
  //   여기였다: 사이드바가 5초마다 묻고, 여기서 media-cache(1,411) + posters(2,551) ≈ 4천 개를 statSync 로 하나씩 훑었다.
  //   그 PC 에선 한 번에 5~10초 — 그동안 서버와 창(설치본은 같은 메인 스레드)이 전부 멈췄고, 5초마다 새 요청이 뒤에 쌓여 끝내
  //   풀리지 않았다. 9월부터 있던 길인데 썸네일이 쌓이며 한계를 넘었다 — 카드가 많은 PC 는 다 같은 길로 간다.
  //   → 비동기(메인 스레드를 막지 않음) · 한 번에 하나만(겹친 요청은 같은 계산을 기다림) · 1분 동안은 지난 값(?fresh=1 이면 새로).
  type CacheStats = { count: number; bytes: number; posters: number; posterBytes: number };
  const CACHE_STATS_TTL_MS = 60_000;
  let cacheStatsMemo: { at: number; v: CacheStats } | null = null;
  let cacheStatsRun: Promise<CacheStats> | null = null;
  const sumDir = async (dir: string) => {
    let n = 0, bytes = 0, names: string[] = [];
    try { names = await fs.promises.readdir(dir); } catch { return { n, bytes }; }   // 없으면 0
    await eachLimited(names, 2, async (f) => { const st = await fs.promises.stat(path.join(dir, f)); if (st.isFile()) { n++; bytes += st.size; } });
    return { n, bytes };
  };
  function cacheStats(fresh = false): Promise<CacheStats> {
    if (!fresh && cacheStatsMemo && Date.now() - cacheStatsMemo.at < CACHE_STATS_TTL_MS) return Promise.resolve(cacheStatsMemo.v);
    if (cacheStatsRun) return cacheStatsRun;
    cacheStatsRun = (async () => {
      const c = await sumDir(CACHE_DIR);
      // 썸네일도 캐시 비우기로 사라지므로 합계에 넣는다 — 안 그러면 안내에 적힌
      // 용량과 실제로 비워지는 양이 어긋난다.
      const p = await sumDir(posterDir());
      const v = { count: c.n + p.n, bytes: c.bytes + p.bytes, posters: p.n, posterBytes: p.bytes };
      cacheStatsMemo = { at: Date.now(), v };
      return v;
    })().finally(() => { cacheStatsRun = null; });
    return cacheStatsRun;
  }
  app.get('/api/cache/stats', async (req, res) => {
    try { res.json(await cacheStats(req.query.fresh === '1')); }
    catch (e: any) { res.status(500).json({ error: e.message }); }
  });

  // Keep-alive for everything the message history still points at. The client posts the
  // full id set once per launch (see App.tsx), so an original stays as long as the app is
  // opened at least once every 30 days — which is what "내 기록" should mean.
  // Deliberately NOT a "protected" list on disk: mtime is already the pruner's clock, and
  // a second source of truth would be one more thing to keep in sync with reality.
  // ★ 12/21 — 켤 때 한 번 오는데 id 가 수천 개라, 하나씩 existsSync + utimesSync 하면 켜자마자 창 · 서버가 굳었다(캐시 합계 주석).
  //   비동기로 — 시계 되감기(utimes)가 되면 있는 것, 안 되면 없는 것(재생 중이라 잠긴 파일도 '없음'으로 셈 — 기록용 숫자일 뿐이다).
  app.post('/api/cache/keep', async (req, res) => {
    try {
      const ids: string[] = Array.isArray(req.body?.ids) ? req.body.ids : [];
      let touched = 0, missing = 0;
      // Ids come from persisted state, so treat them as untrusted input: basename()
      // keeps a crafted "../../" from reaching outside the cache directory.
      const names = ids.map((raw) => path.basename(String(raw || ''))).filter(Boolean);
      const now = new Date();
      await eachLimited(names, 2, async (id) => {
        try { await fs.promises.utimes(path.join(CACHE_DIR, id), now, now); touched++; } catch { missing++; }
      });
      console.log(`[Cache] keep-alive: ${touched} refreshed, ${missing} already gone`);
      res.json({ ok: true, touched, missing });
    } catch (e: any) { res.status(500).json({ ok: false, error: e.message }); }
  });

  // ── Disaster-recovery backup, over HTTP ─────────────────────────────────────
  // The Windows app mirrors its state to Documents\Freewill Seedance Backup via Electron
  // IPC. In a browser there is no IPC, so that mirror did nothing at all — and a browser
  // was the ONLY thing holding those projects. Clear site data, or let a browser evict
  // storage under pressure, and the work was gone with no second copy anywhere.
  // These routes are the same four operations the IPC handlers expose, so the client can
  // keep one code path and just swap the transport. Same directory, same filenames, same
  // atomic write — a backup written on one platform restores on the other.
  // 설치된 앱은 main.cjs 가 자기 폴더(app.getPath('documents') 기준)를 넘겨준다 — IPC 로 쓰는
  // 백업과 이 서버가 쓰는 라이브러리 원본이 같은 폴더에 있어야 복원이 된다. Documents 가 OneDrive
  // 로 옮겨진 PC 에서는 os.homedir()/Documents 와 그 폴더가 다르다(HANDOFF §9).
  const BACKUP_DIR = process.env.SEEDANCE_BACKUP_DIR || path.join(os.homedir(), 'Documents', 'Freewill Seedance Backup');
  const BACKUP_PATH = path.join(BACKUP_DIR, 'seedance-backup.json');
  const ELEMENTS_BACKUP_PATH = path.join(BACKUP_DIR, 'seedance-elements.json');
  const LEGACY_COMBINED_PATH = path.join(BACKUP_DIR, 'seedance-backup-combined-legacy.json');
  const ELEMENTS_MANIFEST_PATH = path.join(BACKUP_DIR, 'seedance-elements-manifest.json');
  const elementsChunkPath = (i: number) => path.join(BACKUP_DIR, `seedance-elements-${String(i).padStart(3, '0')}.json`);
  const STATE_RESTORE_MAX = 150 * 1024 * 1024;
  // 상태 전용 백업이 이보다 크면 한 덩어리로 넘기지 않고 프로젝트 하나씩 넘긴다(26.10.202~, state-outline ·
  // state-project). 한 덩어리 JSON 응답은 134MB 에서 Node 를 죽였다(2026-09-30 Zone Allocation failed).
  const STATE_SINGLE_MAX = 64 * 1024 * 1024;
  const ELEMENTS_RESTORE_MAX = 150 * 1024 * 1024;

  function writeAtomic(target: string, content: string) {
    if (!fs.existsSync(BACKUP_DIR)) fs.mkdirSync(BACKUP_DIR, { recursive: true });
    const tmp = target + '.tmp';
    fs.writeFileSync(tmp, content, 'utf8');
    fs.renameSync(tmp, target);   // atomic: a power cut can't leave a half-written backup
  }

  // ★ Shrink guard — the browser half of it. Mirrored in electron/main.cjs, which writes
  // the SAME file over IPC and never goes through this server; a guard in one place only
  // protects one of the two writers. Keep the two copies in step.
  // Why it exists: this route is what gave a browser the ability to write this file at all
  // (26.8.305). A browser profile has its own IndexedDB, so an empty one legitimately
  // reaches here and replaces the entire work history with a fresh-install state.
  // Measured 2026-08-03: 19.54MB / 18 projects / 503 messages → 440 bytes.
  // Archive rather than refuse — deleting old projects is legitimate shrinkage and is
  // exactly what the state-too-large toast asks the user to do.
  const SHRINK_FLOOR = 1 * 1024 * 1024;
  const SHRINK_RATIO = 0.5;
  const AUTOPREV_KEEP = 3;
  function guardShrink(target: string, content: string) {
    try {
      if (!fs.existsSync(target)) return;
      const oldSize = fs.statSync(target).size;
      if (oldSize < SHRINK_FLOOR) return;
      if (content.length >= oldSize * SHRINK_RATIO) return;
      const d = new Date();
      const p2 = (n: number) => String(n).padStart(2, '0');
      const stamp = `${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}${p2(d.getHours())}${p2(d.getMinutes())}${p2(d.getSeconds())}`;
      // Distinct prefix so the prune can only delete copies this guard made.
      fs.copyFileSync(target, target.replace(/\.json$/, `.AUTOPREV-${stamp}.json`));
      console.warn(`[Backup] shrink guard: ${(oldSize / 1048576).toFixed(2)}MB → ${(content.length / 1048576).toFixed(2)}MB — previous copy kept`);
      const base = path.basename(target).replace(/\.json$/, '');
      const olds = fs.readdirSync(BACKUP_DIR)
        .filter((f) => f.startsWith(`${base}.AUTOPREV-`) && f.endsWith('.json'))
        .sort();
      for (const f of olds.slice(0, Math.max(0, olds.length - AUTOPREV_KEEP))) {
        try { fs.unlinkSync(path.join(BACKUP_DIR, f)); } catch {}
      }
    } catch { /* a guard must never be the thing that breaks the save */ }
  }

  // Raw, not express.json(): this is a 20MB+ JSON string and re-parsing it here only to
  // stringify it back out would double the memory for nothing.
  app.post('/api/backup/state', express.raw({ type: '*/*', limit: '400mb' }), (req, res) => {
    try {
      const content = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : '';
      if (!content) return res.status(400).json({ ok: false, error: 'empty content' });
      if (fs.existsSync(BACKUP_PATH) && !fs.existsSync(LEGACY_COMBINED_PATH)) {
        // First state-only write on this machine. Whatever is there predates the split and
        // may be the only copy of the library — move it aside rather than over it.
        try { fs.renameSync(BACKUP_PATH, LEGACY_COMBINED_PATH); } catch {}
      }
      // After the legacy rename: if that fired, BACKUP_PATH is gone and this is a no-op.
      guardShrink(BACKUP_PATH, content);
      writeAtomic(BACKUP_PATH, content);
      res.json({ ok: true, path: BACKUP_PATH, bytes: content.length });
    } catch (e: any) { res.status(500).json({ ok: false, error: e.message }); }
  });

  app.post('/api/backup/elements/:index', express.raw({ type: '*/*', limit: '80mb' }), (req, res) => {
    try {
      const index = Number(req.params.index);
      const total = Number(req.query.total);
      const count = Number(req.query.count) || 0;
      if (!Number.isInteger(index) || index < 0 || !Number.isInteger(total) || total <= 0) {
        return res.status(400).json({ ok: false, error: 'bad index/total' });
      }
      const content = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : '';
      writeAtomic(elementsChunkPath(index), content);
      if (index === total - 1) {
        // Manifest last — until it lands, a partial run is simply not a valid backup.
        writeAtomic(ELEMENTS_MANIFEST_PATH, JSON.stringify({ v: 2, chunks: total, count, savedAt: Date.now() }));
        // 남은 조각은 전부 — 40개만 지우면 큰 축소(26.9.3001 원본 옮기기: 53 → 1)에서 뒤가 남는다.
        try {
          for (const f of fs.readdirSync(BACKUP_DIR)) {
            const m = /^seedance-elements-(\d{3,})\.json$/.exec(f);
            if (m && Number(m[1]) >= total) { try { fs.unlinkSync(path.join(BACKUP_DIR, f)); } catch {} }
          }
        } catch {}
        try { if (fs.existsSync(ELEMENTS_BACKUP_PATH)) fs.unlinkSync(ELEMENTS_BACKUP_PATH); } catch {}
      }
      res.json({ ok: true, bytes: content.length });
    } catch (e: any) { res.status(500).json({ ok: false, error: e.message }); }
  });

  app.get('/api/backup/elements/:index', (req, res) => {
    try {
      const f = elementsChunkPath(Number(req.params.index));
      if (!fs.existsSync(f)) return res.json({ ok: false, error: 'missing' });
      res.json({ ok: true, content: fs.readFileSync(f, 'utf8') });
    } catch (e: any) { res.status(500).json({ ok: false, error: e.message }); }
  });

  app.get('/api/backup/state', (_req, res) => {
    try {
      let p = BACKUP_PATH;
      if (!fs.existsSync(p)) p = LEGACY_COMBINED_PATH;
      if (!fs.existsSync(p)) return res.json({ ok: true, content: null });
      // A pre-split backup is state AND library in one file. Reading that whole thing at
      // startup is what used to kill the app — booting empty and saying so is better.
      const stateSize = fs.statSync(p).size;
      if (p === BACKUP_PATH && stateSize > STATE_SINGLE_MAX) {
        // 크다고 건너뛰지 않는다 — 클라이언트가 조각으로 받아 붙인다(아래 state-outline).
        let elementsChunks = 0, elementsCount = 0;
        try { const man = JSON.parse(fs.readFileSync(ELEMENTS_MANIFEST_PATH, 'utf8')); if (man && man.chunks > 0) { elementsChunks = man.chunks; elementsCount = man.count || 0; } } catch {}
        return res.json({ ok: true, content: null, stateSkipped: true, pieces: true, stateBytes: stateSize, path: p, elementsChunks, elementsCount });
      }
      if (stateSize > STATE_RESTORE_MAX) {
        console.warn(`[Backup] ${p} is ${(stateSize / 1048576).toFixed(0)}MB — too large to load safely; skipping.`);
        // 상태는 못 넘겨도 어셋 목록은 조각이라 넘길 수 있다 — 클라이언트가 따로 되살린다(26.10.201~).
        let elementsChunks = 0, elementsCount = 0;
        try { const man = JSON.parse(fs.readFileSync(ELEMENTS_MANIFEST_PATH, 'utf8')); if (man && man.chunks > 0) { elementsChunks = man.chunks; elementsCount = man.count || 0; } } catch {}
        return res.json({ ok: true, content: null, stateSkipped: true, stateBytes: stateSize, path: p, elementsChunks, elementsCount });
      }
      const content = fs.readFileSync(p, 'utf8');
      let elementsChunks = 0, elementsCount = 0;
      try {
        if (fs.existsSync(ELEMENTS_MANIFEST_PATH)) {
          const man = JSON.parse(fs.readFileSync(ELEMENTS_MANIFEST_PATH, 'utf8'));
          if (man && man.chunks > 0) { elementsChunks = man.chunks; elementsCount = man.count || 0; }
        }
      } catch (e: any) { console.warn('[Backup] manifest unreadable:', e.message); }
      let elements: string | null = null, elementsBytes = 0, elementsSkipped = false;
      if (!elementsChunks) {
        try {
          if (fs.existsSync(ELEMENTS_BACKUP_PATH)) {
            elementsBytes = fs.statSync(ELEMENTS_BACKUP_PATH).size;
            if (elementsBytes <= ELEMENTS_RESTORE_MAX) elements = fs.readFileSync(ELEMENTS_BACKUP_PATH, 'utf8');
            else elementsSkipped = true;
          }
        } catch (e: any) { console.warn('[Backup] elements file unreadable:', e.message); }
      }
      res.json({ ok: true, content, elements, elementsBytes, elementsSkipped, elementsChunks, elementsCount,
                 elementsPath: ELEMENTS_BACKUP_PATH, path: p, bytes: content.length });
    } catch (e: any) { res.status(500).json({ ok: false, error: e.message }); }
  });

  // ── 어셋 라이브러리: 원본 파일 · JPG 미리보기 · 백업 (26.9.3001~) ─────────────
  // 원본은 LIB_DIR 에, 백업 폴더에는 element-library/ 로 같은 이름 그대로 복사해 둔다. 이름이 곧
  // 내용이라 한 번 복사한 파일은 다시 바뀌지 않는다 — 새 그림만 복사하면 된다. userData 가 날아간
  // PC(재설치·AppData 정리)에서는 처음 쓰일 때 백업 폴더에서 되가져온다(libraryFile).
  const BACKUP_LIB_DIR = path.join(BACKUP_DIR, 'element-library');
  const BACKUP_LIB_PREVIEW_DIR = path.join(BACKUP_LIB_DIR, 'preview');
  const LIB_ID = /^[0-9a-f]{12}\.[a-z0-9]{2,5}$/;
  // 캐시 id 모양(/api/cache 가 짓는다: 내용 해시 12자 + 원래 확장자 그대로 — '.JPG' · '.jpeg' · 확장자 없음도 있다).
  // 받은 영상의 레퍼런스를 라이브러리 폴더에 고정(/api/cache/pin)하고 다시 찾을 때(libraryFile) 쓴다 — LIB_ID 로 거르면
  // 대문자 · 긴 확장자 레퍼런스가 고정되지 않고 30일 뒤 지워졌다(26.10.801 검토). 폴더 구분자 · 드라이브 문자는 여전히 막는다.
  const PIN_ID = /^[0-9a-f]{12}(\.[^\\/:*?"<>|#%\s\0]{1,16})?$/;

  // 머리 바이트로 형식을 정한다. 옛 어셋에는 파일 이름이 없는 것도 있고, 이름의 확장자가 틀린
  // 파일도 있다. 원본 바이트는 그대로 두고, 이름(→ 보낼 때의 Content-Type)만 실제 형식을 따른다.
  function sniffImageExt(buf: Buffer): string | null {
    if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return '.png';
    if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return '.jpg';
    if (buf.length >= 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return '.webp';
    if (buf.length >= 6 && buf.toString('ascii', 0, 3) === 'GIF') return '.gif';
    if (buf.length >= 2 && buf[0] === 0x42 && buf[1] === 0x4d) return '.bmp';
    return null;
  }

  async function copyAtomic(src: string, dst: string) {
    await fs.promises.mkdir(path.dirname(dst), { recursive: true });
    const tmp = dst + '.tmp';
    await fs.promises.copyFile(src, tmp);
    await fs.promises.rename(tmp, dst);
  }

  // 원본을 백업 폴더에서 되가져올 때는 동기로 한다 — 요청 하나가 파일 하나를 기다리는 것이고,
  // 되가져온 뒤에는 다시 일어나지 않는다.
  function restoreFromBackup(src: string, dst: string): string {
    try {
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.copyFileSync(src, dst + '.tmp');
      fs.renameSync(dst + '.tmp', dst);
      console.log(`[Library] restored ${path.basename(dst)} from backup`);
      return dst;
    } catch { return src; }                // 되가져오기에 실패해도 백업 쪽을 그대로 읽으면 된다
  }

  function libraryFile(id: string): string | null {
    if (!PIN_ID.test(id)) return null;   // LIB_ID 를 포함한다
    const p = path.join(LIB_DIR, id);
    if (fs.existsSync(p)) return p;
    const b = path.join(BACKUP_LIB_DIR, id);
    return fs.existsSync(b) ? restoreFromBackup(b, p) : null;
  }
  function libraryPreviewFile(id: string): string | null {
    if (!LIB_ID.test(id)) return null;
    const p = path.join(LIB_PREVIEW_DIR, id + '.jpg');
    if (fs.existsSync(p)) return p;
    const b = path.join(BACKUP_LIB_PREVIEW_DIR, id + '.jpg');
    return fs.existsSync(b) ? restoreFromBackup(b, p) : null;
  }

  // media-cache id 로도, 라이브러리 id 로도 원본을 찾는다. 요청에서 온 값이라 폴더를 벗어나는
  // 이름(../ · 경로 구분자 · 드라이브 문자)은 여기서 막는다 — 26.10.301 전에는 0.0.0.0 에 떠 있어 같은 망 어디서나
  // 부를 수 있었다. 지금은 이 PC 에서만이지만, 요청에서 온 값은 그래도 믿지 않는다.
  function resolveMediaFile(raw: unknown): string | null {
    const id = String(raw ?? '');
    if (!id || /[\\/:\0]/.test(id) || id.includes('..')) return null;
    const c = path.join(CACHE_DIR, id);
    try { if (fs.statSync(c).isFile()) return c; } catch { /* 캐시에 없음 */ }
    return libraryFile(id);
  }

  // 원본 저장. 받은 바이트를 한 바이트도 바꾸지 않고 쓴다. 내용이 같으면 id 도 같다 — 이미 있으면 둔다.
  app.post('/api/library', express.raw({ type: '*/*', limit: '64mb' }), (req, res) => {
    try {
      const buf = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      if (!buf.length) return res.status(400).json({ ok: false, error: 'empty body' });
      const named = path.extname(decodeURIComponent((req.headers['x-filename'] as string) || '')).toLowerCase();
      const ext = sniffImageExt(buf) || (/^\.[a-z0-9]{2,5}$/.test(named) ? named : '.bin');
      const libId = crypto.createHash('md5').update(buf).digest('hex').slice(0, 12) + ext;
      const p = path.join(LIB_DIR, libId);
      if (!fs.existsSync(p)) {
        fs.mkdirSync(LIB_DIR, { recursive: true });   // 켜져 있는 동안 폴더가 지워졌어도
        fs.writeFileSync(p + '.tmp', buf);
        fs.renameSync(p + '.tmp', p);
      }
      // 쓴 뒤의 실제 크기를 돌려준다 — 클라이언트는 이게 보낸 크기와 같을 때만 메모리의 원본을 놓는다.
      res.json({ ok: true, libId, bytes: fs.statSync(p).size });
    } catch (e: any) { res.status(500).json({ ok: false, error: e.message }); }
  });

  // 화면용 JPG 미리보기(클라이언트가 만든다 — 긴 변 제한, 투명은 검정). 원본이 있어야 받는다.
  app.put('/api/library/:id/preview', express.raw({ type: '*/*', limit: '24mb' }), (req, res) => {
    try {
      const id = String(req.params.id);
      if (!libraryFile(id)) return res.status(404).json({ ok: false, error: 'no such original' });
      const buf = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      if (buf.length < 3 || buf[0] !== 0xff || buf[1] !== 0xd8) return res.status(400).json({ ok: false, error: 'preview must be a JPEG' });
      const p = path.join(LIB_PREVIEW_DIR, id + '.jpg');
      fs.mkdirSync(LIB_PREVIEW_DIR, { recursive: true });   // 켜져 있는 동안 폴더가 지워졌어도
      fs.writeFileSync(p + '.tmp', buf);
      fs.renameSync(p + '.tmp', p);
      res.json({ ok: true, bytes: buf.length });
    } catch (e: any) { res.status(500).json({ ok: false, error: e.message }); }
  });

  // 원본 그대로 (복사·공유 팩·옴니). 이름이 곧 내용이라 영원히 캐시해도 된다.
  app.get('/api/library/:id', (req, res) => {
    const f = libraryFile(String(req.params.id));
    if (!f) return res.status(404).json({ error: 'not found' });
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    res.sendFile(f);
  });

  // 미리보기. 아직 없으면(만드는 중이거나, 옛 백업에서 막 되살린 경우) 원본을 대신 보여 주되 캐시는
  // 막는다 — 미리보기가 생기면 다음부터 그걸 받아야 하니까.
  app.get('/api/library/:id/preview', (req, res) => {
    const id = String(req.params.id);
    const pv = libraryPreviewFile(id);
    if (pv) {
      res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      return res.sendFile(pv);
    }
    const f = libraryFile(id);
    if (!f) return res.status(404).json({ error: 'not found' });
    res.setHeader('Cache-Control', 'no-store');
    res.sendFile(f);
  });

  // ── 백업 파일에서 프로젝트·어셋 되살리기 (26.10.201~) ───────────────────────────
  // 2026-10-01 팀원 PC: 8월 초 업데이트 직후 앱이 빈 상태로 시작해 작업 기록을 덮어썼다. 옛 기록은 백업
  // 폴더의 seedance-backup-combined-legacy.json(7/30, 프로젝트 17개)에 그대로 남아 있었다. 앱이 켜질 때
  // 이런 파일을 찾아, 지금 기록과 프로젝트가 '하나도' 겹치지 않으면(= 통째로 잃은 것) 빠진 것을 붙인다.
  // 일부라도 겹치면 그 파일은 지금 기록의 과거일 뿐이고, 없는 것은 사용자가 지운 것이다 — 건드리지 않는다.
  // ★ 문자열로 읽지 않는다. 7월 이전 백업은 상태 + 어셋 원본이 한 덩어리라 수백 MB 이고(509MB 실측),
  //   V8 문자열 한계(약 512MB)에 닿는다. 바이트를 직접 훑어 필요한 배열의 범위만 찾고 그 부분만 해석한다
  //   (509MB 를 0.7초 · 어셋은 하나씩).
  const isWs = (c: number) => c === 0x20 || c === 0x0a || c === 0x0d || c === 0x09;
  const skipWs = (b: Buffer, i: number) => { while (i < b.length && isWs(b[i])) i++; return i; };
  function skipString(b: Buffer, i: number): number {
    i++;
    while (i < b.length) { const c = b[i]; if (c === 0x5c) { i += 2; continue; } if (c === 0x22) return i + 1; i++; }
    throw new Error('unterminated string');
  }
  function skipValue(b: Buffer, i: number): number {
    i = skipWs(b, i);
    const c = b[i];
    if (c === 0x22) return skipString(b, i);
    if (c === 0x7b || c === 0x5b) {
      let depth = 0;
      while (i < b.length) {
        const d = b[i];
        if (d === 0x22) { i = skipString(b, i); continue; }
        if (d === 0x7b || d === 0x5b) depth++;
        else if (d === 0x7d || d === 0x5d) { if (--depth === 0) return i + 1; }
        i++;
      }
      throw new Error('unterminated container');
    }
    while (i < b.length && !(b[i] === 0x2c || b[i] === 0x7d || b[i] === 0x5d || isWs(b[i]))) i++;
    return i;
  }
  // 객체를 훑으며 원하는 키의 값 범위만 모은다(나머지 값은 건너뛰기만).
  function objectEntries(b: Buffer, i: number, want: string[] | null): Map<string, [number, number]> {   // null = 모든 키
    const out = new Map<string, [number, number]>();
    i = skipWs(b, i);
    if (b[i] !== 0x7b) throw new Error('not an object');
    i++;
    for (;;) {
      i = skipWs(b, i);
      if (b[i] === 0x7d) return out;
      const ks = i; i = skipString(b, i);
      const key = JSON.parse(b.toString('utf8', ks, i));
      i = skipWs(b, i); if (b[i] !== 0x3a) throw new Error('expected colon'); i = skipWs(b, i + 1);
      const vs = i; i = skipValue(b, i);
      if (!want || want.includes(key)) out.set(key, [vs, i]);
      i = skipWs(b, i);
      if (b[i] === 0x2c) { i++; continue; }
      if (b[i] === 0x7d) return out;
      throw new Error('bad object');
    }
  }
  // 루트에서 "state" 값의 시작만 찾는다 — state 를 통째로 한 번 더 훑지 않으려고.
  function stateStart(b: Buffer): number {
    let i = skipWs(b, 0);
    if (b[i] !== 0x7b) throw new Error('not an object');
    i++;
    for (;;) {
      i = skipWs(b, i);
      const ks = i; i = skipString(b, i);
      const key = JSON.parse(b.toString('utf8', ks, i));
      i = skipWs(b, skipWs(b, i) + 1);
      if (key === 'state') return i;
      i = skipWs(b, skipValue(b, i));
      if (b[i] === 0x2c) { i++; continue; }
      throw new Error('no state');
    }
  }
  function forEachItem(b: Buffer, [s, e]: [number, number], cb: (s: number, e: number) => void) {
    let i = skipWs(b, s); if (b[i] !== 0x5b) throw new Error('not an array'); i++;
    while (i < e) {
      i = skipWs(b, i);
      if (b[i] === 0x5d) return;
      const vs = i; i = skipValue(b, i); cb(vs, i);
      i = skipWs(b, i);
      if (b[i] === 0x2c) i++;
    }
  }
  // 되살릴 후보: 7월 이전 합본(legacy), 기록이 절반 이하로 줄 때 남긴 AUTOPREV, 손으로 남긴 PREV.
  // 지금 백업(seedance-backup.json)은 평소엔 지금 기록 그 자체라 보지 않는다 — 클라이언트가 이번 실행에서
  // 그 백업을 '너무 커서 못 불러왔다' 고 할 때만(includeCurrent) 후보에 넣는다.
  const RECOVERY_FILE = /^seedance-backup(-combined-legacy|\.AUTOPREV-[\w-]+|\.PREV-[\w-]+)?\.json$/;
  function recoveryCandidates(includeCurrent: boolean) {
    let names: string[] = [];
    try { names = fs.readdirSync(BACKUP_DIR); } catch { return []; }
    return names
      .filter((n) => RECOVERY_FILE.test(n) && (includeCurrent || n !== 'seedance-backup.json'))
      .map((n) => {
        const st = fs.statSync(path.join(BACKUP_DIR, n));
        return { name: n, file: path.join(BACKUP_DIR, n), mtime: st.mtimeMs, sig: `${n}|${st.size}|${Math.round(st.mtimeMs)}` };
      })
      .sort((a, b) => b.mtime - a.mtime);
  }
  const readBackupKeys = (file: string, want: string[]) => {
    const b = fs.readFileSync(file);
    return { b, keys: objectEntries(b, stateStart(b), want) };
  };

  // 후보 파일마다: 프로젝트 몇 개, 지금 기록과 몇 개 겹치나. 클라이언트가 이미 본 파일(skip)은 건너뛴다 —
  // 큰 파일을 실행할 때마다 다시 훑지 않게.
  app.post('/api/backup/recovery-scan', (req, res) => {
    try {
      const have = new Set<string>((Array.isArray(req.body?.have) ? req.body.have : []).map(String));
      // 이름은 빼고 크기·시각으로 알아본다. 너무 커서 건너뛴 지금 백업은 다음 저장 때 legacy 로 이름만 바뀌고,
      // 줄어든 기록은 AUTOPREV 로 복사된다(윈도우 복사는 시각을 그대로 둔다) — 이름까지 보면 같은 파일을 새
      // 파일로 알고, 사용자가 되살린 걸 지운 뒤라면 또 되살린다.
      const body = (sig: string) => sig.split('|').slice(-2).join('|');
      const skip = new Set<string>((Array.isArray(req.body?.skip) ? req.body.skip : []).map((x: unknown) => body(String(x))));
      const files: any[] = [];
      for (const c of recoveryCandidates(!!req.body?.includeCurrent)) {
        if (skip.has(body(c.sig))) continue;
        try {
          const { b, keys } = readBackupKeys(c.file, ['projects', 'elementAssets']);
          const pr = keys.get('projects');
          const projects: any[] = pr ? JSON.parse(b.toString('utf8', pr[0], pr[1])) : [];
          let elements = 0;
          const er = keys.get('elementAssets');
          if (er) forEachItem(b, er, () => { elements++; });
          files.push({
            sig: c.sig, name: c.name, mtime: c.mtime, projects: projects.length, elements,
            overlap: projects.filter((p) => have.has(String(p?.id))).length,
            names: projects.slice(0, 6).map((p) => String(p?.name || '')),
          });
        } catch (e: any) {
          files.push({ sig: c.sig, name: c.name, mtime: c.mtime, error: e.message });
        }
      }
      res.json({ ok: true, files });
    } catch (e: any) { res.status(500).json({ ok: false, error: e.message }); }
  });

  // 한 파일에서 프로젝트 전부 + 지금 없는 어셋을 꺼낸다. 어셋 원본은 여기서 바로 라이브러리 폴더에 파일로
  // 쓴다(base64 를 화면으로 보내지 않는다 — 26.9.3001 의 원칙 그대로). 미리보기는 클라이언트가 만든다.
  app.post('/api/backup/recovery-import', (req, res) => {
    try {
      const sig = String(req.body?.sig || '');
      const c = recoveryCandidates(true).find((x) => x.sig === sig);
      if (!c) return res.status(404).json({ ok: false, error: '백업 파일이 그새 바뀌었거나 없습니다' });
      const haveEl = new Set<string>((Array.isArray(req.body?.haveElements) ? req.body.haveElements : []).map(String));
      const haveCol = new Set<string>((Array.isArray(req.body?.haveCollections) ? req.body.haveCollections : []).map(String));
      const { b, keys } = readBackupKeys(c.file, ['projects', 'elementAssets', 'assetCollections', 'projectCollectionId']);
      const pr = keys.get('projects');
      const projects: any[] = pr ? JSON.parse(b.toString('utf8', pr[0], pr[1])) : [];
      // 그때 '진행 중' 이던 작업은 이미 끝났다(BytePlus 기록은 7일). 그대로 두면 앱이 10초마다 조회한다.
      for (const p of projects) for (const m of (p?.messages || [])) {
        if (m && (m.status === 'running' || m.status === 'queued')) {
          m.status = 'failed';
          m.error = '백업에서 되살린 기록 — 그때 진행 중이던 작업은 결과를 찾을 수 없습니다';
        }
      }
      const elements: any[] = [];
      let images = 0, written = 0;
      const er = keys.get('elementAssets');
      if (er) {
        const ranges: [number, number][] = [];
        forEachItem(b, er, (s, e) => { ranges.push([s, e]); });
        for (const [s, e] of ranges) {
          const a = JSON.parse(b.toString('utf8', s, e));       // 어셋 하나(원본 포함 ~12MB)씩만
          if (!a?.id || haveEl.has(String(a.id))) continue;
          const imgs: any[] = [];
          for (const im of (Array.isArray(a.images) ? a.images : [])) {
            let libId = typeof im?.libId === 'string' && LIB_ID.test(im.libId) ? im.libId : '';
            if (!libId && typeof im?.url === 'string' && im.url.startsWith('data:')) {
              const bytes = Buffer.from(im.url.slice(im.url.indexOf(',') + 1), 'base64');
              libId = crypto.createHash('md5').update(bytes).digest('hex').slice(0, 12) + (sniffImageExt(bytes) || '.png');
              const p = path.join(LIB_DIR, libId);
              if (!fs.existsSync(p)) { fs.mkdirSync(LIB_DIR, { recursive: true }); fs.writeFileSync(p + '.tmp', bytes); fs.renameSync(p + '.tmp', p); written++; }
            }
            if (!libId) continue;
            images++;
            const thumb = typeof im.thumbnailUrl === 'string' && im.thumbnailUrl.startsWith('data:') && im.thumbnailUrl.length <= 300 * 1024 ? im.thumbnailUrl : '';
            imgs.push({
              id: typeof im.id === 'string' ? im.id : crypto.randomUUID(), libId, thumbnailUrl: thumb,
              ...(typeof im.file_name === 'string' ? { file_name: im.file_name } : {}),
            });
          }
          if (imgs.length) elements.push({ ...a, images: imgs });
        }
      }
      const usedCols = new Set(elements.map((e) => String(e.collectionId)));
      const cr = keys.get('assetCollections');
      const collections = cr
        ? (JSON.parse(b.toString('utf8', cr[0], cr[1])) as any[]).filter((col) => usedCols.has(String(col?.id)) && !haveCol.has(String(col?.id)))
        : [];
      const br = keys.get('projectCollectionId');
      const allBind = br ? JSON.parse(b.toString('utf8', br[0], br[1])) : {};
      const pids = new Set(projects.map((p) => String(p?.id)));
      const bindings = Object.fromEntries(Object.entries(allBind || {}).filter(([pid]) => pids.has(pid)));
      console.log(`[Recovery] ${c.name}: 프로젝트 ${projects.length}개, 어셋 ${elements.length}개(이미지 ${images}장, 새 원본 파일 ${written}개)`);
      res.json({ ok: true, name: c.name, mtime: c.mtime, projects, elements, collections, bindings });
    } catch (e: any) { res.status(500).json({ ok: false, error: e.message }); }
  });

  // ── 지금 백업을 프로젝트 하나씩 (26.10.202~) ─────────────────────────────────────
  // 작업 기록 백업이 STATE_SINGLE_MAX 를 넘으면 GET /api/backup/state 는 내용 대신 pieces:true 를 준다.
  // 클라이언트는 여기서 '프로젝트 말고 나머지' 와 프로젝트 수를 받고, 프로젝트를 하나씩 받아 붙인다 —
  // 기록이 아무리 커도 한 덩어리 문자열을 만들지 않으므로, 크기 때문에 복원을 건너뛰는 일(빈 상태로 시작
  // → 덮어쓰기, 2026-10-01 팀원 사고의 한 갈래)이 없다. 파일은 바이트로 한 번 훑고(509MB 0.7초) 범위만
  // 들고 있다가, 마지막 조각을 넘기거나 2분이 지나면 놓는다. 옛 합본(legacy)은 여기로 오지 않는다 —
  // 어셋 원본이 상태 안에 있어서, 너무 크면 예전처럼 건너뛰고 26.10.201 의 되살리기가 맡는다.
  type Outline = { sig: string; b: Buffer; rest: string; version: unknown; ranges: [number, number][] };
  let outline: Outline | null = null;
  function loadOutline(): Outline | null {
    if (!fs.existsSync(BACKUP_PATH)) return null;
    const st = fs.statSync(BACKUP_PATH);
    const sig = `${st.size}|${Math.round(st.mtimeMs)}`;
    if (outline && outline.sig === sig) return outline;
    const b = fs.readFileSync(BACKUP_PATH);
    const root = objectEntries(b, 0, ['state', 'version']);
    const s = root.get('state');
    if (!s) throw new Error('state 가 없는 백업');
    const keys = objectEntries(b, s[0], null);
    const ranges: [number, number][] = [];
    const pr = keys.get('projects');
    if (pr) forEachItem(b, pr, (a, e) => { ranges.push([a, e]); });
    const rest = '{' + [...keys]
      .filter(([k]) => k !== 'projects' && k !== 'elementAssets')
      .map(([k, [a, e]]) => JSON.stringify(k) + ':' + b.toString('utf8', a, e))
      .join(',') + '}';
    const v = root.get('version');
    const o: Outline = { sig, b, rest, version: v ? JSON.parse(b.toString('utf8', v[0], v[1])) : 0, ranges };
    outline = o;
    setTimeout(() => { if (outline === o) outline = null; }, 2 * 60 * 1000).unref?.();
    return o;
  }
  app.get('/api/backup/state-outline', (_req, res) => {
    try {
      const o = loadOutline();
      if (!o) return res.json({ ok: false, error: 'no backup' });
      res.json({ ok: true, sig: o.sig, projects: o.ranges.length, rest: o.rest, version: o.version });
    } catch (e: any) { res.status(500).json({ ok: false, error: e.message }); }
  });
  app.get('/api/backup/state-project/:i', (req, res) => {
    try {
      const o = loadOutline();
      // 받는 도중에 백업이 바뀌었으면 섞지 않는다 — 클라이언트는 처음부터 다른 길로 간다.
      if (!o || String(req.query.sig || '') !== o.sig) return res.status(409).json({ ok: false, error: '백업이 그새 바뀌었습니다' });
      const i = Number(req.params.i);
      const r = Number.isInteger(i) ? o.ranges[i] : undefined;
      if (!r) return res.status(404).json({ ok: false, error: 'no such project' });
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(o.b.subarray(r[0], r[1]));
      if (i === o.ranges.length - 1 && outline === o) outline = null;   // 다 넘겼다 — 버퍼를 놓는다
    } catch (e: any) { res.status(500).json({ ok: false, error: e.message }); }
  });

  // 앱이 읽긴 했는데 해석하지 못한 작업 기록을, 덮어쓰기 전에 백업 폴더에 남긴다(26.10.201~).
  // 예전에는 이 경우 조용히 빈 상태로 시작해 그 기록을 덮어썼다 — 나중에 손으로라도 꺼낼 길을 남긴다.
  app.post('/api/backup/unreadable', express.raw({ type: '*/*', limit: '600mb' }), (req, res) => {
    try {
      const buf = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      if (!buf.length) return res.status(400).json({ ok: false, error: 'empty' });
      fs.mkdirSync(BACKUP_DIR, { recursive: true });
      const d = new Date();
      const p2 = (n: number) => String(n).padStart(2, '0');
      const name = `seedance-backup.UNREADABLE-${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}-${p2(d.getHours())}${p2(d.getMinutes())}${p2(d.getSeconds())}.json`;
      fs.writeFileSync(path.join(BACKUP_DIR, name), buf);
      console.warn(`[Persist] 읽지 못한 작업 기록을 남김: ${name} (${(buf.length / 1048576).toFixed(1)}MB)`);
      res.json({ ok: true, name });
    } catch (e: any) { res.status(500).json({ ok: false, error: e.message }); }
  });

  // 화면용 미리보기가 없는 원본들. 클라이언트가 켜질 때 물어 빠진 것만 만든다 — 되살린 어셋, 옮기기 도중에
  // 앱을 끈 경우, 만들기가 한 번 실패한 경우 모두 다음 실행에 스스로 메워진다(store.ts backfillLibraryImages).
  // 있는지만 본다: libraryFile() 처럼 백업 폴더에서 되가져오면 켜질 때마다 원본 전부를 복사하게 된다.
  app.post('/api/library/missing-previews', (req, res) => {
    const ids: string[] = Array.isArray(req.body?.ids) ? req.body.ids.map(String) : [];
    const has = (dir: string, name: string) => fs.existsSync(path.join(dir, name));
    res.json({ ok: true, missing: ids.filter((id) => LIB_ID.test(id)
      && (has(LIB_DIR, id) || has(BACKUP_LIB_DIR, id))
      && !has(LIB_PREVIEW_DIR, id + '.jpg') && !has(BACKUP_LIB_PREVIEW_DIR, id + '.jpg')) });
  });

  // 백업 폴더에 원본(과 미리보기)을 채운다. 클라이언트가 라이브러리 목록을 백업하기 직전에 부른다 —
  // 목록이 가리키는 원본이 백업에 없는 채로 목록만 새로 쓰면, 그 백업으로 되살린 라이브러리는 그림이
  // 없다. 이미 있는 파일은 건너뛰므로 처음 한 번만 무겁고(약 1GB) 그 뒤로는 새 그림만 복사한다.
  app.post('/api/library/backup-sync', async (req, res) => {
    try {
      const ids: string[] = Array.isArray(req.body?.ids) ? req.body.ids.map(String) : [];
      let copied = 0, present = 0, previews = 0;
      const missing: string[] = [];
      for (const id of ids) {
        if (!LIB_ID.test(id)) { missing.push(id); continue; }
        const dst = path.join(BACKUP_LIB_DIR, id);
        if (fs.existsSync(dst)) present++;
        else if (fs.existsSync(path.join(LIB_DIR, id))) { await copyAtomic(path.join(LIB_DIR, id), dst); copied++; }
        else { missing.push(id); continue; }
        const pvSrc = path.join(LIB_PREVIEW_DIR, id + '.jpg');
        const pvDst = path.join(BACKUP_LIB_PREVIEW_DIR, id + '.jpg');
        if (!fs.existsSync(pvDst) && fs.existsSync(pvSrc)) { await copyAtomic(pvSrc, pvDst); previews++; }
      }
      if (copied || previews || missing.length) {
        console.log(`[Library] backup: +${copied} original(s), +${previews} preview(s), ${present} already there${missing.length ? `, ${missing.length} MISSING` : ''}`);
      }
      res.json({ ok: true, copied, present, previews, missing });
    } catch (e: any) { res.status(500).json({ ok: false, error: e.message }); }
  });

  // 받은 영상의 레퍼런스 원본을 30일 정리에서 뺀다(26.10.801~) — 라이브러리 폴더로 한 벌 옮겨 둔다(이름 = 내용이라 같은 이름).
  // /api/cache/<id> 는 캐시에 없으면 라이브러리에서 찾으므로(resolveMediaFile) 주소는 그대로다. 그 영상을 30일 뒤 앱에 끌어다
  // 놓아도 이 PC 에서는 레퍼런스까지 되살아난다(src/lib/settings-box.ts). 라이브러리 폴더는 아무도 자동으로 지우지 않는다.
  // 같은 레퍼런스로 테이크를 여럿 받아도 한 벌이다.
  app.post('/api/cache/pin', async (req, res) => {
    try {
      const ids: string[] = Array.isArray(req.body?.ids) ? req.body.ids.map(String) : [];
      let pinned = 0, already = 0, gone = 0;
      for (const id of ids) {
        if (!PIN_ID.test(id)) continue;
        const dst = path.join(LIB_DIR, id);
        if (fs.existsSync(dst)) { already++; continue; }
        const src = path.join(CACHE_DIR, id);
        if (!fs.existsSync(src)) { gone++; continue; }
        await copyAtomic(src, dst);
        pinned++;
      }
      if (pinned) console.log(`[Cache] 받은 영상의 레퍼런스 ${pinned}개를 영구 보관${gone ? ` (이미 지워진 것 ${gone})` : ''}`);
      res.json({ ok: true, pinned, already, gone });
    } catch (e: any) { res.status(500).json({ ok: false, error: e.message }); }
  });

  // 이름을 바꾼 옛 영상 → 카드(26.10.801~). 영상 안 C2PA 고유번호로 taskId 를 찾는다(ncp.ts 'C2PA 고유번호').
  app.get('/api/media/by-c2pa/:id', (req, res) => {
    const id = String(req.params.id || '').toLowerCase();
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id)) return res.status(400).json({ ok: false });
    const taskId = taskIdForC2pa(id);
    if (!taskId) return res.status(404).json({ ok: false });
    res.json({ ok: true, taskId });
  });

  // Wipe the ENTIRE media-cache. Wired to the sidebar cleanup button — explicit
  // cleanup means full cleanup (user decision). Old messages' clipboard
  // references become unrecoverable; file references can still recover via
  // originalPath at reuse time.
  // ★ 12/21 — 비동기로(파일 수천 개를 멈춘 채로 지우면 그동안 창이 굳는다 — 캐시 합계 주석). 끝나면 합계 기억도 버린다.
  app.post('/api/cache/clear', async (_req, res) => {
    try {
      let deleted = 0, bytes = 0;
      const names = await fs.promises.readdir(CACHE_DIR);
      await eachLimited(names, 2, async (f) => {
        if (CONTROL_FILES.has(f)) return; // 원장은 캐시가 아니다 — CONTROL_FILES 주석 참고
        const fp = path.join(CACHE_DIR, f);
        const st = await fs.promises.stat(fp);
        // 재생 중인 파일(윈도우 EBUSY) 하나 때문에 비우기가 통째로 500 이 되지 않게 — 하나씩 시도한다.
        if (st.isFile()) { await fs.promises.unlink(fp); bytes += st.size; deleted++; }
      });
      // 썸네일 폴더는 30일 프루너가 안 건드린다. 사용자가 비우겠다고 할 때만 비운다.
      const posters = await fs.promises.readdir(posterDir()).catch(() => [] as string[]);   // 폴더가 없으면 지울 것도 없다
      await eachLimited(posters, 2, async (p) => {
        const pp = path.join(posterDir(), p);
        const pst = await fs.promises.stat(pp);
        if (pst.isFile()) { await fs.promises.unlink(pp); bytes += pst.size; deleted++; }
      });
      cacheStatsMemo = null;
      console.log(`[Cache] Cleared by user: ${deleted} files, ${(bytes / 1024 / 1024).toFixed(1)}MB`);
      res.json({ ok: true, deleted, bytes });
    } catch (e: any) { res.status(500).json({ ok: false, error: e.message }); }
  });

  // Read cached file
  app.get('/api/cache/:cacheId', (req, res) => {
    // 캐시에 없으면 어셋 라이브러리 원본에서 찾는다 — 옴니가 어셋 이미지를 이 경로로 읽는다.
    const cachePath = resolveMediaFile(req.params.cacheId);
    if (!cachePath) return res.status(404).json({ error: 'File not found in cache' });
    if (cachePath.startsWith(CACHE_DIR)) touchCache(cachePath); // 읽기도 사용 → 30일 시계 리셋
    res.sendFile(cachePath);
  });

  // 보관 상태. :taskId 와 겹치지 않도록 경로를 따로 뒀다.
  app.get('/api/archive/status', (_req, res) => res.json(archiveStats()));

  // 이 PC 가 어느 팀으로 집계되는지. 화면에 띄우기 위한 것이다.
  // R2·NCP 키가 없으면 앱이 아예 안 뜨는데, 팀 키를 모르는 경우만 조용히 넘어가고
  // 있었다 — 앱은 멀쩡히 돌고 리포트도 나가지만 사용량이 전부 UNKNOWN 으로 쌓인다.
  // 콘솔 한 줄이 유일한 신호라 아무도 못 본다. 한 달치 집계가 남의 것이 된 뒤에야
  // 알게 되는 종류의 실패다.
  // 부팅을 막지는 않는다. 새 팀 키가 발급될 때마다 그 팀이 앱을 못 쓰게 되는 쪽이
  // 더 나쁘다 — 집계는 나중에 고칠 수 있어도 멈춘 작업은 못 되돌린다.
  // 키가 아예 없는 경우는 여기까지 오지 않는다 — startServer() 첫 줄에서 이미
  // process.exit(1) 이다. 그래서 known:false 는 '키는 있는데 모르는 키' 하나뿐이다.
  // happywan — 이 팀에 HappyWan 키 · 주소가 왔나(26.12.08~). 없으면 화면이 모델 목록에서 HappyWan 을 숨긴다(팀별 키라 없는 팀이 있다).
  // minimax — 이 팀(개인판은 내 키)에 MiniMax 키가 있나(26.12.12~). 없으면 화면이 MiniMax 두 줄을 숨긴다.
  app.get('/api/team', (_req, res) => PERSONAL ? res.json({ team: '개인', known: true, happywan: hwReady(), minimax: mmReady(), kling: klReady(), klingOpen: klOpen(), bfl: flReady(), meta: mtReady() }) : res.json({
    team: teamName(),
    known: teamName() !== 'UNKNOWN',
    happywan: hwReady(),
    minimax: mmReady(),
    kling: klReady(),
    // klingOpen(26.12.17~) — 출시 예정 잠금이 풀렸나. 거짓이면 화면이 Kling 을 '출시 예정'으로만 보인다.
    klingOpen: klOpen(),
    // bfl(26.12.25~) — 이 팀에 FLUX 키가 있나. 없으면 화면이 FLUX 두 줄을 숨긴다.
    bfl: flReady(),
    // meta(26.12.25~) — 이 팀에 Meta 키가 있나. 없으면 화면이 Muse Video 2 를 숨긴다.
    meta: mtReady(),
  }));

  // ── 개인판 내 키(26.10.2005~) ── 회사판에서는 없다. 값은 받기만 하고 돌려주지 않는다(끝 네 글자만).
  app.get('/api/personal/status', (_req, res) => {
    if (!PERSONAL) return res.status(404).json({ error: 'not personal edition' });
    ensurePersonalKeys();
    res.json(personalStatus());
  });
  let personalSaving = false;
  app.post('/api/personal/keys', async (req, res) => {
    if (!PERSONAL) return res.status(404).json({ error: 'not personal edition' });
    if (personalSaving) {
      // 길만 바꾸는 요청(토글)은 앞의 저장(키 확인 중)이 끝나길 기다렸다가 바꾼다 — 거절하면 누른 토글이 안 먹는다(26.12.9, 최대 30초).
      // 기다림이 끝난 뒤 아래 personalSaving = true 까지 await 가 없어, 같이 기다리던 요청과 섞이지 않는다.
      const b0 = req.body && typeof req.body === 'object' ? req.body : {};
      const routeOnly = Object.keys(b0).length === 1 && (b0.route === 'direct' || b0.route === 'atlas');
      for (let i = 0; routeOnly && personalSaving && i < 300; i++) await new Promise(r => setTimeout(r, 100));
      if (personalSaving) return res.status(409).json({ error: '앞의 저장이 아직 끝나지 않았어요.' });
    }
    // 저장된 키를 아직 못 열었으면 저장하지 않는다 — 빈 키에 새 키만 얹어 쓰면 남은 키(R2 · Gemini)가 지워진다.
    if (!ensurePersonalKeys()) return res.status(503).json({ error: '저장된 키를 아직 여는 중이에요. 잠시 뒤 다시 해 주세요.' });
    personalSaving = true;
    try {
      const b = (req.body && typeof req.body === 'object') ? req.body : {};
      const cur = readPersonalKeys();
      const results: Record<string, { saved: boolean; ok: boolean; message: string }> = {};
      let changed = false;
      const looksLikeKey = (v: string) => /^[\x21-\x7e]{8,512}$/.test(v);
      for (const w of Array.isArray(b.clear) ? b.clear : []) {
        if (w !== 'byteplus' && w !== 'gemini' && w !== 'r2' && w !== 'happywan' && w !== 'atlas' && w !== 'minimax' && w !== 'kling' && w !== 'bfl' && w !== 'meta') continue;
        if ((cur as any)[w]) { delete (cur as any)[w]; changed = true; }
        results[w] = { saved: true, ok: true, message: '지웠어요.' };
      }
      if (typeof b.byteplus === 'string' && b.byteplus.trim()) {
        const k = b.byteplus.trim();
        if (!looksLikeKey(k)) results.byteplus = { saved: false, ok: false, message: '키 모양이 아니에요 — 공백 · 한글이 섞이지 않았는지 확인해 주세요.' };
        else {
          const company = await isCompanyKey(k);
          if (company === true) {
            results.byteplus = { saved: false, ok: false, message: '회사 팀 키는 개인판에 넣을 수 없어요.\n본인 BytePlus 계정에서 만든 키를 넣어 주세요.' };
          } else {
            const v = await verifyBytePlus(k);
            if (v === 'invalid') results.byteplus = { saved: false, ok: false, message: 'BytePlus 가 이 키를 받지 않아요(401). 키를 다시 복사해 주세요.' };
            else {
              cur.byteplus = k; changed = true; personalRefused = undefined;
              results.byteplus = { saved: true, ok: true, message: (v === 'ok' ? '확인했어요 — 저장했어요.' : `지금 확인하지 못했지만(${v}) 저장했어요. 생성할 때 BytePlus 가 다시 확인해요.`)
                + (company === null ? '\n(회사 키인지 확인하지 못했어요 — 다음에 켤 때 다시 확인해요.)' : '') };
            }
          }
        }
      }
      if (typeof b.gemini === 'string' && b.gemini.trim()) {
        const k = b.gemini.trim();
        if (!looksLikeKey(k)) results.gemini = { saved: false, ok: false, message: '키 모양이 아니에요 — 공백 · 한글이 섞이지 않았는지 확인해 주세요.' };
        else {
          const v = await verifyGemini(k);
          if (v === 'invalid') results.gemini = { saved: false, ok: false, message: 'Google 이 이 키를 받지 않아요. 키를 다시 복사해 주세요.' };
          else { cur.gemini = k; changed = true; results.gemini = { saved: true, ok: true, message: v === 'ok' ? '확인했어요 — 저장했어요.' : `지금 확인하지 못했지만(${v}) 저장했어요.` }; }
        }
      }
      if (b.happywan && typeof b.happywan === 'object') {
        const raw = b.happywan as Record<string, unknown>;
        const key = String(raw.key || '').trim();
        const base = String(raw.base || '').trim().replace(/\/+$/, '');
        // 주소는 hwBase() 가 믿는 모양만 — 워크스페이스 전용 주소(https://ws-….<지역>.maas.aliyuncs.com) · 시험용 127.0.0.1
        const baseOk = /^https:\/\/ws-[a-z0-9]+\.[a-z0-9-]+\.maas\.aliyuncs\.com$/.test(base) || /^http:\/\/127\.0\.0\.1:\d+$/.test(base);
        if (!looksLikeKey(key)) results.happywan = { saved: false, ok: false, message: '키 모양이 아니에요 — sk- 로 시작하는 API Key 를 공백 없이 붙여 넣어 주세요.' };
        else if (!baseOk) results.happywan = { saved: false, ok: false, message: '워크스페이스 주소는 https://ws-….〈지역〉.maas.aliyuncs.com 모양이에요(Model Studio › API Key 화면의 Base URL).' };
        else {
          const v = await verifyHappyWan(key, base);
          if (v === 'invalid') results.happywan = { saved: false, ok: false, message: '알리바바가 이 키를 받지 않아요(401).\n키와 워크스페이스 주소가 같은 워크스페이스 · 같은 지역인지 확인해 주세요.' };
          else { cur.happywan = { key, base }; changed = true; results.happywan = { saved: true, ok: true, message: v === 'ok' ? '확인했어요 — 저장했어요.' : `지금 확인하지 못했지만(${v}) 저장했어요.` }; }
        }
      }
      if (typeof b.atlas === 'string' && b.atlas.trim()) {
        const k = b.atlas.trim();
        if (!looksLikeKey(k)) results.atlas = { saved: false, ok: false, message: '키 모양이 아니에요 — 공백 · 한글이 섞이지 않았는지 확인해 주세요.' };
        else if (/^mgmt-/i.test(k)) results.atlas = { saved: false, ok: false, message: '관리 키(mgmt-…)는 생성에 못 써요. Atlas 콘솔 › API Keys 에서 apikey-… 로 시작하는 키를 만들어 넣어 주세요.' };
        else {
          const v = await verifyAtlas(k);
          if (v === 'invalid') results.atlas = { saved: false, ok: false, message: 'Atlas Cloud 가 이 키를 받지 않아요(401). 키를 다시 복사해 주세요.' };
          else if (v === 'scope') results.atlas = { saved: false, ok: false, message: 'Atlas Cloud 가 이 키로는 작업을 못 보게 해요(403) — 관리 키가 아닌 일반 API 키(apikey-…)인지 확인해 주세요.' };
          else { cur.atlas = k; changed = true; results.atlas = { saved: true, ok: true, message: v === 'ok' ? '확인했어요 — 저장했어요.' : `지금 확인하지 못했지만(${v}) 저장했어요. 생성할 때 Atlas 가 다시 확인해요.` }; }
        }
      }
      // MiniMax(26.12.12~) — 없는 작업을 조회해 확인(돈 안 듦). 틀린 키(401 · 1004 · 2049)만 거절하고, 확인을 못 하면 저장한다(다른 키와 같다).
      if (typeof b.minimax === 'string' && b.minimax.trim()) {
        const k = b.minimax.trim();
        if (!looksLikeKey(k)) results.minimax = { saved: false, ok: false, message: '키 모양이 아니에요 — 공백 · 한글이 섞이지 않았는지 확인해 주세요.' };
        else {
          const v = await verifyMiniMax(k);
          if (v === 'invalid') results.minimax = { saved: false, ok: false, message: 'MiniMax 가 이 키를 받지 않아요(401). 키를 다시 복사해 주세요(platform.minimax.io › API Keys).' };
          else { cur.minimax = k; changed = true; results.minimax = { saved: true, ok: true, message: v === 'ok' ? '확인했어요 — 저장했어요.' : `지금 확인하지 못했지만(${v}) 저장했어요. 생성할 때 MiniMax 가 다시 확인해요.` }; }
        }
      }
      // Kling(26.12.15~) — 없는 작업을 조회해 확인(돈 안 듦). 틀린 키(401 · 1000~1004)만 거절하고, 확인을 못 하면(403 권한 · IP 포함) 까닭과 함께 저장한다.
      if (typeof b.kling === 'string' && b.kling.trim()) {
        const k = b.kling.trim();
        if (!looksLikeKey(k)) results.kling = { saved: false, ok: false, message: '키 모양이 아니에요 — 공백 · 한글이 섞이지 않았는지 확인해 주세요.' };
        else {
          const v = await verifyKling(k);
          if (v === 'invalid') results.kling = { saved: false, ok: false, message: 'Kling 이 이 키를 받지 않아요(401). 새 API 키(kling.ai › 개발자 › API Key)를 다시 복사해 주세요 — 옛 Access Key · Secret Key 는 안 돼요.' };
          else { cur.kling = k; changed = true; results.kling = { saved: true, ok: true, message: v === 'ok' ? '확인했어요 — 저장했어요.' : `지금 확인하지 못했지만(${v}) 저장했어요. 생성할 때 Kling 이 다시 확인해요.` }; }
        }
      }
      // FLUX(26.12.25~) — 남은 크레딧을 물어 확인(돈 안 듦). 틀린 키만 거절하고, 확인을 못 하면 저장한다(다른 키와 같다).
      if (typeof b.bfl === 'string' && b.bfl.trim()) {
        const k = b.bfl.trim();
        if (!looksLikeKey(k)) results.bfl = { saved: false, ok: false, message: '키 모양이 아니에요 — 공백 · 한글이 섞이지 않았는지 확인해 주세요.' };
        else {
          const v = await verifyFlux(k);
          if (v === 'invalid') results.bfl = { saved: false, ok: false, message: 'BFL 이 이 키를 받지 않아요. 키를 다시 복사해 주세요(dashboard.bfl.ai › API Keys).' };
          else { cur.bfl = k; changed = true; results.bfl = { saved: true, ok: true, message: v === 'ok' ? '확인했어요 — 저장했어요.' : `지금 확인하지 못했지만(${v}) 저장했어요. 생성할 때 BFL 이 다시 확인해요.` }; }
        }
      }
      // Meta(26.12.25~) — 작업 목록을 물어 확인(돈 안 듦). 틀린 키만 거절하고, 확인을 못 하면 저장한다(다른 키와 같다).
      if (typeof b.meta === 'string' && b.meta.trim()) {
        const k = b.meta.trim();
        if (!looksLikeKey(k)) results.meta = { saved: false, ok: false, message: '키 모양이 아니에요 — 공백 · 한글이 섞이지 않았는지 확인해 주세요.' };
        else {
          const v = await verifyMeta(k);
          if (v === 'invalid') results.meta = { saved: false, ok: false, message: '메타가 이 키를 받지 않아요. 키를 다시 복사해 주세요(dev.meta.ai › API keys).' };
          else { cur.meta = k; changed = true; results.meta = { saved: true, ok: true, message: v === 'ok' ? '확인했어요 — 저장했어요.' : `지금 확인하지 못했지만(${v}) 저장했어요. 생성할 때 메타가 다시 확인해요.` }; }
        }
      }
      // 보내는 길 — 키 없이도 바꿀 수 있다(먼저 고르고 키를 넣어도 된다). 같은 값이면 쓰지 않는다.
      if (b.route === 'direct' || b.route === 'atlas') {
        if ((cur.route || 'direct') !== b.route) { cur.route = b.route; changed = true; }
        results.route = { saved: true, ok: true, message: b.route === 'atlas' ? '이제 Atlas Cloud 로 보내요.' : '이제 원천 API(본인 BytePlus · 알리바바 · MiniMax · Kling · FLUX · Meta · Google 키)로 보내요.' };
      }
      if (b.r2 && typeof b.r2 === 'object') {
        const raw = b.r2 as Record<string, unknown>;
        const c = {
          endpoint: normalizeR2Endpoint(String(raw.endpoint || '')),
          bucket: String(raw.bucket || '').trim(),
          keyId: String(raw.keyId || '').trim(),
          secret: String(raw.secret || '').trim(),
        };
        if (!c.endpoint) results.r2 = { saved: false, ok: false, message: '엔드포인트를 https:// 로 시작하는 주소로 넣어 주세요.' };
        else if (!c.bucket || !c.keyId || !c.secret) results.r2 = { saved: false, ok: false, message: '네 칸(엔드포인트 · 버킷 · 키 ID · 비밀 키)을 모두 넣어 주세요.' };
        else {
          const v = await verifyR2(c);
          if (v.ok) { cur.r2 = c; changed = true; }
          results.r2 = { saved: v.ok, ok: v.ok, message: v.message };
        }
      }
      if (changed) {
        try { writePersonalKeys(cur); }
        catch (e: any) { return res.status(500).json({ error: e?.message || '저장하지 못했어요.', results }); }
        applyPersonalKeys(cur);
      }
      console.log(`[Personal] 내 키 ${Object.entries(results).map(([k, r]) => `${k}:${r.saved ? '저장' : '안 함'}`).join(' · ') || '변경 없음'}`);
      res.json({ ok: true, results, status: personalStatus() });
    } finally { personalSaving = false; }
  });

  // ── 에이전트 작업함 (26.10.302~) ─────────────────────────────────────────────
  // 같은 PC 의 에이전트(Claude Code·Codex 의 freewill 커넥터)가 생성 요청을 넣는 곳. 서버는 받아 두기만
  // 하고, 실제로 보내는 건 앱 화면(ChatArea)이 사람이 전송 버튼을 누르는 것과 같은 길(handleSend)로 한다.
  // 그래서 생성 중 카드 · 권한 검사 · 트래커 보고 · NCP 보관 · 폴링이 전부 평소대로다.
  //   에이전트: GET /api/agent/manual(사용 설명서) → POST /api/agent/jobs → GET /api/agent/jobs/:id 로 진행을 본다.
  //             상태는 GET /api/agent/status.
  //   화면:     POST /api/agent/jobs/claim (2초마다 — 지금 프로젝트·과금 선택·권한도 같이 알린다)
  //             → 보낸 뒤 POST /api/agent/jobs/:id/report 로 카드 상태를 올린다.
  //             POST /api/agent/manual — 설명서(src/lib/agent-inbox.ts, MODELS 에서 자동 생성)를 올린다.
  // ★ 설명서 버전은 작업함 응답마다 붙인다. 에이전트는 읽은 버전을 요청의 manual 에 적어 보내고, 지금 앱의 버전과
  //   다르면 받지 않고 "업데이트됐으니 다시 읽어" 로 돌려보낸다 — 한 채팅방을 오래 써도 보낼 때마다 지금 앱에 맞춰진다.
  // ★ 진행 확인을 /api/byteplus/tasks/:id 로 하게 만들지 마라 — 그 조회는 성공을 처음 본 순간 트래커 보고와
  //   NCP 보관을 하고 작업→프로젝트 기록을 지운다. 화면과 에이전트가 같이 조회하면 그 순서가 엇갈린다.
  // 이 라우트들도 위의 127.0.0.1 바인딩 + 다른 출처 거절 미들웨어 뒤에 있다. 메모리에만 둔다(앱을 껐다 켜면
  // 사라진다). 24시간 지난 것은 지운다.
  // ★ 화면이 가져간 작업은 절대 다시 내놓지 않는다. 화면이 보내는 도중 멈췄으면 이미 BytePlus 에 작업이
  //   만들어졌을 수 있다 — 다시 내놓으면 같은 영상이 두 번 과금된다. 대신 그 화면이 1분 넘게 안 들르면
  //   실패로 닫고 "앱에서 생성됐는지 확인" 하라고 알린다.
  // 26.10.2002~ 화면이 작성 칸을 빌리지 않고 spec.projectId(없으면 spec.project 이름)의 프로젝트로 바로 보낸다 — 열린
  //   프로젝트가 바뀌지 않는다. 과금은 그 프로젝트로 보낼 때의 코드(26.10.2004~ 앱 전체에 하나 — 공동 코드)다. 코드가 없으면
  //   작업을 내주지 않고 기다린다(needsBilling, 사람이 고를 때까지 · 10분). 화면이 claim 마다 프로젝트별 코드(projects)를 알려 준다
  //   — 지금은 모두 같은 값이지만 판단 모양은 프로젝트마다로 둔다(정책은 화면의 projectBilling 한 곳).
  // 레퍼런스 하나 — 파일 경로, 또는 BytePlus 에셋(asset://… + 종류, 26.11.2301~ — 화면이 주소 그대로 보낸다).
  type AgentRef = { path: string; role?: string } | { asset: string; type: 'image_url' | 'video_url' | 'audio_url'; role?: string };
  type AgentJob = {
    id: string; createdAt: number; updatedAt: number;
    status: 'pending' | 'taken' | 'sent' | 'done' | 'failed';
    spec: { prompt: string; project?: string; projectId?: string; billing?: string; name?: string; settings: Record<string, unknown>; refs: AgentRef[] };
    takenBy?: string; error?: string; projectName?: string; projectId?: string; messages?: unknown[]; warnings?: string[];
    needsBilling?: boolean; waitingFor?: { project: string; projectId: string };   // 프로젝트 코드를 기다리는 중(대상 프로젝트)
  };
  type ScreenProject = { id: string; name: string; billing: string | null };
  // 작업의 대상 — 화면의 agentResolveProject(ChatArea)와 같은 규칙: id 먼저, project 칸이 id 면 그것, 아니면 이름 그대로.
  // 같은 이름이 둘이거나 못 찾거나 id 와 이름이 서로 다르면 null — 그런 작업은 내준다(화면이 후보 · 이유를 붙여 실패로 돌려준다).
  const agentJobTarget = (j: AgentJob, list: ScreenProject[]): ScreenProject | null => {
    const n = (j.spec.project || '').trim();
    if (j.spec.projectId) {
      const t = list.find(x => x.id === j.spec.projectId) || null;
      if (t && n && n !== t.id && n !== t.name.trim()) return null;
      return t;
    }
    if (!n) return null;
    const byId = list.find(x => x.id === n);
    if (byId) return byId;
    const hits = list.filter(x => x.name.trim() === n);
    return hits.length === 1 ? hits[0] : null;
  };
  const agentJobs = new Map<string, AgentJob>();
  let agentScreen: {
    at: number; project?: string; billing?: string | null; generating?: boolean; composer?: boolean;
    allowedModels?: string[]; fourK?: boolean; fourK25?: boolean; billingReady?: boolean;
  } = { at: 0 };
  let agentManual: { version: string; manual: unknown; text: string } | null = null;   // 화면이 올린 설명서
  const manualVersionNow = () => agentManual?.version ?? null;
  const staleNotice = (have: string) => `앱이 업데이트됐습니다(읽은 설명서 ${have} → 지금 ${manualVersionNow()}). `
    + '설명서를 다시 읽고(GET /api/agent/manual · send-to-seedance.mjs --manual) 그 기준으로 확인 카드를 다시 보여 준 뒤, '
    + 'manual 을 새 버전으로 바꿔 보내 주세요.';
  const agentScreenSeen = new Map<string, number>();   // 화면(창)마다 마지막으로 들른 시각
  const pruneAgentJobs = () => {
    const now = Date.now();
    const cut = now - 24 * 3600 * 1000;
    for (const [k, j] of agentJobs) if (j.updatedAt < cut) agentJobs.delete(k);
    for (const j of agentJobs.values()) {
      // 10분 안에 화면이 못 가져간 요청은 닫는다(입력 중 · 갤러리 화면 · 앱 꺼짐). 한참 뒤 갑자기 생성되면 안 된다.
      if (j.status === 'pending' && now - j.createdAt > 10 * 60000) {
        j.status = 'failed'; j.updatedAt = now;
        j.error = j.needsBilling && j.waitingFor
          ? '시댄스의 프로젝트 코드가 10분 동안 골라지지 않아 취소했습니다. 사람에게 앱 설정 패널 맨 위 "프로젝트 코드" 를 골라 달라고 한 뒤 다시 보내 주세요.'
          : agentScreen.billingReady === false
            ? '앱이 프로젝트 코드 목록(시트)을 아직 받지 못해 10분 동안 보내지 못했습니다. 앱의 인터넷 · 시트 연결을 확인해 달라고 한 뒤 다시 보내 주세요.'
            : '앱이 10분 안에 이 요청을 받지 못해 취소했습니다(앱이 꺼져 있었거나 다른 요청을 보내느라 바빴습니다). 다시 보내 주세요.';
        j.needsBilling = false;
        console.warn(`[Agent] job ${j.id} → failed (10분 대기)`);
        continue;
      }
      if (j.status !== 'taken') continue;
      const seen = agentScreenSeen.get(j.takenBy || '') || 0;
      if (now - Math.max(seen, j.updatedAt) > 60000) {
        j.status = 'failed'; j.updatedAt = now;
        j.error = '앱 화면이 이 작업을 받은 뒤 응답이 없습니다(앱을 닫았거나 새로고침). 앱에서 생성됐는지 확인한 뒤, 안 됐으면 다시 보내 주세요.';
        console.warn(`[Agent] job ${j.id} → failed (화면 응답 없음)`);
      }
    }
  };
  const openAgentJobs = () => [...agentJobs.values()].filter(j => j.status === 'pending' || j.status === 'taken');
  const waitingJobs = () => [...agentJobs.values()].filter(j => j.status === 'pending' && j.needsBilling && j.waitingFor);

  app.get('/api/agent/status', (req, res) => {
    pruneAgentJobs();
    // ?manual=<에이전트가 읽은 버전> 을 주면 낡았는지 바로 알려 준다(보내기 전 확인 단계에서).
    const have = typeof req.query.manual === 'string' ? req.query.manual : '';
    const stale = !!have && !!agentManual && have !== agentManual.version;
    res.json({
      ok: true,
      screenAlive: Date.now() - agentScreen.at < 8000,   // 화면이 작업함을 들여다보고 있나 (2초마다 들른다)
      project: agentScreen.project ?? null,              // 지금 열린 프로젝트(사이드바)
      billing: agentScreen.billing ?? null,               // 과금 프로젝트 선택 — null 이면 아직 안 고름
      allowedModels: agentScreen.allowedModels ?? null,   // 그 과금 프로젝트로 지금 쓸 수 있는 모델
      fourK: !!agentScreen.fourK,                         // 2.0 4K — 26.11.1801~ 화면이 늘 true(누구나). 옛 화면(≤1702)은 옛 뜻(그 코드의 4K 권한)
      fourK25: !!agentScreen.fourK25,                     // 4K 권한(시트 F열 '4K 허용', 26.11.1801~)
      generating: !!agentScreen.generating,
      // false = 코드 목록(시트)을 아직 못 받아 요청을 가져가지 않는다 — 기다리는 이유를 말할 때(화면이 들른 적 없으면 null).
      billingReady: agentScreen.billingReady ?? null,
      composer: agentScreen.composer !== false,           // false = 갤러리 화면(작성 칸이 없어 받지 못함)
      pending: openAgentJobs().length,
      // 26.10.2002~ 프로젝트 코드를 기다리는 작업 — 사람에게 시댄스의 프로젝트 코드를 골라 달라고 할 것.
      needsBilling: waitingJobs().length > 0,
      waitingBilling: waitingJobs().map(j => ({ job: j.id, name: j.spec.name ?? null, project: j.waitingFor!.project, projectId: j.waitingFor!.projectId })),
      features: (agentManual?.manual as any)?.features ?? [],
      manualVersion: manualVersionNow(),
      ...(have ? { manualStale: stale, ...(stale ? { notice: staleNotice(have) } : {}) } : {}),
    });
  });

  // 사용 설명서 — 화면이 자기 코드(MODELS · 패널 목록)에서 만들어 올리고, 에이전트가 읽는다.
  app.post('/api/agent/manual', (req, res) => {
    const b = req.body || {};
    if (typeof b.version !== 'string' || !b.version || b.version.length > 80) return res.status(400).json({ error: 'version 이 없습니다' });
    if (typeof b.text !== 'string' || b.text.length > 300000) return res.status(400).json({ error: 'text 가 없거나 너무 깁니다' });
    if (!b.manual || typeof b.manual !== 'object') return res.status(400).json({ error: 'manual 이 없습니다' });
    if (agentManual?.version !== b.version) console.log(`[Agent] 설명서 ${b.version}`);
    agentManual = { version: b.version, manual: b.manual, text: b.text };
    res.json({ ok: true });
  });
  app.get('/api/agent/manual', (_req, res) => {
    if (!agentManual) return res.status(503).json({ error: '앱 화면이 아직 설명서를 올리지 않았습니다 — 시댄스 창이 열려 있는지 확인해 주세요.' });
    res.json({ ok: true, version: agentManual.version, manual: agentManual.manual, text: agentManual.text });
  });

  app.post('/api/agent/jobs', (req, res) => {
    const b = req.body || {};
    // 설명서 버전 확인 — 에이전트가 읽은 설명서가 지금 앱의 것이어야 받는다.
    if (!agentManual) return res.status(503).json({ error: '앱 화면이 아직 준비되지 않았습니다(설명서 없음) — 시댄스 창이 열려 있는지 확인해 주세요.' });
    if (typeof b.manual !== 'string' || !b.manual) {
      return res.status(400).json({ error: '설명서 버전(manual)이 없습니다 — 설명서를 먼저 읽고(GET /api/agent/manual · send-to-seedance.mjs --manual) 그 version 을 manual 에 적어 보내 주세요.', needManual: true, manualVersion: manualVersionNow() });
    }
    if (b.manual !== agentManual.version) return res.status(409).json({ error: staleNotice(b.manual), stale: true, manualVersion: manualVersionNow() });
    // 글자 칸은 글자만 · 길이 상한 — 받아서 고치지 않고 거절 + 이유(26.11.1802~, src/lib/agent-input.ts). 예전엔 글자가 아니면 '' 로 보고
    // "prompt 가 비었습니다" 라고 해서 PowerShell 객체를 보낸 쪽이 이유를 알 수 없었다.
    const ps = findPowerShellObject(b);
    if (ps) return res.status(400).json({ error: `${ps} 칸이 PowerShell 객체입니다 — 글자로 보내 주세요. ${POWERSHELL_HINT}`, code: 'powershell_object' });
    let prompt = '';
    let refs: AgentRef[] = [];
    try {
      prompt = agentText(b.prompt, 'prompt', { max: AGENT_LIMITS.prompt, required: true, code: 'bad_prompt' })!;
      agentText(b.project, 'project', { max: AGENT_LIMITS.name });
      agentText(b.projectId, 'projectId', { max: 80 });
      agentText(b.billing, 'billing', { max: AGENT_LIMITS.name });
      agentText(b.name, 'name', { max: 120 });
      if (b.settings !== undefined && b.settings !== null && (typeof b.settings !== 'object' || Array.isArray(b.settings))) throw new AgentInputError('bad_field', `settings 는 객체여야 합니다(받은 것: ${kindOf(b.settings)}).`);
      if (b.refs !== undefined && b.refs !== null && !Array.isArray(b.refs)) throw new AgentInputError('bad_field', `refs 는 배열이어야 합니다(받은 것: ${kindOf(b.refs)}).`);
      const rawRefs: unknown[] = Array.isArray(b.refs) ? b.refs : [];
      if (rawRefs.length > 50) throw new AgentInputError('too_long', '레퍼런스는 50개까지입니다');
      // 경로 자리에 에셋이 오면(글자 · { path }) 종류를 알 수 없어 받지 않는다 — 거절 + 고치는 법(예전엔 파일로 찾다 '없는 파일' 로 실패, 26.11.2301~).
      // 에셋 ID 모양은 문서의 asset-YYYYMMDDhhmmss-xxxxx 만 본다 — 'asset-01.png' 같은 파일 이름을 에셋으로 잘못 거절하지 않게.
      const looksAsset = (p: string) => /^\s*asset:\/\//i.test(p) || /^\s*asset-\d{8,}-[A-Za-z0-9]+\s*$/i.test(p);
      const assetHint = (i: number, p: string) => `refs[${i}] 는 BytePlus 에셋으로 보입니다 — { "asset": "${p.trim().slice(0, 80)}", "type": "image" | "video" | "audio" } 로 주세요.`;
      refs = rawRefs.map((r: any, i): AgentRef => {
        if (typeof r === 'string') {
          const p = agentText(r, `refs[${i}]`, { max: AGENT_LIMITS.path, required: true })!;
          if (looksAsset(p)) throw new AgentInputError('bad_field', assetHint(i, p));
          return { path: p };
        }
        if (!r || typeof r !== 'object' || Array.isArray(r)) throw new AgentInputError('bad_field', `refs[${i}] 는 경로 글자 · { path, role } · { asset, type } 이어야 합니다(받은 것: ${kindOf(r)}).`);
        const role = agentText(r.role, `refs[${i}].role`, { max: AGENT_LIMITS.short });
        // BytePlus 에셋(asset://, 26.11.2301~) — 파일이 아니다. 앱이 주소 그대로 보내고, 프롬프트의 [Image N] 번호에 같이 들어간다.
        if (r.asset !== undefined && r.asset !== null) {
          if (r.path !== undefined && r.path !== null) throw new AgentInputError('bad_field', `refs[${i}] 는 path 와 asset 중 하나만 적어 주세요.`);
          const raw = agentText(r.asset, `refs[${i}].asset`, { max: 240, required: true })!;
          const asset = normalizeAssetRef(raw);
          if (!asset) throw new AgentInputError('bad_field', `refs[${i}].asset 은 BytePlus 에셋 ID 여야 합니다 — 예: "asset-20260410114236-8cdfz" 또는 "asset://asset-20260410114236-8cdfz" (받은 것: "${raw.slice(0, 80)}").`);
          // 설명서에 적은 값만(고쳐 받지 않는다 — 대소문자 · 공백도 그대로 본다, §7-55). *_url 꼴은 BytePlus 의 content 종류 이름이라 같이 받는다.
          const t = agentText(r.type, `refs[${i}].type`, { max: AGENT_LIMITS.short, required: true })!;
          const type = t === 'image' || t === 'image_url' ? 'image_url' : t === 'video' || t === 'video_url' ? 'video_url' : t === 'audio' || t === 'audio_url' ? 'audio_url' : null;
          if (!type) throw new AgentInputError('bad_field', `refs[${i}].type 은 "image" · "video" · "audio" 중 하나입니다(받은 것: "${t.slice(0, 40)}").`);
          return { asset, type, ...(role ? { role } : {}) };
        }
        const p = agentText(r.path, `refs[${i}].path`, { max: AGENT_LIMITS.path, required: true })!;
        if (looksAsset(p)) throw new AgentInputError('bad_field', assetHint(i, p));
        return { path: p, ...(role ? { role } : {}) };
      });
    } catch (e: any) {
      if (e instanceof AgentInputError) return res.status(400).json({ error: e.message, code: e.code });
      throw e;
    }
    // 보낼 프로젝트는 꼭 — 26.10.2002~ 열린 프로젝트로 대신 가지 않는다.
    const hasProjectId = typeof b.projectId === 'string' && !!b.projectId.trim();
    const hasProject = typeof b.project === 'string' && !!b.project.trim();
    if (!hasProjectId && !hasProject) return res.status(400).json({ error: '보낼 프로젝트가 없습니다 — projectId(projects.list 의 id) 또는 project(사이드바 이름 그대로)를 적어 주세요.' });
    const settings = b.settings && typeof b.settings === 'object' && !Array.isArray(b.settings) ? b.settings : {};
    pruneAgentJobs();
    if (openAgentJobs().length >= 30) return res.status(429).json({ error: '아직 보내지 않은 작업이 30개입니다 — 앱이 처리할 때까지 기다려 주세요' });
    const id = crypto.randomUUID();
    const now = Date.now();
    agentJobs.set(id, {
      id, createdAt: now, updatedAt: now, status: 'pending',
      spec: {
        prompt, settings, refs,
        // 보낼 프로젝트(projectId · 이름 — 둘 다 적었는데 다르면 화면이 보내지 않는다)와 확인 카드에서 본 코드 이름(billing —
        // 그 프로젝트의 지금 코드와 다르면 보내지 않는다). 26.10.2002~ 열린 프로젝트와는 상관없다.
        ...(hasProject ? { project: b.project.trim() } : {}),
        ...(hasProjectId ? { projectId: b.projectId.trim().slice(0, 80) } : {}),
        ...(typeof b.billing === 'string' && b.billing.trim() ? { billing: b.billing.trim() } : {}),
        ...(typeof b.name === 'string' && b.name.trim() ? { name: b.name.trim().slice(0, 120) } : {}),
      },
    });
    console.log(`[Agent] job ${id} 받음 (레퍼런스 ${refs.length}개)`);
    res.json({ ok: true, id, manualVersion: manualVersionNow() });
  });

  app.post('/api/agent/jobs/claim', (req, res) => {
    const b = req.body || {};
    const now = Date.now();
    const screen = typeof b.screen === 'string' ? b.screen.slice(0, 64) : '';
    if (screen) agentScreenSeen.set(screen, now);
    for (const [k, t] of agentScreenSeen) if (now - t > 3600000) agentScreenSeen.delete(k);
    agentScreen = {
      at: now,
      project: typeof b.project === 'string' ? b.project : undefined,
      billing: typeof b.billing === 'string' ? b.billing : null,
      generating: !!b.generating,
      composer: b.composer !== false,
      allowedModels: Array.isArray(b.allowedModels) ? b.allowedModels.filter((x: unknown) => typeof x === 'string').slice(0, 50) : undefined,
      fourK: b.fourK === true,
      fourK25: b.fourK25 === true,
      billingReady: b.billingReady !== false,
    };
    // 받다 끊긴 것 닫기(26.10.2002 검토) — 화면은 받은 요청 · 명령 id 를 끝 보고가 닿을 때까지 working 에 실어 보낸다. 이 화면이
    // 가져간 taken 인데 30초가 지나도(claim 응답 제한 15초의 두 배) working 에 없으면, 화면이 그 응답을 못 받았거나 끝 보고를
    // 잃은 것이다 — 다시 내놓지 않고(§7-24 두 번 과금) 실패로 닫고 '앱에서 확인' 을 안내한다. 전에는 화면이 계속 들르니
    // '화면 응답 없음' 도 안 걸려 taken 에 영원히 굳었다. working 을 안 보내는 화면은 건너뛴다.
    if (screen && Array.isArray(b.working)) {
      const working = new Set(b.working.filter((x: unknown) => typeof x === 'string').slice(0, 500));
      for (const j of agentJobs.values()) {
        if (j.status !== 'taken' || j.takenBy !== screen || working.has(j.id) || now - j.updatedAt < 30000) continue;
        j.status = 'failed'; j.updatedAt = now;
        j.error = '앱 화면이 이 요청을 받다가 연락이 끊겼습니다(받지 못했거나 결과를 알리지 못함). 앱에서 그 프로젝트에 카드가 생겼는지 확인한 뒤, 없으면 다시 보내 주세요.';
        console.warn(`[Agent] job ${j.id} → failed (받다 끊김)`);
      }
      for (const c of agentCmds.values()) {
        if (c.status !== 'taken' || c.takenBy !== screen || working.has(c.id) || now - c.updatedAt < 30000) continue;
        c.status = 'failed'; c.updatedAt = now;
        c.error = '앱 화면이 이 명령을 받다가 연락이 끊겼습니다. 앱에서 결과를 확인한 뒤 필요하면 다시 보내 주세요.';
        console.warn(`[Agent] 명령 ${c.command} ${c.id} → failed (받다 끊김)`);
        settleCmd(c);
      }
    }
    pruneAgentJobs();
    pruneAgentCmds();
    // manualVersion: 화면은 자기 설명서와 다르면(서버가 다시 떴거나 처음) 올린다.
    const manualVersion = manualVersionNow();
    // 명령(26.10.305~)이 있으면 명령만 준다 — 그 틱엔 생성 요청을 주지 않는다(project.open 같은 명령 뒤의 생성은
    // 화면이 새로 그려진 다음 틱에 받아야 지금 프로젝트를 제대로 본다). 입력 중이어도(peek) 명령은 받는다.
    if (screen && b.takeCommands) {
      const cmds = [...agentCmds.values()].filter(c => c.status === 'pending').sort((x, y) => x.createdAt - y.createdAt).slice(0, 5);
      if (cmds.length) {
        for (const c of cmds) { c.status = 'taken'; c.updatedAt = now; c.takenBy = screen; }
        return res.json({ job: null, commands: cmds.map(c => ({ id: c.id, command: c.command, args: c.args })), manualVersion });
      }
    }
    // 프로젝트마다 코드가 있는지(화면이 가져갈 수 있을 때만 보낸다) — 코드가 없는 프로젝트의 작업은 내주지 않고 기다린다.
    const list: ScreenProject[] | null = Array.isArray(b.projects)
      ? b.projects.filter((x: any) => x && typeof x.id === 'string' && typeof x.name === 'string')
        .slice(0, 5000).map((x: any) => ({ id: x.id, name: x.name, billing: typeof x.billing === 'string' && x.billing ? x.billing : null }))
      : null;
    // 기다림 표시는 화면이 처리 중(peek)이어도 매번 다시 본다 — 늦게 뜨지 않게(26.10.2002 검토).
    const pending = [...agentJobs.values()].filter(j => j.status === 'pending').sort((x, y) => x.createdAt - y.createdAt);
    if (list) {
      for (const j of pending) {
        const t = agentJobTarget(j, list);
        if (t && !t.billing) {
          if (!j.needsBilling) console.log(`[Agent] job ${j.id} — 프로젝트 코드를 기다림("${t.name}" 로 보낼 요청)`);
          j.needsBilling = true; j.waitingFor = { project: t.name, projectId: t.id };
        } else { j.needsBilling = false; delete j.waitingFor; }
      }
    }
    // 가져가기 — 화면이 바쁘지 않고 코드 목록을 받은 뒤에만(목록 전이면 다 '코드 없음' 으로 보인다). 코드를 기다리는 작업은
    // 건너뛴다 — 뒤의 다른 프로젝트 작업은 막지 않는다.
    let next: AgentJob | undefined;
    if (!b.peek && screen && b.billingReady !== false) next = pending.find(j => !j.needsBilling);
    // 화면이 그 프로젝트에 알린다(설정 패널 '프로젝트 코드' 옆) — 프로젝트 id → 기다리는 수.
    const waitingBilling: Record<string, number> = {};
    for (const j of waitingJobs()) waitingBilling[j.waitingFor!.projectId] = (waitingBilling[j.waitingFor!.projectId] || 0) + 1;
    // 차례를 기다리는 수(코드 기다림 · 지금 내주는 것 빼고) — 화면은 2초에 하나씩 가져가므로 한꺼번에 많이 오면
    // 카드가 되기 전까지 여기 줄 서 있다. 미니 창이 '대기' 에 더해 알린다(26.11.13~, 칸 더하기만).
    const inLine = pending.filter(j => !j.needsBilling && j !== next).length;
    // peek: 상태만 알리고 가져가지는 않는다 — 화면이 다른 요청을 보내는 중일 때.
    if (!next) return res.json({ job: null, manualVersion, waitingBilling, inLine });
    next.status = 'taken'; next.updatedAt = now; next.takenBy = screen;
    res.json({ job: { id: next.id, ...next.spec }, manualVersion, waitingBilling, inLine });
  });

  app.post('/api/agent/jobs/:id/report', (req, res) => {
    const j = agentJobs.get(req.params.id);
    if (!j) return res.status(404).json({ error: 'no such job' });
    const b = req.body || {};
    if (b.status === 'sent' || b.status === 'done' || b.status === 'failed') {
      // 'done' 은 끝 — 늦게 닿은 'sent'(화면이 다시 보낸 보고)로 되돌리지 않는다. 'failed'(응답 없음 · 받다 끊김) 뒤의 'sent' · 'done' 은 사실이다.
      if (!(j.status === 'done' && b.status !== 'done')) j.status = b.status;
      j.needsBilling = false;
    }
    // 늦게라도 화면이 '보냈다' 고 알려 오면 그게 사실이다 — 응답 없음으로 닫아 둔 문구를 지운다.
    if (typeof b.error === 'string') j.error = b.error.slice(0, 4000);
    else if (b.status === 'sent') delete j.error;
    if (typeof b.project === 'string') j.projectName = b.project;
    if (typeof b.projectId === 'string') j.projectId = b.projectId;
    if (Array.isArray(b.warnings)) j.warnings = b.warnings.filter((x: unknown) => typeof x === 'string').slice(0, 10).map((x: string) => x.slice(0, 1000));
    if (Array.isArray(b.messages)) j.messages = b.messages.slice(0, 10);
    j.updatedAt = Date.now();
    if (j.status === 'failed' || j.status === 'done') console.log(`[Agent] job ${j.id} → ${j.status}${j.error ? ` (${j.error.split('\n')[0]})` : ''}`);
    res.json({ ok: true });
  });

  app.get('/api/agent/jobs/:id', (req, res) => {
    pruneAgentJobs();
    const j = agentJobs.get(req.params.id);
    if (!j) return res.status(404).json({ error: '없는 작업입니다 (앱을 다시 켜면 작업함이 비워집니다)' });
    res.json({
      id: j.id, name: j.spec.name, status: j.status, error: j.error,
      project: j.projectName ?? j.waitingFor?.project, projectId: j.projectId ?? j.waitingFor?.projectId ?? j.spec.projectId,
      // 26.10.2002~ 프로젝트 코드를 기다리는 중(pending 일 때만) — 사람에게 시댄스의 프로젝트 코드를 골라 달라고 할 것.
      needsBilling: j.status === 'pending' && !!j.needsBilling,
      ...(j.warnings?.length ? { warnings: j.warnings } : {}),
      messages: j.messages || [], createdAt: j.createdAt, updatedAt: j.updatedAt, manualVersion: manualVersionNow(),
    });
  });

  // 보낸 뒤 끝을 기다리는 작업 — 화면만 다시 뜨면(렌더러 재생성 · 새로고침) 화면이 들고 있던 목록(agentActive)이 사라져 'sent' 에 굳었다.
  // 켠 화면이 처음 한 번 물어 이어 받는다(26.11.601). 앱을 껐다 켜면 서버도 다시 떠서 여기는 빈다 — 그때는 커넥터가 카드 id 로 이어 받는다.
  app.get('/api/agent/sent', (_req, res) => {
    pruneAgentJobs();
    const jobs = [...agentJobs.values()]
      .filter(j => j.status === 'sent' && j.projectId && j.messages?.length)
      .map(j => ({ id: j.id, projectId: j.projectId, ids: (j.messages as any[]).map(m => m?.id).filter(x => typeof x === 'string') }));
    res.json({ jobs });
  });

  // ── 에이전트 명령 (26.10.305~) ───────────────────────────────────────────────
  // 생성 말고 앱 기능(프로젝트 · 어셋 라이브러리 · 카드 · 과금 목록 보기)을 에이전트가 쓰는 길. 화면이 2초마다 가져가
  // 앱 버튼과 같은 함수로 실행하고 결과를 올린다(ChatArea agentCommands — 목록은 src/lib/agent-inbox.ts AGENT_COMMANDS).
  // 에이전트의 POST 는 결과가 올 때까지(기본 30초, 최대 120초) 기다렸다가 답한다. 더 걸리면 GET 으로 이어서 본다.
  // 생성 요청과 같은 규칙: 설명서 버전 확인, 가져간 명령은 다시 내놓지 않음(화면이 1분 넘게 안 오면 실패로 닫음).
  // ★ 지우기와 과금 프로젝트 고르기는 명령이 없다(사용자 결정 2026-10-03). 서버는 명령 이름을 거르지 않는다 —
  //   모르는 이름은 화면이 "모르는 명령" 으로 돌려보낸다(목록이 화면 한 곳에만 있게).
  type AgentCmd = {
    id: string; createdAt: number; updatedAt: number; command: string; args: Record<string, unknown>;
    status: 'pending' | 'taken' | 'done' | 'failed'; takenBy?: string; result?: unknown; error?: string;
  };
  const agentCmds = new Map<string, AgentCmd>();
  const cmdWaiters = new Map<string, Array<() => void>>();
  const settleCmd = (c: AgentCmd) => { const ws = cmdWaiters.get(c.id); cmdWaiters.delete(c.id); ws?.forEach(w => w()); };
  const cmdView = (c: AgentCmd) => ({
    id: c.id, command: c.command, status: c.status,
    ...(c.result !== undefined ? { result: c.result } : {}), ...(c.error ? { error: c.error } : {}),
    manualVersion: manualVersionNow(),
  });
  function pruneAgentCmds() {
    const now = Date.now();
    for (const [k, c] of agentCmds) {
      if ((c.status === 'done' || c.status === 'failed') && now - c.updatedAt > 3600000) { agentCmds.delete(k); continue; }
      if (c.status === 'pending' && now - c.createdAt > 10 * 60000) {
        c.status = 'failed'; c.updatedAt = now;
        c.error = '앱이 10분 안에 이 명령을 받지 못했습니다(앱이 꺼져 있었거나 다른 일을 하던 중). 다시 보내 주세요.';
        settleCmd(c); continue;
      }
      if (c.status === 'taken') {
        const seen = agentScreenSeen.get(c.takenBy || '') || 0;
        if (now - Math.max(seen, c.updatedAt) > 60000) {
          c.status = 'failed'; c.updatedAt = now;
          c.error = '앱 화면이 이 명령을 받은 뒤 응답이 없습니다(앱을 닫았거나 새로고침). 앱에서 결과를 확인한 뒤 필요하면 다시 보내 주세요.';
          settleCmd(c);
        }
      }
    }
  }

  app.post('/api/agent/commands', async (req, res) => {
    const b = req.body || {};
    if (!agentManual) return res.status(503).json({ error: '앱 화면이 아직 준비되지 않았습니다(설명서 없음) — 시댄스 창이 열려 있는지 확인해 주세요.' });
    if (typeof b.manual !== 'string' || !b.manual) {
      return res.status(400).json({ error: '설명서 버전(manual)이 없습니다 — 설명서를 먼저 읽고(GET /api/agent/manual · send-to-seedance.mjs --manual) 그 version 을 manual 에 적어 보내 주세요.', needManual: true, manualVersion: manualVersionNow() });
    }
    if (b.manual !== agentManual.version) return res.status(409).json({ error: staleNotice(b.manual), stale: true, manualVersion: manualVersionNow() });
    const command = typeof b.command === 'string' ? b.command.trim() : '';
    if (!command || command.length > 60) return res.status(400).json({ error: 'command 가 없습니다' });
    // 인자 — 객체여야 하고, 어디든 PowerShell 객체가 있으면 거절(26.11.1802~). 칸마다의 글자 검사는 화면의 명령 처리(agentText)가 한다.
    if (b.args !== undefined && b.args !== null && (typeof b.args !== 'object' || Array.isArray(b.args))) return res.status(400).json({ error: `args 는 객체여야 합니다(받은 것: ${kindOf(b.args)}).`, code: 'bad_field' });
    const psAt = findPowerShellObject(b.args, 'args');
    if (psAt) return res.status(400).json({ error: `${psAt} 칸이 PowerShell 객체입니다 — 글자로 보내 주세요. ${POWERSHELL_HINT}`, code: 'powershell_object' });
    const args = b.args && typeof b.args === 'object' && !Array.isArray(b.args) ? b.args : {};
    pruneAgentCmds();
    if ([...agentCmds.values()].filter(c => c.status === 'pending' || c.status === 'taken').length >= 50) {
      return res.status(429).json({ error: '아직 처리하지 않은 명령이 50개입니다 — 앱이 처리할 때까지 기다려 주세요' });
    }
    const id = crypto.randomUUID();
    const now = Date.now();
    const c: AgentCmd = { id, createdAt: now, updatedAt: now, command, args, status: 'pending' };
    agentCmds.set(id, c);
    const waitSec = Math.max(0, Math.min(120, Number(b.wait ?? 30) || 0));
    if (waitSec > 0) {
      await new Promise<void>(resolve => {
        const t = setTimeout(resolve, waitSec * 1000);
        const list = cmdWaiters.get(id) || [];
        list.push(() => { clearTimeout(t); resolve(); });
        cmdWaiters.set(id, list);
      });
    }
    res.json(cmdView(c));
  });

  app.get('/api/agent/commands/:id', (req, res) => {
    pruneAgentCmds();
    const c = agentCmds.get(req.params.id);
    if (!c) return res.status(404).json({ error: '없는 명령입니다 (앱을 다시 켜면 비워집니다)' });
    res.json(cmdView(c));
  });

  app.post('/api/agent/commands/:id/report', (req, res) => {
    const c = agentCmds.get(req.params.id);
    if (!c) return res.status(404).json({ error: 'no such command' });
    const b = req.body || {};
    if (b.status === 'done' || b.status === 'failed') c.status = b.status;
    if (b.result !== undefined) {
      const size = JSON.stringify(b.result).length;
      c.result = size > 2_000_000 ? { truncated: true, note: `결과가 너무 큽니다(${size}자) — 조건을 좁혀 다시` } : b.result;
    }
    if (typeof b.error === 'string') c.error = b.error.slice(0, 4000);
    c.updatedAt = Date.now();
    console.log(`[Agent] 명령 ${c.command} → ${c.status}${c.error ? ` (${c.error.split('\n')[0]})` : ''}`);
    settleCmd(c);
    res.json({ ok: true });
  });

  // ── 목록 썸네일(포스터) ───────────────────────────────────────────────────
  // ★ /api/media/:taskId 보다 먼저 등록한다. 뒤에 두면 '{taskId}/poster' 가 통째로
  //   :taskId 로 잡히지 않고 4-세그먼트라 아예 매칭이 안 된다.
  //
  // 포스터가 없으면 404 다. 클라이언트는 그걸 신호로 삼아 <video> 를 띄우고, 첫 프레임을
  // 캔버스로 떠서 아래 POST 로 올린다. 실패해도(4K HEVC 는 코덱 없는 PC 에서 디코딩이
  // 안 되므로 캡처도 안 된다) 아무 표시를 남기지 않는다 — 다음에 볼 때, 혹은 코덱이 있는
  // 다른 팀원 PC 가 열 때 만들어진다. 포스터는 NCP 에 있으므로 한 번 만들어지면 전원이 본다.
  app.get('/api/media/:taskId/poster', async (req, res) => {
    const taskId = String(req.params.taskId).replace(/[^A-Za-z0-9._-]/g, '');
    if (!taskId) return res.status(400).end();
    const prov = typeof req.query.provider === 'string' ? req.query.provider : undefined;
    const proj = typeof req.query.project === 'string' ? req.query.project : undefined;
    // 26.9.2306~ 메시지는 프로젝트 id 도 힌트로 싣는다 — id 폴더를 먼저, 그다음 만들 때 이름 폴더.
    const projId = typeof req.query.projectId === 'string' ? req.query.projectId : undefined;
    // 1) 로컬 먼저. 영상이 NCP 에서 만료된 뒤에도 여기 남아 있는 것이 이 폴더의
    //    존재 이유다. 트래픽 0 이고 NCP 아웃바운드 과금도 피한다.
    const localPoster = localPosterPath(taskId);
    if (fs.existsSync(localPoster)) {
      res.setHeader('Cache-Control', 'private, max-age=604800, immutable');
      return res.sendFile(localPoster);
    }
    const url = await presignPoster(taskId, prov, proj, projId);
    if (!url) return res.status(404).json({ error: 'no poster' });
    try {
      const up = await fetch(url);
      if (!up.ok || !up.body) return res.status(502).end();
      // 2) NCP 에서 가져왔으면 로컬에도 깔아둔다. 다음부터는 위에서 끝나고, 나중에
      //    NCP 에서 사라져도 이 PC 에는 남는다. 40KB 라 통째로 받아도 부담이 없다.
      const body = Buffer.from(await up.arrayBuffer());
      savePosterLocal(taskId, body);
      res.status(200);
      res.setHeader('Content-Type', 'image/webp');
      res.setHeader('Content-Length', String(body.length));
      // 포스터는 내용이 바뀌지 않는다(같은 영상의 같은 프레임). 오래 캐시해도 안전하고,
      // 그래야 갤러리를 다시 열 때 NCP 를 또 치지 않는다 — 아웃바운드가 과금이다.
      res.setHeader('Cache-Control', 'private, max-age=604800, immutable');
      res.end(body);
    } catch { res.status(502).end(); }
  });

  // 재생용 H.264 프록시. 생성 결과물이 전부 HEVC 라, 코덱 없는 PC 에서는 4K 는 물론
  // 1080p 도 재생되지 않는다 — 프록시가 있으면 코덱과 무관하게 어디서나 나온다.
  // 없으면 404 를 주고 클라이언트가 마스터로 넘어간다(원본이 이미 H.264 인 경우 포함).
  // 사본은 한 번 생기면 바뀌지 않는다(같은 영상 · 같은 조리법 — 옛 조리법 사본은 previewUsable 이 내기 전에 걸러 다시 만든다).
  // 오래 캐시해도 되고, 그래야 다시 볼 때 NCP 를 또 치지 않는다. 404(아직 없음)는 캐시하지 않는다 — 곧 생긴다.
  const PREVIEW_CACHE = 'private, max-age=604800, immutable';
  app.get('/api/media/:taskId/preview', async (req, res) => {
    const taskId = String(req.params.taskId).replace(/[^A-Za-z0-9._-]/g, '');
    if (!taskId) return res.status(400).end();
    // 개인판(26.10.2006~)은 재생용 사본을 만들지 않는다(영상을 PC 에 받지 않으니) — 화면은 24시간 링크로 넘어간다.
    if (PERSONAL) return res.status(404).json({ error: 'no preview', state: null });
    // 404 에는 까닭을 싣는다(26.12.18~) — 카드가 '사본 만드는 중' 으로 기다릴지(state 없음 · archive running/queued), 그만둘지
    // (skipped = 원본이 그대로 재생됨 · false = 만들다 실패 · archive gave_up/dead/none) 가른다.
    const none = () => res.status(404).setHeader('Cache-Control', 'no-store').json({ error: 'no preview', state: previewState(taskId) ?? null, archive: archiveState(taskId) });
    try {
      // 1. 이 PC 에 남긴 사본(26.12.18~) — 디스크에서 바로(Range 는 express 가). 30일 정리 시계를 되돌린다.
      const lp = localPreviewPath(taskId);
      if (fs.existsSync(lp)) {
        touchCache(lp);
        return res.sendFile(lp, { headers: { 'Cache-Control': PREVIEW_CACHE } });
      }
      // 2. NCP 의 사본. 사본 표시가 없는 보관본(힌트로 되살린 줄 등)은 한 번 찾아보고(previewLookup), 옛 조리법(26.12.18 전) 사본이면
      //    처음 한 번 보고, 못 푸는 모양이면 다시 만들게 하고 404(기다림).
      await previewLookup(taskId);
      if (!(await previewUsable(taskId))) return none();
      const url = await presignPreview(taskId);
      if (!url) return none();
      const range = req.headers.range;
      const up = upstreamFor(res, 30_000);
      const r = await fetch(url, { headers: range ? { Range: range } : {}, signal: up.signal });
      if (!r.ok && r.status !== 206) {
        up.stop(); try { await r.body?.cancel(); } catch { /* 버림 */ }
        // NCP 수명 규칙이 사본을 지웠다(404) — '없음' 으로 답한다(예전엔 맨 502 라 카드가 40분 기다렸다). 로컬 원본이 있으면 다시 만든다.
        if (r.status === 404) { markPreviewMissing(taskId); return none(); }
        return res.status(502).end();
      }
      const head = () => {
        res.status(r.status);
        for (const h of ['content-type', 'content-length', 'content-range', 'accept-ranges', 'etag', 'last-modified']) {
          const v = r.headers.get(h); if (v) res.setHeader(h, v);
        }
        res.setHeader('Cache-Control', PREVIEW_CACHE);
      };
      if (!r.body) { up.stop(); head(); return res.end(); }
      await pumpBody(res, r.body as any, up, 'Preview', head);
    } catch (e: any) {
      if (!res.headersSent) { stripMediaHeaders(res); res.status(502).end(); } else res.destroy();
    }
  });

  // 장면 캡처(26.10.2902~) — 영상 카드의 캡처 버튼. 화면에 도는 건 재생용 사본(H.264 · 4K 는 1080p)이라 그 장면을
  // 원본에서 PNG 로 뜬다(transcode.ts extractFrame). 원본은 아래 /api/media/:taskId 를 그대로 ffmpeg 에 물린다 —
  // 로컬 사본 · 보관 전 원본 · NCP 를 고르는 규칙이 거기 하나뿐이어야 다운로드와 캡처가 다른 파일을 보지 않는다.
  // 못 뜨면(원본이 없음 · ffmpeg 없음) 502 — 화면이 재생 중인 사본에서 대신 뜬다.
  app.get('/api/media/:taskId/frame', async (req, res) => {
    const t = Number(req.query.t);
    if (!String(req.params.taskId).replace(/[^A-Za-z0-9._-]/g, '') || !Number.isFinite(t) || t < 0 || t > 3600) return res.status(400).end();
    const q = new URLSearchParams();
    for (const k of ['ext', 'project', 'projectId', 'provider']) if (typeof req.query[k] === 'string') q.set(k, req.query[k] as string);
    const png = await extractFrame(`http://127.0.0.1:${PORT}/api/media/${encodeURIComponent(String(req.params.taskId))}?${q.toString()}`, t);
    if (!png) return res.status(502).json({ error: 'frame failed' });
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Cache-Control', 'no-store');
    res.end(png);
  });

  app.post('/api/media/:taskId/poster', express.raw({ type: 'image/webp', limit: '2mb' }), async (req, res) => {
    const taskId = String(req.params.taskId).replace(/[^A-Za-z0-9._-]/g, '');
    const prov = typeof req.query.provider === 'string' && req.query.provider ? req.query.provider : 'seedance';
    const proj = typeof req.query.project === 'string' ? req.query.project : '';
    const projId = typeof req.query.projectId === 'string' ? req.query.projectId : '';
    const buf = req.body as Buffer;
    if (!taskId || !Buffer.isBuffer(buf) || buf.length < 256) return res.status(400).json({ ok: false });
    // 로컬 저장은 NCP 상태와 무관하게 언제나 한다 — 이 PC 에 없으면 남겨야 한다.
    savePosterLocal(taskId, buf);
    if (hasPoster(taskId)) return res.json({ ok: true, already: true, local: true });
    const ok = await putPoster(taskId, prov, proj, buf, projId);
    res.json({ ok });
  });

  // 카드의 '아직 보관하지 못했어요 — 다시 시도'(26.12.18~). 이번 실행에서 포기한 보관을 다시 줄 세운다(원본 주소가 아직 살아 있으면 된다).
  app.post('/api/media/:taskId/rearchive', (req, res) => {
    const raw = String(req.params.taskId), taskId = raw.replace(/[^A-Za-z0-9._-]/g, '');
    if (!taskId) return res.status(400).json({ ok: false });
    const queued = requeueGaveUp(raw) || (raw !== taskId && requeueGaveUp(taskId));
    res.json({ ok: true, queued, archive: archiveState(raw) });
  });

  // 생성 결과물 재생. 클라이언트는 이 경로 하나만 보고, 서명 URL 은 절대 넘기지 않는다.
  // 이유가 셋이고 전부 측정된 것이다:
  //   (1) blob 캐시가 URL 을 키로 쓴다 — 매번 새 서명이면 적중률이 0 이 되어 볼 때마다
  //       전체를 다시 받는다.
  //   (2) NCP 는 아웃바운드가 과금이다. R2 는 무료였으므로 이 가정이 코드에 깔려 있다.
  //   (3) 서명은 1시간 뒤 죽는다. 시작한 요청은 완주하지만 새 Range(=시킹)는 403 이다.
  // 여기서 서버가 요청마다 새로 서명하면(로컬 연산 0.15ms) 셋 다 사라진다.
  app.get('/api/media/:taskId', async (req, res) => {
    // 색인은 벤더가 준 id 를 그대로 키로 쓰고, 파일 경로에는 정제한 값만 쓴다(경로 탈출 방지).
    // 두 값이 다를 수 있으므로 조회는 둘 다 해본다 — 한쪽만 보면 색인이 있는데도 못 찾는다.
    const rawId = String(req.params.taskId);
    const taskId = rawId.replace(/[^A-Za-z0-9._-]/g, '');
    if (!taskId) return res.status(400).json({ error: 'bad task id' });

    // 색인에 실제로 들어있는 키로 통일한다. 아래 presignArchived 도 이 값을 써야
    // 한다 — 한쪽은 원본, 한쪽은 정제된 값을 쓰면 색인이 있는데도 404 가 난다.
    let indexId = rawId;
    let row = lookupArchived(indexId);
    if (!row) { indexId = taskId; row = lookupArchived(indexId); }
    const qExt = String(req.query.ext || '');
    const ext = row
      ? path.extname(row.key)
      : (/^\.[A-Za-z0-9]{1,5}$/.test(qExt) ? qExt : '.mp4');

    // 1. 로컬 사본 우선. 트래픽 0, 디스크에서 바로 — 프리뷰가 즉시 뜨는 경로다.
    //    Omni 는 캐시 파일 이름이 내용 해시라 taskId 로 유추할 수 없으므로 색인에 적힌
    //    실제 경로를 먼저 본다. 30일 프루너가 지워갔으면 아래 NCP 경로로 내려간다.
    const local = row?.local && fs.existsSync(row.local)
      ? row.local
      : path.join(CACHE_DIR, `${taskId}${ext}`);
    if (fs.existsSync(local)) {
      touchCache(local);
      return res.sendFile(local); // Range 는 express 가 처리한다
    }

    // 2. 로컬에 없으면 NCP 에서. 썸네일 자리 줄(putPoster)은 보관본이 아니다 — 받거나 올리는 중이면 presignArchived 가 null 을 주고
    //    아래 3(큐의 원본)으로 간다(26.12.18~ 예전엔 아직 없는 NCP 객체를 서명해 404 → '보관 기간이 지나').
    let url = await presignArchived(indexId) || (rawId !== indexId ? await presignArchived(rawId) : null);
    // 3. 아직 보관 중이라면(큐에 남아 있다면) 그동안은 원본에서 내보낸다. 생성 직후
    //    다운로드를 누르면 보관 전이라 404 였고, 다운로드는 조용히 실패했다.
    //    ★ 프록시로 내려가지 않는다 — 여기서도 받는 건 원본이다.
    //    26.12.18~ 힌트로 NCP 를 찾아보기(4) 전에 본다 — 받는 중인 영상은 아직 NCP 에 없어 HEAD 만 헛돈다(<video> 는 Range 마다 온다).
    let pendingExt = '';
    if (!url) {
      const p = pendingSource(indexId) || pendingSource(taskId);
      if (p?.localPath && fs.existsSync(p.localPath)) { touchCache(p.localPath); return res.sendFile(p.localPath); }
      if (p?.sourceUrl) { url = p.sourceUrl; pendingExt = p.ext || ''; }
    }
    // 4. 색인이 없으면(재설치 등) 클라이언트가 들고 있던 project/ext 로 되찾아본다.
    //    id 힌트가 있으면(26.9.2306~ 메시지) id 폴더를 먼저, 그다음 만들 때 이름 폴더를 본다.
    const hintProject = typeof req.query.project === 'string' ? req.query.project : '';
    const hintProjectId = typeof req.query.projectId === 'string' ? req.query.projectId : '';
    if (!url && (hintProject || hintProjectId)) {
      const prov = typeof req.query.provider === 'string' && req.query.provider ? req.query.provider : 'seedance';
      url = await recoverFromHints(taskId, prov, hintProject, ext, hintProjectId);
    }
    // 5. 이번 실행에서 보관을 포기한 영상(26.12.18~) — 원본 주소가 아직 살아 있으면 거기서 낸다(재생 · 받기). 죽었으면 아래에서 409.
    let gaveUpSrc = false;
    if (!url) {
      const g = gaveUpSource(indexId) || gaveUpSource(taskId);
      if (g?.sourceUrl) { url = g.sourceUrl; pendingExt = g.ext || ''; gaveUpSrc = true; }
    }
    // 6. MiniMax(26.12.12~) — 보관본 · 보관 전 원본이 없으면 MiniMax 에 다시 물어 새 결과 주소로(작업 기록 7일 안). 개인판은 보관하지 않으므로 늘 이 길이다.
    const mm = isMmTask(rawId, req.query.provider);
    // Kling(26.12.15~)도 같은 길 — 결과 보관 30일 안이면 다시 물어 새 주소로.
    const kl = !mm && isKlTask(rawId, req.query.provider);
    // FLUX(26.12.25~)도 — 다시 물어 새 주소로(만료 1시간 뒤에도 주는지는 미확인. 못 받으면 아래 이유 글).
    const flx = !mm && !kl && isFlTask(rawId, req.query.provider);
    // Muse Video 2(26.12.25~) — 결과 주소가 늘 같고(만료 30일) 받을 때 키가 필요하다(srcFetch 가 붙인다). 물어볼 것 없이 그 주소로.
    const mt = !mm && !kl && !flx && isMtTask(rawId, req.query.provider);
    const freshOf = (force = false) => mm ? mmFreshUrl(rawId, force) : kl ? klFreshUrl(rawId, force) : flx ? flFreshUrl(rawId, force) : Promise.resolve(mt ? mtFreshUrl(rawId) : '');
    // MiniMax 주소가 죽었고 새 주소도 못 받음 — 404(화면은 404 를 '남아 있지 않음' 으로 읽는다)에 이유 글을 싣는다(받기 버튼이 토스트로 보인다).
    const mmGone = { error: 'MiniMax 결과 주소가 만료됐고 새 주소도 받지 못했어요 — 작업 기록(7일)이 지났거나 키가 바뀌었을 수 있어요. 남은 것은 첫 장면 이미지예요.', code: 'mm_url_expired' };
    const klGone = { error: 'Kling 결과 주소가 만료됐고 새 주소도 받지 못했어요 — 결과 보관(30일)이 지났거나 키가 바뀌었을 수 있어요. 남은 것은 첫 장면 이미지예요.', code: 'kl_url_expired' };
    const flGone = { error: 'FLUX 결과 주소가 만료됐고(완성 뒤 1시간) 새 주소도 받지 못했어요. 남은 것은 첫 장면 이미지예요.', code: 'fl_url_expired' };
    const mtGone = { error: '메타에서 이 영상을 받지 못했어요 — 결과 보관(30일)이 지났거나 키가 바뀌었을 수 있어요. 남은 것은 첫 장면 이미지예요.', code: 'mt_url_expired' };
    // 보관본이 없다. 이번 실행에서 보관을 포기한 것(원본을 끝내 못 받음)은 '보관 기간이 지남'(404)이 아니다 — 409 archive_gave_up 으로
    // 가른다(26.12.18~). 카드는 '아직 보관하지 못했어요 — 다시 시도' 를 띄우고, 다시 시도는 /rearchive 로 다시 줄 세운다.
    // 보관본은 색인에 있는데 서명을 못 했다(NCP 를 지금 못 씀 — 게이트웨이 쉬는 중 · 오프라인 · 꾸러미 못 읽음) — 만료가 아니다: 503(26.12.18 검수).
    const notArchived = () => {
      const pick = (id: string) => archiveState(id);
      const st = [pick(indexId), pick(taskId)].find(x => x === 'archived' || x === 'gave_up') || pick(taskId);
      if (st === 'archived' && !PERSONAL) return res.status(503).set('Cache-Control', 'no-store').json({ error: `보관함(NCP)에 지금 닿지 못했어요 — 잠시 뒤 다시 시도해 주세요.${lastNcpError() ? ` (${lastNcpError()})` : ''}`, code: 'archive_unavailable', archive: st });
      if (st === 'gave_up' && !PERSONAL) return res.status(409).set('Cache-Control', 'no-store').json({ error: '아직 보관하지 못했어요 — 원본을 끝내 받지 못했습니다. 다시 시도해 주세요.', code: 'archive_gave_up' });
      return res.status(404).json({ error: 'not archived', code: 'not_archived', archive: st });
    };
    if (!url && (mm || kl || flx || mt)) url = await freshOf();
    // FLUX 는 1시간이면 새 주소를 못 받을 수 있다 — 우리 보관함에 있는 것인데 보관함이 잠시 안 될 뿐이면 '만료' 가 아니라 '잠시 뒤 다시'(503)로 말한다.
    const flLost = () => (!PERSONAL && [archiveState(indexId), archiveState(taskId)].includes('archived') ? notArchived() : res.status(404).json(mt ? mtGone : flGone));
    if (!url) return mm ? res.status(404).json(mmGone) : kl ? res.status(404).json(klGone) : flx || mt ? flLost() : notArchived();

    // 원격에서 흘려 준다(pumpBody — 손 펌프 · 손님이 끊으면 원격도 · 원격이 끊기면 응답을 부숨 · 30초 멈춤).
    const up = upstreamFor(res, 30_000);
    try {
      const range = req.headers.range;
      const get = (u: string) => srcFetch(u, { headers: range ? { Range: range } : {}, signal: up.signal });
      let upstream = await get(url);
      // MiniMax 결과 주소가 죽었으면(403 · 410 — 시간 제한) 다시 물어 새 주소로 한 번 더.
      if ((mm || kl || flx) && (upstream.status === 403 || upstream.status === 410)) {
        const fresh = await freshOf(true);
        if (fresh && fresh !== url) { try { await upstream.body?.cancel(); } catch { /* 버림 */ } upstream = await get(fresh); }
        if (upstream.status === 403 || upstream.status === 410) { up.stop(); try { await upstream.body?.cancel(); } catch { /* 버림 */ } return flx ? flLost() : res.status(404).json(mm ? mmGone : klGone); }
      }
      if (!upstream.ok && upstream.status !== 206) {
        up.stop();
        try { await upstream.body?.cancel(); } catch { /* 버림 */ }
        // 메타의 결과 주소가 답한 것 — 키 · 분당 한도는 '없어짐' 이 아니다(503 · 화면은 '다시 시도' 를 띄운다). 그 밖의 4xx 는 보관이 끝난 것.
        if (mt && mtContentUrlOk(url, mtTestBase())) {
          if ([401, 402, 429].includes(upstream.status) || upstream.status >= 500) return res.status(503).set('Cache-Control', 'no-store').json({ error: upstream.status === 429 ? '메타의 분당 요청 한도라 지금 받지 못했어요 — 1분쯤 뒤 다시 시도해 주세요.' : upstream.status === 401 ? '메타가 지금 키를 받지 않아 영상을 받지 못했어요 — 키를 확인해 주세요.' : `메타가 영상을 주지 않았어요(HTTP ${upstream.status}) — 잠시 뒤 다시 시도해 주세요.`, code: 'mt_unavailable' });
          if (!gaveUpSrc) return flLost();
        }
        // 포기한 영상의 원본 주소도 이제 죽었다(403 · 404 · 410) — 다시 시도해도 받을 곳이 없다: 만료(404)로. 그 밖(5xx 등)은 409(다시 시도).
        if (gaveUpSrc && !PERSONAL) return [403, 404, 410].includes(upstream.status)
          ? res.status(404).json({ error: '원본 링크가 만료돼 보관하지 못했어요 — 남은 것은 첫 장면 이미지예요.', code: 'archive_expired' })
          : notArchived();
        // NCP(또는 보관 전 원본 주소)가 '없다'(404) — 30일 수명 규칙이 지운 보관본이다. 화면에도 404 로 넘긴다: 화면(VideoPlayer)은
        // 마스터 404 만 '보관 기간이 지남' 으로 읽고 첫 장면 '이미지 다운로드' 를 보여 준다. 502 로 감싸 넘기면 '지금 못 불러옴 ·
        // 보관본은 남아 있음 · 다시 시도' 로 잘못 나가고 이미지 받기가 안 떴다(26.12.08 사용자 캡처 — 10/7 카드, 색인은 남고 NCP 는 지움).
        if (upstream.status === 404) return res.status(404).json({ error: 'archive gone (NCP 404 — 보관 기간 지남)', code: 'archive_expired' });
        return res.status(502).json({ error: `NCP ${upstream.status}` });
      }
      // 형식은 우리가 아는 확장자로 답한다 — 원본 주소가 .mov 를 video/mp4 로 답하면, 보관이 끝나기 전에만 다른 형식으로 보여 커넥터가 .mp4 로 받아 적었다.
      // 로컬 사본(sendFile)은 원래 확장자로 답한다. 어느 쪽인지 모를 때(색인도 큐도 힌트도 없음)는 원본의 답을 그대로 둔다.
      const sureExt = (pendingExt || (row || /^\.[A-Za-z0-9]{1,5}$/.test(qExt) ? ext : '')).toLowerCase();
      const sureType = ({ '.mov': 'video/quicktime', '.mp4': 'video/mp4', '.webm': 'video/webm' } as Record<string, string>)[sureExt];
      const up0 = upstream;
      const head = () => {
        res.status(up0.status);
        for (const h of ['content-type', 'content-length', 'content-range', 'accept-ranges', 'etag', 'last-modified']) {
          const v = up0.headers.get(h);
          if (v) res.setHeader(h, v);
        }
        if (sureType) res.setHeader('content-type', sureType);
      };
      if (!upstream.body) { up.stop(); head(); return res.end(); }
      await pumpBody(res, upstream.body as any, up, 'Media', head);
    } catch (e: any) {
      up.stop();
      if (!res.headersSent) { stripMediaHeaders(res); res.status(502).json({ error: `NCP 재생 실패: ${e?.message || e}` }); }
      else res.destroy();
    }
  });

  // NOTE: There is intentionally no "upload + R2 in one step" endpoint anymore.
  // Attaching a file goes only to media-cache (/api/cache). R2 upload happens
  // ONLY at send time via /api/reupload/:cacheId — so every R2 object is born
  // with a known task ID it will be tied to, and is deletable on terminal
  // status. This eliminates the "attach orphan" class: in the old design every
  // attach put bytes in R2 with no owner, leaving permanent orphans behind.
  //
  // Critical for the shared R2 bucket too: a hypothetical cross-machine
  // cleanup sweep can't safely "garbage collect" attach-time orphans because
  // each app's in-memory ref map only knows its own user's active keys.
  // Solution: don't create those orphans in the first place.

  // Re-upload from cache → fresh R2 presigned URL (all media types).
  // Called at send time (handleSend / handleReuse). Each call produces a
  // unique R2 key, mapped to its task in POST /api/byteplus/tasks below.
  app.post('/api/reupload/:cacheId', async (req, res) => {
    // 어셋 라이브러리 이미지는 라이브러리 id 로 온다 — 캐시에 없으면 원본 폴더에서 찾는다.
    // 어느 쪽이든 파일 바이트를 그대로 R2 에 올린다(변환 없음).
    const cachePath = resolveMediaFile(req.params.cacheId);
    console.log(`[Re-upload] ${req.params.cacheId}...`);

    try {
      if (!cachePath) {
        return res.status(404).json({ error: 'Cached file not found. Please re-attach the file.' });
      }
      if (cachePath.startsWith(CACHE_DIR)) touchCache(cachePath); // 전송에 쓰임 → 30일 시계 리셋
      const fileBuffer = fs.readFileSync(cachePath);
      // ?hours=24 — HappyWan 은 알리바바 대기열(PENDING)이 길 수 있어 서명을 24시간으로(R2 수명 규칙 1일과 같음). 그 밖은 기본 12시간.
      const hours = Number(req.query.hours) === 24 ? 24 : 12;
      const publicUrl = await uploadToR2(originalBytesForByteplus(fileBuffer, req.params.cacheId), path.basename(cachePath), { expiresIn: hours * 60 * 60 });
      rememberR2File(publicUrl, cachePath);
      console.log(`[Re-upload] R2 OK → ${publicUrl.substring(0, 80)}...`);
      res.json({ url: publicUrl });
    } catch (error: any) {
      console.error('[Re-upload] Error:', error.message);
      res.status(500).json({ error: error.message });
    }
  });

  // ─── BytePlus 에셋 등록 (26.11.2301~) — 어셋 라이브러리 인물 사진을 BytePlus 비공개 에셋으로 ───
  // 왜: Seedance 2.0 · 2.5 는 실사 얼굴이 든 레퍼런스를 막는다(PrivacyInformation — 실존 인물처럼 보이는 AI 얼굴도). 비공개 가상 인물
  // 라이브러리에 올려 Active 가 된 에셋은 asset://id 로 막힘 없이 쓴다(HANDOFF §5-8). 등록 API 는 AK/SK 서명이라 키는 게이트웨이에만
  // 있고, 이 서버는 이 PC 의 출입증으로 게이트웨이 /v1/assets/* 를 부른다(electron/gateway.cjs call — 설치본에서만 있다).
  // 에셋은 BytePlus 프로젝트마다 따로 — 게이트웨이가 이 PC 팀 키의 프로젝트를 찾아 그 안에 만든다(응답의 project 가 그 이름).
  // 원본은 R2 서명 주소로 넘긴다(BytePlus 가 받아 가는 주소 · base64 안 됨). 등록은 대기열이라 넉넉히 24시간.
  // 개인판에는 게이트웨이가 없다 — 404.
  const ASSET_TEST_GW = (() => {   // 격리 시험만 — 가짜 게이트웨이(127.0.0.1). 설치본은 회사판 · 개인판 모두 main.cjs 가 켜기 전에 지운다.
    const u = String(process.env.SEEDANCE_ASSETS_TEST_GATEWAY || '').trim().replace(/\/+$/, '');
    return /^http:\/\/127\.0\.0\.1:\d+$/.test(u) ? u : '';
  })();
  async function gatewayAssets(method: 'GET' | 'POST', p: string, body?: unknown): Promise<{ status: number; j: any }> {
    const g = (globalThis as any).__seedanceGateway;
    if (g && typeof g.call === 'function') {
      try { return await g.call(method, p, body); } catch (e: any) { return { status: 0, j: { ok: false, code: 'offline', error: String(e?.message || e) } }; }
    }
    if (ASSET_TEST_GW) {
      try {
        const r = await fetch(ASSET_TEST_GW + p, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.SEEDANCE_ASSETS_TEST_TOKEN || ''}` }, body: method === 'GET' ? undefined : JSON.stringify(body || {}), signal: AbortSignal.timeout(30000) });
        let j: any = {}; try { j = await r.json(); } catch { /* 빈 답 */ }
        return { status: r.status, j };
      } catch (e: any) { return { status: 0, j: { ok: false, code: 'offline', error: String(e?.message || e) } }; }
    }
    return { status: 0, j: { ok: false, code: 'gateway_off' } };
  }
  // 게이트웨이 답을 그대로 화면에 — 닿지 못했으면(0) 503.
  const assetsReply = (res: any, r: { status: number; j: any }) =>
    res.status(r.status >= 200 && r.status < 600 ? r.status : 503).json(r.j && typeof r.j === 'object' ? r.j : { ok: false, code: 'bad_reply' });
  const LIB_FILE_ID = /^[0-9a-f]{12}\.[a-z0-9]{2,5}$/;   // 라이브러리 원본 이름(내용 md5 앞 12자리 + 확장자) — 게이트웨이의 중복 막기 열쇠
  // 약속이 ms 안에 끝나지 않으면 실패로(원래 일은 멈추지 않는다 — 기다리는 쪽만 놓아준다).
  const withTimeout = <T,>(p: Promise<T>, ms: number, why: string): Promise<T> => {
    let t: ReturnType<typeof setTimeout> | undefined;
    return Promise.race([p, new Promise<T>((_, rej) => { t = setTimeout(() => rej(new Error(why)), ms); })]).finally(() => clearTimeout(t));
  };

  app.get('/api/bp-assets/project', async (_req, res) => {
    if (PERSONAL) return res.status(404).json({ ok: false, code: 'personal_edition', error: '개인판은 BytePlus 에셋 등록을 쓰지 않아요.' });
    assetsReply(res, await gatewayAssets('GET', '/v1/assets/project'));
  });

  // 보관함 정리로 지워진 에셋(26.11.24~, lib/bp-certify checkEvicted) — { since: ms } → 게이트웨이 /v1/assets/evicted 그대로.
  app.post('/api/bp-assets/evicted', async (req, res) => {
    if (PERSONAL) return res.status(404).json({ ok: false, code: 'personal_edition', error: '개인판은 BytePlus 에셋 등록을 쓰지 않아요.' });
    const since = Number(req.body?.since);
    if (!Number.isFinite(since) || since < 0) return res.status(400).json({ ok: false, code: 'bad_field', error: 'since 는 0 이상의 숫자(ms)여야 합니다.' });
    assetsReply(res, await gatewayAssets('POST', '/v1/assets/evicted', { since }));
  });

  app.post('/api/bp-assets/status', async (req, res) => {
    if (PERSONAL) return res.status(404).json({ ok: false, code: 'personal_edition', error: '개인판은 BytePlus 에셋 등록을 쓰지 않아요.' });
    const raw = req.body?.ids;
    if (!Array.isArray(raw) || !raw.length || raw.length > 20 || !raw.every((x: unknown) => typeof x === 'string' && /^[A-Za-z0-9._-]{1,80}$/.test(x))) {
      return res.status(400).json({ ok: false, code: 'bad_field', error: 'ids 는 에셋 id 1~20개여야 합니다.' });
    }
    assetsReply(res, await gatewayAssets('POST', '/v1/assets/status', { ids: raw }));
  });

  // 몸통: { group: { key: 인물 id, name: 인물 이름 }, items: [{ libId, name?, type? }] } — 라이브러리 원본 · 캐시 파일(이름이 같은 꼴: 내용 md5 12 + 확장자). 1~10개.
  // type 은 Image(기본) · Video(26.11.24~ — v2v 레퍼런스 영상의 인물을 막혔을 때 자동 인증, send-request · lib/bp-certify certifyVideo).
  app.post('/api/bp-assets/register', async (req, res) => {
    if (PERSONAL) return res.status(404).json({ ok: false, code: 'personal_edition', error: '개인판은 BytePlus 에셋 등록을 쓰지 않아요.' });
    const b = req.body || {};
    const gk = b.group?.key, gn = b.group?.name;
    if (typeof gk !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(gk)) return res.status(400).json({ ok: false, code: 'bad_field', error: 'group.key 가 올바르지 않습니다.' });
    if (typeof gn !== 'string' || !gn.trim() || gn.length > 64) return res.status(400).json({ ok: false, code: 'bad_field', error: 'group.name 은 1~64자 글자여야 합니다.' });
    const items: unknown = b.items;
    if (!Array.isArray(items) || !items.length || items.length > 10) return res.status(400).json({ ok: false, code: 'bad_field', error: 'items 는 1~10개여야 합니다.' });
    const base: { key: string; type: 'Image' | 'Video'; name?: string; file: string }[] = [];
    const seen = new Set<string>();
    for (const [i, it] of (items as any[]).entries()) {
      if (!it || typeof it.libId !== 'string' || !LIB_FILE_ID.test(it.libId)) return res.status(400).json({ ok: false, code: 'bad_field', error: `items[${i}].libId 가 라이브러리 원본 이름이 아닙니다.` });
      if (it.name !== undefined && (typeof it.name !== 'string' || it.name.length > 64)) return res.status(400).json({ ok: false, code: 'bad_field', error: `items[${i}].name 은 64자까지 글자입니다.` });
      if (seen.has(it.libId)) return res.status(400).json({ ok: false, code: 'bad_field', error: `items[${i}].libId 가 겹칩니다(같은 원본).` });
      if (it.type !== undefined && it.type !== 'Image' && it.type !== 'Video') return res.status(400).json({ ok: false, code: 'bad_field', error: `items[${i}].type 은 Image · Video 입니다.` });
      seen.add(it.libId);
      const file = resolveMediaFile(it.libId);
      if (!file) return res.status(404).json({ ok: false, code: 'not_found', error: `원본 이미지를 찾지 못했습니다: ${it.libId}` });
      base.push({ key: it.libId, type: it.type === 'Video' ? 'Video' : 'Image', ...(it.name ? { name: it.name } : {}), file });
    }
    const group = { key: gk, name: gn.trim() };
    // ★ 한 번에 하나씩(이 PC 안에서 등록끼리 겹치지 않게 — 한도 · 중복 · 업로드 낭비). 다른 PC 와의 겹침은 게이트웨이가 막는다(잠금 · BytePlus 이름 찾기).
    // 먼저 주소 없이 묻는다 — 이미 있는 에셋(이 PC · 다른 PC · 예전 등록)은 그대로 쓰고, 없다는 것(NeedUpload)만 R2 에 올려 한 번 더.
    // 규격 밖 사진(BMP · 너무 작음 · 너무 긴 비율 · 30MB 이상)은 게이트웨이에 보내지 않고 그 줄만 Failed + 이유(src/lib/asset-image-spec.ts) —
    // 보내면 CreateAsset 한도를 한 번 쓰고 몇 초 뒤 Failed 로 돌아온다. 머리(1MB)만 비동기로 읽는다(이벤트 루프를 막지 않게).
    // 없는 것은 한 장씩 올리고 바로 등록한다 — 분당 한도에 걸리면(이유 없는 Retry) 남은 사진은 올리지 않는다(예전엔 열 장을 다 올리고 세 장만
    // 만들어졌다, 리뷰 11/23). 한 번 부름은 45초 안에 시작한 것까지만 — 나머지는 이유 없는 Retry(다시 하기 횟수에 안 셈).
    // 올린 R2 객체는 생성 레퍼런스와 같이 버킷 수명 규칙이 지운다.
    const run = async (): Promise<{ status: number; j: any }> => {
      const t0 = Date.now();
      const strip = (x: typeof base[number], url?: string) => ({ key: x.key, type: x.type, ...(x.name ? { name: x.name } : {}), ...(url ? { url } : {}) });
      const specFailed = new Map<string, any>();
      for (const x of base) {
        if (x.type !== 'Image') continue;   // 규격 미리 거르기는 사진만 — 영상은 BytePlus 가 판단한다(거절이면 Failed + 이유)
        let why: string | null;
        try {
          const fh = await fs.promises.open(x.file, 'r');
          try {
            const size = (await fh.stat()).size;
            const head = Buffer.alloc(Math.min(size, ASSET_SPEC_HEAD_BYTES));
            await fh.read(head, 0, head.length, 0);
            why = assetImageProblem(head, size);
          } finally { await fh.close(); }
        } catch (e: any) { why = `원본을 읽지 못했습니다: ${String(e?.message || e).slice(0, 200)}`; }
        if (why) specFailed.set(x.key, { key: x.key, status: 'Failed', error: { code: 'image_spec', message: why } });
      }
      const ok = base.filter((x) => !specFailed.has(x.key));
      if (!ok.length) return { status: 200, j: { ok: true, project: null, items: base.map((x) => specFailed.get(x.key)) } };
      const first = await gatewayAssets('POST', '/v1/assets/register', { group, items: ok.map((x) => strip(x)) });
      if (!first.j?.ok || !Array.isArray(first.j.items)) return first;
      const need = ok.filter((x) => first.j.items.some((it: any) => it?.key === x.key && it?.status === 'NeedUpload'));
      const later = new Map<string, any>();
      let stop: any = null;   // 남은 사진에 줄 답 — 한도면 이유 없이, 게이트웨이 통째 실패면 그 이유로
      for (const x of need) {
        if (stop) { later.set(x.key, { key: x.key, ...stop }); continue; }
        if (Date.now() - t0 > 45_000) { later.set(x.key, { key: x.key, status: 'Retry', retryAfter: 5 }); continue; }
        let url: string;
        // 앱이 받은 영상은 끝에 설정 상자가 붙어 있다 — 떼고 원본 바이트로(레퍼런스 재업로드와 같은 규칙). 사진은 그대로다.
        try { url = await withTimeout(uploadToR2(originalBytesForByteplus(await fs.promises.readFile(x.file), x.key), x.key, { expiresIn: 24 * 60 * 60 }), 90_000, '90초 안에 끝나지 않았습니다'); }
        catch (e: any) { later.set(x.key, { key: x.key, status: 'Retry', error: { code: 'upload_failed', message: `원본을 올리지 못했습니다: ${String(e?.message || e).slice(0, 200)}` } }); continue; }
        const one = await gatewayAssets('POST', '/v1/assets/register', { group, items: [strip(x, url)] });
        if (!one.j?.ok || !Array.isArray(one.j.items)) {
          stop = one.j?.code === 'rate_limited'
            ? { status: 'Retry', retryAfter: Number(one.j.retryAfter) || 25 }
            : { status: 'Retry', error: { code: one.j?.code || `http_${one.status}`, message: String(one.j?.error || one.j?.code || '게이트웨이 오류').slice(0, 200) } };
          later.set(x.key, { key: x.key, ...stop });
          continue;
        }
        const it = one.j.items.find((i: any) => i?.key === x.key) || { key: x.key, status: 'Retry', error: { code: 'no_reply', message: '게이트웨이 답에 이 사진이 없었습니다' } };
        later.set(x.key, it);
        if (it.status === 'Retry' && !it.error) stop = { status: 'Retry', retryAfter: Number(it.retryAfter) || 25 };   // 분당 한도 — 남은 것은 올리지 않는다
      }
      const byKey = new Map<string, any>([...first.j.items.map((it: any) => [it?.key, it] as [string, any]), ...later, ...specFailed]);
      return { status: 200, j: { ...first.j, ok: true, items: base.map((x) => byKey.get(x.key) || { key: x.key, status: 'Retry', error: { code: 'no_reply', message: '게이트웨이 답에 이 사진이 없었습니다' } }) } };
    };
    const p = assetsChain.then(run, run);
    // 한 등록이 멎어도(R2 · 게이트웨이가 답하지 않음) 다음 등록이 앱을 다시 켤 때까지 줄에 걸리지 않게 — 줄은 170초까지만 기다린다.
    assetsChain = Promise.race([p, new Promise((r) => setTimeout(r, 170_000))]).catch(() => {});
    const r = await p;
    console.log(`[Assets] register ${gk} · ${base.length}장 → ${r.status} ${r.j?.ok ? (r.j.items || []).map((x: any) => x.status).join(',') : r.j?.code || ''}`);
    assetsReply(res, r);
  });
  let assetsChain: Promise<unknown> = Promise.resolve();

  // ★ 경로에서 다시 읽은 파일이 '첨부했던 그 파일' 인가.
  // cacheId 는 첨부 때 내용의 md5 앞 12자리다 — 원본의 지문을 이미 들고 있는 셈이다.
  // 같은 이름으로 수정본을 덮어쓴 뒤 캐시가 지워지면(30일·캐시 정리) 예전에는 경로의 새
  // 내용을 아무 말 없이 대신 보냈다. 카드 썸네일은 옛 버전인데 나가는 건 수정본이었다.
  // 호출하는 쪽이 기대값을 주면 비교해서, 다르면 409 로 멈춘다 — 캐시에도 R2 에도 아무것도
  // 남기지 않는다. 형식이 다른 옛 id 는 비교할 근거가 없으므로 예전처럼 통과시킨다.
  function contentChanged(expectCacheId: unknown, hash: string): boolean {
    if (typeof expectCacheId !== 'string') return false;
    const m = /^([0-9a-f]{12})/.exec(expectCacheId);
    return !!m && m[1] !== hash;
  }
  const CHANGED_MSG = '첨부한 뒤 원본 파일의 내용이 바뀌었습니다 (같은 이름의 수정본).';

  // ─── 원본 찾기 (26.11.502) ──────────────────────────────────────────────────────────────
  // 어셋 이미지 · 레퍼런스의 원본 파일을 이 PC 디스크에서 내용으로 찾는다. 어셋 이미지는 501 전엔 경로를 저장하지 않았고, 파일은 옮겨지기도 한다.
  // 원본 바이트가 라이브러리 · 캐시 폴더에 있어 크기와 지문(id 앞 12자리 md5)을 안다 — 크기가 같은 파일만 md5 를 대조하므로 빠르고, 이름이 바뀌어도 찾는다.
  // targets[0] 이 사람이 누른 것. 그걸 찾으면 덤으로 조금만 더 돌고 답한다(나머지는 같이 찾아 두면 다음 클릭이 바로 열린다).
  // 볼 곳: 기록에서 파일이 많이 왔던 폴더(dirs, 화면이 준다) → 사용자 폴더 → 그 폴더들의 2단계 위. 실측(2026-11-05, 이 PC): 224개 중 214개, 33초.
  const FIND_SKIP = /^(node_modules|\.git|\$RECYCLE\.BIN|System Volume Information|Windows|Program Files.*|ProgramData|AppData|media-cache|element-library|Freewill Seedance Backup)$/i;
  const FIND_EXT = /\.(png|jpe?g|webp|heic|heif|bmp|gif|tiff?|mp4|mov|m4v|webm|mpeg|mpg|wmv|3gp|3gpp|flv|wav|mp3|mpga)$/i;
  const FIND_ID = /^[0-9a-f]{12}(\.[a-z0-9]{1,8})?$/i;
  const FIND_BUDGET_MS = 40_000, FIND_EXTRA_MS = 3_000;
  let findingSources = false;
  app.post('/api/find-sources', async (req, res) => {
    if (findingSources) return res.status(409).json({ busy: true, found: {} });
    const raw: { id?: unknown; name?: unknown }[] = Array.isArray(req.body?.targets) ? req.body.targets.slice(0, 3000) : [];
    const dirs: string[] = (Array.isArray(req.body?.dirs) ? req.body.dirs : []).filter((d: unknown): d is string => typeof d === 'string' && !!d).slice(0, 300);
    const bySize = new Map<number, { id: string; hash: string }[]>();
    const seenIds = new Set<string>();
    let first = '', firstName = '';
    for (const t of raw) {
      const id = typeof t?.id === 'string' && FIND_ID.test(t.id) ? t.id : '';
      if (!id || seenIds.has(id)) continue;
      seenIds.add(id);
      if (!first) { first = id; firstName = typeof t.name === 'string' ? path.basename(t.name) : ''; }
      for (const dir of [LIB_DIR, CACHE_DIR]) {
        try {
          const st = await fs.promises.stat(path.join(dir, id));
          if (!bySize.has(st.size)) bySize.set(st.size, []);
          bySize.get(st.size)!.push({ id, hash: id.slice(0, 12).toLowerCase() });
          break;
        } catch { /* 다음 폴더 */ }
      }
    }
    const found: Record<string, string> = {};
    let remaining = [...bySize.values()].reduce((n, l) => n + l.length, 0);
    if (!remaining) return res.json({ found });
    findingSources = true;
    const t0 = Date.now();
    let firstAt = 0, stopped = false, files = 0;
    const over = () => stopped || remaining <= 0 || Date.now() - t0 > FIND_BUDGET_MS || (!!firstAt && Date.now() - firstAt > FIND_EXTRA_MS);
    const check = async (p: string, size: number) => {
      const cand = (bySize.get(size) || []).filter(c => !found[c.id]);
      if (!cand.length) return;
      const h = crypto.createHash('md5');
      for await (const chunk of fs.createReadStream(p)) { h.update(chunk as Buffer); if (stopped) return; }
      const hash = h.digest('hex').slice(0, 12);
      for (const c of cand) {
        if (c.hash !== hash) continue;
        found[c.id] = p;
        remaining--;
        if (c.id === first) firstAt = Date.now();
      }
    };
    const seenDirs = new Set<string>();
    const walk = async (dir: string, depth: number): Promise<void> => {
      if (over() || seenDirs.has(dir)) return;
      seenDirs.add(dir);
      let list: fs.Dirent[];
      try { list = await fs.promises.readdir(dir, { withFileTypes: true }); } catch { return; }
      const subs: string[] = [];
      for (const e of list) {
        if (over()) return;
        if (e.isDirectory()) { if (depth > 0 && !FIND_SKIP.test(e.name)) subs.push(path.join(dir, e.name)); continue; }
        if (!e.isFile() || !FIND_EXT.test(e.name)) continue;
        files++;
        const p = path.join(dir, e.name);
        try { await check(p, (await fs.promises.stat(p)).size); } catch { /* 못 읽는 파일은 넘어간다 */ }
      }
      for (const s of subs) await walk(s, depth - 1);
    };
    const upTwo = (d: string) => path.dirname(path.dirname(d));
    const run = async () => {
      // 이름이 그대로면 폴더를 훑을 것도 없다.
      if (firstName) for (const d of dirs) {
        if (over() || found[first]) break;
        const p = path.join(d, firstName);
        try { await check(p, (await fs.promises.stat(p)).size); } catch { /* 그 폴더엔 없다 */ }
      }
      for (const d of dirs) await walk(d, 1);
      for (const d of ['Downloads', 'Desktop', 'Documents', 'Pictures', 'Videos']) await walk(path.join(os.homedir(), d), 8);
      for (const d of new Set(dirs.map(upTwo))) await walk(d, 6);
    };
    // 끊긴 네트워크 드라이브는 파일 시스템 호출이 답을 안 한다 — 시간이 되면 있는 것만 답한다.
    await Promise.race([run().catch(() => {}), new Promise(r => setTimeout(r, FIND_BUDGET_MS + 1000))]);
    stopped = true;
    findingSources = false;
    console.log(`[Find source] ${Object.keys(found).length}/${seenIds.size} · 파일 ${files}개 · ${Date.now() - t0}ms`);
    res.json({ found });
  });

  // Re-cache an image/audio from its on-disk original path WITHOUT touching R2.
  // The image/audio path is base64-inline to BytePlus, so R2 must not be involved
  // for these — that's the whole point of the brief's audio/image separation. The
  // caller then re-reads via /api/cache/:cacheId to build the base64 data URL.
  app.post('/api/cache-from-path', async (req, res) => {
    const originalPath = (req.body && req.body.originalPath) as string | undefined;
    if (!originalPath || typeof originalPath !== 'string') {
      return res.status(400).json({ error: 'originalPath required' });
    }
    console.log(`[Cache from path] ${originalPath}`);
    try {
      if (!fs.existsSync(originalPath)) {
        return res.status(404).json({ error: '원본 파일을 찾을 수 없습니다 (이동/삭제/이름변경됨)' });
      }
      const fileBuffer = fs.readFileSync(originalPath);
      const filename = path.basename(originalPath);
      const ext = path.extname(filename) || '';
      const hash = crypto.createHash('md5').update(fileBuffer).digest('hex').slice(0, 12);
      if (contentChanged(req.body?.expectCacheId, hash)) {
        console.warn(`[Cache from path] 내용이 바뀜 — 기대 ${req.body.expectCacheId}, 지금 ${hash}: ${originalPath}`);
        return res.status(409).json({ error: CHANGED_MSG, changed: true });
      }
      const cacheId = `${hash}${ext}`;
      const cachePath = path.join(CACHE_DIR, cacheId);
      if (!fs.existsSync(cachePath)) fs.writeFileSync(cachePath, fileBuffer);
      else touchCache(cachePath);
      console.log(`[Cache from path] OK → ${cacheId}`);
      res.json({ cacheId });
    } catch (error: any) {
      console.error('[Cache from path] Error:', error.message);
      res.status(500).json({ error: error.message });
    }
  });

  // Last-resort recovery: re-read the original source file from its on-disk path
  // and re-cache + re-upload to R2. Used when the media-cache entry is gone (wiped
  // by a pre-2408 auto-update, or aged past the 30-day cleanup). Only works while
  // the user hasn't moved/renamed/deleted the original file. Re-populates the cache
  // so subsequent reuses hit the fast path again. Works for any media type.
  app.post('/api/reupload-from-path', async (req, res) => {
    const originalPath = (req.body && req.body.originalPath) as string | undefined;
    if (!originalPath || typeof originalPath !== 'string') {
      return res.status(400).json({ error: 'originalPath required' });
    }
    console.log(`[Re-upload from path] ${originalPath}`);
    try {
      if (!fs.existsSync(originalPath)) {
        return res.status(404).json({ error: '원본 파일을 찾을 수 없습니다 (이동/삭제/이름변경됨)' });
      }
      const fileBuffer = fs.readFileSync(originalPath);
      const filename = path.basename(originalPath);
      const ext = path.extname(filename) || '';
      const hash = crypto.createHash('md5').update(fileBuffer).digest('hex').slice(0, 12);
      // R2 에 올리기 전에 막는다 — 보내지도 않을 수정본이 버킷에 남지 않게.
      if (contentChanged(req.body?.expectCacheId, hash)) {
        console.warn(`[Re-upload from path] 내용이 바뀜 — 기대 ${req.body.expectCacheId}, 지금 ${hash}: ${originalPath}`);
        return res.status(409).json({ error: CHANGED_MSG, changed: true });
      }
      const cacheId = `${hash}${ext}`;
      const cachePath = path.join(CACHE_DIR, cacheId);
      if (!fs.existsSync(cachePath)) fs.writeFileSync(cachePath, fileBuffer);
      else touchCache(cachePath);
      const hours = Number(req.body?.hours) === 24 ? 24 : 12;   // HappyWan 은 24시간(위 /api/reupload 와 같은 까닭)
      const publicUrl = await uploadToR2(originalBytesForByteplus(fileBuffer, filename), filename, { expiresIn: hours * 60 * 60 });
      rememberR2File(publicUrl, cachePath);
      console.log(`[Re-upload from path] R2 OK → ${publicUrl.substring(0, 80)}... (re-cached: ${cacheId})`);
      res.json({ url: publicUrl, cacheId });
    } catch (error: any) {
      console.error('[Re-upload from path] Error:', error.message);
      res.status(500).json({ error: error.message });
    }
  });

  // Project list proxy → GAS tracker. Server-side so the Electron renderer never
  // calls GAS directly (avoids CORS/redirect surprises; matches how the credit
  // POST already goes through the server). Returns { ok, projects:[{project,status,…}] }.
  // On any failure returns 200 + { ok:false, projects:[] } so the client can tell
  // "couldn't fetch" (keep current selection) from "fetched, list is empty".
  // ★ 25s cap. There was no timeout here at all, and Apps Script does not fail fast:
  // measured 2026-08-05, a cold /exec sat for 127 SECONDS and then answered 404 with an
  // HTML error page (warm, the same call is 2s). Without a cap this handler held the
  // renderer's fetch open for that whole time. Giving up early costs nothing — the cold
  // call warms the container even when it errors, so the client's retry lands fast.
  // ── Model grant, server side ────────────────────────────────────────────────
  // The client already blocks an ungranted model before it sends, and that block is what
  // the user actually sees. This is the copy that decides, because everything the client
  // bases its answer on survives on disk and can be edited there: the roster is persisted
  // in IndexedDB and settings.model is stored per project. A permission enforced only in
  // the UI is a convention, and this one decides who spends 2.5 credit.
  // The roster is shared with the 60s /api/projects poll rather than fetched per send —
  // a GAS round-trip on the send path would put the tracker's cold-start latency (measured
  // at 127s) in front of every generation.
  let rosterAt = 0;
  let rosterRows: any[] | null = null;
  const ROSTER_TTL_MS = 30000;   // the client polls every 60s, so this adds no visible lag
  const rememberRoster = (rows: any[]) => { rosterRows = rows; rosterAt = Date.now(); };

  // 만들 때마다 쓰는 확인용 — 가진 목록이 있으면 바로 쓰고(오래됐으면 뒤에서 새로), 없을 때만 기다린다. 보내기가 30초마다
  // 시트 응답(1~2초, 콜드면 그 이상)을 기다리지 않게. 종료 반영이 최대 30초 늦을 수 있다 — 화면의 60초 확인보다 빠르다.
  async function getRosterFast(): Promise<any[] | null> {
    if (rosterRows) {
      if (Date.now() - rosterAt >= ROSTER_TTL_MS) void getRoster();
      return rosterRows;
    }
    return getRoster();
  }

  async function getRoster(): Promise<any[] | null> {
    if (rosterRows && Date.now() - rosterAt < ROSTER_TTL_MS) return rosterRows;
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 15000);
    try {
      const r = await fetch(signedTrackerUrl(`${trackerUrl()}?action=projects`), { redirect: 'follow', signal: ac.signal });
      const data: any = JSON.parse(await r.text());
      if (data?.ok === true && Array.isArray(data.projects)) rememberRoster(data.projects);
    } catch { /* fall through to whatever we already hold */ } finally { clearTimeout(timer); }
    // A tracker hiccup keeps honouring the last good roster — locking everyone out of a
    // model they were granted because Apps Script blinked would be worse than a stale
    // answer that self-corrects within 30s. Only a cold start with no roster at all is
    // fail-closed, and that is a 503 the user can retry, not a denial.
    return rosterRows;
  }

  app.get('/api/projects', async (_req, res) => {
    if (PERSONAL) return res.json({ ok: true, projects: [PERSONAL_BILLING] });   // 개인판엔 시트가 없다
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 25000);
    try {
      const r = await fetch(signedTrackerUrl(`${trackerUrl()}?action=projects`), { redirect: 'follow', signal: ac.signal });
      const text = await r.text();
      let data: any;
      // A non-JSON body is the tracker failing, not an empty roster — keep them distinct.
      try { data = JSON.parse(text); } catch { data = { ok: false, projects: [], error: `tracker returned ${r.status} (non-JSON)` }; }
      if (data?.ok === true && Array.isArray(data.projects)) rememberRoster(data.projects);
      res.json(data);
    } catch (error: any) {
      const aborted = error?.name === 'AbortError';
      res.json({ ok: false, projects: [], error: aborted ? 'tracker timeout (25s)' : (error?.message || 'fetch failed') });
    } finally {
      clearTimeout(timer);
    }
  });

  // POST JSON over node:https with NO response deadline.
  //
  // node's built-in fetch (undici) applies a 300s headersTimeout that cannot be changed
  // without the `undici` package — which is not a dependency here and resolves, on this
  // machine only, from outside the project. Gemini Omni is a SYNCHRONOUS API: a 4K extend
  // holds the connection well past five minutes, so fetch killed the request before Google
  // ever answered and every 4K extend failed with the bare string "fetch failed" (measured
  // 2026-08-28: 319s, always). https.request has no such default, so the wait is bounded by
  // the caller instead — the client's own 15-minute abort, or the user closing the card,
  // which reaches us through `signal`.
  function postJsonNoDeadline(url: string, headers: Record<string, string>, payload: string, signal?: AbortSignal):
    Promise<{ status: number; text: string }> {
    return new Promise((resolve, reject) => {
      const u = new URL(url);
      const req = https.request({
        hostname: u.hostname, port: u.port || 443, path: u.pathname + u.search, method: 'POST',
        headers: { ...headers, 'Content-Length': Buffer.byteLength(payload) },
      }, (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode || 0, text: Buffer.concat(chunks).toString('utf8') }));
        res.on('error', reject);
      });
      // Both node's own socket timeout and the 300s default are off; only an explicit abort
      // or a dead socket ends this.
      req.setTimeout(0);
      req.on('error', reject);
      if (signal) {
        if (signal.aborted) { req.destroy(new Error('aborted')); }
        else signal.addEventListener('abort', () => req.destroy(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true });
      }
      req.write(payload);
      req.end();
    });
  }

  // ── Gemini Omni Flash — video generation proxy (separate provider) ──────────
  // Uses NANOBANANA_STUDIO_KEY (Google AI Studio). The Interactions create call is
  // SYNCHRONOUS (~30-40s for a 720p clip) and returns the video inline as base64
  // (720p clips run ~1-3MB, under the 4MB uri threshold). We cache the bytes as an
  // .mp4 and hand back a served /api/cache URL, so the chat message stores a small
  // string rather than a multi-MB base64 data URL → no IndexedDB bloat. The
  // frontend builds the full Omni payload; this only injects the key + normalizes
  // the response. Entirely independent of the BytePlus path.
  // Resumable upload of a media buffer to the Gemini Files API → returns the file uri
  // once ACTIVE (used for the Edit/Extend source video, which must be a Files API ref).
  //
  // Returns the REASON on failure, not just null. This had four distinct failure paths —
  // the start call, the byte upload, the file being rejected during processing, and simply
  // running out of patience — and every one of them surfaced to the user as the same
  // "소스 영상 업로드 실패 (Files API)". With four causes behind one sentence there is
  // nothing to act on and nothing to debug.
  async function uploadToFilesApi(buf: Buffer, mime: string, key: string): Promise<{ uri?: string; error?: string }> {
    const start = await fetch('https://generativelanguage.googleapis.com/upload/v1beta/files', {
      method: 'POST',
      headers: {
        'x-goog-api-key': key,
        'X-Goog-Upload-Protocol': 'resumable',
        'X-Goog-Upload-Command': 'start',
        'X-Goog-Upload-Header-Content-Length': String(buf.length),
        'X-Goog-Upload-Header-Content-Type': mime,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ file: { display_name: 'omni-edit-src' } }),
    });
    const uploadUrl = start.headers.get('x-goog-upload-url');
    if (!uploadUrl) {
      const t = await start.text().catch(() => '');
      const m = (() => { try { return JSON.parse(t)?.error?.message; } catch { return null; } })();
      console.warn('[Gemini] Files start failed', start.status, m || t.slice(0, 200));
      return { error: `업로드를 시작하지 못했습니다 (Files API ${start.status})${m ? ': ' + m : ''}` };
    }
    const up = await fetch(uploadUrl, {
      method: 'POST',
      headers: { 'x-goog-api-key': key, 'X-Goog-Upload-Command': 'upload, finalize', 'X-Goog-Upload-Offset': '0', 'Content-Length': String(buf.length) },
      body: buf,
    });
    const upJson: any = await up.json().catch(() => ({}));
    const file = upJson.file || upJson;
    if (!file?.name) {
      const m = upJson?.error?.message;
      console.warn('[Gemini] Files upload failed', up.status, m || '');
      return { error: `영상 전송이 거부되었습니다 (Files API ${up.status})${m ? ': ' + m : ''} · 형식 ${mime}` };
    }
    // Google transcodes the upload before it can be referenced, and the wait scales with the
    // clip. This was capped at 40 x 3s = 2 minutes, which is short enough that a perfectly
    // good upload got reported as a failure while it was still PROCESSING (measured: a 9.4MB
    // 1080p source failed at 215s total, which is start + upload + exactly this 120s). The
    // client now waits 40 minutes, so there is no reason for this to be the impatient one.
    const POLL_MS = 3000, POLL_BUDGET_MS = 10 * 60 * 1000;
    let state = file.state || '';
    const t0 = Date.now();
    while (state !== 'ACTIVE' && Date.now() - t0 < POLL_BUDGET_MS) {
      const fr = await fetch(`https://generativelanguage.googleapis.com/v1beta/${file.name}`, { headers: { 'x-goog-api-key': key } });
      const fd: any = await fr.json().catch(() => ({}));
      state = fd?.state || '';
      if (state === 'FAILED') {
        const m = fd?.error?.message;
        console.warn('[Gemini] source file FAILED', m || '');
        return { error: `Google이 이 영상을 처리하지 못했습니다${m ? ': ' + m : ''} · 형식 ${mime}
지원 형식(mp4·mov·webm·mpeg·wmv·3gpp·flv)의 일반 코덱으로 변환한 뒤 다시 올려주세요.` };
      }
      if (state !== 'ACTIVE') await new Promise((r) => setTimeout(r, POLL_MS));
    }
    if (state !== 'ACTIVE') {
      console.warn('[Gemini] source file not ACTIVE within budget, last state:', state || '(없음)');
      return { error: `영상 처리가 10분 안에 끝나지 않았습니다 (마지막 상태: ${state || '알 수 없음'}). 더 짧거나 가벼운 영상으로 다시 시도해주세요.` };
    }
    return { uri: file.uri };
  }

  app.post('/api/gemini/generate', async (req, res) => {
    // 개인판: 옴니(Google)는 원천 길에서만(Atlas 에 없다) — Atlas 길을 골랐으면 Google 키로 만들지 않는다(personalRouteRefusal).
    const rr = personalRouteRefusal('direct');
    if (rr) return res.status(rr.status).json({ error: rr.message, code: rr.code, charged: 'none' });
    const shared = (process.env.NANOBANANA_STUDIO_KEY || '').trim();
    const KEY = PERSONAL ? (process.env.SEEDANCE_GEMINI_KEY || '') : (process.env.SEEDANCE_GEMINI_KEY || (shared && shared !== 'managed-by-gateway' ? shared : ''));
    if (!KEY && PERSONAL) return res.status(400).json({ error: '옴니는 Gemini 키가 있어야 해요 — 설정 패널 › 내 키 › Gemini 를 넣어 주세요.' });
    if (!KEY) { console.error('[Gemini] NANOBANANA_STUDIO_KEY not set'); return res.status(500).json({ error: 'NANOBANANA_STUDIO_KEY가 설정되지 않았습니다.' }); }
    console.log('[Gemini] Omni generate...');
    try {
      const body: any = req.body && typeof req.body === 'object' ? req.body : {};
      // 앱 전용 필드. NCP 폴더 이름으로만 쓰고 구글로는 절대 보내지 않는다 —
      // Interactions API 는 모르는 필드에 400 을 낸다(BytePlus 쪽 `project` 와 같은 취급).
      const _archiveProject = typeof body.project === 'string' ? body.project : '';
      const _archiveModel = typeof body.model === 'string' ? body.model : '';
      // 보관 폴더를 프로젝트 id 로 정하려고 받는다(없으면 이름 폴더). 구글로는 보내지 않는다.
      const _archiveProjectId = typeof body.project_id === 'string' ? body.project_id.trim() : '';
      delete body.project;
      delete body.project_id;
      // Resolve inline-uploaded media (Edit source video) → Files API uri, since the
      // resumable upload needs the server-held key. The client marks the video part
      // with `_uploadCacheId` (preferred — server reads the bytes straight off the
      // media-cache disk, no base64 over the wire) or `_uploadData` (base64 fallback).
      if (Array.isArray(body.input)) {
        for (const part of body.input) {
          if (!part || typeof part !== 'object') continue;
          const cacheRef = part._uploadCacheId; const dataRef = part._uploadData;
          if (cacheRef || dataRef) {
            let buf: Buffer | null = null;
            if (cacheRef) {
              const p = resolveMediaFile(cacheRef);
              if (p) buf = fs.readFileSync(p);
            } else if (dataRef) {
              buf = Buffer.from(dataRef, 'base64');
            }
            if (!buf) return res.status(502).json({ error: '소스 영상을 찾지 못했습니다 (캐시 유실 — 다시 올려주세요).' });
            const up = await uploadToFilesApi(buf, part.mime_type || 'video/mp4', KEY);
            if (!up.uri) return res.status(502).json({ error: up.error || '소스 영상 업로드 실패 (Files API)' });
            part.uri = up.uri;
          }
          // Always strip the private upload markers so they never reach the API.
          delete part._uploadData; delete part._uploadCacheId;
        }
      }
      // Edit derives duration/aspect from the source video — the API 400s if either is set.
      // Extend derives geometry the same way but NOT length: its `duration` is how many
      // seconds to APPEND (verified 2026-08-28 — 10s source + '3s' → 13.0s, omitted → 20.0s),
      // so only aspect_ratio comes off. Sending it returns
      //   "Aspect ratio cannot be set in response format for extend task."
      // `resolution` is NOT in that group and must be passed through: both tasks accept and
      // honour it (a 360p source with resolution:'1080p' returns 1920x1080). Dropping it here
      // is what silently capped edit/extend output at 720p, so a 4K source came back 720p.
      const _omniTask = body?.generation_config?.video_config?.task;
      if ((_omniTask === 'edit' || _omniTask === 'extend') && body.response_format) {
        if (_omniTask === 'edit') delete body.response_format.duration;
        delete body.response_format.aspect_ratio;
      }
      // previous_interaction_id and video_config.task are MUTUALLY EXCLUSIVE — the API
      // answers "previous_interaction_id is not allowed when video task is set." Every
      // Omni path here sends an explicit task, so the id can never ride along.
      if (_omniTask && body.previous_interaction_id) delete body.previous_interaction_id;
      // Synchronous unary generation (doc's recommended fast path). store MUST be true —
      // the API rejects delivery:"uri" (which we always use) unless store=true, so store=false
      // from the doc's perf tip is NOT usable here. background/stream=false = plain sync call.
      body.background = false;
      body.stream = false;
      body.store = true;
      // Hang up on Google the moment the app gives up. Without this the generation runs to
      // completion on a request nobody is waiting for any more — the result is written to a
      // cache id the client never learns, and the tokens are spent all the same. /api/download
      // has had this guard for the same reason; this route did not.
      const geminiCtrl = new AbortController();
      // ★ res, not req. `req` (IncomingMessage) emits 'close' as soon as the request stream
      // is consumed — for a POST that is right after body-parser reads the JSON, long before
      // we answer — so listening there aborted our own upstream call on every single request
      // and every Omni generation failed instantly with "요청이 취소되었습니다". The response
      // stream is the one that closes when the CLIENT actually goes away, which is what
      // /api/download has always used.
      res.on('close', () => { if (!res.writableEnded) { try { geminiCtrl.abort(); } catch { /* already settled */ } } });
      const r = await postJsonNoDeadline(
        'https://generativelanguage.googleapis.com/v1beta/interactions',
        { 'Content-Type': 'application/json', 'x-goog-api-key': KEY },
        JSON.stringify(body), geminiCtrl.signal,
      );
      const text = r.text;
      const rOk = r.status >= 200 && r.status < 300;
      let data: any; try { data = JSON.parse(text); } catch { return res.status(r.status || 502).json({ error: `Gemini 응답 파싱 실패 (${r.status})` }); }
      if (!rOk) {
        const msg = data?.error?.message || (Array.isArray(data) && data[0]?.error?.message) || `Gemini 오류 (${r.status})`;
        console.warn('[Gemini] error', r.status, msg);
        return res.status(r.status).json({ error: msg });
      }
      let vid: any = null;
      for (const s of (data.steps || [])) for (const c of (s.content || [])) if (c.type === 'video') vid = c;
      if (!vid) return res.status(502).json({ error: '영상 출력을 찾지 못했습니다.' });
      let buf: Buffer;
      if (vid.data) {
        // Inline base64 (small videos)
        buf = Buffer.from(vid.data, 'base64');
      } else if (vid.uri) {
        // delivery:"uri" (>4MB / all sizes) — poll the Files API until ACTIVE, then download with the key.
        const fileId = (String(vid.uri).match(/files\/([^:?/]+)/) || [])[1];
        if (!fileId) return res.status(502).json({ error: '영상 파일 ID 파싱 실패' });
        let state = '';
        for (let i = 0; i < 40; i++) {
          const fr = await fetch(`https://generativelanguage.googleapis.com/v1beta/files/${fileId}`, { headers: { 'x-goog-api-key': KEY } });
          const fd: any = await fr.json().catch(() => ({}));
          state = fd?.state || '';
          if (state === 'ACTIVE') break;
          if (state === 'FAILED') return res.status(502).json({ error: '영상 파일 처리 실패(FAILED)' });
          await new Promise((r) => setTimeout(r, 3000));
        }
        if (state !== 'ACTIVE') return res.status(504).json({ error: '영상 파일 처리 시간 초과' });
        const dl = await fetch(`https://generativelanguage.googleapis.com/v1beta/files/${fileId}:download?alt=media`, { headers: { 'x-goog-api-key': KEY } });
        if (!dl.ok) return res.status(502).json({ error: `영상 다운로드 실패 (${dl.status})` });
        buf = Buffer.from(await dl.arrayBuffer());
      } else {
        return res.status(502).json({ error: '영상 출력(data/uri)이 비어 있습니다.' });
      }
      const cacheId = crypto.createHash('md5').update(buf).digest('hex').slice(0, 12) + '.mp4';
      const cachePath = path.join(CACHE_DIR, cacheId);
      if (!fs.existsSync(cachePath)) fs.writeFileSync(cachePath, buf);
      console.log(`[Gemini] ok — interaction ${data.id}, ${(buf.length / 1048576).toFixed(2)}MB → ${cacheId}`);
      // Omni 도 같은 보관소로 보낸다. 24시간 만료 문제는 없지만 media-cache 는 30일
      // 프루너에 지워지고 그 PC 에서만 유효하다 — 결과물이 사라지는 건 마찬가지다.
      // 파일이 이미 로컬에 있으므로 다운로드 단계를 건너뛴다.
      enqueueArchive({ taskId: data.id, provider: brandOf(_archiveModel), project: _archiveProject, projectId: _archiveProjectId, ext: '.mp4', model: _archiveModel, localPath: cachePath });
      res.json({ id: data.id, status: data.status || 'completed', videoUrl: `/api/cache/${cacheId}`, usage: data.usage });
    } catch (error: any) {
      // node's fetch reports every transport failure as the bare string "fetch failed",
      // including its own 300s headersTimeout — which is what a slow 4K job hits. Passing
      // that through gave the user a two-word error with nothing to act on. Name the case.
      const raw = error?.message || String(error);
      const msg = error?.name === 'AbortError'
        ? '요청이 취소되었습니다.'
        : raw === 'fetch failed'
          ? 'Gemini 응답이 5분 안에 오지 않았습니다 (node fetch 기본 한도). 4K 등 무거운 요청에서 발생합니다 — 해상도를 낮추거나 원본을 짧게 해주세요.'
          : raw;
      console.error('[Gemini] fetch error', raw);
      res.status(500).json({ error: msg });
    }
  });

  // BytePlus API — Create Task
  // 생성 요청이 '연결도 되기 전에' 끊긴 것만 다시 보낸다(26.11.25~, 1 · 3 · 6초 뒤 세 번까지) — 요청이 나가지 않았으니 두 번 만들어지지 않는다.
  // 보내던 중 끊긴 것(ECONNRESET · 응답 시간 초과)은 BytePlus 가 받았는지 모른다 → 다시 보내면 두 번 과금될 수 있어 그대로 던진다(사람이 정한다).
  const NOT_SENT = new Set(['ETIMEDOUT', 'ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'ENETUNREACH', 'EHOSTUNREACH']);
  const neverSent = (e: any): boolean => {
    const c = e?.cause;
    if (!c) return false;
    if (c.code === 'UND_ERR_CONNECT_TIMEOUT') return true;
    if (Array.isArray(c.errors) && c.errors.length) return c.errors.every((x: any) => NOT_SENT.has(x?.code) && x?.syscall === 'connect');
    return NOT_SENT.has(c.code) && (c.syscall === 'connect' || c.syscall === 'getaddrinfo');
  };
  async function fetchUnlessSent(go: () => Promise<Response>): Promise<Response> {
    for (const wait of [1000, 3000, 6000]) {
      try { return await go(); } catch (e: any) {
        if (!neverSent(e)) throw e;
        console.warn(`[BytePlus API] 연결 실패(${e.cause?.code || e.message}) — 요청이 나가지 않아 ${wait / 1000}초 뒤 다시`);
        await new Promise((r) => setTimeout(r, wait));
      }
    }
    return go();
  }

  // 보내던 중 끊긴 이유를 사람 말로 — 다시 만들어도 되는지(과금)가 갈린다.
  const createFailText = (e: any): string => {
    if (neverSent(e)) return `BytePlus 에 연결하지 못했어요(${e.cause?.code || '연결 실패'}) — 요청이 나가지 않아 과금이 없어요. 인터넷을 확인하고 재생성(✦)하세요.`;
    if (e?.message === 'fetch failed' || e?.name === 'TypeError') return `BytePlus 에 보내는 중 연결이 끊겨 답을 받지 못했어요(${e?.cause?.code || '끊김'}) — 요청이 들어갔다면 과금됐을 수 있어요. 다시 만들기 전에 필요한지 확인해 주세요.`;
    return e?.message || String(e);
  };

  // 아직 못 보낸 카드의 R2 파일 붙잡기 · 놓기(위 holdR2)
  app.post('/api/r2-hold', (req, res) => {
    const id = String(req.body?.id || ''), urls = Array.isArray(req.body?.urls) ? req.body.urls.filter((u: any) => typeof u === 'string').slice(0, 64) : [];
    if (!/^[\w-]{8,64}$/.test(id)) return res.status(400).json({ error: 'id' });
    if (req.body?.release) releaseR2(id, req.body.release === 'sent'); else holdR2(id, urls);
    res.json({ ok: true });
  });

  // ── 생성 전 과금 확인 — BytePlus · HappyWan 생성 길이 같이 쓴다(26.12.08~ BytePlus 길에서 떼어 냄, 문구 · 순서 그대로) ──
  // 태스크가 만들어지기 전이라 여기서 거절하면 과금 0. 개인판은 시트를 쓰지 않으니 통과.
  async function billingGate(billingProject: unknown, billingProjectId: string, model: string, resolution: string): Promise<{ status: number; message: string } | null> {
    if (PERSONAL) return null;
    // 회사판: 개인판의 코드 자리(edition.ts PERSONAL_BILLING)는 시트에 없는 이름이다 — 시트 목록을 못 받은 순간(아래 fail-open)에도 받지 않는다.
    if (billingProjectId === PERSONAL_BILLING.id) {
      return { status: 400, message: '개인판의 코드로는 회사판에서 보낼 수 없습니다. 설정 패널 맨 위 "프로젝트 코드" 를 골라 주세요.' };
    }
    // 프로젝트 코드(과금) 없이는 만들지 않는다(26.10.2001~). 화면은 이미 막지만(handleSend · 본편), 어느 길로든 코드 없이
    // 만들어지면 시트에 주인 없는 줄이 남는다 — 조용히 틀리느니 여기서 분명히 거절한다. 태스크가 만들어지기 전이라 과금 0.
    if (!(typeof billingProject === 'string' && billingProject.trim()) && !billingProjectId) {
      console.warn('[Tracker] 프로젝트 코드 없는 생성 요청 — 거절');
      return { status: 400, message: '프로젝트 코드(과금)가 없어 보내지 않았습니다. 설정 패널 맨 위 "프로젝트 코드" 를 골라 주세요.' };
    }
    // 그 코드가 지금 시트에서 '진행' 인지 · 4K 면 4K 권한이 있는지(26.10.2004~). 화면도 막지만(보낼 때 · 요청 직전) 화면의 목록은
    // 저장본이라, 앱이 꺼진 사이 종료된 코드는 켠 직후 첫 목록 확인 전까지 보낼 수 있었다. 서버가 가진 시트 목록으로 한 번 더.
    // 목록을 아직 못 받았으면(트래커가 죽었거나 콜드) 예전처럼 보낸다 — 시트가 늦다고 일을 멈추지 않는다(권한 모델은 아래가 막음).
    const roster = await getRosterFast();
    if (roster) {
      const row = (billingProjectId && roster.find((p: any) => String(p?.id || p?.project_id || '').trim() === billingProjectId))
        || roster.find((p: any) => String(p?.project) === String(billingProject));
      if (!row || String(row.status) !== '진행') {
        console.warn(`[Billing] 종료 · 목록에 없는 코드로 생성 요청 — 거절 (${billingProject || '-'} id=${billingProjectId || '-'} status=${row?.status ?? '없음'})`);
        return { status: 403, message: `프로젝트 코드 "${row?.project || billingProject || ''}" 가 종료됐거나 시트 목록에 없어 보내지 않았습니다. 설정 패널 맨 위 "프로젝트 코드" 를 다시 골라 주세요.` };
      }
      // 4K 는 FOUR_K_GRANTS 의 모델만 묻는다(26.11.1801~ — 2.5 만, 시트 F열 '4K 허용' → allow4k25). 2.0 4K 는 누구나.
      // 초안 → 본편도 같은 길이다(본문의 model 이 2.5, resolution 이 '4k').
      const fourKGrant = FOUR_K_GRANTS[model];
      if (resolution === '4k' && fourKGrant && row[fourKGrant] !== true) {
        console.warn(`[Billing] 4K 권한 없는 코드로 4K 요청 — 거절 (${row.project})`);
        return { status: 403, message: `"${row.project}" 는 4K 권한이 없어 보내지 않았습니다(크레딧 시트 F열 · 4K 허용). 해상도를 낮춰 다시 보내 주세요.` };
      }
    }
    // Gated models (2.5) must be granted to the SELECTED billing project. Checked here,
    // against the tracker, so no amount of switching app projects / models / stored state
    // gets a request through.
    // ★ id 가 있으면 id 로 찾는다 — 이름은 PM 프로그램에서 바뀔 수 있고, 이름으로만 찾던 때는
    //   이름이 바뀐 직후(앱 목록이 아직 옛 이름) 권한 없음으로 막혔다. id 가 없거나(트래커 전용
    //   프로젝트) 로스터에 아직 없으면 이름으로 찾는다.
    const grant = MODEL_GRANTS[model];
    if (grant) {
      const full = await getRoster();
      if (!full) return { status: 503, message: '크레딧 시트를 확인할 수 없어 이 모델을 사용할 수 없습니다. 잠시 후 다시 시도해주세요.' };
      const row = (billingProjectId && full.find((p: any) => String(p?.id || p?.project_id || '').trim() === billingProjectId))
        || full.find((p: any) => String(p?.project) === String(billingProject));
      if (row?.[grant] !== true) {
        const shown = row?.project || billingProject || '선택 없음';   // 문구엔 지금 이름
        console.warn(`[Grant] blocked ${model} for project "${shown}" id=${billingProjectId || '-'} (${grant}=${row?.[grant]})`);
        return { status: 403, message: `"${shown}" 프로젝트는 이 모델 권한이 없습니다.` };
      }
    }
    return null;
  }

  app.post('/api/byteplus/tasks', async (req, res) => {
    console.log('[BytePlus API] Creating task...');

    // Pull the app-only `project` / `project_id` (billing/tracking) out — BytePlus must never
    // receive them (unknown top-level fields can 400). The rest is forwarded as-is.
    // 화면만 쓰는 길이지만 이 PC 에서 누구나 부를 수 있다 — PowerShell 객체가 섞이면 BytePlus 로 넘기지 않는다(26.11.1802~).
    const psIn = findPowerShellObject(req.body);
    if (psIn) return res.status(400).json({ error: { message: `${psIn} 칸이 PowerShell 객체입니다 — 글자로 보내 주세요. ${POWERSHELL_HINT}`, code: 'powershell_object' } });
    const { project: billingProject, project_id: rawProjectId, ...byteplusBody } = (req.body && typeof req.body === 'object') ? req.body : {};
    const billingProjectId = typeof rawProjectId === 'string' ? rawProjectId.trim() : '';
    if (PERSONAL && !ensurePersonalKeys()) {
      return res.status(503).json({ error: { message: '저장된 키를 아직 여는 중이에요. 잠시 뒤 다시 보내 주세요.' } });
    }
    // 개인판: Atlas 길을 골랐으면 본인 BytePlus 키로 만들지 않는다(초안 본편 · 대기열 다시 보내기도 — personalRouteRefusal).
    { const rr = personalRouteRefusal('direct'); if (rr) return res.status(rr.status).json({ error: { code: rr.code, message: rr.message }, charged: 'none' }); }
    if (PERSONAL && !apiKey()) {
      return res.status(400).json({ error: { message: '본인 BytePlus 키를 먼저 넣어 주세요 — 설정 패널 맨 위 "내 키".' } });
    }
    const gate = await billingGate(billingProject, billingProjectId, String(byteplusBody.model), String(byteplusBody.resolution));
    if (gate) return res.status(gate.status).json({ error: { message: gate.message } });

    try {
      const create = () => fetchUnlessSent(() => fetch(bpTasks(), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${apiKey()}` },
        body: JSON.stringify(byteplusBody)
      }));
      let response = await create();
      // 401 = 키가 틀렸다(관리자가 Cloudflare 에서 바꾸고 옛 키를 끊음). 게이트웨이에서 새로 받았으면 한 번만 다시.
      // 만들기는 401 이면 태스크가 안 생기므로 다시 보내도 두 번 만들어지지 않는다.
      if (response.status === 401 && await refreshKeys('BytePlus 401')) response = await create();

      const text = await response.text();
      let data;
      try { data = JSON.parse(text); } catch {
        return res.status(response.status).json({ error: `BytePlus API invalid response (${response.status})` });
      }

      // Map task → R2 keys used by this submission so we can clean up on terminal
      // status. All three media types (image_url / video_url / audio_url) now go
      // through R2; walk req.body.content, pick out items whose URL is on our R2
      // host, extract the path-style key. extend_video can have up to 3 videos,
      // multimodal_reference up to 9 images + 3 audio + 3 video.
      if (response.ok && data?.id && Array.isArray(req.body?.content)) {
        const keys: string[] = [];
        for (const item of req.body.content) {
          const t = item?.type;
          if (t === 'video_url' || t === 'image_url' || t === 'audio_url') {
            const url = item?.[t]?.url;
            if (typeof url === 'string' && isR2Url(url)) {
              const key = extractR2Key(url);
              if (key) keys.push(key);
            }
          }
        }
        if (keys.length) {
          taskToR2Keys.set(data.id, keys);
          for (const key of keys) {
            r2KeyRefCount.set(key, (r2KeyRefCount.get(key) || 0) + 1);
          }
          console.log(`[R2] task ${data.id} → ${keys.length} key(s) tracked`);
        }
      }

      // Remember which billing project this task belongs to (read at report time).
      const projName = typeof billingProject === 'string' ? billingProject : '';
      // 짝 표시(x-seedance-pair, 26.12.18~)는 프로젝트가 없어도 남긴다 — 보고(usage_log)에 pair_id 로. 서버 확인(sweep)은 예전처럼 프로젝트가 있을 때만.
      const pair = pairOf(req);
      if (!PERSONAL && response.ok && data?.id && !(projName || billingProjectId) && pair) { taskToProject.set(data.id, { project: '', projectId: '', pair }); taskProjectAt.set(data.id, Date.now()); saveTaskProjects(); }
      if (!PERSONAL && response.ok && data?.id && (projName || billingProjectId)) {   // 개인판은 시트에 보고하지 않으니 기록할 것도 없다
        taskToProject.set(data.id, { project: projName, projectId: billingProjectId, sweep: true, ...(pair ? { pair } : {}) });
        taskProjectAt.set(data.id, Date.now());
        saveTaskProjects();   // 재시작을 넘겨야 하므로 만든 즉시 디스크에 남긴다
        console.log(`[Tracker] task ${data.id} → project "${projName}"${billingProjectId ? ` (${billingProjectId})` : ''}`);
      }

      console.log(`[BytePlus API] Create (${response.status}):`, JSON.stringify(data).substring(0, 500));
      res.status(response.status).json(data);
    } catch (error: any) {
      console.error('[BytePlus API] Create Error:', error);
      // charged(26.11.2702~, MCP 부탁): none = 요청이 나가지 않음 · unknown = 보내던 중 끊김(BytePlus 가 받았는지 모름). 문구 대신 이 칸으로 가린다.
      const net = error?.message === 'fetch failed' || error?.name === 'TypeError';
      res.status(500).json({ error: createFailText(error), ...(neverSent(error) ? { charged: 'none' } : net ? { charged: 'unknown' } : {}) });
    }
  });

  // ── 작업 상태 처리 — 화면의 조회(아래 GET)와 서버 확인(sweepTasks)이 같이 쓴다 (26.10.2001~ 떼어 냄) ──
  // 성공이면 시트 보고(한 번만 — reportedTasks · 디스크의 reported) · NCP 보관 예약, 끝났으면 R2 정리.
  // 보고하는 프로젝트는 '보낼 때' 디스크에 적어 둔 것(taskToProject)이다 — 화면에서 칸을 바꾸든 자리를 바꾸든 그 프로젝트의
  // 코드를 바꾸든, 이미 보낸 작업의 보고는 바뀌지 않는다.
  function markTask(taskId: string, flags: { reported?: boolean; done?: boolean; reportTries?: number; hw?: HwUsage }) {
    const cur = taskToProject.get(taskId) || { project: '', projectId: '' };
    taskToProject.set(taskId, { ...cur, ...flags });
    if (!taskProjectAt.has(taskId)) taskProjectAt.set(taskId, Date.now());
    saveTaskProjects();
  }
  // 시트에 한 줄 보내기 — 시댄스(usage_log, 토큰) · HappyWan(usage_sec, 초)이 같이 쓴다(26.12.08~ handleTaskStatus 에서 떼어 냄).
  // 부르는 쪽이 reportedTasks 에 넣고 reported:true 를 디스크에 쓴 뒤 부른다. 결과에 따라 '다시 보냄' 만 여기서 정한다.
  // 26.10.2004~ 결과를 본다(예전엔 .catch(() => {}) 로 버려, GAS 가 콜드로 404 를 주거나 잠금 대기에 밀리면 그 줄이 시트에
  // 영영 안 남았다). 다시 보내는 것은 '확실히 안 적힌' 경우만 — GAS doPost 는 task_id 로 겹침을 거르지 않고 appendRow 와
  // Project_Status 토큰 더하기를 하므로, 적혔는지 모르는데 다시 보내면 시트가 부푼다(사용자 절대 원칙: 부풀림 없음).
  //   · 확실히 안 적힘 → 다시: HTTP 오류(스크립트가 안 돌았다) · { ok:false }(적기 전에 실패 — 잠금 · 시트 오류 · 아직 모르는 action) ·
  //     연결 자체가 안 됨(ECONNREFUSED · ENOTFOUND 등 — 요청이 나가지 않았다). 보고 표시를 풀어 서버 확인(sweep)이 다시 보낸다.
  //   · 적혔는지 모름(응답 전에 끊김 · 시간 초과) → 다시 보내지 않고 로그만. 시트 쪽에서 task_id 로 찾아 메울 수 있다.
  // maxTries — 시댄스 30번(45분쯤). HappyWan 은 300번(서버 확인이 처음 20번은 90초마다, 그 뒤 15분마다 → 3일쯤): 새 탭 가지(usage_sec)를
  //   받는 GAS 가 앱보다 늦게 나가도 줄을 잃지 않게. 사용량은 디스크(hw)에 있어 알리바바에 다시 묻지 않는다.
  // opt.retryUncertain — 적혔는지 모를 때(시간 초과 · 응답을 못 읽음)도 다시 보낸다. 받는 쪽이 task_id 로 겹침을 거를 때만(usage_sec).
  // opt.onOk — 적혔다고 확인된 뒤에 할 일(HappyWan 은 그때 디스크에 '보고함' 을 쓴다).
  function sendTrackerRow(taskId: string, row: Record<string, unknown>, maxTries: number, opt: { retryUncertain?: boolean; onOk?: () => void } = {}) {
    const tries = (taskToProject.get(taskId)?.reportTries || 0) + 1;
    const retryLater = (why: string) => {
      console.warn(`[Tracker] 보고 실패(${tries}번째) ${taskId} — ${why}${tries < maxTries ? ' · 서버 확인이 다시 보냄' : ' · 더 보내지 않음'}`);
      if (tries >= maxTries) return;   // 그래도 안 되면 사람이 본다(로그)
      reportedTasks.delete(taskId);
      markTask(taskId, { reported: false, reportTries: tries });
    };
    const ac = new AbortController();
    const reportTimer = setTimeout(() => ac.abort(), 60000);
    fetch(trackerUrl(), {
      method: 'POST',
      signal: ac.signal,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...(trackerAuth() || {}), ...row }),   // ts + proof
    }).then(async r => {
      const text = await r.text().catch(() => '');
      let body: any = null; try { body = JSON.parse(text); } catch { /* GAS 오류 쪽은 HTML 이다 */ }
      if (r.ok && body?.ok === true) {
        // 시트가 이미 받은 줄(task_id 겹침 — usage_sec · usage_mm 만)이라 적지 않았다고 답함. 다시 보내기가 겹침에 걸린 것이라 정상 — 한 줄만 남긴다.
        if (body.duplicate === true) console.log(`[Tracker] 이미 있음(겹침이라 안 적음) ${taskId}`);
        try { opt.onOk?.(); } catch { /* 표시 실패는 보고와 무관 */ }
        return;
      }
      if (!r.ok) return retryLater(`HTTP ${r.status}`);
      if (body?.ok === false) return retryLater(`ok:false ${String(body.error || '').slice(0, 120)}`);
      if (opt.retryUncertain) return retryLater(`응답을 읽지 못함(HTTP ${r.status}) — 받는 쪽이 겹침을 거르므로 다시`);
      console.warn(`[Tracker] 보고 응답을 읽지 못함 ${taskId} (HTTP ${r.status}) — 적혔는지 몰라 다시 보내지 않음`);
    }, (err: any) => {
      const code = err?.cause?.code || err?.code || '';
      if (['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'ENETUNREACH', 'EHOSTUNREACH'].includes(code)) return retryLater(`연결 안 됨(${code})`);
      if (opt.retryUncertain) return retryLater(`응답 전에 끊김(${err?.name === 'AbortError' ? '60초 초과' : code || err?.message}) — 받는 쪽이 겹침을 거르므로 다시`);
      console.warn(`[Tracker] 보고 응답 전에 끊김 ${taskId} (${err?.name === 'AbortError' ? '60초 초과' : code || err?.message}) — 적혔는지 몰라 다시 보내지 않음`);
    }).finally(() => clearTimeout(reportTimer));
  }

  // HappyWan 한 줄(시트의 새 탭 usage_sec — usage_log 와 섞지 않는다: 그 탭은 GAS · 대시보드 · 주간 리포트가 모두 '시댄스 토큰'
  // 으로 읽어, 섞으면 편수 · 남은 영상 수가 부풀고 시댄스 청구액 나누기가 깨진다 — 26.12.08 검수). 금액은 앱이 셈하지 않는다
  // (단가는 시트의 단가 탭에서 GAS 가 — 공개 저장소에 단가를 두지 않는다). 디스크의 hw 로만 보낸다.
  const HW_REPORT_TRIES = 300;
  function reportHappyWan(taskId: string) {
    const t = taskToProject.get(taskId);
    if (PERSONAL || !t?.hw || t.reported || reportedTasks.has(taskId)) return;
    // 이 실행 안에서 겹쳐 보내지 않게(메모리). 디스크의 '보고함' 은 시트가 받았다고 답한 뒤에 쓴다(onOk) — 보내는 중 앱이 꺼져도
    // 다음 실행이 다시 보내고, 시트(usage_sec)가 task_id 로 겹침을 걸러 한 줄만 남긴다(시댄스 토큰 줄은 겹침을 못 걸러 먼저 쓴다).
    reportedTasks.add(taskId);
    sendTrackerRow(taskId, {
      action: 'usage_sec',
      team: teamName(),
      project: t.project || '',
      project_id: t.projectId || '',
      task_id: taskId,
      // MiniMax(26.12.12~)도 같은 탭 · 같은 칸 — provider 로 가른다. 넣은 사진 수(input_image_count)는 MiniMax 만(5장 넘으면 장당 값이 붙는다).
      // Kling(26.12.15~)은 시트 탭 usage_kl — 소리(sound) 칸이 더 있다(트래커_보고_규격.md 3-2-1). HDR(dynamic_range)은 26.12.18~ HappyWan Prime 4K 로 다시 보낸다(아래).
      // Muse Video 2(26.12.25~)는 provider 'meta' — 만든 초와 넣은 영상의 초로 값이 정해져 더 싣는 칸이 없다(트래커가 받을 준비가 된 뒤 배포).
      // FLUX(26.12.25~)는 시트 탭 usage_bfl(제안 — 트래커가 받을 준비가 된 뒤 배포) — 레퍼런스 개수(ref_count, 단가가 갈린다)와 정산 크레딧(credits — BFL 이 준 값 그대로) 칸이 더 있다.
      provider: t.provider === 'minimax' ? 'minimax' : t.provider === 'kling' ? 'kling' : t.provider === 'bfl' ? 'bfl' : t.provider === 'meta' ? 'meta' : 'alibaba',
      model: t.hw.model,
      resolution: t.hw.resolution,
      ratio: t.hw.ratio,
      input_video_sec: t.hw.inSec,
      output_video_sec: t.hw.outSec,
      ...(t.provider === 'minimax' && t.hw.images !== undefined ? { input_image_count: t.hw.images } : {}),
      ...(t.provider === 'kling' ? { sound: t.hw.sound || 'off' } : {}),
      ...(t.provider === 'bfl' ? { ref_count: t.hw.refs || 0, ...(t.hw.credits !== undefined ? { credits: t.hw.credits } : {}) } : {}),
      // 26.12.18~ (덧붙임만 — 있던 칸은 그대로) HappyWan 은 dynamic_range(sdr · hdr — 조회 답에 없으면 보낸 값), 짝으로 보낸 것은 pair_id.
      ...(t.provider === 'happywan' ? { dynamic_range: t.hw.dr || (t.hdr ? 'hdr' : 'sdr') } : {}),
      ...(t.pair ? { pair_id: t.pair } : {}),
      source: 'app',
      // 끝난 시각으로 적는다(알리바바 end_time) — 늦게 보내도 그날 · 그 주에 들어가게. 모르면 지금.
      timestamp: t.hw.endAt > 0 ? t.hw.endAt : Date.now(),
    }, HW_REPORT_TRIES, { retryUncertain: true, onOk: () => markTask(taskId, { reported: true }) });
  }

  function handleTaskStatus(taskId: string, data: any, via: 'client' | 'sweep' = 'client') {
    // HappyWan · MiniMax(26.12.12~) — 처음 성공을 본 순간 사용량(초)을 디스크에 남기고 보고(위 reportHappyWan — usage_sec). 아래 토큰 보고는 시댄스만.
    const isHw = taskToProject.get(taskId)?.provider === 'happywan' || taskToProject.get(taskId)?.provider === 'minimax' || taskToProject.get(taskId)?.provider === 'kling' || taskToProject.get(taskId)?.provider === 'bfl' || taskToProject.get(taskId)?.provider === 'meta';
    // FLUX — 끝났는데 결과 주소가 비어 온 것(no_url)도 값은 청구됐다. 하루를 기다려도 주소가 안 와 닫을 때(expired) 적는다 — 먼저 적으면 서버 확인이
    // '보고 끝' 으로 보고 더 묻지 않아, 화면이 꺼진 사이 주소가 나와도 보관하지 못한다(12/25 검수).
    if (!PERSONAL && isHw && (data?.status === 'succeeded' || (data?.no_url && data?.hw && data?.status === 'expired')) && !reportedTasks.has(taskId)) {
      if (!taskToProject.get(taskId)?.hw && data?.hw) markTask(taskId, { hw: data.hw });
      reportHappyWan(taskId);
    }
    // Fire-and-forget report to the credit tracker. Only fires once per task
    // (reportedTasks dedupes), only on success with valid usage data, and any
    // failure here is swallowed so the polling response to the frontend is
    // never delayed or corrupted.
    if (!PERSONAL && !isHw && data?.status === 'succeeded' && data?.usage?.total_tokens && !reportedTasks.has(taskId)) {
      reportedTasks.add(taskId);
      markTask(taskId, { reported: true });   // 디스크에 — 다시 켜도 두 번 보고하지 않게
      sendTrackerRow(taskId, {
        team: teamName(),
        project: taskToProject.get(taskId)?.project || '', // billing project (may be '')
        // 트래커가 이 id 로 프로젝트를 찾아 '지금 이름' 으로 적는다. 이름이 그 사이 바뀌었어도
        // 기록이 한 프로젝트로 모인다. 없으면('') 트래커가 project(이름)로 찾는다.
        project_id: taskToProject.get(taskId)?.projectId || '',
        task_id: taskId,
        total_tokens: data.usage.total_tokens,
        completion_tokens: data.usage.completion_tokens,
        // Sent but NOT currently logged: the tracker deliberately drops these to keep
        // usage_log thin (it's past 20k rows and gets fully re-read every 30 min).
        // Costs a few bytes here and means turning resolution breakdown back on is a
        // one-line change in the Apps Script, with no app redeploy. BytePlus echoes
        // both on the succeeded response — verified 2026-07-27.
        resolution: data.resolution || '',
        model: data.model || '',
        ...(taskToProject.get(taskId)?.pair ? { pair_id: taskToProject.get(taskId)!.pair } : {}),   // 26.12.18~ 짝으로 보낸 것
        source: 'app',
        // 서버 확인(sweep)이 늦게 찾은 작업은 끝난 시각으로 — 지금 시각으로 적으면 다른 날 · 다른 주로 들어간다.
        timestamp: via === 'sweep' && Number(data.updated_at) > 0 ? Number(data.updated_at) * 1000 : Date.now(),
      }, 30);
    }

    // 성공 → NCP 보관 예약. 폴더 이름이 '보낼 때의 프로젝트' 라 taskToProject 에서 읽는다(26.10.2001~ 매핑은 지우지 않는다).
    // 큐잉만 하고 즉시 넘어간다 — 폴링 응답은 8초 안에 끝나야 한다.
    if (data?.status === 'succeeded' && data?.content?.video_url) {
      const srcUrl = String(data.content.video_url);
      // 확장자는 URL 에서 뽑는다. 2.5 는 .mov 를 준다. 이 URL 은 24시간 뒤 없어지므로
      // 지금 결정해 두지 않으면 나중에는 확정할 방법이 없다.
      const ext = (srcUrl.split('?')[0].match(/\.(mp4|mov|m4v|webm)$/i) || ['.mp4'])[0].toLowerCase();
      enqueueArchive({
        taskId: taskId,
        // 폴더는 모델이 정한다 — 레인마다 상수를 박아두면 회사가 늘 때 또 갈라진다.
        provider: brandOf(data.model),
        // NCP 폴더는 지금처럼 '보낼 때의 이름' 이다. 이름이 바뀐 뒤 만든 영상은 새 이름 폴더로
        // 간다(옛 영상은 옛 폴더에 그대로, 앱은 메시지에 구워 둔 이름으로 찾는다).
        project: taskToProject.get(taskId)?.project || '',
        // id 가 있으면 폴더가 id 가 된다(ncp.ts / archiveFolder). 없으면 지금처럼 이름 폴더.
        projectId: taskToProject.get(taskId)?.projectId || '',
        ext,
        model: typeof data.model === 'string' ? data.model : '',
        sourceUrl: srcUrl,
      });
    }

    // Terminal status → clean up R2 inputs we tracked at submit time.
    // Idempotent: the Map entry is deleted on first hit so repeated polling
    // (the 10s interval may see the same terminal status twice before the
    // client stops asking) doesn't fire duplicate DeleteObjects.
    if (data?.status === 'succeeded' || data?.status === 'failed' || data?.status === 'expired') {
      scheduleR2Delete(taskId);
    }
    // 끝났는데 보고할 것이 없다(실패 · 만료 · 취소 등 — 진행 중 · 성공이 아닌 모든 상태) → 서버 확인이 더 묻지 않게.
    // 매핑은 지우지 않는다 — 보고 · 끝 표시를 남기고 14일 TTL 이 치운다(TaskProject 주석). 성공인데 usage 가 아직 없으면
    // 아무 표시도 하지 않는다 — 다음 조회(화면 또는 서버 확인)가 보고한다.
    const st = typeof data?.status === 'string' ? data.status : '';
    // 보고할 값(hw)이 있는데 트래커가 아직 못 받은 것은 닫지 않는다 — 닫으면 서버 확인이 다시 보내지 않아 시트 줄을 잃는다(FLUX no_url 만료).
    const tp = taskToProject.get(taskId);
    if (st && st !== 'succeeded' && st !== 'queued' && st !== 'running' && !tp?.done && !(tp?.hw && !tp.reported)) markTask(taskId, { done: true });

  }
  // 화면이 마지막으로 그 작업을 물은 때 — 묻고 있는 작업은 서버가 따로 확인하지 않는다(BytePlus 호출을 두 배로 늘리지 않게).
  const lastClientPoll = new Map<string, number>();

  // BytePlus API — Get Task
  app.get('/api/byteplus/tasks/:id', async (req, res) => {
    try {
      lastClientPoll.set(req.params.id, Date.now());
      const response = await fetch(`${bpTasks()}/${req.params.id}`, {
        headers: { 'Authorization': `Bearer ${apiKey()}` }
      });
      if (response.status === 401) refreshKeys('BytePlus 401').catch(() => {});   // 다음 조회부터 새 키
      const data = await response.json() as any;
      handleTaskStatus(req.params.id, data);
      res.status(response.status).json(data);
    } catch (error: any) {
      res.status(500).json({ error: error.message });
    }
  });

  // ── 서버 확인(26.10.2001~) — 화면이 묻지 않는 작업도 끝까지 챙겨 시트에 남긴다 ──
  // 생성 중에 카드나 프로젝트를 지우면 화면은 그 작업을 더 묻지 않는다 → 성공해도 아무도 보고하지 않아, BytePlus 는 청구했는데
  // 시트에는 없었다. 이제 서버가 90초마다 '보낸 기록은 있는데 보고 · 끝 표시가 없고, 화면이 1분 넘게 묻지 않은' 작업을 직접 묻는다.
  // 같은 함수(handleTaskStatus)를 지나므로 보고는 여전히 한 번 · 보낼 때의 프로젝트로. 화면이 묻는 작업은 건드리지 않는다.
  const SWEEP_EVERY_MS = 90_000;
  const SWEEP_IDLE_MS = 60_000;     // 화면이 이만큼 안 물었으면 서버가 묻는다
  const SWEEP_MIN_AGE_MS = 120_000; // 막 만든 작업은 화면이 곧 묻는다
  let sweeping = false;
  let sweepRound = 0;   // HappyWan 보고 재전송 간격(아래)
  async function sweepTasks() {
    if (sweeping || PERSONAL) return;   // 개인판은 시트에 보고하지 않는다 — 챙길 것이 없다
    sweeping = true;
    sweepRound++;
    // HappyWan 보고 다시 보내기는 한 번 확인에 3건까지, 20번 넘게 실패한 줄은 10번에 한 번(약 15분)만 — GAS 가 모르는 동안(가지 배포 전)
    // PC 마다 90초에 몇십 건씩 몰려 GAS 잠금을 다투면 시댄스 토큰 줄(30번만 다시)이 밀려 잃을 수 있다(26.12.08 검수).
    let hwResendLeft = 3;
    try {
      const now = Date.now();
      for (const [taskId, t] of [...taskToProject]) {
        if (!t.sweep || t.reported || t.done) continue;
        if (now - (taskProjectAt.get(taskId) || 0) < SWEEP_MIN_AGE_MS) continue;
        if (now - (lastClientPoll.get(taskId) || 0) < SWEEP_IDLE_MS) continue;
        // HappyWan(26.12.08~) — 알리바바에 묻는다. 성공 사용량을 이미 디스크에 남겼으면(보고만 아직) 묻지 않고 다시 보낸다 —
        // 알리바바는 작업 기록을 24시간만 두므로 그 뒤엔 물어도 UNKNOWN 이다.
        // MiniMax(26.12.12~) — HappyWan 과 같은 규칙(사용량을 남겼으면 다시 보내기만 · 키가 없으면 다음에). 7일 지난 작업은 'invalid task_id' → mmQuery 가 만료로 닫는다.
        // Kling(26.12.15~) — MiniMax 와 같은 규칙. 결과 보관 30일 — 없는 작업은 klQuery 가 30일 뒤 만료로 닫는다.
        if (t.provider === 'kling') {
          if (t.hw) {
            if (hwResendLeft > 0 && ((t.reportTries || 0) < 20 || sweepRound % 10 === 0)) { hwResendLeft--; reportHappyWan(taskId); }
            continue;
          }
          if (!klReady()) continue;
          try {
            const q = await klQuery(taskId, 8_000);
            if (!q.ok) {
              const s = q.status || 0;
              if (s >= 400 && s < 500 && s !== 401 && s !== 429 && now - (taskProjectAt.get(taskId) || 0) > KL_KEEP_MS) markTask(taskId, { done: true });
              continue;
            }
            if (q.data.status === 'succeeded' && !t.reported) console.log(`[Tracker] 화면이 묻지 않던 Kling 작업 ${taskId} 를 서버가 확인해 보고`);
            handleTaskStatus(taskId, q.data, 'sweep');
          } catch { /* 다음 확인에 */ }
          continue;
        }
        // FLUX(26.12.25~) — MiniMax 와 같은 규칙. 없는 작업은 flQuery 가 하루 뒤 만료로 닫는다.
        if (t.provider === 'bfl') {
          if (t.hw) {
            if (hwResendLeft > 0 && ((t.reportTries || 0) < 20 || sweepRound % 10 === 0)) { hwResendLeft--; reportHappyWan(taskId); }
            continue;
          }
          if (!flReady()) continue;
          try {
            const q = await flQuery(taskId, 8_000);
            if (!q.ok) {
              const s = q.status || 0;
              // 키 · 잔액 · 한도 · 시간 초과는 작업이 없다는 뜻이 아니다 — 고쳐지면 다시 묻는다.
              if (s >= 400 && s < 500 && ![402, 408, 429].includes(s) && !flKeyBad(s, String((q.error as any)?.message || '')) && now - (taskProjectAt.get(taskId) || 0) > FL_KEEP_MS) markTask(taskId, { done: true });
              continue;
            }
            if (q.data.status === 'succeeded' && !t.reported) console.log(`[Tracker] 화면이 묻지 않던 FLUX 작업 ${taskId} 를 서버가 확인해 보고`);
            handleTaskStatus(taskId, q.data, 'sweep');
          } catch { /* 다음 확인에 */ }
          continue;
        }
        // Muse Video 2(26.12.25~) — 같은 규칙. 분당 한도에 걸려 쉬는 동안에는 묻지 않는다(mtQuery 가 429 로 답한다).
        if (t.provider === 'meta') {
          if (t.hw) {
            if (hwResendLeft > 0 && ((t.reportTries || 0) < 20 || sweepRound % 10 === 0)) { hwResendLeft--; reportHappyWan(taskId); }
            continue;
          }
          if (!mtReady()) continue;
          try {
            const q = await mtQuery(taskId, 8_000);
            if (!q.ok) {
              const s = q.status || 0;
              // 키 · 권한 · 잔액 · 한도 · 시간 초과는 작업이 없다는 뜻이 아니다 — 고쳐지면 다시 묻는다.
              if (s >= 400 && s < 500 && ![401, 402, 403, 408, 429].includes(s) && now - (taskProjectAt.get(taskId) || 0) > MT_KEEP_MS) markTask(taskId, { done: true });
              continue;
            }
            if (q.data.status === 'succeeded' && !t.reported) console.log(`[Tracker] 화면이 묻지 않던 Meta 작업 ${taskId} 를 서버가 확인해 보고`);
            handleTaskStatus(taskId, q.data, 'sweep');
          } catch { /* 다음 확인에 */ }
          continue;
        }
        if (t.provider === 'minimax') {
          if (t.hw) {
            if (hwResendLeft > 0 && ((t.reportTries || 0) < 20 || sweepRound % 10 === 0)) { hwResendLeft--; reportHappyWan(taskId); }
            continue;
          }
          if (!mmReady()) continue;
          try {
            const q = await mmQuery(taskId, 8_000);
            if (!q.ok) {
              const s = q.status || 0;
              if (s >= 400 && s < 500 && s !== 401 && s !== 429 && now - (taskProjectAt.get(taskId) || 0) > MM_KEEP_MS) markTask(taskId, { done: true });
              continue;
            }
            if (q.data.status === 'succeeded' && !t.reported) console.log(`[Tracker] 화면이 묻지 않던 MiniMax 작업 ${taskId} 를 서버가 확인해 보고`);
            handleTaskStatus(taskId, q.data, 'sweep');
          } catch { /* 다음 확인에 */ }
          continue;
        }
        if (t.provider === 'happywan') {
          if (t.hw) {
            if (hwResendLeft > 0 && ((t.reportTries || 0) < 20 || sweepRound % 10 === 0)) { hwResendLeft--; reportHappyWan(taskId); }
            continue;
          }
          if (!hwReady()) continue;   // 키가 없으면(아직 안 받음 · 끊김) 다음 확인에
          try {
            // 8초 — 알리바바가 느려도 같은 순서를 기다리는 시댄스 작업 확인이 오래 밀리지 않게.
            const q = await hwQuery(taskId, 8_000);
            if (!q.ok) {
              // 만든 지 24시간이 넘었는데 4xx(401 · 429 빼고) — 알리바바에 더는 없는 작업이다(BytePlus 404 와 같은 뜻). 더 묻지 않는다.
              const s = q.status || 0;
              if (s >= 400 && s < 500 && s !== 401 && s !== 429 && now - (taskProjectAt.get(taskId) || 0) > 24 * 3600_000) markTask(taskId, { done: true });
              continue;
            }
            if (q.data.status === 'succeeded' && !t.reported) console.log(`[Tracker] 화면이 묻지 않던 HappyWan 작업 ${taskId} 를 서버가 확인해 보고`);
            handleTaskStatus(taskId, q.data, 'sweep');
          } catch { /* 다음 확인에 */ }
          continue;
        }
        const ac = new AbortController();
        const timer = setTimeout(() => ac.abort(), 15_000);
        try {
          const r = await fetch(`${bpTasks()}/${taskId}`, { headers: { 'Authorization': `Bearer ${apiKey()}` }, signal: ac.signal });
          if (r.status === 404) { markTask(taskId, { done: true }); continue; }   // BytePlus 에 없는 작업 — 더 묻지 않는다
          if (!r.ok) continue;
          const data = await r.json() as any;
          if (data?.status === 'succeeded' && !t.reported) console.log(`[Tracker] 화면이 묻지 않던 작업 ${taskId} 를 서버가 확인해 보고`);
          handleTaskStatus(taskId, data, 'sweep');
        } catch { /* 다음 확인에 */ } finally { clearTimeout(timer); }
      }
    } finally { sweeping = false; }
  }
  setInterval(() => { void sweepTasks(); }, SWEEP_EVERY_MS);

  // BytePlus API — Cancel/Delete Task
  app.delete('/api/byteplus/tasks/:id', async (req, res) => {
    console.log(`[BytePlus API] Cancelling: ${req.params.id}`);
    try {
      const cancel = () => fetch(`${bpTasks()}/${req.params.id}`, {
        method: 'DELETE',
        headers: { 'Authorization': `Bearer ${apiKey()}` }
      });
      let response = await cancel();
      if (response.status === 401 && await refreshKeys('BytePlus 401')) response = await cancel();
      // Clean up R2 inputs whether or not the upstream cancel succeeded — by the time
      // a user clicks cancel they don't want the bytes lingering, and the 1-day
      // lifecycle rule would catch it anyway.
      scheduleR2Delete(req.params.id);

      if (response.status === 204) return res.status(204).end();
      const data = await response.json();
      res.status(response.status).json(data);
    } catch (error: any) {
      // Still try to clean up R2 even if the cancel call itself blew up
      scheduleR2Delete(req.params.id);
      res.status(500).json({ error: error.message });
    }
  });

  // ── HappyWan(알리바바 Model Studio) 길 (26.12.08~) ─────────────────────────────────────────────────────────────
  // 화면 · 카드 · 폴링 · 보관 · R2 정리 · 시트 보고는 BytePlus 응답 모양(status 소문자 · content.video_url · error{code,message})으로
  // 짜여 있고 중복 과금을 막는 장치도 거기 걸려 있다(26.12.08 검수). 그래서 알리바바 응답을 그 모양으로 바꿔 돌려준다 — 화면은 주소만 다르다.
  // 알리바바: 만들기 POST(X-DashScope-Async) → output.task_id · PENDING. 조회 GET /api/v1/tasks/{id}(같은 계정이면 어느 키로든,
  // 계정 전체 초당 20번). 결과 주소와 작업 기록은 24시간. 동시 한도(계정 5개)를 넘으면 거절하지 않고 PENDING 으로 줄 세운다.
  // 실패한 작업은 과금 없음(문서). 다시 보내면 다시 과금 — 만들기는 fetchUnlessSent(보내던 중 끊기면 다시 안 보냄)로만.
  const HW_STATUS: Record<string, string> = { PENDING: 'queued', RUNNING: 'running', SUCCEEDED: 'succeeded', FAILED: 'failed', CANCELED: 'failed', UNKNOWN: 'expired' };
  // 알리바바 시각('YYYY-MM-DD HH:mm:ss.SSS')은 중국 시각(UTC+8)이다 — 12/8 실측(submit 11:34 = 한국 12:34).
  const hwTimeMs = (s: unknown): number => {
    const m = /^(\d{4})-(\d\d)-(\d\d)[ T](\d\d):(\d\d):(\d\d)(?:\.(\d{1,3}))?$/.exec(String(s || '').trim());
    return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4] - 8, +m[5], +m[6], Number((m[7] || '0').padEnd(3, '0'))) : 0;
  };
  // sentHdr(26.12.18~): 보낼 때 dynamic_range 'hdr' 로 보냈는지(taskToProject.hdr) — 조회 답의 usage 에 dynamic_range 가 없을 때 그것으로.
  function hwNormalize(j: any, fallbackModel: string, sentHdr = false): any {
    const o = j?.output || {};
    const raw = String(o.task_status || '').toUpperCase();
    // 모르는 상태는 '진행 중' 으로 — 끝난 것으로 잘못 닫으면 과금된 영상을 버린다. 끝나면 다음 조회가 알맞은 상태를 받는다.
    const status = HW_STATUS[raw] || 'running';
    const u = j?.usage || {};
    const sr = Number(u.SR) || 0;
    const model = typeof j?.model === 'string' && j.model ? j.model : fallbackModel;
    const end = hwTimeMs(o.end_time), submit = hwTimeMs(o.submit_time);
    const out: any = { id: String(o.task_id || ''), model, status, provider: 'happywan', raw_status: raw };
    if (o.video_url) out.content = { video_url: String(o.video_url), ...(o.last_frame_url ? { last_frame_url: String(o.last_frame_url) } : {}) };
    if (status === 'failed' || status === 'expired') {
      out.error = raw === 'CANCELED' ? { code: 'Canceled', message: '작업이 취소됐어요(과금 없음).' }
        : raw === 'UNKNOWN' ? { code: 'TaskNotFound', message: '알리바바에서 이 작업을 더는 찾을 수 없어요(24시간이 지났거나 없는 작업). 과금 여부는 청구서로 확인해야 해요.' }
        : { code: String(o.code || 'Failed'), message: String(o.message || '생성에 실패했어요(과금 없음).') };
      // 알리바바는 실패 · 취소를 과금하지 않는다(문서). 카드가 '과금 없음' 을 보이게 실어 준다 — UNKNOWN 은 모르니 싣지 않는다.
      if (raw === 'FAILED' || raw === 'CANCELED') out.charged = 'none';
      if (raw === 'CANCELED') out.canceled = 'task';
    }
    // 4K(26.12.18~ happywan-prime) — usage.SR 은 2160(문서). 카드 · 시트는 앱의 이름 '4k' 로(시댄스 · Kling 4k 와 같게 — '2160p' 로 두면 정산이 따로 안다).
    // 시트에는 HDR 이면 '4k-hdr' — usage_sec 는 칸이 8개뿐이고 4K HDR 은 값이 달라(출력 초당) 해상도 글자로 가른다(시트는 받은 글자를 소문자로 적기만 한다 · v79).
    const drRaw = String(u.dynamic_range || '').toLowerCase();
    const hdr = drRaw ? drRaw === 'hdr' : sentHdr;
    const resName = sr >= 2160 ? '4k' : sr ? `${sr}p` : '';
    if (resName) out.resolution = resName;
    if (end) out.updated_at = Math.floor(end / 1000);
    if (submit) out.created_at = Math.floor(submit / 1000);
    out.usage = { duration: Number(u.duration) || 0, input_video_duration: Number(u.input_video_duration) || 0,
      output_video_duration: Number(u.output_video_duration) || 0, fps: Number(u.fps) || 0, SR: sr, ratio: String(u.ratio || ''), ...(u.dynamic_range ? { dynamic_range: String(u.dynamic_range).toLowerCase() } : {}) };
    // 성공인데 사용량(나온 영상 초)이 아직 없으면 hw 를 싣지 않는다 — 0초 줄이 시트에 영구히 남지 않게. 다음 조회(서버 확인)가 다시 본다
    // (handleTaskStatus 는 성공을 '끝' 으로 표시하지 않아 보고할 때까지 묻는다). 시댄스가 total_tokens 없으면 미루는 것과 같다.
    const outSec = Number(u.output_video_duration ?? u.duration) || 0;
    if (status === 'succeeded' && outSec > 0) {
      out.hw = { model, resolution: resName === '4k' && hdr ? '4k-hdr' : resName, ratio: String(u.ratio || ''),
        inSec: Number(u.input_video_duration) || 0, outSec, endAt: end, dr: drRaw || (hdr ? 'hdr' : 'sdr') } as HwUsage;
    }
    return out;
  }
  type HwQ = { ok: boolean; data?: any; status?: number; error?: { code: string; message: string } };
  let hwRefreshAt = 0;
  // 진행 중인 작업 조회를 15초 기억한다 — 화면은 진행 중인 카드를 10초마다 다 묻는데, 알리바바 조회는 계정 전체 초당 20번이라
  // 대기열(PENDING) 카드가 많은 PC 하나로도 넘칠 수 있다(26.12.08 검수). 끝난 상태는 기억하지 않는다.
  const hwSeen = new Map<string, { at: number; data: any }>();   // 이 저장소는 strict 가 꺼져 있어 유니온이 좁혀지지 않는다 — 평평한 모양
  async function hwQuery(taskId: string, timeoutMs: number): Promise<HwQ> {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeoutMs);
    try {
      const r = await fetch(`${hwBase()}/api/v1/tasks/${encodeURIComponent(taskId)}`, { headers: { Authorization: `Bearer ${hwKey()}` }, signal: ac.signal });
      // 401 — 키가 바뀌었을 수 있다. 다시 받기는 10분에 한 번만: 게이트웨이 다시 받기는 2분에 한 번이라 BytePlus · R2 와 같이 쓴다 —
      // 키가 계속 틀린 HappyWan 카드가 10초마다 그 창을 차지하면 BytePlus 키를 바꾼 직후의 자동 복구가 막힌다(26.12.08 검수).
      if (r.status === 401 && Date.now() - hwRefreshAt > 10 * 60_000) { hwRefreshAt = Date.now(); refreshKeys('HappyWan 401').catch(() => {}); }
      const j: any = await r.json().catch(() => null);
      if (!r.ok || !j?.output) return { ok: false, status: r.status || 502, error: { code: String(j?.code || `http_${r.status}`), message: String(j?.message || '') } };
      const data = hwNormalize(j, taskToProject.get(taskId)?.model || '', taskToProject.get(taskId)?.hdr === true);
      // UNKNOWN 은 '24시간 지남 · 없는 작업' 인데, 만든 지 23시간이 안 됐으면 다른 까닭(키 · 워크스페이스가 바뀜 등)이다 — 닫으면 과금된 영상 ·
      // 보고를 잃고 R2 를 일찍 지운다. 진행 중으로 두고 계속 묻는다(23시간이 지나면 그때 만료로). 만든 때를 모르면(옛 기록) 만료로.
      const madeAt = taskProjectAt.get(taskId) || 0;
      if (data.raw_status === 'UNKNOWN' && madeAt && Date.now() - madeAt < 23 * 3600_000) {
        data.status = 'running'; delete data.error;
      }
      return { ok: true, data };
    } catch (e: any) {
      return { ok: false, status: 502, error: { code: 'network', message: e?.name === 'AbortError' ? '알리바바가 제때 답하지 않았어요' : String(e?.message || e) } };
    } finally { clearTimeout(timer); }
  }
  const HW_MODEL_RE = /^happywan(-prime)?$/;
  const HW_TASK_RE = /^[A-Za-z0-9-]{8,64}$/;

  app.post('/api/happywan/tasks', async (req, res) => {
    const psIn = findPowerShellObject(req.body);
    if (psIn) return res.status(400).json({ error: { message: `${psIn} 칸이 PowerShell 객체입니다 — 글자로 보내 주세요. ${POWERSHELL_HINT}`, code: 'powershell_object' }, charged: 'none' });
    const { project: billingProject, project_id: rawProjectId, ...body } = (req.body && typeof req.body === 'object') ? req.body : {} as any;
    const billingProjectId = typeof rawProjectId === 'string' ? rawProjectId.trim() : '';
    const model = String(body?.model || '');
    if (!HW_MODEL_RE.test(model)) return res.status(400).json({ error: { code: 'bad_model', message: `HappyWan 모델이 아니에요(${model.slice(0, 40)})` }, charged: 'none' });
    // 개인판: Atlas 길을 골랐으면 본인 알리바바 키로 만들지 않는다(그 길의 HappyWan 은 Atlas 키로 — personalRouteRefusal).
    { const rr = personalRouteRefusal('direct'); if (rr) return res.status(rr.status).json({ error: { code: rr.code, message: rr.message }, charged: 'none' }); }
    if (!hwReady()) return res.status(409).json({ error: { code: 'no_happywan_key', message: PERSONAL ? '설정 › 내 키 에서 본인 HappyWan(알리바바 Model Studio) 키를 넣어 주세요.' : '이 팀에는 HappyWan 키가 아직 없어요 — 관리자에게 알려 주세요.' }, charged: 'none' });
    const gate = await billingGate(billingProject, billingProjectId, model, String(body?.parameters?.resolution || '').toLowerCase());
    if (gate) return res.status(gate.status).json({ error: { message: gate.message }, charged: 'none' });
    // 워터마크는 늘 끔(API 기본값도 끔이지만 확실히). 나머지는 화면이 만든 그대로(검사는 화면 · 아래 알리바바가 한다).
    const send = { model, input: body.input || {}, parameters: { ...(body.parameters || {}), watermark: false } };
    // 4K(happywan-prime 만, 26.12.18~ 문서 12/17): 4K 는 mp4 만(mov 아직 안 됨) · dynamic_range 'hdr' 은 4K 에서만. 화면이 맞춰 보내지만 길에서 한 번 더 —
    // 오래된 화면 · 다른 길이 어겨도 알리바바가 받는 모양으로. 4K 가 아니면 dynamic_range 칸을 떼어 예전 요청과 바이트 그대로.
    { const p: any = send.parameters; const is4k = String(p.resolution || '').toUpperCase() === '4K';
      if (is4k) p.output_format = 'mp4';
      if (!is4k || String(p.dynamic_range || '').toLowerCase() !== 'hdr') delete p.dynamic_range; else p.dynamic_range = 'hdr';
      // 4K 전용 비율 UHD · DCI(26.12.18~ 문서): 4K 에서만 · 이미지→영상(첫/끝 프레임) 안 됨 · 편집 · 연장은 adaptive — 어기면 16:9 로(화면이 이미 맞춰 보낸다).
      const frames = Array.isArray((send.input as any)?.media) && (send.input as any).media.some((m: any) => /_frame$/.test(String(m?.type || '')));
      if (['UHD', 'DCI'].includes(String(p.ratio)) && (!is4k || frames || ['edit', 'extend'].includes(String(p.reference_task_type)))) p.ratio = '16:9'; }
    try {
      const create = () => fetchUnlessSent(() => fetch(`${hwBase()}/api/v1/services/aigc/video-generation/video-synthesis`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${hwKey()}`, 'X-DashScope-Async': 'enable' },
        body: JSON.stringify(send),
      }));
      let response = await create();
      // 401 = 키가 틀렸다(게이트웨이에서 바꿈). 만들기는 401 이면 태스크가 안 생기므로 다시 보내도 두 번 만들어지지 않는다.
      if (response.status === 401 && await refreshKeys('HappyWan 401') && hwReady()) response = await create();
      const text = await response.text();
      let j: any = null; try { j = JSON.parse(text); } catch { /* 아래 */ }
      const taskId = typeof j?.output?.task_id === 'string' ? j.output.task_id : '';
      if (!response.ok || !taskId || !HW_TASK_RE.test(taskId)) {
        // 알리바바 오류는 맨 위에 { code, message, request_id } — 4xx 는 생성 전 거절이라 과금 없음. 5xx · 408(시간 초과)은 알리바바가 받은 뒤
        // 넘어졌을 수 있어 모른다(BytePlus 길도 5xx 는 '모름'). 200 인데 작업 번호를 못 읽었어도 모른다.
        const charged = response.ok || response.status >= 500 || response.status === 408 ? 'unknown' : 'none';
        console.warn(`[HappyWan] 만들기 실패 HTTP ${response.status} ${String(j?.code || '')} ${String(j?.message || text).slice(0, 200)}`);
        return res.status(response.ok ? 502 : response.status).json({
          error: { code: String(j?.code || `http_${response.status}`), message: String(j?.message || (response.ok ? '작업 번호를 읽지 못했어요 — 만들어졌는지 몰라요. 다시 만들기 전에 확인해 주세요.' : `HTTP ${response.status}`)) },
          request_id: j?.request_id, charged,
        });
      }
      // R2 정리 — BytePlus 길과 같이 이 작업이 쓰는 R2 파일을 센다(같은 파일을 시댄스 카드와 같이 써도 먼저 끝난 쪽이 지우지 못하게).
      const media = Array.isArray(send.input?.media) ? send.input.media : [];
      const keys = media.map((m: any) => m?.url).filter((u: any) => typeof u === 'string' && isR2Url(u)).map((u: string) => extractR2Key(u)).filter((k: any): k is string => !!k);
      if (keys.length) {
        taskToR2Keys.set(taskId, keys);
        for (const key of keys) r2KeyRefCount.set(key, (r2KeyRefCount.get(key) || 0) + 1);
      }
      // 보낼 때의 과금 프로젝트 · 제공처 · 모델을 바로 디스크에 — 재시작을 넘겨 보고 · 보관 · 서버 확인이 알리바바에 묻게.
      // pair · hdr(26.12.18~) — 시트 보고의 pair_id · dynamic_range 용(알리바바 조회 답에 dynamic_range 가 빠져도 보낸 값으로).
      { const pair = pairOf(req), hdr = (send.parameters as any)?.dynamic_range === 'hdr';
        taskToProject.set(taskId, { project: typeof billingProject === 'string' ? billingProject : '', projectId: billingProjectId, sweep: true, provider: 'happywan', model, ...(pair ? { pair } : {}), ...(hdr ? { hdr: true } : {}) }); }
      taskProjectAt.set(taskId, Date.now());
      saveTaskProjects();
      console.log(`[HappyWan] 만듦 ${taskId} (${model} · ${String(send.parameters?.resolution || '')}${(send.parameters as any)?.dynamic_range === 'hdr' ? ' HDR' : ''} · 프로젝트 "${billingProject || ''}"${keys.length ? ` · R2 ${keys.length}` : ''})`);
      res.json({ id: taskId, status: 'queued', provider: 'happywan', request_id: j?.request_id });
    } catch (error: any) {
      console.error('[HappyWan] 만들기 오류:', error?.message || error);
      const net = error?.message === 'fetch failed' || error?.name === 'TypeError';
      const msg = neverSent(error) ? `알리바바에 연결하지 못했어요(${error?.cause?.code || '연결 실패'}) — 요청이 나가지 않아 과금이 없어요. 인터넷을 확인하고 재생성(✦)하세요.`
        : net ? `알리바바에 보내는 중 연결이 끊겨 답을 받지 못했어요(${error?.cause?.code || '끊김'}) — 요청이 들어갔다면 과금됐을 수 있어요. 다시 만들기 전에 필요한지 확인해 주세요.`
        : String(error?.message || error);
      res.status(500).json({ error: msg, ...(neverSent(error) ? { charged: 'none' } : net ? { charged: 'unknown' } : {}) });
    }
  });

  app.get('/api/happywan/tasks/:id', async (req, res) => {
    const id = String(req.params.id || '');
    if (!HW_TASK_RE.test(id)) return res.status(400).json({ error: { code: 'bad_id', message: 'task id' } });
    // 이 PC 가 BytePlus 로 보낸 작업이면 손대지 않는다 — 알리바바가 모르는 id 라 UNKNOWN 을 주면 그 작업의 R2 · 보고를 잘못 닫는다.
    if (taskToProject.has(id) && taskToProject.get(id)?.provider !== 'happywan') return res.status(409).json({ error: { code: 'wrong_provider', message: '알리바바 작업이 아니에요.' } });
    if (!hwReady()) return res.status(503).json({ error: { code: 'no_happywan_key', message: 'HappyWan 키가 없어 확인하지 못했어요(다음 확인에 다시).' } });
    lastClientPoll.set(id, Date.now());
    const seen = hwSeen.get(id);
    if (seen && Date.now() - seen.at < 15_000) return res.json(seen.data);
    const q = await hwQuery(id, 7000);
    // 조회 실패(429 · 5xx · 끊김)는 화면이 '다음 주기에 다시' 로 읽는다(HTTP 오류). 끝난 것으로 닫지 않는다.
    if (!q.ok) return res.status(q.status >= 400 ? q.status : 502).json({ error: q.error });
    // 처음 성공을 본 순간: 보관 예약 · 시트 보고 · R2 정리를 화면에 알리기 '전에' 한다(검수: 화면이 썸네일을 먼저 올리면 빈 자리
    // 행이 생겨 보관 요청이 무시된다).
    handleTaskStatus(id, q.data);
    const { hw: _hw, ...forClient } = q.data;
    if (forClient.status === 'queued' || forClient.status === 'running') hwSeen.set(id, { at: Date.now(), data: forClient }); else hwSeen.delete(id);
    res.json(forClient);
  });

  // 취소 — 알리바바는 PENDING(대기열)인 작업만 받는다. 이미 생성 중이면 409 로 돌려줘 화면이 '이미 시작됨' 을 알리고 계속 폴링하게
  // 한다(돈 낸 영상을 받고 시트에 남게). 취소가 받아들여졌을 때만 R2 를 정리한다 — 받아들여지지 않았으면 아직 그 파일을 쓸 수 있다.
  app.delete('/api/happywan/tasks/:id', async (req, res) => {
    const id = String(req.params.id || '');
    if (!HW_TASK_RE.test(id)) return res.status(400).json({ error: { code: 'bad_id', message: 'task id' } });
    if (taskToProject.has(id) && taskToProject.get(id)?.provider !== 'happywan') return res.status(409).json({ error: { code: 'wrong_provider', message: '알리바바 작업이 아니에요.' } });
    if (!hwReady()) return res.status(503).json({ error: { code: 'no_happywan_key', message: 'HappyWan 키가 없어 취소하지 못했어요.' } });
    try {
      // 15초 — 오래 매달리면 화면의 취소 버튼이 멈춘 것처럼 보인다. 시간이 넘으면 아래 catch → 화면은 '취소 요청 실패 · 계속 확인'.
      const cancel = () => fetch(`${hwBase()}/api/v1/tasks/${encodeURIComponent(id)}/cancel`, { method: 'POST', headers: { Authorization: `Bearer ${hwKey()}` }, signal: AbortSignal.timeout(15_000) });
      let r = await cancel();
      if (r.status === 401 && await refreshKeys('HappyWan 401')) r = await cancel();
      const j: any = await r.json().catch(() => null);
      if (r.ok && !(j && typeof j === 'object' && j.code)) {
        scheduleR2Delete(id);
        hwSeen.delete(id);
        markTask(id, { done: true });
        console.log(`[HappyWan] 취소함 ${id}`);
        return res.status(204).end();
      }
      const q = await hwQuery(id, 7000);
      const started = q.ok && (q.data.status === 'running' || q.data.status === 'succeeded');
      return res.status(started ? 409 : (r.status >= 400 ? r.status : 502)).json({
        error: { code: started ? 'RunningTaskDeletion' : String(j?.code || `http_${r.status}`), message: String(j?.message || (started ? '이미 생성이 시작됐어요.' : '취소하지 못했어요.')) },
      });
    } catch (e: any) {
      res.status(500).json({ error: { code: 'network', message: String(e?.message || e) } });
    }
  });

  // ── Kling 길 (26.12.15~ — src/lib/kling.ts) ─────────────────────────────────────────────────────────────
  // MiniMax 와 같은 짜임: 화면은 시댄스 보내기 길 그대로(요청 몸통만 klPayload) · 서버는 키를 붙여 넘기고 응답을 BytePlus 모양으로(klNormalize).
  // 만들기 POST /{kind}/{model} → { data:{ id } }. kind 는 화면이 모델 · 모드로 정하고(klKindOf) 서버가 그 모델이 받는 길인지 다시 본다(klKindOk).
  // 만들기는 fetchUnlessSent 로 한 번만 — 보내던 중 끊기면 다시 보내지 않는다(두 번 과금). 대신 우리가 붙인 external_task_id 로 한 번 물어 작업 번호를 되찾는다.
  // 조회는 위 klQuery(진행 중 15초 기억). 취소 API 는 없다(아래 DELETE 가 409 로 답한다). 개인판은 원천 길에서만(personalRouteRefusal).
  const klSeen = new Map<string, { at: number; data: any }>();
  // 보낼 때 고른 값(시트 usage_kl 의 길이 · 소리 · 넣은 영상 초) — 조회 답에 없는 것만.
  const klReqOf = (kind: string, model: string, settings: Record<string, unknown>, inSec: number): KlReq => ({
    res: String(settings.resolution || ''), dur: Number(settings.duration) || 0,
    // 소리 칸을 안 보냈으면 문서 기본 off — '요청에서 뺐으면 기본값을 적어 보낸다'(트래커 규격).
    audio: typeof settings.audio === 'string' ? settings.audio : 'off',
    inSec: Number.isFinite(inSec) && inSec > 0 ? Math.round(inSec * 100) / 100 : 0,
    ...(typeof settings.aspect_ratio === 'string' ? { ratio: settings.aspect_ratio } : kind === 'text-to-video' ? {} : { ratio: 'adaptive' }),
  });
  async function klFindByExternal(extId: string): Promise<string> {
    try {
      const r = await fetch(`${klBase()}/tasks?external_task_ids=${encodeURIComponent(extId)}`, { headers: { Authorization: `Bearer ${klKey()}` }, signal: AbortSignal.timeout(10_000) });
      const j: any = await r.json().catch(() => null);
      const list: any[] = Array.isArray(j?.data) ? j.data : Array.isArray(j?.data?.result) ? j.data.result : [];
      // external_id 가 우리가 붙인 번호와 같은 줄만 — 모양이 달라 못 맞추면 찾지 못한 것으로(남의 작업을 이 카드 · 시트 줄에 붙이지 않는다).
      const t = list.find((x: any) => String(x?.external_id ?? '') === extId);
      const id = t?.id !== undefined && t?.id !== null ? String(t.id) : '';
      return KL_TASK_RE.test(id) ? id : '';
    } catch { return ''; }
  }
  app.post('/api/kling/tasks', async (req, res) => {
    const psIn = findPowerShellObject(req.body);
    if (psIn) return res.status(400).json({ error: { message: `${psIn} 칸이 PowerShell 객체입니다 — 글자로 보내 주세요. ${POWERSHELL_HINT}`, code: 'powershell_object' }, charged: 'none' });
    const { project: billingProject, project_id: rawProjectId, kind: rawKind, kl_in_sec: rawInSec, ...body } = (req.body && typeof req.body === 'object') ? req.body : {} as any;
    const billingProjectId = typeof rawProjectId === 'string' ? rawProjectId.trim() : '';
    const model = String(body?.model || '');
    const kind = String(rawKind || '');
    // 4.0 계열은 아직 안 연 모델(26.12.30~) — 아래 전체 잠금과 같은 답.
    if (klSoonName(model)) return res.status(409).json({ error: { code: 'kling_coming_soon', message: klSoonText(model) }, charged: 'none' });
    if (!KL_MODEL_RE.test(model)) return res.status(400).json({ error: { code: 'bad_model', message: `Kling 모델이 아니에요(${model.slice(0, 40)})` }, charged: 'none' });
    if (!klKindOk(model, kind)) return res.status(400).json({ error: { code: 'bad_kind', message: `${model} 에는 이 길(${kind.slice(0, 30)})이 없어요.` }, charged: 'none' });
    { const rr = personalRouteRefusal('direct'); if (rr) return res.status(rr.status).json({ error: { code: rr.code, message: rr.message }, charged: 'none' }); }
    // 출시 예정 잠금(26.12.17~) — 화면 · 에이전트가 먼저 막지만 마지막 문은 여기다. 키 확인보다 앞(열리기 전엔 키가 있어도 안 나간다).
    if (!klOpen()) return res.status(409).json({ error: { code: 'kling_coming_soon', message: klSoonText(model) }, charged: 'none' });
    if (!klReady()) return res.status(409).json({ error: { code: 'no_kling_key', message: PERSONAL ? '설정 › 내 키 에서 본인 Kling API 키를 넣어 주세요.' : '이 팀에는 Kling 키가 아직 없어요 — 관리자에게 알려 주세요.' }, charged: 'none' });
    const st: Record<string, unknown> = body.settings && typeof body.settings === 'object' ? body.settings : {};
    const gate = await billingGate(billingProject, billingProjectId, model, String(st.resolution || '').toLowerCase());
    if (gate) return res.status(gate.status).json({ error: { message: gate.message }, charged: 'none' });
    // 보내는 칸은 문서에 있는 것만(모르는 칸은 거절될 수 있다) — 화면이 만든 값 그대로(검사는 화면 klPayload · Kling 이 한다).
    const settings: Record<string, unknown> = {};
    for (const k of ['resolution', 'aspect_ratio', 'duration', 'audio', 'multi_shot']) if (st[k] !== undefined) settings[k] = st[k];
    const contents = Array.isArray(body.contents) ? body.contents : [];
    const send: Record<string, unknown> = kind === 'text-to-video' ? { prompt: String(body.prompt || '') } : { contents };
    send.settings = settings;
    // external_task_id — 계정 안에서 하나뿐이어야 한다(문서). 만들기 답이 끊기면 이 값으로 작업을 되찾는다. 워터마크 사본은 만들지 않는다.
    const extId = `fw-${crypto.randomUUID()}`;
    send.options = { external_task_id: extId, watermark_info: { enabled: false } };
    const text = JSON.stringify(send);
    if (Buffer.byteLength(text) > 64 * 1024 * 1024) return res.status(413).json({ error: { code: 'too_large', message: '요청이 64MB 를 넘어요.' }, charged: 'none' });
    const inSec = Number(rawInSec);
    // 작업 번호를 받은 뒤 — R2 붙잡기 · 디스크 기록 · 답(만들기 답이 끊겨 되찾은 경우도 같은 길).
    const accept = (taskId: string, requestId?: string, recovered = false) => {
      const keys = contents.map((c: any) => c?.url).filter((u: any) => typeof u === 'string' && isR2Url(u)).map((u: string) => extractR2Key(u)).filter((k: any): k is string => !!k);
      if (keys.length) {
        taskToR2Keys.set(taskId, keys);
        for (const key of keys) r2KeyRefCount.set(key, (r2KeyRefCount.get(key) || 0) + 1);
      }
      { const pair = pairOf(req);
        taskToProject.set(taskId, { project: typeof billingProject === 'string' ? billingProject : '', projectId: billingProjectId, sweep: !PERSONAL, provider: 'kling', model, kl: klReqOf(kind, model, settings, inSec), ...(pair ? { pair } : {}) }); }
      taskProjectAt.set(taskId, Date.now());
      saveTaskProjects();
      console.log(`[Kling] 만듦${recovered ? '(끊긴 답에서 되찾음)' : ''} ${taskId} (${model} · ${kind} · ${String(settings.resolution || '')} · ${settings.duration === undefined ? '자동' : `${String(settings.duration)}초`} · 소리 ${String(settings.audio ?? '-')} · 프로젝트 "${billingProject || ''}"${keys.length ? ` · R2 ${keys.length}` : ''})`);
      res.json({ id: taskId, status: 'queued', provider: 'kling', request_id: requestId });
    };
    try {
      const create = () => fetchUnlessSent(() => fetch(`${klBase()}/${kind}/${model}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${klKey()}` },
        body: text,
      }));
      let response = await create();
      // 401 = 키가 틀렸다(게이트웨이에서 바꿈). 401 이면 작업이 안 생기므로 다시 보내도 두 번 만들어지지 않는다(같은 external_task_id 그대로).
      if (response.status === 401 && await refreshKeys('Kling 401') && klReady()) response = await create();
      const raw = await response.text();
      let j: any = null; try { j = JSON.parse(raw); } catch { /* 아래 */ }
      const idRaw = j?.data?.id;
      const taskId = typeof idRaw === 'string' ? idRaw : typeof idRaw === 'number' ? String(idRaw) : '';
      const e = klErrorOf(j, response.status);
      if (!response.ok || e || !taskId || !KL_TASK_RE.test(taskId)) {
        const charged = klCreateCharged(response.ok && !e ? 200 : (e?.http || response.status), e?.code || '');
        console.warn(`[Kling] 만들기 실패 HTTP ${response.status} ${e?.code || ''} ${String(e?.message || raw).slice(0, 200)}`);
        const stt = response.ok ? 502 : response.status;
        const plain = j ? '' : raw.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 160);
        return res.status(stt).json({
          error: { code: e?.code ? `kl_${e.code}` : `http_${response.status}`, message: String(e?.message || (response.ok ? '작업 번호를 읽지 못했어요 — 만들어졌는지 몰라요. 다시 만들기 전에 확인해 주세요.' : `HTTP ${response.status}${plain ? ` — ${plain}` : ''}`)) },
          request_id: j?.request_id, charged,
        });
      }
      accept(taskId, j?.request_id);
    } catch (error: any) {
      console.error('[Kling] 만들기 오류:', error?.message || error);
      const net = error?.message === 'fetch failed' || error?.name === 'TypeError';
      if (!neverSent(error) && net) {
        // 보냈는데 답을 못 받았다 — 우리가 붙인 external_task_id 로 한 번 물어 본다(돈 안 듦). 찾으면 그 작업으로 이어 간다(과금된 영상을 잃지 않게).
        // Kling 이 작업을 조회에 늦게 보일 수 있고 그 조회도 끊길 수 있다 — 0 · 2 · 4 · 8 · 12초에 물어 본다(모두 약 30초 · 돈 안 듦).
        let found = '';
        for (const wait of [0, 2000, 4000, 8000, 12000]) {
          if (wait) await new Promise((r) => setTimeout(r, wait));
          found = await klFindByExternal(extId);
          if (found) break;
        }
        if (found) return accept(found, undefined, true);
        console.error(`[Kling] 끊긴 만들기를 외부 번호 ${extId} 로 찾지 못함 — 과금됐을 수 있음(Kling 콘솔에서 이 번호로 찾기)`);
      }
      const msg = neverSent(error) ? `Kling 에 연결하지 못했어요(${error?.cause?.code || '연결 실패'}) — 요청이 나가지 않아 과금이 없어요. 인터넷을 확인하고 재생성(✦)하세요.`
        : net ? `Kling 에 보내는 중 연결이 끊겨 답을 받지 못했어요(${error?.cause?.code || '끊김'}) — 작업도 찾지 못했어요. 요청이 들어갔다면 과금됐을 수 있어요. 다시 만들기 전에 필요한지 확인해 주세요.`
        : String(error?.message || error);
      res.status(500).json({ error: msg, ...(neverSent(error) ? { charged: 'none' } : net ? { charged: 'unknown' } : {}) });
    }
  });

  app.get('/api/kling/tasks/:id', async (req, res) => {
    const id = String(req.params.id || '');
    if (!KL_TASK_RE.test(id)) return res.status(400).json({ error: { code: 'bad_id', message: 'task id' } });
    // 이 PC 가 다른 회사로 보낸 작업이면 손대지 않는다.
    if (taskToProject.has(id) && taskToProject.get(id)?.provider !== 'kling') return res.status(409).json({ error: { code: 'wrong_provider', message: 'Kling 작업이 아니에요.' } });
    if (!klReady()) return res.status(503).json({ error: { code: 'no_kling_key', message: 'Kling 키가 없어 확인하지 못했어요(다음 확인에 다시).' } });
    lastClientPoll.set(id, Date.now());
    const seen = klSeen.get(id);
    if (seen && Date.now() - seen.at < 15_000) return res.json(seen.data);
    const q = await klQuery(id, 7000, typeof req.query.model === 'string' ? req.query.model : '');
    if (!q.ok) return res.status(q.status && q.status >= 400 ? q.status : 502).json({ error: q.error });
    handleTaskStatus(id, q.data);
    const { hw: _hw, no_url: _nu, ...forClient } = q.data;
    if (forClient.status === 'queued' || forClient.status === 'running') klSeen.set(id, { at: Date.now(), data: forClient }); else klSeen.delete(id);
    res.json(forClient);
  });

  // 취소 — Kling 에는 취소 API 가 없다(문서). 카드는 계속 묻고, 끝나면 값이 청구된다 — 화면(store cancelTask)이 이 글을 토스트로 보인다.
  app.delete('/api/kling/tasks/:id', (req, res) => {
    const id = String(req.params.id || '');
    if (!KL_TASK_RE.test(id)) return res.status(400).json({ error: { code: 'bad_id', message: 'task id' } });
    res.status(409).json({ error: { code: 'KlingNoCancel', message: 'Kling 은 만든 작업을 취소할 수 없어요(취소 API 가 없음) — 끝날 때까지 진행되고 값이 청구돼요. 카드는 계속 확인해요.' } });
  });

  // ── FLUX 길 (26.12.25~ — src/lib/flux.ts) ─────────────────────────────────────────────────────────────
  // MiniMax 와 같은 짜임: 화면은 시댄스 보내기 길 그대로(요청 몸통만 flPayload) · 서버는 문서에 있는 칸만 골라(flSendBody) 키를 붙여 넘기고 응답을 BytePlus 모양으로(flNormalize).
  // 만들기 POST /v1/flux-3.1-video → { id, polling_url, cost }. fetchUnlessSent 로 한 번만 — 보내던 중 끊기면 다시 보내지 않는다(같은 요청을 거르는 번호가 없어 두 번 과금된다).
  // 429 는 동시 한도(작업이 안 생김) — 그대로 돌려주면 화면이 줄에 세워 다시 보낸다(send-request busy). 취소 API 는 없다(아래 DELETE 가 409 로 답한다).
  const flSeen = new Map<string, { at: number; data: any }>();
  // 개인판에는 보관함(NCP)이 없다 — 결과 주소가 1시간이면 죽으므로 처음 성공을 본 순간 이 PC 캐시에 한 벌 받아 둔다. 재생 · 받기(/api/media)가 맨 먼저 찾는 자리다(다른 캐시처럼 30일 뒤 정리).
  const keepingLocal = new Set<string>();
  async function keepLocalCopy(taskId: string, url: string): Promise<void> {
    const out = path.join(CACHE_DIR, `${taskId}.mp4`), part = `${out}.part`;
    if (!url || keepingLocal.has(taskId) || fs.existsSync(out)) return;
    keepingLocal.add(taskId);
    try {
      for (let i = 0; i < 3; i++) {
        if (i) await new Promise((r) => setTimeout(r, 3000 * i));
        try {
          const r = await fetch(i ? (await flFreshUrl(taskId, true)) || url : url, { signal: AbortSignal.timeout(10 * 60_000) });
          if (!r.ok || !r.body) { try { await r.body?.cancel(); } catch { /* 버림 */ } throw new Error(`HTTP ${r.status}`); }
          const want = Number(r.headers.get('content-length')) || 0;
          let got = 0;
          const fh = await fs.promises.open(part, 'w');
          const rd = (r.body as any).getReader();
          try { for (;;) { const { done, value } = await rd.read(); if (done) break; await fh.write(value); got += value.length; } } finally { await fh.close(); }
          if (!got || (want && got !== want)) throw new Error(`${got}/${want}B`);
          await fs.promises.rename(part, out);
          console.log(`[FLUX] 이 PC 에 받아 둠 ${taskId} (${(got / 1048576).toFixed(1)}MB)`);
          return;
        } catch (e: any) { console.warn(`[FLUX] 받아 두기 실패 ${taskId}: ${String(e?.message || e).replace(/https?:\/\/\S+/g, '(주소)').slice(0, 160)}`); }
      }
    } finally { keepingLocal.delete(taskId); fs.promises.unlink(part).catch(() => { /* 없음 */ }); }
  }
  app.post('/api/bfl/tasks', async (req, res) => {
    const psIn = findPowerShellObject(req.body);
    if (psIn) return res.status(400).json({ error: { message: `${psIn} 칸이 PowerShell 객체입니다 — 글자로 보내 주세요. ${POWERSHELL_HINT}`, code: 'powershell_object' }, charged: 'none' });
    const { project: billingProject, project_id: rawProjectId, fl_in_sec: rawInSec, ...body } = (req.body && typeof req.body === 'object') ? req.body : {} as any;
    const billingProjectId = typeof rawProjectId === 'string' ? rawProjectId.trim() : '';
    const model = String(body?.model || '');
    if (!FL_MODEL_RE.test(model)) return res.status(400).json({ error: { code: 'bad_model', message: `FLUX 모델이 아니에요(${model.slice(0, 40)})` }, charged: 'none' });
    { const rr = personalRouteRefusal('direct'); if (rr) return res.status(rr.status).json({ error: { code: rr.code, message: rr.message }, charged: 'none' }); }
    if (!flReady()) return res.status(409).json({ error: { code: 'no_bfl_key', message: PERSONAL ? '설정 › 내 키 에서 본인 FLUX(BFL) API 키를 넣어 주세요.' : '이 팀에는 FLUX 키가 아직 없어요 — 관리자에게 알려 주세요.' }, charged: 'none' });
    const made = flSendBody(model, body, Number(rawInSec));
    if (!made.send || !made.req) return res.status(400).json({ error: { code: 'bad_request', message: made.error || 'FLUX 로 보낼 수 없는 요청이에요.' }, charged: 'none' });
    const send = made.send, fl: FlReq = made.req;
    const gate = await billingGate(billingProject, billingProjectId, model, fl.res);
    if (gate) return res.status(gate.status).json({ error: { message: gate.message }, charged: 'none' });
    const text = JSON.stringify(send);
    if (Buffer.byteLength(text) > 64 * 1024 * 1024) return res.status(413).json({ error: { code: 'too_large', message: '요청이 64MB 를 넘어요.' }, charged: 'none' });
    try {
      const create = () => fetchUnlessSent(() => fetch(`${flBase()}${FL_PATH}`, {
        method: 'POST', redirect: 'manual',
        headers: { 'Content-Type': 'application/json', accept: 'application/json', 'x-key': flKey() },
        body: text,
      }));
      let response = await create();
      let raw = await response.text();
      let j: any = null; try { j = JSON.parse(raw); } catch { /* 아래 */ }
      // 키가 틀렸다(401 · 403 · 422 'Invalid API key format') — 게이트웨이에서 바꿨을 수 있다. 작업이 안 생기므로 새 키로 다시 보내도 두 번 만들어지지 않는다.
      if (!response.ok && flKeyBad(response.status, flErrorMessage(j)) && await refreshKeys(`FLUX ${response.status}`) && flReady()) {
        response = await create();
        raw = await response.text();
        j = null; try { j = JSON.parse(raw); } catch { /* 아래 */ }
      }
      const taskId = typeof j?.id === 'string' ? j.id : '';
      if (!response.ok || !FL_TASK_RE.test(taskId)) {
        const said = flErrorMessage(j);
        const charged = flCreateCharged(response.ok || response.status < 400 ? 200 : response.status);
        console.warn(`[FLUX] 만들기 실패 HTTP ${response.status} ${(said || raw).slice(0, 200)}`);
        const plain = j ? '' : raw.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 160);
        return res.status(response.status >= 400 ? response.status : 502).json({
          error: { code: `fl_${response.status}`, message: said || (response.ok ? '작업 번호를 읽지 못했어요 — 만들어졌는지 몰라요. 다시 만들기 전에 확인해 주세요.' : plain || `HTTP ${response.status}`) },
          charged,
        });
      }
      const poll = flPollUrlOk(j?.polling_url, flTestBase()) ? String(j.polling_url) : '';
      if (!poll) console.warn(`[FLUX] 조회 주소를 못 씀(${(() => { try { return new URL(String(j?.polling_url || '')).host; } catch { return '없음'; } })()}) — 기본 조회 주소로 물음`);
      const urls = [send.start_frame, ...(Array.isArray(send.references) ? (send.references as any[]).map(r => r?.url) : [])];
      const keys = urls.filter((u: any): u is string => typeof u === 'string' && isR2Url(u)).map((u) => extractR2Key(u)).filter((k: any): k is string => !!k);
      if (keys.length) {
        taskToR2Keys.set(taskId, keys);
        for (const key of keys) r2KeyRefCount.set(key, (r2KeyRefCount.get(key) || 0) + 1);
      }
      // 보낸 값 · 조회 주소를 답하기 전에 디스크로 — 조회 답에는 해상도 · 길이가 없어 이것이 없으면 시트에 적을 수 없다.
      { const pair = pairOf(req);
        taskToProject.set(taskId, { project: typeof billingProject === 'string' ? billingProject : '', projectId: billingProjectId, sweep: !PERSONAL, provider: 'bfl', model, fl: { ...fl, ...(poll ? { poll } : {}), ...(typeof j?.cost === 'number' && j.cost >= 0 ? { cost: j.cost } : {}) }, ...(pair ? { pair } : {}) }); }
      taskProjectAt.set(taskId, Date.now());
      saveTaskProjects();
      console.log(`[FLUX] 만듦 ${taskId} (${model} · ${fl.res} · ${fl.dur}초 · 레퍼런스 ${fl.refs} · 접수 크레딧 ${j?.cost ?? '-'} · 프로젝트 "${billingProject || ''}"${keys.length ? ` · R2 ${keys.length}` : ''})`);
      res.json({ id: taskId, status: 'queued', provider: 'bfl' });
    } catch (error: any) {
      console.error('[FLUX] 만들기 오류:', error?.message || error);
      const net = error?.message === 'fetch failed' || error?.name === 'TypeError';
      const msg = neverSent(error) ? `FLUX 에 연결하지 못했어요(${error?.cause?.code || '연결 실패'}) — 요청이 나가지 않아 과금이 없어요. 인터넷을 확인하고 재생성(✦)하세요.`
        : net ? `FLUX 에 보내는 중 연결이 끊겨 답을 받지 못했어요(${error?.cause?.code || '끊김'}) — 요청이 들어갔다면 과금됐을 수 있어요. 다시 만들기 전에 필요한지 확인해 주세요.`
        : String(error?.message || error);
      res.status(500).json({ error: msg, ...(neverSent(error) ? { charged: 'none' } : { charged: 'unknown' }) });
    }
  });

  app.get('/api/bfl/tasks/:id', async (req, res) => {
    const id = String(req.params.id || '');
    if (!FL_TASK_RE.test(id)) return res.status(400).json({ error: { code: 'bad_id', message: 'task id' } });
    // 이 PC 가 다른 회사로 보낸 작업이면 손대지 않는다.
    if (taskToProject.has(id) && taskToProject.get(id)?.provider !== 'bfl') return res.status(409).json({ error: { code: 'wrong_provider', message: 'FLUX 작업이 아니에요.' } });
    if (!flReady()) return res.status(503).json({ error: { code: 'no_bfl_key', message: 'FLUX 키가 없어 확인하지 못했어요(다음 확인에 다시).' } });
    lastClientPoll.set(id, Date.now());
    const seen = flSeen.get(id);
    if (seen && Date.now() - seen.at < 15_000) return res.json(seen.data);
    const q = await flQuery(id, 7000, typeof req.query.model === 'string' ? req.query.model : '');
    if (!q.ok) return res.status(q.status && q.status >= 400 ? q.status : 502).json({ error: q.error });
    // BFL 에서는 사라졌지만 서버가 먼저 받아 둔(또는 받고 있는) 영상 — 화면이 묻지 않던 사이 끝난 것. 실패로 닫지 않고 그 영상으로 끝낸다.
    if (q.data.raw_status === 'lost' && (PERSONAL ? fs.existsSync(path.join(CACHE_DIR, `${id}.mp4`)) : ['archived', 'running', 'queued'].includes(archiveState(id)))) {
      flSeen.delete(id);
      return res.json({ id, model: q.data.model, status: 'succeeded', provider: 'bfl', content: { video_url: `/api/media/${encodeURIComponent(id)}` } });
    }
    handleTaskStatus(id, q.data);
    const { hw: _hw, no_url: _nu, ...forClient } = q.data;
    if (PERSONAL && forClient.status === 'succeeded') void keepLocalCopy(id, String(forClient.content?.video_url || ''));
    if (forClient.status === 'queued' || forClient.status === 'running') flSeen.set(id, { at: Date.now(), data: forClient }); else flSeen.delete(id);
    res.json(forClient);
  });

  // 취소 — BFL 에는 취소 API 가 없다(OpenAPI 전체 경로 확인). 카드는 계속 묻고, 끝나면 값이 청구된다 — 화면(store cancelTask)이 이 글을 토스트로 보인다.
  app.delete('/api/bfl/tasks/:id', (req, res) => {
    const id = String(req.params.id || '');
    if (!FL_TASK_RE.test(id)) return res.status(400).json({ error: { code: 'bad_id', message: 'task id' } });
    res.status(409).json({ error: { code: 'FluxNoCancel', message: 'FLUX 는 만든 작업을 취소할 수 없어요(취소 API 가 없음) — 끝날 때까지 진행되고 값이 청구돼요. 카드는 계속 확인해요.' } });
  });

  // ── Muse Video 2 길 (26.12.25~ — src/lib/meta.ts) ──────────────────────────────────────────────────────────
  // MiniMax · FLUX 와 같은 짜임: 화면은 시댄스 보내기 길 그대로(요청 몸통만 mtPayload) · 서버는 문서에 있는 칸만 골라(mtSendBody) 키를 붙여 넘기고 응답을 BytePlus 모양으로(mtNormalize).
  // 다른 회사와 다른 점 둘: ① 넣는 영상을 정확한 크기 · 24fps · 회전 없음으로만 받는다 → 보내기 직전에 여기서 맞춘다(mtFitVideo) ② 결과를 받을 때도 키가 필요하다(위 srcFetch).
  // 만들기 POST /v1/videos → { id, status, … }. fetchUnlessSent 로 한 번만 — 같은 요청을 거르는 번호가 없어, 보내던 중 끊기면 다시 보내지 않는다(두 번 과금).
  // 429 는 분당 한도(작업이 안 생김) — 그대로 돌려주면 화면이 줄에 세워 다시 보낸다(send-request busy). 취소 API 는 없다.
  const mtSeen = new Map<string, { at: number; data: any }>();
  type MtFit = { url: string; ratio: string; sec: number };
  const MT_FIT_KEEP_MS = 10 * 60_000;
  const mtFits = new Map<string, { p: Promise<MtFit>; timer?: ReturnType<typeof setTimeout> }>();
  /** 사람이 고칠 수 있는 까닭 — 보내기 전이라 과금이 없다. */
  class MtRefuse extends Error {}
  // 맞춘 영상을 잠깐 기억한다 — ×N 카드 · 줄에서 다시 보내기가 같은 영상을 또 맞추지 않게. 마지막으로 쓴 때부터 10분, 그동안 R2 파일도 붙잡는다(holdR2).
  function mtTouchFit(k: string) {
    const f = mtFits.get(k);
    if (!f) return;
    if (f.timer) clearTimeout(f.timer);
    f.timer = setTimeout(() => { mtFits.delete(k); releaseR2(`mtfit:${k}`, true); }, MT_FIT_KEEP_MS);
    f.timer.unref?.();
  }
  type MtSource = { url: string; key: string; file: string; temp: boolean; info: NonNullable<Awaited<ReturnType<typeof probeFit>>>; ratio: string };
  /** 넣은 영상 하나를 열어 본다. 방금 이 앱이 올린 것이면 이 PC 의 파일로, 아니면(다시 켠 뒤 등) R2 에서 받아서. */
  async function mtOpenVideo(url: string, n: number): Promise<MtSource> {
    const key = isR2Url(url) ? extractR2Key(url) : null;
    if (!key) throw new MtRefuse(`영상 ${n}: 주소로 넣은 영상은 Muse Video 2 규격에 맞출 수 없어요 — 파일로 다시 넣어 주세요.`);
    let file = r2LocalFile.get(key) || '', temp = false;
    if (!file || !fs.existsSync(file)) {
      file = path.join(os.tmpdir(), `seedance-mtsrc-${crypto.randomBytes(6).toString('hex')}${path.extname(key) || '.mp4'}`);
      temp = true;
      const r = await fetch(url, { signal: AbortSignal.timeout(3 * 60_000) });
      if (!r.ok || !r.body) throw new Error(`레퍼런스 영상을 다시 받지 못했어요(HTTP ${r.status})`);
      try { await pipeline(Readable.fromWeb(r.body as any), fs.createWriteStream(file)); } catch (e) { fs.promises.unlink(file).catch(() => { /* 없음 */ }); throw e; }
    }
    const info = await probeFit(file);
    const ratio = info ? mtRatioFor(info.seenW, info.seenH) : '';
    if (!info || !(info.sec > 0) || !ratio) {
      if (temp) fs.promises.unlink(file).catch(() => { /* 없음 */ });
      if (!info || !(info.sec > 0)) throw new MtRefuse(`영상 ${n}: 파일을 읽지 못했어요 — mp4 · mov 로 다시 저장해 넣어 주세요.`);
      throw new MtRefuse(`영상 ${n}(${Math.round(info.seenW)}×${Math.round(info.seenH)}): ${MT_SHAPE_WHY}. 편집 프로그램에서 비율을 맞춘 뒤 다시 넣어 주세요.`);
    }
    return { url, key, file, temp, info, ratio };
  }
  /** 규격에 이미 맞으면 넣은 파일 그대로(다시 인코딩하지 않음), 아니면 맞춘 사본을 만들어 R2 에. maxSec 은 이 영상이 쓸 수 있는 가장 긴 길이, skip 은 앞에서 버릴 초. */
  function mtFitVideo(v: MtSource, maxSec: number, skip: number): Promise<MtFit> {
    const [w, h] = MT_SIZE[v.ratio];
    const small = (() => { try { return fs.statSync(v.file).size <= MT_IN_MAX_BYTES; } catch { return false; } })();
    if (small && v.info.mp4 && fitsAsIs(v.info, w, h, MT_FPS, maxSec)) return Promise.resolve({ url: v.url, ratio: v.ratio, sec: v.info.sec });
    const k = crypto.createHash('md5').update(`${v.key}|${maxSec.toFixed(3)}|${skip.toFixed(3)}`).digest('hex');
    const known = mtFits.get(k);
    if (known) { mtTouchFit(k); return known.p; }
    const p = (async (): Promise<MtFit> => {
      const out = path.join(os.tmpdir(), `seedance-mtfit-${crypto.randomBytes(6).toString('hex')}.mp4`), t0 = Date.now();
      try {
        const made = await fitVideo(v.file, out, v.info, w, h, MT_FPS, maxSec, skip);
        if (!made || !fitsAsIs(made, w, h, MT_FPS, maxSec + 0.05)) throw new Error('맞춘 영상이 규격과 달라요');
        const buf = await fs.promises.readFile(out);
        if (buf.length > MT_IN_MAX_BYTES) throw new Error(`맞춘 영상이 ${Math.round(buf.length / 1048576)}MB 라 너무 커요`);
        const url = await uploadToR2(buf, `${path.basename(v.key, path.extname(v.key)).slice(0, 24)}-fit.mp4`, { expiresIn: 24 * 60 * 60 });
        holdR2(`mtfit:${k}`, [url]);
        console.log(`[Meta] 영상 맞춤 ${v.info.v.width}x${v.info.v.height} ${v.info.v.fps}fps ${v.info.v.codec} ${v.info.sec}초 → ${w}x${h} ${MT_FPS}fps ${made.sec}초 · ${(buf.length / 1048576).toFixed(1)}MB · ${((Date.now() - t0) / 1000).toFixed(1)}초 걸림`);
        return { url, ratio: v.ratio, sec: made.sec };
      } finally { fs.promises.unlink(out).catch(() => { /* 없음 */ }); }
    })();
    mtFits.set(k, { p });
    p.then(() => mtTouchFit(k), () => mtFits.delete(k));
    return p;
  }
  /** 넣은 영상 전부를 맞춘다(보낸 순서 그대로). 합계가 30초를 살짝 넘는 것(파일 길이는 30.04초처럼 떨어진다)은 가장 긴 것의 끝을 조금 깎는다 —
   *  이어 만들기(follow)는 끝 장면에서 이어지므로 앞을 깎는다. made: 맞춘 사본이 생길 때마다(보내기까지 붙잡아 두라고) 부른다. */
  async function mtFitAll(urls: string[], follow: boolean, made: (url: string) => void): Promise<MtFit[]> {
    const vids: MtSource[] = [];
    try {
      for (let i = 0; i < urls.length; i++) vids.push(await mtOpenVideo(urls[i], i + 1));
      const short = vids.findIndex(v => v.info.sec < MT_IN_MIN_SEC - 0.02);
      if (short >= 0) throw new MtRefuse(`영상 ${short + 1}: 하나에 ${MT_IN_MIN_SEC}초 이상이어야 해요(지금 ${vids[short].info.sec.toFixed(1)}초).`);
      const sum = vids.reduce((a, v) => a + v.info.sec, 0);
      if (sum > MT_IN_SUM_SEC + 0.2) throw new MtRefuse(`넣는 영상은 모두 합쳐 ${MT_IN_SUM_SEC}초까지예요(지금 ${sum.toFixed(1)}초).`);
      const asIs = (v: MtSource) => v.info.mp4 && fitsAsIs(v.info, MT_SIZE[v.ratio][0], MT_SIZE[v.ratio][1], MT_FPS, MT_IN_SUM_SEC);
      // 맞춘 영상은 소리 꼬리 때문에 한 프레임쯤 길어질 수 있다 — 하나라도 맞춰야 하면 여유(0.1초)를 두고 깎는다.
      const over = sum <= MT_IN_SUM_SEC && (vids.every(asIs) || sum <= MT_IN_SUM_SEC - 0.1) ? 0 : sum - (MT_IN_SUM_SEC - 0.1);
      const long = vids.reduce((b, v, i) => (v.info.sec > vids[b].info.sec ? i : b), 0);
      const out: MtFit[] = [];
      for (let i = 0; i < vids.length; i++) {
        const v = vids[i], cut = over > 0 && i === long, max = cut ? Math.floor((v.info.sec - over) * MT_FPS) / MT_FPS : v.info.sec + 0.05;
        const f = await mtFitVideo(v, max, cut && follow ? v.info.sec - max : 0);
        if (f.url !== v.url) made(f.url);
        out.push(f);
      }
      return out;
    } finally { for (const v of vids) if (v.temp) fs.promises.unlink(v.file).catch(() => { /* 없음 */ }); }
  }
  /** 보내기 직전 맞추기 — 메타 직통과 개인판 Atlas 길(27.1.2~)이 같이 쓴다. 못 맞추면 여기서 까닭을 답하고 null(요청이 나가지 않았으니 과금 없음).
   *  맞춘 사본은 이 요청이 끝날 때까지 붙잡는다 — 영상이 여럿이고 줄이 길면 앞의 것이 10분(MT_FIT_KEEP_MS)을 넘겨 보내기 전에 지워질 수 있다. */
  async function mtFitForSend(res: express.Response, videos: string[], follow: boolean): Promise<{ fits: MtFit[]; letGo: () => void } | null> {
    const rid = crypto.randomBytes(6).toString('hex'), held: string[] = [];
    const letGo = () => { for (const h of held.splice(0)) releaseR2(h, true); };
    res.once('close', letGo);
    try { return { fits: await mtFitAll(videos, follow, (u) => { const h = `mtreq:${rid}:${held.length}`; held.push(h); holdR2(h, [u]); }), letGo }; }
    catch (e: any) {
      const mine = e instanceof MtRefuse;
      console.warn(`[Meta] 영상 맞추기 ${mine ? '거절' : '실패'}: ${String(e?.message || e).replace(/https?:\/\/\S+/g, '(주소)').slice(0, 200)}`);
      res.status(mine ? 400 : 500).json({ error: { code: mine ? 'bad_video' : 'fit_failed', message: mine ? e.message : '넣은 영상을 Muse Video 2 규격(720p 크기 · 24fps)으로 맞추지 못했어요 — mp4 로 다시 저장해 넣어 주세요. 보내지 않아 과금이 없어요.' }, charged: 'none' });
      return null;
    }
  }
  app.post('/api/meta/tasks', async (req, res) => {
    const psIn = findPowerShellObject(req.body);
    if (psIn) return res.status(400).json({ error: { message: `${psIn} 칸이 PowerShell 객체입니다 — 글자로 보내 주세요. ${POWERSHELL_HINT}`, code: 'powershell_object' }, charged: 'none' });
    const { project: billingProject, project_id: rawProjectId, ...body } = (req.body && typeof req.body === 'object') ? req.body : {} as any;
    const billingProjectId = typeof rawProjectId === 'string' ? rawProjectId.trim() : '';
    const model = String(body?.model || '');
    if (!MT_MODEL_RE.test(model)) return res.status(400).json({ error: { code: 'bad_model', message: `Muse Video 모델이 아니에요(${model.slice(0, 40)})` }, charged: 'none' });
    { const rr = personalRouteRefusal('direct'); if (rr) return res.status(rr.status).json({ error: { code: rr.code, message: rr.message }, charged: 'none' }); }
    if (!mtReady()) return res.status(409).json({ error: { code: 'no_meta_key', message: PERSONAL ? '설정 › 내 키 에서 본인 Meta API 키를 넣어 주세요.' : '이 팀에는 Meta 키가 아직 없어요 — 관리자에게 알려 주세요.' }, charged: 'none' });
    const made = mtSendBody(model, body);
    if (!made.send) return res.status(400).json({ error: { code: 'bad_request', message: made.error || 'Muse Video 2 로 보낼 수 없는 요청이에요.' }, charged: 'none' });
    const gate = await billingGate(billingProject, billingProjectId, model, '720p');
    if (gate) return res.status(gate.status).json({ error: { message: gate.message }, charged: 'none' });
    // 보내기 전에 넣은 영상을 규격에 맞춘다 — 여기서 멈추면 요청이 나가지 않았으니 과금이 없다.
    const fit = await mtFitForSend(res, made.videos || [], !!made.follow);
    if (!fit) return;
    const { fits, letGo } = fit;
    const fin = mtFinish(made.send, !!made.follow, fits);
    if (!fin.send || !fin.req) return res.status(400).json({ error: { code: 'bad_request', message: fin.error || 'Muse Video 2 로 보낼 수 없는 요청이에요.' }, charged: 'none' });
    const send = fin.send, mt: MtReq = fin.req;
    const text = JSON.stringify(send);
    // 맞추는 동안(몇 초 ~ 몇 분) 창을 새로 고쳤거나 카드를 지웠다 — 받을 카드가 없으니 보내지 않는다(보내면 과금만 된다). 여기부터 만들기 요청까지 await 를 넣지 말 것.
    if (res.destroyed) { letGo(); console.log('[Meta] 영상을 맞추는 사이 화면이 요청을 끊어 보내지 않음(과금 없음)'); return; }
    try {
      const create = () => fetchUnlessSent(() => fetch(`${mtBase()}${MT_PATH}`, {
        method: 'POST', redirect: 'manual',
        headers: { 'Content-Type': 'application/json', accept: 'application/json', Authorization: `Bearer ${mtKey()}` },
        body: text,
      }));
      let response = await create();
      let raw = await response.text();
      let j: any = null; try { j = JSON.parse(raw); } catch { /* 아래 */ }
      // 키가 틀렸다(401) — 게이트웨이에서 바꿨을 수 있다. 작업이 안 생기므로 새 키로 다시 보내도 두 번 만들어지지 않는다.
      if (mtKeyBad(response.status) && await refreshKeys(`Meta ${response.status}`) && mtReady()) {
        response = await create();
        raw = await response.text();
        j = null; try { j = JSON.parse(raw); } catch { /* 아래 */ }
      }
      const taskId = typeof j?.id === 'string' ? j.id : '';
      if (!response.ok || !MT_TASK_RE.test(taskId)) {
        if (response.status === 429) mtHold(response);
        const said = mtErrorMessage(j);
        const http = response.status < 400 ? 200 : response.status, charged = mtCreateCharged(http);
        console.warn(`[Meta] 만들기 실패 HTTP ${response.status} ${(said || raw).replace(/https?:\/\/\S+/g, '(주소)').slice(0, 200)}`);
        const plain = j ? '' : raw.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 160);
        return res.status(response.status >= 400 ? response.status : 502).json({
          // 과금을 모르는 실패(5xx · 번호 없는 2xx)는 메타의 코드 대신 HTTP 번호로 — 카드 글이 처음 보는 코드를 '만들기 전에 거절 — 과금 없음' 으로 읽지 않게.
          error: { code: `mt_${(charged === 'none' && mtErrorCode(j)) || http}`, message: said || (response.ok ? '작업 번호를 읽지 못했어요 — 만들어졌는지 몰라요. 다시 만들기 전에 확인해 주세요.' : plain || `HTTP ${response.status}`) },
          charged,
        });
      }
      // 넣은 원본과 맞춘 사본 모두 이 작업이 끝날 때 지운다(taskToR2Keys).
      const refs = (v: any, k: string): string[] => (Array.isArray(v) ? v.map((r: any) => r?.[k]) : []);
      const urls = [...refs(send.reference_images, 'image_url'), ...refs(send.reference_audios, 'audio_url'), ...(made.videos || []), ...fits.map(f => f.url)];
      const keys = [...new Set(urls.filter((u: any): u is string => typeof u === 'string' && isR2Url(u)).map((u) => extractR2Key(u)).filter((k: any): k is string => !!k))];
      if (keys.length) {
        taskToR2Keys.set(taskId, keys);
        for (const key of keys) r2KeyRefCount.set(key, (r2KeyRefCount.get(key) || 0) + 1);
      }
      // 보낸 값을 답하기 전에 디스크로 — 넣은 영상의 초는 조회 답에 없어 이것이 없으면 시트에 적을 수 없다.
      { const pair = pairOf(req);
        taskToProject.set(taskId, { project: typeof billingProject === 'string' ? billingProject : '', projectId: billingProjectId, sweep: !PERSONAL, provider: 'meta', model, mt, ...(pair ? { pair } : {}) }); }
      taskProjectAt.set(taskId, Date.now());
      saveTaskProjects();
      console.log(`[Meta] 만듦 ${taskId} (${model} · ${mt.ratio} · ${mt.dur}초 · 레퍼런스 ${mt.refs} · 넣은 영상 ${mt.inSec}초 · 프로젝트 "${billingProject || ''}"${keys.length ? ` · R2 ${keys.length}` : ''})`);
      res.json({ id: taskId, status: 'queued', provider: 'meta' });
    } catch (error: any) {
      console.error('[Meta] 만들기 오류:', error?.message || error);
      const net = error?.message === 'fetch failed' || error?.name === 'TypeError';
      const msg = neverSent(error) ? `메타에 연결하지 못했어요(${error?.cause?.code || '연결 실패'}) — 요청이 나가지 않아 과금이 없어요. 인터넷을 확인하고 재생성(✦)하세요.`
        : net ? `메타에 보내는 중 연결이 끊겨 답을 받지 못했어요(${error?.cause?.code || '끊김'}) — 요청이 들어갔다면 과금됐을 수 있어요. 다시 만들기 전에 필요한지 확인해 주세요.`
        : String(error?.message || error);
      res.status(500).json({ error: msg, ...(neverSent(error) ? { charged: 'none' } : { charged: 'unknown' }) });
    }
  });

  app.get('/api/meta/tasks/:id', async (req, res) => {
    const id = String(req.params.id || '');
    if (!MT_TASK_RE.test(id)) return res.status(400).json({ error: { code: 'bad_id', message: 'task id' } });
    // 이 PC 가 다른 회사로 보낸 작업이면 손대지 않는다.
    if (taskToProject.has(id) && taskToProject.get(id)?.provider !== 'meta') return res.status(409).json({ error: { code: 'wrong_provider', message: 'Muse Video 작업이 아니에요.' } });
    if (!mtReady()) return res.status(503).json({ error: { code: 'no_meta_key', message: 'Meta 키가 없어 확인하지 못했어요(다음 확인에 다시).' } });
    lastClientPoll.set(id, Date.now());
    const seen = mtSeen.get(id);
    // 문서 권고 10~20초마다(격리 시험은 짧게). 분당 한도에 걸려 쉬는 동안은 마지막으로 본 상태를 준다.
    if (seen && (Date.now() - seen.at < (mtTestBase() ? 2_000 : 20_000) || Date.now() < mtHoldUntil)) return res.json(seen.data);
    const q = await mtQuery(id, 7000, typeof req.query.model === 'string' ? req.query.model : '');
    if (!q.ok && q.status === 429) return res.json(seen?.data || { id, status: 'running', provider: 'meta', raw_status: 'rate_held' });
    if (!q.ok) return res.status(q.status && q.status >= 400 ? q.status : 502).json({ error: q.error });
    handleTaskStatus(id, q.data);
    const { hw: _hw, ...forClient } = q.data;
    // 메타의 결과 주소는 키가 있어야 열린다 — 화면에는 이 서버의 주소를 준다(재생 · 받기 모두 /api/media).
    if (forClient.content?.video_url) forClient.content = { video_url: `/api/media/${encodeURIComponent(id)}?provider=meta&ext=.mp4` };
    if (forClient.status === 'queued' || forClient.status === 'running') mtSeen.set(id, { at: Date.now(), data: forClient }); else mtSeen.delete(id);
    res.json(forClient);
  });

  // 취소 — 메타에는 취소 API 가 없다. 카드는 계속 묻고, 끝나면 값이 청구된다 — 화면(store cancelTask)이 이 글을 토스트로 보인다.
  app.delete('/api/meta/tasks/:id', (req, res) => {
    const id = String(req.params.id || '');
    if (!MT_TASK_RE.test(id)) return res.status(400).json({ error: { code: 'bad_id', message: 'task id' } });
    res.status(409).json({ error: { code: 'MetaNoCancel', message: 'Muse Video 2 는 만든 작업을 취소할 수 없어요(취소 API 가 없음) — 끝날 때까지 진행되고 값이 청구돼요. 카드는 계속 확인해요.' } });
  });

  // ── MiniMax 길 (26.12.12~ — src/lib/minimax.ts) ─────────────────────────────────────────────────────────────
  // HappyWan 과 같은 짜임: 화면은 시댄스 보내기 길 그대로(요청 몸통만 mmPayload) · 서버는 키를 붙여 넘기고 응답을 BytePlus 모양으로(mmNormalize).
  // 만들기 POST /v2/video_generation → { task_id }. 만들기는 fetchUnlessSent 로 한 번만 — 보내던 중 끊기면 다시 보내지 않는다(두 번 과금).
  // 조회는 위 mmQuery(진행 중 15초 기억 — 분당 300 · 화면은 카드마다 10초). 취소는 queued 만(아래). 개인판은 원천 길에서만(personalRouteRefusal).
  const mmSeen = new Map<string, { at: number; data: any }>();
  app.post('/api/minimax/tasks', async (req, res) => {
    const psIn = findPowerShellObject(req.body);
    if (psIn) return res.status(400).json({ error: { message: `${psIn} 칸이 PowerShell 객체입니다 — 글자로 보내 주세요. ${POWERSHELL_HINT}`, code: 'powershell_object' }, charged: 'none' });
    const { project: billingProject, project_id: rawProjectId, ...body } = (req.body && typeof req.body === 'object') ? req.body : {} as any;
    const billingProjectId = typeof rawProjectId === 'string' ? rawProjectId.trim() : '';
    const model = String(body?.model || '');
    if (!MM_MODEL_RE.test(model)) return res.status(400).json({ error: { code: 'bad_model', message: `MiniMax 모델이 아니에요(${model.slice(0, 40)})` }, charged: 'none' });
    // 개인판: Atlas 길을 골랐으면 본인 MiniMax 키로 만들지 않는다(Atlas 에는 MiniMax 가 없다 — 화면도 목록에서 뺀다).
    { const rr = personalRouteRefusal('direct'); if (rr) return res.status(rr.status).json({ error: { code: rr.code, message: rr.message }, charged: 'none' }); }
    if (!mmReady()) return res.status(409).json({ error: { code: 'no_minimax_key', message: PERSONAL ? '설정 › 내 키 에서 본인 MiniMax API 키를 넣어 주세요.' : '이 팀에는 MiniMax 키가 아직 없어요 — 관리자에게 알려 주세요.' }, charged: 'none' });
    const gate = await billingGate(billingProject, billingProjectId, model, String(body?.resolution || '').toLowerCase());
    if (gate) return res.status(gate.status).json({ error: { message: gate.message }, charged: 'none' });
    // 보내는 칸은 문서에 있는 것만(모르는 칸은 거절될 수 있다) — 화면이 만든 값 그대로(검사는 화면 · MiniMax 가 한다).
    const send: Record<string, unknown> = { model, content: Array.isArray(body.content) ? body.content : [] };
    for (const k of ['resolution', 'duration', 'ratio', 'generate_audio']) if (body[k] !== undefined) send[k] = body[k];
    const text = JSON.stringify(send);
    // 문서: 요청 몸통 64MB 까지. 앱은 R2 주소만 싣으므로 닿을 일이 없지만, 넘으면 보내지 않는다(과금 없음).
    if (Buffer.byteLength(text) > 64 * 1024 * 1024) return res.status(413).json({ error: { code: 'too_large', message: '요청이 64MB 를 넘어요.' }, charged: 'none' });
    try {
      const create = () => fetchUnlessSent(() => fetch(`${mmBase()}/v2/video_generation`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${mmKey()}` },
        body: text,
      }));
      let response = await create();
      // 401 = 키가 틀렸다(게이트웨이에서 바꿈). 만들기는 401 이면 작업이 안 생기므로 다시 보내도 두 번 만들어지지 않는다.
      if (response.status === 401 && await refreshKeys('MiniMax 401') && mmReady()) response = await create();
      const raw = await response.text();
      let j: any = null; try { j = JSON.parse(raw); } catch { /* 아래 */ }
      const taskId = typeof j?.task_id === 'string' ? j.task_id : typeof j?.task_id === 'number' ? String(j.task_id) : (typeof j?.task?.id === 'string' ? j.task.id : '');
      const e = mmErrorOf(j, response.status);
      if (!response.ok || e || !taskId || !MM_TASK_RE.test(taskId)) {
        // 문서의 거절 코드 · 4xx 는 만들기 전 거절이라 과금 없음. 서버 일시 오류 · 5xx · 408 · 200 인데 번호 없음은 모른다(mmCreateCharged).
        const charged = mmCreateCharged(response.ok && !e ? 200 : (e?.http || response.status), e?.code || '');
        console.warn(`[MiniMax] 만들기 실패 HTTP ${response.status} ${e?.code || ''} ${String(e?.message || raw).slice(0, 200)}`);
        const st = response.ok ? (e?.http && e.http >= 400 && e.http <= 599 ? e.http : 502) : response.status;
        // JSON 이 아닌 답(가운데 서버의 502 · 504 HTML 등)은 글만 짧게 — 카드가 원문을 같이 보인다(translate-error mmErrorText 의 http_).
        const plain = j ? '' : raw.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 160);
        return res.status(st).json({
          error: { code: e?.code ? `mm_${e.code}` : `http_${response.status}`, message: String(e?.message || (response.ok ? '작업 번호를 읽지 못했어요 — 만들어졌는지 몰라요. 다시 만들기 전에 확인해 주세요.' : `HTTP ${response.status}${plain ? ` — ${plain}` : ''}`)) },
          request_id: j?.request_id, charged,
        });
      }
      // R2 정리 — BytePlus 길과 같이 이 작업이 쓰는 R2 파일을 센다.
      const keys = (send.content as any[]).map((c: any) => c?.[c?.type]?.url).filter((u: any) => typeof u === 'string' && isR2Url(u)).map((u: string) => extractR2Key(u)).filter((k: any): k is string => !!k);
      if (keys.length) {
        taskToR2Keys.set(taskId, keys);
        for (const key of keys) r2KeyRefCount.set(key, (r2KeyRefCount.get(key) || 0) + 1);
      }
      // 보낼 때의 과금 프로젝트 · 제공처 · 모델을 바로 디스크에 — 재시작을 넘겨 조회 · 보관 · 시트 보고 · 받기(/api/media)가 MiniMax 에 묻게(개인판도 — 시트는 안 보낸다).
      { const pair = pairOf(req);
        taskToProject.set(taskId, { project: typeof billingProject === 'string' ? billingProject : '', projectId: billingProjectId, sweep: !PERSONAL, provider: 'minimax', model, ...(pair ? { pair } : {}) }); }
      taskProjectAt.set(taskId, Date.now());
      saveTaskProjects();
      console.log(`[MiniMax] 만듦 ${taskId} (${model} · ${String(send.resolution || '')} · ${String(send.duration || '')}초 · 프로젝트 "${billingProject || ''}"${keys.length ? ` · R2 ${keys.length}` : ''})`);
      res.json({ id: taskId, status: 'queued', provider: 'minimax', request_id: j?.request_id });
    } catch (error: any) {
      console.error('[MiniMax] 만들기 오류:', error?.message || error);
      const net = error?.message === 'fetch failed' || error?.name === 'TypeError';
      const msg = neverSent(error) ? `MiniMax 에 연결하지 못했어요(${error?.cause?.code || '연결 실패'}) — 요청이 나가지 않아 과금이 없어요. 인터넷을 확인하고 재생성(✦)하세요.`
        : net ? `MiniMax 에 보내는 중 연결이 끊겨 답을 받지 못했어요(${error?.cause?.code || '끊김'}) — 요청이 들어갔다면 과금됐을 수 있어요. 다시 만들기 전에 필요한지 확인해 주세요.`
        : String(error?.message || error);
      res.status(500).json({ error: msg, ...(neverSent(error) ? { charged: 'none' } : net ? { charged: 'unknown' } : {}) });
    }
  });

  app.get('/api/minimax/tasks/:id', async (req, res) => {
    const id = String(req.params.id || '');
    if (!MM_TASK_RE.test(id)) return res.status(400).json({ error: { code: 'bad_id', message: 'task id' } });
    // 이 PC 가 다른 회사로 보낸 작업이면 손대지 않는다 — MiniMax 가 '없음' 이라 답하면 남의 작업 R2 · 보고를 닫는다.
    if (taskToProject.has(id) && taskToProject.get(id)?.provider !== 'minimax') return res.status(409).json({ error: { code: 'wrong_provider', message: 'MiniMax 작업이 아니에요.' } });
    if (!mmReady()) return res.status(503).json({ error: { code: 'no_minimax_key', message: 'MiniMax 키가 없어 확인하지 못했어요(다음 확인에 다시).' } });
    lastClientPoll.set(id, Date.now());
    const seen = mmSeen.get(id);
    if (seen && Date.now() - seen.at < 15_000) return res.json(seen.data);
    const q = await mmQuery(id, 7000);
    // 조회 실패(429 · 5xx · 끊김)는 화면이 '다음 주기에 다시' 로 읽는다(HTTP 오류). 끝난 것으로 닫지 않는다.
    if (!q.ok) return res.status(q.status >= 400 ? q.status : 502).json({ error: q.error });
    // 처음 성공을 본 순간: 보관 예약 · 시트 보고 · R2 정리를 화면에 알리기 '전에' 한다(HappyWan 과 같은 순서).
    handleTaskStatus(id, q.data);
    const { hw: _hw, no_url: _nu, ...forClient } = q.data;
    if (forClient.status === 'queued' || forClient.status === 'running') mmSeen.set(id, { at: Date.now(), data: forClient }); else mmSeen.delete(id);
    res.json(forClient);
  });

  // 취소 — MiniMax 는 queued 만 받는다(무료). running 에 부르면 오류, succeeded · failed 에 부르면 작업 기록을 지운다(문서) — 그래서 먼저 묻고 queued 일 때만 부른다.
  // 생성 중이면 409(카드는 계속 · 이유 토스트) — 돈 낸 영상을 받고 시트에 남게. 취소가 받아들여졌을 때만 R2 를 정리한다.
  app.delete('/api/minimax/tasks/:id', async (req, res) => {
    const id = String(req.params.id || '');
    if (!MM_TASK_RE.test(id)) return res.status(400).json({ error: { code: 'bad_id', message: 'task id' } });
    if (taskToProject.has(id) && taskToProject.get(id)?.provider !== 'minimax') return res.status(409).json({ error: { code: 'wrong_provider', message: 'MiniMax 작업이 아니에요.' } });
    if (!mmReady()) return res.status(503).json({ error: { code: 'no_minimax_key', message: 'MiniMax 키가 없어 취소하지 못했어요.' } });
    const running = { error: { code: 'MiniMaxRunning', message: 'MiniMax 는 생성이 시작된 작업을 취소할 수 없어요 — 끝날 때까지 진행되고 값이 청구돼요. 카드는 계속 확인해요.' } };
    try {
      // 실패 글은 code 'MiniMax…' + 한국어 — 화면(store cancelTask)이 이 글을 그대로 토스트로 보인다.
      const q = await mmQuery(id, 7000);
      if (!q.ok) return res.status(q.status >= 400 ? q.status : 502).json({ error: { code: 'MiniMaxCancelFailed', message: `MiniMax 에 상태를 묻지 못해 취소하지 않았어요 — 작업은 계속 확인해요.${q.error?.code || q.error?.message ? `\n(${q.error?.code || ''}${q.error?.message ? `: ${q.error.message}` : ''})` : ''}` } });
      const st = q.data?.status;
      if (st === 'running') return res.status(409).json(running);
      if (st !== 'queued') return res.status(409).json({ error: { code: 'MiniMaxFinished', message: '이미 끝난 작업이라 취소하지 않았어요(MiniMax 는 끝난 작업을 취소하면 기록을 지워요).' } });
      const r = await fetch(`${mmBase()}/v2/video_generation/${encodeURIComponent(id)}`, { method: 'DELETE', headers: { Authorization: `Bearer ${mmKey()}` }, signal: AbortSignal.timeout(15_000) });
      const j: any = await r.json().catch(() => null);
      const e = mmErrorOf(j, r.status);
      if (r.ok && !e) {
        scheduleR2Delete(id);
        mmSeen.delete(id);
        markTask(id, { done: true });
        console.log(`[MiniMax] 취소함 ${id}`);
        return res.status(204).end();
      }
      // 묻고 부르는 사이 생성이 시작됐다 — MiniMax 가 오류로 답한다. 카드는 계속.
      const q2 = await mmQuery(id, 7000);
      if (q2.ok && (q2.data?.status === 'running' || q2.data?.status === 'succeeded')) return res.status(409).json(running);
      return res.status(r.status >= 400 ? r.status : 502).json({ error: { code: 'MiniMaxCancelFailed', message: `MiniMax 가 취소를 받지 않았어요 — 작업은 계속 확인해요.\n(MiniMax 코드 ${e?.code || `HTTP ${r.status}`}${e?.message ? `: ${e.message}` : ''})` } });
    } catch (e: any) {
      res.status(500).json({ error: { code: 'MiniMaxCancelFailed', message: `MiniMax 에 닿지 않아 취소하지 못했어요 — 작업은 계속 확인해요.\n(${String(e?.message || e).slice(0, 200)})` } });
    }
  });


  // ── Atlas Cloud 길 (개인판 26.12.9~ — src/lib/atlas.ts) ─────────────────────────────────────────────────────────────
  // 개인판 '내 키' 에서 보내는 길을 Atlas Cloud 로 고르면 화면이 Atlas 모양 요청(atlasPayload)을 여기로 보낸다. 서버는 키를 붙여 넘기고,
  // 응답을 BytePlus 모양(status 소문자 · content.video_url · error{code,message})으로 바꿔 준다 — 카드 · 폴링 · 썸네일 · R2 정리가 같은 길이다.
  // 카드의 작업 번호는 'atlas-<예측 id>' — 조회 · 본편이 이 접두어로 Atlas 에 간다(길을 원천으로 바꿔도). 회사판에는 없다(404).
  // Atlas: 만들기 POST /api/v1/model/generateVideo → { code:200, data:{ id } }(문서) 또는 맨 위 예측(모델 페이지) — 둘 다 읽는다.
  //        조회 GET /api/v1/model/prediction/{id}. 실패 · 시간 초과는 청구 없음(/docs/billing/refunds). 취소 API 없음. 결과는 기본 14일.
  //        미디어 길에는 X-RateLimit · Retry-After 가 없다(/docs/en/errors) — 화면이 10초마다 묻는 것 말고는 따로 늘리지 않는다.
  // 만들기는 fetchUnlessSent 로 한 번만 — 보내던 중 끊기면 다시 보내지 않는다(문서: 시간 초과 난 요청이 접수됐을 수 있어 다시 보내면 두 번 청구).
  const atlasSeen = new Map<string, { at: number; data: any }>();   // 진행 중 조회를 8초 기억(화면이 카드마다 10초에 한 번 — 몰릴 때만)
  type AtlasQ = { ok: boolean; status?: number; json?: any; error?: { code: string; message: string } };
  async function atlasQuery(pid: string, timeoutMs: number): Promise<AtlasQ> {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeoutMs);
    try {
      const r = await fetch(`${atlasBase()}/api/v1/model/prediction/${encodeURIComponent(pid)}`, { headers: { Authorization: `Bearer ${atlasKey()}` }, signal: ac.signal });
      const j: any = await r.json().catch(() => null);
      const msg = String(j?.msg || j?.message || (j?.error && typeof j.error === 'object' ? j.error.message : '') || '');
      if (!r.ok) return { ok: false, status: r.status, error: { code: `http_${r.status}`, message: msg } };
      // HTTP 200 인데 몸통의 code 가 오류(4xx · 5xx)면 그 값으로 — 작업 실패는 예측 안(status:failed)에 오므로 여기에 걸리지 않는다.
      const p = atlasPrediction(j);
      if (typeof j?.code === 'number' && j.code >= 400 && typeof p?.status !== 'string') return { ok: false, status: j.code <= 599 ? j.code : 502, error: { code: `atlas_${j.code}`, message: msg } };
      if (typeof p?.status !== 'string') return { ok: false, status: 502, error: { code: 'bad_response', message: 'Atlas 응답 모양이 낯설어요.' } };
      return { ok: true, json: j };
    } catch (e: any) {
      return { ok: false, status: 502, error: { code: 'network', message: e?.name === 'AbortError' ? 'Atlas 가 제때 답하지 않았어요' : String(e?.message || e) } };
    } finally { clearTimeout(timer); }
  }
  // 만들기 오류 — HTTP 코드별 사람 말(문서 /docs/en/errors 표). 4xx 는 만들기 전 거절이라 청구 없음.
  const atlasCreateText = (status: number, raw: string): string => {
    const d = raw ? `\n(Atlas: ${raw.slice(0, 200)})` : '';
    if (status === 401) return `Atlas Cloud 가 키를 받지 않아요(401) — 설정 › 내 키 에서 Atlas 키를 확인해 주세요.${d}`;
    if (status === 402) return `Atlas Cloud 잔액이 부족해요(402) — Atlas 콘솔에서 충전한 뒤 다시 보내 주세요.${d}`;
    if (status === 403) return `이 Atlas 키로는 이 요청을 할 수 없어요(403) — 키 권한을 확인해 주세요.${d}`;
    if (status === 404) return `이 Atlas 계정에서 그 모델을 쓸 수 없어요(404).${d}`;
    if (status === 413) return `요청이 너무 커요(413, 50MB 까지).${d}`;
    if (status === 429) return `Atlas Cloud 에 요청이 몰렸어요(429) — 잠시 뒤 다시 보내 주세요(거절된 요청은 청구되지 않아요).${d}`;
    if (status === 451) return `이 지역에서는 Atlas Cloud 를 쓸 수 없어요(451).${d}`;
    if (status === 400) return `Atlas Cloud 가 요청을 거절했어요(400 — 값이 맞지 않음, 청구 없음).${d}`;
    if (status >= 1000) return `Atlas Cloud 가 요청을 거절했어요(코드 ${status}${status === 1039 ? ' — 콘텐츠 검수' : ''}, 청구 없음).${d}`;
    return `Atlas Cloud 오류(HTTP ${status}).${d}`;
  };

  app.post('/api/atlas/tasks', async (req, res) => {
    if (!PERSONAL) return res.status(404).json({ error: { code: 'not_personal', message: 'Atlas Cloud 길은 개인판에만 있어요.' }, charged: 'none' });
    const psIn = findPowerShellObject(req.body);
    if (psIn) return res.status(400).json({ error: { message: `${psIn} 칸이 PowerShell 객체입니다 — 글자로 보내 주세요. ${POWERSHELL_HINT}`, code: 'powershell_object' }, charged: 'none' });
    const { project: _p, project_id: _pid, ...body } = (req.body && typeof req.body === 'object') ? req.body : {} as any;
    const model = String(body?.model || '');
    if (!atlasModelAllowed(model)) return res.status(400).json({ error: { code: 'bad_model', message: `Atlas 로 보낼 수 없는 모델이에요(${model.slice(0, 60)})` }, charged: 'none' });
    if (!ensurePersonalKeys()) return res.status(503).json({ error: { code: 'keys_pending', message: '저장된 키를 아직 여는 중이에요. 잠시 뒤 다시 보내 주세요.' }, charged: 'none' });
    // 원천 길을 골랐으면 Atlas 키로 만들지 않는다(Atlas 초안의 본편도 — personalRouteRefusal).
    { const rr = personalRouteRefusal('atlas'); if (rr) return res.status(rr.status).json({ error: { code: rr.code, message: rr.message }, charged: 'none' }); }
    if (!atlasKey()) return res.status(409).json({ error: { code: 'no_atlas_key', message: '설정 › 내 키 에서 본인 Atlas Cloud API 키를 넣어 주세요.' }, charged: 'none' });
    const send: any = { ...body, model };
    if (model === ATLAS_DRAFT_COMPLETE) {
      // 본편 — draft_id 는 초안의 예측 id 다(문서). 초안 결과에 draft_id 가 따로 실려 있으면 그것으로(무료 조회 한 번).
      const raw = String(send.draft_id || '');
      if (!ATLAS_PID_RE.test(raw)) return res.status(400).json({ error: { code: 'bad_draft', message: '초안 작업 번호를 읽지 못했어요.' }, charged: 'none' });
      const q = await atlasQuery(raw, 8000);
      const d = q.ok ? atlasPrediction(q.json)?.draft_id : undefined;
      if (typeof d === 'string' && ATLAS_PID_RE.test(d)) send.draft_id = d;
    }
    // Muse Video 2(27.1.2~) — 넣는 영상은 Atlas 도 메타와 같이 정확한 크기 · 24fps 만 받는다. 메타 직통과 같은 맞춤을 거치고, 비율 'auto'(편집)는 맞춘 영상의 비율로 적는다.
    const museSrc: string[] = [];
    if (isAtlasMuse(model)) {
      const list = send.reference_videos, follow = send.aspect_ratio === 'auto';
      if (list !== undefined && (!Array.isArray(list) || list.some((u: unknown) => typeof u !== 'string'))) return res.status(400).json({ error: { code: 'bad_request', message: '레퍼런스 모양이 맞지 않아요.' }, charged: 'none' });
      museSrc.push(...(list || []));
      if (follow && museSrc.length !== 1) return res.status(400).json({ error: { code: 'bad_request', message: '비율을 따를 영상 하나가 있어야 해요.' }, charged: 'none' });
      if (museSrc.length) {
        const fit = await mtFitForSend(res, museSrc, follow);
        if (!fit) return;
        const fin = mtFinish({ duration: send.duration, ratio: send.aspect_ratio, reference_videos: [] }, follow, fit.fits);
        if (!fin.send) return res.status(400).json({ error: { code: 'bad_request', message: fin.error || 'Muse Video 2 로 보낼 수 없는 요청이에요.' }, charged: 'none' });
        send.reference_videos = fit.fits.map(f => f.url);
        send.aspect_ratio = fin.send.ratio;
        // 맞추는 동안 카드를 지웠거나 창을 새로 고쳤다 — 받을 카드가 없으니 보내지 않는다(메타 직통과 같음). 여기부터 만들기 요청까지 await 를 넣지 말 것.
        if (res.destroyed) { fit.letGo(); console.log('[Atlas] 영상을 맞추는 사이 화면이 요청을 끊어 보내지 않음(과금 없음)'); return; }
      }
    }
    try {
      const create = () => fetchUnlessSent(() => fetch(`${atlasBase()}/api/v1/model/generateVideo`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${atlasKey()}` },
        body: JSON.stringify(send),
      }));
      const response = await create();
      const requestId = response.headers.get('x-request-id') || undefined;
      const text = await response.text();
      let j: any = null; try { j = JSON.parse(text); } catch { /* 아래 */ }
      const p = atlasPrediction(j);
      const pid = typeof p?.id === 'string' ? p.id : '';
      // HTTP 200 인데 몸통 code 가 오류인 모양도 받는다(문서: 요청 오류는 { code, msg, request_id }).
      const bodyCode = typeof j?.code === 'number' && j.code !== 200 && j.code !== 0 ? j.code : 0;
      if (!response.ok || bodyCode || !pid || !ATLAS_PID_RE.test(pid)) {
        const status = !response.ok ? response.status : bodyCode || 502;
        // 4xx(408 빼고) · 번호 없는 플랫폼 거절(4자리 code, 예: 1039) = 만들기 전 거절 → 청구 없음. 5xx · 408 · 200 인데 번호를 못 읽음 ·
        // 번호가 실려 왔는데 오류라고 함 = 만들어졌는지 모름.
        const charged = pid && response.ok ? 'unknown'
          : (status >= 400 && status < 500 && status !== 408) || (bodyCode >= 1000 && !pid) ? 'none' : 'unknown';
        const raw = String(j?.msg || j?.message || (j?.error && typeof j.error === 'object' ? j.error.message : j?.error) || (response.ok ? '' : text) || '');
        const message = response.ok && !bodyCode
          ? (pid ? `작업 번호 모양이 낯설어요(${pid.slice(0, 60)}) — 만들어졌을 수 있어요. Atlas 콘솔에서 확인한 뒤 다시 보내 주세요.` : '작업 번호를 읽지 못했어요 — 만들어졌는지 몰라요. Atlas 콘솔에서 확인한 뒤 다시 보내 주세요.')
          : atlasCreateText(status, raw);
        console.warn(`[Atlas] 만들기 실패 HTTP ${response.status} code=${bodyCode || '-'} ${raw.slice(0, 200)} (request ${requestId || '-'})`);
        // 응답 HTTP 는 400~599 만(4자리 code 를 그대로 넘기면 Node 가 던진다)
        const http = !response.ok ? response.status : bodyCode >= 400 && bodyCode <= 599 ? bodyCode : bodyCode ? 400 : 502;
        return res.status(http).json({ error: { code: `atlas_http_${status}`, message }, request_id: requestId, charged });
      }
      const taskId = atlasTaskIdOf(pid);
      // R2 정리 — 이 작업이 쓰는 R2 파일을 센다(BytePlus · HappyWan 길과 같이). Atlas 는 URL 을 받아 자기 서버로 가져간다.
      // 몸통 안의 주소를 칸 이름과 상관없이 모두 센다(12/20 — 개인판 점검). 예전엔 시댄스 · HappyWan 칸 이름만 봐서 MiniMax(Atlas)의
      // end_image · refers[].url 이 빠졌다: 혼자 보내면 지우지 않고 남았고(하루 뒤 버킷 규칙이 지움), 두 모델 같이 보내기면 붙잡기(hold)가
      // 풀리는 60초 뒤 Atlas 가 아직 안 가져간 파일이 지워질 수 있었다.
      const urls: string[] = [];
      const walk = (v: unknown, d = 0): void => {
        if (d > 6) return;
        if (typeof v === 'string') urls.push(v);
        else if (Array.isArray(v)) for (const x of v) walk(x, d + 1);
        else if (v && typeof v === 'object') for (const x of Object.values(v)) walk(x, d + 1);
      };
      walk(send);
      urls.push(...museSrc);   // 맞추기 전 원본도 이 작업이 끝날 때 지운다(Muse)
      const keys = [...new Set(urls.filter(u => isR2Url(u)).map(u => extractR2Key(u)).filter((k): k is string => !!k))];
      if (keys.length) {
        taskToR2Keys.set(taskId, keys);
        for (const key of keys) r2KeyRefCount.set(key, (r2KeyRefCount.get(key) || 0) + 1);
      }
      // 만든 때 · 모델을 디스크에 — 조회가 '끝났는데 결과가 없음' 을 '아직' 과 '만료' 로 가르고, 썸네일이 모델을 안다.
      { const pair = pairOf(req);
        taskToProject.set(taskId, { project: '', projectId: '', provider: 'atlas', model: appModelOfAtlas(model), ...(pair ? { pair } : {}) }); }
      taskProjectAt.set(taskId, Date.now());
      saveTaskProjects();
      console.log(`[Atlas] 만듦 ${taskId} (${model}${send.resolution ? ` · ${send.resolution}` : ''}${send.duration !== undefined ? ` · ${send.duration}s` : ''}${keys.length ? ` · R2 ${keys.length}` : ''}) request ${requestId || '-'}`);
      res.json({ id: taskId, status: 'queued', provider: 'atlas', request_id: requestId });
    } catch (error: any) {
      console.error('[Atlas] 만들기 오류:', error?.message || error);
      const net = error?.message === 'fetch failed' || error?.name === 'TypeError';
      const msg = neverSent(error) ? `Atlas Cloud 에 연결하지 못했어요(${error?.cause?.code || '연결 실패'}) — 요청이 나가지 않아 청구가 없어요. 인터넷을 확인하고 재생성(✦)하세요.`
        : net ? `Atlas Cloud 에 보내는 중 연결이 끊겨 답을 받지 못했어요(${error?.cause?.code || '끊김'}) — 요청이 들어갔다면 청구될 수 있어요. 다시 만들기 전에 Atlas 콘솔에서 확인해 주세요.`
        : String(error?.message || error);
      res.status(500).json({ error: msg, ...(neverSent(error) ? { charged: 'none' } : net ? { charged: 'unknown' } : {}) });
    }
  });

  app.get('/api/atlas/tasks/:id', async (req, res) => {
    if (!PERSONAL) return res.status(404).json({ error: { code: 'not_personal', message: 'Atlas Cloud 길은 개인판에만 있어요.' } });
    const id = String(req.params.id || '');
    const pid = atlasPidOf(id);
    if (!isAtlasTaskId(id) || !ATLAS_PID_RE.test(pid)) return res.status(400).json({ error: { code: 'bad_id', message: 'task id' } });
    if (!ensurePersonalKeys() || !atlasKey()) return res.status(503).json({ error: { code: 'no_atlas_key', message: 'Atlas 키가 없어 확인하지 못했어요(키를 넣으면 이어서 확인해요).' } });
    lastClientPoll.set(id, Date.now());
    const seen = atlasSeen.get(id);
    if (seen && Date.now() - seen.at < 8_000) return res.json(seen.data);
    const madeAt = taskProjectAt.get(id) || 0;
    const q = await atlasQuery(pid, 7000);
    if (!q.ok) {
      // 404 — Atlas 가 이 작업을 모른다(기록 보관이 끝났거나 다른 계정 키). 만든 지 하루가 안 됐으면 키가 바뀌었을 수 있어 닫지 않는다
      // (화면은 HTTP 오류를 '다음에 다시' 로 읽는다). 하루가 넘었으면(또는 언제 만들었는지 모르면) 만료로 닫는다 — 영영 묻지 않게.
      if (q.status === 404 && (!madeAt || Date.now() - madeAt > 24 * 3600_000)) {
        const gone = { id, model: taskToProject.get(id)?.model || '', provider: 'atlas', status: 'expired',
          error: { code: 'TaskNotFound', message: 'Atlas 에서 이 작업을 더는 찾을 수 없어요(보관 기간이 지났거나 다른 계정 키).' } };
        handleTaskStatus(id, gone);
        return res.json(gone);
      }
      return res.status(q.status && q.status >= 400 ? q.status : 502).json({ error: q.error });
    }
    const data = atlasNormalize(q.json, id, taskToProject.get(id)?.model || '', madeAt);
    if (data.status === 'succeeded') { learnAtlasResultHost(data.content?.video_url); learnAtlasResultHost(data.content?.last_frame_url); }
    // 처음 성공을 본 순간 썸네일 예약 · R2 정리를 화면에 알리기 '전에'(HappyWan 길과 같은 순서). 개인판은 시트 보고가 없다.
    handleTaskStatus(id, data);
    if (data.status === 'queued' || data.status === 'running') atlasSeen.set(id, { at: Date.now(), data }); else atlasSeen.delete(id);
    res.json(data);
  });

  // 취소 — Atlas 에는 취소 API 가 없다(문서에서 찾지 못함). 거절하고 이유를 준다 — 화면은 카드를 그대로 두고 계속 확인한다(돈 낸 영상을 받게).
  app.delete('/api/atlas/tasks/:id', (req, res) => {
    if (!PERSONAL) return res.status(404).json({ error: { code: 'not_personal', message: 'Atlas Cloud 길은 개인판에만 있어요.' } });
    res.status(409).json({ error: { code: 'AtlasNoCancel', message: 'Atlas Cloud 는 보낸 작업을 취소하는 기능이 없어요 — 끝까지 만들어지고 요금도 그대로예요. 다 되면 카드에 나와요.' } });
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({ server: { middlewareMode: true }, appType: 'spa' });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (req, res) => res.sendFile(path.join(distPath, 'index.html')));
  }

  // ★ 이 PC 안에서만 연다(26.10.301~). 예전 0.0.0.0 은 같은 망(회사 와이파이 · 사내망)의 누구나 이 PC 의 작업
  //   기록 · 백업 · 어셋 원본 · 생성 영상을 읽고 파일을 쓸 수 있었다. 앱은 같은 PC 에서 localhost 로만 부른다
  //   (창 주소 · 메인 프로세스의 확인 요청 · start.bat/start.command) — 0.0.0.0 도 IPv4 라 localhost 동작은 같다.
  //   바깥 서비스(BytePlus · Gemini · NCP · 트래커)는 이 서버로 들어오지 않는다 — R2 링크 · 나가는 요청뿐.
  app.listen(PORT, '127.0.0.1', () => {
    console.log(`\n  ${PERSONAL ? 'Freewill Seedance Personal' : 'Freewill Seedance 2.0'}`);
    console.log(`  ========================`);
    console.log(`  http://localhost:${PORT}`);
    console.log(`  Press Ctrl+C to stop\n`);
  });
}

startServer();
