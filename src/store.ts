import { create } from 'zustand';
import { persist, type PersistStorage, type StorageValue } from 'zustand/middleware';
import { v4 as uuidv4 } from 'uuid';
import { get, set, del, keys, createStore, promisifyRequest, entries as idbEntries, clear as idbClear } from 'idb-keyval';
import { RECORDS_DB, RECORDS_STORE, planRecords, assembleRecords, type Written } from './lib/state-records';
import { showNotification, setCachedBlob, getCachedBlob, downloadViaProxy, buildDownloadFilename, API_LIMITS, storeLibraryImage, syncLibraryBackup, createThumbnail, makeJpegPreview, MAX_CACHE_BYTES, totalDurationError, videoPxLabel, fitsRatioList } from './lib/utils';
import { isAssetUri } from './lib/byteplus-asset';
import type { MediaShape } from './lib/utils';
import { MODEL_GRANTS, FOUR_K_GRANTS, resolveModelId , brandOf } from './lib/model-access';
import { PERSONAL, PERSONAL_BILLING, BACKUP_FOLDER } from './lib/edition';
import { klSoonName } from './lib/kling';
import { atlasHasModel, isAtlasTaskId, ATLAS_DRAFT_DAYS, ATLAS_MM, ATLAS_MUSE } from './lib/atlas';
import { createBackupClock } from './lib/backup-clock';
import { buildSettingsPayload, type SettingsPayload } from './lib/settings-box';
import { pointAt, openAt, focusSlot, swapSides, closeSlot, afterRemoval, sanitizeSplit, repairSplit, splitValid, visibleProjectIds, type SplitLayout, type PaneSide, type PaneSlot, type PaneState } from './lib/split';

// Debounced IndexedDB storage — prevents lag from writing large base64 data on every state change
let writeTimer: ReturnType<typeof setTimeout> | null = null;
let pendingDraftOnly = false;   // 기다리는 저장이 작성 중 글만 바뀐 것인가(늦게 써도 되는가)
const DEBOUNCE_MS = 1500;
// Latest snapshot waiting for the debounce timer. Kept so critical updates
// (e.g. downloadedAt) and window-hide/quit can flush to disk immediately —
// otherwise a quit within DEBOUNCE_MS silently drops the write.
// Holds the partialized state OBJECT (immutable zustand snapshot), NOT a string:
// JSON.stringify of the whole blob (projects + base64 elementAssets, easily MBs)
// used to run synchronously on EVERY set() — each settings commit froze frames.
// Serialization now happens only at flush time, at most once per debounce window.
let pendingWrite: { name: string; value: StorageValue<unknown> } | null = null;

// ─── 저장 직렬화 — 바뀐 카드만(26.10.2004) ────────────────────────────────────────────────────────────────
// 기록 전체(카드마다 썸네일 · 설정, 실측 33MB)를 저장할 때마다 JSON.stringify 하면 641장 프로젝트에서 한 번에 ≈230ms(그다음 IDB
// put ≈170ms)였다 — 작성 중 글이 프로젝트 안에 있어 타자를 멈출 때마다(0.5초) 그만큼 화면이 멈췄다(2026-10-21 실측, 나누기와 무관).
// 메시지는 불변 갱신이라(바꾸면 새 객체 — 제자리 수정 0건, §7 '저장 칸 제자리 수정 금지') 안 바뀐 메시지는 같은 객체다. 그
// 객체의 JSON 문자열을 기억해 두고 바뀐 것만 다시 만든다. ★ 결과는 JSON.stringify(value) 와 바이트까지 같아야 한다 — 칸 순서
// (Object.keys = JSON.stringify 순서) · undefined/함수 칸 빼기 · 배열의 undefined → null 을 그대로 따른다. 개발 모드에서는 매번
// JSON.stringify 와 견줘 다르면 크게 알린다(누가 메시지를 제자리에서 고치면 여기서 잡힌다).
const msgJson = new WeakMap<object, string>();
const jsonOf = (v: unknown): string | undefined => JSON.stringify(v);
const cachedMsgJson = (m: unknown): string => {
  if (!m || typeof m !== 'object') return jsonOf(m) ?? 'null';
  let out = msgJson.get(m as object);
  if (out === undefined) { out = jsonOf(m) ?? 'null'; msgJson.set(m as object, out); }
  return out;
};
// 조각을 한 배열에 모아 마지막에 한 번만 잇는다 — 단계마다 문자열을 이어 붙이면 수십 MB 를 여러 번 복사한다(운영 빌드 실측:
// 그렇게 짰을 때 조립만 ≈140ms).
// 시험이 JSON.stringify 와 견줄 수 있게 내보낸다(persist-test.mjs).
export function persistJson(value: StorageValue<unknown>): string {
  const st = (value as any)?.state;
  if (!st || typeof st !== 'object' || !Array.isArray(st.projects) || typeof (value as any).toJSON === 'function' || typeof st.toJSON === 'function') return JSON.stringify(value);
  const parts: string[] = [];
  const emitJson = (v: unknown): boolean => { const s = jsonOf(v); if (s === undefined) return false; parts.push(s); return true; };
  // 객체 — 칸 순서는 Object.keys(= JSON.stringify 순서), 값이 undefined · 함수인 칸은 이름째 뺀다.
  const emitObject = (o: Record<string, unknown>, emitField: (k: string, v: unknown) => boolean) => {
    parts.push('{');
    let first = true;
    for (const k of Object.keys(o)) {
      const mark = parts.length;
      parts.push(first ? '' : ',', JSON.stringify(k), ':');
      if (emitField(k, o[k])) first = false; else parts.length = mark;
    }
    parts.push('}');
  };
  const emitArray = (arr: unknown[], emitItem: (x: unknown) => void) => {
    parts.push('[');
    for (let i = 0; i < arr.length; i++) { if (i) parts.push(','); emitItem(arr[i]); }
    parts.push(']');
  };
  const emitProject = (p: any) => {
    if (!p || typeof p !== 'object' || !Array.isArray(p.messages) || typeof p.toJSON === 'function') { parts.push(jsonOf(p) ?? 'null'); return; }
    emitObject(p, (k, v) => { if (k !== 'messages') return emitJson(v); emitArray(v as unknown[], m => parts.push(cachedMsgJson(m))); return true; });
  };
  emitObject(value as any, (k, v) => {
    if (k !== 'state') return emitJson(v);
    emitObject(st, (k2, v2) => { if (k2 !== 'projects') return emitJson(v2); emitArray(v2 as unknown[], emitProject); return true; });
    return true;
  });
  const out = parts.join('');
  if ((import.meta as unknown as { env?: { DEV?: boolean } }).env?.DEV) {
    const full = JSON.stringify(value);
    if (full !== out) {
      console.error('[Persist] 빠른 직렬화가 JSON.stringify 와 다름 — 메시지를 제자리에서 고친 곳이 있다. 이번엔 전체로 저장.');
      return full;
    }
  }
  return out;
}
// 26.11.1802~ 앱 안 저장(IDB)은 아래 카드별 칸으로 간다. persistJson 은 문서 폴더 백업(한 파일 — 모양 그대로)이 쓴다.

// ─── 앱 안 저장 = 카드마다 한 칸 (26.11.1802~, 이유는 lib/state-records.ts 머리말) ──────────────────────────────
const recordsStore = createStore(RECORDS_DB, RECORDS_STORE);
// 디스크의 칸이 지금 무엇인가. 읽어 온 칸(getItem)이나 마지막으로 끝난 저장이 채운다.
let written: Written = { root: null, msgs: new Map() };
// 디스크의 칸이 지금 기록과 맞는지 모름 — 처음 켬 · 옛 한 덩어리 키에서 읽음 · 백업에서 되살림 · 칸을 못 읽음. 그러면 다음 저장은
// 칸을 비우고 통째로 쓴 뒤 옛 키를 지운다(한 번).
let recordsNeedFull = true;
// 읽을 때 본, root 가 가리키지 않는 칸 — 다음 저장 때 지운다.
let strayKeys: string[] = [];
// 통째 저장이 끝났는데 옛 한 덩어리 키를 아직 못 지움 — 저장마다 다시 지운다.
let legacyKeyPending = false;
// 저장은 한 줄로 — 앞 저장이 끝나야(written 이 맞아야) 다음 저장의 '바뀐 것' 을 고를 수 있다.
let stateWriteChain: Promise<void> = Promise.resolve();
// 마지막 저장이 화면(메인 스레드)을 붙든 시간. 느렸으면 다음 저장을 늦춘다(setItem).
let lastSaveSyncMs = 0;
const SLOW_SAVE_MS = 150;
const SLOW_DEBOUNCE_MS = 4000;
let lastSaveFailNoticeAt = 0;

function writeState(name: string, value: StorageValue<unknown>): Promise<void> {
  stateWriteChain = stateWriteChain.catch(() => {}).then(() => writeStateNow(name, value));
  return stateWriteChain;
}

async function writeStateNow(name: string, value: StorageValue<unknown>): Promise<void> {
  if (persistBlocked) return;   // 읽지 못한 기록을 지키는 중
  const full = recordsNeedFull;
  const t0 = performance.now();
  let plan;
  try {
    plan = planRecords(value, written, cachedMsgJson, full);
  } catch (err: any) {
    // 카드 하나가 512MB(V8 글자 한도)를 넘을 일은 없다 — 이상한 프로젝트를 통째로 root 에 넣는 길에서만 가능. 조용히 멎지 않게 알린다.
    console.error('[Persist] state serialize failed — NOT SAVED:', err?.message || err);
    window.dispatchEvent(new CustomEvent('seedance:toast', { detail: { ok: false,
      msg: '기록이 너무 커져서 저장하지 못했습니다. 오래된 프로젝트를 정리해 주세요 — 지금 작업분이 다음 실행 때 사라질 수 있습니다.' } }));
    return;
  }
  const dels = full ? [] : [...plan.dels, ...strayKeys];
  if (!full && !plan.puts.length && !dels.length) { written = { root: plan.rootJson, msgs: plan.next }; return; }
  const strays = new Set(strayKeys);
  let syncMs = performance.now() - t0;
  try {
    await recordsStore('readwrite', (s) => {
      const t1 = performance.now();
      if (full) s.clear();
      for (const [k, v] of plan.puts) s.put(v, k);
      for (const k of dels) s.delete(k);
      syncMs += performance.now() - t1;
      return promisifyRequest(s.transaction);
    });
  } catch (err: any) {
    // 한 트랜잭션이라 실패하면 아무것도 안 들어갔다. written 을 그대로 두니 다음 저장이 같은 것을 다시 고른다.
    lastSaveSyncMs = syncMs;
    console.error('[Persist] 저장 실패 — 다음 저장 때 다시:', err?.name || '', err?.message || err);
    if (Date.now() - lastSaveFailNoticeAt > 10 * 60 * 1000) {
      lastSaveFailNoticeAt = Date.now();
      window.dispatchEvent(new CustomEvent('seedance:toast', { detail: { ok: false,
        msg: `작업 기록을 앱 안에 저장하지 못했어요(${String(err?.name || err?.message || err).slice(0, 60)}). 디스크 공간을 확인해 주세요 — 계속 다시 시도합니다.` } }));
    }
    return;
  }
  lastSaveSyncMs = syncMs;
  written = { root: plan.rootJson, msgs: plan.next };
  strayKeys = full ? [] : strayKeys.filter((k) => !strays.has(k));
  if (full) {
    recordsNeedFull = false;
    legacyKeyPending = true;
    console.log(`[Persist] 카드별 칸으로 통째 저장: ${plan.puts.length}칸, ${Math.round(syncMs)}ms`);
  }
  // 옛 한 덩어리 키는 이제 낡았다 — 남겨 두면 다음에 켤 때 '더 새 것' 으로 읽힌다(getItem). 칸이 다 들어간 뒤에만 지운다.
  if (legacyKeyPending) {
    try { await del(name); legacyKeyPending = false; } catch (e) { console.warn('[Persist] 옛 키를 지우지 못함(다음 저장 때 다시):', e); }
  }
}

// 작성 중 글(draftPrompt)만 바뀐 저장인가 — 그러면 늦게(DRAFT_DEBOUNCE_MS) 써서 타자 중에 저장이 끼지 않게. 창을 숨기거나 끌 때는
// 바로 쓴다(flushPersist). 바뀐 프로젝트에서 draftPrompt 말고 다른 칸이 하나라도 바뀌었으면(카드 · 설정 · 레퍼런스) 평소처럼.
const DRAFT_DEBOUNCE_MS = 8000;
function onlyDraftsChanged(prev: any, next: any): boolean {
  if (!prev || !next || typeof prev !== 'object' || typeof next !== 'object') return false;
  const keys = Object.keys(next);
  if (keys.length !== Object.keys(prev).length) return false;
  for (const k of keys) if (k !== 'projects' && !Object.is(prev[k], next[k])) return false;
  const a: any[] = prev.projects, b: any[] = next.projects;
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
  let changed = 0;
  for (let i = 0; i < b.length; i++) {
    if (a[i] === b[i]) continue;
    if (!a[i] || !b[i] || a[i].id !== b[i].id) return false;
    const pk = Object.keys(b[i]);
    for (const k of pk) if (k !== 'draftPrompt' && !Object.is(a[i][k], b[i][k])) return false;
    for (const k of Object.keys(a[i])) if (k !== 'draftPrompt' && !(k in b[i])) return false;
    changed++;
  }
  return changed > 0;
}
// 마지막으로 저장하러 넘긴 상태와 그때의 어셋 목록 — 같은 것을 다시 쓰지 않게(setItem 주석).
let lastPersistedState: unknown = null;
let lastElementsSeen: unknown = undefined;
// 저장할 상태의 최상위 칸이 모두 같은 참조인가 — store 는 불변 갱신이라 이것으로 '바뀐 것 없음' 을 안다.
function sameTopLevel(a: any, b: any): boolean {
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  const ka = Object.keys(a);
  if (ka.length !== Object.keys(b).length) return false;
  for (const k of ka) if (!Object.is(a[k], b[k])) return false;
  return true;
}

// External backup mirror to Documents/Freewill Seedance Backup/seedance-backup.json.
// Survives any userData loss (app-name rename, uninstall+reinstall, AppData cleanup).
// Longer debounce than IDB so we don't churn the disk during heavy editing.
// 언제 쓸지는 backupClock(아래 runBackup 옆)이 정한다 — src/lib/backup-clock.ts.
const BACKUP_DEBOUNCE_MS = 5 * 60 * 1000;
// 아무리 바빠도 백업에 안 들어간 변화가 '처음' 생기고 이만큼 지나면 쓴다(26.10.701~ 처음부터 센다).
// 순수 디바운스만 두면 쉬지 않고 작업하는 동안 백업이 한 번도 안 일어난다.
const BACKUP_MAX_AGE_MS = 15 * 60 * 1000;
// 이만큼 밀리면 화면에 알린다 — 디스크가 꽉 찼거나 폴더 권한처럼 앱 혼자 못 고치는 경우다.
const BACKUP_LAG_NOTICE_MS = 45 * 60 * 1000;
// Last library payload we successfully mirrored. The library is ~500MB, so re-writing it
// every 5 minutes when nothing changed would grind the disk for no reason.
let lastBackedUpElements: string | null = null;

// ─── Element library: its own IndexedDB key ───
// elementAssets carry FULL-RESOLUTION base64 images (~12MB each; measured 368MB for
// 29 images). While they sat inside the main persisted blob, EVERY ordinary write
// (a poll status change, a settings tweak, a new message) had to re-serialize the
// whole ~385MB — a multi-second main-thread freeze, which is what made the app feel
// permanently laggy. They now live in a dedicated key that is written ONLY when the
// library itself changes, so ordinary writes serialize ~17MB instead.
// The images themselves are untouched (still full-res base64), so send / share /
// import / 원본 복사 behave exactly as before.
const ELEMENTS_KEY = 'seedance-element-assets';   // v1: the whole library as ONE string

// ── v2: the library, split across keys ───────────────────────────────────────
// v1 died at a hard wall: V8 caps a single string at 512MB, and the library reached
// 505.9MB (98.8%). Past that, JSON.stringify throws and NOTHING saves — silently, since
// the throw happens synchronously inside a timer. Raising a limit was never an option;
// the limit is in the engine.
// v2 never builds a whole-library string. Assets are serialized ONE AT A TIME (~12MB
// each) and packed into chunks under CHUNK_MAX, so the size of the library stops
// mattering. Same reason restore can stream: a chunk goes straight from file to IDB as
// a string, never parsed into a 500MB object graph on the way.
const ELEMENTS_MANIFEST = 'seedance-elements-manifest';
const ELEMENTS_CHUNK = 'seedance-elements-chunk-';
const CHUNK_MAX = 32 * 1024 * 1024;   // 32MB — far below every ceiling, ~16 chunks at today's size
type ElementsManifest = { v: 2; chunks: number; count: number; savedAt: number };

// Serializes writes. A save can take a while across N keys; a second one starting
// mid-flight could interleave chunk writes and leave a manifest describing a library
// that never existed on disk.
let elementsWriteChain: Promise<void> = Promise.resolve();

// Serialize one asset at a time and pack the pieces into JSON arrays under CHUNK_MAX.
// Never builds a string for the whole library, which is the entire point — that string
// is what hit V8's 512MB wall. Shared by the IDB write and the Documents backup so the
// two can never disagree about how the library is split.
function buildElementChunks(assets: ElementAsset[]): string[] {
  const parts: string[] = [];
  let cur: string[] = [], curLen = 0;
  for (const a of assets) {
    const one = JSON.stringify(a);      // one asset at a time — always well under any limit
    if (curLen + one.length > CHUNK_MAX && cur.length) {
      parts.push('[' + cur.join(',') + ']');
      cur = []; curLen = 0;
    }
    cur.push(one); curLen += one.length;
  }
  if (cur.length) parts.push('[' + cur.join(',') + ']');
  return parts;
}

async function writeElementsChunked(assets: ElementAsset[]): Promise<void> {
  const parts = buildElementChunks(assets);

  for (let i = 0; i < parts.length; i++) await set(ELEMENTS_CHUNK + i, parts[i]);
  // Manifest LAST: until it lands, a half-finished write is simply not visible, and the
  // reader keeps using whatever was there before.
  const man: ElementsManifest = { v: 2, chunks: parts.length, count: assets.length, savedAt: Date.now() };
  await set(ELEMENTS_MANIFEST, JSON.stringify(man));
  // Drop chunks left over from a previously longer library — ALL of them. This used to sweep
  // only the next 40 indices, which was enough while the library only ever grew or shrank a
  // little. 26.9.3001 의 원본 옮기기는 목록을 53조각 → 1조각으로 한 번에 줄인다 — 40개만 지우면
  // 41~52번(약 300MB)이 영영 남았다(격리 실측 2026-09-30). 키 목록을 한 번 읽어 전부 지운다.
  try {
    for (const k of await keys()) {
      const m = typeof k === 'string' ? /^seedance-elements-chunk-(\d+)$/.exec(k) : null;
      if (m && Number(m[1]) >= parts.length) await del(k);
    }
  } catch { /* 다음 저장 때 다시 */ }
  // Only now is the v1 blob redundant. Removing it reclaims ~500MB and stops the next
  // launch from having two sources of truth.
  try { if (await get(ELEMENTS_KEY)) await del(ELEMENTS_KEY); } catch { /* leave it */ }
}

async function readElementsChunked(): Promise<ElementAsset[] | null> {
  const raw = await get(ELEMENTS_MANIFEST);
  if (!raw) return null;
  const man = JSON.parse(raw) as ElementsManifest;
  const out: ElementAsset[] = [];
  for (let i = 0; i < man.chunks; i++) {
    const part = await get(ELEMENTS_CHUNK + i);
    if (!part) throw new Error(`element chunk ${i}/${man.chunks} missing`);
    out.push(...(JSON.parse(part) as ElementAsset[]));
  }
  if (out.length !== man.count) {
    console.warn(`[Elements] manifest says ${man.count} but ${out.length} loaded — using what loaded.`);
  }
  return out;
}

let elementsTimer: ReturnType<typeof setTimeout> | null = null;
let pendingElements: ElementAsset[] | null = null;
// Last array reference we persisted. Every mutation (add / update / delete /
// deleteCollection / import) builds a NEW array, so a reference check catches all
// of them — no per-action wiring to forget.
let lastElements: ElementAsset[] | null = null;

function scheduleElementsSave(assets: ElementAsset[]) {
  pendingElements = assets;
  if (elementsTimer) clearTimeout(elementsTimer);
  elementsTimer = setTimeout(() => {
    const a = pendingElements; pendingElements = null;
    if (a) void saveElements(a);
  // 원본 옮기는 중에는 어셋 하나 끝날 때마다 목록이 바뀐다. 그때마다 아직 base64 가 남은 무거운
  // 목록을 통째로 쓰지 않도록, 옮기기가 잠잠해진 뒤(=대개 다 끝난 뒤) 한 번만 쓴다.
  }, libMigrating ? 10_000 : DEBOUNCE_MS);
}

// ─── 어셋 라이브러리 원본 → 파일 (26.9.3001~) ───────────────────────────────────
// 옛 어셋은 원본을 base64(url)로 스토어에 들고 있다 — 112개에 1.38GB, 그게 렌더러를 죽였다
// (2026-09-28, 최대 5.5GB). 하나씩 서버 라이브러리 폴더에 파일로 넣고, 서버가 받은 크기가 보낸
// 크기와 같을 때만 url 을 뗀다. 중간에 앱을 꺼도 안 옮겨진 것은 url 이 그대로라 다음 실행에 이어서
// 한다. 공유 팩을 가져와도 같은 길로 들어온다(가져온 어셋은 url 을 들고 온다).
// 백업: 원본 파일이 백업 폴더에 먼저 들어가야(syncLibraryBackup) 목록 백업이 새 모양으로 바뀐다
// (runBackup). 그 전까지 백업 폴더의 옛 목록(원본 base64 포함)은 그대로 남아 있다.
const isLegacyImage = (im: ElementImage) => !im.libId && typeof im.url === 'string' && im.url.startsWith('data:');
// 썸네일이 이보다 크면 원본이 썸네일 자리에 들어앉은 것이다(썸네일 없는 공유 팩) — 새로 만든다.
const THUMB_SANE_MAX = 300 * 1024;

let libMigrating = false;
let libMigrateAgain = false;
let libMigrateTimer: ReturnType<typeof setTimeout> | null = null;

function scheduleLibraryMigration(delay = 1500) {
  if (libMigrateTimer) clearTimeout(libMigrateTimer);
  libMigrateTimer = setTimeout(() => { libMigrateTimer = null; void migrateLibraryImages(); }, delay);
}

function extForMime(type: string): string {
  if (type === 'image/jpeg') return '.jpg';
  if (type === 'image/webp') return '.webp';
  if (type === 'image/gif') return '.gif';
  if (type === 'image/bmp') return '.bmp';
  return '.png';
}

async function migrateLibraryImages(): Promise<void> {
  if (libMigrating) { libMigrateAgain = true; return; }
  libMigrating = true;
  let moved = 0, failed = 0;
  try {
    do {
      libMigrateAgain = false;
      const pending = useAppStore.getState().elementAssets.filter(a => a.images.some(isLegacyImage));
      for (const a of pending) {
        const done = new Map<string, ElementImage>();
        for (const im of a.images) {
          if (!isLegacyImage(im)) continue;
          try {
            const blob = await (await fetch(im.url!)).blob();
            const name = im.file_name || `element${extForMime(blob.type)}`;
            const libId = await storeLibraryImage(blob, name);   // 원본 저장 + 크기 확인 + 미리보기
            let thumbnailUrl = im.thumbnailUrl;
            if (!thumbnailUrl || thumbnailUrl.length > THUMB_SANE_MAX) {
              thumbnailUrl = await createThumbnail(new File([blob], name, { type: blob.type }), 256);
            }
            const { url: _movedToDisk, ...rest } = im;
            done.set(im.id, { ...rest, libId, thumbnailUrl });
            moved++;
          } catch (err) {
            failed++;
            console.warn(`[Library] '${a.name}' 이미지 옮기기 실패 — 원본을 그대로 두고 다음에 다시 한다:`, err);
          }
        }
        if (done.size) {
          // 옮기는 사이 사용자가 이 어셋을 고쳤을 수 있다 — 지금 상태에서 옮긴 이미지만 바꾼다.
          useAppStore.setState(s => ({
            elementAssets: s.elementAssets.map(x => x.id !== a.id ? x
              : { ...x, images: x.images.map(im => done.get(im.id) ?? im) }),
          }));
        }
      }
    } while (libMigrateAgain);
  } finally {
    libMigrating = false;
  }
  if (moved || failed) {
    console.log(`[Library] 원본 ${moved}장을 파일로 옮김${failed ? `, ${failed}장 실패(다음에 다시)` : ''}`);
    // 옮긴 원본을 바로 백업 폴더에도 넣는다 — 다음 백업 주기(최대 15분)까지 한 곳에만 있지 않게.
    const ids = [...new Set(useAppStore.getState().elementAssets.flatMap(x => x.images.map(i => i.libId).filter(Boolean) as string[]))];
    if (ids.length) void syncLibraryBackup(ids);
    // 옮기는 동안 미뤄 둔 목록 저장을 지금 한다(가벼워진 목록으로).
    if (pendingElements) scheduleElementsSave(pendingElements);
  }
}

// The one write path. Chunked, serialized against itself, and loud on failure — the v1
// version threw synchronously inside a timer, which no .catch could see, so saving just
// stopped without a word.
function saveElements(assets: ElementAsset[]): Promise<void> {
  if (persistBlocked) return elementsWriteChain;   // 읽지 못한 기록을 지키는 중
  elementsWriteChain = elementsWriteChain
    .catch(() => {})                       // a previous failure must not block later saves
    .then(() => writeElementsChunked(assets))
    .then(() => { console.log(`[Elements] saved ${assets.length} asset(s) in chunks`); })
    .catch((err) => {
      console.error('[Elements] SAVE FAILED — new assets are NOT on disk:', err);
      window.dispatchEvent(new CustomEvent('seedance:toast', { detail: {
        msg: '엘리먼트 라이브러리 저장에 실패했습니다. 새로 추가한 어셋이 보존되지 않습니다 — 개발자에게 알려주세요.',
        ok: false,
      }}));
    });
  return elementsWriteChain;
}

// Flush the element library NOW (quit / window hide), same contract as flushPersist.
export function flushElements(): Promise<void> {
  if (elementsTimer) { clearTimeout(elementsTimer); elementsTimer = null; }
  const a = pendingElements; pendingElements = null;
  // Await whatever is already in flight even with nothing pending, so quit doesn't cut a
  // chunk write in half and leave the manifest pointing at a chunk that isn't there.
  return a ? saveElements(a) : elementsWriteChain.catch(() => {});
}

// Load the library. Three sources in order of preference:
//   1. v2 chunks (current)
//   2. v1 single blob → migrate to chunks
//   3. whatever zustand/persist restored from the very old in-state copy → migrate
// Migration writes the new form and only then removes the old, so a failure anywhere
// leaves the previous copy exactly where it was.
async function loadElementAssets(legacy: ElementAsset[]): Promise<ElementAsset[]> {
  try {
    const chunked = await readElementsChunked();
    if (chunked) return chunked;
  } catch (err) {
    console.error('[Elements] chunked read failed, trying older formats:', err);
  }
  // v1 → v2
  try {
    const raw = await get(ELEMENTS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        console.log(`[Elements] migrating ${parsed.length} asset(s) from the single-blob format → chunks`);
        // writeElementsChunked deletes ELEMENTS_KEY only after the manifest lands.
        saveElements(parsed as ElementAsset[]);
        return parsed as ElementAsset[];
      }
    }
  } catch (err) {
    console.warn('[Elements] single-blob store unreadable, falling back to in-state copy:', err);
  }
  if (legacy && legacy.length) {
    console.log(`[Elements] migrating ${legacy.length} asset(s) from the in-state copy → chunks`);
    saveElements(legacy);
  }
  return legacy || [];
}

// Custom PersistStorage (replaces createJSONStorage(() => idbStorage)) so that
// serialization is DEFERRED into the debounce. createJSONStorage stringified the
// entire partialized blob synchronously inside every set() — the debounce only
// covered the IDB write, not the stringify — so each slider commit / send / poll
// write blocked the main thread for the full stringify of a multi-MB blob.
// ★ 26.11.1802~ 앱 안 저장은 카드마다 한 칸(lib/state-records.ts) — 옛 키는 읽어서 옮기고 지운다(한 방향). 문서 폴더 백업 파일의
//   모양은 그대로라 옛 판으로 되돌리면 그 판은 백업에서 되살린다(getItem 의 백업 길).
// ── Where the disaster-recovery mirror goes ─────────────────────────────────
// Same four operations, two transports. On Windows the packaged app talks to Electron
// over IPC; in a browser (the Mac build runs as a local web app) there is no IPC, so it
// talks to its own local server, which writes the identical files to the identical folder.
//
// This existed as `window.electronAPI` inline at every call site, which meant the browser
// simply fell out of every backup path — silently. The Mac had ONE copy of a user's
// projects, in browser storage, with nothing behind it: clear site data and the work was
// gone. A one-line `if` was the whole safety net, and in a browser it was always false.
//
// Returning the SAME shapes as the IPC handlers is the point — every guard, the 5-minute
// debounce, the chunking and the restore path above stay exactly as they are and as they
// were tested. Only the wire changes.
type BackupApi = {
  backupSave(content: string, kind?: string): Promise<any>;
  backupSaveElementsChunk(index: number, content: string, total: number, count: number): Promise<any>;
  backupLoadElementsChunk(index: number): Promise<any>;
  backupLoad(): Promise<any>;
};

const httpBackupApi: BackupApi = {
  // text/plain, not JSON: the body IS the blob. Wrapping 20MB of JSON inside more JSON
  // just to unwrap it server-side doubles the work and the memory.
  backupSave: (content) =>
    fetch('/api/backup/state', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: content })
      .then(r => r.json()).catch(e => ({ ok: false, error: String(e) })),
  backupSaveElementsChunk: (index, content, total, count) =>
    fetch(`/api/backup/elements/${index}?total=${total}&count=${count}`,
      { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: content })
      .then(r => r.json()).catch(e => ({ ok: false, error: String(e) })),
  backupLoadElementsChunk: (index) =>
    fetch(`/api/backup/elements/${index}`).then(r => r.json()).catch(e => ({ ok: false, error: String(e) })),
  backupLoad: () =>
    fetch('/api/backup/state').then(r => r.json()).catch(e => ({ ok: false, error: String(e) })),
};

function getBackupApi(): BackupApi | null {
  if (typeof window === 'undefined') return null;
  const el = (window as any).electronAPI;
  if (el?.backupSave) return el as BackupApi;      // packaged app — keep IPC exactly as it was
  return httpBackupApi;                            // browser — same files, over the local server
}

// 대기 중인 백업 스냅샷. 언제 쓸지는 backupClock 이 정한다(src/lib/backup-clock.ts — 15분 마감은 백업에
// 안 들어간 변화가 '처음' 생긴 때부터 센다. 화면 신호나 조용한 틈에 기대지 않는다).
let pendingBackup: any = null;
const backupClock = createBackupClock({ quietMs: BACKUP_DEBOUNCE_MS, maxAgeMs: BACKUP_MAX_AGE_MS, fire: () => runBackup() });
// 연달아 실패한 횟수와 마지막 이유 — 다시 해 볼 간격(1·2·4·8·15분)과 밀렸을 때의 알림에 쓴다.
let backupFailures = 0;
let lastBackupError = '';

// 백업을 실제로 수행한다. 시계가 부르거나, 창을 숨길 때·끌 때 flushBackup 이 부른다.
function runBackup() {
  if (persistBlocked) return;   // 빈 상태로 Documents 백업까지 덮지 않게
  const v = pendingBackup;
  if (!v) return;

  const api = getBackupApi();
  if (!api?.backupSave) return;
  // ★ SAFETY: never write a backup before the library has loaded. Backing up an
  // empty/half-loaded elementAssets would OVERWRITE a good backup with one that
  // has no library — destroying the very safety net this mirror exists to be.
  // Skipping is safe: the previous good backup stays on disk. 다음 변화를 기다리지 않고 30초 뒤 다시
  // 본다 — 켜자마자 창을 숨기면 다음 변화가 한참 없을 수 있다.
  let st;
  try { st = useAppStore.getState(); } catch { backupClock.failed(0, 30_000); return; }
  if (!st || !st._elementsHydrated) {
    console.warn('[Backup] skipped — element library not hydrated yet (keeping previous backup)');
    backupClock.failed(0, 30_000);
    return;
  }

  // 여기까지 와야 '실제로 쓴다'. 스냅샷도 여기서 비운다 — 건너뛴 경우에는 들고 있다가 다음 기회에 써야 한다.
  pendingBackup = null;
  const firstChangeAt = backupClock.taken();
  // 쓰지 못했으면 이 스냅샷을 다시 든다(그새 더 새 것이 왔으면 그것이 이 내용을 다 담고 있다). 다음 변화를
  // 기다리지 않고 1 · 2 · 4 · 8 · 15분 뒤 다시 — 실패가 오래가면 아래 1분 점검이 화면에 알린다.
  const failed = (why: unknown) => {
    backupFailures++;
    lastBackupError = String(why ?? '').slice(0, 120);
    if (!pendingBackup) pendingBackup = v;
    backupClock.failed(firstChangeAt, Math.min(60_000 * 2 ** (backupFailures - 1), BACKUP_MAX_AGE_MS));
  };

  // ── The work history goes first, and ALONE ──────────────────────────────────
  // This used to be one combined string (state + library). Once the library passed
  // ~500MB the combined JSON exceeded V8's 512MB single-string ceiling and
  // JSON.stringify threw RangeError — synchronously inside this timer, so the
  // .catch below never ran and backups silently stopped for weeks. Measured:
  // 19.4MB + 505.9MB = 525.3MB against a 512MB limit.
  // Separated, the irreplaceable part is ~19MB and cannot be dragged over the
  // cliff by the library growing.
  try {
    // persistJson = JSON.stringify(v) 와 바이트까지 같은 글을, 안 바뀐 카드는 캐시에서 이어 만든다(86MB 실측 458ms → 50ms).
    api.backupSave(persistJson(v), 'state')
      .then((r: any) => {
        if (r?.ok) {
          backupFailures = 0; lastBackupError = ''; backupClock.ok();
          console.log(`[Backup] state ${(r.bytes / 1048576).toFixed(2)}MB → ${r.path}`);
        } else {
          console.warn('[Backup] state save failed:', r?.error);
          failed(r?.error || 'save failed');
        }
      })
      .catch((err: any) => { console.warn('[Backup] state save error:', err?.message || err); failed(err?.message || err); });
  } catch (err: any) {
    // try/catch because stringify throws SYNCHRONOUSLY — a promise .catch cannot see it.
    console.error('[Backup] state serialize failed:', err?.message || err);
    failed(err?.message || err);
  }

  // ── The library second, chunked, best-effort ───────────────────────────────
  // Same chunking as IDB: no whole-library string is ever built, so the library can
  // grow past 512MB without the backup quietly dying the way it did before.
  // Skipped when unchanged. 26.9.3001~ 목록에는 원본이 없어(libId 만) 작다 — 원본 파일은 따로
  // 백업 폴더의 element-library/ 로 간다(아래 sync).
  void (async () => {
    try {
      // 기록 속 그림 파일(26.10.202~, compactMessageImages)도 백업 폴더로. 칩 아이콘·카드 썸네일이라
      // 못 채워도 아래 어셋 목록 백업은 막지 않는다 — 다음 주기에 다시.
      const msgIds = messageLibraryIds(st.projects);
      if (msgIds.length) {
        const s2 = await syncLibraryBackup(msgIds);
        if (!s2?.ok || (s2.missing && s2.missing.length)) console.warn('[Backup] message images not all in the backup folder:', s2?.error || `${s2?.missing?.length} missing`);
      }
      const els = st.elementAssets || [];
      // ★ 원본 파일이 백업 폴더에 먼저 있어야 한다. 목록은 libId 만 들고 있으므로, 원본이 백업에 없는
      //   채로 목록만 새로 쓰면 그 백업으로 되살린 라이브러리는 그림이 없다. 채우지 못하면 이번에는
      //   목록을 쓰지 않는다 — 백업 폴더의 이전 목록(옛 모양이면 원본 base64 포함)이 남는 편이 낫다.
      const libIds: string[] = [...new Set<string>((els as ElementAsset[]).flatMap(a => a.images.map(i => i.libId).filter(Boolean) as string[]))];
      if (libIds.length) {
        const sync = await syncLibraryBackup(libIds);
        if (!sync?.ok || (sync.missing && sync.missing.length)) {
          console.warn('[Backup] library originals not all in the backup folder — keeping the previous library backup:',
            sync?.error || `${sync?.missing?.length} missing`);
          return;
        }
      }
      const parts = buildElementChunks(els);
      const sig = parts.length + ':' + parts.reduce((n, p) => n + p.length, 0);
      if (sig === lastBackedUpElements) return;
      for (let i = 0; i < parts.length; i++) {
        const r = await api.backupSaveElementsChunk(i, parts[i], parts.length, els.length);
        if (!r?.ok) { console.warn('[Backup] elements chunk', i, 'failed:', r?.error); return; }
      }
      lastBackedUpElements = sig;
      console.log(`[Backup] library mirrored in ${parts.length} chunk(s), ${els.length} asset(s)`);
    } catch (err: any) {
      // The work-history backup above already succeeded and is unaffected.
      console.error('[Backup] library mirror failed (work history is safe):', err?.message || err);
    }
  })();
    
}

// 창을 숨기거나(트레이로 내림) 끌 때 즉시 쓴다. 디바운스가 끝나기를 기다리면
// 그 순간의 작업분이 통째로 날아간다 — 앱을 끄는 것이 바로 그 순간이다.
export function flushBackup(): void {
  if (pendingBackup) runBackup();
}

// ─── '못 읽음' 은 '비어 있음' 이 아니다 (26.10.201~) ─────────────────────────────────
// 예전에는 작업 기록을 읽다 실패해도(IDB 오류 · 해석 실패 · 백업이 너무 큼) 빈 상태로 시작했고, 앱이
// 곧바로 'Project 1' 을 만들어 그 빈 상태를 저장했다 — 읽지 못한 기록 위에. 2026-10-01 팀원 PC 가 8월 초
// 업데이트 직후 이렇게 프로젝트 17개를 잃었다(백업 폴더의 7/30 합본에 남아 있었다).
//   · IDB 읽기 오류 → 이번 실행은 저장을 멈춘다(persistBlocked) + 빨간 띠. 다시 켜면 대개 읽힌다.
//   · 해석 실패 → 원본을 백업 폴더에 UNREADABLE 로 남기고 백업에서 되살린다. 백업도 없으면 저장을 멈춘다.
//   · 백업이 너무 커서 통째로 못 불러옴 → 빈 상태로 시작하되 곧바로 그 백업에서 프로젝트를 꺼내 붙인다
//     (runBackupRecovery). 어셋 목록은 조각이라 크기와 상관없이 그대로 되살린다.
let persistBlocked = false;
let restoreSkippedThisLaunch = false;
let persistTroubleMsg: string | null = null;
function blockPersist(msg: string) {
  persistBlocked = true;
  persistTroubleMsg = msg;
  console.error('[Persist] saving disabled for this session:', msg);
  // 스토어가 아직 만들어지는 중이면(TDZ) 실패한다 — onRehydrateStorage 가 persistTroubleMsg 로 다시 넣는다.
  try { useAppStore.setState({ persistTrouble: msg }); } catch { /* 위 주석 */ }
}

// 큰 작업 기록 백업을 프로젝트 하나씩 받아 붙인다(26.10.202~, server.ts state-outline). 한 덩어리
// 문자열을 만들지 않으므로 크기 때문에 복원을 건너뛰지 않는다. 하나라도 못 받으면 null — 부르는 쪽이
// 201 의 길(켜진 뒤 그 백업에서 프로젝트를 꺼내 붙이기)로 간다.
async function restoreStateInPieces(): Promise<StorageValue<unknown> | null> {
  try {
    const o = await (await fetch('/api/backup/state-outline')).json();
    if (!o?.ok || !Number.isInteger(o.projects) || typeof o.rest !== 'string') return null;
    const projects: unknown[] = [];
    for (let i = 0; i < o.projects; i++) {
      const r = await fetch(`/api/backup/state-project/${i}?sig=${encodeURIComponent(o.sig)}`);
      if (!r.ok) { console.warn(`[Backup] piece ${i}/${o.projects} failed: HTTP ${r.status}`); return null; }
      projects.push(await r.json());
    }
    const state = { ...JSON.parse(o.rest), projects };
    console.log(`[Backup] Restored ${projects.length} project(s) in pieces`);
    return { state, version: typeof o.version === 'number' ? o.version : 0 };
  } catch (e) {
    console.warn('[Backup] piecewise restore failed:', e);
    return null;
  }
}

// 백업 폴더의 어셋 목록 조각을 IDB 로. 상태 복원과 따로 — 상태가 너무 커서 건너뛰어도 어셋은 되살린다.
// IDB 에 어셋 목록이 이미 있으면 그대로 둔다: 작업 기록만 깨진 경우 어셋 목록은 멀쩡하고 백업보다 새롭다.
// (있는지는 keys 로만 본다 — 옛 한 덩어리 키는 수백 MB 라 읽어서 확인하면 안 된다.)
async function restoreElementChunksFromBackup(api: BackupApi, result: any): Promise<void> {
  try {
    const ks = await keys();
    if (ks.includes('seedance-elements-manifest') || ks.includes(ELEMENTS_KEY)) {
      console.log('[Backup] library already in IndexedDB — keeping it (newer than the backup)');
      return;
    }
  } catch { /* 못 보면 예전처럼 되살린다 */ }
  if (result.elementsChunks > 0 && api.backupLoadElementsChunk) {
    try {
      for (let i = 0; i < result.elementsChunks; i++) {
        const part = await api.backupLoadElementsChunk(i);
        if (!part?.ok || typeof part.content !== 'string') throw new Error(`chunk ${i} unreadable`);
        await set('seedance-elements-chunk-' + i, part.content);
      }
      await set('seedance-elements-manifest', JSON.stringify({
        v: 2, chunks: result.elementsChunks, count: result.elementsCount || 0, savedAt: Date.now(),
      }));
      console.log(`[Backup] library restored from ${result.elementsChunks} chunk(s)`);
    } catch (e) {
      console.warn('[Backup] library restore failed — work history is unaffected:', e);
    }
  } else if (result.elements) {
    // Older single-file library backup.
    try { await set(ELEMENTS_KEY, result.elements); } catch (e) { console.warn('[Backup] legacy library restore failed:', e); }
  }
}

const idbPersistStorage: PersistStorage<unknown> = {
  getItem: async (name: string): Promise<StorageValue<unknown> | null> => {
    const parse = (raw: string): StorageValue<unknown> | null => {
      try { return JSON.parse(raw); } catch (e) { console.error('[Persist] stored state is unreadable:', e); return null; }
    };
    // 읽는 차례(26.11.1802~): ① 옛 한 덩어리 키 — 있으면 그것이 가장 새 기록이다(1802 로 처음 켬, 또는 옛 판으로 되돌렸다 다시 옴).
    // 다음 저장이 카드 칸으로 통째 옮기고 그 키를 지운다. ② 카드 칸. ③ 둘 다 없으면 문서 폴더 백업(아래, 예전 그대로).
    let fromIdb: string | undefined;
    let records: [IDBValidKey, unknown][] = [];
    recordsNeedFull = true;
    try {
      fromIdb = await get(name);
      if (!fromIdb) records = await idbEntries(recordsStore);
    } catch (err) {
      console.error('[Persist] IndexedDB read failed:', err);
      blockPersist('작업 기록을 읽지 못했어요. 기록을 지키려고 이번 실행에서는 저장을 멈췄어요 — 트레이 아이콘에서 Quit 으로 완전히 끄고 다시 켜 주세요.');
      return null;
    }
    let unreadable = false, keptUnreadable = false;
    // 읽지 못한 원본을 백업 폴더에 남긴다 — 아래에서 백업으로 덮기 전에(실패해도 백업 복원은 한다 — 백업은 같은 기록의 몇 분 전 사본이다).
    const keepUnreadable = async (body: string) => {
      try {
        const r = await fetch('/api/backup/unreadable', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body });
        keptUnreadable = r.ok;
        if (!r.ok) console.warn('[Persist] could not keep the unreadable copy: HTTP', r.status);
      } catch (e) { console.warn('[Persist] could not keep the unreadable copy:', e); }
    };
    if (fromIdb) {
      const parsed = parse(fromIdb);
      if (parsed) return parsed;
      unreadable = true;
      await keepUnreadable(fromIdb);
    } else if (records.length) {
      try {
        const got = assembleRecords(records, (m, j) => { msgJson.set(m, j); });
        if (got) {
          written = got.written;
          strayKeys = got.strays;
          recordsNeedFull = false;
          if (got.missing.length) console.error(`[Persist] root 가 가리키는 카드 칸 ${got.missing.length}개가 없어 빼고 열었다:`, got.missing.slice(0, 20));
          if (got.strays.length) console.warn(`[Persist] 아무도 가리키지 않는 칸 ${got.strays.length}개 — 다음 저장 때 지운다`);
          return got.value;
        }
      } catch (e) {
        console.error('[Persist] 카드 칸 기록을 읽지 못함:', e);
        unreadable = true;
        let body = '';
        try { body = JSON.stringify({ unreadableRecords: String(e), records: Object.fromEntries(records.map(([k, v]) => [String(k), v])) }); } catch { /* 너무 큼 — 아래 빈 글 */ }
        if (body) await keepUnreadable(body);
      }
    }
    records = [];
    // IDB empty (fresh install / userData wiped) or unreadable — try external backup.
    try {
      const api = getBackupApi();
      if (api?.backupLoad) {
        const result = await api.backupLoad();
        if (result?.ok && !result.content && result.stateSkipped) {
          // 한 덩어리로는 안 넘어왔다. 어셋 목록은 조각이라 먼저 되살린다.
          await restoreElementChunksFromBackup(api, result);
          // 상태 전용 백업이면 프로젝트를 하나씩 받아 붙인다(26.10.202~) — 크기와 상관없이 그대로 돌아온다.
          if (result.pieces) {
            const pieced = await restoreStateInPieces();
            if (pieced) {
              try { await set(name, JSON.stringify(pieced)); }
              catch (e) { console.warn('[Backup] pieced state could not be seeded into IndexedDB (the next save writes it):', e); }
              return pieced;
            }
          }
          // 조각으로도 못 받았다(옛 합본이 너무 큼 · 받는 중 바뀜) — 켜진 뒤 그 백업에서 프로젝트를 꺼낸다(201).
          restoreSkippedThisLaunch = true;
        }
        if (result?.ok && result.content) {
          // Seed IDB so subsequent reads hit the fast path and the next setItem
          // doesn't race the restored state.
          await set(name, result.content);
          console.log(`[Backup] Restored ${(result.bytes / 1048576).toFixed(1)}MB from ${result.path}`);
          // The library lives in its own file since the split (see main.cjs). Seed it
          // straight into its own IDB key as the RAW STRING — do not parse it here and do
          // not thread it through `state`. It is ~500MB; parsing it into objects and then
          // handing those to the persist merge would hold three copies at once and can
          // OOM the renderer. loadElementAssets reads that key moments later and parses it
          // exactly once, which is what every normal launch already does.
          // Library restore, streamed. Each chunk goes file → IPC → IDB as a STRING and is
          // released before the next one; nothing ever holds the whole library as one
          // value. That is what makes an arbitrarily large library restorable — the
          // previous version tried it in one piece and killed the renderer on startup.
          await restoreElementChunksFromBackup(api, result);
          const restored = parse(result.content);
          if (restored) return restored;
        }
      }
    } catch (err) {
      console.warn('[Backup] Load failed:', err);
    }
    // 읽지 못한 기록이 있었는데 백업으로도 못 되살렸다 — 빈 상태로 시작하되 저장은 하지 않는다(덮어쓰지 않게).
    // 백업이 너무 커서 건너뛴 경우는 예외: 그 백업에서 프로젝트를 곧 꺼내 붙이므로 저장해도 된다 — 단 읽지
    // 못한 원본을 파일로 남겼을 때만(저장이 시작되면 IDB 의 원본은 덮인다).
    if (unreadable && !(restoreSkippedThisLaunch && keptUnreadable)) {
      blockPersist(keptUnreadable
        ? `작업 기록이 손상돼 읽지 못했고 백업에서도 되살리지 못했어요. 기록을 지키려고 저장을 멈췄어요 — 읽지 못한 원본은 문서\\${BACKUP_FOLDER} 에 UNREADABLE 파일로 남겼어요. 개발 담당에게 알려 주세요.`
        : '작업 기록이 손상돼 읽지 못했고 백업에서도 되살리지 못했어요. 기록을 지키려고 저장을 멈췄어요 — 읽지 못한 원본은 앱 안에 그대로 두었어요. 개발 담당에게 알려 주세요.');
    }
    return null;
  },
  setItem: (name: string, value: StorageValue<unknown>): void => {
    // 읽지 못한 기록을 지키는 중이면 아무것도 쓰지 않는다(위 '못 읽음' 주석). 백업 미러도 같이 멈춘다.
    if (persistBlocked) { pendingWrite = null; return; }
    // ★ 저장할 것이 그대로면 아무것도 안 한다(26.10.701~). persist 는 set 이 불릴 때마다 — 저장하지 않는 칸
    //   (trackerReachable · mentionedElementImages · paneFocus 등)만 바뀌어도 — 여기를 부른다. 그때마다 기록
    //   전체(33MB)를 다시 직렬화하고 백업의 '5분 조용한 틈' 을 처음부터 다시 셌다(실측 2026-10-07: 켜 둔 앱이 20초~1분
    //   마다 바이트까지 같은 내용을 다시 썼다). store 는 불변 갱신이라(바꾸면 새 객체 — 저장 칸의 제자리 수정 0건 확인)
    //   최상위 칸의 참조만 비교하면 된다. 어셋 목록은 따로 저장되지만 그 백업은 여기서 예약하므로 같이 본다.
    const st = (value as any)?.state;
    let els: unknown;
    try { els = useAppStore.getState().elementAssets; } catch { els = undefined; }
    const stateSame = sameTopLevel(st, lastPersistedState);
    if (stateSame && els === lastElementsSeen) return;
    lastElementsSeen = els;
    if (stateSame) { pendingBackup = value; backupClock.changed(); return; }   // 어셋 목록만 바뀜 — 백업만
    // 작성 중 글만 바뀌었고, 앞서 기다리던 저장도 그런 것이었으면(또는 없었으면) 늦게 쓴다.
    const draftOnly = onlyDraftsChanged(lastPersistedState, st) && (!pendingWrite || pendingDraftOnly);
    pendingDraftOnly = draftOnly;
    lastPersistedState = st;
    // `value.state` is zustand's immutable snapshot — safe to hold by reference
    // until the timer fires (updates replace objects, never mutate them).
    pendingWrite = { name, value };
    if (writeTimer) clearTimeout(writeTimer);
    writeTimer = setTimeout(() => {
      const w = pendingWrite; pendingWrite = null; pendingDraftOnly = false;
      if (!w) return;
      // 바뀐 카드만 쓴다(writeState — 실패 · 직렬화 오류는 안에서 알린다. 예전 한 덩어리 저장은 타이머 안에서 조용히 멎은 적이 있다).
      void writeState(w.name, w.value);
    // 마지막 저장이 화면을 오래 붙들었으면(통째 저장 · 아주 큰 카드) 몰아칠 때 횟수를 줄이려 늦게 쓴다.
    }, draftOnly ? DRAFT_DEBOUNCE_MS : lastSaveSyncMs > SLOW_SAVE_MS ? SLOW_DEBOUNCE_MS : DEBOUNCE_MS);

    // 외부 백업 파일로 미러링.
    //
    // ★ 예전에는 순수 디바운스였다 — 저장이 있을 때마다 5분 타이머를 리셋했다.
    //   그런데 영상을 만드는 동안에는 10초마다 폴링 결과가 들어와 상태가 바뀐다.
    //   타이머가 영영 리셋되어 한 번도 안 터지고, 앱을 닫으면 대기 중이던 백업은
    //   그대로 버려진다. 즉 '계속 작업하다 끄는' 가장 흔한 패턴에서 백업이 0건이다.
    //   실제로 2026-09-15 이후 사흘간 한 번도 안 쓰였고, 그동안 영상 68편이 쌓였다.
    // ★ 그 고침(마지막 백업이 오래됐으면 바로 쓴다)은 켠 뒤 한 번은 써야 작동했다 — 첫 백업은 창을 숨길 때만
    //   났고, 305 가 그 신호를 끊자 켜 둔 동안 백업이 0번이 됐다(2026-10-05~07, 영상 135편). 이제 시계가
    //   백업에 안 들어간 변화가 '처음' 생긴 때부터 센다 — 최악의 경우에도 BACKUP_MAX_AGE_MS 만큼만 뒤처진다.
    pendingBackup = value;
    backupClock.changed();
  },
  removeItem: async (name: string): Promise<void> => {
    if (persistBlocked) return;   // 읽지 못한 기록을 지키는 중
    await del(name);
    await idbClear(recordsStore);
    written = { root: null, msgs: new Map() };
    recordsNeedFull = true;
  },
};

// Write the pending snapshot to IndexedDB NOW, skipping the debounce. Used
// after critical updates (downloadedAt) and on window hide/quit so a close
// within DEBOUNCE_MS can't drop the write. Idempotent — no-op when nothing
// is pending.
export function flushPersist(): Promise<void> {
  if (persistBlocked) return Promise.resolve();   // 읽지 못한 기록을 지키는 중
  if (writeTimer) { clearTimeout(writeTimer); writeTimer = null; }
  // 기다리는 것이 없어도 쓰는 중인 저장은 기다린다(끄기 직전 · 받기 표시 직후 — 반쯤에서 끊기지 않게).
  if (!pendingWrite) return stateWriteChain.catch(() => {});
  const w = pendingWrite;
  pendingWrite = null;
  pendingDraftOnly = false;
  return writeState(w.name, w.value);
}

// Safety net: flush whenever the window hides (minimize/tray) or unloads
// (quit, auto-update restart). pagehide covers real navigation/quit.
// ★ visibilitychange 는 브라우저에서만 온다. 앱 창은 backgroundThrottling:false(26.10.305~)라 숨겨도
//   최소화해도 'visible' 그대로다(실측: 이벤트 0개) — 앱에서는 main 이 창 이벤트로 알려 준다(onFlushRequest:
//   숨김 · 최소화 · 절전 · 화면 잠금 · 윈도우 종료, 26.10.701~).
if (typeof window !== 'undefined') {
  // 창이 안 보이게 됨을 화면에도 알린다(영상 멈춤 — ChatArea). 저장은 기록이 크면 화면을 잠깐 붙잡으므로 그보다 먼저.
  const flushAll = () => { window.dispatchEvent(new Event('seedance:hidden')); void flushPersist(); void flushElements(); flushBackup(); };
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flushAll();
  });
  window.addEventListener('pagehide', flushAll);
  (window as any).electronAPI?.onFlushRequest?.(flushAll);

  // 1분마다 백업 시계를 본다 — 밀린 게 있는데 타이머가 어떤 이유로든 없으면 다시 걸고, 45분 넘게 밀렸으면
  // 알린다. 그 정도면 디스크가 꽉 찼거나 폴더 권한처럼 앱 혼자 못 고치는 경우다(작업 기록 자체는 IDB 에
  // 계속 저장되고 있다). 백업이 조용히 멎는 것이 세 번(7월 · 9월 · 10월) 사고의 공통점이었다.
  let lastLagNoticeAt = 0;
  window.setInterval(() => {
    if (persistBlocked) return;   // 빨간 띠가 이미 말하고 있다
    const lag = backupClock.check();
    if (lag < BACKUP_LAG_NOTICE_MS || Date.now() - lastLagNoticeAt < 60 * 60 * 1000) return;
    lastLagNoticeAt = Date.now();
    console.error(`[Backup] ${Math.round(lag / 60000)}분째 밀림`, lastBackupError);
    window.dispatchEvent(new CustomEvent('seedance:toast', {
      detail: {
        ok: false,
        msg: `문서 폴더 백업이 ${Math.round(lag / 60000)}분째 저장되지 않고 있어요${lastBackupError ? ` (${lastBackupError})` : ''}. 작업 기록은 앱 안에 계속 저장되고 있어요 — 디스크 공간과 문서\\${BACKUP_FOLDER} 폴더를 확인해 주세요.`,
      },
    }));
  }, 60 * 1000);
}

export type AssetRole = 'reference_image' | 'reference_video' | 'reference_audio' | 'first_frame' | 'last_frame';

export type GenerationMode = 'text_to_video' | 'image_to_video_first' | 'image_to_video_first_last' | 'multimodal_reference' | 'edit_video' | 'extend_video';

export interface Asset {
  id: string;
  type: 'image_url' | 'video_url' | 'audio_url';
  url: string;
  role: AssetRole;
  file_name?: string;
  cacheId?: string;
  durationSec?: number;  // measured at attach (video/audio) — enforces the 15s
                         // combined-duration cap across reference videos/audios
  thumbnailUrl?: string; // small base64 preview for image assets (avoids re-fetch)
  originalPath?: string; // Electron absolute path of the source file — last-resort
                         // recovery when both the server media-cache entry and the
                         // tmpfiles URL are gone (e.g. attached on a pre-2408 build).
                         // 26.11.501~ '원본 폴더 열기' 도 이 값을 쓴다(lib/source-path).
  // 파일 모양(26.12.18~) — 캐시 원본(/api/cache/<cacheId>)을 한 번 재서 채운다(ensureAssetMeta). 모델을 바꿀 때 refFit 이 변 · 비율 · 용량을
  // 새 모델 한도로 대 본다. 없으면(옛 칸 · 아직 못 잼 · 원본 없음) 그 기준으로는 빼지 않는다 — 보낼 때 검사가 본다. 바이트가 바뀌면 지운다(applyAssetUpdate).
  width?: number;
  height?: number;
  sizeBytes?: number;
  mime?: string;
}

// 캐시 id · 라이브러리 id 의 앞 12자리는 내용 md5 다 — 두 id 의 이 값이 같으면 같은 바이트다. 형식이 다른 옛 id 는 null.
export const contentKey = (id?: string | null) => /^[0-9a-f]{12}/.exec(id || '')?.[0] || null;

// 레퍼런스 교체의 한 곳. 경로 · 길이 · 썸네일은 그 바이트에서 나온 값이라, 내용이 바뀌었는데 새 값이 안 왔으면(클립보드 등 경로 없는 파일로 교체) 옛 값을 버린다 —
// 그대로 두면 칸에 보이는 것과 다른 파일을 '원본' 으로 열어 주고, 옛 길이로 한도를 잰다. 부르는 쪽마다 지우게 하면 또 빠뜨린다(프레임 붙여넣기 · 패널 교체 · 에이전트 모두 여기를 지난다).
export function applyAssetUpdate(a: Asset, updates: Partial<Omit<Asset, 'id'>>): Asset {
  const next: Asset = { ...a, ...updates, id: a.id };
  const newBytes = !!updates.cacheId && (contentKey(updates.cacheId) || updates.cacheId) !== (contentKey(a.cacheId) || a.cacheId);
  // 파일 모양(가로 · 세로 · 용량 · 형식)도 그 바이트에서 나온 값이다 — 새 바이트면 비워서 ensureAssetMeta 가 다시 잰다.
  if (newBytes) for (const k of ['originalPath', 'durationSec', 'thumbnailUrl', 'width', 'height', 'sizeBytes', 'mime'] as const) if (updates[k] == null) delete next[k];
  return next;
}

/* ─── Element asset library (independent collections, mention-by-name) ───
   Stored separately from project reference assets. An element's images keep a
   FULL-RES base64 data URL in `url` so the library survives deletion of the
   on-disk source file AND userData loss (the Documents backup mirror persists
   the whole store JSON). At send time the base64 is re-cached + re-uploaded to
   R2 via the SAME helpers panel assets use — no server.ts changes. */
export type AssetCategory = 'character' | 'location' | 'prop';

export interface ElementImage {
  id: string;
  // 원본. 26.9.3001~ 서버 라이브러리 폴더의 파일 이름(내용 md5 앞 12자리 + 확장자). 보내기·복사·
  // 공유는 이 파일 바이트 그대로 나간다. 화면은 JPG 미리보기(libraryPreviewSrc)를 주소로 불러온다.
  libId?: string;
  // 옛 방식의 원본 base64 data URL. 옮기기(migrateLibraryImages)가 원본을 파일로 넣은 뒤 지운다 —
  // 이게 스토어에 남아 있으면 그만큼 화면 메모리를 먹는다(2026-09-28 렌더러 사망의 원인).
  // 새로 만드는 이미지에는 넣지 않는다. 공유 팩을 가져올 때 잠깐 들고 오는 것만 있다.
  url?: string;
  thumbnailUrl: string; // small base64 preview for the UI
  cacheId?: string;     // opportunistic media-cache id (옛 어셋의 보내기 대체 경로)
  file_name?: string;
  originalPath?: string; // 등록할 때의 원본 파일 경로(26.11.501~). 그 전에 등록한 이미지엔 없다 — lib/source-path 가 내용으로 되찾아 본다.
  // BytePlus 비공개 에셋(26.11.2301~, lib/bp-assets.ts) — BytePlus 프로젝트 이름마다(에셋은 프로젝트마다 따로). Active 면 보낼 때 이 사진
  // 대신 asset://id 가 나간다(실사 얼굴 차단을 받지 않는다). 공유 팩에는 안 실린다(다른 계정 · 프로젝트에선 쓸모없다).
  bpAssets?: Record<string, BpAssetEntry>;
}

/** BytePlus 에셋 하나의 등록 상태 — status 는 게이트웨이(=BytePlus GetAsset)가 준 것을 소문자로. retry = 등록 한도에 걸려 다시 해야 함. */
export interface BpAssetEntry {
  id?: string;
  status: 'processing' | 'active' | 'failed' | 'retry';
  error?: string;
  at: number;
  /** retry 일 때 — 다시 해 볼 시각과 몇 번째인지(한도는 계정 전체가 나눠 쓴다 — 늘려 가며 기다려 서로 부딪치지 않게) */
  next?: number;
  tries?: number;
  /** retry 중 이유가 붙은 실패 횟수(한도 대기 · Busy 는 안 셈) — 넘치면 failed(lib/bp-assets MAX_FAILS) */
  fails?: number;
  /** failed 중 'BytePlus 에서 지워짐'(보관함 정리 · 만료 · 콘솔 삭제, 26.11.24~) — 회색 '지워짐'. 쓸 때(자동 인증) · 방패를 누를 때 다시 등록한다 */
  gone?: boolean;
}

export interface ElementAsset {
  id: string;
  collectionId: string;
  category: AssetCategory;
  name: string;
  description: string;
  images: ElementImage[];
  createdAt: number;
  updatedAt: number;
}

export interface AssetCollection {
  id: string;
  name: string;
  createdAt: number;
}

export interface GenerationSettings {
  model: string;
  resolution: string;
  ratio: string;
  duration: number;
  generate_audio: boolean;
  return_last_frame: boolean;
  output_count: number;
  use_asset_id: boolean;
  mode: GenerationMode;
  // Gemini Omni only — explicit task (text_to_video|image_to_video|reference_to_video|edit). Seedance ignores it.
  // Reuses `ratio` (aspect 16:9/9:16) and `duration` (모델 범위 — 1.2 는 3–15s) from above.
  omniTask?: string;
  // Container/codec the API renders to. Only meaningful for models that offer a choice
  // (MODELS.outputFormats); absent or unsupported falls back to the model's default, so
  // every model that never had this behaves exactly as before.
  output_format?: string;
  // 초안 모드 (2.5 전용, MODELS.draftMode). 켜면 480p 초안으로 보내고, 마음에 드는 것만
  // 카드에서 1080p 본편으로 만든다. 해상도는 이 값이 대신 정하므로(applyTaskConstraints)
  // 저장된 resolution 은 건드리지 않는다 — 끄면 쓰던 해상도가 그대로 돌아온다.
  // ★ 세 가지 상태다. undefined = "모델 기본값을 따름"(2.5 는 켜짐, draftEffective),
  //   true/false = 사용자가 해상도 드롭다운에서 직접 고른 것. 모델·모드를 바꾸거나 초기화하면
  //   undefined 로 돌아가 기본값을 다시 따른다.
  draft?: boolean;
  // Kling(26.12.15~, src/lib/kling.ts) 만 읽는다 — 다른 모델은 이 셋이 있어도 보내지 않는다(요청이 바이트 그대로).
  //   audio_mode  소리: native(새로 만듦) · off(없음) · original(넣은 영상의 소리 유지). 없으면 그 모델 · 모드의 기본(klAudioChoices 첫 값).
  //   multi_shot  3.0 · 3.0 Omni 의 멀티샷(한 편 안에서 컷 나눔). 없으면 켜짐(문서 기본 true).
  audio_mode?: 'native' | 'off' | 'original';
  multi_shot?: boolean;
  // HappyWan Prime 4K(26.12.18~)만 읽는다 — 알리바바 parameters.dynamic_range. 4K 가 아니거나 다른 모델이면 보내지 않는다(modelHdrAt).
  // 없으면 SDR(API 기본). 26.12.18~ 해상도가 4K 를 떠나거나 HDR 을 모르는 모델로 가면 지운다(modelHdrAt 이 기준 — 패널 해상도 칸 ·
  // settingsForModel · 켤 때 정리) — 1080p 로 내렸다 4K 로 다시 올리면 SDR 에서 시작한다(값이 더 드는 HDR 이 몰래 돌아오지 않게).
  dynamic_range?: 'sdr' | 'hdr';
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'system';
  content: string;
  taskId?: string;
  status?: 'queued' | 'running' | 'succeeded' | 'failed';
  videoUrl?: string;
  imageUrl?: string;
  // NCP 보관 힌트. videoUrl 은 약 24시간 뒤 죽으므로 그 뒤의 재생은 /api/media/{taskId}
  // 로 간다. 서버가 taskId→위치 색인을 들고 있어서 평소엔 이 값이 필요 없지만,
  // 재설치 등으로 색인을 잃으면 이 두 값으로 객체를 되찾는다.
  // ext 를 여기 굽는 이유: 확장자는 생성 API 가 준 URL 에서만 확정되고(2.5 는 .mov),
  // 그 URL 은 24시간 뒤 없다 — 나중에는 계산할 방법이 없다.
  // project 는 보낼 때의 이름 — NCP 폴더 이름이라 나중에 이름이 바뀌어도 그대로 둔다(영상이 거기 있다).
  // projectId/projectKey 는 과금 프로젝트를 이름 대신 따라가는 값이다(Draft → 본편 권한·트래커 보고).
  // 26.9.2306 이전 메시지에는 없다 — 그때는 project(이름)로 찾는다.
  videoStorage?: { project?: string; ext?: string; projectId?: string; projectKey?: string };
  error?: string;
  timestamp: number;
  startTime?: number;
  endTime?: number;
  usedSettings?: GenerationSettings;
  usedAssets?: Asset[];
  promptText?: string;
  promptHtml?: string; // innerHTML snapshot (with mention pills) for exact 재사용 — element mentions are stored as bare names in promptText and can't be re-pillified from it
  bpAssetRefs?: number;  // 이 요청에 실린 BytePlus 에셋(asset://) 수(26.11.24~ — @이름 · 패널 · 프레임 칸의 '인증 완료' 사진 포함). 오류 글의 에셋 안내용
  // 막혀서 자동으로 고치는 중(26.11.24~, send-request) — face: 실사 얼굴이라 그 사진을 인증 중 · gone: 에셋이 BytePlus 에서 지워져 다시 등록 중.
  // 끝나면 같은 카드로 다시 보낸다. 카드의 '취소' 가 status 를 failed 로 바꾸면 다시 보내지 않는다.
  bpFix?: { kind: 'face' | 'gone' | 'busy'; label: string; at: number; tries?: number; sending?: boolean };   // sending: 줄에서 다시 보내는 중 — 이때 꺼지면 받아졌는지 모른다
  // 실패 카드의 기계가 읽을 칸(26.11.2702~, MCP 부탁 — 문구가 바뀌어도 판정이 틀어지지 않게). BytePlus 작업이 없는 실패만:
  //   charged none = 생성 전 거절 · 나가지 않음(과금 없음) · unknown = 보내던 중 끊김 · 보내는 중 앱이 꺼짐(과금됐을 수 있음)
  //   canceled waiting = 자동 인증 · 대기열을 기다리다 사람이 취소 · task = 대기 중인 BytePlus 작업을 취소(무료)
  charged?: 'none' | 'unknown';
  canceled?: 'waiting' | 'task';   // busy — BytePlus 대기열이 꽉 차 줄에 섬(26.11.25~ lib/busy-line)
  apiPrompt?: string;  // BytePlus·구글에 실제로 보낸 문장(@hero → [Image 3], 옴니는 <IMAGE_REF_N>). 26.10.801~ 카드만 — 받은 영상의
                       // 설정(settings-box)에 참고로 싣는다. 되살리기는 promptHtml 로 한다.
                       // 26.11.1802~ promptText 와 같으면 넣지 않는다(없음 = 같음, 801 이전 카드는 모름) — dropSameApiPrompt.
  usedElementImages?: { id: string; elementId: string; imageId: string; name: string; category: string; url: string }[]; // element-mention images shown on the card reference strip (url = thumbnail; full-res for hover-zoom is looked up live by elementId+imageId)
  usedCollection?: { id: string; name: string }; // 보낼 때 이 채팅에 연결돼 있던 어셋 컬렉션(26.10.801~) — 받은 영상에서 '그때 설정 그대로' 가 다시 연결한다
  downloadedAt?: number; // last time the user downloaded this video — flips the
                         // download button to "다시 다운로드" styling
  starred?: boolean; // 채택된 컷. Selecting takes is the core of the editing workflow and
                     // a project can hold thousands of clips, so this is just a flag +
                     // a gallery filter. One boolean per message — no storage concern.
  downloadedPath?: string; // absolute path it was saved to, for "폴더에서 보기".
                           // Stored rather than recomputed at click time because the
                           // download folder is a session-only override — resolving it
                           // later would point at the wrong folder. Empty when the
                           // browser picked the location (dev/anchor fallback).
  draftOf?: string; // 이 본편을 만든 초안의 taskId. 초안 카드는 이 값을 거꾸로 찾아 "본편 보기"
                    // 를 띄우고, 본편 카드는 이 값으로 초안을 찾아 "초안 보기" 를 띄운다.
  // 두 모델로 같이 보낸 묶음(26.12.18~) — 한 번 보내기에서 나온 카드들이 같은 id 를 나눠 갖고, models 는 그 묶음의 모델 순서. 없으면 혼자 보낸 카드.
  pair?: { id: string; models: string[] };
}

// A sidebar folder. Purely an organisational shell: it owns no settings and no data,
// only a name, an order (its position in the array) and whether it's folded shut.
// Projects point AT a group rather than groups holding a list of projects — one place
// to update on a move, and a project can never end up in two folders.
export interface ProjectGroup {
  id: string;
  name: string;
  collapsed?: boolean;
  parentId?: string; // the folder this folder sits in. Undefined = top level.
                     // ★ EXACTLY ONE LEVEL. A group that has a parent can never itself be
                     // a parent. Deeper trees were deliberately not built: past two levels
                     // the sidebar runs out of horizontal room, the badge has to aggregate
                     // over an arbitrary depth, and every drop needs a cycle check — all to
                     // replace something project names already do well.
}

// The one rule that keeps nesting at one level, applied at READ time rather than trusted
// from the data: a group is a SUBGROUP only if its parent exists AND that parent is itself
// top-level. Anything failing the test renders at the top level instead of disappearing —
// a dangling parentId, a parent that is itself nested, even a two-group cycle (A→B→A) all
// resolve to "top-level", which is wrong-but-visible rather than right-but-gone.
// Same principle as a project with a dangling groupId: whatever exists must be reachable.
// Guarantees every group renders exactly once — a root, or a child of exactly one root.
export function groupTree(groups: ProjectGroup[]) {
  const byId = new Map(groups.map(g => [g.id, g]));
  const isSub = (g: ProjectGroup) => {
    if (!g.parentId) return false;
    const parent = byId.get(g.parentId);
    return !!parent && !parent.parentId;
  };
  return {
    isSub,
    roots: groups.filter(g => !isSub(g)),
    childrenOf: (id: string) => groups.filter(g => g.parentId === id && isSub(g)),
  };
}

// Is `parentId` a legal home for group `id`? The single gate every nesting path goes
// through — drag, the folder menu, and creation all call it, so the one-level rule can't
// be true in one path and false in another.
// The sidebar also hides illegal drop targets, so reaching a `false` here means the data
// or a caller is wrong. Refuse rather than guess: a silently-built three-deep tree is far
// worse than a drop that doesn't take.
function canNest(groups: ProjectGroup[], id: string, parentId: string | undefined): boolean {
  if (!parentId) return true;                                       // → top level is always fine
  if (parentId === id) return false;                                // never its own parent
  const parent = groups.find(g => g.id === parentId);
  if (!parent || parent.parentId) return false;                     // parent must itself be top-level
  return !groups.some(g => g.parentId === id);                      // and the mover must be childless
}

// ── Names have to be tellable apart ──────────────────────────────────────────
// Two rows with identical text are two rows you cannot choose between: which "광고" holds
// last week's cut? The list can't answer, so the name has to.
//
// Numbering starts at (1), not (2). Windows starts at (2) because it is naming a COPY and
// counts the original as 1; nothing is being copied here, so (1) is simply "the second one".
//
// An existing " (N)" is stripped before searching, or renaming 광고(1) next to a 광고 would
// grow "광고 (1) (1)" and then "광고 (1) (1) (1)". A deliberate "시즌 (2)" that happens to
// be free is returned untouched — the strip only happens on an actual collision.
// ── Auto-numbering: the number comes from what is FREE, never from how many exist ──
// "Project N" / "그룹 N" used to be built from `list.length + 1`, which is a COUNT, and a
// count answers the wrong question. Three ways that broke, all reproduced 2026-08-06:
//   · rename "Project 21" → the number 21 is free again, but the count is still 21, so the
//     next new project came out "Project 22" and 21 was never reused.
//   · delete "Project 5" → count drops to 20, so the next one aimed at "Project 21" — which
//     still exists — and uniqueName papered over the collision as "Project 21 (1)".
//   · 20 of 21 projects inside folders → the top level shows ONE item and offered
//     "Project 22", because the count is global while uniqueness is per-container.
// Windows Explorer fills the gap: rename "새 폴더 (2)" and the next one is "새 폴더 (2)"
// again. §6 already claims that rule for name collisions; this makes the numbering obey it
// too, and it reads from the SAME container list the collision check uses, so the two can
// no longer disagree.
function nextNumberedName(base: string, taken: Iterable<string>): string {
  const used = new Set(taken);
  let n = 1;
  while (used.has(`${base} ${n}`)) n++;
  return `${base} ${n}`;
}

function uniqueName(desired: string, taken: Iterable<string>): string {
  const used = new Set(taken);
  if (!used.has(desired)) return desired;
  const base = desired.replace(/\s*\(\d+\)$/, '').trim() || desired;
  for (let n = 1; n < 10000; n++) {
    const cand = `${base} (${n})`;
    if (!used.has(cand)) return cand;
  }
  return `${base} (${used.size + 1})`; // unreachable in practice; never loop forever
}

// ── Scope: one container, one namespace — exactly like a Windows folder ──────
// A CONTAINER is one visible list: the top level, or the inside of a folder. Two things
// only clash when they are drawn in the SAME list.
//   S010 (folder) containing C010, and a C010 sitting next to S010 → not a clash. They
//   are never shown side by side, so neither is ambiguous.
//   Move that outer C010 into S010 → now they meet, and the newcomer becomes C010 (1).
// Move it back out and it stays C010 (1): the name it was given is its name now, and
// silently un-renaming things behind the user is worse than a suffix they can edit.
//
// Folders and projects share ONE namespace per container, because they are drawn in one
// list — same reason Windows won't let a folder and a file take the same name.
//
// (Projects were briefly app-wide unique. That was wrong: it forbade the perfectly normal
// "C010 in every shot folder". The one thing app-wide scope bought — telling matches apart
// in the sidebar search, which flattens the tree — is now handled properly, by printing
// each match's folder next to it.)
function namesInContainer(
  groups: ProjectGroup[],
  projects: Project[],
  containerId: string | undefined,
  except?: { groupId?: string; projectId?: string },
): string[] {
  const t = groupTree(groups);
  const live = new Set(groups.map(g => g.id));
  const out: string[] = [];
  for (const g of groups) {
    if (g.id === except?.groupId) continue;
    // Effective parent, not the raw field: a group with a dangling parentId is DRAWN at
    // the top level, so that is the list it has to be distinguishable in.
    if ((t.isSub(g) ? g.parentId : undefined) === containerId) out.push(g.name);
  }
  for (const p of projects) {
    if (p.id === except?.projectId) continue;
    if ((p.groupId && live.has(p.groupId) ? p.groupId : undefined) === containerId) out.push(p.name);
  }
  return out;
}

// Unfold whatever is hiding a project, so a selection is actually on screen. Jumping to a
// clip from the gallery, or falling back to a survivor after a delete, otherwise changes
// the header while the sidebar shows no selection at all — it reads as "nothing happened".
// Returns the SAME array when nothing is folded: this runs on every project click, and
// rebuilding it each time would re-serialize the persisted state for no change.
// 작업창 나누기 — 스토어 상태에서 칸 정보만 떼어 낸다(split.ts 함수들이 받는 모양).
const paneOf = (s: { split: SplitLayout | null; paneFocus: PaneSlot; currentProjectId: string | null }): PaneState =>
  ({ split: s.split, paneFocus: s.paneFocus, currentProjectId: s.currentProjectId });
const samePane = (a: PaneState, b: PaneState) =>
  a.split === b.split && a.paneFocus === b.paneFocus && a.currentProjectId === b.currentProjectId;

function revealProject(groups: ProjectGroup[], projects: Project[], projectId: string | null): ProjectGroup[] {
  if (!projectId) return groups;
  const p = projects.find(x => x.id === projectId);
  const home = p?.groupId ? groups.find(g => g.id === p.groupId) : undefined;
  if (!home) return groups;
  // The whole chain — an open subfolder inside a folded parent is just as invisible.
  const chain = [home, ...(home.parentId ? groups.filter(g => g.id === home.parentId) : [])];
  const ids = new Set(chain.filter(g => g.collapsed).map(g => g.id));
  if (!ids.size) return groups;
  return groups.map(g => ids.has(g.id) ? { ...g, collapsed: false } : g);
}

// Unfold a destination folder so what just moved into it is actually on screen. Moving
// something into a folded folder is indistinguishable from deleting it.
function openChain(groups: ProjectGroup[], parentId: string | undefined): ProjectGroup[] {
  if (!parentId) return groups;
  return groups.map(g => g.id === parentId ? { ...g, collapsed: false } : g);
}

export interface Project {
  id: string;
  name: string;
  messages: ChatMessage[];
  settings: GenerationSettings;
  assets: Asset[];
  updatedAt: number;
  draftPrompt?: string; // saved prompt HTML so users can switch projects without losing in-progress text
  icon?: string; // sidebar icon: an emoji character, OR a data: URL for an uploaded 64px PNG.
                 // ONE field, not two — `startsWith('data:')` tells them apart, and two
                 // fields would permit a meaningless both-set state. Undefined = default icon.
  groupId?: string; // sidebar folder this project sits in. Undefined = ungrouped (shown
                    // in a flat list below the groups). A dangling id — group deleted
                    // some other way — is treated as ungrouped rather than hiding the
                    // project, so a project can never become unreachable.
  lastSeenAt?: number; // completion timestamp of the newest finished clip the user has
                       // actually looked at. Drives the sidebar "done" badge: anything
                       // that finished after this is unseen. Stores the CLIP's time (not
                       // Date.now()) so the comparison is idempotent — re-marking while
                       // nothing new finished is a no-op and never writes.
  // 26.10.2001~2003 판이 프로젝트마다 적던 프로젝트 코드 — 26.10.2004~ 읽지 않는다(코드는 앱 전체에 하나 — AppState
  // billingProjectKey). 켤 때 한 번 공동 코드로 옮기고 지운다(onRehydrateStorage).
  billingKey?: string;
  // 같이 보낼 둘째 모델(26.12.18~) — 있으면 보낼 때 settings.model 과 이 모델로 한 번씩 나간다(ChatMessage.pair 로 묶임). 없으면 한 모델.
  dualModel?: string;
  // 둘째 모델 칸에서 고른 그 모델만의 값(26.12.18~) — 해상도 · 출력 형식 · HDR. 모델마다 달라도 되는 칸이라 첫 모델 값에서 끌어오지 않고 여기서 고른다
  // (MiniMax H3 는 1080p 가 없어 첫 모델 1080p 면 768p 로만 따라갔다 — 2K 는 첫 모델을 4K 로 올려야만). 둘째 모델이 바뀌면 지운다(setDualModel).
  dualPick?: DualPick;
}

interface AppState {
  _hasHydrated: boolean;
  // 'light' | 'dark'. Persisted app-wide (not per project) and applied by toggling a
  // `dark` class on <html>, which is what every dark: utility keys off.
  theme: Theme;
  setTheme: (t: Theme) => void;
  // Element library loads from its own IDB key AFTER main hydration. Until this is
  // true the library may still be empty — element-dependent UI (@mention list, send)
  // must wait on it rather than act on a half-loaded library.
  _elementsHydrated: boolean;
  // 이번 실행에서 작업 기록을 지키려고 저장을 멈췄을 때의 안내(App.tsx 빨간 띠). 저장하지 않는다.
  persistTrouble: string | null;
  // 백업에서 되살리기로 이미 살펴본 백업 파일(이름|크기|시각 — 서버는 크기|시각으로 알아본다). 저장한다 —
  // 큰 파일을 매번 다시 훑지 않고, 되살린 걸 지운 뒤 다시 살아나지도 않게.
  recoveryScanned: string[];
  // 이 PC 에서 사용자가 직접 지운 프로젝트 id(최근 500개). 되살리기는 이것을 '있는 것'으로 친다 — 일부러
  // 다 지운 기록이 옛 백업에서 되살아나지 않게(파일 이름·시각이 바뀌어도).
  deletedProjectIds: string[];
  projects: Project[];
  currentProjectId: string | null;
  autoDownload: boolean; // global toggle — auto-save every video when it succeeds
  setAutoDownload: (v: boolean) => void;
  // 프로젝트 코드(과금 프로젝트, 시트 연동) — 앱 전체에 하나(공동 코드, 26.10.2004~). 작업창을 나눠도 하나, 에이전트도 이
  // 코드로 보낸다. 26.10.2001~2003 은 프로젝트마다 따로였다 — 나눠 볼 때 칸마다 고르게 하려다 "에이전트가 화면에 없는
  // 프로젝트로 보낼 때는?" 에서 막혀, 사용자가 "코드는 그냥 통일하자. 원래 하던 것처럼 공동 코드" (2026-10-20).
  // 저장한다(껐다 켜도 그대로). 시트에서 종료되면 App.tsx 60초 확인이 비운다 — 다시 골라야 보낸다(사용자 결정, 지금처럼).
  // ★ 이름이 아니라 key(BillingProject.key)다 — 이름은 POS 에서 바뀐다. 읽는 쪽은 projectBilling() · billingOf() 로.
  billingProjectKey: string;
  setBillingProjectKey: (key: string) => void;
  // Transient: 켤 때 한 번 알릴 말(공동 코드로 옮기면서 코드를 비웠을 때) — App.tsx 가 안내 띠로 띄우고 비운다.
  billingNote: string | null;
  setBillingNote: (v: string | null) => void;
  // allow4k mirrors the tracker sheet's Project_Status F column ("4K 허용"), refreshed
  // by the same 60s poll that carries status. Kept on this list rather than in its own
  // store field so a permission flip costs zero extra writes/renders.
  // ★ The LIST is persisted. (The selection is too: app-global and session-only until 26.10.2001, per project
  //   2001~2003, app-global again and persisted since 26.10.2004 — billingProjectKey. What made persisting it dangerous was a
  //   hydration clamp against POLICY wiping a stored '4k'; that clamp is structural now(modelResolutions),
  //   so a stored key changes nothing at boot. Keep it structural.)
  // This list changes maybe once a week, but it used to be thrown away on every restart,
  // so a cold launch had exactly one way to fill it: a live GAS call. Measured 2026-08-05:
  // a cold Apps Script /exec takes 127s and then returns 404 (warm: 2s). For those minutes
  // the app showed "등록된 프로젝트가 없습니다. PM에게 문의하세요" and no work was possible.
  // Persisting the last known-good list makes a slow tracker invisible — the dropdown is
  // there instantly and the 60s poll corrects it in the background.
  billingProjects: BillingProject[];
  // Did the last tracker fetch actually land? null = 아직 모름 (boot). The server already
  // distinguishes "couldn't fetch" (ok:false) from "fetched, list is empty" (ok:true, []),
  // and App.tsx already acts on it — but the UI had no way to see it, so a dead tracker
  // was reported to the user as "your PM never registered you". Transient, never persisted.
  trackerReachable: boolean | null;
  // Transient: 이 PC 의 팀에 HappyWan(알리바바) 키가 있나 — 서버 /api/team 의 happywan(App.tsx 가 켤 때 한 번 묻는다). 저장하지 않는다:
  // 키가 빠진 뒤 옛 값이 남아 모델이 보이면 안 된다. 모르는 동안(false)은 숨긴다 — 서버도 키가 없으면 생성 전에 거절한다(409).
  happywanOn: boolean;
  setHappywanOn: (v: boolean) => void;
  // Transient: MiniMax 키가 있나(26.12.12~) — 회사판은 /api/team 의 minimax(게이트웨이 키), 개인판은 '내 키' 상태. happywanOn 과 같은 까닭으로 저장하지 않는다.
  minimaxOn: boolean;
  setMinimaxOn: (v: boolean) => void;
  // Transient: 개인판 BytePlus 키가 있나(12/20) — '내 키' 상태. 회사판은 늘 true(팀 키는 게이트웨이). 저장하지 않는다.
  byteplusOn: boolean;
  setByteplusOn: (v: boolean) => void;
  // Transient: Kling 키가 있나(26.12.15~) — minimaxOn 과 같은 규칙(회사판 /api/team 의 kling · 개인판 '내 키'). 저장하지 않는다.
  klingOn: boolean;
  setKlingOn: (v: boolean) => void;
  // Transient: Kling 출시 예정 잠금이 풀렸나(26.12.17~, src/lib/kling.ts klOpenFrom) — 회사판 /api/team 의 klingOpen · 개인판 KL_PERSONAL_OPEN. 저장하지 않는다.
  klingOpen: boolean;
  setKlingOpen: (v: boolean) => void;
  // Transient: FLUX(BFL) 키가 있나(26.12.25~) — minimaxOn 과 같은 규칙(회사판 /api/team 의 bfl · 개인판 '내 키'). 저장하지 않는다.
  bflOn: boolean;
  setBflOn: (v: boolean) => void;
  // Transient: Meta 키가 있나(26.12.25~ Muse Video 2) — bflOn 과 같은 규칙. 저장하지 않는다.
  metaOn: boolean;
  setMetaOn: (v: boolean) => void;
  // Transient(개인판 26.12.9~): 보내는 길 · Atlas 키가 있나 — 서버 '내 키' 상태(/api/personal/status)를 App.tsx 가 올린다. 저장하지 않는다(서버가 원본).
  personalRoute: 'direct' | 'atlas';
  atlasOn: boolean;
  setPersonalRoute: (route: 'direct' | 'atlas', atlasOn: boolean) => void;
  setBillingProjects: (list: BillingProject[]) => void;
  setTrackerReachable: (v: boolean) => void;
  // Transient (NOT persisted): # of images from elements currently @mentioned in
  // the active prompt. ChatArea writes it; SettingsPanel reads it to show the
  // shared "panel + element" image budget in the Reference Assets hint.
  mentionedElementImages: number;
  setMentionedElementImages: (n: number) => void;
  // Transient: 대상 프로젝트 id → 프로젝트 코드가 없어 서버 작업함에서 기다리는 에이전트 작업 수(26.10.2002~).
  // ChatArea 의 작업함 확인(2초)이 서버 답을 그대로 적고, 설정 패널이 '프로젝트 코드' 옆에 알린다.
  agentWaitingBilling: Record<string, number>;
  setAgentWaitingBilling: (m: Record<string, number>) => void;
  // Transient: 프로젝트 id → 지금 보내는(업로드 중인) 수 — '보내는 중' 잠금은 칸이 아니라 프로젝트에 붙는다(26.10.2004 감사).
  // 보내는 사이 칸을 닫거나 그 칸에 다른 프로젝트를 열어도, 그 프로젝트를 다시 열면 잠겨 있어 두 번 보내지 않는다.
  sendingProjects: Record<string, number>;
  beginSending: (projectId: string) => void;
  endSending: (projectId: string) => void;
  // 작업창 나누기(26.10.2001~, src/lib/split.ts). split 은 저장한다(껐다 켜도 그대로). paneFocus(지금 손대는 칸)는
  // 저장하지 않는다 — 칸 사이를 오갈 때마다 기록 전체(수십 MB)를 다시 쓰지 않게(partialize 주석). 켜면 0번 칸이다.
  // ★ 나눴을 때 currentProjectId 는 늘 손대는 칸의 프로젝트다(split.ts 불변식 ②). 바꾸는 길은 아래 함수들과
  //   setCurrentProjectId 뿐 — currentProjectId 만 따로 set 하면 칸과 어긋난다(안전망이 고치긴 한다).
  split: SplitLayout | null;
  paneFocus: PaneSlot;
  openInPane: (projectId: string, side: PaneSide) => void;
  focusPane: (slot: PaneSlot) => void;
  swapPanes: () => void;
  closePane: (slot: PaneSlot) => void;
  setCurrentProjectId: (id: string) => void;
  // groupId 를 주면 그 그룹 안에 만든다(사이드바 그룹 머리의 +). 없거나 모르는 값이면 최상위.
  // opts.open === false(에이전트 project.create, 26.10.2002~): 만들기만 하고 열지 않는다 — 화면(칸 · 접힌 그룹)이 그대로다.
  // 만든 프로젝트 id 를 돌려준다.
  createProject: (groupId?: string, opts?: { open?: boolean }) => string;
  renameProject: (id: string, name: string) => void;
  setProjectIcon: (id: string, icon: string | undefined) => void;
  markProjectSeen: (projectId: string) => void;
  createProjectGroup: (name?: string, parentId?: string) => string;
  renameProjectGroup: (id: string, name: string) => void;
  deleteProjectGroup: (id: string) => void;              // folder only — projects released, subfolders promoted
  deleteProjectGroupWithProjects: (id: string) => void;  // folder, its subfolders, AND every project in them
  toggleProjectGroup: (id: string) => void;
  setGroupParent: (groupId: string, parentId: string | undefined) => void;
  setProjectGroup: (projectId: string, groupId: string | undefined) => void;
  moveProjectBefore: (draggedId: string, targetId: string) => void;
  moveProjectToEnd: (projectId: string, groupId: string | undefined) => void;
  moveGroupBefore: (draggedId: string, targetId: string) => void;
  moveGroupToEnd: (draggedId: string, parentId?: string) => void;
  deleteProject: (id: string) => void;
  updateProjectSettings: (projectId: string, settings: Partial<GenerationSettings>) => void;
  // 같이 보낼 둘째 모델(Project.dualModel, 26.12.18~). undefined = 끔. 설정(GenerationSettings)과 따로 둔다 — 카드 usedSettings 에 새지 않게.
  setDualModel: (projectId: string, model: string | undefined) => void;
  // 둘째 모델의 해상도 · 형식 · HDR(Project.dualPick). 값이 undefined 인 칸은 지운다(그 모델 기본으로).
  setDualPick: (projectId: string, patch: Partial<DualPick>) => void;
  // 둘째 모델과 그 칸의 고른 값을 통째로 바꾼다(파라미터 가져오기 · 되돌리기 — 보낸 그대로). model 이 없으면 동시 생성 끔.
  setDual: (projectId: string, model: string | undefined, pick?: DualPick) => void;
  addAsset: (projectId: string, asset: Omit<Asset, 'id'>) => void;
  removeAsset: (projectId: string, assetId: string) => void;
  replaceAsset: (projectId: string, assetId: string, updates: Partial<Omit<Asset, 'id'>>) => void;
  replaceAllAssets: (projectId: string, assets: (Omit<Asset, 'id'> & { id?: string })[]) => void;
  setAssetOrder: (projectId: string, orderedIds: string[]) => void;
  clearAssets: (projectId: string) => void;
  updateDraftPrompt: (projectId: string, draft: string) => void;
  addMessage: (projectId: string, message: Omit<ChatMessage, 'id' | 'timestamp'>) => void;
  updateMessage: (projectId: string, messageId: string, updates: Partial<ChatMessage>) => void;
  deleteMessage: (projectId: string, messageId: string) => void;
  clearMessages: (projectId: string) => void;
  pollTask: (projectId: string, messageId: string, taskId: string) => Promise<void>;
  cancelTask: (projectId: string, messageId: string, taskId: string) => Promise<void>;
  // ─── Element library ───
  assetCollections: AssetCollection[];
  elementAssets: ElementAsset[];
  projectGroups: ProjectGroup[];
  projectCollectionId: Record<string, string>; // chat-projectId → bound collectionId
  createCollection: (name: string) => string;   // returns the new collection id
  renameCollection: (id: string, name: string) => void;
  deleteCollection: (id: string) => void;        // also drops its elementAssets + bindings
  addElementAsset: (asset: Omit<ElementAsset, 'id' | 'createdAt' | 'updatedAt'>) => void;
  updateElementAsset: (id: string, updates: Partial<Omit<ElementAsset, 'id' | 'collectionId' | 'createdAt'>>) => void;
  /** BytePlus 에셋 등록 상태만 바꾼다(26.11.2301~) — 편집이 아니라 updatedAt 은 그대로. 없는 어셋 · 이미지는 건너뛴다. */
  setElementImageBp: (patches: { elementId: string; imageId: string; scope: string; entry: BpAssetEntry }[]) => void;
  setElementSourcePaths: (found: Record<string, string>) => void;   // 디스크에서 내용으로 찾은 원본 경로(lib/source-path). 어셋을 고친 것이 아니라 updatedAt 은 그대로
  deleteElementAsset: (id: string) => void;
  setProjectCollection: (projectId: string, collectionId: string | null) => void;
}

export const defaultSettings: GenerationSettings = {
  model: 'dreamina-seedance-2-0-260128',
  resolution: '720p',
  ratio: '16:9',
  duration: 5,
  generate_audio: true,
  return_last_frame: false,
  output_count: 1,
  use_asset_id: false,
  mode: 'text_to_video',
  omniTask: 'text_to_video', // Omni task is always explicit (no "Unspecified"/auto-infer)
  // Present, and undefined on purpose. Settings are merged as {...current, ...patch}, so a
  // key that is ABSENT from defaultSettings survives every "reset to defaults" spread —
  // 초기화 would have restored everything except this one. Declaring it here means the
  // reset carries it, and undefined is exactly "use whatever this model renders by default".
  output_format: undefined,
  // 같은 이유로 명시한다 — 초기화가 이 키도 덮어써야 한다. undefined 는 "모델 기본값을 따름"
  // 이라서 2.5 는 초기화하면 Draft 로 돌아간다.
  draft: undefined,
  // HDR(26.12.18~)도 같다 — 초기화가 이 키를 덮어써야 Prime 4K 의 HDR 이 기본 720p 로 따라오지 않는다. undefined = SDR.
  dynamic_range: undefined,
};

// ── Theme ───────────────────────────────────────────────────────────────────────────
// Class-based, on <html>, so it is set once and every `dark:` utility in the tree follows.
// Mirrored to localStorage as well as the persisted store: IndexedDB hydration is async,
// so without a synchronous copy the app paints one light frame before flipping. The
// inline script in index.html reads that copy before React mounts.
export type Theme = 'light' | 'dark';
export const THEME_KEY = 'seedance-theme';
export function applyTheme(t: Theme) {
  if (typeof document === 'undefined') return;
  document.documentElement.classList.toggle('dark', t === 'dark');
  // Tells the engine to render native widgets (scrollbars, form controls, the canvas
  // behind the page) in the matching scheme — otherwise a white scrollbar track and a
  // white flash on resize sit on top of an otherwise dark UI.
  document.documentElement.style.colorScheme = t === 'dark' ? 'dark' : 'light';
  try { localStorage.setItem(THEME_KEY, t); } catch { /* private mode — the store copy still works */ }
}

// ── Seedance 2.0 model catalog ──────────────────────────────────────────────
// Only the flagship 2.0 supports 1080p and 4k; Fast and Mini cap lower (see
// modelResolutions below for the measured matrix). Single source of truth shared by
// the settings UI, the hydration clamp, and the send-time guard so a model never
// receives an unsupported resolution. Default is the flagship (dreamina-seedance-2-0-260128).
// ── Per-model capability overrides ──────────────────────────────────────────
// EVERY field below is optional and every reader falls back to the pre-existing
// behaviour when it is absent. The 2.0 family and Omni carry none of them, so their
// code paths are byte-for-byte what they were — adding a model cannot change them.
// Only add a field when a model genuinely differs; don't fill these in "for clarity".
//   res         allowed resolutions            (default: the modelResolutions() rules)
//   dur         [min, max] output seconds      (default: Omni 3–10 / Seedance 4–15)
//   imgMax      reference-image cap            (default: 9)
//   vidMax      reference-video cap            (default: 3)
//   audMax      reference-audio cap            (default: 3)
//   refVideoSec max single reference-video sec (default: 15.2)
//   refAudioSec max single reference-audio sec (default: 15.2)
//   outputFormat  API `output_format` (default: omitted → mp4)
//   audioOnly     reference audio may stand alone (default: false — 2.0 needs an image/video)
//   adaptiveOnly  modes where the API accepts ONLY ratio:'adaptive'
//   autoDurationOnly modes where the API accepts ONLY duration:-1
//   refTaskTypes  mode → API `omni_reference_task_type` (default: omitted → API infers)
//   defaults    the model's OWN documented defaults, used when a mode is picked
//               (default: the app-wide defaultSettings — what 2.0 has always used)

// Seedance 2.5's capability set.
// Numbers are the official datasheet AND re-measured against the live API 2026-08-07:
//   · 480p/720p only. The doc states 1080p/4k are unsupported; the API happens to ACCEPT
//     those values at validation, which is a validation gap, not a capability — do not be
//     fooled by a probe that only reaches the ratio check.
//   · 4–30s output (or -1), 30 images / 10 videos / 10 audio (= the advertised 50 assets)
//   · reference video AND audio ≤30.2s, per-clip and summed (API states both verbatim)
const SEEDANCE_25 = {
  // 1080p added 2026-08-18 (BytePlus opened it; the 08-07 datasheet still said "not
  // currently supported").
  // 4k added 26.11.1801. 2026-10-26 엔 "not supported for this account" 로 막혔고, 2026-11-17 무료 확인(해상도 통과 → 비율에서 거절)으로
  // 우리 계정에 열린 것을 봤다. 문서: 4k = 10-bit H.265/HEVC(1080p 와 같은 계열), 초안 본편도 1080p 또는 4k.
  // 4K 는 과금 프로젝트의 시트 F열('4K 허용', 기본 꺼짐)이 허락해야 한다 — FOUR_K_GRANTS(model-access.ts).
  // Flash 는 아래에서 res 를 480/720 으로 덮어쓰므로 여기에 4k 를 더해도 Flash 엔 생기지 않는다.
  // ★ 1080p is NOT just a bigger 720p on this model. Measured on the real output:
  //   480p/720p → H.264 8-bit,           1080p → HEVC, profile Rext, yuv444p10le
  // The doc only promises "10-bit + H.265"; it is actually 4:4:4 Rext, a profile most
  // browser decoders refuse. Verified it plays in our Electron renderer before shipping
  // it — loadeddata, readyState 3, 1920×1080, 9 frames decoded, 0 dropped. If a machine
  // without HEVC support ever turns up, the failure is preview-only: the .mov still
  // downloads and opens in a real player. Do not "simplify" this back into a plain
  // resolution list without re-measuring playback.
  res: ['480p', '720p', '1080p', '4k'],
  dur: [4, 30] as [number, number],
  imgMax: 30, vidMax: 10, audMax: 10,
  // BytePlus doc 2607688, video editing: "The reference video must be 4-30 seconds long."
  // A hard constraint, and one that is only checked AFTER the task is queued
  // (InvalidParameter.TaskTypeConstraint), so a 3s clip costs a full async failure.
  editRefVideoMinSec: 4,
  // 편집 · 연장에 영상 여러 개 · 연장에 이미지 (26.10.2801~). 문서(seedance-2-5, 2026-10-28 판): 편집은 "레퍼런스 영상 최소 1개,
  // 모델이 프롬프트 의도로 고칠 영상을 고르고 결과 비율 · 길이는 그 영상을 따른다", 영상은 최대 10개 · 합계 30초.
  // 2026-10-28 실측(TA Test, 480p): 편집 영상 2 → @Video 2 를 써서 @Video 1 을 고침(비율 · 길이 = @Video 1) · 편집 영상 7(29.5초) 생성됨 ·
  // 연장 영상 10(29.2초) 생성됨 · 연장 영상 1 + 이미지 1 생성됨 · 합계 33초는 편집 · 연장 모두 생성 전에 400("≤ 30.2") · 11개도 생성 전 400.
  // 편집의 둘째 영상은 3초도 받아 줬지만 문서는 "편집은 영상마다 4~30초" — 어느 영상을 고칠지는 프롬프트가 정해 앱이 모르므로 전부 4초로 둔다.
  // 영상이 많을수록 모델이 @Video 1 의 움직임을 덜 지킨다(7개 시험) — 화면 안내가 '고칠 영상 지목' 을 말한다.
  // 연장에 오디오 (26.10.2802~): 문서는 편집 · 연장 둘 다 reference_audio 를 적는다. 2026-10-28 실측(480p · 소리 켬): 연장 영상 1 + 오디오 1 생성됨,
  // 편집 영상 1 + 오디오 1 도 생성됨. 소리는 레퍼런스를 그대로 붙이지 않고 참고해 새로 만든다(음 높이 지문이 원본 0.12~0.13 → 0.31~0.55 로 레퍼런스 쪽).
  editVidMax: 10, extendVidMax: 10, extendImgMax: 30, extendAudMax: 10,
  refVideoSec: 30.2, refAudioSec: 30.2,
  // 레퍼런스 영상 화소 합 — 2.5 계열(Flash 포함)만 4096×2160. 2.0 은 기본값 3326×2494(API_LIMITS.video, 2026-11-25 실측).
  refVideoMaxPx: 4096 * 2160,
  // 2.5 can take reference audio with no image/video alongside it. 2.0 cannot.
  audioOnly: true,
  // mov = H.264 High 4:4:4 + PCM. Chromium plays it — MEASURED, not assumed: readyState 4,
  // 57 decoded frames, 0 dropped, full canvas readback. Note canPlayType('video/quicktime')
  // returns '' for it, so never gate playback on canPlayType (same trap as HEVC in §5-2).
  outputFormat: 'mov',
  // The API renders EITHER format; it is a generation-time parameter, so a finished clip
  // exists only in the one it was made with — there is no "download as mp4" without
  // re-encoding locally, which we do not do (no ffmpeg bundled, and re-encoding a 4:4:4
  // master down to H.264 would lose more than asking the API for mp4 in the first place).
  // Measured at 1080p, same settings, one generation each:
  //   mov → HEVC Rext    yuv444p10le, PCM 1024kbps, 12.2Mbps
  //   mp4 → HEVC Main 10 yuv420p10le, AAC  129kbps, 14.5Mbps
  // So mp4 keeps 10-bit — the doc's "standard color precision" wording suggests 8-bit and
  // is wrong for this tier. What it actually costs is chroma (4:4:4 → 4:2:0) and lossless
  // audio. What it buys is a decoder profile everything can open; Rext 4:4:4 is refused by
  // most editors and players (our own Electron plays both — measured).
  // Default stays 'mov' so existing behaviour is unchanged.
  outputFormats: ['mov', 'mp4'],
  // ★ Task-type constraints from the official doc. Violating these does NOT fail fast — the
  // task is created, queues, gets classified, and only THEN returns
  // InvalidParameter.TaskTypeConstraint. That is time and a slot already spent, so the app
  // has to enforce them before sending.
  adaptiveOnly: ['edit_video', 'extend_video', 'image_to_video_first', 'image_to_video_first_last'] as GenerationMode[],
  autoDurationOnly: ['edit_video'] as GenerationMode[],
  // ★ omni_reference_task_type (added by BytePlus 2026-08-11). reference / edit / extend all
  // arrive with the SAME role (reference_*), so until this existed the model had to guess the
  // task from the prompt wording — and our mode picker never reached the server at all.
  // Measured 2026-08-11:
  //   · an edit-worded prompt + 'reference' came back as reference-to-video → the parameter
  //     outranks the prompt, so picking a mode in the app now actually means something.
  //   · a neutral prompt + 'edit' was rejected SYNCHRONOUSLY at create time (HTTP 400, no
  //     task) instead of queueing and failing asynchronously — the wait and the slot are
  //     saved. That is the whole point of the parameter.
  // Only the three reference-family modes get a value; frame modes are decided by the
  // first_frame/last_frame roles and text-to-video has no references at all.
  refTaskTypes: { multimodal_reference: 'reference', edit_video: 'edit', extend_video: 'extend' } as Partial<Record<GenerationMode, string>>,
  // ★ 초안 모드 (문서 2607688 #2.5_draft_mode). 2.5 만 된다 — 표에 2.0/Fast/Mini 는 ✗.
  //   초안: draft:true + 480p 만 허용. 본편: content 에 draft_task.id 하나 + 1080p 만 허용.
  // 2026-09-23 실측 (같은 레퍼런스·프롬프트·4초):
  //   초안 cgt-20260923150149-uwfpr  38,830 토큰  H.264 854x480        ~59초
  //   본편 cgt-20260923150252-668nu 196,425 토큰  HEVC 10bit 1920x1080  ~32초
  //   seed 가 같고(92341) 구도도 같다. 본편은 초안을 '키운 것' 이지 새로 뽑은 것이 아니다.
  //   초안이 끝나고 R2 레퍼런스를 지운 뒤에도 본편이 만들어졌다 — 입력은 BytePlus 가 들고 있다.
  // 본편에 generate_audio 를 다시 보내면 값이 같아도 즉시 400 이다(태스크가 안 생김).
  // 그래서 본편은 handleSend 를 타지 않고 전용 페이로드로 보낸다 (ChatArea / makeFinalFromDraft).
  draftMode: true,
  // Defaults a mode starts at. Only `resolution` is the datasheet's own "Default value" —
  // ratio and duration deliberately are not, and for the same reason: the API's defaults
  // both hand the decision to the model, and a default should be predictable.
  //   · duration: the API defaults to -1 (Auto), which on 2.5 picks anywhere in 4–30s. The
  //     model choosing 30 over 5 costs ~6x, and unlike 2.0 (4–15) nobody asked for that
  //     range. Cost is something you opt into, not something a default hands you.
  //   · ratio: the API defaults to `adaptive`, which lets the model pick the aspect ratio
  //     from the prompt — so the same prompt can come back framed differently. 16:9 is what
  //     2.0 has always started at and what most deliveries want.
  // Both stay one click away, and both are overridden automatically where the API forces a
  // value: adaptiveOnly / autoDurationOnly are applied AFTER these, so Edit / Extend /
  // first-frame modes still get adaptive (and Edit still gets -1) with no exception listed
  // here. That ordering is the whole point — exceptions live in one place, not two.
  // draft: 2.5 는 Draft 로 시작한다(사용자 요청, 2026-09-23). 모드와 상관없이 — t2v·레퍼런스·
  // 편집·연장 모두. 1080p 를 바로 뽑던 방식이 기본이면 버려질 컷에도 본편 값을 낸다.
  defaults: { resolution: '720p', ratio: '16:9', duration: 5, draft: true },
};

// The Omni video tasks every Gemini model has offered since the first Flash preview.
// "Unspecified" (omit the task → the model infers one) is an API-valid 5th state that is
// deliberately NOT here and must never be added: the task decides which assets the panel
// accepts and which prompt tags get emitted, so inferring it would make the whole surface
// guess. Task is always an explicit user choice.
export const OMNI_DEFAULT_TASKS = ['text_to_video', 'image_to_video', 'reference_to_video', 'edit'];

// ── 설정 패널과 에이전트 설명서가 같이 읽는 목록 (26.10.302~) ─────────────────────────
// 원래 SettingsPanel.tsx 안에 있던 것들이다. 에이전트 작업함의 설명서(src/lib/agent-inbox.ts)가 '패널에서 고를 수
// 있는 것' 을 그대로 알려야 해서 여기 한 곳으로 옮겼다. 패널에 따로 적지 마라 — 설명서와 갈린다.
export const GENERATION_MODES: { id: GenerationMode; name: string }[] = [
  { id: 'text_to_video', name: 'Text to Video' },
  { id: 'image_to_video_first', name: 'Image to Video (First Frame)' },
  { id: 'image_to_video_first_last', name: 'Image to Video (First & Last)' },
  { id: 'multimodal_reference', name: 'Multimodal Reference' },
  { id: 'edit_video', name: 'Edit Video' },
  { id: 'extend_video', name: 'Extend Video' },
];
export const SEEDANCE_RATIOS = ['adaptive', '21:9', '16:9', '4:3', '1:1', '3:4', '9:16'];
export const OMNI_RATIO_IDS = ['16:9', '9:16'];
// Gemini Omni — display names for the API's task values. Which of these a given model
// actually offers comes from modelOmniTasks(); this map is only the label lookup, so a
// task added for one model can never appear on another just by living in this file.
// "Unspecified" (omit task → model infers) is intentionally absent — see OMNI_DEFAULT_TASKS.
export const OMNI_TASK_NAMES: Record<string, string> = {
  text_to_video: 'Text to Video',
  image_to_video: 'Image to Video',
  reference_to_video: 'Reference to Video',
  edit: 'Edit Video',
  extend: 'Extend Video',
};
// Labels for the output-format picker. Codec details (4:4:4 vs 4:2:0, PCM vs AAC) stay out
// of the UI on purpose — the choice people actually make is "editing" vs "share it around".
// The measured difference is recorded on MODELS.outputFormats below if it's ever needed again.
export const OUTPUT_FORMAT_LABEL: Record<string, string> = {
  mov: 'MOV · 편집용',
  mp4: 'MP4 · 호환',
};
// Modes where return_last_frame makes sense.
export const RETURN_LAST_FRAME_MODES: GenerationMode[] = [
  'text_to_video',
  'image_to_video_first',
  'multimodal_reference',
  'edit_video',
  'extend_video',
];
// 한 번에 만드는 개수 상한 — 패널 슬라이더와 에이전트 작업함.
export const OUTPUT_COUNT_MAX = 3;
// Omni 편집·연장·참조 영상의 크기 상한(MB) — 첨부(attachFiles 의 옴니 분기)와 설명서.
export const OMNI_VIDEO_MAX_MB = 50;

// ── HappyWan (알리바바 Model Studio · 26.12.08~) — 세 번째 제공처 ─────────────────────────────────────────────
// 문서(happywan-video-generation-api-reference, 2026-12-08)와 실측(12/8 happywan 480P 2초 글→영상 — PENDING 3분 26초 → RUNNING
// 3분 20초 → 끝, H.264 High 854x480 24fps mp4):
//   모드: 글→영상 · 첫 프레임 · 첫+끝 프레임(레퍼런스와 못 섞음) · 레퍼런스(이미지 50 · 영상 10(합계 45초) · 오디오 10(합계 45초)) ·
//         편집(비율 adaptive · 길이 -1) · 연장(영상만 · 비율 adaptive). 모드는 reference_task_type 으로 못 박는다(auto|reference|edit|extend).
//   해상도 480P · 720P · 1080P(API 기본 1080P — 앱 기본은 720p, 값 때문) · 비율 adaptive + 6가지 · 길이 2~45초 또는 -1(자동) · 소리 켬/끔 값 같음.
//   4K 는 happywan-prime 만(26.12.18~, 문서 12/17 — 표준판에 4K 를 보내면 오류): 4K 는 mp4 만(mov 아직 안 됨 — formats4k) · H.265 10비트 ·
//     HDR 은 parameters.dynamic_range 'hdr'(기본 sdr, 4K 에서만 — hdr4k). 4K 권한(F열)은 묻지 않는다 — 누구나(사용자 12/18). 결과의 usage.SR 은 2160 ·
//     usage.dynamic_range 가 sdr/hdr. 시트(usage_sec) 해상도는 '4k' · HDR 이면 '4k-hdr'(server hwNormalize — 값이 달라 정산이 가른다, 칸은 그대로).
//     4K 전용 비율(12/18 문서 다시 읽음): DCI = 17:9 4096×2160 · UHD = 16:9 3840×2160("4K 에서는 UHD 와 16:9 가 같은 16:9 영상").
//     → 앱은 DCI 만 따로 고르게 하고(ratios4k), 4K 의 16:9 를 'UHD' 로 표시한다. 이미지→영상(첫 · 첫+끝 · 끝 프레임)은 UHD · DCI 4K 를 받지 않고,
//     편집 · 연장은 adaptive 뿐이라 글→영상 · 레퍼런스에서만. 4K 가 아니거나 그 모드가 아니면 16:9 로(ratioFitsAt — 패널 · 모델 바꾸기 · 불러오기 · 보내기 · 서버 같은 규칙).
//     편집 · 연장이 4K 를 받는지는 문서에 없다(예시는 720P) — 진짜 호출로 확인 전.
//   영상 파일: mp4/mov · H.264/H.265 · 2~45초 · 24~60fps · 변 240~4096px · 200MB. 이미지 240~8000px · 30MB. 오디오 wav/mp3 15MB.
//   과금: 초당(입력 영상 초도) · 실패는 무료. 동시 5개(계정 전체) — 넘치면 거절하지 않고 PENDING 대기열. 결과 · 작업 기록 24시간.
// 시댄스와 모양이 같아 패널 · 첨부 검사 · 에이전트 설명서는 이 데이터를 따라온다. 보내기 · 폴링은 서버의 /api/happywan/tasks 가
// 알리바바 응답을 BytePlus 모양으로 바꿔 준다(server.ts). 팀별 키가 있는 팀만 목록에 보인다(/api/team happywan).
const HAPPYWAN = {
  provider: 'alibaba' as const,
  res: ['480p', '720p', '1080p'],
  dur: [2, 45] as [number, number],
  imgMax: 50, vidMax: 10, audMax: 10,
  refVideoSec: 45, refAudioSec: 45,
  // 레퍼런스 파일 모양(문서): 이미지 변 240~8000px · 영상 변 240~4096px · 둘 다 8:1 이하 · 화소 합 한도 없음 — 첨부 검사기가 BytePlus 숫자 대신 이걸 본다.
  mediaShape: { image: { minPx: 240, maxPx: 8000, maxRatio: 8 }, video: { minPx: 240, maxPx: 4096, maxRatio: 8 } } as MediaShape,
  editVidMax: 10, extendVidMax: 10, extendImgMax: 0, extendAudMax: 0,
  outputFormat: 'mp4', outputFormats: ['mp4', 'mov'],
  adaptiveOnly: ['edit_video', 'extend_video'] as GenerationMode[],
  autoDurationOnly: ['edit_video'] as GenerationMode[],
  refTaskTypes: { multimodal_reference: 'reference', edit_video: 'edit', extend_video: 'extend' } as Partial<Record<GenerationMode, string>>,
  defaults: { resolution: '720p', ratio: '16:9', duration: 5 },
  // 개인판 Atlas 길(26.12.9~): Atlas 의 video-edit · video-extend 는 영상을 video 칸 하나로만 받는다(스키마 2026-12-09).
  atlasCaps: { editVidMax: 1, extendVidMax: 1 },
};

// ── MAGI-2 (Sand AI · 26.12.9~) — 개인판 Atlas Cloud 길로만(원천 API 연결 없음) ─────────────────────────────────────
// Atlas 모델 페이지의 OpenAPI 스키마(2026-12-09, tests/harness/atlas/schemas.json) + Sand AI 공식 가이드(sand.ai/resource/magi-2-prompt-guide):
//   모드: 글→영상(sand-ai/magi-2/text-to-video) · 첫(+끝) 프레임(image-to-video: image 필수 · last_image 선택) ·
//         레퍼런스(reference-to-video: 이미지 10 · 영상 5 · 오디오 5, 영상 · 오디오는 각 2~30초 · 종류마다 합계 30초, 영상 · 오디오는 공개 URL).
//         편집 · 연장은 없다. 프레임과 레퍼런스는 한 요청에 못 섞는다. 레퍼런스 모드는 하나 이상 넣어야 한다.
//   길이 5~30초 정수(스키마 min 5 — 소개 글의 '4초' 는 스키마와 달라 5 로) · 자동(-1) 없음. 1080p 고정(25fps · H.264 mp4) — resolution 칸이 없다.
//   비율 16:9(기본) · 9:16 · 21:9 · 4:3 · 3:4 · 1:1 — adaptive 없음. 첫 프레임 모드는 그 사진 비율(aspect_ratio 칸이 없다).
//   소리는 늘 들어간다(generate_audio 칸이 없다) · return_last_frame · watermark · output_format 칸도 없다. 프롬프트는 늘 필요(최대 15,000자).
//   프롬프트에서 레퍼런스는 @Image1 · @Video1 · @Audio1(올린 순서) — 앱의 [Image N] 을 보낼 때 바꾼다(atlasPromptText).
//   Sand AI 이미지 한도: 각 변 16~10,000px · 1,600만 화소 이하 · 긴 변/짧은 변 100 이하 · 30MB 미만.
//   값: 초당 $0.08(소리 · 레퍼런스 따로 없음) · 실패는 청구 안 함(Atlas /docs/billing/refunds).
const MAGI2 = {
  provider: 'sandai' as const, atlasOnly: true,
  modes: ['text_to_video', 'image_to_video_first', 'image_to_video_first_last', 'multimodal_reference'] as GenerationMode[],
  ratios: ['16:9', '9:16', '21:9', '4:3', '3:4', '1:1'],
  res: ['1080p'], dur: [5, 30] as [number, number], noAutoDuration: true,
  imgMax: 10, vidMax: 5, audMax: 5, refVideoSec: 30, refAudioSec: 30, audioOnly: true,
  mediaShape: { image: { minPx: 16, maxPx: 10000, maxRatio: 100 }, video: { minPx: 300, maxPx: 6000, maxRatio: 2.5 } } as MediaShape,
  audioAlways: true, noLastFrame: true,
  adaptiveOnly: ['image_to_video_first', 'image_to_video_first_last'] as GenerationMode[],
  defaults: { resolution: '1080p', ratio: '16:9', duration: 5 },
};

// ── MiniMax H3 · H3 Highspeed (26.12.12~) — 네 번째 제공처, 원천 길(회사판 팀 키 · 개인판 내 키) · 개인판 Atlas 길(26.12.14~) ─────────────────
// 문서(platform.minimax.io, 2026-12-12) — 요청 · 응답 · 미확인은 src/lib/minimax.ts 머리 주석이 원본. 진짜 키로 한 편도 안 만들었다.
//   모드: 글→영상(비율 꼭 · adaptive 안 됨 — noAdaptive) · 첫 프레임 · 첫+끝(둘 다 비율 adaptive 고정) · 레퍼런스(이미지 9 · 영상 3 · 오디오 3, 모두 12개).
//         프레임과 레퍼런스는 못 섞는다. 편집 · 연장 · 초안 · 같은 시드 · 마지막 프레임 반환 없음.
//   해상도 H3 768P · 2K / Highspeed 480P · 768P(앱 값은 소문자 768p · 2k) · 길이 4~15초 정수(자동 없음) · 소리 켬/끔.
//   ★ H3 480P 는 빼 둔다(사용자 26.12.14) — API 는 받지만 MiniMax 가 아니라 RunningHub(다른 회사)가 돌린다(레퍼런스가 그 서버로 간다 · 확장 모델 값).
//     공식 가이드의 H3 출력도 768P · 2K 뿐. 480p 가 필요하면 Highspeed 480P(MiniMax 자체).
//   파일: 이미지 jpg/png/webp/heic 30MB · 변 256~5760px · 가로÷세로 0.4~2.5 / 영상 mp4/mov 50MB · 각 2~15초 · 합계 15초 · 같은 변 · 비율 / 오디오 wav/mp3 15MB · 합계 15초.
//   값(출력 1초): H3 768P $0.08 · 2K $0.13 / Highspeed 480P $0.04 · 768P $0.06 · 입력 이미지 5장 넘으면 장당 $0.04(Highspeed $0.03) · 입력 영상 초는 출력 값과 같다. 실패 과금은 문서에 없다(모름).
//   한도: 분당 300 · 동시 30(계정). 작업 기록 7일.
//   개인판 Atlas 길(26.12.14~, src/lib/atlas.ts ATLAS_MM): 소리 끄는 칸이 없다(늘 소리) · Highspeed 자리는 Atlas 'H3 Fast' 라 480p 만 · 5~15초.
//     H3 는 768p · 2k · 4~15초 그대로. 한도는 atlasCaps 로 그 길에서만 바뀐다(원천 길 · 회사판은 그대로).
const mmAtlasCaps = (id: string) => ({ res: Object.keys(ATLAS_MM[id].res), dur: ATLAS_MM[id].dur, audioAlways: true, noAdaptive: ATLAS_MM[id].noAdaptive as GenerationMode[] });
const MINIMAX = {
  provider: 'minimax' as const,
  modes: ['text_to_video', 'image_to_video_first', 'image_to_video_first_last', 'multimodal_reference'] as GenerationMode[],
  dur: [4, 15] as [number, number], noAutoDuration: true,
  imgMax: 9, vidMax: 3, audMax: 3, refTotalMax: 12,
  refVideoSec: 15, refAudioSec: 15,
  mediaShape: { image: { minPx: 256, maxPx: 5760, maxRatio: 2.5 }, video: { minPx: 256, maxPx: 5760, maxRatio: 2.5, maxMB: 50 } } as MediaShape,
  noLastFrame: true,
  adaptiveOnly: ['image_to_video_first', 'image_to_video_first_last'] as GenerationMode[],
  noAdaptive: ['text_to_video'] as GenerationMode[],
};

// ── Kling 3.0 · 3.0 Omni (26.12.15~) — 다섯 번째 제공처, 원천 길(회사판 팀 키 · 개인판 내 키). Atlas 길에는 없다 ─────────────────
// 모델 × 모드 규칙의 원본은 src/lib/kling.ts 머리 주석과 KL_SPEC 이다(여기 숫자는 패널 · 첨부 검사용 사본 — 바꿀 땐 둘 다).
//   비율이 민감하다: 글→영상은 adaptive 없음(noAdaptive) · 프레임 모드는 비율 칸이 없다(첫 사진을 따름 — adaptiveOnly) · 편집은 원본을 따름(adaptiveOnly) ·
//   3.0 Omni 레퍼런스는 비율을 꼭 적는다(noAdaptive). 비율은 16:9 · 9:16 · 1:1 셋.
//   4.0 · 4.0 Flash 는 12/16 뺐다(리소스 팩을 따로 사야 쓴다 — 넣었던 판은 커밋 ff56bba).
//   소리 · 멀티샷은 Kling 칸(audio_mode · multi_shot — 패널의 Kling 블록)으로 — 넣은 영상에 따라 고를 수 있는 값이 달라진다(klAudioChoices · klMultiShot).
const KLING_SHAPE_3 = { image: { minPx: 300, maxPx: 20000, maxRatio: 2.5 }, video: { minPx: 700, maxPx: 4553, maxRatio: 2, maxMB: 200 } } as MediaShape;
const KLING = { provider: 'kling' as const, noLastFrame: true, audMax: 0, editVidMax: 1, editRefVideoMinSec: 3 };

// ── FLUX 3.1 Video · Fast (Black Forest Labs, 26.12.25~) — 여섯 번째 제공처, 원천 길(회사판 팀 키 · 개인판 내 키). Atlas 길에는 없다 ─────────
// 요청 · 응답 · 미확인은 src/lib/flux.ts 머리 주석이 원본.
//   모드: 글→영상 · 첫 프레임 · 레퍼런스(이미지 · 영상 · 오디오 합쳐 8개) · 편집(영상 하나 + 레퍼런스, 역시 합쳐 8개 — refTotalEdit). 끝 프레임 · 연장 · 초안 · 마지막 프레임 반환 없음.
//   해상도 hd · fhd · qhd · uhd → 앱 값 720p · 1080p · 2k · 4k(4K 권한은 묻지 않는다 — HappyWan Prime 과 같게) · 길이 5~20초 정수(자동 없음) · 소리는 늘 들어간다.
//   편집 길이는 원본에 맞춘다(autoDurationOnly — 보낼 때 flEditSec 이 원본 초를 재서 정수로 적는다). 그래서 원본은 4.5초부터 받는다(가장 짧은 길이가 5초).
//   파일: 사진 · 오디오 20MB · 영상 50MB · 영상 · 오디오는 앞 20초만 쓴다(넘으면 조용히 잘려서 앱이 막는다). 길이 합계 한도는 문서에 없다(refSumSec 0).
//   변 · 비율 한도도 문서에 없다 — 앱의 다른 모델과 비슷한 값으로 두고, 틀리면 BFL 이 만들기 전에 거절한다(과금 없음).
const FLUX = {
  provider: 'bfl' as const,
  modes: ['text_to_video', 'image_to_video_first', 'multimodal_reference', 'edit_video'] as GenerationMode[],
  res: ['720p', '1080p', '2k', '4k'], dur: [5, 20] as [number, number], noAutoDuration: true,
  imgMax: 8, vidMax: 8, audMax: 8, refTotalMax: 8, refTotalEdit: true, editVidMax: 1, editRefVideoMinSec: 4.5,
  refVideoSec: 20.2, refAudioSec: 20.2, refSumSec: 0, audioOnly: true,
  mediaShape: { image: { minPx: 300, maxPx: 6000, maxRatio: 8, maxMB: 20 }, video: { minPx: 300, maxPx: 6000, maxRatio: 4, maxMB: 50 } } as MediaShape,
  audioAlways: true, noLastFrame: true,
  adaptiveOnly: ['edit_video'] as GenerationMode[], autoDurationOnly: ['edit_video'] as GenerationMode[],
  defaults: { resolution: '720p', ratio: '16:9', duration: 5 },
};
// ── Muse Video 2 (Meta, 26.12.25~) — 일곱 번째 제공처, 원천 길(회사판 팀 키 · 개인판 내 키) · 개인판 Atlas 길(27.1.2~) ─────────────────────────
// 요청 · 응답 · 미확인은 src/lib/meta.ts 머리 주석이 원본.
//   모드: 글→영상 · 레퍼런스(이미지 20 · 영상 5 · 오디오 5) · 편집(영상 하나) · 이어 만들기(앞 영상 하나 — 결과는 새로 만든 부분만). 첫 · 끝 프레임 · 초안 · 마지막 프레임 반환 없음.
//   720p 하나 · 길이 4~30초 정수(자동 없음) · 비율 여섯(adaptive 없음) · 소리는 늘 들어간다.
//   편집은 길이 · 비율을, 이어 만들기는 비율을 넣은 영상에 맞춘다(autoDurationOnly · adaptiveOnly — 길이는 mtEditSec, 비율은 서버가 영상을 보고 적는다).
//   넣는 영상: 메타는 정확한 크기 · 24fps 만 받지만 서버(server.ts mtFitVideo)가 맞춰 보내므로 여기서는 비율(여섯 가운데 하나, 5% 안)과 길이(하나 4초부터 · 합계 30초)만 본다.
//   개인판 Atlas 길(27.1.2~, src/lib/atlas.ts ATLAS_MUSE): 이어 만들기가 없다(앞 영상 칸이 없음). 나머지 한도는 같다.
//   사진은 변 16~16,384px(문서). 가로세로비 한도는 문서에 없다. 소리의 길이 한도도 없다 — 결과가 30초까지라 30초로 둔다.
const META = {
  provider: 'meta' as const,
  modes: ['text_to_video', 'multimodal_reference', 'edit_video', 'extend_video'] as GenerationMode[],
  res: ['720p'], dur: [4, 30] as [number, number], noAutoDuration: true,
  ratios: ['16:9', '9:16', '4:3', '3:4', '1:1', '21:9'],
  noAdaptive: ['text_to_video', 'multimodal_reference'] as GenerationMode[],
  imgMax: 20, vidMax: 5, audMax: 5, editVidMax: 1, extendVidMax: 1, extendImgMax: 20, extendAudMax: 5,
  refVideoMinSec: 4, refVideoSec: 30.2, refAudioSec: 30.2, audioOnly: true,
  mediaShape: { image: { minPx: 16, maxPx: 16384, maxRatio: 20 }, video: { minPx: 300, maxPx: 6000, maxRatio: 2.5, ratios: ['16:9', '9:16', '4:3', '3:4', '1:1', '21:9'] } } as MediaShape,
  audioAlways: true, noLastFrame: true,
  adaptiveOnly: ['edit_video', 'extend_video'] as GenerationMode[], autoDurationOnly: ['edit_video'] as GenerationMode[],
  defaults: { resolution: '720p', ratio: '16:9', duration: 5 },
  atlasCaps: { modes: ATLAS_MUSE.modes as GenerationMode[] },
};
export const MODELS: {
  id: string; name: string; provider?: 'byteplus' | 'gemini' | 'alibaba' | 'sandai' | 'minimax' | 'kling' | 'bfl' | 'meta';
  //   noAdaptive   비율 adaptive 를 받지 않는 모드(26.12.12~ MiniMax 글→영상). 그 모드에서는 목록에서 빠지고, 남은 adaptive 는 기본 비율로 나간다.
  //   refTotalMax  레퍼런스 모드에서 이미지 · 영상 · 오디오를 합친 개수 상한(MiniMax 12). 없으면 종류별 한도만.
  //   refTotalEdit 그 합계 상한을 편집 모드에도 적용한다(26.12.25~ FLUX — 편집도 같은 references 8개). 없으면 예전처럼 레퍼런스 모드만.
  //   refSumSec    레퍼런스 영상끼리 · 오디오끼리 합친 길이의 상한(초). 없으면 예전처럼 클립 하나의 상한(refVideoSec · refAudioSec)과 같다. 0 = 합계 한도 없음(FLUX).
  noAdaptive?: GenerationMode[]; refTotalMax?: number; refTotalEdit?: boolean; refSumSec?: number;
  // ── 개인판 Atlas Cloud 길(26.12.9~, src/lib/atlas.ts) ── 없으면 예전 그대로다(시댄스 · HappyWan · 옴니 모두 안 적는다).
  //   atlasOnly    Atlas 로만 보낼 수 있다(원천 API 연결이 없다 — MAGI-2). 원천 모드 · 회사판에서는 목록에 안 보인다.
  //   modes        고를 수 있는 모드. 없으면 GENERATION_MODES 6개 전부.
  //   ratios       고를 수 있는 비율. 없으면 SEEDANCE_RATIOS(adaptive 포함).
  //   audioAlways  소리가 늘 들어간다(끄는 칸이 API 에 없다) · noLastFrame 마지막 프레임 반환 없음 · noAutoDuration 길이 자동(-1) 없음.
  //   atlasCaps    Atlas 길에서만 다른 한도(HappyWan 편집 · 연장 영상 1개 — Atlas 는 video 칸 하나 · MiniMax 해상도 · 길이 · 늘 소리, 26.12.14~ · Muse 모드, 27.1.2~).
  //                읽는 곳은 modeRefCaps · modelResolutions · modelDurationRange · modelAudioAlways · modelNoAdaptive 다섯.
  atlasOnly?: boolean; modes?: GenerationMode[]; ratios?: string[];
  audioAlways?: boolean; noLastFrame?: boolean; noAutoDuration?: boolean;
  atlasCaps?: { editVidMax?: number; extendVidMax?: number; res?: string[]; dur?: [number, number]; audioAlways?: boolean; noAdaptive?: GenerationMode[]; modes?: GenerationMode[] };
  res?: string[]; dur?: [number, number]; imgMax?: number; vidMax?: number; audMax?: number;
  refVideoSec?: number; refAudioSec?: number; refVideoMaxPx?: number;
  // 레퍼런스 파일 모양(변 · 비율)이 BytePlus 와 다른 모델만(26.12.08~ HappyWan). 없으면 utils API_LIMITS.
  mediaShape?: MediaShape;
  // Shortest reference video the EDITING task accepts, when the model states one.
  editRefVideoMinSec?: number;
  // 모드와 상관없이 넣는 영상 하나의 가장 짧은 길이(26.12.25~ Muse Video 2 4초). 없으면 예전 그대로(편집은 위 칸 · 나머지 2초).
  refVideoMinSec?: number;
  // 편집 · 연장에 붙일 수 있는 수(26.10.2801~ · 연장 오디오 2802~). 없으면 예전 그대로 — 편집 영상 1(새로 넣으면 교체) · 연장 영상 3 ·
  // 연장 이미지 0 · 연장 오디오 0. 문서와 실측으로 확인한 모델만 적는다(지금은 2.5 — 아래 SEEDANCE_25 주석).
  editVidMax?: number; extendVidMax?: number; extendImgMax?: number; extendAudMax?: number;
  outputFormat?: string; outputFormats?: string[]; audioOnly?: boolean;
  // 4K 에서만 다른 것(26.12.18~ HappyWan Prime). 없으면 예전 그대로.
  //   formats4k  4K 일 때 고를 수 있는 출력 형식(첫 값이 기본) — HappyWan 4K 는 mp4 만. resolveOutputFormat 이 해상도를 받으면 이걸 본다.
  //   hdr4k      4K 에서 HDR(dynamic_range)을 고를 수 있다(modelHdrAt).
  formats4k?: string[]; hdr4k?: boolean;
  //   ratios4k   4K 에서만 더 고를 수 있는 비율과 그 비율을 받는 모드(HappyWan Prime DCI — 글→영상 · 레퍼런스). ratioFitsAt 이 본다.
  ratios4k?: { ratios: string[]; modes: GenerationMode[] };
  adaptiveOnly?: GenerationMode[]; autoDurationOnly?: GenerationMode[];
  refTaskTypes?: Partial<Record<GenerationMode, string>>;
  // 초안(480p) → 본편(1080p) 두 단계 생성을 지원하는가. 없으면 초안 토글이 안 보이고,
  // 저장된 draft 값이 남아 있어도 applyTaskConstraints 가 꺼서 보낸다.
  draftMode?: boolean;
  // Gemini Omni only — does this model do first+last frame interpolation as a documented
  // feature? Absent → the older reference_to_video workaround, which is what the Flash
  // preview has always used and must keep using.
  firstLastFrame?: boolean;
  // Gemini Omni only — longest SOURCE clip task:'extend' will accept, in seconds.
  // Stated by the API itself: "Videos longer than 30s are not supported for extension."
  extendMaxSrcSec?: number;
  // Gemini Omni only (26.11.1001~, 1.2 실측) — 없으면 예전 그대로다(1.1 · 미리보기는 하나도 안 적는다).
  //   extendMaxOutSec  연장 결과(원본 + 붙일 길이)의 상한. 없으면 원본 상한 + 붙일 길이 상한(1.1: 30 + 10 = 40).
  //   extendAddSec     한 번에 붙일 수 있는 길이. 없으면 생성 길이 범위(dur) 그대로.
  //   firstLastMaxSec  첫 · 끝 프레임을 둘 다 줄 때의 최대 길이. 없으면 dur 의 최대.
  //   refVideoLong     결과가 overSec 를 넘으면 참조 영상은 max 개까지. 없으면 늘 vidMax.
  //   editMaxSrcSec    편집할 원본의 최대 길이. 없으면 앱이 막지 않는다(API 가 답한다).
  extendMaxOutSec?: number; extendAddSec?: [number, number]; firstLastMaxSec?: number;
  refVideoLong?: { overSec: number; max: number }; editMaxSrcSec?: number;
  // 고를 수 없는 옛 모델(26.11.1001~). 목록 · 설명서 · 권한 목록에서 빠지고, 그 모델로 저장된 프로젝트 · 재생성 · 에이전트 요청은
  // LEGACY_MODEL_IDS 가 새 모델로 옮긴다. 표에 남겨 두는 건 옛 카드를 제대로 읽기 위해서다 — 지우면 그 카드가 Omni 인 줄 몰라
  // (modelProvider → byteplus) 태그가 '2.0' 이 되고 Omni 처리를 타지 않는다.
  retired?: boolean;
  // Gemini Omni only — which `generation_config.video_config.task` values this model offers.
  // Absent → OMNI_DEFAULT_TASKS (the 4 the original Flash preview shipped with), so adding
  // this field cannot change any model that doesn't declare it.
  omniTasks?: string[];
  defaults?: { resolution?: string; ratio?: string; duration?: number; draft?: boolean };
  // 에이전트 설명서(26.10.302~, src/lib/agent-inbox.ts)에 그대로 나간다. guide = 이 모델 프롬프트를 쓸 때 따를 공식
  // 가이드 이름(freewill 커넥터의 official/<guide>), notes = 위 숫자들로는 안 드러나는 사용법 한두 줄.
  // ★ 모델을 추가하면 이 둘도 적는다 — 팀원 PC 의 에이전트는 이걸 읽고 그 모델을 쓴다(커넥터는 손댈 필요 없음).
  guide?: string; notes?: string[];
}[] = [
  // 이 순서가 패널 목록 순서다(회사 묶음 안에서 — model-groups). 알리바바는 Prime 이 HappyWan 위(사용자 2026-12-25 "서로 바꿔야" — 대표 모델이 먼저).
  // 새 프로젝트 기본값은 defaultSettings.model 이 따로 정하고, 목록 첫 줄을 고르는 곳은 없다 — 순서를 바꿔도 기본값은 그대로다.
  // ── MAGI-2 (Sand AI, 26.12.9~) — 위 MAGI2 주석. 개인판에서 보내는 길을 Atlas Cloud 로 골랐을 때만 보인다(atlasOnly). ──
  { id: 'magi-2', name: 'MAGI-2', ...MAGI2,
    notes: ['Sand AI 모델 — 개인판 Atlas Cloud 길에서만. 1080p 고정 · 길이 5~30초(자동 없음) · 소리는 늘 들어간다.',
      '프롬프트에서 레퍼런스는 [Image 1] 처럼 쓰면 보낼 때 @Image1 로 바뀐다. 각 레퍼런스가 무엇(얼굴 · 옷 · 장소 · 카메라 · 소리)을 맡는지 적는다.',
      '첫(+끝) 프레임 · 레퍼런스(이미지 10 · 영상 5 · 오디오 5, 영상 · 오디오는 합계 30초) — 둘은 한 요청에 못 섞는다. 편집 · 연장은 없다.'] },
  // ── HappyWan (알리바바, 26.12.08~) — 위 HAPPYWAN 주석. prime 은 빠른 판(기능 같음 · 생성 값이 약 1.4배 · 동시 한도가 하루 단위로 늘어남). ──
  // 4K · HDR 은 prime 만(26.12.18~ — 위 HAPPYWAN 주석). Atlas 길(개인판)에는 4K 가 없다 — 원천 길에서만.
  { id: 'happywan-prime', name: 'HappyWan Prime', ...HAPPYWAN, res: ['480p', '720p', '1080p', '4k'],
    formats4k: ['mp4'], hdr4k: true,
    ratios4k: { ratios: ['DCI'], modes: ['text_to_video', 'multimodal_reference'] },
    atlasCaps: { ...HAPPYWAN.atlasCaps, res: ['480p', '720p', '1080p'] },
    notes: ['HappyWan 의 빠른 판 — 기능은 같고 생성 값이 약 1.4배(넣은 영상 값은 더 싸다). 급할 때만.',
      '4K 는 이 모델만(누구나 — 4K 권한 없음). 4K 는 mp4(H.265 10비트)로만 나오고, dynamic_range "hdr" 로 HDR 을 고를 수 있다(4K 에서만 · 기본 sdr · 값이 조금 더 든다).',
      '4K 의 글→영상 · 레퍼런스는 비율 "DCI"(17:9 · 4096×2160)도 된다 — 4K 의 16:9 가 곧 UHD(3840×2160). 첫(끝) 프레임 · 편집 · 연장에는 DCI 가 없다.',
      '팀에 HappyWan 키가 있을 때만 보인다. 회사 전체 동시 한도를 같이 쓴다(넘치면 대기열).'] },
  { id: 'happywan', name: 'HappyWan', ...HAPPYWAN,
    notes: ['알리바바 모델 — 팀에 HappyWan 키가 있을 때만 보인다. 길이 2~45초(또는 -1 자동), 480p · 720p · 1080p.',
      '회사 전체에서 동시에 5개까지 돈다 — 넘치면 실패가 아니라 대기열(queued)이다. 6~15분 걸리는 게 보통이니 다시 보내지 말 것.',
      '편집은 비율 adaptive · 길이 -1 로만, 연장은 영상만 받는다. 프롬프트에서 레퍼런스는 Image 1 · Video 1 · Audio 1 처럼 부른다.',
      'BytePlus 에셋(asset://) · 실사 얼굴 자동 인증은 없다 — 사진 · 영상은 원본 그대로 보낸다.'] },
  // ── MiniMax (26.12.12~) — 위 MINIMAX 주석. H3 는 2K 까지, Highspeed 는 768P 까지(더 싸고 빠른 판). ──
  { id: 'MiniMax-H3', name: 'MiniMax H3', ...MINIMAX, res: ['768p', '2k'], atlasCaps: mmAtlasCaps('MiniMax-H3'),
    defaults: { resolution: '768p', ratio: '16:9', duration: 5 },
    notes: ['MiniMax 모델 — 팀에 MiniMax 키가 있을 때만 보인다(개인판은 내 키, 또는 Atlas Cloud 길). 길이 4~15초(자동 없음), 768p · 2k(480p 는 Highspeed). 소리 켬/끔.',
      '글→영상은 비율을 꼭 고른다(adaptive 안 됨). 첫 프레임 · 첫+끝 프레임은 비율이 사진을 따른다(adaptive 고정).',
      '레퍼런스는 이미지 9 · 영상 3 · 오디오 3, 모두 합쳐 12개까지 · 영상 · 오디오는 각 2~15초 · 합계 15초. 프레임과 레퍼런스는 한 요청에 못 섞는다. 편집 · 연장 · 초안 · 마지막 프레임 반환은 없다.',
      '프롬프트에서 레퍼런스는 [Image 1] · [Video 1] · [Audio 1] 처럼 쓰면 보낼 때 reference image 1 · reference video 1 · reference audio 1 로 바뀐다.',
      'BytePlus 에셋(asset://) · 실사 얼굴 자동 인증은 없다 — 사진 · 영상은 원본 그대로 보낸다. 생성 중(running)인 작업은 취소할 수 없다(대기 중만).'] },
  { id: 'MiniMax-H3-Highspeed', name: 'MiniMax H3 Highspeed', ...MINIMAX, res: ['480p', '768p'], atlasCaps: mmAtlasCaps('MiniMax-H3-Highspeed'),
    defaults: { resolution: '768p', ratio: '16:9', duration: 5 },
    notes: ['MiniMax H3 의 빠른 판 — 기능은 같고 해상도는 480p · 768p 까지(2k 없음). 같은 해상도면 H3 보다 싸다(768p 기준 약 3/4).',
      '팀에 MiniMax 키가 있을 때만 보인다. 동시 30개 한도(계정)를 H3 와 같이 쓴다.'] },
  // ── Kling (26.12.15~) — 위 KLING 주석. 3.0(글 · 프레임) · 3.0 Omni(프레임 · 레퍼런스 · 편집), 멀티샷 칸이 있다. ──
  { id: 'kling-3.0', name: 'Kling 3.0', ...KLING, res: ['720p', '1080p', '4k'], dur: [3, 15] as [number, number], noAutoDuration: true,
    modes: ['text_to_video', 'image_to_video_first', 'image_to_video_first_last'] as GenerationMode[],
    ratios: ['16:9', '9:16', '1:1'], noAdaptive: ['text_to_video'] as GenerationMode[],
    adaptiveOnly: ['image_to_video_first', 'image_to_video_first_last'] as GenerationMode[],
    imgMax: 2, vidMax: 0, mediaShape: KLING_SHAPE_3,
    defaults: { resolution: '720p', ratio: '16:9', duration: 5 },
    notes: ['Kling 3.0 — 글→영상 · 첫(+끝) 프레임만. 팀에 Kling 키가 있을 때만 보인다(개인판은 내 키). 720p · 1080p · 4k · 길이 3~15초(자동 없음) · 비율 16:9 · 9:16 · 1:1 · 프롬프트 3072자.',
      '소리는 audio_mode native(켬) · off(끔, 기본) · 멀티샷 multi_shot(기본 켜짐) — 켜 두면 프롬프트에 "shot 1, 3, …; shot 2, 2, …;" 처럼 컷(1~6개 · 초 합 = 전체 길이)을 적을 수 있다.'] },
  { id: 'kling-3.0-omni', name: 'Kling 3.0 Omni', ...KLING, res: ['720p', '1080p', '4k'], dur: [3, 15] as [number, number], noAutoDuration: true,
    modes: ['image_to_video_first', 'image_to_video_first_last', 'multimodal_reference', 'edit_video'] as GenerationMode[],
    ratios: ['16:9', '9:16', '1:1'], noAdaptive: ['multimodal_reference'] as GenerationMode[],
    adaptiveOnly: ['image_to_video_first', 'image_to_video_first_last', 'edit_video'] as GenerationMode[],
    imgMax: 7, vidMax: 1, refTotalMax: 8, refVideoSec: 15.5, mediaShape: KLING_SHAPE_3,
    defaults: { resolution: '720p', ratio: '16:9', duration: 5 },
    notes: ['Kling 3.0 의 레퍼런스 · 편집 판 — 글→영상은 없다. 720p · 1080p · 4k · 길이 3~15초(자동 없음) · 레퍼런스는 비율을 꼭 고른다(16:9 · 9:16 · 1:1).',
      '레퍼런스: 사진 7(영상을 넣으면 4) · 영상 1(3~15.5초). 영상을 넣으면 소리는 없음(off)만 · 멀티샷은 켜짐만. 편집: 영상 1개 · 소리는 off 또는 original(원본 유지) · 멀티샷 없음.',
      '프롬프트의 [Image 1] · [Video 1] 은 보낼 때 @image_01 · @video_1 로 바뀐다. 생성 중 취소는 없다(Kling 에 취소 API 가 없음). BytePlus 에셋(asset://) · 실사 얼굴 자동 인증은 없다 — 사진 · 영상은 원본 그대로 보낸다.'] },
  // ── FLUX (26.12.25~) — 위 FLUX 주석. 두 줄은 같은 모델의 품질(mode) 차이뿐이다(기능 · 해상도 · 길이가 같다). ──
  { id: 'flux-3.1-video', name: 'FLUX 3.1 Video', ...FLUX,
    notes: ['Black Forest Labs 모델 — FLUX 키가 있을 때만 보인다. 길이 5~20초(자동 없음), 720p · 1080p · 2k · 4k. 소리는 늘 들어간다(끄기 없음).',
      '모드는 글→영상 · 첫 프레임 · 레퍼런스 · 편집 — 끝 프레임 · 연장 · 초안은 없다. 레퍼런스는 이미지 · 영상 · 오디오를 합쳐 8개(편집도 원본 영상까지 합쳐 8개). 사진 20MB · 영상 50MB · 영상 · 오디오는 하나에 20초까지.',
      '편집은 영상 하나를 원본 길이(5~20초 정수로 맞춤) · 원본 비율로 고친다. 프롬프트에 무엇을 바꾸고 무엇을 그대로 둘지 같이 적는다("Keep video 1\'s camera and timing unchanged. Replace …").',
      '프롬프트에서 레퍼런스는 [Image 1] · [Video 1] · [Audio 1] 처럼 쓰면 보낼 때 image 1 · video 1 · audio 1 로 바뀐다. 하나하나 무엇에 쓰는지(인물 · 장소 · 움직임 · 음악)를 적어 준다.',
      '생성 중 취소는 없다. BytePlus 에셋(asset://) · 실사 얼굴 자동 인증은 없다 — 사진 · 영상은 원본 그대로 보낸다. 만 18세 미만 인물의 사진 · 영상은 넣지 않는다(BFL 약관).'] },
  { id: 'flux-3.1-video-fast', name: 'FLUX 3.1 Video Fast', ...FLUX,
    notes: ['FLUX 3.1 Video 의 빠른 판 — 기능 · 해상도 · 길이가 같고 조금 싸다. 시안 · 프롬프트 다듬기는 이쪽, 최종본 · 레퍼런스가 많은 장면은 FLUX 3.1 Video.',
      'FLUX 키가 있을 때만 보인다. 나머지 규칙은 FLUX 3.1 Video 와 같다.'] },
  // ── Muse Video 2 (26.12.25~) — 위 META 주석. ──
  { id: 'muse-video-2.0', name: 'Muse Video 2', ...META,
    notes: ['Meta 모델 — Meta 키가 있을 때만 보인다. 720p 하나 · 길이 4~30초(자동 없음) · 비율 16:9 · 9:16 · 4:3 · 3:4 · 1:1 · 21:9(adaptive 없음). 소리는 늘 들어간다(끄기 없음).',
      '모드는 글→영상 · 레퍼런스 · 편집 · 이어 만들기 — 첫 · 끝 프레임은 없다. 첫 장면을 정하려면 레퍼런스 모드에 사진을 넣고 프롬프트에 "The shot opens on [Image 1]." 처럼 적는다.',
      '레퍼런스: 이미지 20 · 영상 5 · 오디오 5. 넣는 영상은 하나 4초 이상 · 모두 합쳐 30초까지 · 비율은 위 여섯 가운데 하나여야 한다(크기 · 24fps 는 앱이 맞춰 보낸다).',
      '편집은 영상 하나를 원본 길이(4~30초 정수로 맞춤) · 원본 비율로 고친다. 소리는 새로 만들어진다 — 원본 소리를 두려면 프롬프트 끝에 "Keep [Video 1]\'s original audio unchanged." 를 적는다.',
      '이어 만들기는 앞 영상의 마지막 장면에서 이어지는 새 부분만 만든다 — 결과에 앞 영상은 들어 있지 않다. 고른 길이가 새로 만드는 길이다. 앞 영상은 프롬프트에서 [Video 1](보낼 때 the previous video)로 부른다. 이 모드에서는 "오디오를 그대로 쓰라" 는 말이 실패한다.',
      '프롬프트의 [Image 1] · [Video 1] · [Audio 1] 은 보낼 때 @Image1 · @Video1 · @Audio1 로 바뀐다. 넣지 않은 번호를 부르면 거절된다. 유명인 · 유명 캐릭터는 막힌다.',
      '생성 중 취소는 없다. BytePlus 에셋(asset://) · 실사 얼굴 자동 인증은 없다.'] },
  // ── Seedance 2.6 · 2.6 Flash (BytePlus 모델 페이지 공개 2026-12-15 · API 는 아직 'coming soon') — 2.5 · 2.5 Flash 와 같은 계열 ──
  // 모델 페이지(ark 콘솔 model/detail, 2026-12-16 확인)가 2.5 와 다르게 적은 것만 덮어쓴다. 나머지(편집 · 연장 · 오디오만 레퍼런스 · 비율 ·
  // 길이 자동 · mov/mp4 · omni_reference_task_type)는 SEEDANCE_25 그대로 — 페이지의 Task Types(Multimodality-to-Video · Edit ·
  // Video Extension) · Limitations(4-30s · 24fps) · API(/contents/generations)가 2.5 와 같다.
  //   2.6       해상도 720p · 1080p · 4k — 480p 가 없다(2.5 는 480p 도). 저장된 480p 는 clampResolution 이 720p 로 올린다.
  //   2.6 Flash 해상도 720p · 1080p(4k ✗) — 2.5 Flash(480p · 720p)와 다르다. 레퍼런스 이미지 10 · 영상 5 · 오디오 5 · 30초(페이지 설명).
  //   초안 ✗ — 둘 다. 'Draft Mode' 글자는 모든 페이지에 있고 지원은 옆 아이콘이 가른다(2.5 = 검은 ✓ · 2.5 Flash · 2.6 · 2.6 Flash = 빈 동그라미).
  //     2.6 은 가격 칸에도 Draft mode 가 없고 해상도에 480p(2.5 초안 해상도)도 없다. 저장된 draft:true 는 applyTaskConstraints 가 끈다.
  // ★ API 가 열리면 무과금 프로브(일부러 틀린 값 → 동기 400)로 먼저 확인할 것 — HANDOFF §5-13:
  //   2.6 레퍼런스 한도(페이지에 없음 — 2.5 값 30/10/10 으로 둠) · 480p · 초안이 정말 없나 · 2.6 4K 가 우리 계정에 열렸나.
  //   생성 문서(2607688)에는 아직 2.6 칸이 없다.
  // 권한(사용자 결정 26.12.16): 2.6 일반 화질(720p · 1080p)은 누구나 — 4K 만 시트 F열 '4K 허용'(allow4k25, model-access.ts FOUR_K_GRANTS). Flash 는 누구나.
  // Atlas 길에는 없다(atlas.ts FAMILY 에 없음 → Atlas 모드 목록에서 빠짐). 목록 순서는 2.6 → 2.6 Flash → 2.5 → 2.5 Flash.
  { id: 'dreamina-seedance-2-6-261215', name: 'Seedance 2.6', ...SEEDANCE_25,
    res: ['720p', '1080p', '4k'],
    draftMode: false,
    defaults: { resolution: '720p', ratio: '16:9', duration: 5, draft: false },
    guide: 'sd25-pe',
    notes: ['2.5 의 다음 판 — 빠른 움직임 · 화질 · 지시 따르기가 낫다(BytePlus 소개). 30초 · 편집 · 연장 · 오디오만 레퍼런스는 2.5 와 같다.',
      '해상도는 720p · 1080p · 4K — 480p 는 없다. 초안(draft)이 없다 — 바로 최종이다(1080p 를 볼 거면 처음부터 1080p 로).',
      '누구나 쓴다. 4K 만 과금 프로젝트에 4K 권한(크레딧 시트 F열)이 있을 때 — 없으면 낮추지 않고 거절한다. 4K 는 같은 길이 1080p 의 약 1.6배 값이다.'] },
  // ★ 출시 보류(12/20 — BytePlus 에 아직 'coming soon', 사용자 "그냥 빼야겠다 모델 라인업에서"). retired 라 목록 · 동시 생성 후보 · 에이전트
  //   설명서 · 권한 목록에 없다. 규칙은 그대로 두었다 — 열리면 아래 retired 한 줄을 지우고 next.json 프로브에 다시 넣는다(HANDOFF §5-13).
  { id: 'dreamina-seedance-2-6-flash-261215', name: 'Seedance 2.6 Flash', ...SEEDANCE_25, retired: true,
    res: ['720p', '1080p'],
    imgMax: 10, vidMax: 5, audMax: 5,
    editVidMax: 5, extendVidMax: 5, extendImgMax: 10, extendAudMax: 5,
    draftMode: false,
    defaults: { resolution: '720p', ratio: '16:9', duration: 5, draft: false },
    guide: 'sd25-pe',
    notes: ['2.6 의 빠르고 싼 판 — 같은 해상도면 2.6 단가의 약 65%. 해상도는 720p · 1080p(4K 없음). 30초 · 편집 · 연장 · 오디오만 레퍼런스는 2.6 과 같다.',
      '초안(draft)이 없다 — 바로 최종이다.',
      '레퍼런스는 이미지 10 · 영상 5 · 오디오 5 까지. 누구나 쓸 수 있다(권한 없음).'] },
  // ── Seedance 2.5 (official, 2026-08-07) ─────────────────────────────────────────────
  // The demo endpoint that used to sit beside this row was retired 2026-08-14; projects
  // saved on it are moved here at hydration (LEGACY_MODEL_IDS in src/lib/model-access.ts),
  // which is safe because the two always had the identical capability set.
  // Permission lives in MODEL_GRANTS (src/lib/model-access.ts), not here — server.ts has
  // to read the same fact and must not import the store.
  { id: 'dreamina-seedance-2-5-260628', name: 'Seedance 2.5', ...SEEDANCE_25, guide: 'sd25-pe',
    notes: ['초안(draft)이 기본 — 480p 로 먼저 보고, 고른 것만 앱 카드의 \'본편\' 으로 1080p(또는 4K)를 만든다(같은 시드·구도를 키운 것). 바로 최종이면 draft:false 와 해상도를 정한다.',
      '4K 는 과금 프로젝트에 4K 권한(크레딧 시트 F열 \'4K 허용\', 기본 꺼짐)이 있을 때만 — 없으면 낮추지 않고 거절한다. 4K 는 같은 길이 1080p 의 약 1.6배 값이다.',
      '1080p · 4K 는 HEVC 10-bit — mov(기본)는 4:4:4 라 일부 편집기·플레이어가 못 열고, mp4 는 4:2:0 이라 더 잘 열린다.'] },
  // ── Seedance 2.5 Flash (BytePlus 정식 출시 2026-11-15) — 2.5 와 같은 기능을 더 싸게, 대신 720p 까지 · 초안 없음 · 레퍼런스 적게 ──
  // 문서(seedance-2-5 튜토리얼 · model-list · model-pricing, 2026-11-16 확인):
  //   해상도 480p · 720p 만(8-bit) — 1080p ✗ · 초안(draft) ✗ · 레퍼런스 이미지 10 · 영상 5 · 오디오 5(2.5 는 30 · 10 · 10)
  //   길이 4~30 · 비율 · mov/mp4 · 편집 · 연장 · 오디오만 레퍼런스 · 첫/끝 프레임 · 마지막 프레임 반환은 2.5 와 같다.
  //   단가(토큰 100만당): 영상 입력 없음 $7.0(2.5 는 480/720p $10.70 · 1080p $11.7) · 영상 입력 있음 $4.3(2.5 $6.40 · $7.0)
  //   → 같은 해상도면 2.5 의 약 65%. 5초 16:9 예시: 480p $0.34 · 720p $0.76 (2.5 는 $0.514 · $1.156 · 1080p $2.843).
  // 실측(2026-11-16, 실제 앱 서버 · TA Test · 같은 프롬프트 · 시드 · 720p 16:9 5초 · 소리 · mp4, 한 쌍):
  //   2.5   cgt-20261116120720-4bnuh 108,900 토큰 $1.165 142초 H.264 High 1280x720 24fps 16.4Mbps
  //   Flash cgt-20261116120719-4hcbj 108,900 토큰 $0.762  68초 같은 규격 10.9Mbps — 토큰은 같고 단가만 다르다(정확히 65%).
  //   그림: 2.5 는 장면을 짜고 카메라가 움직인다(웅덩이 → 발 → 얼굴로 올라감) · Flash 는 정면 한 컷에 지시를 문자 그대로, 움직임 약 57%.
  //   비교 파일: 시댄스 api\flash시험_20261116\. 권한 없음 — 누구나(사용자 11/16). 목록에서 2.5 바로 아래(사용자 11/16).
  { id: 'dreamina-seedance-2-5-flash-261115', name: 'Seedance 2.5 Flash', ...SEEDANCE_25,
    res: ['480p', '720p'],
    imgMax: 10, vidMax: 5, audMax: 5,
    editVidMax: 5, extendVidMax: 5, extendImgMax: 10, extendAudMax: 5,
    draftMode: false,
    defaults: { resolution: '720p', ratio: '16:9', duration: 5, draft: false },
    guide: 'sd25-pe',
    notes: ['2.5 와 같은 기능(30초 · 편집 · 연장 · 오디오만 레퍼런스)을 더 싸게 — 같은 해상도면 2.5 단가의 약 65%. 해상도는 480p · 720p 뿐(1080p 없음).',
      '초안(draft)이 없다 — 바로 최종이다. 레퍼런스는 이미지 10 · 영상 5 · 오디오 5 까지(2.5 는 30 · 10 · 10).',
      '2.5 보다 약 2배 빠르다(720p 5초 실측 68초 vs 142초). 카메라 연출 · 장면 짜임은 2.5 가 낫다 — 시안 · 많이 뽑기는 Flash, 1080p 최종은 2.5 초안 → 본편.'] },
  { id: 'dreamina-seedance-2-0-260128', name: 'Seedance 2.0', guide: 'sd2-pe',
    notes: ['4K 는 누구나 쓸 수 있다(26.11.1801~ 권한 없음). 4K 는 HEVC 10-bit 라 코덱이 없는 PC 에서는 미리보기가 안 될 수 있다.'] },
  { id: 'dreamina-seedance-2-0-fast-260128', name: 'Seedance 2.0 Fast', guide: 'sd2-pe',
    notes: ['빠른 시안용 — 1080p·4K 가 없다.'] },
  { id: 'dreamina-seedance-2-0-mini-260615', name: 'Seedance 2.0 Mini', guide: 'sd2-pe' },
  // ── Gemini Omni 1.2 Flash (2026-11-05 GA) — 1.1 · 미리보기를 대신한다(Google 이 12/3 부터 1.1 요청을 1.2 로 돌린다, 사용자 결정 11/10 "1.1 걍 없애고 1.2") ──
  // 문서 두 곳(AI Studio · Cloud)이 서로 달라서, 이 PC 의 실제 앱 서버(/api/gemini/generate, 팀 키)로 직접 보내 정했다
  // (2026-11-10, 성공한 것은 전부 360p · 합계 약 $1.3, 시험 영상은 'TA Test' 보관):
  //   길이 3~15s — "Requested video duration 16s 0ns exceeds the maximum allowed 15s 0ns" · 2s 는 "minimum allowed 3s".
  //   첫·끝 프레임은 10s 까지 — "Interpolation duration 11 seconds exceeds maximum duration 10 seconds."
  //   레퍼런스 이미지 11장도 받았다(AI Studio 문서 6 · Cloud 문서 10) → 1.1 과 같은 10.
  //   참조 영상: 결과 11s 에 2개는 "Request contains an invalid argument." · 1개는 됨(11.03s). 5s 짜리 참조 영상도 받았다(문서는 3s 까지).
  //   편집 원본 15s 까지 — "Edited video duration (15.958s) exceeds maximum supported source video duration (15s)."
  //   연장: 한 번에 3~10s("Extension duration 11 seconds exceeds maximum duration 10 seconds.") · 원본 + 붙일 길이 30s 까지
  //     (27+3 → 30.04s 됨, 28+3 · 22+10 은 거절). 16s 원본도 됐다(AI Studio 문서의 '원본 15s 까지' 와 다름).
  //   해상도는 1.1 과 같은 enum("Supported values: '360p', '720p', '1080p', '4k'") · 360p → 640x360 · 결과에 소리가 있다.
  //   토큰: 360p 영상 1,931/s(문서와 같다). 연장은 원본도 입력 토큰으로 센다(27s 원본 → 52,137).
  { id: 'gemini-omni-1.2-flash', name: 'Gemini Omni 1.2 Flash', provider: 'gemini', imgMax: 10,
    vidMax: 3, refVideoLong: { overSec: 10, max: 1 }, audMax: 0, dur: [3, 15],
    firstLastFrame: true, firstLastMaxSec: 10, editMaxSrcSec: 15,
    extendMaxSrcSec: 27, extendMaxOutSec: 30, extendAddSec: [3, 10],
    res: ['360p', '720p', '1080p', '4k'],
    omniTasks: [...OMNI_DEFAULT_TASKS, 'extend'], guide: 'gemini-omni-flash-api',
    notes: ['길이 3~15초. 첫·끝 프레임을 공식 지원한다(image_to_video 에 두 장) — 두 장이면 10초까지.',
      '결과가 10초를 넘으면 참조 영상은 1개까지(10초 이하면 3개). 이미지는 10장까지.',
      'edit 원본은 15초까지. extend 는 한 번에 3~10초를 붙이고, 원본 + 붙일 길이가 30초까지.',
      '360p 15초가 1분 안팎, 연장은 2분 안팎. 1080p · 4K 는 업스케일이라 더 걸린다.'] },
  // Omni's reference-image cap is 10, not the Seedance default of 9. It used to live as a
  // literal `>= 10` in the panel; declaring it here is what lets the counter and the upload
  // button read the same number (they briefly disagreed — 9 vs 10 — when the literal was
  // swapped for modelImageMax without giving Omni its own value).
  // ── Measured 2026-08-28 against the live API, not taken from the model card ─────────
  // The card's "Maximum video length: 10 seconds" does NOT hold on this endpoint: a 30.0s
  // clip extended to 33.0s and 13.0s/20.0s clips were accepted as references. So no input
  // length cap is declared — there is no observed value to declare.
  //   audMax 0   Omni takes no audio input at all (generate_audio isn't even a parameter).
  //   vidMax 3   Google's documented per-prompt ceiling; 3 verified working (4 was also
  //              accepted, but undocumented and unverifiable in effect, so 3 stands).
  // These were previously left to the Seedance defaults (3 / 3 / 15.2s) — all three false.
  // The panel enforced the right thing with its own literals, so nothing broke; the
  // DECLARATIONS were the copy that lied, and modelAudioMax() answering "3" is what the
  // model-switch over-capacity warning reads.
  //
  // ★ This model has NO Extend: it answers "Video extension is currently not supported."
  // Schema validation does not reveal that — it accepts task:'extend' for both models
  // identically — which is the whole reason the two entries stay separate.
  // ★ retired(26.11.1002~, 사용자 11/10 "옴니 플래시, 옴니 플래시 1.1 다 없애야") — 고를 수 없다. 옛 카드를 읽으려고만 남긴다.
  //   그때까지 이 모델로 저장된 프로젝트 · 재생성 · 에이전트 요청은 LEGACY_MODEL_IDS 가 1.2 로 옮긴다(작업 4종 모두 1.2 에 있다).
  { id: 'gemini-omni-flash-preview', name: 'Gemini Omni Flash', provider: 'gemini', imgMax: 10, retired: true,
    vidMax: 3, audMax: 0, guide: 'gemini-omni-flash-api',
    notes: ['해상도 설정을 무시하고 늘 720p 로 나온다.',
      '끝 프레임은 비공식 — 참조 방식으로 유도할 뿐 정확한 보간이 아니다. 첫·끝 프레임이 필요하면 Omni 1.2.',
      '생성이 한 번에 끝나는 방식이라 카드가 보통 1분 안팎 "생성 중" 으로 있다가 바로 완성된다.'] },
  // ── Gemini Omni 1.1 Flash ───────────────────────────────────────────────────────────
  // Deliberately does NOT share a capability object with the preview above. The API
  // validates the request SCHEMA, not the model's abilities — probed 2026-08-28, both
  // models return the identical "Supported values: 'text_to_video', 'image_to_video',
  // 'reference_to_video', 'edit', 'extend'" for a bogus task. So the API will happily
  // accept `extend` addressed to the preview and we would never find out from an error.
  // Which model can do what has to live HERE, and the two entries must not be merged.
  //
  // The API's own enum, read back from a rejected value 2026-08-28:
  //   "Supported values: '360p', '720p', '1080p', '4k'"  ← no 480p, no 1440p/2k, no 8k.
  // Confirmed by generating each one and measuring the file (h264 yuv420p 24fps):
  //   360p → 640x360 ($0.34) · 720p → 1280x720 ($1.01)
  //   1080p → 1920x1080 ($1.52) · 4k → 3840x2160 ($3.04)   [per 10s clip]
  // ★ The SAME enum comes back for the Flash preview, but the preview IGNORES the field —
  // asked for 360p/1080p/4k it returned 1280x720 every time (measured, all four). That is
  // why the preview declares no `res` and never sends `resolution`: the API would accept
  // the request and the UI would claim 4K over a 720p file.
  // dur [3,10] is the API's own hard range, stated verbatim when either end is crossed:
  //   "Requested video duration 2s 0ns is less than the minimum allowed 3s 0ns"
  //   "Requested video duration 12s 0ns exceeds the maximum allowed 10s 0ns"
  // So there is no single-shot clip longer than 10s. Length past that comes only from
  // chaining Extend, which appends `duration` seconds each time and has no source-length
  // limit we could find (10.0→13.0, 13.0→16.0, 30.0→33.0, all exact).
  // Ratios verified to render, not just validate: 16:9 → 640x360, 9:16 → 360x640.
  // firstLastFrame: the model card lists "Videos from first and last frames — Supported".
  // Verified 2026-08-28 with a measurable pair (red ball left → red ball right): sending
  // both images under task:'image_to_video' with <FIRST_FRAME>/<LAST_FRAME> reproduced
  // frame 0 and the final frame from the inputs. The old reference_to_video workaround
  // also reproduced them, so this is not a bug fix — it is the documented path, and it
  // drops the "don't treat these as literal frames" disclaimer that route has to carry.
  // ★ retired(26.11.1001~) — 고를 수 없다. 옛 카드를 읽으려고만 남긴다(위 retired 주석). 값은 그때 실측 그대로 둔다.
  { id: 'gemini-omni-1.1-flash', name: 'Gemini Omni 1.1 Flash', provider: 'gemini', imgMax: 10, retired: true,
    vidMax: 3, audMax: 0, dur: [3, 10], firstLastFrame: true, extendMaxSrcSec: 30,
    res: ['360p', '720p', '1080p', '4k'],
    omniTasks: [...OMNI_DEFAULT_TASKS, 'extend'], guide: 'gemini-omni-flash-api',
    notes: ['첫·끝 프레임을 공식 지원한다(image_to_video 에 두 장).',
      'extend 는 30초 이하 원본에 duration 초만큼 이어 붙인다 — 한 번에 최대 40초.',
      '360p 는 1분 안팎, 1080p 는 2분 안팎, 4K 는 20분 넘게 걸리기도 한다.'] },
];
// 고를 수 있는 모델 — 패널 목록 · 에이전트 설명서 · 권한 목록. retired 는 옛 카드를 읽으려고만 표에 남아 있다.
// Atlas 전용(MAGI-2)은 개인판에만 — 회사판 목록 · 에이전트 설명서 · 권한 목록에는 아예 없다(회사판은 Atlas 길이 없다).
export const PICKABLE_MODELS = MODELS.filter(m => !m.retired && (!m.atlasOnly || PERSONAL));

// Capability lookups. Each returns the model's override when present, otherwise the
// exact rule that was in force before per-model overrides existed.
// Atlas 길인가 — 한도 조회가 쓴다. 앱이 뜨기 전(스토어를 만드는 중)에 불려도 던지지 않게 '원천' 으로 본다.
function onAtlasRoute(): boolean { try { return sendRoute() === 'atlas'; } catch { return false; } }
export function modelDurationRange(model: string): [number, number] {
  const m = MODELS.find(x => x.id === model);
  if (m?.atlasCaps?.dur && onAtlasRoute()) return m.atlasCaps.dur;
  const o = m?.dur;
  if (o) return o;
  return modelProvider(model) === 'gemini' ? [3, 10] : [4, 15];
}
export function modelImageMax(model: string): number {
  return MODELS.find(m => m.id === model)?.imgMax ?? 9;
}
export function modelVideoMax(model: string): number {
  return MODELS.find(m => m.id === model)?.vidMax ?? 3;
}
export function modelAudioMax(model: string): number {
  return MODELS.find(m => m.id === model)?.audMax ?? 3;
}
export function modelRefVideoSec(model: string): number {
  return MODELS.find(m => m.id === model)?.refVideoSec ?? API_LIMITS.video.maxDuration;
}
export function modelMediaShape(model: string): MediaShape | undefined {
  return MODELS.find(m => m.id === model)?.mediaShape;
}
export function modelRefVideoMaxPx(model: string): number {
  return MODELS.find(m => m.id === model)?.refVideoMaxPx ?? API_LIMITS.video.maxTotalPx;
}
// Shortest reference video for THIS model in THIS mode. Only editing declares a floor, and
// only on models that state one — every other combination keeps the API-wide 2s, so no
// existing model/mode pair changes.
export function refVideoMinSecFor(model: string, mode: GenerationMode): number {
  const m = MODELS.find(x => x.id === model);
  if (m?.refVideoMinSec !== undefined) return m.refVideoMinSec;   // 모든 모드(Muse Video 2)
  if (mode === 'edit_video' && m?.editRefVideoMinSec !== undefined) return m.editRefVideoMinSec;
  return API_LIMITS.video.minDuration;
}
export function modelRefAudioSec(model: string): number {
  return MODELS.find(m => m.id === model)?.refAudioSec ?? API_LIMITS.audio.maxDuration;
}
// 레퍼런스 영상끼리(오디오끼리) 합친 길이의 상한 — 대개 클립 하나의 상한과 같다(BytePlus · MiniMax 규칙). 따로 적은 모델(refSumSec, 26.12.25~ FLUX)만 다르다.
export function modelRefSumSec(model: string, type: 'video_url' | 'audio_url'): number {
  const own = MODELS.find(m => m.id === model)?.refSumSec;
  if (own !== undefined) return own > 0 ? own : Infinity;
  return type === 'audio_url' ? modelRefAudioSec(model) : modelRefVideoSec(model);
}
// Extend's source-length ceiling, and the longest clip it can ever produce.
// Measured 2026-08-28: a 30.016s source + duration:'10s' returned exactly 40.000s (960
// frames); a 33.0s source was refused outright with "Videos longer than 30s are not
// supported for extension." So the reachable maximum is source 30s + append 10s = 40s,
// and past that the only way on is to re-generate rather than extend again.
export function modelExtendMaxSrcSec(model: string): number | undefined {
  return MODELS.find(m => m.id === model)?.extendMaxSrcSec;
}
export function modelExtendMaxOutSec(model: string): number | undefined {
  const declared = MODELS.find(x => x.id === model)?.extendMaxOutSec;
  if (declared !== undefined) return declared;
  const src = modelExtendMaxSrcSec(model);
  return src === undefined ? undefined : src + modelExtendAddRange(model)[1];
}
// 연장 한 번에 붙일 수 있는 길이. 1.1 은 생성 길이와 같은 3~10s, 1.2 는 생성이 15s 까지 늘었지만 붙이는 건 3~10s 그대로(실측).
export function modelExtendAddRange(model: string): [number, number] {
  return MODELS.find(x => x.id === model)?.extendAddSec ?? modelDurationRange(model);
}
// 첫 · 끝 프레임을 둘 다 줄 때의 최대 길이(1.2: 10s, 실측). 선언이 없으면 그 모델의 최대 길이.
export function modelFirstLastMaxSec(model: string): number {
  return MODELS.find(x => x.id === model)?.firstLastMaxSec ?? modelDurationRange(model)[1];
}
// 참조 영상 수 — 결과가 길면 줄어드는 모델이 있다(1.2: 10s 를 넘으면 1개, 실측 11s 에 2개는 거절).
export function omniRefVideoMax(model: string, outSec: number): number {
  const l = MODELS.find(x => x.id === model)?.refVideoLong;
  return l && outSec > l.overSec ? l.max : modelVideoMax(model);
}
// 편집할 원본의 최대 길이(1.2: 15s, 실측). 없으면 앱이 막지 않는다.
export function modelEditMaxSrcSec(model: string): number | undefined {
  return MODELS.find(x => x.id === model)?.editMaxSrcSec;
}
// Does this model do first+last frame interpolation officially (task:'image_to_video' with
// both frames) rather than through the reference_to_video workaround?
export function modelHasFirstLastFrame(model: string): boolean {
  return MODELS.find(m => m.id === model)?.firstLastFrame === true;
}
// Which Omni video tasks this model offers. The preview declares none and therefore keeps
// exactly the 4 it shipped with — adding 1.1 cannot hand it `extend`.
export function modelOmniTasks(model: string): string[] {
  return MODELS.find(m => m.id === model)?.omniTasks ?? OMNI_DEFAULT_TASKS;
}
// Normalize a stored task against a model. Every read of settings.omniTask goes through
// here, so a task that is merely *stored* (project saved on 1.1, then switched to the
// preview) can never reach a payload, an asset rule, or a chip.
export function resolveOmniTask(model?: string, task?: string): string {
  const ok = modelOmniTasks(model);
  return task && ok.includes(task) ? task : 'text_to_video';
}
// Tasks whose output FRAMING is inherited from the source clip. Verified 2026-08-28:
// `edit` rejects both duration and aspect_ratio; `extend` rejects ONLY aspect_ratio and
// uses duration as the number of seconds to APPEND (10s source + duration:'3s' → 13.0s,
// duration omitted → 20.0s). `resolution` is NOT inherited — both tasks accept it, and
// omitting it caps the output at 720p — so it is sent like any other task's. server.ts
// strips the rejected fields again on the way out: the client is where the UI decides
// what to show, the server is what guarantees the wire is clean.
// Payload `output_format`. Omitted → the API default (mp4), which is what every 2.0 model
// has always sent, so their requests are byte-for-byte unchanged.
export function modelOutputFormat(model: string): string | undefined {
  return MODELS.find(m => m.id === model)?.outputFormat;
}
// The formats this model lets the user choose between. Empty for every model that renders
// only one thing, which is how the picker stays hidden for 2.0 and Omni.
export function modelOutputFormats(model: string): string[] {
  return MODELS.find(m => m.id === model)?.outputFormats ?? [];
}
// What to actually send. A stored choice only counts if THIS model offers it — switching
// 2.5(mov) → 2.0 must not carry `mov` onto a model that never accepted the parameter.
// resolution 을 주면 4K 에서만 다른 형식(formats4k — HappyWan Prime 4K 는 mp4 만, 26.12.18~)을 본다. 안 주는 곳은 예전 그대로다.
export function resolveOutputFormat(model: string, chosen?: string, resolution?: string): string | undefined {
  const at4k = resolution === '4k' ? MODELS.find(m => m.id === model)?.formats4k : undefined;
  if (at4k?.length) return chosen && at4k.includes(chosen) ? chosen : at4k[0];
  const offered = modelOutputFormats(model);
  if (chosen && offered.includes(chosen)) return chosen;
  return modelOutputFormat(model);
}
// 그 해상도에서 고를 수 있는 형식 — 패널이 4K 에서 안 되는 형식(HappyWan mov)을 잠글 때 쓴다. 4K 가 아니면 modelOutputFormats 그대로.
export function modelOutputFormatsAt(model: string, resolution?: string): string[] {
  const at4k = resolution === '4k' ? MODELS.find(m => m.id === model)?.formats4k : undefined;
  return at4k?.length ? at4k : modelOutputFormats(model);
}
// 이 모델 · 해상도에서 HDR(dynamic_range)을 고를 수 있나 — HappyWan Prime 4K 만(26.12.18~, 문서: hdr 은 resolution 4K 일 때만).
// Atlas 길은 4K 가 없어(atlasCaps.res) 보내기가 1080p 로 낮춘 뒤 이 답이 false 가 된다.
export function modelHdrAt(model: string, resolution?: string): boolean {
  return resolution === '4k' && !!MODELS.find(m => m.id === model)?.hdr4k && modelResolutions(model).includes('4k');
}
// 4K 에서만 있는 비율(26.12.18~ — HappyWan Prime DCI). 어느 모델이든 이 값이면 그 모델 · 모드 · 해상도가 받을 때만 남는다.
export const RATIOS_4K_ONLY = ['UHD', 'DCI'];
// 이 모델 · 모드 · 해상도에서 더 고를 수 있는 4K 전용 비율 — 패널 비율 목록 끝에 붙는다.
export function modelRatios4k(model: string, mode: GenerationMode, resolution?: string): string[] {
  const r = MODELS.find(m => m.id === model)?.ratios4k;
  return r && resolution === '4k' && modelResolutions(model).includes('4k') && r.modes.includes(mode) ? r.ratios : [];
}
// 이 비율이 여기서 나갈 수 있나 — 4K 전용 비율만 따진다(나머지는 예전 규칙 그대로 true).
export function ratioFitsAt(model: string, mode: GenerationMode, resolution: string | undefined, ratio: string): boolean {
  return !RATIOS_4K_ONLY.includes(ratio) || modelRatios4k(model, mode, resolution).includes(ratio);
}
// 패널 · 안내에 보이는 비율 이름 — 4K 전용 비율이 있는 모델의 4K 16:9 는 UHD 다(문서: 4K 에서 UHD 와 16:9 는 같다).
export function ratioLabelAt(model: string, resolution: string | undefined, ratio: string): string {
  if (ratio === 'DCI') return 'DCI · 17:9';
  if (ratio === '16:9' && resolution === '4k' && MODELS.find(m => m.id === model)?.ratios4k) return '16:9 · UHD';
  return ratio;
}
export const RATIO_4K_WHY = 'DCI 는 HappyWan Prime 4K 의 글→영상 · 레퍼런스에서만';
// Extension for a finished video. Reads it off the URL the API actually returned, and only
// falls back to the model's declared format when the URL says nothing. Deriving beats
// declaring here: a .mov saved as .mp4 opens in the wrong app, and the declaration can go
// stale the moment BytePlus changes a default — the URL cannot.
export function videoExtFor(url: string | undefined, model: string): string {
  const m = (url || '').split('?')[0].match(/\.(mp4|mov|m4v|webm)$/i);
  if (m) return '.' + m[1].toLowerCase();
  return modelOutputFormat(model) === 'mov' ? '.mov' : '.mp4';
}
// 소리가 늘 들어가나(끄는 칸이 API 에 없다) — MAGI-2 는 늘, MiniMax 는 Atlas 길에서만(26.12.14~). 패널 · 보내기 · 카드 기록이 같이 본다.
export function modelAudioAlways(model: string): boolean {
  const m = MODELS.find(x => x.id === model);
  return m?.audioAlways === true || (m?.atlasCaps?.audioAlways === true && onAtlasRoute());
}
// 이 모드에서 비율 adaptive 를 안 받나 — Atlas 길이면 그 길의 목록(MiniMax H3 Fast 레퍼런스도 안 받음, 26.12.14~), 아니면 모델 표 그대로.
export function modelNoAdaptive(model: string, mode: GenerationMode): boolean {
  const m = MODELS.find(x => x.id === model);
  const list = m?.atlasCaps?.noAdaptive && onAtlasRoute() ? m.atlasCaps.noAdaptive : m?.noAdaptive;
  return !!list?.includes(mode);
}
export function modelAllowsAudioOnly(model: string): boolean {
  return MODELS.find(m => m.id === model)?.audioOnly === true;
}
// 모드(시댄스) · 작업(Omni)별로 붙일 수 있는 레퍼런스 개수 (26.10.302~). 첨부(ChatArea attachFiles — 드래그와
// 에이전트 작업함)와 에이전트 설명서가 같이 읽는다. 0 = 그 종류는 안 받음. 편집 영상이 1개인 모델은 새로 넣으면 '교체' 다
// (여러 개 받는 모델은 더하고, 어느 영상을 고칠지는 프롬프트가 정한다 — 26.10.2801~).
export function modeRefCaps(model: string, mode: GenerationMode): { image: number; video: number; audio: number } {
  switch (mode) {
    case 'multimodal_reference': return { image: modelImageMax(model), video: modelVideoMax(model), audio: modelAudioMax(model) };
    case 'edit_video': {
      const m = MODELS.find(x => x.id === model);
      // Atlas 길이면 그 길의 한도가 먼저다(HappyWan 편집 영상 1개 — atlasCaps). 원천 길은 예전 그대로.
      const atlasV = sendRoute() === 'atlas' ? m?.atlasCaps?.editVidMax : undefined;
      return { image: modelImageMax(model), video: atlasV ?? m?.editVidMax ?? 1, audio: modelAudioMax(model) };
    }
    case 'extend_video': {
      const m = MODELS.find(x => x.id === model);
      const atlasV = sendRoute() === 'atlas' ? m?.atlasCaps?.extendVidMax : undefined;
      return { image: m?.extendImgMax ?? 0, video: atlasV ?? m?.extendVidMax ?? 3, audio: m?.extendAudMax ?? 0 };
    }
    case 'image_to_video_first': return { image: 1, video: 0, audio: 0 };
    case 'image_to_video_first_last': return { image: 2, video: 0, audio: 0 };
    default: return { image: 0, video: 0, audio: 0 };
  }
}
export function omniTaskRefCaps(model: string, task: string): { image: number; video: number; audio: number } {
  switch (task) {
    case 'image_to_video': return { image: 2, video: 0, audio: 0 };   // 시작(·끝) 프레임
    case 'reference_to_video': return { image: modelImageMax(model), video: modelVideoMax(model), audio: 0 };
    case 'edit': case 'extend': return { image: 0, video: 1, audio: 0 };
    default: return { image: 0, video: 0, audio: 0 };
  }
}

// ── 초안 모드 ────────────────────────────────────────────────────────────────────────
// 두 해상도는 문서가 못 박은 값이다 — 둘 다 "다른 값을 넣으면 에러" 라고 적혀 있다.
export const DRAFT_RESOLUTION = '480p';
export const DRAFT_FINAL_RESOLUTION = '1080p';   // 본편 기본
// 본편으로 고를 수 있는 해상도(문서: "1080p or 4K. Setting another resolution causes an error"). 4k 는 FOUR_K_GRANTS 권한이 있을 때만(26.11.1801~).
export const DRAFT_FINAL_RESOLUTIONS = ['1080p', '4k'] as const;
export const draftFinalLabel = (res: string) => (res === '4k' ? '4K' : res);
// 초안 task id 를 본편에 쓸 수 있는 기간은 '만든 때' 로 정해진다.
// 처음엔 created_at 부터 7일(문서 명시). 2026-10-28 BytePlus 담당자 알림: 그날 저녁부터 만든 초안은 14일, 그 전에 만든 것은
// 소급 없이 7일 그대로. 바뀌는 시각을 넉넉하게 2026-10-29 09:00 KST 로 잡는다(사용자: "내일 아침에 맞춰서") — 그 사이 몇 시간치는
// 실제로 14일이어도 7일로 말한다. 만료를 실제보다 늦게 말하는 일(본편을 눌렀는데 BytePlus 가 거절)은 없게.
// 이미 만든 초안의 기간은 바뀌지 않으므로, 이 줄이 있으면 배포 시각과 상관없이 맞다.
const DAY_MS = 24 * 60 * 60 * 1000;
export const DRAFT_14_DAYS_FROM = Date.parse('2026-10-29T09:00:00+09:00');
export function draftValidDays(createdAt: number): number {
  return createdAt >= DRAFT_14_DAYS_FROM ? 14 : 7;
}
export function modelSupportsDraft(model: string): boolean {
  return MODELS.find(m => m.id === model)?.draftMode === true;
}
// 지금 보내면 Draft 로 나가는가. 저장값이 없으면(undefined) 모델 기본값을 따른다.
// 패널 표시·전송 버튼·페이로드가 모두 이 함수 하나로 판단한다 — 셋이 따로 판단하면 화면은
// 1080p 인데 480p 가 나가는 식으로 어긋난다.
export function draftEffective(model: string, draft?: boolean): boolean {
  if (!modelSupportsDraft(model)) return false;
  return draft ?? (MODELS.find(m => m.id === model)?.defaults?.draft === true);
}
// 초안 id 가 언제 만료되는가. startTime 은 생성 API 가 id 를 돌려준 순간이라 created_at 과
// 1초 안팎으로 같다. startTime 이 없으면 timestamp(전송 직전)를 쓴다 — 그쪽이 더 이르므로
// 만료를 실제보다 늦게 말하는 일은 없다.
export function draftExpiresAt(m: { startTime?: number; timestamp?: number; taskId?: string }): number {
  const created = m.startTime || m.timestamp || 0;
  return created + draftDaysOf(m) * DAY_MS;
}
// 그 초안이 며칠짜리인가 — 안내 문구용(7 또는 14).
// Atlas 로 만든 초안(작업 번호 atlas-…, 26.12.9~)은 Atlas 문서대로 7일 — draft-complete "within seven days".
export function draftDaysOf(m: { startTime?: number; timestamp?: number; taskId?: string }): number {
  if (isAtlasTaskId(m.taskId)) return ATLAS_DRAFT_DAYS;
  return draftValidDays(m.startTime || m.timestamp || 0);
}

/**
 * 저장 파일 이름 — 항상 `{모델 상징 id}-{날짜}-{taskId}.{확장자}`.
 *
 * 자동 다운로드와 수동 다운로드가 이 함수 하나만 쓴다. 규칙이 두 벌이면 반드시
 * 갈라진다 — 실제로 Omni 의 이름 규칙은 수동 쪽에만 있었고 자동 쪽에는 없었다.
 *
 * 상징 id 는 NCP 폴더 이름과 같은 값이다(model-access.ts / brandOf). 그래서 받아둔
 * 파일 이름만 보고 NCP 어디에 있는지 알 수 있다:
 *   seedance-2026-09-06-cgt-20260906160839-q26vf.mov
 *      → seedance/{프로젝트}/cgt-20260906160839-q26vf.mov
 *
 * 확장자는 그 클립이 실제로 받은 URL 에서 뽑는다(2.5 는 .mov). 회사가 늘어도
 * 여기는 손댈 것이 없다 — brandOf 규칙 한 줄이면 이름이 알아서 따라온다.
 */
export function downloadFilenameFor(m: Pick<ChatMessage, 'videoUrl' | 'taskId' | 'usedSettings'>): string {
  const model = m.usedSettings?.model || '';
  // 초안은 끝에 -draft 를 단다. 480p 미리보기가 본편과 똑같은 모양의 이름으로 편집 폴더에
  // 섞이면 파일만 보고는 가려낼 방법이 없다. taskId 부분은 그대로라 NCP 위치 규칙도 그대로다.
  const tail = m.usedSettings?.draft ? '-draft' : '';
  return buildDownloadFilename((m.taskId || 'unknown') + tail, videoExtFor(m.videoUrl || '', model), brandOf(model));
}

// 결과물 하나당 정확히 한 번만 받는다. updateMessage 가 "이번에 처음 성공"일 때만
// 부르지만, 그 판정이 어긋나는 날을 대비해 메시지 id 로 한 겹 더 막는다. 이 Set 은
// 프로세스 수명 동안만 산다 — 앱을 다시 켜면 이미 succeeded 라 애초에 안 걸린다.
const autoDownloaded = new Set<string>();
function fireAutoDownload(m: ChatMessage) {
  if (!useAppStore.getState().autoDownload) return;
  if (!m.videoUrl || autoDownloaded.has(m.id)) return;
  // 초안은 받지 않는다. 고르기 위한 480p 미리보기라 대부분 버려지고, 받아둘 것은 본편이다.
  // 초안이 필요하면 카드의 '영상 다운로드' 로 받으면 된다(이름 끝에 -draft).
  if (m.usedSettings?.draft) return;
  autoDownloaded.add(m.id);
  // downloadedAt 은 남기지 않는다 — 그 표시는 수동 클릭("다시 다운로드") 전용이다.
  // 저장 폴더는 여기서 정하지 않는다. 폴더 지정(sessionDownloadDir)은 electron 쪽
  // will-download / saveBlob 이 공통으로 처리하므로 레인과 무관하게 따라온다.
  pinMessageReferences(m);
  void (async () => {
    const meta = await downloadMetaFor(m);
    await downloadViaProxy(m.videoUrl!, downloadFilenameFor(m), meta);
  })().catch(err => console.warn('[AutoDownload] 실패:', err?.message || err));
}

// ─── 받은 영상에 넣는 생성 설정 (26.10.801~, src/lib/settings-box.ts) ─────────────────────────
// 카드 메시지 → 영상 끝에 넣을 설정. 그 메시지가 있는 프로젝트를 찾아 이름도 싣는다(다른 PC 에서 '어느 프로젝트' 를 보여 준다).
export async function settingsPayloadFor(m: ChatMessage): Promise<SettingsPayload | null> {
  const st = useAppStore.getState();
  const owner = st.projects.find(p => p.messages.some(x => x.id === m.id));
  try { return await buildSettingsPayload({ ...m, usedCollection: usedCollectionOf(m) }, { id: owner?.id, name: owner?.name }, __APP_VERSION__); }
  catch (e) { console.warn('[Settings] 설정 만들기 실패(영상은 그대로 받는다):', e); return null; }
}
// 그 카드를 만들 때 채팅에 연결돼 있던 어셋 컬렉션. 26.10.801~ 카드는 보낼 때 적어 두고, 그 전 카드는 멘션한 어셋이 든 컬렉션으로 본다.
export function usedCollectionOf(m: Pick<ChatMessage, 'usedCollection' | 'usedElementImages'>): { id: string; name: string } | undefined {
  if (m.usedCollection?.id) return m.usedCollection;
  const st = useAppStore.getState();
  for (const e of m.usedElementImages || []) {
    const cid = st.elementAssets.find(x => x.id === e.elementId)?.collectionId;
    const c = cid ? st.assetCollections.find(x => x.id === cid) : undefined;
    if (c) return { id: c.id, name: c.name };
  }
  return undefined;
}
// 지금 이 채팅에 연결된 어셋 컬렉션 — 보낼 때 카드에 적는다(usedCollection).
export function boundCollectionOf(projectId: string): { id: string; name: string } | undefined {
  const st = useAppStore.getState();
  const c = st.assetCollections.find(x => x.id === st.projectCollectionId[projectId]);
  return c ? { id: c.id, name: c.name } : undefined;
}
// 다운로드에 실어 보낼 설정 — 받은 영상에는 늘 넣는다(끄는 칸은 26.10.802 에서 뺐다: 사용자 "당연히 다 넣어주는 거지").
// 예전에 껐던 PC 의 저장값(embedSettings: false)이 남아 있어도 이제 아무도 안 읽는다.
export async function downloadMetaFor(m: ChatMessage): Promise<SettingsPayload | undefined> {
  return (await settingsPayloadFor(m)) || undefined;
}
// 받은 영상의 레퍼런스 원본을 30일 캐시 정리에서 뺀다(서버가 라이브러리 폴더로 한 벌 옮겨 둔다). 30일이 지나 그 영상을
// 끌어다 놓아도 이 PC 에서는 레퍼런스까지 되살아나게. 어셋 라이브러리 그림(libId)은 원래 지워지지 않는다.
export function pinMessageReferences(m: Pick<ChatMessage, 'usedAssets' | 'usedElementImages'>): void {
  const ids = [...new Set([
    ...((m.usedAssets as any[]) || []).map(a => a?.cacheId),
    ...((m.usedElementImages as any[]) || []).filter(e => !e?.libId).map(e => e?.cacheId),
  ].filter((x): x is string => typeof x === 'string' && !!x))];
  if (!ids.length) return;
  fetch('/api/cache/pin', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids }) })
    .catch(() => { /* 다음에 받을 때 다시 */ });
}

// The key an @mention actually resolves on. Paste-to-mention matches a typed name against
// element names case-insensitively and ignoring spaces, so "Don Moretti", "don moretti"
// and "donmoretti" are ONE name as far as the prompt is concerned.
// Two elements sharing this key inside one collection are indistinguishable to that
// resolver — it would pick whichever the sort happened to put first, and quietly send the
// wrong images. That is why this is exported rather than kept local: the place that
// CREATES elements has to reject collisions by exactly the rule the resolver uses, or the
// check is decorative. Only the bound collection feeds mentions, so equal names in
// different collections are fine and always have been.
export function mentionKey(name: string): string {
  return name.toLowerCase().replace(/\s+/g, '');
}

// "don_moretti.png" → "don_moretti". The name is already on the file; drag-and-drop intake
// reads it instead of making the user retype it.
export function fileBaseName(fileName: string): string {
  return fileName.replace(/\.[^.]+$/, '').trim() || '이름 없음';
}

// "don_moretti_02" → "don_moretti". Strips ONE trailing index — the separator is optional
// so "hero2" counts, and "(3)" / "[3]" wrappers are handled too. Used to spot the files that
// are obviously frames of one asset rather than separate assets.
// Deliberately conservative: a name that is nothing but digits keeps its digits, or
// "1.png, 2.png, 3.png" would all collapse into one nameless group.
export function stripTrailingIndex(base: string): string {
  const m = /^(.*?)[\s._\-#]*(?:\(|\[)?\d{1,3}(?:\)|\])?$/.exec(base);
  const head = m?.[1]?.replace(/[\s._\-#]+$/, '') ?? '';
  return head || base;
}

// Natural order, so _2 lands before _10 instead of after it. Images inside one asset are
// positional ([Image N] markers at send time), so their order is not cosmetic.
function naturalCompare(a: string, b: string): number {
  const ax = a.match(/\d+|\D+/g) || [], bx = b.match(/\d+|\D+/g) || [];
  for (let i = 0; i < Math.max(ax.length, bx.length); i++) {
    const x = ax[i], y = bx[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    const nx = /^\d/.test(x), ny = /^\d/.test(y);
    if (nx && ny) { const d = parseInt(x, 10) - parseInt(y, 10); if (d) return d; }
    else if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

/**
 * How a set of dropped filenames becomes assets.
 *   'each'   — one asset per file (what the filename literally says)
 *   'single' — all of it is one asset
 *   'auto'   — files whose names differ only by a trailing index are ONE asset
 *
 * Returns groups of indices INTO the input array, in first-seen order, with each group's
 * files in natural order. Pure and index-based so the caller keeps its own File objects and
 * this stays testable without a DOM.
 */
export function groupElementFiles(fileNames: string[], mode: 'auto' | 'each' | 'single'): { name: string; files: number[] }[] {
  const bases = fileNames.map(fileBaseName);
  if (mode === 'each') return bases.map((name, i) => ({ name, files: [i] }));
  if (mode === 'single') return fileNames.length ? [{ name: stripTrailingIndex(bases[0]) || bases[0], files: bases.map((_, i) => i) }] : [];

  const order: string[] = [];
  const byKey = new Map<string, number[]>();
  bases.forEach((b, i) => {
    const key = mentionKey(stripTrailingIndex(b));
    if (!byKey.has(key)) { byKey.set(key, []); order.push(key); }
    byKey.get(key)!.push(i);
  });
  return order.map(key => {
    const idx = byKey.get(key)!.sort((a, b) => naturalCompare(bases[a], bases[b]));
    // A group of one was never an index series — keep the filename exactly as it is.
    return { name: idx.length > 1 ? stripTrailingIndex(bases[idx[0]]) : bases[idx[0]], files: idx };
  });
}

// A name that cannot collide with anything in `takenKeys`, comparing on mentionKey rather
// than on the raw string — "Don Moretti" and "donmoretti" are the same name to the mention
// resolver, so treating them as different here would hand it back the ambiguity this is
// meant to prevent. Starts at 2 because the existing one is the first.
export function uniqueElementName(base: string, takenKeys: Set<string>): string {
  if (!takenKeys.has(mentionKey(base))) return base;
  for (let n = 2; n < 1000; n++) {
    const cand = `${base} ${n}`;
    if (!takenKeys.has(mentionKey(cand))) return cand;
  }
  return `${base} ${uuidv4().slice(0, 4)}`;
}
// Payload `omni_reference_task_type` — tells the API which task the user picked instead of
// making it infer one from the prompt's wording. Undefined for every model that doesn't
// declare the map and for modes outside the reference family, so those requests are
// unchanged. See the refTaskTypes note on SEEDANCE_25 for what was measured.
export function modelRefTaskType(model: string, mode: GenerationMode): string | undefined {
  return MODELS.find(m => m.id === model)?.refTaskTypes?.[mode];
}
// The value to actually assert for THIS request — read off the content array that is about
// to be sent, not off the mode alone.
// The mode and the attachments can legitimately disagree for a moment: switching modes
// clears assets, mention-based element images arrive from the library rather than the
// panel, and a restored/regenerated card can land with a reference the app couldn't
// re-upload. Declaring `edit` when no video actually made it into the payload converts
// something the API used to muddle through (infer from the prompt) into a hard rejection.
// So: assert only what the request can back up, and otherwise stay silent and let the API
// infer exactly as it did before this parameter existed. Silence is never worse.
export function refTaskTypeFor(
  model: string, mode: GenerationMode, content: { role?: string }[],
): string | undefined {
  const t = modelRefTaskType(model, mode);
  if (!t) return undefined;
  const roles = content.map(c => c.role).filter(Boolean) as string[];
  // edit / extend act ON a video; reference just needs something to reference.
  const backed = t === 'reference'
    ? roles.some(r => r.startsWith('reference_'))
    : roles.includes('reference_video');
  return backed ? t : undefined;
}

// ── Task-type constraints ────────────────────────────────────────────────────────────
// Some modes only accept one ratio / one duration. Returns what must be forced, or null.
// Declared per model as DATA (MODELS.adaptiveOnly / autoDurationOnly) rather than an
// `if (model === …)` scattered across the UI and the send path — those two drifting apart
// is exactly how a constraint gets enforced in the panel but not in the payload.
export function ratioLockedFor(model: string, mode: GenerationMode): boolean {
  return (MODELS.find(m => m.id === model)?.adaptiveOnly ?? []).includes(mode);
}
export function durationLockedFor(model: string, mode: GenerationMode): boolean {
  return (MODELS.find(m => m.id === model)?.autoDurationOnly ?? []).includes(mode);
}
// One place that answers "what must this request actually carry", used by both the
// settings panel (to lock the controls) and handleSend (to fix the payload).
// 비율·길이만. 모드를 바꿀 때의 기본값 계산(settingsDefaultsFor)도 이것을 쓴다 — 거기에
// Draft 의 480p 를 섞으면 저장된 해상도가 480p 로 덮여, Draft 를 꺼도 480p 가 남는다.
function applyModeConstraints<T extends { ratio: string; duration: number }>(
  model: string, mode: GenerationMode, settings: T,
): T {
  const out = { ...settings };
  const m = MODELS.find(x => x.id === model);
  if (ratioLockedFor(model, mode)) out.ratio = 'adaptive';
  // 비율 목록을 따로 적은 모델(MAGI-2 — adaptive 없음)은 목록 밖 값을 기본 비율로. 안 적은 모델은 예전 그대로.
  else if (m?.ratios && !m.ratios.includes(out.ratio)) out.ratio = m.defaults?.ratio ?? m.ratios[0];
  // 그 모드에서 adaptive 를 안 받는 모델(MiniMax 글→영상, 26.12.12~) — 남은 adaptive 는 기본 비율로(패널도 같은 값을 보인다 — modelRatiosFor).
  else if (out.ratio === 'adaptive' && modelNoAdaptive(model, mode)) out.ratio = m?.defaults?.ratio ?? '16:9';
  if (durationLockedFor(model, mode)) out.duration = -1;
  // 자동 길이가 없는 모델(MAGI-2)은 -1 을 기본 길이로.
  else if (m?.noAutoDuration && out.duration === -1) out.duration = m.defaults?.duration ?? m.dur?.[0] ?? 5;
  // 자동 길이가 없는 모델은 길이를 그 길의 범위 안으로(26.12.14~ — 원천 4초로 맞춰 둔 Highspeed 를 Atlas(5~15초)로 보낼 때). 범위 안이면 그대로.
  if (m?.noAutoDuration && out.duration !== -1) {
    const [lo, hi] = modelDurationRange(model);
    out.duration = Math.max(lo, Math.min(hi, out.duration));
  }
  return out;
}
// 고를 수 있는 모드 · 비율 · 자동 길이(26.12.9~ MAGI-2). 안 적은 모델은 예전 그대로(6모드 · SEEDANCE_RATIOS · 자동 있음).
export function modelModes(model: string): GenerationMode[] {
  const m = MODELS.find(x => x.id === model);
  if (m?.atlasCaps?.modes && onAtlasRoute()) return m.atlasCaps.modes;   // Atlas 길에만 없는 모드(Muse 이어 만들기, 27.1.2~)
  return m?.modes ?? GENERATION_MODES.map(x => x.id);
}
/** 지금 보내는 길(Atlas Cloud)에만 없는 모드면 그 까닭, 아니면 '' — 원천 길에서 골라 둔 모드가 길을 바꾼 뒤 남은 것. 패널 안내 · 보내기 경고가 같이 쓴다. */
export function modeRouteReason(model: string, mode: GenerationMode): string {
  if (modelModes(model).includes(mode)) return '';
  const m = MODELS.find(x => x.id === model);
  return onAtlasRoute() && (m?.modes ?? GENERATION_MODES.map(x => x.id)).includes(mode)
    ? `${m?.name || model} 의 ${GENERATION_MODES.find(x => x.id === mode)?.name || mode} 는 Atlas Cloud 에 없어요 — 다른 모드를 고르거나, 설정 › 내 키 에서 보내는 길을 '원천 API' 로 바꿔 주세요.` : '';
}
export function modelRatios(model: string): string[] {
  return MODELS.find(m => m.id === model)?.ratios ?? SEEDANCE_RATIOS;
}
// 이 모드에서 고를 수 있는 비율 — adaptive 를 안 받는 모드(noAdaptive, MiniMax 글→영상)면 빼고. 안 적은 모델 · 모드는 modelRatios 그대로.
export function modelRatiosFor(model: string, mode: GenerationMode): string[] {
  const list = modelRatios(model);
  return modelNoAdaptive(model, mode) ? list.filter(r => r !== 'adaptive') : list;
}
// 레퍼런스 모드의 합계 상한(MiniMax 12). 없으면 undefined — 종류별 한도만 본다.
export function modelRefTotalMax(model: string): number | undefined {
  return MODELS.find(m => m.id === model)?.refTotalMax;
}
// 이 모드에서 지킬 합계 상한 — 레퍼런스 모드는 refTotalMax, 편집은 그 상한을 같이 쓰는 모델(refTotalEdit — FLUX)만. 없으면 undefined.
export function modelRefTotalFor(model: string, mode: GenerationMode): number | undefined {
  if (mode === 'multimodal_reference') return modelRefTotalMax(model);
  return mode === 'edit_video' && MODELS.find(m => m.id === model)?.refTotalEdit ? modelRefTotalMax(model) : undefined;
}
export function modelHasAutoDuration(model: string): boolean {
  return !MODELS.find(m => m.id === model)?.noAutoDuration;
}
export function applyTaskConstraints<T extends { ratio: string; duration: number; resolution?: string; draft?: boolean }>(
  model: string, mode: GenerationMode, settings: T,
): T {
  const out = applyModeConstraints(model, mode, settings);
  // Draft 는 480p 하나뿐이다 — 다른 해상도는 API 가 거절한다(문서). 켜졌는지는 draftEffective
  // 가 정한다: 저장값이 없으면 모델 기본값(2.5 = 켜짐), 초안을 모르는 모델은 늘 꺼짐.
  // 결과에는 실제로 나간 값을 true/false 로 적는다 — usedSettings 로 남아 재사용·재생성이
  // "그 카드 그대로" 를 되살릴 수 있어야 한다(기본값이 나중에 바뀌어도).
  // 비율·길이와 같은 규칙으로 저장값은 건드리지 않는다: 이 함수의 결과는 페이로드와
  // usedSettings 로만 간다.
  const d = draftEffective(model, out.draft);
  out.draft = d;
  if (d) out.resolution = DRAFT_RESOLUTION;
  return out;
}

// ── What a mode should START at, for THIS model ──────────────────────────────────────
// Picking a generation mode used to inherit whatever the previous mode left behind, so a
// 2.5 edit's forced `adaptive`/-1 followed you into Extend, and 2.0's 16:9/5s followed you
// into 2.5 where the documented default is adaptive/-1. Different models genuinely have
// different defaults, and each mode may pin some of them — so the answer is composed, not
// looked up: model defaults → mode constraints → validity for that model.
// Only called from an explicit user action (mode switch). Never from a watcher: that is
// what turned "lock" into "silently overwrote your setting" the first time round.
export function settingsDefaultsFor(model: string, mode: GenerationMode): { resolution: string; ratio: string; duration: number; draft: undefined } {
  const d = MODELS.find(m => m.id === model)?.defaults;
  const base = {
    resolution: d?.resolution ?? defaultSettings.resolution,
    ratio: d?.ratio ?? defaultSettings.ratio,
    duration: d?.duration ?? defaultSettings.duration,
  };
  // applyTaskConstraints 가 아니다 — 그쪽은 Draft 의 480p 까지 덮어쓰는데, 여기 결과는 프로젝트에
  // 저장된다. 480p 가 저장되면 Draft 를 꺼도 480p 가 남는다.
  const withMode = applyModeConstraints(model, mode, base);
  // Structural validity last — a default is worthless if the model can't accept it.
  if (!modelResolutions(model).includes(withMode.resolution)) withMode.resolution = fallbackResolution(model);
  if (withMode.duration !== -1) {
    const [lo, hi] = modelDurationRange(model);
    withMode.duration = Math.max(lo, Math.min(hi, withMode.duration));
  }
  // Draft 도 '모델 기본값을 따름' 으로 되돌린다. 모드를 바꾸면 해상도·비율·길이가 모델 기본값으로
  // 돌아가는 것과 같은 규칙이고, 2.5 는 어느 모드든 Draft 로 시작한다.
  return { ...withMode, draft: undefined };
}
// Which backend a model routes to. Gemini Omni → Interactions API (server
// /api/gemini/*, key NANOBANANA_STUDIO_KEY); everything else → BytePlus. This is
// the single switch the send path / settings UI branch on. Default byteplus.
// 표에 없는 kling-* (12/16 뺀 4.0 · 4.0 Flash — 12/15 시험판에서 저장된 프로젝트 · 카드)는 BytePlus 로 떨어지지 않고 Kling 길에 남는다 —
// 거기서 klPayload 가 '없는 모델' 로 거절한다(나가지 않음 · 과금 없음). 예전엔 BytePlus 에 model 'kling-4.0' 으로 나갔다(시험 cases/kling 10-1).
// flux-* · muse-* 도 같다(26.12.25~) — 표에 없는 FLUX · Muse 이름이 BytePlus 로 나가지 않게.
export function modelProvider(model: string): 'byteplus' | 'gemini' | 'alibaba' | 'sandai' | 'minimax' | 'kling' | 'bfl' | 'meta' {
  return MODELS.find(m => m.id === model)?.provider || (/^kling-/.test(String(model || '')) ? 'kling' : /^flux-/.test(String(model || '')) ? 'bfl' : /^muse-/.test(String(model || '')) ? 'meta' : 'byteplus');
}
// 작업 조회 · 취소 주소 — 카드의 모델로 고른다(26.12.08~ HappyWan · 26.12.12~ MiniMax). 서버가 그 회사 응답을 BytePlus 모양으로 바꿔 주므로
// 폴링 · 취소 코드는 같다. 모르는 모델 · 옛 카드는 BytePlus 그대로. 카드의 모델(usedSettings.model)은 저장되므로 껐다 켜도 같은 길로 묻는다.
// Atlas 로 보낸 카드(작업 번호 'atlas-…', 26.12.9~)는 모델과 상관없이 Atlas 길 — 그 뒤 보내는 길을 원천으로 바꿔도 그 카드는 Atlas 에 묻는다.
export function taskApiBase(model?: string, taskId?: string): string {
  if (isAtlasTaskId(taskId)) return '/api/atlas/tasks';
  const p = modelProvider(model || '');
  return p === 'alibaba' ? '/api/happywan/tasks' : p === 'minimax' ? '/api/minimax/tasks' : p === 'kling' ? '/api/kling/tasks' : p === 'bfl' ? '/api/bfl/tasks' : p === 'meta' ? '/api/meta/tasks' : '/api/byteplus/tasks';
}
// 그 모델의 키가 지금 있나(원천 길) — 팀 · 내 키로 받는 회사(HappyWan · MiniMax · Kling)와 개인판 BytePlus 를 따진다. 나머지는 늘 true.
export function providerKeyOn(model: string): boolean {
  const p = modelProvider(model);
  if (p === 'alibaba') return (useAppStore.getState() as any).happywanOn === true;
  if (p === 'minimax') return (useAppStore.getState() as any).minimaxOn === true;
  if (p === 'bfl') return (useAppStore.getState() as any).bflOn === true;
  if (p === 'meta') return (useAppStore.getState() as any).metaOn === true;
  // Kling 은 키에 더해 출시 예정 잠금이 풀려야 한다(26.12.17~) — 닫혀 있으면 isModelAllowed · 설명서 · 보내기가 모두 막는다. 4.0 계열은 늘 닫힘(26.12.30~).
  if (p === 'kling') return (useAppStore.getState() as any).klingOn === true && !modelComingSoon(model);
  // 개인판 시댄스(BytePlus)도 내 키가 있어야(12/20 — 개인판 점검). 예전엔 늘 true 라 MiniMax 키만 있는 사람이 시댄스 + H3 를 같이 보내면
  // H3 만 만들어지고(과금) 시댄스 카드는 서버에서 '키 없음' 으로 실패했다. 이제 목록 · 동시 생성 후보 · 보내기 · 짝 불러오기가 다 막는다.
  if (p === 'byteplus') return !PERSONAL || (useAppStore.getState() as any).byteplusOn !== false;
  return true;
}
// 위 판정이 보는 값을 한 줄로 — 화면 · 설명서 캐시가 이것 하나를 구독하면 키 · 길이 바뀔 때 다시 그린다(회사가 늘어도 여기만).
export const providerKeySig = (s: AppState): string => [s.byteplusOn, s.happywanOn, s.minimaxOn, s.klingOn, s.klingOpen, s.bflOn, s.metaOn, s.personalRoute].join('|');
// 출시 예정인 모델인가(26.12.17~) — Kling 3.0 둘은 잠금이 닫혀 있을 때, 4.0 계열은 늘(26.12.30~, kling.ts KL_SOON_MODELS). 목록엔 '출시 예정'으로 보이고 고를 수 없다.
export function modelComingSoon(model: string): boolean {
  return !!klSoonName(model) || (modelProvider(model) === 'kling' && (useAppStore.getState() as any).klingOpen !== true);
}

// ── 개인판 보내는 길(26.12.9~) — 원천 API(BytePlus · 알리바바 · Google 직통) / Atlas Cloud ──────────────────────
// 정하는 곳은 서버 하나다('내 키' 파일에 키와 같이 암호화 저장 — /api/personal/status 의 route). App.tsx 가 그 값을 personalRoute 에 올린다.
// 새로 보낼 때만 이 값을 본다 — 이미 만든 카드는 작업 번호로 길을 안다(taskApiBase). 회사판은 늘 direct.
export type SendRoute = 'direct' | 'atlas';
export function sendRoute(): SendRoute {
  return PERSONAL && (useAppStore.getState() as any).personalRoute === 'atlas' ? 'atlas' : 'direct';
}
/** 이 모델을 지금 길로 보낼 수 있나(키는 따로 본다) — Atlas 길이면 Atlas 에 있는 모델만(옴니 ✗), 원천 길이면 Atlas 전용(MAGI-2)은 빼고. */
export function modelOnRoute(model: string): boolean {
  if (sendRoute() === 'atlas') return atlasHasModel(model);
  return !MODELS.find(m => m.id === model)?.atlasOnly;
}
/** 목록에 안 보이는 까닭(짧게) — 패널 자리 글 · 보내기 경고가 같이 쓴다. 보이면 ''. */
export function routeBlockReason(model: string): string {
  if (modelOnRoute(model)) return '';
  return sendRoute() === 'atlas' ? 'Atlas 에 없음' : 'Atlas Cloud 전용';
}

// ── Resolution: three layers, deliberately separate ─────────────────────────
// Mixing them is what makes this kind of gate rot. Keep them apart:
//   modelResolutions   — what the model can EVER do (structural, no policy)
//   allowedResolutions — structural ∩ per-project 4k permission (UI + send)
//   clampResolution    — walk an invalid value DOWN to the nearest allowed one

// Structural capability. Verified live against the API 2026-07-27 (BytePlus validates
// `resolution` before creating a task, so this was probed at zero cost):
//   flagship 2.0 → 480p/720p/1080p/4k   ·   fast → no 4k   ·   mini → no 1080p
// The docs then stated "4k: Only supported by Seedance 2.0" — 2.5 got 4k later (its own res list, 26.11.1801).
//
// ★ The hydration clamp MUST use this one, never allowedResolutions. Hydration runs at
// boot, before the tracker list has been checked (and a project may have no code yet) → the 4k
// permission can be false at that moment. Clamping against policy there would wipe a saved '4k'
// setting on restart. Structural validity is the right question for stored data; the
// live permission gate belongs at render + send time.
export function modelResolutions(model: string): string[] {
  const m = MODELS.find(x => x.id === model);
  // Atlas 길에서만 다른 해상도(MiniMax Highspeed 자리 = Atlas H3 Fast 480p 만, 26.12.14~). 앱은 원천 길로 뜨므로 되살리기(hydration) 때는 원천 표를 본다.
  if (m?.atlasCaps?.res && onAtlasRoute()) return m.atlasCaps.res;
  const o = m?.res;
  if (o) return o;                                        // explicit override wins
  if (modelProvider(model) === 'gemini') return ['720p']; // Omni is 720p only
  if (model.includes('fast') || model.includes('mini')) return ['480p', '720p'];
  return ['480p', '720p', '1080p', '4k'];
}
// 저장값이 그 모델에 없을 때 기본으로 갈 해상도 — 예전 그대로 720p, 그 모델에 720p 가 없으면(MiniMax 768p · MAGI-2 1080p) 그 모델 기본값.
export function fallbackResolution(model: string): string {
  const ok = modelResolutions(model);
  if (ok.includes('720p')) return '720p';
  const d = MODELS.find(m => m.id === model)?.defaults?.resolution;
  return d && ok.includes(d) ? d : ok[0] || '720p';
}

// Structural ∩ policy. 4k is gated only for models in FOUR_K_GRANTS (model-access.ts) — 26.11.1801~ that is Seedance 2.5,
// on the billing project's sheet column F ('4K 허용', default off). Every other model with 4k structurally (2.0, Omni)
// offers it to everyone: 2.0 4K was opened to all (사용자 11/18 "2.0 4k 는 이제 그냥 풀고"), and Omni bills to Google on a
// different key so the BytePlus credit gate never applied to it (owner's call, 2026-08-28). Fast/Mini/Flash still can't
// gain 4k — it isn't in their structural list.
// allow4k25 = 그 과금 프로젝트의 '2.5 4K' 권한(isFourKAllowed). 이름은 옛 그대로 두고 뜻만 좁혔다 — 부르는 곳이 여럿이라.
export function allowedResolutions(model: string, allow4k25: boolean): string[] {
  const gated = !!FOUR_K_GRANTS[resolveModelId(model)];
  return modelResolutions(model).filter(r => r !== '4k' || !gated || allow4k25);
}
// 이 모델의 4K 가 시트 권한을 따지는가(2.5 → true · 2.0/Omni → false). 화면 문구 · 에이전트 설명서가 쓴다.
export function fourKNeedsGrant(model: string): boolean {
  return !!FOUR_K_GRANTS[resolveModelId(model)] && modelResolutions(model).includes('4k');
}

// Step DOWN to the nearest allowed tier (4k→1080p→720p→480p) rather than snapping to a
// hardcoded '720p'. Losing 4k permission should land the user on 1080p — the next thing
// down — not two tiers below where they were.
export function clampResolution(model: string, res: string, allow4k: boolean): string {
  const ok = allowedResolutions(model, allow4k);
  if (ok.includes(res)) return res;
  // 360p exists only on Gemini Omni 1.1, 480p only on Seedance — neither model sees the
  // other's rung, because every step is filtered through `ok` first.
  // 2k · 768p 는 MiniMax 만(26.12.12~) — 다른 모델의 ok 에는 없어서 그 모델들의 걸음은 예전과 같다(768p 저장값 → 720p, 2k → 1080p).
  const ladder = ['4k', '2k', '1080p', '768p', '720p', '480p', '360p'];
  // Lowest tier this model offers. Every res list is written low→high, so it's ok[0] —
  // but derive it from the ladder instead of trusting that ordering, because this is the
  // value someone lands on by accident and it must never be the expensive one.
  const lowest = [...ladder].reverse().find(r => ok.includes(r)) || '720p';
  const from = ladder.indexOf(res);
  // Unknown/legacy value → app default, never a silent promotion to a higher tier.
  if (from < 0) return ok.includes('720p') ? '720p' : lowest;
  for (let i = from + 1; i < ladder.length; i++) if (ok.includes(ladder[i])) return ladder[i];
  // Nothing BELOW the current value is available, i.e. the value sits under this model's
  // whole range (480p → Omni 1.1, whose floor is 720p). Step UP to the floor, never to the
  // top of the list — the old `ok[ok.length - 1]` returned the HIGHEST tier here, which
  // turned a 480p → 1.1 model switch into a silent jump to 4K ($3.04 vs $1.01 per 10s).
  // Unreachable before 2026-08-28: every model until then supported 480p, so `res` was
  // always either in the list or matched by the loop above.
  return lowest;
}

// ── 모델 바꾸기(26.12.18~) — 설정 정리 · 레퍼런스 정리 ─────────────────────────────────────────────────────────
// 패널 Model 칸(SettingsPanel)과 두 모델 보내기가 같이 쓴다. 예전엔 설정 정리가 패널 onChange 안에 있었고, 회사가 바뀌거나 모드 · Omni
// 작업이 강제되면 레퍼런스를 통째로 지웠다(사용자 12/18 "모델 바꾸면 레퍼런스가 다 지워짐"). 이제 새 모델이 못 받는 것만 빼고(refFit),
// 바꾼 설정 · 뺀 레퍼런스와 그 까닭을 돌려준다 — 패널이 Model 칸 아래 안내로 보이고 되돌리기를 준다. 둘 다 순수 함수(스토어를 안 고친다).
export type SettingChange = { key: string; label: string; from: string; to: string; reason: string };
export type RefDrop = { asset: Asset; reason: string };

const modelNameOf = (model: string) => MODELS.find(m => m.id === model)?.name || model;
const resLabelOf = (r?: string) => (r === '4k' ? '4K' : r === '2k' ? '2K' : r || '-');
const durLabelOf = (d: number) => (d === -1 ? 'Auto' : `${d}초`);
const modeLabelOf = (m: string) => GENERATION_MODES.find(x => x.id === m)?.name || m;
const taskLabelOf = (t: string) => OMNI_TASK_NAMES[t] || t;
const fmtLabelOf = (f?: string) => (f || 'mp4').toUpperCase();
const secLabelOf = (s: number) => String(Math.round(s * 10) / 10);
const longSide = (w: number, h: number) => Math.max(w, h) / Math.max(1, Math.min(w, h));
// Omni 가 받는 사진 형식 — send-request sendOmni 의 GEMINI_IMG_MIME 과 같다.
const OMNI_IMG_MIME = ['image/png', 'image/jpeg', 'image/webp', 'image/heic', 'image/heif'];

// 시댄스 모드 ↔ Omni 작업 — 회사를 넘어가도 하던 일(글 · 프레임 · 레퍼런스 · 편집 · 연장)을 이어 간다.
const OMNI_TASK_OF_MODE: Record<GenerationMode, string> = {
  text_to_video: 'text_to_video', image_to_video_first: 'image_to_video', image_to_video_first_last: 'image_to_video',
  multimodal_reference: 'reference_to_video', edit_video: 'edit', extend_video: 'extend',
};
// Omni 의 Image to Video 는 첫 프레임 · 첫+끝 둘 다다 — 어느 쪽이었는지는 남아 있던 모드(leftover)로 안다(패널은 끝 프레임이 있으면 첫+끝을 넘긴다).
function modeOfOmniTask(task: string, leftover?: GenerationMode): GenerationMode {
  if (task === 'image_to_video') return leftover === 'image_to_video_first_last' ? leftover : 'image_to_video_first';
  return task === 'reference_to_video' ? 'multimodal_reference' : task === 'edit' ? 'edit_video' : task === 'extend' ? 'extend_video' : 'text_to_video';
}
// 그 모드가 없을 때 가까운 차례 — 넣어 둔 레퍼런스를 살리는 쪽(편집 · 연장 영상은 레퍼런스로). 다 없으면 예전 규칙(글→영상, 없으면 첫 모드).
const NEAR_MODES: Record<GenerationMode, GenerationMode[]> = {
  text_to_video: [], multimodal_reference: [],
  image_to_video_first: ['image_to_video_first_last'], image_to_video_first_last: ['image_to_video_first'],
  edit_video: ['multimodal_reference'], extend_video: ['multimodal_reference'],
};
const NEAR_TASKS: Record<string, string[]> = { edit: ['reference_to_video'], extend: ['reference_to_video'] };

/**
 * 모델을 바꿀 때의 새 설정(prev + 고친 것 — 통째)과 사람이 알아챌 바뀜(changes). 규칙은 예전 패널 onChange 그대로다:
 * 해상도는 한 칸씩 내려 맞추고(clampResolution) · 안 주는 출력 형식은 비우고 · 다른 모델이면 Draft 는 '모델 기본값' · 길이는 범위 안으로 ·
 * 모드 목록이 있는 모델(MAGI-2 · MiniMax · Kling)은 없는 모드를 바꾸고 · 늘 소리 · 마지막 프레임 없음 · 비율 목록 · 자동 길이 없음 ·
 * Omni 는 비율 16:9 · 9:16, 자동 → 5초, 작업은 들어오는 모델 기준(resolveOmniTask).
 * 달라진 것(26.12.18~): ① 없는 모드는 레퍼런스를 살리는 가까운 모드로(레퍼런스 → 레퍼런스, 첫 프레임 → 첫 프레임, 편집 · 연장 → 레퍼런스 —
 * 다 없을 때만 예전처럼 글→영상) ② 시댄스 계열 ↔ Omni 는 모드 ↔ 작업을 이어 간다(t2v ↔ text, 첫 · 첫+끝 ↔ image_to_video,
 * 레퍼런스 ↔ reference_to_video, 편집 ↔ edit, 연장 ↔ extend) ③ HDR 은 4K 를 떠나도 지운다(modelHdrAt).
 * model 과 draft(모델 기본값으로 돌아감)는 changes 에 넣지 않는다. 같은 모델로 두 번 불러도 결과가 같다.
 */
export function settingsForModel(prev: GenerationSettings, model: string, ctx: { allow4k: boolean }): { settings: GenerationSettings; changes: SettingChange[] } {
  const name = modelNameOf(model);
  const nm = MODELS.find(m => m.id === model);
  const prevOmni = modelProvider(prev.model) === 'gemini';
  const nextOmni = modelProvider(model) === 'gemini';
  const next: GenerationSettings = { ...prev, model };
  // 해상도 — 한 칸씩 내린다(4k → Fast 는 1080p 를 거쳐 720p). 정해 둔 값으로 튀지 않게.
  next.resolution = clampResolution(model, prev.resolution, ctx.allow4k);
  // 새 모델이 안 주는 형식은 비운다 — 2.5 의 mov 가 형식 칸이 없는 모델로 따라가지 않게.
  if (prev.output_format && !modelOutputFormats(model).includes(prev.output_format)) next.output_format = undefined;
  // HDR — 그 모델 · 해상도에서 고를 수 있을 때만(HappyWan Prime 4K). 다시 Prime 4K 를 골라도 SDR 에서 시작한다.
  if (prev.dynamic_range && !modelHdrAt(model, next.resolution)) next.dynamic_range = undefined;
  // Draft 는 다른 모델이면 '모델 기본값을 따름' 으로(2.5 는 Draft 로 시작). 같은 모델을 다시 고른 것은 그대로 — 끈 Draft 를 되살리지 않는다.
  if (model !== prev.model) next.draft = undefined;
  // 모드 — 하던 일(intent). Omni 에서 왔으면 그 작업을 모드로 옮긴다.
  const prevTask = resolveOmniTask(prev.model, prev.omniTask);
  const intent: GenerationMode = prevOmni ? modeOfOmniTask(prevTask, prev.mode) : prev.mode;
  const intentLabel = prevOmni ? taskLabelOf(prevTask) : modeLabelOf(intent);
  let modeNote: SettingChange | null = null;
  if (!nextOmni) {
    const offered = modelModes(model);
    let mode = intent;
    if (!offered.includes(mode)) mode = NEAR_MODES[intent]?.find(m => offered.includes(m)) ?? (offered.includes('text_to_video') ? 'text_to_video' : offered[0]);
    if (mode !== prev.mode) {
      next.mode = mode;
      // 모드 목록이 있는 모델이 모드를 바꾸면 마지막 프레임 반환을 끈다(예전 그대로). Omni 에서 온 모드는 그 모드에 없을 때만 끈다.
      if (nm?.modes || !RETURN_LAST_FRAME_MODES.includes(mode)) next.return_last_frame = false;
    }
    if (mode !== intent) modeNote = { key: 'mode', label: '모드', from: intentLabel, to: modeLabelOf(mode), reason: `${name} 에는 ${intentLabel} 모드가 없음` };
  }
  // 소리가 늘 들어가고 마지막 프레임이 없는 모델 — 남은 '소리 끔 · 마지막 프레임' 이 카드 태그에 거짓으로 찍히지 않게.
  if (modelAudioAlways(model) && !prev.generate_audio) next.generate_audio = true;
  if (nm?.noLastFrame && prev.return_last_frame) next.return_last_frame = false;
  // 비율을 원본에 맞추는 모드(Muse 편집 · 이어 만들기, 26.12.25~)에서는 저장된 adaptive 를 두고 간다 — 안 나가는 값을 고치면 바꿨다고 알리고 동시 생성까지 막는다(아래 길이와 같은 까닭).
  const srcRatio = !nextOmni && prev.ratio === 'adaptive' && ratioLockedFor(model, next.mode);
  if (nm?.ratios && !srcRatio && !nm.ratios.includes(prev.ratio)) next.ratio = nm.defaults?.ratio ?? nm.ratios[0];
  // 길이 — 모델마다 범위가 다르다(2.0 4–15 · 2.5 4–30 · Omni 3–15). 자동(-1)은 자동 없는 모델 · Omni 만 고친다(Omni 는 아래).
  // 자동이 없는데 길이를 원본에 맞추는 모드(FLUX 편집)는 적힌 길이를 안 쓴다 — 건드리면 안 바뀐 길이를 바꿨다고 알리고 동시 생성도 막는다(12/25 검수).
  const srcLen = !nextOmni && !!nm?.noAutoDuration && durationLockedFor(model, next.mode);
  if (prev.duration !== -1 && !srcLen) {
    const [lo, hi] = modelDurationRange(model);
    next.duration = Math.max(lo, Math.min(hi, prev.duration));
  }
  if (nm?.noAutoDuration && prev.duration === -1 && !srcLen) next.duration = nm.defaults?.duration ?? 5;
  // Omni — 비율은 16:9 · 9:16, 자동 길이 없음, 작업은 늘 정해 둔다(Unspecified 없음).
  let taskNote: SettingChange | null = null;
  if (nextOmni) {
    if (prev.ratio !== '16:9' && prev.ratio !== '9:16') next.ratio = '16:9';
    if (prev.duration === -1) next.duration = 5;
    let task: string;
    if (prevOmni) {
      // Omni → Omni: 들어오는 모델 기준(예전 그대로) — 1.1 의 Extend 를 Extend 없는 모델로 보내지 않게.
      task = resolveOmniTask(model, prev.omniTask);
      if (task !== prevTask) taskNote = { key: 'omniTask', label: '작업', from: taskLabelOf(prevTask), to: taskLabelOf(task), reason: `${name} 에는 ${taskLabelOf(prevTask)} 작업이 없음` };
    } else {
      const want = OMNI_TASK_OF_MODE[prev.mode] ?? 'text_to_video';
      const ok = modelOmniTasks(model);
      task = [want, ...(NEAR_TASKS[want] || [])].find(t => ok.includes(t)) ?? 'text_to_video';
      if (task !== want) taskNote = { key: 'omniTask', label: '작업', from: modeLabelOf(prev.mode), to: taskLabelOf(task), reason: `${name} 에는 ${taskLabelOf(want)} 작업이 없음` };
    }
    if (task !== prev.omniTask) next.omniTask = task;
  }
  // 4K 전용 비율(DCI) — 새 모델 · 모드 · 해상도가 못 받으면 16:9(가장 가까운 가로).
  if (!nextOmni && !ratioFitsAt(model, next.mode, next.resolution, next.ratio)) next.ratio = '16:9';
  // 바뀐 것 — 패널 안내의 줄 순서(모드 · 해상도 · 형식 · HDR · 비율 · 길이 · 소리 · 마지막 프레임).
  const changes: SettingChange[] = [];
  const push = (c: SettingChange | null) => { if (c && c.from !== c.to) changes.push(c); };
  push(modeNote);
  push(taskNote);
  if (next.resolution !== prev.resolution) {
    const all = modelResolutions(model);
    push({ key: 'resolution', label: '해상도', from: resLabelOf(prev.resolution), to: resLabelOf(next.resolution),
      reason: all.includes(prev.resolution) ? `이 프로젝트 코드는 ${name} ${resLabelOf(prev.resolution)} 권한이 없음` : `${name} 해상도는 ${all.map(resLabelOf).join(' · ')}` });
  }
  if (prev.output_format && next.output_format === undefined) {
    const fm = modelOutputFormats(model);
    const to = fmtLabelOf(resolveOutputFormat(model, undefined, next.resolution));
    push({ key: 'output_format', label: '출력 형식', from: fmtLabelOf(resolveOutputFormat(prev.model, prev.output_format, prev.resolution)), to,
      reason: fm.length ? `${name} 형식은 ${fm.map(fmtLabelOf).join(' · ')}` : `${name} 는 ${to} 로만 나옴` });
  }
  if (prev.dynamic_range === 'hdr' && next.dynamic_range === undefined && modelHdrAt(prev.model, prev.resolution)) {
    push({ key: 'dynamic_range', label: 'HDR', from: 'HDR', to: 'SDR', reason: nm?.hdr4k ? 'HDR 은 4K 에서만' : `${name} 에는 HDR 이 없음` });
  }
  if (next.ratio !== prev.ratio) {
    push({ key: 'ratio', label: '비율', from: prev.ratio, to: next.ratio,
      reason: RATIOS_4K_ONLY.includes(prev.ratio) && !nextOmni ? RATIO_4K_WHY : `${name} 비율은 ${(nextOmni ? OMNI_RATIO_IDS : nm?.ratios || SEEDANCE_RATIOS).join(' · ')}` });
  }
  if (next.duration !== prev.duration) {
    const [lo, hi] = modelDurationRange(model);
    push({ key: 'duration', label: '길이', from: durLabelOf(prev.duration), to: durLabelOf(next.duration),
      reason: prev.duration === -1 ? `${name} 에는 자동 길이가 없음` : `${name} 는 ${lo}~${hi}초` });
  }
  if (!!next.generate_audio !== !!prev.generate_audio) {
    push({ key: 'generate_audio', label: '소리', from: prev.generate_audio ? '켬' : '끔', to: next.generate_audio ? '켬' : '끔', reason: `${name} 는 소리가 늘 들어감` });
  }
  if (prev.return_last_frame && !next.return_last_frame) {
    push({ key: 'return_last_frame', label: '마지막 프레임 반환', from: '켬', to: '끔',
      reason: nm?.noLastFrame ? `${name} 에는 마지막 프레임 반환이 없음` : `${modeLabelOf(next.mode)} 에서는 안 됨` });
  }
  return { settings: next, changes };
}

/**
 * 지금 레퍼런스 가운데 이 모델이 settings.mode(Omni 는 settings.omniTask)에서 받는 것(keep)과 못 받는 것(drop + 까닭), 빼도 안 풀리는 것(blockers).
 * 한도는 따로 적지 않고 있는 함수를 읽는다 — modeRefCaps · omniTaskRefCaps · omniRefVideoMax · modelRefTotalMax · modelAllowsAudioOnly ·
 * modelRefVideoSec · modelRefAudioSec · refVideoMinSecFor · totalDurationError · modelMediaShape. 넘치면 뒤에서부터 뺀다(먼저 넣은 것이 남는다).
 * 역할은 새 모드에 맞춘다: 프레임 모드는 사진 1번째 = 시작 · 2번째 = 끝(이미 프레임이던 것이 먼저), 그 밖은 reference_*.
 * keep 은 원래 순서 · 원래 id 그대로다(역할이 바뀐 칸만 새 객체) — 프롬프트 알약이 그 id 로 붙어 있다.
 * 모르는 값(가로 · 세로 · 용량 · 길이가 없는 칸)으로는 빼지 않는다 — 보낼 때 검사가 본다. @어셋 멘션은 이미지 칸을 같이 쓰고 프롬프트에 있어
 * 뺄 수 없다 — 멘션만으로 넘치면 blockers.
 * 다른 방법으로 풀 수 있는 것은 빼지 않고 blockers 로 둔다(26.12.18 리뷰): 멘션 + 패널 이미지가 칸을 넘음 · 오디오만(이미지나 영상을 더 넣으면 됨) ·
 * Omni 결과 길이에 따른 참조 영상 수(길이를 줄이면 됨). 빼는 것은 그 칸 자체가 못 가는 것(종류 · 클립 길이 · 크기 · asset:// · 개수 한도)뿐이다.
 */
export function refFit(model: string, settings: GenerationSettings, assets: Asset[], ctx?: { mentionedElementImages?: number }): { keep: Asset[]; drop: RefDrop[]; blockers: string[] } {
  const name = modelNameOf(model);
  const list = Array.isArray(assets) ? assets.filter(Boolean) : [];
  const mentions = Math.max(0, Math.floor(Number(ctx?.mentionedElementImages) || 0));
  const isOmni = modelProvider(model) === 'gemini';
  const task = isOmni ? resolveOmniTask(model, settings.omniTask) : '';
  const mode = settings.mode;
  const what = isOmni ? taskLabelOf(task) : modeLabelOf(mode);
  let caps: { image: number; video: number; audio: number };
  let mentionCap = 0;   // @어셋 이미지가 같이 쓰는 이미지 칸(0 = 이 모드는 멘션을 못 보낸다 — send-request 와 같은 규칙)
  let frames = 0;       // 프레임 모드의 사진 수(1 · 2), 아니면 0
  let needsVideo = false;
  let total: number | undefined;
  let outSec = 0;
  if (isOmni) {
    caps = { ...omniTaskRefCaps(model, task) };
    const [lo, hi] = modelDurationRange(model);
    outSec = Math.max(lo, Math.min(hi, Math.round(settings.duration || 5)));   // sendOmni 와 같은 셈
    // 결과 길이에 따라 줄어드는 영상 수(omniRefVideoMax — 1.2 는 10초를 넘으면 1개)는 빼지 않고 아래 blockers 로 — 길이를 줄이면 풀린다.
    if (task === 'reference_to_video') mentionCap = caps.image;
    frames = task === 'image_to_video' ? 2 : 0;
    needsVideo = task === 'edit' || task === 'extend';
  } else {
    caps = { ...modeRefCaps(model, mode) };
    frames = mode === 'image_to_video_first' ? 1 : mode === 'image_to_video_first_last' ? 2 : 0;
    if (mode === 'multimodal_reference' || mode === 'edit_video' || mode === 'extend_video') mentionCap = caps.image;
    needsVideo = mode === 'edit_video' || mode === 'extend_video';
    total = modelRefTotalFor(model, mode);
  }
  const blockers: string[] = [];
  if (mentions > mentionCap) {
    blockers.push(mentionCap === 0
      ? `프롬프트의 @어셋 이미지 ${mentions}장은 ${what} 에서 못 보내요 — 멘션을 지우거나 레퍼런스 모드로 바꿔 주세요`
      : `프롬프트의 @어셋 이미지 ${mentions}장 — ${name} 는 이미지 ${mentionCap}장까지예요. 멘션을 줄여 주세요`);
  }
  // 개수 칸은 패널 레퍼런스만으로 센다 — @어셋 멘션과 합쳐 넘치는 것은 빼지 않고 아래 blockers 로(멘션을 줄여도 풀린다. 사용자가 고른다).
  const imgCap = caps.image;
  const totCap = total;
  // BytePlus 에셋(asset://)을 원본 없이 넣은 칸은 BytePlus(시댄스 · 원천 길)로만 간다 — send-request offBp 와 같은 규칙.
  const offBp = isOmni || modelProvider(model) !== 'byteplus' || sendRoute() === 'atlas';
  // 3.0 Omni — 영상이 있으면 사진은 4장까지(src/lib/kling.ts klPayload 의 규칙, 레퍼런스 · 편집).
  const klOmni = model === 'kling-3.0-omni' && (mode === 'multimodal_reference' || mode === 'edit_video');
  const KIND: Record<string, string> = { image_url: '이미지', video_url: '영상', audio_url: '오디오' };
  const KIND_OBJ: Record<string, string> = { image_url: '이미지를', video_url: '영상을', audio_url: '오디오를' };
  const shape = modelMediaShape(model);
  const kept: Asset[] = [];
  const dropped = new Map<Asset, string>();
  const n: Record<string, number> = { image_url: 0, video_url: 0, audio_url: 0 };
  const reasonFor = (a: Asset): string | null => {
    const kind = KIND[a.type];
    if (!kind) return '알 수 없는 종류의 레퍼런스';
    const rawCap = a.type === 'image_url' ? caps.image : a.type === 'video_url' ? caps.video : caps.audio;
    if (rawCap <= 0) {
      if (caps.image <= 0 && caps.video <= 0 && caps.audio <= 0) return `${what} 는 레퍼런스를 안 받음`;
      const modelMax = a.type === 'image_url' ? modelImageMax(model) : a.type === 'video_url' ? modelVideoMax(model) : modelAudioMax(model);
      return modelMax <= 0 || (isOmni && a.type === 'audio_url') ? `${name} 는 ${KIND_OBJ[a.type]} 안 받음` : `${what} 는 ${KIND_OBJ[a.type]} 안 받음`;
    }
    const url = typeof a.url === 'string' ? a.url : '';
    if (offBp && isAssetUri(url) && !a.cacheId && !a.originalPath) return 'asset:// 는 Seedance 에서만';
    // Omni 는 원본을 캐시에서 읽어 보낸다 — 주소(http)로만 넣은 칸은 못 보낸다.
    if (isOmni && !a.cacheId && !(a.type === 'image_url' && url.startsWith('data:'))) return '주소로 넣은 레퍼런스는 Omni 에 못 보냄 — 파일로 다시 넣어 주세요';
    const mb = typeof a.sizeBytes === 'number' && a.sizeBytes > 0 ? a.sizeBytes / (1024 * 1024) : 0;
    const w = typeof a.width === 'number' && a.width > 0 ? a.width : 0;
    const h = typeof a.height === 'number' && a.height > 0 ? a.height : 0;
    const d = typeof a.durationSec === 'number' && a.durationSec > 0 ? a.durationSec : 0;
    if (a.type === 'image_url') {
      const maxMB = isOmni ? 20 : shape?.image.maxMB ?? API_LIMITS.image.maxSizeMB;
      if (mb > maxMB) return `사진 ${mb.toFixed(1)}MB — 최대 ${maxMB}MB`;
      if (isOmni && a.mime && a.mime.startsWith('image/') && !OMNI_IMG_MIME.includes(a.mime)) return `${a.mime.slice(6).toUpperCase()} 사진은 Omni 에 못 보냄 — PNG · JPEG · WebP 만`;
      if (!isOmni && w && h) {
        const { minPx, maxPx } = shape?.image ?? API_LIMITS.image;
        if (Math.min(w, h) < minPx) return `사진 ${w}×${h} — 변 최소 ${minPx}px(${name})`;
        if (Math.max(w, h) > maxPx) return `사진 ${w}×${h} — 변 최대 ${maxPx}px(${name})`;
        if (shape && longSide(w, h) > shape.image.maxRatio) return `사진 ${w}×${h} — 긴 변이 짧은 변의 ${shape.image.maxRatio}배까지(${name})`;
      }
    } else if (a.type === 'video_url') {
      const maxMB = isOmni ? OMNI_VIDEO_MAX_MB : shape?.video.maxMB ?? API_LIMITS.video.maxSizeMB;
      if (mb > maxMB) return `영상 ${mb.toFixed(1)}MB — 최대 ${maxMB}MB`;
      if (!isOmni && w && h) {
        if (shape) {
          const v = shape.video;
          if (Math.min(w, h) < v.minPx || Math.max(w, h) > v.maxPx) return `영상 ${w}×${h} — 변 ${v.minPx}~${v.maxPx}px(${name})`;
          if (longSide(w, h) > v.maxRatio) return `영상 ${w}×${h} — 긴 변이 짧은 변의 ${v.maxRatio}배까지(${name})`;
          if (v.ratios && !fitsRatioList(w, h, v.ratios)) return `영상 ${w}×${h} — 비율은 ${v.ratios.join(' · ')} 만(${name})`;
        } else {
          const L = API_LIMITS.video;
          const maxTotal = modelRefVideoMaxPx(model);
          if (Math.min(w, h) < L.minPx || Math.max(w, h) > L.maxPx) return `영상 ${w}×${h} — 변 ${L.minPx}~${L.maxPx}px(${name})`;
          if (w / h < L.minRatio || w / h > L.maxRatio) return `영상 ${w}×${h} — 가로÷세로 ${L.minRatio}~${L.maxRatio}(${name})`;
          if (w * h < L.minTotalPx) return `영상 ${w}×${h} — 너무 작음(최소 614×664 상당)`;
          if (w * h > maxTotal) return `영상 ${w}×${h} — ${name} 는 ${videoPxLabel(maxTotal)} 상당까지`;
        }
      }
      if (d) {
        if (isOmni) {
          const editCap = task === 'edit' ? modelEditMaxSrcSec(model) : undefined;
          if (editCap !== undefined && d > editCap + 0.05) return `클립 ${secLabelOf(d)}초 — 편집 원본은 ${editCap}초까지(${name})`;
          const extCap = task === 'extend' ? modelExtendMaxSrcSec(model) : undefined;
          if (extCap !== undefined && d > extCap) return `클립 ${secLabelOf(d)}초 — 이어붙일 원본은 ${extCap}초까지(${name})`;
        } else {
          const max = modelRefVideoSec(model), min = refVideoMinSecFor(model, mode);
          if (d > max) return `클립 ${secLabelOf(d)}초 — 최대 ${Math.floor(max)}초(${name})`;
          if (d < min) return `클립 ${secLabelOf(d)}초 — ${mode === 'edit_video' ? '편집 영상은 ' : ''}최소 ${min}초(${name})`;
        }
      }
    } else {
      if (mb > API_LIMITS.audio.maxSizeMB) return `오디오 ${mb.toFixed(1)}MB — 최대 ${API_LIMITS.audio.maxSizeMB}MB`;
      if (d) {
        const max = modelRefAudioSec(model);
        if (d > max) return `클립 ${secLabelOf(d)}초 — 최대 ${Math.floor(max)}초(${name})`;
        if (d < API_LIMITS.audio.minDuration) return `클립 ${secLabelOf(d)}초 — 최소 ${API_LIMITS.audio.minDuration}초`;
      }
    }
    // 개수 — 먼저 넣은 것부터 칸을 채운다.
    const cap = a.type === 'image_url' ? imgCap : rawCap;
    if (n[a.type] >= cap) {
      if (frames && a.type === 'image_url') return frames === 1 ? `${what} 는 사진 1장` : `${what} 는 사진 2장(시작 · 끝)`;
      return `${kind} 레퍼런스 최대 ${cap}개(${name})`;
    }
    if (totCap !== undefined && kept.length >= totCap) return `레퍼런스 합계 최대 ${total}개(${name})`;
    if (klOmni) {
      const imgsNow = n.image_url + (mentionCap > 0 ? mentions : 0);
      if (a.type === 'image_url' && n.video_url > 0 && imgsNow >= 4) return `${name} 는 영상과 같이 넣으면 사진 4장까지`;
      if (a.type === 'video_url' && imgsNow > 4) return `${name} 는 사진이 4장을 넘으면 영상을 못 받음(사진 ${imgsNow}장)`;
    }
    // 합계 길이(영상 · 오디오 따로) — 잰 값이 있는 칸만 센다(totalDurationError 와 같은 규칙).
    if (!isOmni && d && (a.type === 'video_url' || a.type === 'audio_url')) {
      const capSec = modelRefSumSec(model, a.type);
      if (totalDurationError(kept, a.type, d, capSec)) {
        const sum = kept.filter(x => x.type === a.type && typeof x.durationSec === 'number').reduce((s, x) => s + (x.durationSec as number), 0) + d;
        return `${kind} 합계 ${secLabelOf(sum)}초 — 최대 ${Math.floor(capSec)}초(${name})`;
      }
    }
    return null;
  };
  // 프레임 모드는 이미 시작 · 끝이던 사진을 먼저 본다(정렬은 안정적 — 같은 자리끼리는 넣은 순서). 사진이 아닌 것은 어차피 못 받는다.
  const rank = (a: Asset) => (a.role === 'first_frame' ? 0 : a.role === 'last_frame' ? 1 : 2);
  const order = frames
    ? [...list.filter(a => a.type === 'image_url').sort((a, b) => rank(a) - rank(b)), ...list.filter(a => a.type !== 'image_url')]
    : list;
  for (const a of order) {
    let why: string | null;
    try { why = reasonFor(a); } catch { why = null; }   // 재다 실패하면 빼지 않는다 — 보낼 때 검사가 본다
    if (why) dropped.set(a, why);
    else { kept.push(a); n[a.type] = (n[a.type] || 0) + 1; }
  }
  // 오디오만 — 이 모델은 레퍼런스 모드에서 오디오만으로 못 만든다(2.0 계열 · send-request 와 같은 규칙: 패널 칸만 센다).
  // 오디오는 빼지 않는다 — 이미지나 영상을 더 넣으면 풀린다(blockers).
  if (!isOmni && mode === 'multimodal_reference' && !modelAllowsAudioOnly(model) && kept.length > 0 && kept.every(a => a.type === 'audio_url')) {
    blockers.push(`${name} 는 오디오만으로는 못 만들어요 — 이미지나 영상을 함께 넣어야 해요`);
  }
  // @어셋 멘션 + 패널 레퍼런스가 칸을 넘음(멘션만으로 넘친 것은 위에서 이미 말했다) — 패널 칸은 그대로 두고 막는다.
  if (mentionCap > 0 && mentions > 0 && mentions <= mentionCap) {
    const nImg = kept.filter(a => a.type === 'image_url').length;
    if (nImg + mentions > caps.image) blockers.push(`이미지 ${nImg}장 + @어셋 ${mentions}장 — ${name} 는 ${caps.image}장까지예요. 사진이나 멘션을 줄여 주세요`);
    else if (total !== undefined && kept.length + mentions > total) blockers.push(`레퍼런스 ${kept.length}개 + @어셋 ${mentions}장 — ${name} 는 합쳐 ${total}개까지예요. 레퍼런스나 멘션을 줄여 주세요`);
  }
  // 역할 — 프레임 모드는 남은 사진 1번째 = 시작 · 2번째 = 끝(이미 시작 · 끝이던 사진은 그 자리 그대로), 그 밖은 종류대로 reference_*.
  // 끝 프레임 하나만 남은 첫+끝 모드는 끝 프레임 그대로 — 그 역할은 첫+끝 모드(시댄스) · Image to Video(Omni)에서만 생기므로 하던 일이 같다.
  // (시작 프레임이 없다는 것은 보낼 때 검사가 말한다.) 사진 1장 모드로 가면 시작 프레임이 된다.
  const frameRole = new Map<Asset, AssetRole>();
  if (frames) {
    const ki = list.filter(a => a.type === 'image_url' && kept.includes(a));
    const loneEnd = frames === 2 && ki.length === 1 && ki[0].role === 'last_frame';
    const head = loneEnd ? undefined : ki.length > 1 ? ki.find(a => a.role === 'first_frame') ?? ki.find(a => a.role !== 'last_frame') ?? ki[0] : ki[0];
    for (const a of ki) frameRole.set(a, a === head ? 'first_frame' : 'last_frame');
  }
  const roleFor = (a: Asset): AssetRole => a.type === 'video_url' ? 'reference_video' : a.type === 'audio_url' ? 'reference_audio' : frameRole.get(a) ?? 'reference_image';
  const keptSet = new Set(kept);
  const keep = list.filter(a => keptSet.has(a)).map(a => { const r = roleFor(a); return r === a.role ? a : { ...a, role: r }; });
  const drop: RefDrop[] = list.filter(a => !keptSet.has(a)).map(a => ({ asset: a, reason: dropped.get(a) || '이 모델에 못 보냄' }));
  // 빼도 안 풀리는 것 — 바꾸기 전엔 있었는데 남지 않은 꼭 필요한 레퍼런스(아직 안 넣은 것은 말하지 않는다).
  const had = (t: string) => list.some(a => a.type === t);
  const has = (t: string) => keep.some(a => a.type === t);
  if (needsVideo && had('video_url') && !has('video_url')) blockers.push(`${what} 에 쓸 영상이 남지 않아요 — ${name} 에 맞는 영상을 다시 넣어 주세요`);
  if (frames && had('image_url') && !has('image_url')) blockers.push(`시작 프레임으로 쓸 사진이 남지 않아요 — ${name} 에 맞는 사진을 다시 넣어 주세요`);
  if (isOmni && task === 'reference_to_video' && has('video_url') && !has('image_url') && mentions === 0) blockers.push('Reference to Video 는 이미지가 1장 이상 필요해요 — 이미지를 넣거나 @어셋을 멘션해 주세요');
  // 결과 길이에 따른 참조 영상 수(1.2: 10초를 넘으면 1개) — 영상을 빼지 않고 길이를 고르게 한다(패널 omniDurWarn · sendOmni 와 같은 규칙).
  if (isOmni && task === 'reference_to_video') {
    const nv = keep.filter(a => a.type === 'video_url').length, vmax = omniRefVideoMax(model, outSec);
    if (nv > vmax) {
      const long = MODELS.find(m => m.id === model)?.refVideoLong;
      blockers.push(`${outSec}초에서는 참조 영상이 ${vmax}개까지예요(지금 ${nv}개) — ${long ? `길이를 ${long.overSec}초로 줄이거나` : '길이를 줄이거나'} 영상을 빼 주세요`);
    }
  }
  // 시작 + 끝 프레임 길이 한도(Omni 1.2 10초) — 사진을 빼서 풀 일이 아니라 길이를 고를 일이다(sendOmni 와 같은 규칙).
  if (isOmni && task === 'image_to_video' && modelHasFirstLastFrame(model) && keep.filter(a => a.type === 'image_url').length >= 2 && outSec > modelFirstLastMaxSec(model)) {
    blockers.push(`시작 · 끝 프레임을 둘 다 넣으면 ${modelFirstLastMaxSec(model)}초까지예요(지금 ${outSec}초) — 길이를 줄이거나 끝 프레임을 빼 주세요`);
  }
  return { keep, drop, blockers };
}

// ── 두 모델 같이 보내기(26.12.18~) — 둘째 모델(B)이 지금 설정 · 레퍼런스로 같이 나갈 수 있나 ─────────────────────────────
// 패널(후보 목록 · 빨간 줄 · 요약 · 비율 · 길이 칸)과 보내기(ChatArea handleSend)가 같이 쓴다. 규칙은 따로 적지 않는다 — B 설정은 모델 바꾸기와
// 같은 정리(settingsForModel), 레퍼런스는 refFit.
//   막힘: 정리가 모드 · 길이 · 비율을 바꿈(같은 장면을 견줄 수 없다) · 둘 다 비율을 고르는 모드인데 실제로 나갈 비율이 다름(applyTaskConstraints —
//         MiniMax 글→영상의 adaptive 등) · 레퍼런스가 하나라도 빠지거나 막힘(보낼 때 검사가 어차피 멈춘다).
//   달라도 됨: 해상도 · 출력 형식 · 소리 · Draft · 마지막 프레임 · HDR — 모델마다 정리한 값으로 나간다.
const dualEffRatio = (s: GenerationSettings) => applyTaskConstraints(s.model, s.mode, { ratio: s.ratio, duration: s.duration }).ratio;
function dualAxisWhy(a: GenerationSettings, b: GenerationSettings, changes: SettingChange[], key: 'mode' | 'ratio' | 'duration'): string {
  const c = changes.find(x => x.key === key);
  if (c) return key === 'mode' ? c.reason : `${c.label} ${c.from} — ${c.reason}`;
  if (b[key] !== a[key]) return `${modelNameOf(b.model)} 와 ${key === 'mode' ? '모드' : key === 'ratio' ? '비율' : '길이'}가 달라요`;
  // 둘 다 비율을 고르는 모드면 실제로 나갈 비율까지 같아야 한다. 한쪽이 원본을 따르는 모드(adaptiveOnly)면 그쪽은 원본 비율로 나간다(요약에 보인다).
  if (key === 'ratio' && !ratioLockedFor(a.model, a.mode) && !ratioLockedFor(b.model, b.mode)) {
    const ea = dualEffRatio(a), eb = dualEffRatio(b);
    // 저장값이 아니라 실제로 나갈 값으로 말한다(MiniMax 글→영상은 저장된 adaptive 를 16:9 로 보인다 — 패널 shownRatio)
    if (ea !== eb) return `비율 — ${modelNameOf(a.model)} 는 ${ea}, ${modelNameOf(b.model)} 는 ${eb} 로 나가요(${modeLabelOf(b.mode)}) · 비율을 골라 주세요`;
  }
  return '';
}
/** 둘째 모델 칸에서 고른 그 모델만의 값(Project.dualPick) — 해상도 · 출력 형식 · HDR. */
export type DualPick = { resolution?: string; output_format?: string; dynamic_range?: 'sdr' | 'hdr'; draft?: boolean };
/**
 * B 의 설정 — 같아야 하는 칸(모드 · 길이 · 비율 · 소리 등)은 모델 바꾸기와 같은 정리(settingsForModel), 모델마다 달라도 되는 칸은 B 칸에서 고른 값.
 *   해상도: 고른 값이 그 모델 · 권한에 있으면 그것, 아니면 첫 모델 값에서 한 칸씩 내린 값(clampResolution — 예전과 같음).
 *   형식: 고른 값이 그 해상도에서 되면 그것. 안 골랐으면 같은 회사 모델일 때만 첫 모델 형식을 따르고(같은 파일), 다른 회사면 B 기본값 —
 *         같은 'mov' 라도 시댄스는 H.264 · HappyWan 은 ProRes 4444(1080p 30초 1GB)라 따라가면 엉뚱하게 커진다.
 *   HDR: B 가 그 해상도에서 받고(HappyWan Prime 4K) B 칸에서 켠 때만 — 값이 더 들어 첫 모델에서 따라오지 않는다.
 *   Draft: B 가 초안을 받는 모델(2.5)이고 B 칸에서 'Draft' 를 고른 때만. 안 고르면 최종(false 로 못 박음) — 2.5 는 Draft 가 기본이라
 *         비워 두면 2.6 1080p 옆의 2.5 가 480p 초안으로 나갔다(12/20 고침). 첫 모델의 Draft 는 따라오지 않는다(초안을 받는 모델은 2.5 하나).
 *   4K 전용 비율(DCI): B 해상도가 바뀌었으면 다시 본다(비율은 같아야 하는 칸이라 안 맞으면 dualAxisWhy 가 막는다).
 */
export function dualSettingsB(a: GenerationSettings, modelB: string, ctx: { allow4k: boolean }, pick?: DualPick): { settings: GenerationSettings; changes: SettingChange[] } {
  const { settings, changes } = settingsForModel(a, modelB, { allow4k: ctx.allow4k });
  const s: GenerationSettings = { ...settings };
  if (pick?.resolution && allowedResolutions(modelB, ctx.allow4k).includes(pick.resolution)) s.resolution = pick.resolution;
  const fmts = modelOutputFormatsAt(modelB, s.resolution);
  const sameMaker = modelProvider(modelB) === modelProvider(a.model);
  s.output_format = pick?.output_format && fmts.includes(pick.output_format) ? pick.output_format
    : sameMaker && a.output_format && fmts.includes(a.output_format) ? a.output_format : undefined;
  s.dynamic_range = modelHdrAt(modelB, s.resolution) && pick?.dynamic_range === 'hdr' ? 'hdr' : undefined;
  s.draft = modelSupportsDraft(modelB) ? pick?.draft === true : undefined;
  if (!ratioFitsAt(modelB, s.mode, s.resolution, s.ratio)) s.ratio = '16:9';
  return { settings: s, changes };
}
/**
 * 짝 카드의 둘째 모델 기록(usedSettings — 실제로 나간 값) → 둘째 모델 칸에서 고른 값. 이 값으로 dualSettingsB 를 다시 돌리면
 * 첫 모델이 같을 때 같은 값이 나간다(파라미터 가져오기 — 12/20 사용자 "보낸 대로 그대로"). 초안 카드의 해상도(480p)는 초안이
 * 강제한 값이라 고른 해상도로 넣지 않는다(Draft 만).
 */
export function dualPickFromSent(used: Partial<GenerationSettings> | undefined): DualPick {
  const p: DualPick = {};
  if (!used) return p;
  if (used.draft === true) p.draft = true;
  else if (used.resolution) p.resolution = used.resolution;
  if (used.output_format) p.output_format = used.output_format;
  if (used.dynamic_range === 'hdr') p.dynamic_range = 'hdr';
  return p;
}
/** B 로 보낼 설정(sendDual 의 settingsB)과 막는 까닭. reasons 가 비면 같이 보낼 수 있다 — 화면에는 첫 줄. pick = 둘째 모델 칸에서 고른 값(Project.dualPick). */
export function dualFit(a: GenerationSettings, modelB: string, assets: Asset[], ctx: { allow4k: boolean; mentionedElementImages?: number }, pick?: DualPick): { settings: GenerationSettings; reasons: string[] } {
  if (modelProvider(a.model) === 'gemini' || modelProvider(modelB) === 'gemini') return { settings: { ...a, model: modelB }, reasons: ['Omni(구글)는 동시 생성을 할 수 없어요'] };
  if (modelB === a.model) return { settings: { ...a }, reasons: ['첫 모델과 같은 모델이에요'] };
  if (!MODELS.some(m => m.id === modelB)) return { settings: { ...a, model: modelB }, reasons: [`없는 모델이에요(${modelB})`] };
  const { settings, changes } = dualSettingsB(a, modelB, { allow4k: ctx.allow4k }, pick);
  const reasons = (['mode', 'duration', 'ratio'] as const).map(k => dualAxisWhy(a, settings, changes, k)).filter(Boolean);
  const fit = refFit(modelB, settings, assets, { mentionedElementImages: ctx.mentionedElementImages });
  return { settings, reasons: [...reasons, ...fit.drop.map(d => d.reason), ...fit.blockers] };
}
/**
 * 동시 생성일 때 비율 · 길이 칸이 고를 수 있는 값 — dualFit 과 같은 판정을 그 값으로 바꿔 대 본다(모델마다 규칙을 따로 적지 않는다).
 * ratioWhy(v): 그 비율이 B 와 안 맞는 까닭('' = 됨) · dur: durRange 안에서 둘 다 되는 [최소, 최대](없으면 null) · auto: 자동 길이(-1)가 둘 다 되나.
 */
export function dualCommon(a: GenerationSettings, modelB: string, ctx: { allow4k: boolean }, durRange: [number, number], pick?: DualPick): { ratioWhy: (v: string) => string; dur: [number, number] | null; auto: boolean } {
  const why = (patch: Partial<GenerationSettings>, key: 'ratio' | 'duration') => {
    const a2 = { ...a, ...patch };
    const { settings, changes } = dualSettingsB(a2, modelB, ctx, pick);
    return dualAxisWhy(a2, settings, changes, key);
  };
  let lo = Infinity, hi = -Infinity;
  for (let d = durRange[0]; d <= durRange[1]; d++) if (!why({ duration: d }, 'duration')) { lo = Math.min(lo, d); hi = Math.max(hi, d); }
  return { ratioWhy: (v) => why({ ratio: v }, 'ratio'), dur: lo <= hi ? [lo, hi] : null, auto: !why({ duration: -1 }, 'duration') };
}

// ── 레퍼런스 파일 모양 재기(26.12.18~) — refFit 이 새 모델 한도로 대 볼 값 ─────────────────────────────────────────
// 캐시 원본(/api/cache/<cacheId>)을 한 번 읽는다: HEAD 로 용량 · 형식, 사진은 Image 로 가로 · 세로, 영상은 <video preload="metadata"> 로 가로 · 세로
// (길이가 없으면 길이도), 오디오는 길이만. 같은 cacheId(= 같은 바이트)는 이번 실행 동안 한 번만 — 읽는 중이면 그 약속을 같이 기다린다.
// 쓰는 것은 비어 있던 칸만이고 다른 것은 안 건드린다(updatedAt 도 그대로). 읽는 사이 바이트가 바뀐 칸(cacheId 다름)엔 안 쓴다. 던지지 않는다.
type AssetMeta = { width?: number; height?: number; sizeBytes?: number; mime?: string; durationSec?: number };
const META_KEYS = ['width', 'height', 'sizeBytes', 'mime', 'durationSec'] as const;
const assetMetaReads = new Map<string, Promise<AssetMeta>>();
function assetNeedsMeta(a: Asset): boolean {
  if (!a?.cacheId) return false;
  if (a.sizeBytes == null || !a.mime) return true;
  if ((a.type === 'image_url' || a.type === 'video_url') && (a.width == null || a.height == null)) return true;
  return (a.type === 'video_url' || a.type === 'audio_url') && a.durationSec == null;
}
function measureImage(url: string): Promise<AssetMeta> {
  return new Promise(resolve => {
    if (typeof Image === 'undefined') { resolve({}); return; }
    const img = new Image();
    const timer = setTimeout(() => resolve({}), 15000);
    img.onload = () => { clearTimeout(timer); resolve(img.naturalWidth > 0 ? { width: img.naturalWidth, height: img.naturalHeight } : {}); };
    img.onerror = () => { clearTimeout(timer); resolve({}); };
    img.src = url;
  });
}
function measureMedia(url: string, kind: 'video' | 'audio'): Promise<AssetMeta> {
  return new Promise(resolve => {
    if (typeof document === 'undefined') { resolve({}); return; }
    const el = document.createElement(kind) as HTMLVideoElement;
    let done = false;
    const finish = (m: AssetMeta) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { el.removeAttribute('src'); el.load(); } catch { /* 놓아주기만 */ }
      resolve(m);
    };
    const timer = setTimeout(() => finish({}), 15000);
    el.preload = 'metadata';
    el.muted = true;
    el.onloadedmetadata = () => {
      const m: AssetMeta = {};
      if (Number.isFinite(el.duration) && el.duration > 0) m.durationSec = el.duration;
      if (kind === 'video' && el.videoWidth > 0 && el.videoHeight > 0) { m.width = el.videoWidth; m.height = el.videoHeight; }
      finish(m);
    };
    el.onerror = () => finish({});
    el.src = url;
  });
}
function readAssetMeta(cacheId: string, type: Asset['type']): Promise<AssetMeta> {
  const hit = assetMetaReads.get(cacheId);
  if (hit) return hit;
  const p = (async (): Promise<AssetMeta> => {
    const url = `/api/cache/${encodeURIComponent(cacheId)}`;
    const out: AssetMeta = {};
    try {
      const r = await fetch(url, { method: 'HEAD' });
      if (!r.ok) return out;   // 캐시에 없다 — 보낼 때 원본 경로로 되찾는다(재기는 건너뜀)
      const len = Number(r.headers.get('content-length'));
      if (Number.isFinite(len) && len > 0) out.sizeBytes = len;
      const ct = (r.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
      if (ct) out.mime = ct;
    } catch {
      assetMetaReads.delete(cacheId);   // 서버가 아직 안 떴다 등 — 다음에 다시 읽게
      return out;
    }
    const dims = type === 'image_url' ? await measureImage(url) : await measureMedia(url, type === 'video_url' ? 'video' : 'audio');
    return { ...out, ...dims };
  })().catch(() => ({} as AssetMeta));
  assetMetaReads.set(cacheId, p);
  return p;
}
export async function ensureAssetMeta(projectId: string): Promise<void> {
  try {
    const p = useAppStore.getState().projects.find(x => x.id === projectId);
    const todo = (p?.assets || []).filter(assetNeedsMeta);
    const seen = new Set<string>();
    for (const a of todo) {
      const key = `${a.cacheId}|${a.type}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const meta = await readAssetMeta(a.cacheId!, a.type);
      if (!META_KEYS.some(k => meta[k] != null)) continue;
      useAppStore.setState(st => {
        let touched = false;
        const projects = st.projects.map(pr => {
          if (pr.id !== projectId) return pr;
          let hit = false;
          const assets = pr.assets.map(x => {
            if (x.cacheId !== a.cacheId || x.type !== a.type) return x;
            const fill: Partial<Asset> = {};
            for (const k of META_KEYS) if (x[k] == null && meta[k] != null) (fill as any)[k] = meta[k];
            if (!Object.keys(fill).length) return x;
            hit = true;
            return { ...x, ...fill };
          });
          if (!hit) return pr;
          touched = true;
          return { ...pr, assets };
        });
        return touched ? { projects } : st;
      });
    }
  } catch (e) {
    console.warn('[레퍼런스 모양] 재기 실패 — 보낼 때 검사가 본다', e);
  }
}

// ── 과금 프로젝트 (크레딧 트래커 목록의 한 줄) ─────────────────────────────────────────
// key 가 앱 안에서 프로젝트를 가리키는 값이다. id(PM 프로그램 POS 의 영구 ID, 'PJ-' + 8자)가
// 있으면 id, 없으면(TA Test 같은 트래커 전용 프로젝트) 'name:' + 이름.
// 이름(project)은 POS 에서 바뀔 수 있으므로 선택·권한·Draft → 본편은 전부 key 로 따라가고,
// 화면에는 이름만 보인다. 트래커 안에서 이름도 유일하다(같은 이름의 행을 허용하지 않음).
export interface BillingProject {
  key: string;
  id: string;           // '' = POS 밖의 트래커 전용 프로젝트
  project: string;      // 지금 이름
  status: string;
  allow4k?: boolean;    // 옛 필드(2.0 4K 권한) — 26.11.1801~ 읽지 않는다. GAS 는 옛 앱을 위해 늘 true 로 준다
  allow25?: boolean;
  allow4k25?: boolean;  // 4K 권한 — 시트 F열 '4K 허용'(기본 꺼짐, 26.11.1801~)
}
export function billingKeyOf(p: { id?: string; project: string }): string {
  return p.id ? String(p.id) : 'name:' + p.project;
}
// key 로 목록에서 찾는다. 저장본에 남은 옛 모양(key·id 없음)도 이름으로 key 를 만들어 비교한다.
// ★ 키 올려 주기: 'name:○○' 로 골라 둔 프로젝트에 나중에 id 가 붙으면 key 가 바뀐다. key 로
//   못 찾으면 같은 이름으로 한 번 더 찾는다 — 그 항목(새 key)을 돌려주고, 부르는 쪽이 필요하면
//   저장된 key 를 새 것으로 바꾼다. Draft 에 구워 둔 key 도 같은 규칙으로 찾는다.
export function findBillingProject(list: BillingProject[], key: string | undefined): BillingProject | undefined {
  if (!key) return undefined;
  const norm = (p: BillingProject): BillingProject =>
    ({ ...p, id: p.id || '', key: p.key || billingKeyOf(p) });
  const hit = list.find(p => (p.key || billingKeyOf(p)) === key);
  if (hit) return norm(hit);
  if (key.startsWith('name:')) {
    const byName = list.find(p => p.project === key.slice(5));
    if (byName) return norm(byName);
  }
  return undefined;
}
// 그 프로젝트로 보낼 때의 프로젝트 코드(과금) — 지금 목록에서 key 로 찾는다. 없거나 종료면 undefined.
// ★ 정책은 여기 한 곳: 26.10.2004~ 코드는 앱 전체에 하나(공동 코드)라 projectId 는 쓰지 않는다. 부르는 곳은 '그 프로젝트의
//   코드' 를 묻는 모양 그대로 둔다(보내기 · 옴니 · 에이전트 · 권한 · 초안 → 본편) — 정책이 다시 바뀌면 이 두 함수만 고친다.
//   (26.10.2001~2003 은 프로젝트마다였다.)
export function projectBilling(state: {
  billingProjectKey: string; billingProjects: BillingProject[];
}, _projectId?: string | null): BillingProject | undefined {
  return findBillingProject(state.billingProjects, state.billingProjectKey);
}
// 권한 함수(isModelAllowed · isFourKAllowed)에 넘길 모양 — 그 프로젝트로 보낼 때의 코드(공동 코드)로 묻는다.
export function billingOf(state: { billingProjectKey: string; billingProjects: BillingProject[] }, _projectId?: string | null):
  { billingProjectKey: string; billingProjects: BillingProject[] } {
  return { billingProjectKey: state.billingProjectKey || '', billingProjects: state.billingProjects };
}
// 목록이 새로 들어왔을 때 선택을 어떻게 할지. 순수 함수라 App.tsx 의 60초 폴링과 시험이 같은
// 답을 낸다.
//   · key 가 그대로 있으면 선택 유지 — 이름이 바뀌었으면 알림만(옛 → 새).
//   · 'name:' key 인데 같은 이름에 id 가 붙었으면 조용히 새 key 로.
//   · 그 밖에 목록에서 사라졌으면(종료) 선택 해제 + 지금과 같은 '종료' 안내.
export function reconcileBillingSelection(
  prev: BillingProject[], next: BillingProject[], selKey: string,
): { key: string; note: string | null } {
  if (!selKey) return { key: '', note: null };
  const before = findBillingProject(prev, selKey);
  const same = next.find(p => (p.key || billingKeyOf(p)) === selKey);
  if (same) {
    const renamed = before && before.project !== same.project;
    return { key: selKey, note: renamed ? `프로젝트 코드의 이름이 바뀌었습니다: "${before!.project}" → "${same.project}"` : null };
  }
  const upgraded = findBillingProject(next, selKey);
  if (upgraded) return { key: upgraded.key, note: null };
  // id 는 화면에 보이지 않는다 — 이름을 모르면 이름 없이 말한다.
  const name = before?.project || (selKey.startsWith('name:') ? selKey.slice(5) : '');
  return { key: '', note: name
    ? `프로젝트 코드 "${name}"가 종료되어 해제되었습니다. 설정 패널 맨 위 "프로젝트 코드" 에서 다시 골라 주세요.`
    : '프로젝트 코드가 종료되어 해제되었습니다. 설정 패널 맨 위 "프로젝트 코드" 에서 다시 골라 주세요.' };
}

// Draft 의 과금 프로젝트를 지금 목록에서 찾는다: key → id → 이름(26.9.2306 이전 Draft) 순.
// 이름이 아니라 key 로 찾아야 Draft 를 만든 뒤 프로젝트 이름이 바뀌어도(POS) 본편이 막히지 않는다.
// hasOrigin=false 는 Draft 에 프로젝트 기록이 아예 없다는 뜻 — 부르는 쪽이 지금 선택을 쓴다.
export function billingProjectOfDraft(
  list: BillingProject[],
  vs: { project?: string; projectId?: string; projectKey?: string } | undefined,
): { hasOrigin: boolean; bill?: BillingProject } {
  const v = vs || {};
  const hasOrigin = !!(v.projectKey || v.projectId || v.project);
  if (!hasOrigin) return { hasOrigin };
  const bill = findBillingProject(list, v.projectKey)
    || findBillingProject(list, v.projectId)
    || (v.project ? findBillingProject(list, 'name:' + v.project) : undefined);
  return { hasOrigin, bill };
}

// Is GATED 4k (FOUR_K_GRANTS — 26.11.1801~ Seedance 2.5 only) unlocked for this billing project(프로젝트 코드 — 부르는 쪽이 그 프로젝트의
// key 를 넣는다, billingOf)? The answer is fed to allowedResolutions / clampResolution, which apply it only to gated models — 2.0 4K
// no longer asks. Always derived, never stored — so a grant/revoke in the sheet takes effect the moment the poll lands, with
// no second copy of the truth to keep in sync. Fail-closed: no project selected, project missing from the list, or field
// absent (GAS older than the 2.5 4K change) → false.
export function isFourKAllowed(state: {
  billingProjectKey: string;
  billingProjects: BillingProject[];
}): boolean {
  return findBillingProject(state.billingProjects, state.billingProjectKey)?.allow4k25 === true;
}

// Is this model permitted for the selected billing project? Models without a grant are
// always allowed, so every 2.0/Omni path answers true without consulting anything.
// Fail-closed on purpose: no project selected, project missing from the list, or the
// tracker not carrying the field (older GAS) → false. Being wrongly blocked is a message;
// being wrongly allowed is someone else's credit.
// This is the UI's copy of the answer. server.ts asks the tracker the same question again
// before it forwards anything, because both inputs here are editable at rest: the roster
// is persisted in IndexedDB and settings.model is stored per project.
// billingProjectKey 에는 공동 코드(billingOf)나 다른 키(Draft 의 프로젝트)를 넣어 묻는다.
export function isModelAllowed(model: string, state: {
  billingProjectKey: string;
  billingProjects: BillingProject[];
}): boolean {
  // HappyWan 은 팀에 키가 있을 때만(26.12.08~). 여기 한 곳에서 막으면 패널 목록 · 보내기 · 보내기 직전 확인 · 에이전트 허용 목록이 다 따라온다.
  // (useAppStore 는 아래에서 만들어지지만 이 함수는 앱이 뜬 뒤에만 불린다.)
  // 개인판 보내는 길(26.12.9~): 그 길로 못 보내는 모델은 막는다(Atlas 길의 옴니 · 원천 길의 MAGI-2). 회사판은 늘 원천 길이라 MAGI-2 만 걸린다.
  if (!modelOnRoute(model)) return false;
  // HappyWan 키는 원천 길에서만 본다 — Atlas 길은 Atlas 키 하나로 보낸다(키가 없으면 보내기 · 서버가 이유를 말한다).
  // MiniMax(26.12.12~)도 같다 — 키가 없으면 숨긴다(Atlas 길에는 아예 없어 위 modelOnRoute 가 먼저 막는다).
  if (sendRoute() === 'direct' && !providerKeyOn(model)) return false;
  const grant = MODEL_GRANTS[model];
  if (!grant) return true;
  return findBillingProject(state.billingProjects, state.billingProjectKey)?.[grant] === true;
}
/**
 * 동시 생성의 둘째 모델로 지금 고를 수 있나(26.12.18~) — 패널 Model 목록(selectableModels: 길 · 키 · 권한)에 있고, 출시 예정 · Omni 가 아님.
 * 패널은 목록으로 같은 판정을 한다(dualOptions). 전송 단추(ChatArea dualSendOk) · 재사용 맞바꾸기가 이 함수로 같은 답을 낸다.
 */
export function dualPickable(model: string | undefined, state: { billingProjectKey: string; billingProjects: BillingProject[] }): boolean {
  if (!model || !PICKABLE_MODELS.some(m => m.id === model) || modelProvider(model) === 'gemini' || modelComingSoon(model)) return false;
  if (!modelOnRoute(model) || (sendRoute() !== 'atlas' && !providerKeyOn(model))) return false;
  return !state.billingProjectKey || isModelAllowed(model, state);
}
export function modelGrant(model: string): 'allow25' | undefined {
  return MODEL_GRANTS[model];
}

export const useAppStore = create<AppState>()(
  persist(
    (set, get) => ({
      _hasHydrated: false,
      theme: 'light',
      setTheme: (t) => { applyTheme(t); set({ theme: t }); },
      _elementsHydrated: false,
      persistTrouble: null,
      recoveryScanned: [],
      deletedProjectIds: [],
      projects: [],
      currentProjectId: null,
      // 개인판도 끈다(26.10.2006 — 2005 는 켰다): 사용자 2026-10-21 "PC 가 그걸 다 다운받으면 안 될 것 같은데". 받을 것은 다운로드 버튼으로.
      autoDownload: false,
      setAutoDownload: (v) => set({ autoDownload: v }),
      // 개인판은 코드 한 줄(PERSONAL_BILLING)을 늘 고른 상태다 — 보내기 · 권한 · 에이전트가 손대지 않고 그대로 돈다(edition.ts).
      billingProjects: PERSONAL ? [{ ...PERSONAL_BILLING }] : [],
      billingProjectKey: PERSONAL ? PERSONAL_BILLING.key : '',
      billingNote: null,
      setBillingNote: (v) => set({ billingNote: v }),
      trackerReachable: PERSONAL ? true : null,
      agentWaitingBilling: {},
      sendingProjects: {},
      beginSending: (pid) => set((st) => ({ sendingProjects: { ...st.sendingProjects, [pid]: (st.sendingProjects[pid] || 0) + 1 } })),
      endSending: (pid) => set((st) => {
        const n = (st.sendingProjects[pid] || 0) - 1;
        const next = { ...st.sendingProjects };
        if (n > 0) next[pid] = n; else delete next[pid];
        return { sendingProjects: next };
      }),
      setAgentWaitingBilling: (m) => {
        const cur = get().agentWaitingBilling;
        const ka = Object.keys(cur), kb = Object.keys(m);
        if (ka.length === kb.length && kb.every(k => cur[k] === m[k])) return;   // 같으면 안 바꾼다(2초마다 부른다)
        set({ agentWaitingBilling: m });
      },
      // 프로젝트 코드(공동 코드) 고르기 — 같으면 set 하지 않는다(저장 · 백업을 다시 예약하지 않게).
      setBillingProjectKey: (key) => { if (get().billingProjectKey !== key) set({ billingProjectKey: key }); },
      setBillingProjects: (list) => set({ billingProjects: list }),
      // 값이 같으면 set 을 부르지도 않는다. persist 는 set 이 불릴 때마다(값이 그대로여도) 기록 전체를 다시
      // 저장하고 백업을 다시 예약한다 — 1분마다 도는 트래커 확인이 이것으로 1분마다 33MB 를 다시 썼고, 백업이
      // 기다리던 '5분 조용한 틈' 을 없앴다(2026-10-07 실측, 26.10.701 고침).
      setTrackerReachable: (v) => { if (get().trackerReachable !== v) set({ trackerReachable: v }); },
      happywanOn: false,
      setHappywanOn: (v) => { if (get().happywanOn !== v) set({ happywanOn: v }); },
      minimaxOn: false,
      setMinimaxOn: (v) => { if (get().minimaxOn !== v) set({ minimaxOn: v }); },
      byteplusOn: true,
      setByteplusOn: (v) => { if (get().byteplusOn !== v) set({ byteplusOn: v }); },
      klingOn: false,
      setKlingOn: (v) => { if (get().klingOn !== v) set({ klingOn: v }); },
      klingOpen: false,
      setKlingOpen: (v) => { if (get().klingOpen !== v) set({ klingOpen: v }); },
      bflOn: false,
      setBflOn: (v) => { if (get().bflOn !== v) set({ bflOn: v }); },
      metaOn: false,
      setMetaOn: (v) => { if (get().metaOn !== v) set({ metaOn: v }); },
      personalRoute: 'direct',
      atlasOn: false,
      setPersonalRoute: (route, atlasOn) => { if (get().personalRoute !== route || get().atlasOn !== atlasOn) set({ personalRoute: route, atlasOn }); },
      mentionedElementImages: 0,
      setMentionedElementImages: (n) => set({ mentionedElementImages: n }),
      // ─── 작업창 나누기 (26.10.2001~) — 규칙은 src/lib/split.ts ───
      // 바뀐 것이 없으면 set 을 부르지 않는다. focusPane 은 칸 안을 누를 때마다 불리는데, 값이 같아도 set 하면
      // 셀렉터 없이 스토어를 읽는 화면(사이드바 · 작업창 둘 · 설정 패널)이 전부 다시 그려진다.
      split: null,
      paneFocus: 0,
      openInPane: (projectId, side) => {
        const st = get();
        if (!st.projects.some(p => p.id === projectId)) return;
        const next = openAt(paneOf(st), projectId, side);
        if (samePane(next, st)) return;
        set((state) => ({ ...next, projectGroups: revealProject(state.projectGroups, state.projects, next.currentProjectId) }));
      },
      focusPane: (slot) => {
        const st = get();
        const next = focusSlot(paneOf(st), slot);
        if (!samePane(next, st)) set(next);
      },
      swapPanes: () => {
        const st = get();
        if (st.split) set(swapSides(paneOf(st)));
      },
      closePane: (slot) => {
        const st = get();
        if (!st.split) return;
        // 남는 칸이 닫히는 칸의 프로젝트를 이어받을 수 있다(0번을 닫을 때) — 그 전에 두 작성 칸의 글을 초안으로 바로
        // 저장시킨다. 0.5초 디바운스를 기다리면 이어받는 칸이 옛 초안을 읽는다(ChatArea 'seedance:flush-drafts').
        if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('seedance:flush-drafts'));
        set(closeSlot(paneOf(get()), slot));
      },
      // ─── Element library state + actions ───
      assetCollections: [],
      elementAssets: [],
      projectGroups: [],
      projectCollectionId: {},
      createCollection: (name) => {
        const id = uuidv4();
        set((state) => ({
          assetCollections: [...state.assetCollections, { id, name: name.trim() || '새 컬렉션', createdAt: Date.now() }],
        }));
        return id;
      },
      renameCollection: (id, name) => set((state) => ({
        assetCollections: state.assetCollections.map((c) => (c.id === id ? { ...c, name: name.trim() || c.name } : c)),
      })),
      deleteCollection: (id) => set((state) => {
        // Drop the collection, its element assets, and any project bindings to it.
        const binding = { ...state.projectCollectionId };
        for (const pid of Object.keys(binding)) if (binding[pid] === id) delete binding[pid];
        return {
          assetCollections: state.assetCollections.filter((c) => c.id !== id),
          elementAssets: state.elementAssets.filter((a) => a.collectionId !== id),
          projectCollectionId: binding,
        };
      }),
      addElementAsset: (asset) => set((state) => ({
        elementAssets: [...state.elementAssets, { ...asset, id: uuidv4(), createdAt: Date.now(), updatedAt: Date.now() }],
      })),
      // id + collectionId are pinned (a mention pill tracks the asset by id, so it
      // must never change here — same invariant as replaceAsset for panel assets).
      setElementSourcePaths: (found) => set((state) => ({
        elementAssets: state.elementAssets.map((a) => a.images.some((im) => im.libId && found[im.libId] && found[im.libId] !== im.originalPath)
          ? { ...a, images: a.images.map((im) => (im.libId && found[im.libId] ? { ...im, originalPath: found[im.libId] } : im)) }
          : a),
      })),
      updateElementAsset: (id, updates) => set((state) => ({
        elementAssets: state.elementAssets.map((a) =>
          a.id === id ? { ...a, ...updates, id: a.id, collectionId: a.collectionId, updatedAt: Date.now() } : a
        ),
      })),
      // 바뀐 게 없으면 set 을 아예 부르지 않는다 — {} 를 돌려도 zustand 는 새 상태로 보고 모든 구독자 · persist 저장 · 미니 창 비교를
      // 깨운다(처리 중인 동안 5초마다). 같은 상태(id · 상태 · 오류 · 다음 시각 · 횟수가 같음)를 다시 적는 것도 바뀐 게 아니다.
      setElementImageBp: (patches) => {
        if (!patches.length) return;
        const same = (a: BpAssetEntry | undefined, b: BpAssetEntry) => !!a && a.id === b.id && a.status === b.status
          && (a.error || '') === (b.error || '') && a.next === b.next && a.tries === b.tries && a.fails === b.fails && !!a.gone === !!b.gone;
        const byEl = new Map<string, typeof patches>();
        for (const p of patches) (byEl.get(p.elementId) || byEl.set(p.elementId, []).get(p.elementId)!).push(p);
        const state = get();
        let changed = false;
        const elementAssets = state.elementAssets.map((a) => {
          const ps = byEl.get(a.id);
          if (!ps) return a;
          const images = a.images.map((im) => {
            const mine = ps.filter((p) => p.imageId === im.id && !same(im.bpAssets?.[p.scope], p.entry));
            if (!mine.length) return im;
            const bpAssets = { ...(im.bpAssets || {}) };
            for (const p of mine) bpAssets[p.scope] = p.entry;
            changed = true;
            return { ...im, bpAssets };
          });
          return images.some((im, i) => im !== a.images[i]) ? { ...a, images } : a;
        });
        if (changed) set({ elementAssets });
      },
      deleteElementAsset: (id) => set((state) => ({
        elementAssets: state.elementAssets.filter((a) => a.id !== id),
      })),
      setProjectCollection: (projectId, collectionId) => set((state) => {
        const binding = { ...state.projectCollectionId };
        if (collectionId) binding[projectId] = collectionId;
        else delete binding[projectId];
        return { projectCollectionId: binding };
      }),
      // 나눠 보고 있으면 손대는 칸에 띄운다 — 다른 칸에 이미 떠 있으면 그 칸으로 옮겨 갈 뿐(split.ts pointAt).
      setCurrentProjectId: (id) => set((state) => ({
        ...pointAt(paneOf(state), id),
        projectGroups: revealProject(state.projectGroups, state.projects, id),
      })),
      createProject: (groupId, opts) => {
        // 어디에 만드나. 사이드바 그룹 머리의 + 는 그 그룹 id 를 넘긴다. 맨 위 New Project 버튼은
        // onClick 에 그대로 물려 있어 마우스 이벤트가 들어온다 — 문자열일 때만 그룹으로 받는다.
        // 지금 없는 그룹이면 최상위로: 없는 그룹 id 를 단 프로젝트는 최상위에 그려지므로(dangling
        // 규칙), 번호도 그 목록에서 뽑아야 둘이 어긋나지 않는다.
        const groups = get().projectGroups;
        const home = typeof groupId === 'string' && groups.some(g => g.id === groupId) ? groupId : undefined;
        // 새 프로젝트가 실제로 놓이는 그 목록(최상위 또는 그 그룹 안)에서 비어 있는 가장 작은 번호.
        // 중복 검사와 같은 목록을 본다 — 번호가 꼬이지 않는 이유가 이것이다(§6, nextNumberedName).
        // 그룹 안은 하위 그룹 이름도 같은 이름공간이다(한 목록에 같이 그려지므로).
        const existing = namesInContainer(groups, get().projects, home);
        const newProject: Project = {
          id: uuidv4(),
          name: nextNumberedName('Project', existing),
          messages: [],
          settings: { ...defaultSettings },
          assets: [],
          updatedAt: Date.now(),
          ...(home ? { groupId: home } : {}),
        };
        if (opts?.open === false) {
          set((state) => ({ projects: [newProject, ...state.projects] }));
          return newProject.id;
        }
        set((state) => {
          const projects = [newProject, ...state.projects];
          return {
            projects,
            ...pointAt(paneOf(state), newProject.id),   // 나눠 보고 있으면 손대는 칸에 연다
            // 접힌 그룹(또는 접힌 상위 그룹) 안에 만들면 새 프로젝트가 화면에 안 보인다 — 펼친다.
            projectGroups: revealProject(state.projectGroups, projects, newProject.id),
          };
        });
        return newProject.id;
      },
      renameProject: (id, name) => {
        set((state) => {
          // Excluding self matters: without it, re-confirming a project's own name would
          // bump it to "이름 (1)" every time you opened the rename box.
          const me = state.projects.find(p => p.id === id);
          if (!me) return state;
          const live = new Set(state.projectGroups.map(g => g.id));
          const home = me.groupId && live.has(me.groupId) ? me.groupId : undefined;
          const final = uniqueName(name, namesInContainer(state.projectGroups, state.projects, home, { projectId: id }));
          return {
            projects: state.projects.map((p) =>
              p.id === id ? { ...p, name: final, updatedAt: Date.now() } : p
            ),
          };
        });
      },
      setProjectIcon: (id, icon) => {
        set((state) => {
          const cur = state.projects.find(p => p.id === id);
          if (!cur || cur.icon === icon) return state;   // re-picking the same icon writes nothing
          return {
          projects: state.projects.map((p) =>
            // updatedAt is deliberately NOT bumped: the icon is decoration, and the
            // project list is ordered/《recently touched》 by real work, not by cosmetics.
            p.id === id ? { ...p, icon } : p
          ),
        };
        });
      },
      // Mark every finished clip in this project as seen (clears the sidebar badge).
      // ★ The guard runs BEFORE set(): this is called on every render pass that touches
      // the open project, and an unconditional set() would hand every no-selector
      // subscriber a new state object — a re-render storm for a value that didn't change.
      markProjectSeen: (projectId) => {
        const p = get().projects.find((x) => x.id === projectId);
        if (!p) return;
        let newest = 0;
        for (const m of p.messages) {
          if (m.status !== 'succeeded') continue;
          const t = m.endTime || m.timestamp;
          if (t > newest) newest = t;
        }
        if (newest === 0 || (p.lastSeenAt || 0) >= newest) return; // nothing new — no write
        set((state) => ({
          projects: state.projects.map((x) =>
            x.id === projectId ? { ...x, lastSeenAt: newest } : x
          ),
        }));
      },
      createProjectGroup: (name, parentId) => {
        // A subfolder is only allowed under a top-level folder — same one-level rule as
        // every other path. An illegal parent degrades to a top-level folder rather than
        // failing: the user asked for a folder and gets one.
        const parent = parentId ? get().projectGroups.find(g => g.id === parentId) : undefined;
        const under = parent && !parent.parentId ? parent.id : undefined;
        // Siblings of the folder we are about to create — the one list it must be
        // distinguishable in, and the same list its number is drawn from.
        const siblings = namesInContainer(get().projectGroups, get().projects, under);
        const g: ProjectGroup = {
          id: uuidv4(),
          // A caller-supplied name still goes through uniqueName (it can collide with
          // anything); only the auto-generated "그룹 N" picks the lowest free number.
          name: name ? uniqueName(name, siblings) : nextNumberedName('그룹', siblings),
          parentId: under,
        };
        set((state) => ({
          projectGroups: [...state.projectGroups, g].map(x =>
            // Opening the destination is not optional: creating a subfolder inside a folded
            // folder would otherwise put the user straight into renaming something invisible.
            under && x.id === under ? { ...x, collapsed: false } : x),
        }));
        return g.id;
      },
      renameProjectGroup: (id, name) => {
        set((state) => {
          const me = state.projectGroups.find(g => g.id === id);
          if (!me) return state;
          const t = groupTree(state.projectGroups);
          const final = uniqueName(name, namesInContainer(state.projectGroups, state.projects,
            t.isSub(me) ? me.parentId : undefined, { groupId: id }));
          if (final === me.name) return state;   // confirming the same name writes nothing
          return { projectGroups: state.projectGroups.map(g => g.id === id ? { ...g, name: final } : g) };
        });
      },
      // Removing the folder and destroying its contents are different intentions, so they
      // are different calls — never a flag with a default, where the destructive branch
      // could be reached by forgetting to pass something. The UI asks which one.
      deleteProjectGroup: (id) => {
        set((state) => {
          const me = state.projectGroups.find(g => g.id === id);
          if (!me) return state;
          // 안에 있던 것들이 나가는 곳 = 이 그룹이 실제로 그려지던 목록. 하위 그룹을 지우면 부모
          // 그룹 안으로 남는다 — "그룹만 삭제 (프로젝트는 남김)" 을 누른 사람은 프로젝트가 부모 그룹
          // 밖, 맨 위까지 튀어나갈 거라고 생각하지 않는다(예전엔 그렇게 튀어나갔다).
          const dest = groupTree(state.projectGroups).isSub(me) ? me.parentId : undefined;
          // ★ 나가는 것들은 도착한 목록에서 이름이 겹치면 (1) 이 붙는다 — 끌어서 옮길 때와 같은 규칙.
          //   예전엔 이 경로만 검사를 안 해서, 그룹 안의 'Project 1' 이 밖의 'Project 1' 옆에 똑같은
          //   이름으로 나란히 섰다. 원래 거기 있던 것은 이름을 그대로 두고, 나오는 쪽이 바뀐다.
          //   나오는 것들끼리는 원래 한 목록(지우는 그룹 안)에 있었으므로 서로 겹치지 않는다.
          const taken = namesInContainer(state.projectGroups, state.projects, dest, { groupId: id });
          const land = (name: string) => { const n = uniqueName(name, taken); taken.push(n); return n; };
          // Subfolders are promoted, not destroyed. "그룹만 삭제" promises the contents
          // survive, and a subfolder is contents. (하위 그룹은 최상위 그룹에만 있으므로 dest 는 최상위.)
          const projectGroups = state.projectGroups
            .filter(g => g.id !== id)
            .map(g => g.parentId === id ? { ...g, parentId: undefined, name: land(g.name) } : g);
          const projects = state.projects.map(p => p.groupId === id
            ? { ...p, groupId: dest, name: land(p.name) }
            : p);
          return { projectGroups: openChain(projectGroups, dest), projects };
        });
      },
      deleteProjectGroupWithProjects: (id) => {
        set((state) => {
          // The whole subtree: this folder and its subfolders. The confirm dialog counts
          // the same set, so the number the user agreed to is the number that goes.
          const gone = new Set([id, ...state.projectGroups.filter(g => g.parentId === id).map(g => g.id)]);
          const doomed = new Set(state.projects.filter(p => p.groupId && gone.has(p.groupId)).map(p => p.id));
          const projects = state.projects.filter(p => !doomed.has(p.id));
          // If the open project was inside, fall back to whatever is left rather than
          // leaving currentProjectId pointing at something that no longer exists.
          // 나눠 보던 칸의 것이 지워졌으면 남은 칸 하나로 돌아간다(split.ts afterRemoval).
          const pane = afterRemoval(paneOf(state), (pid) => !doomed.has(pid), projects.length ? projects[0].id : null);
          const currentProjectId = pane.currentProjectId;
          const binding = { ...state.projectCollectionId };
          for (const pid of doomed) delete binding[pid];
          // If we had to jump to another project, make sure it is actually VISIBLE.
          // Landing on something tucked inside a folded folder looks like the app moved
          // you nowhere — the header changes but the sidebar shows no selection.
          let projectGroups = state.projectGroups.filter(g => !gone.has(g.id));
          // Unfold the whole chain down to wherever we landed — an open subfolder inside
          // a folded parent is just as invisible as a folded one.
          projectGroups = revealProject(projectGroups, projects, currentProjectId);
          return { projectGroups, projects, ...pane, projectCollectionId: binding,
            deletedProjectIds: [...(state.deletedProjectIds || []), ...doomed].slice(-500) };
        });
      },
      // Reorder folders themselves. Same "insert before the target" rule as projects, so
      // both drags mean the same thing — and, exactly like dropping a project onto a row,
      // the dragged folder ADOPTS the target's parent. One gesture both reorders and files.
      moveGroupBefore: (draggedId, targetId) => {
        if (draggedId === targetId) return;
        set((state) => {
          const dragged = state.projectGroups.find(g => g.id === draggedId);
          const target = state.projectGroups.find(g => g.id === targetId);
          if (!dragged || !target) return state;
          const parentId = target.parentId;
          if (!canNest(state.projectGroups, draggedId, parentId)) return state;
          const rest = state.projectGroups.filter(g => g.id !== draggedId);
          const at = rest.findIndex(g => g.id === targetId);
          if (at < 0) return state;
          const next = [...rest];
          // Landing next to a folder of the same name would produce two identical rows in
          // one list — the exact ambiguity the naming rule exists to prevent, arriving by
          // a different door. The "(1)" also tells you there was already one there.
          next.splice(at, 0, { ...dragged, parentId,
            name: uniqueName(dragged.name, namesInContainer(state.projectGroups, state.projects, parentId, { groupId: draggedId })) });
          return { projectGroups: openChain(next, parentId) };
        });
      },
      // Drop on the strip at the end of a folder list: land last among that parent's
      // children (parentId undefined = last at the top level).
      moveGroupToEnd: (draggedId, parentId) => {
        set((state) => {
          const g = state.projectGroups.find(x => x.id === draggedId);
          if (!g) return state;
          if (!canNest(state.projectGroups, draggedId, parentId)) return state;
          const rest = state.projectGroups.filter(x => x.id !== draggedId);
          const lastIdx = rest.map(x => (x.parentId || undefined) === parentId).lastIndexOf(true);
          const next = [...rest];
          next.splice(lastIdx + 1, 0, { ...g, parentId,
            name: uniqueName(g.name, namesInContainer(state.projectGroups, state.projects, parentId, { groupId: draggedId })) });
          return { projectGroups: openChain(next, parentId) };
        });
      },
      // Move a folder in or out of another without touching its position in the order.
      setGroupParent: (groupId, parentId) => {
        set((state) => {
          const g = state.projectGroups.find(x => x.id === groupId);
          if (!g || (g.parentId || undefined) === (parentId || undefined)) return state;
          if (!canNest(state.projectGroups, groupId, parentId)) return state;
          const final = uniqueName(g.name, namesInContainer(state.projectGroups, state.projects, parentId, { groupId }));
          return {
            projectGroups: openChain(
              state.projectGroups.map(x => x.id === groupId ? { ...x, parentId, name: final } : x), parentId),
          };
        });
      },
      toggleProjectGroup: (id) => {
        set((state) => {
          // Guard before the map(): a miss would still hand every subscriber a brand-new
          // array — a full re-render AND a re-serialize of the whole state for nothing.
          // Reachable in practice: the sidebar delays a folder-name click by 220ms to see
          // if it becomes a double-click, and the folder can be gone by the time it fires.
          if (!state.projectGroups.some(g => g.id === id)) return state;
          return { projectGroups: state.projectGroups.map(g => g.id === id ? { ...g, collapsed: !g.collapsed } : g) };
        });
      },
      // Change which folder a project is filed under — and NOTHING else.
      // `projects` array order is the one master order in the sidebar; groups are just a
      // way of partitioning that order for display. So filing a project doesn't move it in
      // the array, which is what makes taking it back out return it to its original spot
      // instead of dumping it at the bottom. It never actually left its place.
      // Want a specific position? That's `moveProjectBefore` — dropping ON a row is the
      // gesture that says "put it exactly here", and it carries the group along with it.
      setProjectGroup: (projectId, groupId) => {
        set((state) => {
          const cur = state.projects.find(p => p.id === projectId);
          if (!cur || cur.groupId === groupId) return state;
          // Unfold the destination — the folder and, if it's a subfolder, its parent too.
          // This path is the right-click menu, which gives no other feedback: without it,
          // filing something into a folded folder just makes the row disappear.
          // (Drag doesn't do this on purpose — the drop strip already says where it went,
          // and unfolding under the cursor mid-drag would yank the list around.)
          let projectGroups = state.projectGroups;
          if (groupId) {
            const home = projectGroups.find(g => g.id === groupId);
            const open = new Set([groupId, ...(home?.parentId ? [home.parentId] : [])]);
            projectGroups = projectGroups.map(g => open.has(g.id) ? { ...g, collapsed: false } : g);
          }
          // Moving IS how two names meet. Nothing collided while they sat in different
          // folders; the moment one arrives next to the other, one of them has to change.
          const name = uniqueName(cur.name, namesInContainer(state.projectGroups, state.projects, groupId, { projectId }));
          return { projectGroups, projects: state.projects.map(p => p.id === projectId ? { ...p, groupId, name } : p) };
        });
      },
      // Drop on the strip at the end of a section: land last inside it.
      // Needed because moveProjectBefore can only insert BEFORE something — without this
      // there is no gesture that reaches the final slot of a list.
      moveProjectToEnd: (projectId, groupId) => {
        set((state) => {
          const moved = state.projects.find(p => p.id === projectId);
          if (!moved) return state;
          const rest = state.projects.filter(p => p.id !== projectId);
          const lastIdx = rest.map(p => (p.groupId || undefined) === groupId).lastIndexOf(true);
          const next = [...rest];
          next.splice(lastIdx + 1, 0, { ...moved, groupId,
            name: uniqueName(moved.name, namesInContainer(state.projectGroups, state.projects, groupId, { projectId })) });
          return { projects: next };
        });
      },
      // Drop a project onto another: it lands directly before the target AND adopts the
      // target's group. One gesture covers both reordering and moving between folders,
      // which is what dragging onto a row visually promises.
      moveProjectBefore: (draggedId, targetId) => {
        if (draggedId === targetId) return;
        set((state) => {
          const dragged = state.projects.find(p => p.id === draggedId);
          const target = state.projects.find(p => p.id === targetId);
          if (!dragged || !target) return state;
          const rest = state.projects.filter(p => p.id !== draggedId);
          const at = rest.findIndex(p => p.id === targetId);
          if (at < 0) return state;
          const next = [...rest];
          next.splice(at, 0, { ...dragged, groupId: target.groupId,
            name: uniqueName(dragged.name, namesInContainer(state.projectGroups, state.projects, target.groupId, { projectId: draggedId })) });
          return { projects: next };
        });
      },
      deleteProject: (id) => {
        set((state) => {
          const newProjects = state.projects.filter((p) => p.id !== id);
          // 지금 프로젝트를 지웠으면 남은 목록의 첫 프로젝트로. 나눠 보던 칸의 것이면 남은 칸 하나로(split.ts afterRemoval).
          const pane = afterRemoval(paneOf(state), (pid) => pid !== id, newProjects.length > 0 ? newProjects[0].id : null);
          const newCurrentId = pane.currentProjectId;
          const binding = { ...state.projectCollectionId };
          delete binding[id]; // drop the deleted project's collection binding
          return {
            projects: newProjects, ...pane, projectCollectionId: binding,
            projectGroups: revealProject(state.projectGroups, newProjects, newCurrentId),
            deletedProjectIds: [...(state.deletedProjectIds || []), id].slice(-500),
          };
        });
      },
      updateProjectSettings: (projectId, settings) => {
        set((state) => ({
          projects: state.projects.map((p) =>
            p.id === projectId
              ? { ...p, settings: { ...p.settings, ...settings }, updatedAt: Date.now() }
              : p
          ),
        }));
      },
      setDualModel: (projectId, model) => {
        set((state) => {
          const cur = state.projects.find(p => p.id === projectId);
          if (!cur || (cur.dualModel || undefined) === (model || undefined)) return state;   // 그대로면 안 씀
          return {
            projects: state.projects.map((p) => {
              if (p.id !== projectId) return p;
              // 둘째 모델이 바뀌면 그 모델에서 고른 해상도 · 형식 · HDR 도 버린다(다른 모델의 값 — 2K 가 시댄스로 따라가지 않게).
              const { dualModel: _old, dualPick: _pick, ...rest } = p;
              return model ? { ...rest, dualModel: model, updatedAt: Date.now() } : { ...rest, updatedAt: Date.now() };
            }),
          };
        });
      },
      setDual: (projectId, model, pick) => {
        set((state) => {
          const cur = state.projects.find(p => p.id === projectId);
          if (!cur) return state;
          const nextPick = model && pick && Object.keys(pick).length ? { ...pick } : undefined;
          if ((cur.dualModel || undefined) === (model || undefined) && JSON.stringify(cur.dualPick || null) === JSON.stringify(nextPick || null)) return state;
          return {
            projects: state.projects.map((p) => {
              if (p.id !== projectId) return p;
              const { dualModel: _m, dualPick: _p, ...rest } = p;
              return { ...rest, ...(model ? { dualModel: model } : {}), ...(nextPick ? { dualPick: nextPick } : {}), updatedAt: Date.now() };
            }),
          };
        });
      },
      setDualPick: (projectId, patch) => {
        set((state) => {
          const cur = state.projects.find(p => p.id === projectId);
          if (!cur?.dualModel) return state;
          const next: DualPick = { ...(cur.dualPick || {}) };
          for (const [k, v] of Object.entries(patch) as [keyof DualPick, any][]) { if (v === undefined) delete next[k]; else (next as any)[k] = v; }
          if (JSON.stringify(next) === JSON.stringify(cur.dualPick || {})) return state;
          return {
            projects: state.projects.map((p) => {
              if (p.id !== projectId) return p;
              const { dualPick: _old, ...rest } = p;
              return Object.keys(next).length ? { ...rest, dualPick: next, updatedAt: Date.now() } : { ...rest, updatedAt: Date.now() };
            }),
          };
        });
      },
      addAsset: (projectId, asset) => {
        set((state) => ({
          projects: state.projects.map((p) =>
            p.id === projectId
              ? { ...p, assets: [...p.assets, { ...asset, id: uuidv4() }], updatedAt: Date.now() }
              : p
          ),
        }));
      },
      removeAsset: (projectId, assetId) => {
        set((state) => ({
          projects: state.projects.map((p) =>
            p.id === projectId
              ? { ...p, assets: p.assets.filter((a) => a.id !== assetId), updatedAt: Date.now() }
              : p
          ),
        }));
      },
      // Atomically swap the entire asset list for a project. Used by reuse
      // (clearAssets + N addAssets used to be sequential set() calls; if
      // anything double-invoked an updater along the way the list would
      // double up). Single set() = no possible interleaving.
      replaceAllAssets: (projectId, assets) => {
        set((state) => ({
          projects: state.projects.map((p) =>
            p.id === projectId
              // id 를 준 레퍼런스는 그 id 그대로(26.10.2002~ prepareReuse 가 알약을 그 id 로 묶어 둔다), 없으면 새로.
              ? { ...p, assets: assets.map(a => ({ ...a, id: a.id || uuidv4() })), updatedAt: Date.now() }
              : p
          ),
        }));
      },
      // Replace an asset's content while keeping its id stable. This preserves
      // any mention pills in the prompt (their data-asset-id stays valid) and
      // keeps the asset's display position/numbering — so "@[Video 1]" still
      // refers to the same slot, just pointing at new bytes.
      replaceAsset: (projectId, assetId, updates) => {
        set((state) => ({
          projects: state.projects.map((p) =>
            p.id === projectId
              ? {
                  ...p,
                  assets: p.assets.map((a) =>
                    a.id === assetId ? applyAssetUpdate(a, updates) : a
                  ),
                  updatedAt: Date.now(),
                }
              : p
          ),
        }));
      },
      // Apply a new asset order (drag-to-reorder via framer Reorder). Reorders
      // the existing asset OBJECTS by id — ids/objects preserved, only positions
      // change. Mention pills track assets by id and the ChatArea sync effect
      // renumbers their labels (Image 1↔2) automatically, so mentions stay
      // correct. Validates the id set matches (else no-op) to avoid data loss.
      setAssetOrder: (projectId, orderedIds) => {
        set((state) => ({
          projects: state.projects.map((p) => {
            if (p.id !== projectId) return p;
            const byId = new Map(p.assets.map((a) => [a.id, a]));
            const assets = orderedIds.map((id) => byId.get(id)).filter(Boolean) as typeof p.assets;
            if (assets.length !== p.assets.length) return p; // mismatch → keep original
            return { ...p, assets, updatedAt: Date.now() };
          }),
        }));
      },
      clearAssets: (projectId) => {
        set((state) => ({
          projects: state.projects.map((p) =>
            p.id === projectId ? { ...p, assets: [], updatedAt: Date.now() } : p
          ),
        }));
      },
      updateDraftPrompt: (projectId, draft) => {
        set((state) => ({
          projects: state.projects.map((p) =>
            p.id === projectId ? { ...p, draftPrompt: draft } : p
          ),
        }));
      },
      addMessage: (projectId, message) => {
        set((state) => ({
          projects: state.projects.map((p) =>
            p.id === projectId
              ? {
                  ...p,
                  messages: [...p.messages, { ...message, id: (message as any).id || uuidv4(), timestamp: Date.now() }],
                  updatedAt: Date.now(),
                }
              : p
          ),
        }));
      },
      updateMessage: (projectId, messageId, updates) => {
        // 자동 다운로드를 여기서 건다 — 레인마다 따로 배선하지 않는다.
        //
        // ★ 예전에는 레인별로 붙였다. Seedance 는 폴링 핸들러에, Omni 는 아무 데도.
        //   Omni 가 폴링을 타지 않는다는 이유로 통째로 빠졌고, 스위치는 켜져 있는데
        //   구글 결과만 조용히 저장 안 되는 상태가 오래 갔다. 오류도 로그도 없었다.
        //   결과물이 생기는 길은 앞으로도 늘어난다(모델·모드·새 벤더). 그때마다
        //   기억해서 배선해야 한다면 언젠가 또 빠뜨린다.
        //   성공은 무엇이 만들었든 반드시 이 함수를 지나가므로, 여기 한 곳에 두면
        //   새 레인은 아무것도 안 해도 자동으로 딸려 온다.
        let justSucceeded: ChatMessage | null = null;
        set((state) => ({
          projects: state.projects.map((p) =>
            p.id === projectId
              ? {
                  ...p,
                  messages: p.messages.map((m) => {
                    if (m.id !== messageId) return m;
                    const next = { ...m, ...updates };
                    // "이번에 처음 성공했는가" — 이미 succeeded 인 것에 별표를 달거나
                    // 다운로드 경로를 적는 등의 후속 update 에는 걸리지 않는다.
                    if (m.status !== 'succeeded' && next.status === 'succeeded' && next.videoUrl) {
                      justSucceeded = next;
                    }
                    return next;
                  }),
                  updatedAt: Date.now(),
                }
              : p
          ),
        }));
        if (justSucceeded) fireAutoDownload(justSucceeded);
      },
      deleteMessage: (projectId, messageId) => {
        set((state) => ({
          projects: state.projects.map((p) =>
            p.id === projectId
              ? { ...p, messages: p.messages.filter((m) => m.id !== messageId), updatedAt: Date.now() }
              : p
          ),
        }));
      },
      clearMessages: (projectId) => {
        set((state) => ({
          projects: state.projects.map((p) =>
            p.id === projectId ? { ...p, messages: [], updatedAt: Date.now() } : p
          ),
        }));
      },
      // Single-shot check — interval in App.tsx drives the loop.
      _pollingSet: new Set<string>(),
      pollTask: async (projectId, messageId, taskId) => {
        const project = get().projects.find(p => p.id === projectId);
        const message = project?.messages.find(m => m.id === messageId);
        if (!message || message.status === 'succeeded' || message.status === 'failed') return;

        // Prevent duplicate concurrent requests for the same task
        const pollingSet = (get() as any)._pollingSet as Set<string>;
        if (pollingSet.has(taskId)) return;
        pollingSet.add(taskId);

        // Hard timeout — without this, a hung fetch keeps the taskId stuck in the polling set
        // forever and the UI freezes on "생성 중". 8s is well above normal RTT (sub-second).
        const ac = new AbortController();
        const timeoutId = setTimeout(() => ac.abort(), 8000);

        try {
          console.log(`[Poll] Checking ${taskId}...`);
          const res = await fetch(`${taskApiBase(message.usedSettings?.model, taskId)}/${taskId}`, { signal: ac.signal });
          if (!res.ok) {
            // Transient HTTP error (5xx, 502, etc.) — leave status unchanged so the next
            // interval retries. Only AbortError + JSON parse fall through to the catch.
            console.warn(`[Poll] ${taskId} HTTP ${res.status} — will retry next cycle`);
            return;
          }
          const text = await res.text();
          console.log(`[Poll] ${taskId} raw response: ${text.substring(0, 200)}`);

          let data: any;
          try { data = JSON.parse(text); } catch { console.error(`[Poll] JSON parse failed`); return; }

          const status = data.status;
          const contentData = data.content;
          const errorData = data.error;

          if (status === 'succeeded') {
            console.log(`[Poll] ${taskId} SUCCEEDED!`);
            get().updateMessage(projectId, messageId, {
              content: `Task ${taskId} succeeded!`,
              status: 'succeeded',
              videoUrl: contentData?.video_url,
              imageUrl: contentData?.last_frame_url,
              // 확장자는 지금만 확정할 수 있다 — 이 URL 은 24시간 뒤 사라진다.
              videoStorage: {
                ...(message as any).videoStorage,
                ext: videoExtFor(contentData?.video_url, message.usedSettings?.model || ''),
              },
              endTime: Date.now(),
            });
            // Persist the succeeded status to disk IMMEDIATELY (skip the 1.5s
            // debounce). This is the safety net against re-download on restart:
            // if the app is killed (crash / auto-update quitAndInstall) right
            // after completion, the status would otherwise revert to 'running'
            // on reopen → re-polled → re-downloaded. Forcing it succeeded here
            // means completed videos are NEVER re-polled, so auto-download can't
            // fire twice for the same video.
            void flushPersist();
            // 자동 다운로드는 updateMessage 한 곳에서 건다(fireAutoDownload). 레인마다
            // 배선하던 것을 걷어낸 자리다 — Omni 가 빠졌던 이유가 그 구조였다.
            // Full pre-fetch into memory cache → subsequent download saves from RAM (zero CDN round-trip).
            // Validate response before caching: a 404/500 body would otherwise be served as a "video"
            // resulting in blank playback and broken downloads.
            const safePrefetch = (url: string, expectedTypePrefix: string) => {
              const pAc = new AbortController();
              const pTimer = setTimeout(() => pAc.abort(), 60000); // big videos can take a while
              fetch(url, { signal: pAc.signal })
                .then(r => {
                  if (!r.ok) throw new Error(`HTTP ${r.status}`);
                  // 메모리 캐시(setCachedBlob)는 MAX_CACHE_BYTES 까지만 담는다 — 그보다 큰 결과는 다 받고 버리던 것을 받기 전에 끊는다
                  // (같은 영상을 한 번 더 받고 메모리만 튀었다. HappyWan mov · 2.5 4K 처럼 큰 결과, 26.12.08~). 재생 · 다운로드는 서버의
                  // 로컬 사본 · NCP 로 간다. 크기를 안 밝히면(0) 예전처럼 받는다.
                  const len = Number(r.headers.get('content-length')) || 0;
                  if (len > MAX_CACHE_BYTES) { pAc.abort(); throw new Error(`too big for memory cache (${Math.round(len / 1048576)}MB) — skipped`); }
                  return r.blob();
                })
                .then(b => {
                  if (b.size < 1024) throw new Error(`blob too small (${b.size}B) — likely error response`);
                  // BytePlus serves with content-type set; accept octet-stream or empty as fallback.
                  if (b.type && !b.type.startsWith(expectedTypePrefix) && b.type !== 'application/octet-stream') {
                    throw new Error(`unexpected blob type: ${b.type}`);
                  }
                  setCachedBlob(url, b);
                })
                .catch(err => console.warn(`[Cache] skip prefetch ${url.substring(0, 60)}…:`, err.message))
                .finally(() => clearTimeout(pTimer));
            };
            if (contentData?.video_url && !getCachedBlob(contentData.video_url)) {
              safePrefetch(contentData.video_url, 'video/');
            }
            if (contentData?.last_frame_url && !getCachedBlob(contentData.last_frame_url)) {
              safePrefetch(contentData.last_frame_url, 'image/');
            }
            showNotification(message.usedSettings?.draft ? 'Draft 생성 완료' : '영상 생성 완료', {
              body: message.usedSettings?.draft ? '480p Draft가 나왔습니다. 마음에 들면 카드에서 1080p 본편을 만드세요.' : '영상이 성공적으로 생성되었습니다.',
            });
          } else if (status === 'failed' || status === 'expired') {
            console.log(`[Poll] ${taskId} FAILED: ${errorData?.message || errorData}`);
            get().updateMessage(projectId, messageId, {
              content: `Task ${taskId} ${status}.`,
              status: 'failed',
              // 코드도 함께 적는다(26.11.2301~) — 'InputImageSensitiveContentDetected.PrivacyInformation' 처럼 원인은 코드에 있고
              // 메시지만으로는 이미지 · 영상 중 어느 쪽인지 안 보일 때가 있다(lib/translate-error.ts 가 코드로 가른다).
              error: (typeof errorData?.code === 'string' && typeof errorData?.message === 'string' && errorData.code && !errorData.message.includes(errorData.code))
                ? `${errorData.code}: ${errorData.message}` : (errorData?.message || errorData || status),
              endTime: Date.now(),
              // HappyWan 길(server hwNormalize)만 싣는다 — 알리바바는 실패 · 취소를 과금하지 않는다. BytePlus 응답에는 이 칸이 없어 그대로다.
              ...(data.charged === 'none' ? { charged: 'none' as const } : {}),
              ...(data.canceled === 'task' ? { canceled: 'task' as const } : {}),
            });
            showNotification('영상 생성 실패', { body: errorData?.message || '오류가 발생했습니다.' });
          } else {
            // Poll returned a still-in-progress status. Only write when it ACTUALLY
            // changed (e.g. queued→running); a running→running (or queued→queued) write
            // would rebuild the whole projects array + re-serialize the persisted blob
            // every 10s for zero visible change, re-rendering the entire UI. `content`
            // derives purely from status+taskId, so identical status ⇒ identical write.
            const nextStatus = status === 'queued' ? 'queued' : 'running';
            if (message.status !== nextStatus) {
              get().updateMessage(projectId, messageId, {
                content: `Task ${taskId} — ${status}`,
                status: nextStatus,
              });
            }
          }
        } catch (error: any) {
          if (error.name === 'AbortError') console.warn(`[Poll] ${taskId} timed out after 8s — will retry`);
          else console.error(`[Poll] ${taskId} fetch error:`, error.message);
        } finally {
          clearTimeout(timeoutId);
          pollingSet.delete(taskId);
        }
      },
      // BytePlus only allows deleting a task that is still QUEUED. Once it flips to
      // running the DELETE is refused with 409 InvalidAction.RunningTaskDeletion —
      // measured 2026-07-27: a task goes queued→running within seconds, so most
      // cancel clicks land on a running task.
      //
      // We used to ignore the response and mark the message failed regardless. That
      // was actively harmful: BytePlus kept generating and BILLED the tokens, but the
      // message left running/queued so App.tsx stopped polling it — which meant the
      // server's credit-tracker POST (fired from GET /tasks/:id on success) never ran.
      // Result: money spent, nothing in the sheet, and the finished video discarded.
      // At 4k (~196k tokens/sec, ~4x 1080p) that silent leak gets expensive fast.
      //
      // Now: only mark cancelled when the API actually accepted it. On 409 we keep the
      // message polling so it completes normally — the user gets the video they paid
      // for and the tracker records it.
      cancelTask: async (projectId, messageId, taskId) => {
        try {
          const card = get().projects.find(p => p.id === projectId)?.messages.find(m => m.id === messageId);
          const res = await fetch(`${taskApiBase(card?.usedSettings?.model, taskId)}/${taskId}`, { method: 'DELETE' });
          if (!res.ok) {
            let code = '', said = '';
            try { const j = await res.json(); code = j?.error?.code || ''; said = j?.error?.message || ''; } catch { /* body may be empty */ }
            const running = res.status === 409 || code.includes('RunningTaskDeletion');
            // Leave status untouched (still running/queued) so polling continues.
            window.dispatchEvent(new CustomEvent('seedance:cancel-failed', {
              detail: {
                taskId,
                // Atlas Cloud 는 취소 API 가 없다(26.12.9~) · MiniMax 는 생성 중 · 끝난 작업을 취소하지 않는다(26.12.12~) — 서버가 그 까닭을 글로 준다.
                message: (code === 'AtlasNoCancel' || code === 'KlingNoCancel' || code === 'FluxNoCancel' || code === 'MetaNoCancel' || code.startsWith('MiniMax')) && said ? said
                  : running
                  ? '이미 생성이 시작되어 취소할 수 없습니다. 완료될 때까지 진행됩니다 (크레딧은 소모됩니다).'
                  : `취소 실패 (${res.status}). 작업은 계속 진행됩니다.`,
              },
            }));
            return;
          }
          get().updateMessage(projectId, messageId, {
            content: `Task ${taskId} cancelled.`,
            status: 'failed',
            error: '사용자가 작업을 취소했습니다.',
            endTime: Date.now(),
            canceled: 'task', charged: 'none',   // BytePlus 는 대기 중(queued)인 작업만 취소를 받는다 — 무료
          });
        } catch (error: any) {
          // Network failure — we don't know whether it cancelled. Keep polling rather
          // than lying; the next poll reflects the real state.
          console.error('Cancel task error:', error);
          window.dispatchEvent(new CustomEvent('seedance:cancel-failed', {
            detail: { taskId, message: '취소 요청이 실패했습니다. 작업 상태를 계속 확인합니다.' },
          }));
        }
      },
    }),
    {
      name: 'seedance-app-storage',
      storage: idbPersistStorage,
      // elementAssets is deliberately NOT here — it lives in its own IDB key
      // (ELEMENTS_KEY) so ordinary writes don't re-serialize 368MB of base64.
      // NOTE: persist still MERGES a stored `elementAssets` back into state on
      // read, which is exactly how the one-time migration gets its source.
      partialize: (state) => ({
        projects: state.projects,
        // 나눠 보고 있으면 0번 칸의 프로젝트를 적는다 — 칸 사이를 오가면 currentProjectId 가 바뀌는데, 그때마다
        // 기록 전체(수십 MB)를 다시 쓰지 않게. 문자열이라 값이 같으면 setItem 의 '그대로면 안 씀' 이 걸러 낸다.
        // 켜면 0번 칸에 손댄 채로 연다(onRehydrateStorage).
        currentProjectId: state.split ? state.split.slots[0] : state.currentProjectId,
        split: state.split,
        autoDownload: state.autoDownload,
        assetCollections: state.assetCollections,
        projectGroups: state.projectGroups,
        projectCollectionId: state.projectCollectionId,
        // Last known-good tracker list. Tiny (17 rows) next to `projects`, and it is what
        // lets a launch survive a cold/slow/dead Apps Script.
        billingProjects: state.billingProjects,
        // 프로젝트 코드(공동 코드, 26.10.2004~) — 껐다 켜도 그대로(사용자 2026-10-20 "기억한다").
        billingProjectKey: state.billingProjectKey,
        recoveryScanned: state.recoveryScanned,
        deletedProjectIds: state.deletedProjectIds,
        theme: state.theme,
      }),
      onRehydrateStorage: () => {
        return () => {
          // Migrate: fill missing settings fields with defaults + clamp invalid values
          const state = useAppStore.getState();
          // 한 번만: 2.5 는 이제 Draft 가 기본이다(draft 가 비어 있으면 모델 기본값). 그 전 시험 빌드
          // (26.9.2301~2303)는 기본값을 false 로 저장했기 때문에, 그 빌드를 거친 PC 에는 사용자가
          // 고른 적 없는 draft:false 가 모든 프로젝트에 박혀 있다. 그것을 한 번 비워서 새 기본값을
          // 따르게 한다. 시험 빌드를 안 거친 PC 에는 draft:false 가 없으므로 아무 일도 안 한다.
          const DRAFT_DEFAULT_KEY = 'seedance-draft-default-v1';
          let resetStaleDraft = false;
          try { resetStaleDraft = localStorage.getItem(DRAFT_DEFAULT_KEY) !== '1'; } catch { /* 못 읽으면 건드리지 않는다 */ }
          // 프로젝트마다 설정 정리 — 백업에서 되살린 옛 프로젝트에도 같은 함수를 쓴다(patchLoadedProject).
          const patched = state.projects.map(p => patchLoadedProject(p, resetStaleDraft));
          if (resetStaleDraft) { try { localStorage.setItem(DRAFT_DEFAULT_KEY, '1'); } catch { /* 다음 실행에 다시 시도 */ } }
          // Re-apply the saved theme. localStorage is the AUTHORITATIVE live copy — applyTheme
          // writes it synchronously on every change, while this store's copy only reaches
          // IndexedDB after the persist debounce. Reading the store here (which is what this
          // did first) loses a theme change made shortly before a restart AND overwrites the
          // correct localStorage value with the stale one — measured: toggle to dark, restart,
          // back to light. The store copy still earns its place as the fallback: it rides
          // along in the Documents backup, so it is what restores the theme on a fresh
          // machine or after site data is cleared.
          const savedTheme = (() => {
            try { const v = localStorage.getItem(THEME_KEY); return v === 'dark' || v === 'light' ? v as Theme : null; }
            catch { return null; }
          })();
          const theme: Theme = savedTheme ?? useAppStore.getState().theme;
          applyTheme(theme);
          // 저장된 프로젝트 목록은 key·id 가 생기기 전 모양일 수 있다 — 채워 둔다. 첫 목록 수신
          // 때 통째로 바뀌지만, 그 전(트래커가 느린 시동)에도 선택창과 권한 확인이 key 로 돌아야 한다.
          const billingProjects = (state.billingProjects || []).map(p => ({ ...p, id: p.id || '', key: p.key || billingKeyOf(p) }));
          // 작업창 나누기(26.10.2001~) — 저장해 둔 두 칸이 지금도 있는 서로 다른 프로젝트면 그대로, 아니면 한 칸으로.
          // 손대는 칸은 0번이다(paneFocus 는 저장하지 않는다 — partialize 주석).
          const split = sanitizeSplit(state.split, (pid) => patched.some(p => p.id === pid));
          const panes = split ? { split, paneFocus: 0 as PaneSlot, currentProjectId: split.slots[0] } : { split: null, paneFocus: 0 as PaneSlot };
          // 26.10.2001~2003 의 프로젝트마다 코드 → 공동 코드(26.10.2004~, 한 번만). 프로젝트들에 적힌 코드가 모두 같으면 그 코드를
          // 공동 코드로, **서로 다르면 고르지 않고 비운 뒤 알린다**(감사: 0번 칸 것으로 정하면 다른 건의 다음 생성이 알림 없이 그
          // 코드로 과금된다 — 사람이 한 번 고르게 한다). 그다음 프로젝트마다 적힌 것은 지운다(다시 옮기지 않게 · 읽는 곳도 없다).
          let billingProjectKey = state.billingProjectKey || '';
          let projectsOut = patched;
          let billingNote: string | null = null;
          if (patched.some(p => p.billingKey)) {
            if (!billingProjectKey) {
              const distinct = [...new Set(patched.map(p => p.billingKey).filter(Boolean) as string[])];
              if (distinct.length === 1) billingProjectKey = distinct[0];
              else billingNote = `프로젝트 코드가 이제 앱 전체에 하나예요. 프로젝트마다 다른 코드(${distinct.length}개)를 쓰고 있어서 비워 두었어요 — 설정 패널 맨 위 "프로젝트 코드" 에서 지금 쓸 코드를 골라 주세요.`;
            }
            projectsOut = patched.map(p => { if (!p.billingKey) return p; const { billingKey: _old, ...rest } = p; return rest; });
          }
          // 개인판: 저장본이 무엇이든 코드는 개인 한 줄이다(시트가 없으니 바뀔 일도 없다).
          if (PERSONAL) useAppStore.setState({ projects: projectsOut, theme, billingProjects: [{ ...PERSONAL_BILLING }], billingProjectKey: PERSONAL_BILLING.key, billingNote: null, ...panes, _hasHydrated: true });
          else useAppStore.setState({ projects: projectsOut, theme, billingProjects, billingProjectKey, billingNote, ...panes, _hasHydrated: true });
          if (persistTroubleMsg) useAppStore.setState({ persistTrouble: persistTroubleMsg });

          // Element library loads from its own key (and migrates out of the legacy
          // blob on first run). Async, so the UI gates element-dependent surfaces on
          // `_elementsHydrated` — without that gate the @mention list would look empty
          // for a moment after launch and a send in that window could drop references.
          const legacy = useAppStore.getState().elementAssets || [];
          void loadElementAssets(legacy).then(assets => {
            lastElements = assets;             // seed BEFORE the flag so the subscriber
            useAppStore.setState({ elementAssets: assets, _elementsHydrated: true });
            // 옛 어셋의 원본을 파일로 옮긴다(한 번). 첫 화면이 뜬 뒤에 천천히.
            if (assets.some(a => a.images.some(isLegacyImage))) scheduleLibraryMigration(3000);
            // 백업 폴더에 통째로 잃은 옛 기록이 있으면 되살린다(한 번). 그다음 빠진 미리보기·썸네일을
            // 메운다(방금 되살린 것 포함). 첫 화면이 뜬 뒤에.
            setTimeout(() => {
              void runBackupRecovery()
                .catch(err => console.warn('[Recovery] failed:', err))
                .then(() => backfillLibraryImages());
            }, 4000);
          }).catch(err => {
            console.error('[Elements] load failed — keeping legacy copy in memory:', err);
            lastElements = legacy;
            useAppStore.setState({ _elementsHydrated: true });
          });
        };
      },
    }
  )
);

// Persist the element library whenever it actually changes. Covers every mutation
// path at once (addElementAsset / updateElementAsset / deleteElementAsset /
// deleteCollection / 가져오기), because each rebuilds the array. Gated on
// _elementsHydrated so the empty pre-load state can never overwrite stored assets.
// ─── 프로젝트 뒤로/앞으로 — 마우스 MB4/MB5 (26.9.3002~) ─────────────────────────────
// 마지막으로 오간 두 프로젝트 사이만 오간다(프리미어·일러스트의 언두/리두처럼, 와리가리).
//   A → B 로 옮기면 쌍은 [A, B], 지금 B.  뒤로 → A.  A 에서 또 뒤로 → 아무 일 없음.
//   앞으로 → B.  B 에서 또 앞으로 → 아무 일 없음.  몇 번을 오가든 쌍은 마지막 한 번의 이동이다.
// 쌍을 만드는 것은 사용자가 프로젝트를 바꾼 모든 경우(목록 클릭·새 프로젝트·갤러리에서 이동)다.
// 뒤로/앞으로 자체는 쌍을 바꾸지 않고 자리(navAt)만 옮긴다. 켜질 때 되살린 선택, 지운 프로젝트
// 때문에 바뀐 선택은 이동으로 치지 않는다. 저장하지 않는다 — 앱을 새로 켜면 비어 있다.
let navPair: [string, string] | null = null;
let navAt: 0 | 1 = 1;
// 방금 뒤로/앞으로로 간 프로젝트. ChatArea 가 이걸 보고 맨 아래 대신 보던 자리로 스크롤한다.
let navByHistory: { id: string; at: number } | null = null;
let navLastProjectId: string | null = null;
// 그 이동이 일어난 칸(작업창 나누기 26.10.2001~). 한 칸이면 0.
let navSlot: PaneSlot = 0;

export function navigateProjectHistory(dir: -1 | 1): boolean {
  if (!navPair) return false;
  if ((dir === -1 && navAt !== 1) || (dir === 1 && navAt !== 0)) return false;   // 끝이면 아무 일 없음
  const st = useAppStore.getState();
  const target = navPair[dir === -1 ? 0 : 1];
  if (!st.projects.some(p => p.id === target)) return false;                     // 그새 지워졌다
  navAt = dir === -1 ? 0 : 1;
  // 나눠 보는 중이면 그 이동이 일어난 칸에서 되돌린다(navSlot). 옆 버튼을 누르는 순간 포인터 밑의 칸이 손대는 칸이
  // 되는데(Workspace), 그 칸이 아니라 '방금 프로젝트를 바꾼 칸' 이 돌아가야 한다. 그 칸에 아직 그 프로젝트가 떠
  // 있을 때만 — 그새 칸을 닫았거나 바꿨으면 지금 손대는 칸에서(예전 규칙).
  const from = navPair[dir === -1 ? 1 : 0];
  if (st.split && st.split.slots[navSlot] === from && st.paneFocus !== navSlot) st.focusPane(navSlot);
  const now = useAppStore.getState();
  if (target === now.currentProjectId) return false;
  // 나눠 본 다른 칸에 떠 있으면 그 칸으로 손만 옮긴다 — 어느 칸도 프로젝트를 바꾸지 않으니 '보던 자리' 표시가 필요 없다.
  if (!visibleProjectIds(now).includes(target)) navByHistory = { id: target, at: Date.now() };
  now.setCurrentProjectId(target);
  return true;
}

// ChatArea 가 프로젝트를 그린 직후 한 번 묻는다: 이번 전환이 뒤로/앞으로였나.
export function consumeHistoryNav(projectId: string | null): boolean {
  const hit = !!projectId && !!navByHistory && navByHistory.id === projectId && Date.now() - navByHistory.at < 3000;
  navByHistory = null;
  return hit;
}

// ─── 갤러리 '찾기' — 그 컷을 만든 대화의 그 자리로 (26.10.203~) ──────────────────────
// 전체 갤러리의 찾기는 다른 프로젝트로 넘어가야 한다. 넘어가면 ChatArea 가 맨 아래 고정(0.7초)을 거는데,
// 예전 코드는 0.18초 뒤에 메시지로 굴려서 곧바로 바닥으로 끌려 내려갔다 — 찾기가 안 되는 것처럼 보였다.
// 이제 갈 곳을 여기 맡겨 두고, ChatArea 가 그 프로젝트를 그리는 순간 맨 아래 대신 그 메시지로 간다
// (consumeFindRequest). 지금 보고 있는 프로젝트면 이벤트로 바로 알린다.
// 나눠 보는 중이면 그 프로젝트가 떠 있는 칸이 받는다(이벤트의 projectId) — 다른 칸에 떠 있으면 그 칸으로 손을 옮긴다.
let findRequest: { projectId: string; messageId: string; at: number } | null = null;
export function requestFindMessage(projectId: string, messageId: string): void {
  const st = useAppStore.getState();
  if (!st.projects.some(p => p.id === projectId)) return;
  if (visibleProjectIds(st).includes(projectId)) {
    if (st.currentProjectId !== projectId) st.setCurrentProjectId(projectId);   // 다른 칸 → 그 칸으로(프로젝트 전환 없음)
    window.dispatchEvent(new CustomEvent('seedance:find-message', { detail: { messageId, projectId } }));
    return;
  }
  findRequest = { projectId, messageId, at: Date.now() };
  st.setCurrentProjectId(projectId);
}
export function consumeFindRequest(projectId: string | null): string | null {
  const r = findRequest;
  findRequest = null;
  return r && projectId && r.projectId === projectId && Date.now() - r.at < 5000 ? r.messageId : null;
}

useAppStore.subscribe((state, prevState) => {
  const cur = state.currentProjectId;
  if (cur === navLastProjectId) return;
  const prev = navLastProjectId;
  navLastProjectId = cur;
  if (navByHistory && navByHistory.id === cur) return;       // 뒤로/앞으로가 만든 전환 — 쌍은 그대로
  if (!state._hasHydrated || !prev || !cur) return;          // 켜질 때 되살린 선택
  if (!state.projects.some(p => p.id === prev) || !state.projects.some(p => p.id === cur)) return;
  // 나눠 본 두 칸 사이를 오간 것(칸 안을 누름 · 다른 칸에 놓기 · 칸 닫기)은 이동이 아니다 — 바뀌기 전이나 뒤에
  // 둘 다 화면에 있었다.
  const both = (sp: SplitLayout | null) => !!sp && sp.slots.includes(prev) && sp.slots.includes(cur);
  if (both(state.split) || both(prevState.split)) return;
  navPair = [prev, cur];
  navAt = 1;
  navSlot = state.split ? state.paneFocus : 0;
});

// 작업창 나누기 안전망(26.10.2001~). 칸을 바꾸는 길은 split.ts 함수뿐이지만, 백업 되살리기처럼 상태를 통째로 넣는 길이나
// 앞으로 생길 코드가 칸이 없는 프로젝트를 가리키게 하거나 '지금 프로젝트' 와 어긋나게 하면 바로 고친다(repairSplit).
// 한 칸일 때는 첫 줄에서 끝난다.
useAppStore.subscribe((state) => {
  if (!state._hasHydrated || (!state.split && state.paneFocus === 0)) return;
  const exists = (id: string) => state.projects.some(p => p.id === id);
  const pane = paneOf(state);
  if (splitValid(pane, exists)) return;
  const fixed = repairSplit(pane, exists, state.projects[0]?.id ?? null);
  console.warn('[Split] 칸이 어긋나 고쳤어요', { before: pane, after: fixed });
  useAppStore.setState(fixed);
});

useAppStore.subscribe((state) => {
  if (!state._elementsHydrated) return;
  if (state.elementAssets === lastElements) return;
  lastElements = state.elementAssets;
  scheduleElementsSave(state.elementAssets);
  // 공유 팩 가져오기처럼 원본 base64 를 들고 들어온 어셋이 있으면 파일로 옮긴다.
  if (state.elementAssets.some(a => a.images.some(isLegacyImage))) scheduleLibraryMigration();
});

// 켤 때 '진행 중' 인데 taskId 가 없는 카드 = 결과를 받을 주인이 없다. 진행 상황은 이 화면의 메모리(요청을 기다리는 fetch)에만 있어서 앱이나
// 화면이 다시 뜨면 사라지는데, 폴링은 taskId 가 있는 카드만 본다(App.tsx) — Omni(요청 하나로 끝까지 기다림) 생성 중이거나, 시댄스가 태스크 id 를
// 받기 전에 꺼지면 영원히 '생성 중' 이었다. 취소도 못 하고 커넥터의 동시 한도 자리도 계속 차지했다(26.11.601, MCP 감사).
function closeOrphanCards(messages: ChatMessage[]): ChatMessage[] {
  const orphan = (m: ChatMessage) => (m.status === 'running' || m.status === 'queued') && !m.taskId;
  if (!messages?.some(orphan)) return messages;
  const now = Date.now();
  const error = '앱이 꺼지거나 화면이 다시 뜨는 사이에 끊겨 결과를 받지 못했습니다.\n요청이 이미 나갔다면 과금됐을 수 있어요 — 다시 만들기 전에 필요한지 확인해 주세요.';
  // 자동 인증을 기다리던 카드(bpFix, 26.11.24~)는 막힌 요청만 나갔다(생성 전 거절 · 과금 없음) — 그렇게 말한다. 인증은 라이브러리에서 이어진다.
  const fixError = '자동 인증을 기다리는 사이 앱이 꺼져 다시 보내지 못했어요(막힌 요청은 과금이 없어요).\n재생성(✦)을 누르면 인증된 사진으로 다시 보내요.';
  const busyError = (m: ChatMessage) => `${modelProvider(m.usedSettings?.model || '') === 'bfl' ? 'FLUX 동시 작업에 자리가 나길' : modelProvider(m.usedSettings?.model || '') === 'meta' ? '메타의 분당 요청 한도가 풀리길' : 'BytePlus 대기열에 자리가 나길'} 기다리는 사이 앱이 꺼져 보내지 못했어요(거절된 요청은 과금이 없어요).\n재생성(✦)을 누르면 다시 보내요.`;
  const waited = (m: ChatMessage) => !!m.bpFix && !m.bpFix.sending;   // 다시 보내던 중이었으면 받아졌는지 모른다
  return messages.map(m => orphan(m) ? { ...m, status: 'failed' as const, content: '생성 실패', error: waited(m) ? (m.bpFix!.kind === 'busy' ? busyError(m) : fixError) : error, endTime: now, bpFix: undefined, charged: waited(m) ? 'none' as const : 'unknown' as const } : m);
}

// ─── 켜질 때 프로젝트 설정 정리 (hydration 과 백업 되살리기가 같이 쓴다) ──────────────
function patchLoadedProject(p: Project, resetStaleDraft: boolean): Project {
  const validModelIds = MODELS.map(m => m.id);
  const s = { ...defaultSettings, ...p.settings };
  // Retired ids → their replacement, BEFORE anything reads the model. This has
  // to run first: the unknown-model fallback further down would send a demo
  // project to 2.0, and the duration/resolution clamps just below would then
  // trim settings that were perfectly valid for it (30s → 15s, 30 → 9 images).
  s.model = resolveModelId(s.model);
  // Clamp duration to the provider's range: Omni 3–10, Seedance 4–15.
  // -1 = Auto (Seedance only; model picks the length — valid, don't clamp).
  // Range is per-model now; for 2.0/Omni modelDurationRange returns exactly the
  // numbers that were hardcoded here, so their stored settings are untouched.
  // ★ Like the resolution clamp, this must stay STRUCTURAL — a saved 30s on 2.5
  // has to survive a restart even before any capability/permission is known.
  if (s.duration !== -1) {
    const [lo, hi] = modelDurationRange(s.model);
    s.duration = Math.max(lo, Math.min(hi, s.duration));
  }
  // Unknown/legacy model → flagship default
  if (!validModelIds.includes(s.model)) s.model = defaultSettings.model;
  // A format this model doesn't offer is dropped rather than carried — same rule
  // as the resolution clamp right below, and it keeps the send path honest.
  if (s.output_format && !modelOutputFormats(s.model).includes(s.output_format)) delete s.output_format;
  // Clamp resolution to what THIS model supports (Fast/Mini: no 1080p) — 720p 가 없는 모델(MiniMax · MAGI-2)은 그 모델 기본값으로(fallbackResolution)
  if (!modelResolutions(s.model).includes(s.resolution)) s.resolution = fallbackResolution(s.model);
  // HDR 은 그 모델 · 해상도에서 고를 수 있을 때만 남긴다(26.12.18~ HappyWan Prime 4K 만 — modelHdrAt). 해상도를 맞춘 뒤에 본다.
  // 예전엔 4K 가 아니어도 그 모델이면 뒀다 — 이제 4K 를 떠나면 지운다(패널 해상도 칸 · settingsForModel 과 같은 규칙).
  if (s.dynamic_range && !modelHdrAt(s.model, s.resolution)) delete s.dynamic_range;
  // 4K 전용 비율(DCI)도 같은 규칙 — 그 모델 · 모드 · 해상도가 못 받으면 16:9.
  if (typeof s.ratio === 'string' && !ratioFitsAt(s.model, s.mode, s.resolution, s.ratio)) s.ratio = '16:9';
  // Same rule for the Omni task. A project saved on 1.1 with 'extend' that is then
  // switched to the Flash preview has a task the preview never offered, and the API
  // would NOT reject it (it validates the schema, not the model) — it would just
  // generate something the user didn't ask for. Structural, like the two above.
  s.omniTask = resolveOmniTask(s.model, s.omniTask);
  // Draft 도 같은 규칙. 초안을 모르는 모델에 남은 값은 비운다(= 모델 기본값을 따름).
  if (s.draft !== undefined && !modelSupportsDraft(s.model)) delete s.draft;
  if (resetStaleDraft && s.draft === false) delete s.draft;
  // Clear in-progress draft prompts on app restart (session-only persistence)
  return { ...p, settings: s, draftPrompt: '', messages: dropSameApiPrompt(closeOrphanCards(p.messages)) };
}

// 보낸 문장이 보이는 프롬프트와 똑같은 카드의 apiPrompt 를 뺀다(26.11.1802~). 2026-11-18 실측 1,019장 · 9.7MB 가 그냥 사본이었다.
// 다를 때(@멘션 → [Image N] · <IMAGE_REF_N>)만 남아 '실제로 보낸 문장' 에 보인다. 새 카드는 send-request 가 처음부터 안 넣는다.
// 바뀐 카드만 새 객체 — 첫 저장이 그 카드들만 한 번 고쳐 쓴다.
function dropSameApiPrompt(messages: ChatMessage[]): ChatMessage[] {
  const same = (m: ChatMessage) => typeof m?.apiPrompt === 'string' && m.apiPrompt === m.promptText;
  if (!messages?.some(same)) return messages;
  return messages.map(m => { if (!same(m)) return m; const { apiPrompt: _same, ...rest } = m; return rest; });
}

// ─── 백업에서 프로젝트·어셋 되살리기 (26.10.201~) ──────────────────────────────────
// 백업 폴더의 옛 파일(7월 이전 합본 · AUTOPREV · PREV) 가운데 지금 기록과 프로젝트가 '하나도' 겹치지 않는
// 것 = 통째로 잃은 기록이다(2026-10-01 팀원 PC: 7/30 합본에 17개). 그런 파일이 있으면 그 프로젝트를
// '되살린 프로젝트 (M/D 백업)' 그룹으로, 지금 없는 어셋을 원래 컬렉션째로 붙인다. 지금 기록은 하나도
// 바꾸지 않는다. 일부라도 겹치는 파일은 지금 기록의 과거일 뿐이라 건드리지 않는다(없는 건 지운 것).
// 한 번 본 파일은 기억한다(recoveryScanned) — 큰 파일을 실행마다 다시 훑지 않게. 사용자가 이 PC 에서
// 지운 프로젝트(deletedProjectIds)는 '있는 것'으로 친다 — 되살린 걸 지우거나 일부러 다 지운 뒤, 같은 기록이
// 이름만 바뀐 백업(legacy·AUTOPREV)으로 다시 보여도 살아나지 않게.
// 판정·추출은 서버가 바이트로 한다(server.ts recovery-scan / recovery-import).
let recoveryRan = false;
async function runBackupRecovery(): Promise<void> {
  if (recoveryRan || persistBlocked) return;
  const st0 = useAppStore.getState();
  if (!st0._hasHydrated || !st0._elementsHydrated) return;
  recoveryRan = true;
  const post = async (url: string, body: any) => {
    const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return r.json();
  };
  let scan: any;
  try {
    scan = await post('/api/backup/recovery-scan', {
      have: [...st0.projects.map(p => p.id), ...(st0.deletedProjectIds || [])],
      skip: st0.recoveryScanned || [], includeCurrent: restoreSkippedThisLaunch,
    });
  } catch { return; }
  const files: any[] = Array.isArray(scan?.files) ? scan.files.filter((f: any) => !f.error) : [];
  if (!files.length) return;
  const remember = () => useAppStore.setState(s => ({
    recoveryScanned: [...new Set([...(s.recoveryScanned || []), ...files.map(f => String(f.sig))])].slice(-100),
  }));
  const pick = files.filter(f => f.projects > 0 && f.overlap === 0).sort((a, b) => b.mtime - a.mtime)[0];
  if (!pick) { remember(); return; }
  let got: any;
  try {
    const cur = useAppStore.getState();
    got = await post('/api/backup/recovery-import', {
      sig: pick.sig, haveElements: cur.elementAssets.map(e => e.id), haveCollections: cur.assetCollections.map(c => c.id),
    });
  } catch { return; }                      // 기억하지 않는다 — 다음 실행에 다시
  if (!got?.ok) return;
  const s = useAppStore.getState();
  const haveP = new Set([...s.projects.map(p => p.id), ...(s.deletedProjectIds || [])]);
  const projects = (Array.isArray(got.projects) ? got.projects : []).filter((p: any) => p?.id && !haveP.has(p.id)) as Project[];
  if (!projects.length) { remember(); return; }
  const d = new Date(got.mtime || pick.mtime);
  const label = `${d.getMonth() + 1}/${d.getDate()}`;
  const groupId = s.createProjectGroup(`되살린 프로젝트 (${label} 백업)`);
  const elements: ElementAsset[] = Array.isArray(got.elements) ? got.elements : [];
  useAppStore.setState(st => {
    const haveE = new Set(st.elementAssets.map(e => e.id));
    const haveC = new Set(st.assetCollections.map(c => c.id));
    return {
      projects: [...st.projects, ...projects.filter(p => !st.projects.some(q => q.id === p.id)).map(p => ({ ...patchLoadedProject(p, false), groupId }))],
      assetCollections: [...st.assetCollections, ...(Array.isArray(got.collections) ? got.collections : []).filter((c: any) => c?.id && !haveC.has(c.id))],
      elementAssets: [...st.elementAssets, ...elements.filter(e => e?.id && !haveE.has(e.id))],
      // 그 프로젝트들이 쓰던 어셋 컬렉션 연결도 되살린다(지금 연결이 있으면 지금 것이 이긴다).
      projectCollectionId: { ...(got.bindings || {}), ...st.projectCollectionId },
    };
  });
  remember();
  console.log(`[Recovery] ${got.name}: 프로젝트 ${projects.length}개 · 어셋 ${elements.length}개 되살림`);
  window.dispatchEvent(new CustomEvent('seedance:toast', { detail: {
    msg: `${label} 백업에서 프로젝트 ${projects.length}개${elements.length ? `와 어셋 ${elements.length}개` : ''}를 되살렸어요 — 사이드바 '되살린 프로젝트 (${label} 백업)'`,
    ok: true,
  } }));
}

// ─── 빠진 미리보기·썸네일 메우기 (26.10.201~) ────────────────────────────────────
// 켜질 때마다 한 번: 원본은 있는데 화면용 JPG 미리보기가 없는 이미지, 썸네일이 없거나 원본이
// 들어앉은(THUMB_SANE_MAX 초과) 이미지를 찾아 뒤에서 하나씩 만든다. 방금 되살린 어셋, 옮기기 도중에
// 앱을 끈 경우, 만들기가 한 번 실패한 경우가 모두 이 한 곳에서 다음 실행에 스스로 메워진다.
// 미리보기가 없어도 화면은 원본으로 보이지만(서버가 대신 준다) 그만큼 메모리를 먹는다 — 3001 이 막은 그것.
let libBackfillRan = false;
async function backfillLibraryImages(): Promise<void> {
  if (libBackfillRan || persistBlocked) return;
  libBackfillRan = true;
  // 옮기기와 겹치면 큰 원본 디코딩이 두 배가 된다 — 끝나길 잠깐 기다린다(옮긴 것은 옮기기가 직접 만든다).
  for (let i = 0; i < 60 && libMigrating; i++) await new Promise(r => setTimeout(r, 2000));
  const imgs = useAppStore.getState().elementAssets
    .flatMap(e => e.images.filter(im => im.libId).map(im => ({ eid: e.id, im })));
  if (!imgs.length) return;
  let missing = new Set<string>();
  try {
    const r = await fetch('/api/library/missing-previews', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids: [...new Set(imgs.map(x => x.im.libId!))] }),
    });
    const j = await r.json();
    if (Array.isArray(j?.missing)) missing = new Set(j.missing.map(String));
  } catch { /* 물어보지 못하면 썸네일만 */ }
  const thumbBad = (t?: string) => !t || t.length > THUMB_SANE_MAX;
  const todo = imgs.filter(x => missing.has(x.im.libId!) || thumbBad(x.im.thumbnailUrl));
  if (!todo.length) return;
  let previews = 0, thumbs = 0, failed = 0;
  for (const { eid, im } of todo) {
    const libId = im.libId!;
    try {
      const res = await fetch(`/api/library/${libId}`);
      if (!res.ok) { failed++; continue; }              // 원본이 어디에도 없다 — 메울 수 없다
      const blob = await res.blob();
      if (missing.has(libId)) {
        const pv = await makeJpegPreview(blob);
        const put = await fetch(`/api/library/${libId}/preview`, { method: 'PUT', headers: { 'Content-Type': 'image/jpeg' }, body: pv });
        if (put.ok) { missing.delete(libId); previews++; } else failed++;   // 같은 그림이 여러 어셋에 있어도 한 번
      }
      if (thumbBad(im.thumbnailUrl)) {
        const thumb = await createThumbnail(new File([blob], im.file_name || 'image', { type: blob.type }), 256);
        if (thumb) {
          thumbs++;
          useAppStore.setState(st => ({
            elementAssets: st.elementAssets.map(x => x.id !== eid ? x
              : { ...x, images: x.images.map(y => y.id === im.id ? { ...y, thumbnailUrl: thumb } : y) }),
          }));
        }
      }
    } catch (err) { failed++; console.warn(`[Library] ${libId} 미리보기·썸네일 만들기 실패:`, err); }
  }
  console.log(`[Library] 빠진 미리보기 ${previews}개 · 썸네일 ${thumbs}개 채움${failed ? ` (실패 ${failed} — 다음 실행에 다시)` : ''}`);
}

// ─── 기록 속 그림은 한 번만 (26.10.202~) ──────────────────────────────────────────
// 메시지마다 썸네일을 base64 로 통째로 들고 있었다 — 프롬프트의 @멘션 칩 하나하나(같은 어셋을 17번
// 부르면 17장, 그 프롬프트로 4개를 뽑으면 또 4배), 카드의 레퍼런스 줄, 첨부 썸네일. 2026-10-02 실측:
// 작업 기록 133.8MB 중 106MB 가 그림인데 서로 다른 그림은 263장(1.1MB)뿐이었다. 9월 속도(월 53MB)면
// 9일 뒤 백업 자동 복원 상한(150MB)을 넘고, 저장할 때마다 그 전체를 다시 쓴다.
// 이제 그림은 서버 라이브러리 폴더에 파일로 한 번만 둔다(이름 = 내용 md5 — 같은 그림은 저절로 하나,
// 한 픽셀만 달라도 다른 파일). 메시지에는 주소(/api/library/<id>)만 남고, 화면은 주소를 그대로 그린다.
// 새 메시지는 보낸 직후에, 옛 메시지는 켜질 때 한 번. 서버가 같은 크기로 받았다고 확인한 그림만 바꾼다
// (3001 원본 옮기기와 같은 규칙) — 실패한 것은 그대로 두고 다음에 다시. 그새 바뀐 메시지는 건드리지
// 않고 다음 차례에 한다. 파일은 라이브러리 원본처럼 백업 폴더 element-library/ 로도 복사된다.
// ★ 한 방향: 이 버전 전 앱은 주소로 바뀐 칩 아이콘을 못 그린다(기록 자체는 그대로).
// 보통 그림 형식만 — 서버가 머리 바이트로 형식을 알아보는 것들. SVG 같은 것은 그대로 둔다(형식을 못
// 알아보면 확장자가 틀린 파일이 되어 화면에 안 나온다).
const DATA_IMG_RE = /data:image\/(?:png|jpe?g|webp|gif|bmp);base64,[A-Za-z0-9+/=]+/g;
const isDataImg = (s: unknown): s is string => typeof s === 'string' && /^data:image\/(?:png|jpe?g|webp|gif|bmp);base64,/.test(s);
const imgUrlCache = new Map<string, string>();     // data URL → '/api/library/<id>' (이번 실행 동안)
const cleanMessages = new WeakSet<object>();        // 박힌 그림이 없는 메시지(객체 — 바뀌면 새 객체다)
let compacting = false;
let compactAgain = false;
let compactTimer: ReturnType<typeof setTimeout> | null = null;

function scheduleCompaction(delay = 4000) {
  if (compactTimer) clearTimeout(compactTimer);
  compactTimer = setTimeout(() => { compactTimer = null; void compactMessageImages(); }, delay);
}

function messageDataImages(m: any): string[] {
  const out: string[] = [];
  if (typeof m?.promptHtml === 'string' && m.promptHtml.includes('data:image/')) out.push(...(m.promptHtml.match(DATA_IMG_RE) || []));
  for (const ei of m?.usedElementImages || []) if (isDataImg(ei?.url)) out.push(ei.url);
  for (const a of m?.usedAssets || []) { if (isDataImg(a?.url)) out.push(a.url); if (isDataImg(a?.thumbnailUrl)) out.push(a.thumbnailUrl); }
  return out;
}

// 저장된 그림만 주소로 바꾼 새 메시지. 바꿀 게 없으면 같은 객체를 돌려준다.
function rewriteMessageImages(m: any): any {
  const sub = (s: string) => imgUrlCache.get(s) ?? s;
  const next: any = { ...m };
  let changed = false;
  if (typeof m.promptHtml === 'string' && m.promptHtml.includes('data:image/')) {
    const h = m.promptHtml.replace(DATA_IMG_RE, sub);
    if (h !== m.promptHtml) { next.promptHtml = h; changed = true; }
  }
  if (Array.isArray(m.usedElementImages)) {
    const arr = m.usedElementImages.map((ei: any) => isDataImg(ei?.url) && imgUrlCache.has(ei.url) ? { ...ei, url: sub(ei.url) } : ei);
    if (arr.some((x: any, i: number) => x !== m.usedElementImages[i])) { next.usedElementImages = arr; changed = true; }
  }
  if (Array.isArray(m.usedAssets)) {
    const arr = m.usedAssets.map((a: any) => {
      const u = isDataImg(a?.url) && imgUrlCache.has(a.url);
      const t = isDataImg(a?.thumbnailUrl) && imgUrlCache.has(a.thumbnailUrl);
      return u || t ? { ...a, ...(u ? { url: sub(a.url) } : {}), ...(t ? { thumbnailUrl: sub(a.thumbnailUrl) } : {}) } : a;
    });
    if (arr.some((x: any, i: number) => x !== m.usedAssets[i])) { next.usedAssets = arr; changed = true; }
  }
  return changed ? next : m;
}

async function storeMessageImage(dataUrl: string): Promise<string> {
  const blob = await (await fetch(dataUrl)).blob();
  const res = await fetch('/api/library', {
    method: 'POST',
    headers: { 'Content-Type': blob.type || 'application/octet-stream', 'X-Filename': encodeURIComponent('thumb' + extForMime(blob.type)) },
    body: blob,
  });
  const j = await res.json().catch(() => null);
  if (!res.ok || !j?.ok || !j.libId) throw new Error(j?.error || `그림 저장 실패 (${res.status})`);
  if (j.bytes !== blob.size) throw new Error(`그림 저장 확인 실패 (보낸 ${blob.size}B, 저장 ${j.bytes}B)`);
  return `/api/library/${j.libId}`;
}

async function compactMessageImages(): Promise<void> {
  if (persistBlocked) return;
  if (!useAppStore.getState()._hasHydrated) return;
  if (compacting) { compactAgain = true; return; }
  compacting = true;
  let stored = 0, failed = 0, rewritten = 0;
  try {
    do {
      compactAgain = false;
      // 1) 아직 그림이 박힌 메시지와 처음 보는 그림을 모은다. 프로젝트마다 한 번 숨을 돌린다 — 켜질 때
      //    첫 회는 기록 전체(100MB+)를 훑는다.
      const seen = new Map<string, any>();
      const fresh = new Set<string>();
      for (const p of useAppStore.getState().projects) {
        for (const m of p.messages) {
          if (cleanMessages.has(m)) continue;
          const imgs = messageDataImages(m);
          if (!imgs.length) { cleanMessages.add(m); continue; }
          seen.set(m.id, m);
          for (const d of imgs) if (!imgUrlCache.has(d)) fresh.add(d);
        }
        await new Promise(r => setTimeout(r, 0));
      }
      if (!seen.size) break;
      // 2) 처음 보는 그림만 파일로.
      let failedNow = 0;
      for (const d of fresh) {
        try { imgUrlCache.set(d, await storeMessageImage(d)); stored++; }
        catch (e) { failedNow++; console.warn('[Compact] 그림 저장 실패 — 그대로 두고 다음에 다시:', e); }
      }
      failed += failedNow;
      // 3) 주소로 바꾼 메시지를, 그새 바뀌지 않은 것만 갈아 끼운다.
      const next = new Map<string, any>();
      for (const [id, m] of seen) { const n = rewriteMessageImages(m); if (n !== m) next.set(id, n); }
      if (next.size) {
        useAppStore.setState(s => ({
          projects: s.projects.map(p => {
            let hit = false;
            const messages = p.messages.map(m => {
              const n = next.get(m.id);
              if (!n || seen.get(m.id) !== m) return m;      // 그새 바뀌었다 — 다음 차례에
              hit = true; rewritten++;
              if (!messageDataImages(n).length) cleanMessages.add(n);
              return n;
            });
            return hit ? { ...p, messages } : p;
          }),
        }));
      }
      if (failedNow) break;                                  // 실패가 있으면 이번엔 여기까지(다음 예약 때)
    } while (compactAgain);
  } finally {
    compacting = false;
  }
  if (stored || rewritten || failed) {
    console.log(`[Compact] 기록 속 그림 ${stored}장을 파일로, 메시지 ${rewritten}개를 주소로 바꿈${failed ? ` (실패 ${failed} — 다음에 다시)` : ''}`);
    // 새 파일을 바로 백업 폴더에도 — 다음 백업 주기까지 한 곳에만 있지 않게.
    const ids = [...new Set([...imgUrlCache.values()].map(u => u.slice('/api/library/'.length)))];
    if (ids.length) void syncLibraryBackup(ids);
  }
}

// 백업 폴더에 있어야 할 기록 속 그림 파일(id). 메시지 객체마다 한 번만 훑는다.
const LIB_REF_RE = /\/api\/library\/([0-9a-f]{12}\.[a-z0-9]{2,5})/g;
const msgLibRefs = new WeakMap<object, string[]>();
function messageLibraryIds(projects: Project[]): string[] {
  const ids = new Set<string>();
  for (const p of projects) for (const m of p.messages as any[]) {
    let r = msgLibRefs.get(m);
    if (!r) {
      const found: string[] = [];
      const scan = (s: unknown) => { if (typeof s === 'string' && s.includes('/api/library/')) for (const x of s.matchAll(LIB_REF_RE)) found.push(x[1]); };
      scan(m.promptHtml);
      for (const ei of m.usedElementImages || []) scan(ei?.url);
      for (const a of m.usedAssets || []) { scan(a?.url); scan(a?.thumbnailUrl); }
      msgLibRefs.set(m, found);
      r = found;
    }
    for (const id of r) ids.add(id);
  }
  return [...ids];
}

// 기록이 바뀔 때마다(새 메시지 · 되살린 프로젝트 · 가져오기) 조금 뒤에 한 번. 깨끗한 메시지는 건너뛰므로 싸다.
let lastProjectsForCompact: unknown = null;
useAppStore.subscribe((state) => {
  if (!state._elementsHydrated || state.projects === lastProjectsForCompact) return;
  lastProjectsForCompact = state.projects;
  scheduleCompaction();
});
