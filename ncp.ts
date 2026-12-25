/**
 * NCP Object Storage — 생성 결과물의 장기 보관소.
 *
 * R2 와 역할이 겹치지 않는다. R2 는 입력(참조 이미지·영상·오디오)을 BytePlus 가 가져갈 수
 * 있도록 잠깐 올려두고 태스크가 끝나면 지우는 곳이고, 여기는 완성된 영상을 오래 두는
 * 곳이다. 두 저장소는 서로를 모르고, 서로의 코드도 건드리지 않는다.
 *
 * 왜 필요한가: BytePlus 가 돌려주는 content.video_url 은 약 24시간 뒤 죽는다. 그때까지
 * 복제해 두지 않으면 과거 영상은 재생도 다운로드도 불가능해진다.
 *
 * ── 자격 증명 ──────────────────────────────────────────────────────────────────
 * NCP 키는 PC 에 심지 않는다. PC 는 이미 R2 키를 갖고 있으므로(R2.bat), 그 키로 서명해서
 * seedance-gateway 워커에 요청하면 내려온다(worker/seedance-gateway.js).
 * 메모리에만 들고 있으므로 앱을 끄면 사라지고 다음 실행 때 다시 받는다 — 키 회전이
 * 워커 시크릿 교체 한 번으로 끝나는 이유이자, setx 로 환경변수에 굽지 않는 이유다.
 * (환경변수는 레지스트리에 평문으로 남고, 새로 뜨는 프로세스부터만 적용되어 자동
 *  업데이트로 재시작한 앱이 옛 값을 계속 쓰는 문제가 있다 — 제미나이 키에서 겪은 그것.)
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import crypto from 'crypto';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { makePoster, makePreview, ffmpegPath, previewLooksPlayable } from './transcode';

const GATEWAY_URL = process.env.SEEDANCE_GATEWAY_URL || 'https://seedance-gateway.production-khu.workers.dev';
// 개인판(26.10.2005~)은 NCP 를 쓰지 않는다 — 회사 보관소다. 영상도 PC 에 받지 않고 썸네일 한 장만 남긴다(keepPosterOnly, 26.10.2006~).
// 판은 main.cjs 가 서버를 띄우기 전에 정해 둔다(src/lib/edition.ts).
const PERSONAL = process.env.SEEDANCE_EDITION === 'personal';

export type NcpReady = {
  client: S3Client;
  bucket: string;
  presignExpires: number;
};

// ── 자격 증명 ────────────────────────────────────────────────────────────────
let ready: NcpReady | null = null;
let inFlight: Promise<NcpReady | null> | null = null;
let lastFailAt = 0;
const RETRY_COOLDOWN_MS = 60 * 1000;

// 부팅 게이트가 사용자에게 "무엇이 잘못됐는지"를 말해줄 수 있도록 마지막 실패 이유를
// 남긴다. 그냥 "연결 실패"라고만 하면 R2.bat 을 안 돌린 것인지, 시계가 틀어진 것인지,
// 워커가 죽은 것인지 구분할 수 없어 사용자가 할 수 있는 일이 없다.
let lastError = '게이트웨이에 아직 연결하지 않았습니다.';
export function lastNcpError() { return lastError; }
/** 부팅 게이트의 재시도용. 1분 쿨다운을 무시하고 즉시 다시 시도하게 한다. */
export function resetNcpBackoff() { lastFailAt = 0; }

/**
 * 워커에서 자격 증명을 받아 S3 클라이언트를 만든다. 한 번 성공하면 프로세스가 살아있는
 * 동안 재사용한다. 실패는 던지지 않고 null 을 돌려준다 — NCP 가 죽어도 생성 자체는
 * 계속 돌아가야 하기 때문이다. 실패 직후 1분은 재시도하지 않는다(워커 장애 시
 * 매 폴링마다 두드리는 것을 막는다).
 */
// 26.10.802~ 앱을 켤 때 게이트웨이 묶음에 NCP 자격 증명이 같이 온다(SEEDANCE_NCP_* — electron/gateway.cjs). 있으면 그걸
// 쓰고, 없을 때만(게이트웨이를 못 거친 실행 · 801 이하) 아래처럼 R2 키로 서명해 /ncp/credentials 에 받으러 간다.
// 관리자가 Cloudflare 에서 값을 바꿔 묶음이 바뀌면 다음 호출부터 새 클라이언트로.
let fromBundle: { sig: string; ready: NcpReady } | null = null;
function ncpFromBundle(): NcpReady | null {
  const id = process.env.SEEDANCE_NCP_ACCESS_KEY_ID || '';
  const secret = process.env.SEEDANCE_NCP_SECRET_ACCESS_KEY || '';
  const endpoint = process.env.SEEDANCE_NCP_ENDPOINT || '';
  const bucket = process.env.SEEDANCE_NCP_BUCKET || '';
  if (!id || !secret || !endpoint || !bucket) return null;
  const region = process.env.SEEDANCE_NCP_REGION || 'kr-standard';
  const presignExpires = Number(process.env.SEEDANCE_NCP_PRESIGN_EXPIRES_SECONDS) || 3600;
  const sig = [id, secret, endpoint, bucket, region, presignExpires].join('|');
  if (!fromBundle || fromBundle.sig !== sig) {
    fromBundle = {
      sig,
      ready: {
        client: new S3Client({ region, endpoint, credentials: { accessKeyId: id, secretAccessKey: secret }, forcePathStyle: true }),
        bucket,
        presignExpires,
      },
    };
    console.log(`[NCP] 준비됨(게이트웨이 묶음) — bucket ${bucket}, presign ${presignExpires}s`);
  }
  return fromBundle.ready;
}

export async function ensureNcp(): Promise<NcpReady | null> {
  if (PERSONAL) { lastError = '개인판은 NCP 를 쓰지 않습니다.'; return null; }
  const bundled = ncpFromBundle();
  if (bundled) return bundled;
  if (ready) return ready;
  if (inFlight) return inFlight;
  if (Date.now() - lastFailAt < RETRY_COOLDOWN_MS) return null;

  inFlight = (async () => {
    try {
      const r2Secret = process.env.R2_SECRET_ACCESS_KEY;
      if (!r2Secret) {
        lastError = 'R2_SECRET_ACCESS_KEY 가 없습니다. 게이트웨이 인증에 R2 키를 씁니다.';
        console.warn('[NCP] ' + lastError);
        return null;
      }
      // R2 시크릿 자체는 절대 보내지 않는다. ts 를 재료로 HMAC 만 만들어 보낸다.
      const ts = Date.now();
      const sig = crypto.createHmac('sha256', r2Secret).update(`ncp:${ts}`).digest('hex');

      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(), 15000);
      let res: Response;
      try {
        res = await fetch(`${GATEWAY_URL}/ncp/credentials`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ts, sig, team: process.env.SEEDANCE_TEAM || '' }),
          signal: ac.signal,
        });
      } finally { clearTimeout(timer); }

      const j: any = await res.json().catch(() => ({}));
      if (!res.ok || !j?.ok) {
        // 상태 코드마다 사용자가 할 수 있는 일이 다르다. 그걸 그대로 말해준다.
        lastError =
          res.status === 403 ? 'R2 키가 없거나 다릅니다. F:\\시댄스\\R2.bat 을 실행한 뒤 앱을 완전히 종료하고 다시 켜세요.'
          : res.status === 401 ? `PC 시계가 5분 이상 어긋나 있습니다. 시간을 맞춘 뒤 다시 켜세요. (${j?.error || ''})`
          : res.status === 503 ? '게이트웨이에 NCP 키가 설정되어 있지 않습니다. 관리자에게 알려주세요.'
          : `게이트웨이가 자격 증명을 거부했습니다 (HTTP ${res.status}): ${j?.error || '알 수 없음'}`;
        console.warn('[NCP] ' + lastError);
        return null;
      }

      const client = new S3Client({
        region: j.region || 'kr-standard',
        endpoint: j.endpoint,
        credentials: { accessKeyId: j.accessKeyId, secretAccessKey: j.secretAccessKey },
        forcePathStyle: true,
      });
      ready = { client, bucket: j.bucket, presignExpires: Number(j.presignExpiresSeconds) || 3600 };
      console.log(`[NCP] 준비됨 — bucket ${ready.bucket}, presign ${ready.presignExpires}s`);
      return ready;
    } catch (e: any) {
      lastError = e?.name === 'AbortError' || e?.name === 'TimeoutError'
        ? '게이트웨이가 15초 안에 응답하지 않았습니다 (네트워크 또는 워커 장애).'
        : `게이트웨이에 연결할 수 없습니다: ${e?.message || e}`;
      console.warn('[NCP] ' + lastError);
      return null;
    } finally {
      inFlight = null;
    }
  })();

  const out = await inFlight;
  if (!out) lastFailAt = Date.now();
  return out;
}

// ── object key ──────────────────────────────────────────────────────────────
/**
 * 결과물을 만든 곳 = 모델 상징 id (model-access.ts / brandOf).
 * 값을 여기 열거하지 않는다 — 회사가 늘 때마다 이 타입까지 고쳐야 하면 결국 빠뜨린다.
 * 폴더 이름이 되므로 objectKeyFor 에서 경로에 안전한 문자만 남긴다.
 */
export type Provider = string;

/**
 * `{provider}/{프로젝트}/{taskId}{ext}`
 *
 * 콘솔에서 "시댄스냐 구글이냐 → 어느 프로젝트냐" 순으로 좁혀 들어가는 구조다.
 * 파일 이름은 taskId 만 쓴다 — 벤더가 준 불변 고유값이고, taskId 앞머리가 타임스탬프라
 * 이름순 정렬이 곧 시간순이 된다. 모델은 파일 이름 대신 객체 메타데이터에 넣는다.
 *
 * 실제 프로젝트 이름에 대괄호·한글·공백·`&` 가 들어있고(예: "[26P50]DL E&C PT"),
 * 전부 그대로 통과하는 것을 확인했다. 다만 두 가지는 반드시 걸러야 한다:
 *   - `/` 는 폴더를 하나 더 만들어 버린다 → `_`
 *   - 앞뒤 공백은 눈에 안 보이는데 다른 폴더가 된다 → trim
 * 그리고 URL 은 절대 손으로 붙이지 말 것. `&` 때문에 깨진다. 항상 SDK 에 Key 로 넘긴다.
 */
export function objectKeyFor(provider: Provider, project: string, taskId: string, ext: string): string {
  // 값을 열거해서 거르지 않는다. 예전엔 `provider === 'google' ? 'google' : 'seedance'`
  // 였는데, 그러면 새 회사가 들어오는 순간 조용히 seedance 폴더로 뭉개진다.
  // 경로에 안전한 문자만 남기고 나머지는 그대로 믿는다 — 값은 brandOf 가 정한다.
  const prov = String(provider || '').toLowerCase().replace(/[^a-z0-9._-]/g, '').slice(0, 40) || 'unknown';
  const p = String(project || '_없음')
    .replace(/[\/\\]/g, '_')
    .replace(/[\x00-\x1f\x7f]/g, '')
    .trim()
    .slice(0, 180) || '_없음';
  const t = String(taskId).replace(/[^A-Za-z0-9._-]/g, '');
  const e = /^\.[A-Za-z0-9]{1,5}$/.test(ext) ? ext : '.mp4';
  return `${prov}/${p}/${t}${e}`;
}

/**
 * 프로젝트 폴더 = projectId || 프로젝트명. (26.9.2306~)
 *
 * id 는 PM 프로그램(POS)의 영구 프로젝트 ID('PJ-' + 8자)라 이름이 몇 번 바뀌어도 새 영상이
 * 같은 폴더로 모인다. 이름 폴더였을 때는 이름이 바뀌는 순간 한 프로젝트가 NCP 에서 두 폴더로
 * 갈라졌다. id 가 없는 트래커 전용 프로젝트(TA Test 등)는 지금처럼 이름 폴더.
 * ★ 이미 올라간 영상은 옮기지 않는다 — 모든 PC 의 색인과 메시지 힌트가 지금 경로를 가리킨다.
 *   그래서 찾을 때(hintKeysFor)는 id 폴더와 이름 폴더를 둘 다 본다.
 */
export function archiveFolder(project: string, projectId?: string): string {
  return String(projectId || '').trim() || project;
}

/**
 * 색인이 없을 때(재설치 등) 힌트로 찾아볼 자리들, 먼저 볼 것부터.
 *   1. id 폴더 — 패치 이후 영상
 *   2. 만들 때 이름 폴더 — 패치 전 영상, 옛 버전 앱이 올린 영상, id 없는 프로젝트
 * 메시지에 남은 project 는 '만들 때의 이름' 이다. 이름이 바뀌어도 고쳐 쓰지 않는 이유가 이것이다.
 */
function hintKeysFor(provider: Provider, project: string, projectId: string | undefined, taskId: string, ext: string): string[] {
  const keys: string[] = [];
  const id = String(projectId || '').trim();
  if (id) keys.push(objectKeyFor(provider, id, taskId, ext));
  if (project) keys.push(objectKeyFor(provider, project, taskId, ext));
  return [...new Set(keys)];
}

// ── taskId → 보관 위치 색인 ──────────────────────────────────────────────────
// 재생할 때 key 를 다시 계산하지 않기 위한 것이다. 계산은 불가능한 순간이 온다:
// 확장자(.mp4 / 2.5 는 .mov)는 API 가 돌려준 URL 에서 뽑는데 그 URL 은 24시간 뒤 없다.
// local: 로컬 사본의 실제 경로. Omni 는 파일 이름이 내용 해시라 taskId 로 유추할 수 없어서
// 여기 적어 둔다 — 프리뷰가 NCP 를 안 타고 디스크에서 바로 나오는 경로다.
// projectId: 올릴 때의 프로젝트 id(없으면 없음). 경로는 key 가 말하므로 기록용이다.
type IndexRow = { key: string; bucket: string; size: number; at: number; project: string; projectId?: string; local?: string;
  /** 목록 썸네일이 NCP 에 있는가. 없으면 카드가 볼 때 만들어 올린다. */
  poster?: boolean;
  /** 재생용 H.264 프록시가 있는가. 원본이 이미 8비트 H.264 · 1080 이하 · SDR 이면 'skipped' — 원본을 그대로 쓴다. false = 예전 판이 적은 실패(26.12.18~ 실패는 이번 실행에만 — previewFailedNow). */
  preview?: boolean | 'skipped';
  /** 사본 조리법 판(PREVIEW_V). 없으면 26.12.18 전 사본 — High 10 · 4:4:4 일 수 있어 처음 낼 때 한 번 본다(previewUsable). */
  pv?: number;
  /** 썸네일 자리만 있는 줄(putPoster) — 영상은 아직 · 영영 안 올라갔다. 재생 · 받기는 이 줄을 보관본으로 보지 않는다. */
  stub?: boolean };
let INDEX_FILE = '';
const mediaIndex = new Map<string, IndexRow>();
// 썸네일 자리 줄인가(26.12.18~). 예전 판이 만든 자리 줄은 표시가 없다 — 크기 0 · 로컬 사본 없음으로 알아본다(진짜 보관본은 늘 1KB 넘는다).
// ★ 보관 도중 카드가 썸네일을 올리면 이 줄이 먼저 생겼고, /api/media 가 이걸 보관본으로 알고 아직 없는 NCP 객체(.mp4 — mov 여도)를
//   서명해 404 → 카드가 '보관 기간이 지나' 를 띄웠다. 큐도 이 줄을 보고 그 영상의 보관을 건너뛰었다(소급 보관).
const isStub = (r: IndexRow | undefined) => !!r && (r.stub === true || (!r.size && !r.local));
// 사본 조리법 판 — 8비트 4:2:0 High · HDR 톤매핑(26.12.18, transcode.ts). 판이 오르면 옛 사본은 처음 낼 때 다시 본다.
const PREVIEW_V = 2;

export function initNcpIndex(cacheDir: string) {
  INDEX_FILE = path.join(cacheDir, 'media-index.json');
  mediaIndex.clear(); // 다시 불러도 같은 결과가 나오도록 — 파일이 없으면 비어야 한다
  try {
    const raw = JSON.parse(fs.readFileSync(INDEX_FILE, 'utf8')) as Record<string, IndexRow>;
    for (const [k, v] of Object.entries(raw || {})) if (v?.key) mediaIndex.set(k, v);
    if (mediaIndex.size) console.log(`[NCP] 색인 ${mediaIndex.size}건 복원`);
  } catch { /* 없거나 깨졌으면 빈 상태 — 색인은 캐시지 원장이 아니다 */ }
}

function saveIndex() {
  if (!INDEX_FILE) return;
  try {
    fs.writeFileSync(INDEX_FILE, JSON.stringify(Object.fromEntries(mediaIndex)));
  } catch (e: any) { console.warn('[NCP] 색인 저장 실패:', e?.message); }
}

// ── 영상 안 C2PA 고유번호 → taskId (26.10.801~) ─────────────────────────────────
// BytePlus·구글 영상에는 C2PA 증명서가 들어 있고, 그 안의 instanceID 는 파일마다 다르다(실측: 캐시 578개 중복 0, 받은
// 파일에도 그대로). 받은 영상의 이름을 바꿔도 이 번호는 남아서, 생성 설정 상자가 없는 옛 영상을 앱에 끌어다 놓으면 이것으로
// 카드를 찾는다(src/lib/settings-box.ts readVideoClues → GET /api/media/by-c2pa/:id). API 는 이 번호를 주지 않으므로 앱이
// 영상 파일을 손에 쥘 때(보관 시작 · 켤 때 캐시 훑기) 읽어 적어 둔다 — 30일 뒤 사본이 지워져도 번호는 남게.
// media-cache/c2pa-index.json — 캐시 비우기 · 30일 정리에서 빠지는 제어 파일(server.ts CONTROL_FILES).
let C2PA_FILE = '';
const c2paIndex = new Map<string, string>();      // instanceID → taskId
const C2PA_ID = /instanceID[\s\S]{0,8}?(?:xmp:iid:)?([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/;

export function readC2paInstanceId(file: string): string | null {
  try {
    const fd = fs.openSync(file, 'r');
    try {
      const b = Buffer.alloc(65536);
      const n = fs.readSync(fd, b, 0, b.length, 0);
      const s = b.toString('latin1', 0, n);
      return s.includes('c2pa') ? (s.match(C2PA_ID)?.[1] || null) : null;
    } finally { fs.closeSync(fd); }
  } catch { return null; }
}
function saveC2pa() {
  if (!C2PA_FILE) return;
  try { fs.writeFileSync(C2PA_FILE, JSON.stringify(Object.fromEntries(c2paIndex))); }
  catch (e: any) { console.warn('[C2PA] 색인 저장 실패:', e?.message); }
}
/** 그 영상의 고유번호를 적어 둔다. 새로 적었으면 true. */
export function noteC2pa(taskId: string, file: string, save = true): boolean {
  const id = readC2paInstanceId(file);
  if (!id || c2paIndex.get(id) === taskId) return false;
  c2paIndex.set(id, taskId);
  if (save) saveC2pa();
  return true;
}
export function taskIdForC2pa(id: string): string | null {
  return c2paIndex.get(String(id || '').toLowerCase()) || null;
}
// 켤 때 한 번: 파일을 불러오고, 캐시에 있는데 아직 안 적은 영상을 훑는다(첫 실행은 수백 개 × 64KB — 1초 안팎).
export function initC2paIndex(cacheDir: string) {
  C2PA_FILE = path.join(cacheDir, 'c2pa-index.json');
  c2paIndex.clear();
  try {
    const raw = JSON.parse(fs.readFileSync(C2PA_FILE, 'utf8')) as Record<string, string>;
    for (const [k, v] of Object.entries(raw || {})) if (typeof v === 'string') c2paIndex.set(k, v);
  } catch { /* 없으면 지금부터 */ }
  setTimeout(() => {
    try {
      const known = new Set(c2paIndex.values());
      const byLocal = new Map<string, string>();   // 구글 영상은 이름이 내용 해시라 색인의 local 로 taskId 를 안다
      for (const [taskId, row] of mediaIndex) if (row.local) byLocal.set(path.basename(row.local), taskId);
      let added = 0;
      for (const f of fs.readdirSync(cacheDir)) {
        const taskId = f.match(/^(cgt-\d{14}-[a-z0-9]{5})\.(mp4|mov)$/)?.[1] || (/\.(mp4|mov)$/.test(f) ? byLocal.get(f) : undefined);
        if (!taskId || known.has(taskId)) continue;
        if (noteC2pa(taskId, path.join(cacheDir, f), false)) added++;
      }
      if (added) { saveC2pa(); console.log(`[C2PA] 영상 고유번호 ${added}건 새로 적음 (모두 ${c2paIndex.size})`); }
    } catch (e: any) { console.warn('[C2PA] 캐시 훑기 실패:', e?.message); }
  }, 8000);
}

/**
 * 로컬 썸네일 보관 위치. media-cache 아래의 별도 폴더다.
 *
 * 왜 하위 폴더인가 — 두 청소가 서로 다르게 굴어야 하기 때문이다.
 *   · 30일 프루너: media-cache 의 파일만 훑고 폴더는 건너뛴다. 그래서 여기는 안 지운다.
 *     썸네일은 영상보다 오래 살아남아야 한다 — 영상이 사라진 뒤에 그게 뭐였는지
 *     보여주는 것이 존재 이유라서, 30일에 같이 지워지면 아무 의미가 없다.
 *   · 캐시 비우기 버튼: 이 폴더를 통째로 비운다. 사용자가 비우겠다면 비워야 한다.
 */
export function posterDir(): string { return path.join(CACHE_DIR, 'posters'); }
export function localPosterPath(taskId: string): string {
  return path.join(posterDir(), taskId.replace(/[^A-Za-z0-9._-]/g, '') + '.webp');
}
/** 실패는 조용히 넘어간다 — 썸네일은 없으면 없는 대로 돌아간다. */
export function savePosterLocal(taskId: string, body: Buffer): boolean {
  try {
    fs.mkdirSync(posterDir(), { recursive: true });
    fs.writeFileSync(localPosterPath(taskId), body);
    return true;
  } catch { return false; }
}

/** 보관본 줄. 썸네일 자리 줄(isStub)은 보관본이 아니라 없는 것으로 답한다 — 확장자 · 로컬 사본 찾기를 그 줄로 하지 않게. */
export function lookupArchived(taskId: string): IndexRow | undefined {
  const row = mediaIndex.get(taskId);
  return row && !isStub(row) ? row : undefined;
}

/** 로컬 재생용 사본 자리(26.12.18~ 올린 뒤에도 지우지 않는다 — 다시 볼 때 NCP 를 안 타게). media-cache 바로 아래라 30일 정리 · 캐시 비우기를 같이 탄다. */
export function localPreviewPath(taskId: string): string {
  return path.join(CACHE_DIR, `${String(taskId).replace(/[^A-Za-z0-9._-]/g, '') || 'unknown'}.preview-v${PREVIEW_V}.mp4`);
}

// ── 아카이브 ────────────────────────────────────────────────────────────────
// projectId 가 없는 작업(업데이트 전에 큐에 들어간 것 · 트래커 전용 프로젝트)은 이름 폴더로 올린다
// — 지금까지와 똑같이. ncp-archive-queue.json 의 옛 모양도 그대로 읽힌다.
type Job = {
  taskId: string; provider: Provider; project: string; projectId?: string; ext: string; model?: string;
  sourceUrl?: string; localPath?: string; tries: number;
};
const queue = new Map<string, Job>();
const running = new Set<string>();
// 결과 주소가 죽었을 때(403 · 410) 새 주소를 받는 곳 — server.ts 가 단다(26.12.12~ MiniMax: 주소가 시간 제한이고 다시 물으면 새 주소를 준다).
// 모르는 회사 · 못 받으면 '' — 예전처럼 실패로 센다.
type SourceRefresher = (taskId: string, provider: string) => Promise<string>;
let sourceRefresher: SourceRefresher | null = null;
export function setSourceRefresher(fn: SourceRefresher) { sourceRefresher = fn; }
// 받을 때 키가 필요한 결과 주소(26.12.25~ Muse Video 2 — 서명 주소가 아니다). 키는 server.ts 만 안다: 그런 주소면 fetch 를 server 것으로 하고,
// 첫 장면은 ffmpeg 이 읽을 수 있는 이 PC 서버 주소로 바꾼다. 분당 한도가 작아(20) 나눠 받기도 하지 않는다. 그 밖의 주소는 예전 그대로.
type SourceAccess = {
  keyed: (url: string) => boolean;
  fetch: (url: string, init: { headers?: Record<string, string>; signal?: AbortSignal }) => Promise<Response>;
  local: (taskId: string) => string;
};
let sourceAccess: SourceAccess | null = null;
export function setSourceAccess(a: SourceAccess) { sourceAccess = a; }
const isKeyed = (url: string): boolean => !!sourceAccess && sourceAccess.keyed(url);
async function freshSource(job: Job): Promise<string> {
  if (!sourceRefresher) return '';
  try {
    const u = await sourceRefresher(job.taskId, String(job.provider));
    if (!u || u === job.sourceUrl) return '';
    job.sourceUrl = u; saveQueue();
    console.log(`[NCP] ${job.taskId} 원본 주소가 죽어 새 주소를 받음(${job.provider})`);
    return u;
  } catch { return ''; }
}
// 링크가 만료돼 더 해볼 게 없다고 판단한 taskId. 디스크에 남겨야 한다 — 앱을 켤 때마다
// 소급 보관이 히스토리 전체를 다시 보내는데, 이게 없으면 죽은 링크 수백 개를 매 실행
// 새 작업으로 받아 3번씩 다시 두드린다(포기하면 큐에서 빠지므로 tries 가 0 으로 리셋된다).
const gaveUp = new Set<string>();
// 이번 실행에서 포기한 작업(원본 주소째, 26.12.18~). 카드는 이것을 '보관 기간이 지남' 이 아니라 '아직 보관하지 못함 — 다시 시도' 로
// 말하고(/api/media 409 archive_gave_up), 다시 시도하면 다시 줄 세운다(requeueGaveUp). 디스크에는 안 남긴다 — 다음 실행에서 포기한
// 것은 예전처럼 '없음' 이다(그땐 링크도 죽었다).
const gaveUpNow = new Map<string, Job>();
let QUEUE_FILE = '';
let DEAD_FILE = '';
let CACHE_DIR = '';

export function initNcpQueue(cacheDir: string) {
  CACHE_DIR = cacheDir;
  QUEUE_FILE = path.join(cacheDir, 'ncp-archive-queue.json');
  DEAD_FILE = path.join(cacheDir, 'ncp-archive-dead.json');
  queue.clear(); gaveUp.clear();
  try {
    const raw = JSON.parse(fs.readFileSync(QUEUE_FILE, 'utf8')) as Job[];
    // 소스 URL 은 24시간이면 죽지만 localPath 는 안 죽는다. 재시작 후에도 로컬 파일이
    // 남아 있으면 며칠 뒤에도 올릴 수 있다 — 워커/NCP 장애가 영상 유실로 번지지 않는 이유.
    for (const j of raw || []) if (j?.taskId) queue.set(j.taskId, j);
    if (queue.size) console.log(`[NCP] 미완료 아카이브 ${queue.size}건 복원`);
  } catch { /* 비어서 시작 */ }
  try {
    for (const id of JSON.parse(fs.readFileSync(DEAD_FILE, 'utf8')) || []) gaveUp.add(String(id));
  } catch { /* 비어서 시작 */ }

  // 강제 종료로 남은 반쪽 다운로드를 치운다. 1시간이 지난 것만 건드린다 — 지금 받는
  // 중인 파일을 지우지 않기 위해서다(4K 는 몇 분씩 걸린다).
  try {
    const now = Date.now();
    for (const f of fs.readdirSync(cacheDir)) {
      if (!f.endsWith('.part')) continue;
      const fp = path.join(cacheDir, f);
      if (now - fs.statSync(fp).mtimeMs > 60 * 60 * 1000) {
        fs.rmSync(fp, { force: true });
        console.log(`[NCP] 중단된 임시 파일 정리: ${f}`);
      }
    }
  } catch { /* best-effort */ }

  // 파생물(썸네일 · 재생용 사본)을 못 만들고 꺼진 보관본 — 사본 줄은 메모리라 끄면 사라진다. 사흘 안쪽 · 로컬 사본이 남은 것만 다시.
  if (!PERSONAL) setTimeout(() => {
    try {
      const now = Date.now();
      let n = 0;
      for (const [taskId, row] of mediaIndex) {
        if (isStub(row) || row.preview !== undefined || now - row.at > 3 * 24 * 3600_000) continue;
        if (!row.local || !fs.existsSync(row.local)) continue;
        enqueueDerivatives(taskId, row.local);
        n++;
      }
      if (n) console.log(`[NCP] 파생물 못 만든 보관본 ${n}건 — 다시 줄 세움`);
    } catch { /* best-effort */ }
  }, 30000).unref?.();
}

function saveQueue() {
  if (!QUEUE_FILE) return;
  try { fs.writeFileSync(QUEUE_FILE, JSON.stringify([...queue.values()])); } catch { /* best-effort */ }
}

function saveDead() {
  if (!DEAD_FILE) return;
  // 무한히 자라지 않도록 최근 5000개만 남긴다. Set 은 삽입 순서를 지킨다.
  try {
    const all = [...gaveUp];
    fs.writeFileSync(DEAD_FILE, JSON.stringify(all.slice(-5000)));
  } catch { /* best-effort */ }
}

/**
 * 보관 요청. 폴링 응답을 붙잡지 않도록 즉시 반환하고 백그라운드에서 진행한다.
 * 같은 taskId 가 여러 번 들어와도(폴링은 같은 succeeded 를 두 번 볼 수 있다) 한 번만 돈다.
 */
export function enqueueArchive(job: Omit<Job, 'tries'>) {
  if (!job.taskId) return;
  // 썸네일 자리 줄(isStub)은 보관본이 아니다 — 그 줄 때문에 보관을 건너뛰면 영상이 영영 안 올라간다.
  if (lookupArchived(job.taskId) || running.has(job.taskId)) return;
  // 포기한 건 다시 받지 않는다. 단 로컬 사본이 딸려 왔다면 이야기가 다르다 —
  // 링크가 죽었어도 파일이 있으면 올릴 수 있다.
  if (gaveUp.has(job.taskId) && !(job.localPath && fs.existsSync(job.localPath))) return;
  if (!queue.has(job.taskId)) {
    queue.set(job.taskId, { ...job, tries: 0 });
    saveQueue();
  }
  void drain();
}

// 동시에 여러 번 불려도 한 번만 돈다. 다만 이미 도는 중일 때 그냥 반환하면 안 된다 —
// 호출자가 await 했을 때 "끝났다"고 거짓말을 하게 된다. 같은 약속을 돌려준다.
let drainPromise: Promise<void> | null = null;
const ARCHIVE_PARALLEL = 2;
export function drain(): Promise<void> {
  if (drainPromise) return drainPromise;

  const run = async () => {
    // 한 사이클에 한 작업당 한 번만 시도한다. 계속 실패하는 작업이 큐에 남아
    // 무한 루프가 되지 않도록 하는 장치다 — 재시도는 다음 사이클(성공 이벤트나
    // 주기 타이머)에 맡긴다.
    // 26.12.18~ 두 편씩 동시에(ARCHIVE_PARALLEL) — 예전엔 한 편씩이라 ×4 로 만들면 넷째 편은 앞의 세 편을 받고 올린 뒤에야 받기 시작했다
    // (혼잡할 때는 분 단위). 일꾼마다 줄을 다시 보고 다음 것을 집는다 — 도는 동안 새로 들어온 것도 같은 사이클에 집힌다(예전과 같다).
    const attempted = new Set<string>();
    const worker = async () => {
      for (;;) {
        // FLUX 는 결과 주소가 1시간이면 죽는다(다른 회사는 하루 이상) — 큰 영상이 밀려 있어도 먼저 받는다.
        const ready = [...queue.values()].filter(j => !running.has(j.taskId) && !attempted.has(j.taskId));
        const job = ready.find(j => j.provider === 'bfl') || ready[0];
        if (!job) return;
        attempted.add(job.taskId);
        running.add(job.taskId);
        try { await archiveOne(job); }
        finally { running.delete(job.taskId); }
      }
    };
    await Promise.all(Array.from({ length: ARCHIVE_PARALLEL }, worker));
  };

  // ★ 해제를 try/finally 안에 두면 안 된다. 큐가 비어 있으면 async 본문에 await 이
  //   하나도 없어서 finally 가 `drainPromise = ...` 대입보다 "먼저" 실행되고, 그 뒤에
  //   대입이 일어나 플래그가 영원히 세워진 채로 남는다. 그러면 이후 모든 drain 이
  //   즉시 반환하고 보관이 통째로 죽는다 — 부팅 때 항상 빈 큐로 한 번 돌기 때문에
  //   모든 PC 에서 100% 재현되는 버그였다.
  //   .finally 콜백은 절대 동기로 실행되지 않으므로 대입이 항상 먼저 끝난다.
  // archiveOne 은 스스로 잡아내지만, 예기치 못한 rejection 이 void drain() 을 타고
  // unhandled rejection 이 되어 프로세스를 죽이는 일이 없도록 한 겹 더 받는다.
  drainPromise = run()
    .catch(e => console.warn('[NCP] 큐 처리 중 예외:', e?.message || e))
    .finally(() => { drainPromise = null; });
  return drainPromise;
}

/**
 * 전송이 멈추면 끊는 감시자.
 *
 * 총 시간이 아니라 "마지막 바이트 이후 경과"를 본다. 4K 200MB 를 느린 회선으로 받는
 * 것과, 연결만 붙잡고 아무것도 안 보내는 것은 총 시간으로는 구분되지 않기 때문이다.
 * 전자는 계속 진행시키고 후자만 끊어야 한다.
 *
 * ★ 이게 없으면 멈춘 소스 하나가 큐 전체를 세운다. drain 은 순차 실행이고, 멈춘 작업
 *   뒤의 정상 작업은 영원히 대기한다. 더 나쁜 건 drainPromise 가 물린 채로 남아서
 *   이후의 모든 drain() 호출이 그 promise 를 그대로 돌려주고 아무 일도 하지 않는다는
 *   것이다 — 그 세션 동안 보관이 통째로 죽는다. 재현해서 확인한 동작이다.
 *   (node 의 기본 headersTimeout 이 300초라 언젠가는 풀리지만, 소급 보관처럼 수백 건이
 *    줄 서 있으면 그 사이 큐는 멈춰 있다.)
 */
function stallGuard(ms: number, what: string) {
  const ac = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let moved = 0;
  const kick = () => {
    clearTimeout(timer);
    timer = setTimeout(() => ac.abort(new Error(`${what}이(가) ${ms / 1000}초 동안 멈춰 중단했습니다`)), ms);
  };
  kick();
  const tap = new Transform({ transform(chunk, _enc, cb) { moved += chunk.length; kick(); cb(null, chunk); } });
  // moved — 이 감시자를 지난 바이트(느림 감시가 본다) · cut — 멈춤이 아닌 까닭으로 일부러 끊는다(나눠 받기로 바꿈 · 다른 조각이 실패).
  return { signal: ac.signal, tap, done: () => clearTimeout(timer), get moved() { return moved; },
    cut: (why: string) => { clearTimeout(timer); if (!ac.signal.aborted) ac.abort(new Error(why)); } };
}
const STALL_MS = 60 * 1000;
// 한 번 시도 안에서 이어받기 몇 번까지(진척이 있을 때만 — 0바이트로 멈추면 바로 실패로 센다).
const RESUME_MAX = 6;
// 원본 주소가 죽었다(403 · 404 · 410) — failArchive 가 이것만 '링크 만료' 로 센다. 멈춤 · 끊김은 일시적인 것.
const deadError = (status: number) => Object.assign(new Error(`원본 다운로드 실패 (HTTP ${status})`), { dead: [403, 404, 410].includes(status) });

// ── 느릴 때만 나눠 받기(26.12.18~ · 「시댄스_다운로드속도_병렬받기_제안.md」 B안) ──
// 가끔 오는 혼잡 시간대(12/11 16시 · 12/14 21시 — 한 시간 남짓)에 원본 저장소 연결 하나가 수십~수백 KB/s 로 묶인다. 그때 연결을
// 하나 더 열면 그 연결도 제 속도를 냈다(12/14 측정 — 앱 140KB/s + curl 126KB/s 동시). 그래서 한 연결로 받다가 SPLIT_WINDOW_MS 동안
// SPLIT_BELOW_BPS 보다 느리면 남은 부분을 SPLIT_PARTS 조각으로 나눠 동시에 받는다. 빠를 때(대부분의 시간 — 중앙값 2–10 MB/s)는 예전과
// 똑같이 한 연결이다. 원본이 범위 받기(Range)를 안 받으면 나누지 않는다.
const SPLIT_WINDOW_MS = 5000;
const SPLIT_BELOW_BPS = 1024 * 1024;
const SPLIT_PARTS = 4;
const SPLIT_MIN_PART = 512 * 1024;   // 조각 하나의 최소 — 남은 게 이 두 배보다 작으면 나누지 않고 한 연결로 끝낸다
const sizeOf = (p: string) => { try { return fs.statSync(p).size; } catch { return 0; } };
const closed = (ws: fs.WriteStream) => ws.closed ? Promise.resolve()
  : new Promise<void>(res => { const t = setTimeout(res, 5000); ws.once('close', () => { clearTimeout(t); res(); }); });

/**
 * 남은 [from, total) 를 조각으로 나눠 동시에 받아 .part 뒤에 붙인다. 다 받았으면 true.
 * 조각은 저마다 파일(<원본>.p1.part …)에 받고, 다 받은 뒤 차례로 .part 에 붙인다.
 * ★ .part 한 파일의 제자리(위치 쓰기)에 받지 않는다 — 도중에 앱이 꺼지면 .part 가 구멍 난 채 커 보여서, 다음 이어받기가 그 크기부터
 *   잇고 구멍(0 바이트)이 영상 안에 남는다. 조각 파일은 꺼지면 버려진다(1시간 지나면 initNcpQueue 가 .part 로 치운다).
 * 조각 하나가 끝내 실패하거나 원본이 조각 요청을 제대로 안 받으면(206 이 아님 · 다른 자리) 나머지도 멈추고, 앞에서부터 이어지는 만큼만
 * .part 에 붙이고 false — 부른 쪽이 그 자리부터 한 연결로 잇는다(받은 것을 버리지 않는다).
 */
async function splitRest(taskId: string, src: string, part: string, from: number, total: number): Promise<boolean> {
  const n = Math.max(2, Math.min(SPLIT_PARTS, Math.floor((total - from) / SPLIT_MIN_PART)));
  const step = Math.ceil((total - from) / n);
  const pieces = Array.from({ length: n }, (_, i) => {
    const s = from + i * step;
    return { s, e: Math.min(total, s + step) - 1, file: part.replace(/\.part$/, `.p${i + 1}.part`) };
  }).filter(p => p.e >= p.s);
  for (const p of pieces) fs.rmSync(p.file, { force: true });
  const stop = new AbortController();
  const t0 = Date.now();
  console.log(`[NCP] ${taskId} 원본 받기가 느려 남은 ${((total - from) / 1048576).toFixed(1)}MB 를 ${pieces.length}조각으로 나눠 받기`);
  const one = async (p: typeof pieces[number]) => {
    const want = p.e - p.s + 1;
    for (let round = 0; ; round++) {
      const have = sizeOf(p.file);
      if (have === want) return;
      if (have > want) throw Object.assign(new Error(`조각이 넘침 (${have}/${want}B)`), { fatal: true });
      if (stop.signal.aborted) throw stop.signal.reason;
      if (round > RESUME_MAX) throw new Error(`조각을 끝내 다 받지 못했습니다 (${have}/${want}B)`);
      const g = stallGuard(STALL_MS, '원본 조각 받기');
      const onStop = () => g.cut('다른 조각이 실패해 멈춤');
      stop.signal.addEventListener('abort', onStop, { once: true });
      let ws: fs.WriteStream | null = null;
      try {
        const r = await fetch(src, { signal: g.signal, headers: { Range: `bytes=${p.s + have}-${p.e}` } });
        const cr = /^bytes (\d+)-(\d+)\//.exec(r.headers.get('content-range') || '');
        if (r.status !== 206 || !r.body || Number(cr?.[1]) !== p.s + have || Number(cr?.[2]) !== p.e) {
          try { await r.body?.cancel(); } catch { /* 버림 */ }
          throw Object.assign(new Error(`원본이 조각 요청을 받지 않음 (HTTP ${r.status})`), { fatal: true });
        }
        ws = fs.createWriteStream(p.file, { flags: 'a' });
        await pipeline(Readable.fromWeb(r.body as any), g.tap, ws);
      } catch (e: any) {
        if (ws) await closed(ws);
        // 이번에 조금이라도 받았으면 그 자리부터 다시(조각 안의 이어받기). 못 받았거나 · 원본이 안 받거나 · 다른 조각이 멈추게 했으면 실패.
        if (e?.fatal || stop.signal.aborted || sizeOf(p.file) <= have) throw e;
      } finally { g.done(); stop.signal.removeEventListener('abort', onStop); }
    }
  };
  const res = await Promise.allSettled(pieces.map(p => one(p).catch((e) => { if (!stop.signal.aborted) stop.abort(e); throw e; })));
  const failed = res.some(x => x.status === 'rejected');
  // 처음 실패한 까닭(stop 에 실린다) — 나머지 조각은 그 때문에 멈췄다는 말만 남긴다.
  const why = (stop.signal.reason as any)?.message || '크기가 모자람';
  // 앞에서부터 이어지는 만큼 .part 에 붙인다 — 다 받았으면 전부, 실패면 끊긴 조각까지(그 조각의 받은 부분 포함).
  for (const p of pieces) {
    if (sizeOf(part) !== p.s) break;
    const got = sizeOf(p.file);
    if (got > 0 && got <= p.e - p.s + 1) await pipeline(fs.createReadStream(p.file), fs.createWriteStream(part, { flags: 'a' }));
    if (got !== p.e - p.s + 1) break;
  }
  for (const p of pieces) fs.rmSync(p.file, { force: true });
  const got = sizeOf(part);
  if (!failed && got === total) {
    const sec = (Date.now() - t0) / 1000;
    console.log(`[NCP] ${taskId} 나눠 받기 끝 — ${((total - from) / 1048576).toFixed(1)}MB ${sec.toFixed(1)}초 (${((total - from) / 1024 / Math.max(sec, 0.001)).toFixed(0)}KB/s)`);
    return true;
  }
  if (got > total) { fs.rmSync(part, { force: true }); throw new Error(`나눠 받은 크기가 넘침 (${got}/${total}B)`); }
  console.log(`[NCP] ${taskId} 나눠 받기 그만 — ${(got / 1048576).toFixed(1)}MB 부터 한 연결로 잇기: ${why}`);
  return false;
}

/**
 * 원본을 .part 로 받고 다 받은 뒤 rename 한다(26.12.18~ 멈추면 이어받기).
 * 예전엔 60초 멈춤 감시자가 끊으면 처음부터 다시였다 — HappyWan mov(30초 ≈ 1GB)는 느린 회선에서 몇 번을 끊겨도 0 부터라 세 번 만에
 * 포기했고, 그동안 다른 영상의 보관 · 사본이 줄에 막혔다. 이제 받은 만큼(.part 크기)부터 Range 로 잇는다. 서버가 Range 를
 * 무시하고 200 으로 처음부터 주면 그 답으로 덮어쓴다(시작 위치가 다른 206 이면 버리고 처음부터).
 * .part 는 도중에 죽어도 남는다 — 다음 시도(10분 뒤 · 다시 켬)가 거기서 잇는다(1시간 넘은 것은 initNcpQueue 가 치운다).
 */
async function downloadOriginal(job: Job, local: string) {
  const part = `${local}.part`;
  let resumes = 0;
  let src = job.sourceUrl!;
  let noSplit = false;   // 나눠 받기를 한 번 해 봤는데 안 됐다 — 이번에는 한 연결로만
  for (;;) {
    const have = fs.existsSync(part) ? fs.statSync(part).size : 0;
    const g = stallGuard(STALL_MS, '원본 다운로드');
    const get = (u: string) => { const init = { signal: g.signal, ...(have > 0 ? { headers: { Range: `bytes=${have}-` } } : {}) }; return isKeyed(u) ? sourceAccess!.fetch(u, init) : fetch(u, init); };
    let r: Response;
    try {
      r = await get(src);
      if (!r.ok) {
        // 죽은 주소(403 · 410)면 그 회사에 다시 물어 새 주소로 한 번 더(freshSource — MiniMax 만 단다). 없으면 예전처럼 실패.
        if (r.status === 403 || r.status === 410) {
          const fresh = await freshSource(job);
          if (fresh) {
            try { await r.body?.cancel(); } catch { /* 버림 */ }
            src = fresh;
            r = await get(fresh);
          }
        }
      }
    } catch (e) { g.done(); throw e; }
    // 이어받을 자리가 이미 끝(416) · 엉뚱한 자리의 206 — .part 를 버리고 처음부터(한 번).
    const start = Number(/^bytes (\d+)-/.exec(r.headers.get('content-range') || '')?.[1] ?? -1);
    if (have > 0 && (r.status === 416 || (r.status === 206 && start !== have))) {
      g.done();
      try { await r.body?.cancel(); } catch { /* 버림 */ }
      fs.rmSync(part, { force: true });
      if (++resumes > RESUME_MAX) throw new Error(`이어받기 자리가 맞지 않습니다 (HTTP ${r.status})`);
      continue;
    }
    // 키를 붙여 받는 원본(메타)의 429 는 팀이 같이 쓰는 분당 한도다 — 파일은 그대로 있으니 실패로 세지 않고 다음 차례에 다시(held).
    if (!r.ok || !r.body) { g.done(); throw Object.assign(deadError(r.status), { held: r.status === 429 && isKeyed(src) }); }
    const append = have > 0 && r.status === 206;
    if (have > 0 && !append) console.log(`[NCP] ${job.taskId} 원본 서버가 이어받기를 안 받아 처음부터 (HTTP ${r.status})`);
    const total = append
      ? Number(/\/(\d+)$/.exec(r.headers.get('content-range') || '')?.[1] || 0)
      : Number(r.headers.get('content-length') || 0);
    const ws = fs.createWriteStream(part, { flags: append ? 'a' : 'w' });
    // 느림 감시 — 전체 크기를 알고 원본이 범위 받기를 받을 때만(이번 답이 206 이거나 Accept-Ranges: bytes). SPLIT_WINDOW_MS 마다 그동안
    // 받은 양을 보고, 느리고 남은 게 충분하면 이 연결을 끊고 남은 부분을 나눠 받는다(받은 .part 는 그대로).
    const from = append ? have : 0;
    let split = false;
    let seen = 0;
    const meter = !noSplit && !isKeyed(src) && total > 0 && (r.status === 206 || /\bbytes\b/i.test(r.headers.get('accept-ranges') || ''))
      ? setInterval(() => {
        const moved = g.moved, rate = (moved - seen) * 1000 / SPLIT_WINDOW_MS;
        seen = moved;
        if (rate < SPLIT_BELOW_BPS && total - (from + moved) >= SPLIT_MIN_PART * 2) { split = true; clearInterval(meter); g.cut('나눠 받기로 바꿈'); }
      }, SPLIT_WINDOW_MS)
      : undefined;
    try {
      await pipeline(Readable.fromWeb(r.body as any), g.tap, ws);
    } catch (e: any) {
      clearInterval(meter);
      g.done();
      // 파일이 다 닫힌 뒤에 크기를 잰다 — 늦게 내려간 쓰기가 다음 이어받기 뒤에 붙으면 바이트가 겹친다.
      await closed(ws);
      const now = fs.existsSync(part) ? fs.statSync(part).size : 0;
      if (split) {
        if (await splitRest(job.taskId, src, part, now, total)) { fs.renameSync(part, local); return; }
        noSplit = true;
        continue;
      }
      // 이번에 조금이라도 받았으면 그 자리부터 잇는다. 0바이트로 멈췄으면 실패로 센다(다음 사이클에 다시 — .part 는 남는다).
      if (now > (append ? have : 0) && ++resumes <= RESUME_MAX) {
        console.log(`[NCP] ${job.taskId} 원본 받기 끊김 — ${(now / 1048576).toFixed(1)}MB 부터 이어받기 (${resumes}/${RESUME_MAX}): ${e?.message || e}`);
        continue;
      }
      throw e;
    }
    clearInterval(meter);
    g.done();
    const got = fs.statSync(part).size;
    if (got < 1024) { fs.rmSync(part, { force: true }); throw new Error(`받은 파일이 너무 작습니다 (${got}B)`); }
    // 끝까지 왔는데 모자라다(본문이 조용히 끝남) — 남은 만큼 잇는다.
    if (total > 0 && got < total) {
      if (++resumes <= RESUME_MAX) continue;
      throw new Error(`받은 크기가 모자랍니다 (${got}/${total}B)`);
    }
    fs.renameSync(part, local);
    return;
  }
}

// 1. 로컬 사본을 확보한다. 이게 있어야 (a) 프리뷰가 즉시 뜨고 (b) 업로드가 실패해도 원본 URL 이 죽은 뒤에 재시도할 수 있다.
//    (개인판은 쓰지 않는다 — keepPosterOnly.)
async function ensureLocalCopy(job: Job): Promise<string> {
    let local = job.localPath && fs.existsSync(job.localPath) ? job.localPath : '';
    if (!local) {
      if (!job.sourceUrl) throw new Error('소스가 없습니다 (URL 도 로컬 파일도 없음)');
      // taskId 와 ext 는 벤더 응답과 소급 보관 요청에서 온다. 그대로 파일명에 붙이면
      // `/` 나 `..` 한 글자로 캐시 디렉터리 밖에 쓰게 된다. 경로에 쓰는 값은 항상 정제한다.
      // (objectKeyFor 도 같은 규칙으로 정제하므로 로컬 이름과 NCP 키가 어긋나지 않는다.)
      const safeName = String(job.taskId).replace(/[^A-Za-z0-9._-]/g, '') || 'unknown';
      const safeExt = /^\.[A-Za-z0-9]{1,5}$/.test(job.ext) ? job.ext : '.mp4';
      local = path.join(CACHE_DIR, `${safeName}${safeExt}`);
      if (!fs.existsSync(local)) await downloadOriginal(job, local);
      job.localPath = local;
      saveQueue();
    }
    // 영상 안 고유번호를 적어 둔다 — 이름을 바꾼 옛 영상을 앱에 끌어다 놓았을 때 카드를 찾는 단서(위 'C2PA 고유번호').
    noteC2pa(job.taskId, local);
    return local;
}

// 실패 처리 — 회사판(NCP 업로드) · 개인판(로컬 사본) 같은 규칙.
function failArchive(job: Job, label: string, e: any) {
    if (e?.held) { console.warn(`[NCP] 보관 미룸 ${label} — 요청 한도라 다음 차례에 다시`); saveQueue(); return; }
    job.tries++;
    console.warn(`[NCP] 보관 실패 ${label} (${job.tries}회): ${e?.message || e}`);
    // 로컬 사본이 있으면 원본 URL 이 죽은 뒤에도 언젠가 성공할 수 있으므로 포기시키지
    // 않는다. 반대로 소스가 URL 뿐인데 세 번 실패했다면 그 링크는 이미 만료된 것이고
    // 더 해볼 수 있는 게 없다 — 큐에 남겨두면 10분마다 죽은 링크를 영원히 두드린다.
    // (앱 실행 시 소급 보관에서 24시간 지난 옛 영상들이 여기로 들어온다.)
    // 26.12.18~ 링크가 죽었다고 답한 것(403 · 404 · 410 — e.dead)만 세 번에 포기한다. 멈춤 · 끊김은 이어받기(.part)가 있어 여섯 번까지 —
    // 큰 원본을 느린 회선으로 받다 세 번 끊겼다고 살아 있는 링크를 버리지 않게(24시간이 지나면 링크가 죽어 그때 dead 로 끝난다).
    // 개인판(썸네일만 — keepPosterOnly)은 예전 그대로 세 번.
    if (job.tries >= (PERSONAL || e?.dead ? 3 : 6) && !(job.localPath && fs.existsSync(job.localPath))) {
      queue.delete(job.taskId);
      gaveUp.add(job.taskId);
      // 링크가 죽어서 포기한 것은 다시 시도해도 같다 — '보관 기간이 지남' 쪽(archiveState 'dead')으로 둔다. 개인판은 보관하지 않으니 넣지 않는다.
      if (!PERSONAL && !e?.dead) gaveUpNow.set(job.taskId, { ...job });
      saveDead();
      console.warn(`[NCP] 포기 ${label} — ${e?.dead ? '원본 링크가 만료된 것으로 보입니다' : '원본을 끝내 받지 못했습니다'}`);
    }
    saveQueue();
}

// 개인판(26.10.2006~): 영상은 PC 에 받지 않는다(사용자 2026-10-21 "PC 가 그걸 다 다운받으면 안 될 것 같은데 · 24시간 링크로 하되
// 사라지면 첫 썸네일만 남게"). 카드는 BytePlus 링크로 바로 재생하고(ChatArea playbackChain 의 마지막 단 — 20시간 안쪽만 시도),
// 여기서는 그 링크에서 **썸네일 한 장만** 만든다 — ffmpeg 가 링크의 필요한 부분만 읽는다(영상 전체를 받지 않는다, 시험이 잰다).
// 링크가 죽은 뒤에는 이 썸네일만 남는다(posters/ — 30일 정리 · 캐시 비우기에서 빠지는 폴더). 받아 둘 것은 사용자가 다운로드 버튼으로.
// 옴니는 다르다 — 서버가 생성하면서 이미 media-cache 에 받은 파일이 유일한 사본이라(24시간 링크가 없다) 지우지 않고 거기서 만든다.
// (26.10.2005 는 원본을 받아 두고 재생용 H.264 까지 만들었다 — 이 판에서 뺐다.)
async function keepPosterOnly(job: Job) {
  const src = job.localPath && fs.existsSync(job.localPath) ? job.localPath : (job.sourceUrl || '');
  if (!src) { queue.delete(job.taskId); saveQueue(); return; }
  const safeName = String(job.taskId).replace(/[^A-Za-z0-9._-]/g, '') || 'unknown';
  const out = path.join(CACHE_DIR, `${safeName}.poster.webp`);
  try {
    let made = await makePoster(isKeyed(src) ? sourceAccess!.local(job.taskId) : src, out);
    // 링크가 죽었을 수 있다(MiniMax — 시간 제한 주소) — 새 주소를 받을 수 있으면 한 번 더.
    if (!made && src === job.sourceUrl) { const fresh = await freshSource(job); if (fresh) made = await makePoster(fresh, out); }
    if (!made) throw new Error('썸네일을 만들지 못했습니다');
    savePosterLocal(job.taskId, fs.readFileSync(out));
    queue.delete(job.taskId);
    saveQueue();
    console.log(`[Local] 썸네일만 ${safeName} (개인판 — 영상은 받지 않음)`);
  } catch (e: any) { failArchive(job, job.taskId, e); }
  finally { try { fs.rmSync(out, { force: true }); } catch {} }
}

async function archiveOne(job: Job) {
  if (PERSONAL) return keepPosterOnly(job);
  const ncp = await ensureNcp();
  if (!ncp) return; // 다음 기회에. 큐에 그대로 남는다.

  const key = objectKeyFor(job.provider, archiveFolder(job.project, job.projectId), job.taskId, job.ext);
  const t0 = Date.now();

  try {
    const local = await ensureLocalCopy(job);

    // 2. 올린다.
    //
    // ★ 스트림을 PutObjectCommand 에 그대로 넘기면 안 된다. SDK 가 청크 서명
    //   (STREAMING-AWS4-HMAC-SHA256-PAYLOAD)으로 보내는데 NCP 가 이를 거부한다 —
    //   측정 결과 AccessDenied 였다. 같은 파일을 Buffer 로 넘기면 통과한다.
    //   그렇다고 Buffer 로 가면 4K 영상 100MB 이상을 통째로 메모리에 올려야 한다.
    //   presigned PUT 은 본문을 서명에 넣지 않으므로(UNSIGNED-PAYLOAD) 스트림이
    //   그대로 통과하고 메모리는 평평하다. 추가 의존성도 없다.
    const size = fs.statSync(local).size;
    const contentType = job.ext === '.mov' ? 'video/quicktime' : 'video/mp4';
    // 프로젝트 이름은 key 에도 있지만 메타데이터에도 남긴다. 시트에서 이름이 바뀌어도
    // "이 객체가 원래 어느 프로젝트 것이었나"는 여기 남는다.
    // 모델은 여기에만 있다 — 파일 이름에 넣지 않기로 했다(이름순 = 시간순을 지키려고).
    // S3 메타데이터는 ASCII 만 안전하므로 인코딩해서 넣는다.
    // project-id 는 id 가 있을 때만 싣는다. 빈 값 헤더는 중간에서 떨어져 서명이 어긋날 수 있고,
    // 서명된 메타데이터와 실제로 보내는 헤더가 하나라도 다르면 업로드가 403 이다.
    const pid = String(job.projectId || '').trim();
    const meta: Record<string, string> = {
      project: encodeURIComponent(job.project || ''),   // 만들 때의 이름 — 이름이 바뀌어도 그대로
      task: job.taskId,
      model: encodeURIComponent(job.model || ''),
      ...(pid ? { 'project-id': encodeURIComponent(pid) } : {}),
    };
    const putUrl = await getSignedUrl(ncp.client, new PutObjectCommand({
      Bucket: ncp.bucket, Key: key, ContentType: contentType, Metadata: meta,
    }), { expiresIn: 900 }); // 시작만 창 안에 들어오면 완주한다 — 서명은 요청 도착 시 한 번만 검사한다

    const gu = stallGuard(STALL_MS, '업로드');
    let put: Response;
    try {
      put = await fetch(putUrl, {
        method: 'PUT',
        duplex: 'half',
        signal: gu.signal,
        headers: {
          'Content-Type': contentType,
          'Content-Length': String(size),
          'x-amz-meta-project': meta.project,
          'x-amz-meta-task': meta.task,
          'x-amz-meta-model': meta.model,
          ...(meta['project-id'] ? { 'x-amz-meta-project-id': meta['project-id'] } : {}),
        },
        // tap 을 거치게 해서 실제로 바이트가 흐를 때마다 감시자 시계를 되돌린다.
        // 파일을 다 읽을 때까지 시간이 얼마가 걸리든, 흐르고 있으면 끊지 않는다.
        body: Readable.toWeb(fs.createReadStream(local).pipe(gu.tap)) as any,
      } as any);
    } finally { gu.done(); }
    if (!put.ok) throw new Error(`업로드 거부 (HTTP ${put.status})`);

    // 3. 올라갔는지 확인하고 나서만 성공으로 친다. 크기가 다르면 실패로 본다.
    const head = await ncp.client.send(new HeadObjectCommand({ Bucket: ncp.bucket, Key: key }));
    if (Number(head.ContentLength) !== size) {
      throw new Error(`업로드 크기 불일치 (보낸 ${size}B / 저장된 ${head.ContentLength}B)`);
    }

    // 썸네일 자리 줄(putPoster)이 같은 자리에 썸네일을 이미 올렸으면 그 표시는 이어받는다(다시 만들지 않게).
    const prev = mediaIndex.get(job.taskId);
    const keepPoster = !!prev?.poster && prev.key.replace(/\.[A-Za-z0-9]+$/, '') === key.replace(/\.[A-Za-z0-9]+$/, '');
    mediaIndex.set(job.taskId, { key, bucket: ncp.bucket, size, at: Date.now(), project: job.project, ...(pid ? { projectId: pid } : {}), local, ...(keepPoster ? { poster: true } : {}) });
    saveIndex();
    queue.delete(job.taskId);
    gaveUpNow.delete(job.taskId);
    saveQueue();
    console.log(`[NCP] 보관 완료 ${key} — ${(size / 1048576).toFixed(1)}MB, ${((Date.now() - t0) / 1000).toFixed(1)}초`);

    // 파생물은 마스터가 안전해진 뒤에 만든다. 실패해도 원본은 이미 올라가 있다.
    // 26.12.18~ 따로 줄을 선다 — 예전엔 여기서 기다려서, 1GB mov 의 사본을 만드는 몇 분 동안 다음 영상의 보관(과 그 사본)이 다 막혔다.
    enqueueDerivatives(job.taskId, local);
  } catch (e: any) {
    failArchive(job, key, e);
  }
}

// ── 재생 ────────────────────────────────────────────────────────────────────
/** 저장된 객체의 서명 URL. 서명은 로컬 연산이라 매번 새로 만들어도 0.15ms 다. */
/**
 * 아직 보관 큐에 남아 있는 작업의 원본 위치. 보관이 끝나기 전에 다운로드를 누르면
 * 색인에도 NCP 에도 없어 404 였다 — 4K 마스터를 올리는 중이면 그 창이 분 단위로
 * 벌어진다. 큐가 원본 주소를 이미 들고 있으니, 그동안은 그쪽에서 내보낸다.
 * ★ 프록시가 아니다. 이 경로로 나가는 것도 언제나 원본이다.
 */
export function pendingSource(taskId: string): { localPath?: string; sourceUrl?: string; ext?: string } | null {
  const j = queue.get(taskId);
  return j ? { localPath: j.localPath, sourceUrl: j.sourceUrl, ext: j.ext } : null;
}
/** 이번 실행에서 보관을 포기한 작업의 원본 주소(26.12.18~) — 링크가 아직 살아 있으면 재생 · 받기는 거기서 한다. */
export function gaveUpSource(taskId: string): { sourceUrl?: string; ext?: string } | null {
  const j = gaveUpNow.get(taskId);
  return j ? { sourceUrl: j.sourceUrl, ext: j.ext } : null;
}
/**
 * 보관 상태(26.12.18~) — /api/media · /preview 가 '없음' 의 까닭을 카드에 알린다.
 *   archived 보관됨 · running 지금 받는 · 올리는 중 · queued 줄에 있음 · gave_up 이번 실행에서 포기(다시 시도 가능)
 *   dead 예전에 포기(링크 만료) · none 모름(색인 없음 — 재설치 · 아주 옛 영상)
 */
export type ArchiveState = 'archived' | 'running' | 'queued' | 'gave_up' | 'dead' | 'none';
export function archiveState(taskId: string): ArchiveState {
  if (lookupArchived(taskId)) return 'archived';
  if (running.has(taskId)) return 'running';
  if (queue.has(taskId)) return 'queued';
  if (gaveUpNow.has(taskId)) return 'gave_up';
  if (gaveUp.has(taskId)) return 'dead';
  return 'none';
}
/** 카드의 '다시 시도' — 이번 실행에서 포기한 보관을 다시 줄 세운다. 다시 세웠으면 true. */
export function requeueGaveUp(taskId: string): boolean {
  const job = gaveUpNow.get(taskId);
  if (!job || lookupArchived(taskId)) return false;
  gaveUpNow.delete(taskId);
  gaveUp.delete(taskId);
  saveDead();
  queue.set(taskId, { ...job, tries: 0 });
  saveQueue();
  console.log(`[NCP] 포기했던 보관을 다시 줄 세움 ${taskId}`);
  void drain();
  return true;
}
// 썸네일 자리 줄의 영상이 NCP 에 없던 때 — 잠깐은 다시 묻지 않는다(<video> 는 Range 요청마다 온다).
const stubMiss = new Map<string, number>();
export async function presignArchived(taskId: string): Promise<string | null> {
  const row = mediaIndex.get(taskId);
  if (!row) return null;
  const ncp = await ensureNcp();
  if (!ncp) return null;
  if (isStub(row)) {
    // 썸네일만 먼저 올라간 줄(26.12.18~). 아직 받거나 올리는 중이면 보관본이 아니다 — 부르는 쪽이 큐의 원본으로 간다.
    // 큐에 없으면 다른 PC 가 올렸을 수 있다: 그 자리에 정말 있으면(HEAD) 진짜 줄로 고친다.
    if (queue.has(taskId) || running.has(taskId)) return null;
    if ((stubMiss.get(taskId) || 0) > Date.now()) return null;
    try {
      const head = await ncp.client.send(new HeadObjectCommand({ Bucket: row.bucket, Key: row.key }));
      const size = Number(head.ContentLength) || 0;
      if (size < 1024) throw new Error('빈 객체');
      row.size = size; delete row.stub; saveIndex();
      stubMiss.delete(taskId);
    } catch {
      stubMiss.set(taskId, Date.now() + 60_000);
      return null;
    }
  }
  return getSignedUrl(ncp.client, new GetObjectCommand({ Bucket: row.bucket, Key: row.key }), {
    expiresIn: ncp.presignExpires,
  });
}

/**
 * 색인에 없을 때(재설치 등으로 색인을 잃었을 때) 클라이언트가 들고 있던
 * project/ext 로 직접 찾아본다. 있으면 색인을 되살린다.
 */
export async function recoverFromHints(
  taskId: string, provider: Provider, project: string, ext: string, projectId?: string,
): Promise<string | null> {
  const ncp = await ensureNcp();
  if (!ncp) return null;
  // id 폴더(패치 이후) → 만들 때 이름 폴더(패치 전 · 옛 버전 앱 · id 없는 프로젝트) 순으로 본다.
  for (const key of hintKeysFor(provider, project, projectId, taskId, ext)) {
    try {
      const head = await ncp.client.send(new HeadObjectCommand({ Bucket: ncp.bucket, Key: key }));
      mediaIndex.set(taskId, {
        key, bucket: ncp.bucket, size: Number(head.ContentLength) || 0, at: Date.now(), project,
        ...(projectId ? { projectId } : {}),
      });
      saveIndex();
      console.log(`[NCP] 색인 복구 ${key}`);
      return getSignedUrl(ncp.client, new GetObjectCommand({ Bucket: ncp.bucket, Key: key }), {
        expiresIn: ncp.presignExpires,
      });
    } catch { /* 여기엔 없다 — 다음 자리 */ }
  }
  return null;
}

/**
 * 이미 보관된 영상들의 썸네일을 로컬로 미리 받아둔다.
 *
 * 왜 미리 받나 — 로컬 썸네일은 그 PC 가 한 번이라도 '본' 것만 쌓인다. 그런데 썸네일이
 * 실제로 필요해지는 시점은 영상이 NCP 에서 사라진 뒤다. 그때 처음 열면 받아올 곳이
 * 없다. 살아 있는 동안 미리 받아두는 것이 유일한 방법이고, 그래서 '이제부터 만드는
 * 것' 이 아니라 '지금 살아 있는 전부' 가 대상이다.
 *
 * 앱 기동을 막지 않는다. 한 번에 하나씩, 사이를 띄우고 받는다 — 급할 것이 없고,
 * 켜자마자 수백 건을 동시에 당기면 정작 사용자가 보려는 영상이 밀린다.
 * 이미 있는 것은 건너뛰므로 두 번째 실행부터는 사실상 공짜다.
 */
export async function backfillPosters(): Promise<{ had: number; got: number; made: number; failed: number }> {
  const out = { had: 0, got: 0, made: 0, failed: 0 };
  const todo: string[] = [];
  // ★ 12/21 — 보관본마다 existsSync 를 하나씩 부르던 것(수천 번 · 설치본은 그동안 창이 멈춘다 — server.ts '캐시 합계' 주석)을
  //   썸네일 폴더 목록 한 번으로. 이름 규칙은 localPosterPath 그대로 쓴다.
  const have = new Set(await fs.promises.readdir(posterDir()).catch(() => [] as string[]));
  for (const [taskId, row] of mediaIndex) {
    if (!row?.poster) continue;                       // 썸네일이 없는 것은 아래 2) 에서 만든다
    if (have.has(path.basename(localPosterPath(taskId)))) { out.had++; continue; }
    todo.push(taskId);
  }
  // 1) NCP 에 있는 썸네일을 로컬로.
  if (todo.length) console.log(`[NCP] 썸네일 ${todo.length}건을 로컬로 받아둡니다 (이미 있음 ${out.had}건)`);
  for (const taskId of todo) {
    try {
      const url = await presignPoster(taskId);
      if (!url) { out.failed++; continue; }
      const r = await fetch(url);
      if (!r.ok) { out.failed++; continue; }
      const body = Buffer.from(await r.arrayBuffer());
      if (body.length < 256) { out.failed++; continue; }   // 빈 응답을 썸네일로 굳히지 않는다
      savePosterLocal(taskId, body) ? out.got++ : out.failed++;
    } catch { out.failed++; }
    await new Promise(r => setTimeout(r, 120));
  }
  // 2) 썸네일이 아예 없는 보관본 — 영상이 NCP 에서 사라지기 전에 지금 만든다(26.10.201~).
  //    26.9.709(9/7) 전에 보관된 것은 서버가 썸네일을 만들지 않았고, 카드가 캡처하는 길은 그 PC 가
  //    영상을 열어 봐야 하고 HEVC 코덱도 있어야 한다. 그대로 두면 보관이 끝나는 날 카드에 글씨만
  //    남는다(2026-10-02 사용자 PC 75건 — 9/4·9/6 보관분, 10/4·10/6 만료). 먼저 사라질 것부터.
  //    보관 기간이 지난 것은 받을 영상이 없으니 보지도 않는다. ffmpeg 이 없는 환경(맥 소스 실행
  //    일부)에서는 아무것도 안 받는다 — 받아 놓고 못 만들면 매 실행 영상만 내려받게 된다.
  const now = Date.now();
  const rescue = [...mediaIndex]
    .filter(([, r]) => r && !r.poster && r.size > 0 && now - r.at < POSTER_RESCUE_WINDOW_MS)
    .sort((a, b) => a[1].at - b[1].at);
  if (rescue.length && !ffmpegPath()) {
    console.warn(`[NCP] 썸네일 없는 보관본 ${rescue.length}건 — ffmpeg 이 없어 만들지 못함`);
  } else if (rescue.length) {
    console.log(`[NCP] 썸네일 없는 보관본 ${rescue.length}건 — 영상이 NCP 에서 사라지기 전에 만듭니다`);
    for (const [taskId, row] of rescue) {
      try {
        const r = await rescuePoster(taskId, row);
        if (r === 'made') out.made++; else if (r === 'fetched') out.got++; else out.failed++;
      } catch (e: any) {
        out.failed++;
        console.warn(`[NCP] 썸네일 만들기 실패 ${taskId}: ${e?.message || e}`);
      }
      await new Promise(r => setTimeout(r, 200));
    }
  }
  console.log(`[NCP] 썸네일 로컬 보관 — 새로 받음 ${out.got}, 새로 만듦 ${out.made}, 이미 있음 ${out.had}, 실패 ${out.failed}`);
  return out;
}

// NCP 보관은 60일 수명 주기로 지워진다(26.12.25 콘솔에서 확인 — 그 전 기록은 30일). 하루 여유를 두고, 그보다 오래된 보관본은 영상이 이미 없다.
const POSTER_RESCUE_WINDOW_MS = 61 * 24 * 60 * 60 * 1000;

/**
 * 썸네일 없는 보관본 하나에 썸네일을 만든다. 다른 PC(같은 영상을 연 팀원)나 지난 실행이 이미
 * 만들어 NCP 에 있으면 받기만 한다. 원본은 이 PC 의 사본이 있으면 그걸, 없으면 NCP 에서 받는다.
 * 만든 것은 makeDerivatives 와 같은 자리(본 영상 옆 .webp)와 로컬 posters/ 에 둔다.
 */
async function rescuePoster(taskId: string, row: IndexRow): Promise<'made' | 'fetched' | 'failed'> {
  const ncp = await ensureNcp();
  if (!ncp) return 'failed';
  const there = await presignPoster(taskId);          // 있으면 색인(poster)도 여기서 고쳐진다
  if (there) {
    const r = await fetch(there);
    if (!r.ok) return 'failed';
    const body = Buffer.from(await r.arrayBuffer());
    return body.length >= 256 && savePosterLocal(taskId, body) ? 'fetched' : 'failed';
  }
  const base = path.join(os.tmpdir(), `seedance-poster-${crypto.randomBytes(6).toString('hex')}`);
  const ext = (row.key.match(/\.[A-Za-z0-9]+$/) || ['.mp4'])[0];
  const tmpSrc = base + ext, out = base + '.webp';
  try {
    let src = row.local && fs.existsSync(row.local) ? row.local : '';
    if (!src) {
      const url = await presignArchived(taskId);
      if (!url) return 'failed';
      const r = await fetch(url);
      if (!r.ok || !r.body) return 'failed';           // 404 = 보관 기간이 이미 끝났다
      await pipeline(Readable.fromWeb(r.body as any), fs.createWriteStream(tmpSrc));
      src = tmpSrc;
    }
    if (!(await makePoster(src, out))) return 'failed';
    const body = fs.readFileSync(out);
    await ncp.client.send(new PutObjectCommand({
      Bucket: ncp.bucket, Key: row.key.replace(/\.[A-Za-z0-9]+$/, '.webp'), Body: body, ContentType: 'image/webp',
    }));
    const cur = mediaIndex.get(taskId);
    if (cur) { cur.poster = true; saveIndex(); }
    savePosterLocal(taskId, body);
    console.log(`[NCP] 썸네일 만듦 ${taskId} — ${(body.length / 1024).toFixed(0)}KB${src === tmpSrc ? ' (NCP 원본에서)' : ''}`);
    return 'made';
  } finally {
    for (const f of [tmpSrc, out]) { try { fs.rmSync(f, { force: true }); } catch { /* 임시 파일 */ } }
  }
}

export function archiveStats() {
  const cur = ncpFromBundle() || ready;   // 게이트웨이 묶음으로 준비된 것도 '준비됨'
  return {
    ready: Boolean(cur),
    bucket: cur?.bucket || null,
    archived: [...mediaIndex.values()].filter(r => !isStub(r)).length,   // 썸네일 자리 줄은 빼고
    pending: queue.size,
    failing: [...queue.values()].filter(j => j.tries > 0).length,
    gaveUp: gaveUp.size, // 링크가 만료돼 되살릴 수 없다고 판단한 건수
  };
}

// ── 포스터(목록 썸네일) ──────────────────────────────────────────────────────
//
// 왜 필요한가: 갤러리 카드가 <video> 를 마운트하면서 영상을 통째로 받는다. 실측으로
// 464장을 훑으면 2.2GB 다. 포스터는 같은 장면을 1280x720 WebP 로 16~34KB 에 담는다
// (실측: 13MB 4K → 34KB, 3.9MB 1080p → 16KB). 카드 폭이 350~400px 이므로 2배 밀도
// 화면에서도 남는 해상도다 — 화질을 깎는 게 아니라, 목록에 원본을 내려받던 게 낭비였다.
//
// ★ 포스터를 NCP 에 두는 이유. 브라우저 캔버스로 뜨는데, 4K HEVC 는 코덱이 없는 PC 에서
//   디코딩이 안 돼 캡처도 안 된다. 로컬에만 두면 그 PC 는 영영 썸네일이 없다. 공유
//   저장소에 두면 코덱이 있는 팀원 PC 가 한 번만 만들어도 전원이 본다. 코덱을 나중에
//   깔아도 마찬가지다 — 실패는 영구적이지 않고, 다음에 볼 때 다시 시도한다.
//
// 키는 영상과 나란히 둔다: {brand}/{폴더}/{taskId}.webp — 폴더는 archiveFolder(id || 이름)

/** 이 영상의 포스터가 이미 있는가 (색인 기준). */
export function hasPoster(taskId: string): boolean {
  return mediaIndex.get(taskId)?.poster === true;
}

/**
 * 포스터 저장. 영상 보관과 달리 실패해도 조용히 넘어간다 — 썸네일은 없으면 불편할 뿐
 * 데이터가 사라지는 게 아니고, 다음에 볼 때 다시 만들면 된다.
 */
export async function putPoster(
  taskId: string, provider: Provider, project: string, body: Buffer, projectId?: string,
): Promise<boolean> {
  const ncp = await ensureNcp();
  if (!ncp) return false;
  // ★ 썸네일은 본 영상 옆에 둔다. 색인에 본 영상이 있으면 그 경로에서 확장자만 바꾼다 — 힌트
  //   이름으로 새로 계산하면 본 영상은 id 폴더에 있는데 썸네일만 이름 폴더로 가는 일이 생긴다.
  //   색인이 없을 때만 폴더 규칙(id || 이름)으로 계산한다.
  const indexed = mediaIndex.get(taskId);
  const key = indexed
    ? indexed.key.replace(/\.[A-Za-z0-9]+$/, '.webp')
    : objectKeyFor(provider, archiveFolder(project, projectId), taskId, '.webp');
  try {
    // 작아서(수십 KB) 스트리밍이 필요 없다 — Buffer 로 바로 올린다.
    await ncp.client.send(new PutObjectCommand({
      Bucket: ncp.bucket, Key: key, Body: body, ContentType: 'image/webp',
    }));
    const row = mediaIndex.get(taskId);
    if (row) { row.poster = true; saveIndex(); }
    else {
      // 영상 보관이 아직/영영 안 된 경우에도 포스터는 남을 수 있다. 그 자리를 만들어 둔다.
      // ★ 자리 줄(stub)이다 — 재생 · 받기 · 보관 큐는 이 줄을 보관본으로 보지 않는다(isStub). 예전엔 보관 도중 이 줄이 생기면
      //   /api/media 가 아직 없는 NCP 객체를 서명해 404 → 카드가 '보관 기간이 지나' 를 띄웠다(26.12.18 HappyWan 큰 영상).
      mediaIndex.set(taskId, {
        key: objectKeyFor(provider, archiveFolder(project, projectId), taskId, '.mp4'),
        bucket: ncp.bucket, size: 0, at: Date.now(), project, ...(projectId ? { projectId } : {}), poster: true, stub: true,
      });
      saveIndex();
    }
    console.log(`[NCP] 포스터 저장 ${key} — ${(body.length / 1024).toFixed(0)}KB`);
    return true;
  } catch (e: any) {
    console.warn(`[NCP] 포스터 저장 실패 ${key}: ${e?.message || e}`);
    return false;
  }
}

/** 포스터 서명 URL. 색인에 없으면 힌트(provider/project)로 직접 찾아본다. */
export async function presignPoster(
  taskId: string, provider?: Provider, project?: string, projectId?: string,
): Promise<string | null> {
  const ncp = await ensureNcp();
  if (!ncp) return null;
  const row = mediaIndex.get(taskId);
  // 색인이 있으면 본 영상 옆 한 자리, 없으면(재설치 등) id 폴더 → 만들 때 이름 폴더 순.
  const candidates = row
    ? [row.key.replace(/\.[A-Za-z0-9]+$/, '.webp')]
    : (provider ? hintKeysFor(provider, project || '', projectId, taskId, '.webp') : []);
  if (!candidates.length) return null;
  let key: string | null = row?.poster ? candidates[0] : null;
  if (!key) {
    // 색인이 모르는 경우 실제로 있는지 확인하고 색인을 되살린다.
    for (const k of candidates) {
      try { await ncp.client.send(new HeadObjectCommand({ Bucket: ncp.bucket, Key: k })); key = k; break; }
      catch { /* 다음 자리 */ }
    }
    if (!key) return null;
    if (row) { row.poster = true; saveIndex(); }
  }
  return getSignedUrl(ncp.client, new GetObjectCommand({ Bucket: ncp.bucket, Key: key }), {
    expiresIn: ncp.presignExpires,
  });
}

/** 재생용 프록시가 준비돼 있는가. 'skipped' 는 원본이 이미 H.264 라 만들 필요가 없던 경우. */
// 이번 실행에서 사본 만들기가 실패한 작업(26.12.18~) — 카드가 기다리기를 멈추게 false 로 답한다. 색인에는 안 적는다(다음 실행의
// 다시 줄 세우기가 한 번 더 해 본다 — 바쁜 PC 의 시간 초과 같은 일시적 실패를 영구로 굳히지 않게).
const previewFailedNow = new Set<string>();
// 옛 조리법 사본이라 다시 만드는 중(26.12.18 검수) — 색인은 preview:true 그대로 두고(pv 없음 → 다음 실행이 다시 본다) 이번 실행에서만 기억한다.
// 예전엔 preview 를 지웠는데, 다시 만들기가 조용히 멈추면(원본 못 받음 · NCP 없음) 아무도 다시 안 봤다.
const previewBadNow = new Set<string>();
// 사본이 아직 필요한가 — 없음(undefined) · 옛 조리법으로 판정됨(previewBadNow).
const previewWanted = (taskId: string, row: IndexRow | undefined) =>
  !!row && !isStub(row) && (row.preview === undefined || (row.preview === true && previewBadNow.has(taskId)));
export function previewState(taskId: string): boolean | 'skipped' | undefined {
  if (previewFailedNow.has(taskId)) return false;
  const p = mediaIndex.get(taskId)?.preview;
  return p === true && previewBadNow.has(taskId) ? undefined : p;   // 다시 만드는 중은 '아직 없음'
}
/** /preview 가 NCP 에서 사본 404 를 받음(수명 규칙이 지움, 26.12.18 검수). 로컬 원본이 있으면 다시 만들고, 없으면 이번 실행에서는 '없음'. */
export function markPreviewMissing(taskId: string) {
  const row = mediaIndex.get(taskId);
  if (row?.preview === true && row.local && fs.existsSync(row.local) && !PERSONAL) {
    previewBadNow.add(taskId);
    enqueueDerivatives(taskId, row.local);
  } else previewFailedNow.add(taskId);
}
/**
 * 사본 표시가 없는 보관본(26.12.18 검수) — 힌트로 되살린 줄 · 다른 PC 가 올린 것. 예전엔 /preview 가 영영 404(state null)라 카드가
 * 40분을 기다렸다. 로컬 원본이 있으면 만들게 줄 세우고, 없으면 NCP 에 사본이 있는지 한 번만 HEAD — 있으면 받아들이고(pv 없음 →
 * previewUsable 이 처음 낼 때 본다) 없으면 이번 실행에서는 '없음'(false).
 */
const previewHeadTried = new Set<string>();
export async function previewLookup(taskId: string): Promise<void> {
  const row = mediaIndex.get(taskId);
  if (PERSONAL || !row || isStub(row) || row.preview !== undefined || previewFailedNow.has(taskId) || derivPending(taskId)) return;
  if (running.has(taskId) || queue.has(taskId)) return;
  if (row.local && fs.existsSync(row.local)) { enqueueDerivatives(taskId, row.local); return; }
  if (previewHeadTried.has(taskId)) return;
  const ncp = await ensureNcp();
  if (!ncp) return;   // 지금 못 물음 — 다음 요청에
  previewHeadTried.add(taskId);
  try {
    // 사본은 makeDerivatives 가 올리는 자리(ncp.bucket · 마스터 key 의 .preview.mp4) — presignPreview 와 같다.
    const head = await ncp.client.send(new HeadObjectCommand({ Bucket: ncp.bucket, Key: row.key.replace(/\.[A-Za-z0-9]+$/, '.preview.mp4') }));
    if ((Number(head.ContentLength) || 0) > 1024) {
      const cur = mediaIndex.get(taskId);
      if (cur && cur.preview === undefined) { cur.preview = true; saveIndex(); }
      return;
    }
  } catch (e: any) {
    // 없음(404)만 '없음' 으로 — 잠깐 못 물은 것(네트워크 · 5xx)은 다음 요청에 다시.
    if (e?.$metadata?.httpStatusCode !== 404 && e?.name !== 'NotFound') { previewHeadTried.delete(taskId); return; }
  }
  previewFailedNow.add(taskId);
}

/** 프록시 서명 URL. 없으면 null — 호출부는 마스터로 넘어간다. */
export async function presignPreview(taskId: string): Promise<string | null> {
  const row = mediaIndex.get(taskId);
  if (!row || row.preview !== true) return null;
  const ncp = await ensureNcp();
  if (!ncp) return null;
  const key = row.key.replace(/\.[A-Za-z0-9]+$/, '.preview.mp4');
  return getSignedUrl(ncp.client, new GetObjectCommand({ Bucket: ncp.bucket, Key: key }), {
    expiresIn: ncp.presignExpires,
  });
}

/**
 * 사본을 내도 되나(26.12.18~). 26.12.18 전 사본은 원본 모양을 따라 High 10(4K HEVC Main10) · High 4:4:4(ProRes 4444)로
 * 나와 크롬이 못 풀었다 — 사본이 있어도 화면이 안 나온 까닭. 판(pv)이 없는 사본은 처음 낼 때 한 번 머리만 읽어 보고
 * (로컬이면 디스크, 아니면 NCP — ffmpeg 이 moov 만 읽는다), 못 푸는 모양이면 지우고 다시 만들게 줄 세운 뒤 false 를 준다.
 * 그동안 카드는 '사본 만드는 중' 으로 기다린다. 읽지 못하면 예전처럼 낸다(true).
 */
const previewChecks = new Map<string, Promise<boolean>>();
export function previewUsable(taskId: string): Promise<boolean> {
  const row = mediaIndex.get(taskId);
  if (!row || row.preview !== true) return Promise.resolve(false);
  // 이미 판정 — 다시 만드는 중 · 못 만듦 · NCP 에서 사라짐(이번 실행). 같은 404 를 NCP 에 또 묻지 않는다.
  if (previewBadNow.has(taskId) || previewFailedNow.has(taskId)) return Promise.resolve(false);
  if (row.pv === PREVIEW_V) return Promise.resolve(true);
  const running0 = previewChecks.get(taskId);
  if (running0) return running0;
  const p = (async () => {
    const lp = localPreviewPath(taskId);
    const src = fs.existsSync(lp) ? lp : await presignPreview(taskId);
    if (!src) return true;
    const ok = await previewLooksPlayable(src);
    const cur = mediaIndex.get(taskId);
    if (ok === null || !cur) return true;
    if (ok) { cur.pv = PREVIEW_V; saveIndex(); return true; }
    previewBadNow.add(taskId);   // 색인은 그대로(preview:true · pv 없음) — 다시 만들기가 멈춰도 다음 실행이 다시 본다
    try { fs.rmSync(lp, { force: true }); } catch { /* 다음에 */ }
    console.log(`[NCP] 옛 재생용 사본이 크롬이 못 푸는 모양(10비트 · 4:4:4)이라 다시 만듭니다 ${taskId}`);
    enqueueDerivatives(taskId, '', true);
    return false;
  })().catch(() => true).finally(() => previewChecks.delete(taskId));
  previewChecks.set(taskId, p);
  return p;
}

// ── 파생물 줄(26.12.18~) ──────────────────────────────────────────────────────
// 보관 줄과 따로 돈다 — 보관은 다음 영상을 받으러 가고, 사본은 여기서 하나씩. ffmpeg 은 transcode.ts 가 앱 전체에서 한 번에 하나만
// 돌린다(runHeavy) — 줄이 둘이어도 PC 가 인코딩 둘을 같이 돌리지 않는다. 메모리 줄이다(끄면 사라짐 — 켤 때 initNcpQueue 가 다시 줄 세운다).
type DerivJob = { taskId: string; local: string; fetchMaster: boolean };
const derivQueue: DerivJob[] = [];
let derivRunning = false;
let derivActive = '';   // 지금 만드는 작업 — 겹침 거르기에 같이 본다(켤 때 다시 줄 세우기가 두 번 만들지 않게)
const derivPending = (taskId: string) => derivActive === taskId || derivQueue.some(j => j.taskId === taskId);
function enqueueDerivatives(taskId: string, local: string, fetchMaster = false) {
  if (PERSONAL) return;
  if (derivPending(taskId)) return;
  derivQueue.push({ taskId, local, fetchMaster });
  void runDerivatives();
}
async function runDerivatives() {
  if (derivRunning) return;
  derivRunning = true;
  try {
    for (let job; (job = derivQueue.shift());) {
      derivActive = job.taskId;
      try {
        const row = mediaIndex.get(job.taskId);
        if (!row || isStub(row)) continue;
        let local = job.local && fs.existsSync(job.local) ? job.local : (row.local && fs.existsSync(row.local) ? row.local : '');
        if (!local && job.fetchMaster && previewWanted(job.taskId, row)) local = await fetchMasterToCache(job.taskId, row);
        if (local) await makeDerivatives(job.taskId, local, row.key);
      } catch (e: any) { console.warn(`[NCP] 파생물 실패 ${job.taskId}: ${e?.message || e}`); }
      finally {
        // 사본이 아직 필요한데 못 만들었다(원본 없음 · NCP 없음 · ffmpeg 실패) — 이번 실행에서는 카드가 기다리기를 멈추게(다음 실행에 다시).
        if (previewWanted(job.taskId, mediaIndex.get(job.taskId)) && !fs.existsSync(localPreviewPath(job.taskId))) previewFailedNow.add(job.taskId);
        derivActive = '';
      }
    }
  } finally { derivRunning = false; }
}

/** 옛 사본을 다시 만들 원본 — 이 PC 에 사본이 없으면 NCP 에서 media-cache 로 받아 로컬 사본으로 삼는다(30일 정리를 같이 탄다). */
async function fetchMasterToCache(taskId: string, row: IndexRow): Promise<string> {
  const url = await presignArchived(taskId);
  if (!url) return '';
  const safe = String(taskId).replace(/[^A-Za-z0-9._-]/g, '') || 'unknown';
  const ext = (row.key.match(/\.[A-Za-z0-9]{1,5}$/) || ['.mp4'])[0];
  const local = path.join(CACHE_DIR, `${safe}${ext}`);
  if (fs.existsSync(local)) return local;
  const part = `${local}.part`;
  const g = stallGuard(STALL_MS, '보관본 받기');
  try {
    const r = await fetch(url, { signal: g.signal });
    if (!r.ok || !r.body) return '';   // 404 = 보관 기간이 이미 끝났다
    await pipeline(Readable.fromWeb(r.body as any), g.tap, fs.createWriteStream(part));
  } catch (e: any) {
    try { fs.rmSync(part, { force: true }); } catch { /* 임시 */ }
    console.warn(`[NCP] 보관본 받기 실패 ${taskId}: ${e?.message || e}`);
    return '';
  } finally { g.done(); }
  fs.renameSync(part, local);
  const cur = mediaIndex.get(taskId);
  if (cur) { cur.local = local; saveIndex(); }
  return local;
}

/**
 * 마스터를 올린 뒤 파생물(포스터·프록시)을 만들어 함께 올린다.
 *
 * 마스터 보관과 분리해서 실패를 격리한다 — 파생물이 안 만들어져도 원본은 이미 안전하고,
 * 다음에 다시 시도하면 된다. 그래서 여기서 던지지 않는다.
 */
async function makeDerivatives(taskId: string, local: string, key: string) {
  const ncp = await ensureNcp();
  if (!ncp) return;
  const row = mediaIndex.get(taskId);
  const base = local.replace(/\.[A-Za-z0-9]+$/, '');

  if (!row?.poster) {
    const out = `${base}.poster.webp`;
    try {
      if (await makePoster(local, out)) {
        await ncp.client.send(new PutObjectCommand({
          Bucket: ncp.bucket, Key: key.replace(/\.[A-Za-z0-9]+$/, '.webp'),
          Body: fs.readFileSync(out), ContentType: 'image/webp',
        }));
        const r = mediaIndex.get(taskId); if (r) { r.poster = true; saveIndex(); }
        console.log(`[NCP] 포스터 ${(fs.statSync(out).size / 1024).toFixed(0)}KB`);
      }
      // 만든 김에 로컬에도 남긴다. 예전에는 올리고 곧바로 지웠는데, 그러면 NCP 에서
      // 영상이 만료될 때 썸네일도 함께 사라져 아무것도 안 남는다.
      if (fs.existsSync(out)) savePosterLocal(taskId, fs.readFileSync(out));
    } catch (e: any) { console.warn('[NCP] 포스터 업로드 실패:', e?.message); }
    finally { try { fs.rmSync(out, { force: true }); } catch {} }
  }

  if (previewWanted(taskId, row)) {
    // 26.12.18~ 사본은 media-cache 에 남긴다(localPreviewPath — /preview 가 디스크에서 바로 낸다). .part 로 만들고, NCP 에 올린 뒤에
    // 이름을 바꾼다 — 화면이 '사본 있음' 을 보는 때가 색인(preview: true)과 같게. 올리기가 실패해도 이름은 바꾼다(이 PC 에서는 튼다).
    const final = localPreviewPath(taskId), part = `${final}.part`;
    try {
      // 지난번에 만들고 못 올린 사본이 있으면 다시 만들지 않고 올리기만.
      const r0 = fs.existsSync(final) ? 'made' : (fs.rmSync(part, { force: true }), await makePreview(local, part));
      const r = mediaIndex.get(taskId);
      if (r0 === 'skipped') {
        if (r) { r.preview = 'skipped'; delete r.pv; saveIndex(); }
        previewBadNow.delete(taskId);
        console.log('[NCP] 프록시 불필요 (원본이 이미 8비트 H.264 · 1080 이하 · SDR)');
      } else if (r0 === 'failed') {
        previewFailedNow.add(taskId);   // 카드는 '사본 없음' 으로 기다리기를 멈춘다(색인은 그대로 — 다음 실행에 다시)
      } else {
        const file = fs.existsSync(part) ? part : final;
        const size = fs.statSync(file).size;
        let uploaded = false;
        try {
          await ncp.client.send(new PutObjectCommand({
            Bucket: ncp.bucket, Key: key.replace(/\.[A-Za-z0-9]+$/, '.preview.mp4'),
            Body: fs.readFileSync(file), ContentType: 'video/mp4',
          }));
          uploaded = true;
        } catch (e: any) { console.warn('[NCP] 프록시 업로드 실패:', e?.message); }
        if (file === part) fs.renameSync(part, final);
        const cur = mediaIndex.get(taskId);
        if (cur && uploaded) { cur.preview = true; cur.pv = PREVIEW_V; saveIndex(); previewBadNow.delete(taskId); }
        previewFailedNow.delete(taskId);
        console.log(`[NCP] 프록시 ${(size / 1048576).toFixed(1)}MB (8비트 H.264 High · 어디서나 재생)${uploaded ? '' : ' — 이 PC 에만'}`);
      }
    } catch (e: any) { console.warn('[NCP] 프록시 실패:', e?.message); }
    finally { try { fs.rmSync(part, { force: true }); } catch {} }
  }
}
