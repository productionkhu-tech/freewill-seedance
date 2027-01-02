// ─── 보내기 — 화면의 전송 버튼과 에이전트 작업함이 같이 쓴다 (26.10.2002~ ChatArea 에서 떼어 냄) ─────────────────────
// 예전에는 보내기(handleSend)가 '열린 프로젝트의 작성 칸' 을 읽었다. 그래서 에이전트는 작성 칸을 빌려 쓰고(설정 · 레퍼런스 ·
// 프롬프트를 덮어썼다 되돌림) 프로젝트를 열어야만 보낼 수 있었다 — 사용자 화면이 바뀌고, 입력 중이면 기다렸다.
// 이제 보내기는 '값' 만 받는다: 어느 프로젝트에(projectId) · 무슨 글(promptHtml) · 어떤 설정 · 어떤 레퍼런스. 화면은 그 프로젝트의
// 지금 값을 넘기고, 에이전트는 메모리에서 합친 값을 넘긴다 — 같은 함수라 검사 · 권한 · 시트 보고 · NCP 보관 · 폴링이 똑같다.
// ★ 이 함수는 프로젝트의 작성 칸 · 설정 · 레퍼런스에 쓰지 않는다(화면이 부탁한 4K 되쓰기만 예외). 카드는 그 프로젝트에 붙는다.
// ★ 과금(프로젝트 코드)은 처음에 한 번 읽고, 요청을 띄우기 직전에 다시 확인한다 — 그 사이 프로젝트가 지워졌거나 코드가
//   바뀌었으면 보내지 않는다(recheckBeforePost). 확인과 요청 사이에는 await 가 없다.
import { PERSONAL } from './edition';
import { personalR2Ready, R2_NEEDED_MSG, refreshPersonalKeyStatus } from './personal-keys';
import { byteplusErrorText } from './translate-error';
import { isAssetUri, assetLabel } from './byteplus-asset';
import { bpScopeQuick, assetUrlFor, hasActiveBp, certifiedAssetUrl, certifiedAnywhere, knownBpScope, panelBpState, bpEntryOf, isPhotoOf, checkSamePhoto, registerElement, kickBpPoll } from './bp-assets';
import { isLineFull, joinLine } from './busy-line';
import { atlasPayload, atlasSpacedTags } from './atlas';
import { mmPayload } from './minimax';
import { hwPromptText } from './prompt-tags';
import { klPayload, klSoonText } from './kling';
import { flPayload } from './flux';
import { mtPayload } from './meta';
import { certifyPhoto, certifyVideo, videoAssetUrl, videoKnown, forgetVideoAsset } from './bp-certify';
import {
  useAppStore, Asset, AssetRole, ElementImage, GenerationSettings, applyAssetUpdate,
  clampResolution, allowedResolutions, isFourKAllowed, modelImageMax, modelVideoMax, modelAudioMax, modelRefVideoSec, modelRefAudioSec, modelRefVideoMaxPx,
  modelAllowsAudioOnly, resolveOutputFormat, refTaskTypeFor, applyTaskConstraints, isModelAllowed, MODELS, modelProvider, ratioFitsAt, RATIO_4K_WHY,
  resolveOmniTask, modelResolutions, modelHasFirstLastFrame, modelExtendMaxSrcSec, modelExtendMaxOutSec, refVideoMinSecFor,
  modeRefCaps, omniTaskRefCaps, OMNI_VIDEO_MAX_MB, OUTPUT_COUNT_MAX, projectBilling, billingOf, boundCollectionOf,
  taskApiBase, flushPersist, modelRefTaskType, modelMediaShape,
  sendRoute, modelOnRoute, routeBlockReason, modelModes, modeRouteReason, type SendRoute, modelRefTotalFor, modelRefSumSec,
} from '../store';
import { modelAudioAlways, modelDurationRange, modelExtendAddRange, modelFirstLastMaxSec, omniRefVideoMax, modelEditMaxSrcSec, modelHdrAt, modelComingSoon, refFit } from '../store';
import {
  validateImageFile, validateImageDimensions, validateVideoFile, validateAudioFile, getMediaDurationSec, totalDurationError,
  createThumbnail, createVideoThumbnail, reuploadFromCache, reuploadFromPath, getFilePath, cacheFile, dataUrlToFile,
  readCacheAsDataUrl, SourceChangedError,
} from './utils';

type ElementAssetT = ReturnType<typeof useAppStore.getState>['elementAssets'][number];

export type SendInput = {
  projectId: string;
  promptHtml: string;               // 알약이 든 작성 칸 HTML(화면) 또는 agentPromptHtml 이 만든 것(에이전트)
  settings: GenerationSettings;
  assets: Asset[];
  writeBack4k?: boolean;            // 화면의 보내기만 — 4K 권한이 풀려 낮춰 보낼 때 프로젝트 설정에도 되쓴다
  expectBillingKey?: string;        // 에이전트 — 가져갈 때 본 프로젝트 코드(key). 다르면 보내지 않는다
  strictResolution?: boolean;       // 에이전트 — 해상도를 낮춰 보내지 않고 거절한다(시킨 값과 다른 결과가 조용히 나가고 과금되지 않게, 26.11.601~)
};
export type SendIO = {
  warn: (msg: string) => void;
  busy?: (on: boolean) => void;     // 화면의 작성 칸 잠금(isGenerating). 에이전트는 없음 — 사용자 보내기와 서로 막지 않는다
  sent?: () => void;                // 카드를 붙인 뒤(화면은 맨 아래로 내린다)
};

// 요청을 띄우기 직전 확인 — 빈 문자열이면 보내도 된다. 업로드(기다림) 사이에 바뀔 수 있는 것을 다시 본다:
// 프로젝트가 아직 있나 · 코드가 그대로인가 · 그 코드에 이 모델 · 4K 권한이 아직 있나(60초 확인이 권한을 바꿀 수 있다 —
// 26.10.2004 감사: 4K 권한은 업로드 전에 한 번만 읽어서, 그 사이 풀리면 4K 로 과금될 수 있었다).
function recheckBeforePost(projectId: string, billingKey: string, model: string, resolution?: string, route?: SendRoute): string {
  const st = useAppStore.getState();
  // 개인판 보내는 길(26.12.9~) — 업로드 사이에 '내 키' 에서 길을 바꿨으면 보내지 않는다(요청 모양 · 키가 길마다 다르다).
  if (route && sendRoute() !== route) return `보내는 사이 보내는 길이 바뀌어(${sendRoute() === 'atlas' ? 'Atlas Cloud' : '원천 API'}) 보내지 않았습니다.\n다시 보내 주세요.`;
  if (route === 'atlas' && !st.atlasOn) return '보내는 사이 Atlas Cloud 키가 빠져 보내지 않았습니다(설정 › 내 키).';
  if (!st.projects.some(p => p.id === projectId)) return '보내는 사이 프로젝트가 지워져 보내지 않았습니다.';
  const now = projectBilling(st, projectId);
  if (!now || now.key !== billingKey) {
    return `보내는 사이 프로젝트 코드가 바뀌어 보내지 않았습니다(지금 ${now ? `"${now.project}"` : '고르지 않음 — 종료됐을 수 있어요'}).\n코드를 확인한 뒤 다시 보내 주세요.`;
  }
  const bo = billingOf(st, projectId);
  if (route !== 'atlas' && modelProvider(model) === 'alibaba' && !st.happywanOn) return PERSONAL ? '보내는 사이 HappyWan 키가 빠져 보내지 않았습니다(설정 › 내 키).' : '보내는 사이 이 팀의 HappyWan 키를 확인하지 못해 보내지 않았습니다(키가 빠졌거나 아직 확인 전).';
  if (route !== 'atlas' && modelProvider(model) === 'minimax' && !st.minimaxOn) return PERSONAL ? '보내는 사이 MiniMax 키가 빠져 보내지 않았습니다(설정 › 내 키).' : '보내는 사이 이 팀의 MiniMax 키를 확인하지 못해 보내지 않았습니다(키가 빠졌거나 아직 확인 전).';
  if (route !== 'atlas' && modelComingSoon(model)) return klSoonText(model);
  if (route !== 'atlas' && modelProvider(model) === 'kling' && !st.klingOn) return PERSONAL ? '보내는 사이 Kling 키가 빠져 보내지 않았습니다(설정 › 내 키).' : '보내는 사이 이 팀의 Kling 키를 확인하지 못해 보내지 않았습니다(키가 빠졌거나 아직 확인 전).';
  if (route !== 'atlas' && modelProvider(model) === 'bfl' && !st.bflOn) return PERSONAL ? '보내는 사이 FLUX 키가 빠져 보내지 않았습니다(설정 › 내 키).' : '보내는 사이 이 팀의 FLUX 키를 확인하지 못해 보내지 않았습니다(키가 빠졌거나 아직 확인 전).';
  if (route !== 'atlas' && modelProvider(model) === 'meta' && !st.metaOn) return PERSONAL ? '보내는 사이 Meta 키가 빠져 보내지 않았습니다(설정 › 내 키).' : '보내는 사이 이 팀의 Meta 키를 확인하지 못해 보내지 않았습니다(키가 빠졌거나 아직 확인 전).';
  if (!isModelAllowed(model, bo)) {
    return `보내는 사이 프로젝트 코드 "${now.project}" 의 ${MODELS.find(m => m.id === model)?.name || '이 모델'} 권한이 풀려 보내지 않았습니다.`;
  }
  // 4K 권한은 BytePlus 크레딧 규칙이다 — Omni 는 묻지 않는다(allowedResolutions 한 곳이 안다). 여기서만 따로 봐서, 권한 없는 코드의 Omni 4K 가
  // 사람 · 에이전트 모두 "권한이 풀려" 로 실패했다(26.11.601, MCP 감사).
  if (resolution === '4k' && !allowedResolutions(model, isFourKAllowed(bo)).includes('4k')) return `보내는 사이 4K 권한이 풀려 보내지 않았습니다.\n해상도를 낮춰 다시 보내 주세요.`;
  return '';
}

/** 대기열을 기다리다 취소한 카드의 글 — 취소 단추(ChatArea) · 줄(waitTurn)이 같은 글을 쓴다. */
export const WAIT_CANCELED_TEXT = '대기열을 기다리다 취소했어요 — 보내지 않았어요(거절된 요청은 과금이 없어요).';

export function getAssetNames(assets: Asset[]) {
  const counts = { image_url: 0, video_url: 0, audio_url: 0 };
  return assets.map(asset => {
    if (asset.role === 'first_frame') return { ...asset, name: 'Start Frame' };
    if (asset.role === 'last_frame') return { ...asset, name: 'End Frame' };

    counts[asset.type]++;
    const prefix = asset.type === 'image_url' ? 'Image' : asset.type === 'video_url' ? 'Video' : 'Audio';
    return { ...asset, name: `${prefix} ${counts[asset.type]}` };
  });
}

// Resolve one element-library image to a fresh R2 URL for the API payload — always the
// ORIGINAL bytes, never the JPG preview. 26.9.3001~ the original is a file in the server
// library (libId) and the server uploads that file untouched. Older assets may still carry
// a media-cache id, or the base64 original itself while it is being moved to disk — both
// still work. Same R2 path panel assets use, so element images reach the API identically.
async function resolveElementImageUrl(img: ElementImage, hours?: 24): Promise<string> {
  for (const id of [img.libId, img.cacheId]) {
    if (!id) continue;
    try { return await reuploadFromCache(id, hours); } catch { /* next source */ }
  }
  if (img.url && img.url.startsWith('data:')) {
    const file = await dataUrlToFile(img.url, img.file_name || 'element.png');
    const cacheId = await cacheFile(file);
    return await reuploadFromCache(cacheId, hours);
  }
  throw new Error('원본 이미지를 찾을 수 없습니다');
}

// Block-level tags that occupy their own line when the prompt HTML is serialized.
// contentEditable writes <div> per line; pasted rich text can add <p>/<li>/headings.
const BLOCK_TAGS = new Set(['DIV', 'P', 'LI', 'UL', 'OL', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6',
  'BLOCKQUOTE', 'PRE', 'SECTION', 'ARTICLE', 'TABLE', 'TR', 'TBODY', 'FIGURE', 'DL', 'DT', 'DD',
  'MAIN', 'HEADER', 'FOOTER', 'NAV', 'ASIDE']);

// elementTagMap (send only): element-pill id → "[Image N]" reference marker.
// When given, element mentions become the BytePlus positional marker so the
// model binds the name to its reference image (same as panel [Image N]). When
// omitted (display / draft / copy), they resolve to the bare asset name so the
// prompt reads naturally ("김현우가 걷는다").
export const getPlainText = (html: string, elementTagMap?: Map<string, string>, mentionTagMap?: Map<string, string>) => {
  const temp = document.createElement('div');
  temp.innerHTML = html;
  temp.querySelectorAll('.mention-pill').forEach(pill => {
    // Panel-asset mention. mentionTagMap (Omni only) rebinds it to <IMAGE_REF_N>; without
    // it (Seedance / display) it stays the [Image N] positional marker.
    const id = pill.getAttribute('data-asset-id');
    const tag = id ? mentionTagMap?.get(id) : undefined;
    pill.replaceWith(tag != null ? tag : `[${pill.getAttribute('data-name')}]`);
  });
  temp.querySelectorAll('.element-pill').forEach(pill => {
    const id = pill.getAttribute('data-element-id');
    const tag = id ? elementTagMap?.get(id) : undefined;
    pill.replaceWith(tag != null ? tag : (pill.getAttribute('data-name') || ''));
  });
  // Serialize by walking the DOM — deliberately NOT innerText. innerText emitted one
  // newline for the block boundary AND another for the placeholder <br> Chromium puts
  // inside an empty <div>, so every intentional blank line came back doubled (a 3300-char
  // prompt copied out as ~3800, and the model was fed the doubled version too). Walking
  // gives exactly one line per block, so blank lines survive as the user wrote them —
  // one stays one, three stay three. No layout needed either (no body append/reflow).
  const lines: string[] = [''];
  const walk = (parent: Node) => {
    parent.childNodes.forEach(node => {
      if (node.nodeType === Node.TEXT_NODE) {
        const data = node.nodeValue || '';
        // Whitespace-only text containing a newline is markup indentation from pasted
        // HTML, never user content — our editor stores blank lines as empty blocks.
        if (/^\s*$/.test(data) && /[\n\r]/.test(data)) return;
        lines[lines.length - 1] += data;
        return;
      }
      if (node.nodeType !== Node.ELEMENT_NODE) return;
      const el = node as HTMLElement;
      if (el.tagName === 'BR') {
        // A <br> with no next sibling is Chromium's filler for an empty/last line; the
        // block boundary already accounts for it. Only a real mid-block break adds one.
        if (el.nextSibling) lines.push('');
        return;
      }
      if (BLOCK_TAGS.has(el.tagName)) {
        if (lines[lines.length - 1] !== '') lines.push('');
        walk(el);
        lines.push('');
        return;
      }
      walk(el);
    });
  };
  walk(temp);
  // NBSP → plain space: contentEditable stores runs of spaces as alternating
  // "&nbsp; &nbsp; ", so this restores the exact spacing the user typed (and keeps
  // platforms that choke on U+00A0 happy). Trailing blank lines are structural.
  return lines.join('\n').replace(/\n+$/, '').replace(/\u00A0/g, ' ');
};

export const OMNI_TASK_LABELS: Record<string, string> = {
  text_to_video: 'Text→Video', image_to_video: 'Image→Video',
  reference_to_video: 'Reference→Video', edit: 'Edit Video', extend: 'Extend Video',
};

// ─── 레퍼런스 받는 곳 — 프로젝트(오른쪽 레퍼런스 칸) 또는 메모리(에이전트) ───
// attachFilesTo 는 붙일 때의 검사(형식 · 크기 · 길이 · 개수 · 모드)를 한 곳에서 한다. 드래그 · 붙여넣기는 프로젝트에,
// 에이전트는 메모리에 붙인다 — 에이전트가 사용자의 레퍼런스 칸을 건드리지 않게. 모델 · 모드는 파일마다 받는 곳에서 새로 읽는다.
export type AssetSink = {
  settings: () => GenerationSettings | undefined;
  assets: () => Asset[];
  add: (a: Omit<Asset, 'id'>) => void;
  replace: (id: string, updates: Partial<Omit<Asset, 'id'>>) => void;
};
export const projectAssetSink = (projectId: string): AssetSink => ({
  settings: () => useAppStore.getState().projects.find(p => p.id === projectId)?.settings,
  assets: () => useAppStore.getState().projects.find(p => p.id === projectId)?.assets || [],
  add: (a) => useAppStore.getState().addAsset(projectId, a),
  replace: (id, updates) => useAppStore.getState().replaceAsset(projectId, id, updates),
});
export function memoryAssetSink(settings: GenerationSettings): AssetSink & { list: Asset[] } {
  const list: Asset[] = [];
  return {
    list,
    settings: () => settings,
    assets: () => list,
    add: (a) => { list.push({ ...a, id: crypto.randomUUID() }); },
    replace: (id, updates) => { const i = list.findIndex(x => x.id === id); if (i >= 0) list[i] = applyAssetUpdate(list[i], updates); },
  };
}

// BytePlus 에셋(asset://) 하나를 받는 곳에 붙인다(26.11.2301~, lib/byteplus-asset.ts). 파일이 아니라 내려받지도 · 캐시하지도 않고 주소
// 그대로 — 검사는 모드의 칸 수와 역할(첫 · 끝 프레임)만. 형식 · 길이 · 크기는 BytePlus 가 본다(등록할 때 이미 걸렀다).
// 설정 패널 'URL / Asset ID로 추가'(SettingsPanel handleAddAssetId)와 같은 규칙. 붙였으면 null, 못 붙였으면 이유.
export function attachAssetRefTo(sink: AssetSink, url: string, type: 'image_url' | 'video_url' | 'audio_url'): string | null {
  const cur = sink.settings();
  if (!cur) return '프로젝트가 사라졌습니다';
  if (!isAssetUri(url)) return `BytePlus 에셋 주소가 아닙니다: ${url}`;
  const label = assetLabel(url);
  if (modelProvider(cur.model) === 'gemini') return `${label}: 옴니(구글)는 BytePlus 에셋을 받지 않습니다`;
  if (cur.mode === 'text_to_video') return `${label}: Text to Video 는 레퍼런스를 쓰지 않습니다`;
  const assets = sink.assets();
  const caps = modeRefCaps(cur.model, cur.mode);
  const cap = type === 'image_url' ? caps.image : type === 'video_url' ? caps.video : caps.audio;
  const kind = type === 'image_url' ? '이미지' : type === 'video_url' ? '영상' : '오디오';
  if (assets.some(a => a.type === type && a.url === url)) return `${label}: 이미 넣은 레퍼런스입니다`;
  if (assets.filter(a => a.type === type).length >= cap) return `${label}: 이 모드에서는 ${kind}를 ${cap}개까지 넣을 수 있습니다`;
  let role: AssetRole = type === 'image_url' ? 'reference_image' : type === 'video_url' ? 'reference_video' : 'reference_audio';
  if (cur.mode === 'image_to_video_first' || cur.mode === 'image_to_video_first_last') {
    if (!assets.some(a => a.role === 'first_frame')) role = 'first_frame';
    else if (cur.mode === 'image_to_video_first_last' && !assets.some(a => a.role === 'last_frame')) role = 'last_frame';
    else return `${label}: 프레임 자리가 이미 찼습니다`;
  }
  sink.add({ type, url, role, file_name: label });
  return null;
}

// 붙이지 못한 파일과 이유를 돌려준다 — 알리는 건 부르는 쪽이다.
// src: 파일 객체만으로는 원본 경로를 알 수 없을 때(경로에서 읽어 만든 File) 그 경로와 이미 캐시해 둔 id.
export async function attachFilesTo(sink: AssetSink, allFiles: File[], src?: (f: File) => { path?: string; cacheId?: string } | undefined): Promise<string[]> {
  const rejected: string[] = [];
  for (const file of allFiles) {
    const cur = sink.settings();
    if (!cur) { rejected.push(`${file.name}: 프로젝트가 사라졌습니다`); continue; }
    const assets = sink.assets();
    const model = cur.model;
    const mode = cur.mode;
    const given = src?.(file);
    const pathOf = (f: File) => getFilePath(f) || given?.path || '';
    const cacheOf = (f: File) => (given?.cacheId ? Promise.resolve(given.cacheId) : cacheFile(f));

    // ── Gemini Omni: route drops by the selected Video task (bypasses Seedance mode rules) ──
    if (modelProvider(model) === 'gemini') {
      const task = resolveOmniTask(cur.model, cur.omniTask);
      const isImg = file.type.startsWith('image/') || /\.(png|jpe?g|webp|heic|heif)$/i.test(file.name);
      const isVid = file.type.startsWith('video/') || /\.(mp4|mov|m4v|webm|mpe?g|wmv|3gpp?|flv)$/i.test(file.name);
      if (task === 'text_to_video') { rejected.push(`${file.name}: Text to Video는 에셋을 사용하지 않습니다.`); continue; }
      // Extend takes the same single source clip as Edit — one branch, so the two can
      // never drift apart on size caps, replace-vs-add, or thumbnailing.
      if (task === 'edit' || task === 'extend') {
        if (!isVid) { rejected.push(`${file.name}: ${task === 'extend' ? 'Extend' : 'Edit'} Video는 영상만 받습니다.`); continue; }
        const sizeMB = file.size / (1024 * 1024);
        if (sizeMB > OMNI_VIDEO_MAX_MB) { rejected.push(`${file.name}: 비디오 크기 초과 ${sizeMB.toFixed(1)}MB (Omni 최대 ${OMNI_VIDEO_MAX_MB}MB)`); continue; }
        // Measure and STORE the length. This path used to skip it entirely, which meant a
        // dropped clip carried no durationSec — so the panel's extend arithmetic and the
        // send-time 30s guard both silently did nothing for anything dropped rather than
        // picked through the panel. Rejecting here matches how every other cap in this
        // app behaves (size, count): refuse at attach, with the reason.
        const dropDur = await getMediaDurationSec(file as File, 'video');
        const dropCap = modelExtendMaxSrcSec(model);
        if (task === 'extend' && dropCap !== undefined && typeof dropDur === 'number' && dropDur > dropCap) {
          rejected.push(`${(file as File).name}: ${dropDur.toFixed(1)}초 — 이어붙일 원본은 ${dropCap}초까지입니다`); continue;
        }
        const existing = assets.find(a => a.type === 'video_url');
        try {
          const thumbnailUrl = await createVideoThumbnail(file).catch(() => '');
          const originalPath = pathOf(file);
          const cacheId = await cacheOf(file);
          const durPatch = dropDur != null ? { durationSec: dropDur } : {};
          if (existing) sink.replace(existing.id, { url: '', file_name: file.name, cacheId, thumbnailUrl, ...durPatch, ...(originalPath ? { originalPath } : {}) });
          else sink.add({ type: 'video_url', url: '', role: 'reference_video', file_name: file.name, cacheId, thumbnailUrl, ...durPatch, ...(originalPath ? { originalPath } : {}) });
        } catch (e: any) { rejected.push(`${file.name}: 캐싱 실패 — ${e.message}`); }
        continue;
      }
      // reference_to_video also accepts video references — 3 verified working 2026-08-28
      // (it was capped at 1 here from an older doc line saying multiple were unsupported,
      // which left the panel showing "비디오 1/3" while a drop was refused at the 2nd file).
      if (task === 'reference_to_video' && isVid) {
        // Count LIVE, not from the `assets` snapshot taken before this loop: dropping
        // three clips at once would otherwise see zero for all three and add them all.
        const vidNow = sink.assets().filter(a => a.type === 'video_url').length;
        const vidCapDrop = omniTaskRefCaps(model, task).video;
        if (vidNow >= vidCapDrop) { rejected.push(`${file.name}: 참조 영상은 ${vidCapDrop}개까지입니다`); continue; }
        const sizeMB = file.size / (1024 * 1024);
        if (sizeMB > OMNI_VIDEO_MAX_MB) { rejected.push(`${file.name}: 비디오 크기 초과 ${sizeMB.toFixed(1)}MB (Omni 최대 ${OMNI_VIDEO_MAX_MB}MB)`); continue; }
        try {
          const thumbnailUrl = await createVideoThumbnail(file).catch(() => '');
          const originalPath = pathOf(file);
          const cacheId = await cacheOf(file);
          sink.add({ type: 'video_url', url: '', role: 'reference_video', file_name: file.name, cacheId, thumbnailUrl, ...(originalPath ? { originalPath } : {}) });
        } catch (e: any) { rejected.push(`${file.name}: 캐싱 실패 — ${e.message}`); }
        continue;
      }
      // image tasks: image_to_video (start/end frames) | reference_to_video (≤10 image refs)
      if (!isImg) { rejected.push(`${file.name}: 이 태스크는 이미지만 받습니다. (영상 편집은 Edit Video 태스크)`); continue; }
      const sizeErr = validateImageFile(file);
      if (sizeErr) { rejected.push(`${file.name}: ${sizeErr}`); continue; }
      let role: any = 'reference_image';
      if (task === 'image_to_video') {
        if (!assets.some(a => a.role === 'first_frame')) role = 'first_frame';
        else if (!assets.some(a => a.role === 'last_frame')) role = 'last_frame';
        else { rejected.push(`${file.name}: Image to Video는 시작·끝 프레임 2장까지입니다.`); continue; }
      } else {
        // modelImageMax, not a literal — same reason the reference-video cap moved to
        // modelVideoMax: the panel and this handler each held their own copy and drifted
        // (panel said "비디오 1/3" while a drop was refused at the 2nd file).
        const imgCapDrop = omniTaskRefCaps(model, task).image;
        if (assets.filter(a => a.type === 'image_url').length >= imgCapDrop) {
          rejected.push(`${file.name}: 이미지 한도 ${imgCapDrop}장 초과`); continue;
        }
      }
      try {
        const thumbnailUrl = await createThumbnail(file);
        const originalPath = pathOf(file);
        const cacheId = await cacheOf(file);
        sink.add({ type: 'image_url', url: '', role, file_name: file.name, cacheId, thumbnailUrl, ...(originalPath ? { originalPath } : {}) });
      } catch (e: any) { rejected.push(`${file.name}: 처리 실패 — ${e.message || ''}`); }
      continue;
    }

    if (file.type.startsWith('image/')) {
      const imgCount = assets.filter(a => a.type === 'image_url').length;
      const maxImg = modeRefCaps(model, mode).image;   // store.ts — 에이전트 설명서도 같은 수를 읽는다
      if (mode === 'extend_video' && maxImg === 0) { rejected.push(`${file.name}: 이 모델의 extend_video 모드는 이미지를 받지 않습니다.`); continue; }
      if (imgCount >= maxImg) { rejected.push(`${file.name}: 이미지 한도 ${maxImg}개 초과`); continue; }
      let role: any = 'reference_image';
      if (mode === 'image_to_video_first') role = 'first_frame';
      else if (mode === 'image_to_video_first_last') role = assets.some(a => a.role === 'first_frame') ? 'last_frame' : 'first_frame';
      const sizeErr = validateImageFile(file, modelMediaShape(model));
      if (sizeErr) { rejected.push(`${file.name}: ${sizeErr}`); continue; }
      try {
        const dimErr = await validateImageDimensions(file, modelMediaShape(model));
        if (dimErr) { rejected.push(`${file.name}: ${dimErr}`); continue; }
        const thumbnailUrl = await createThumbnail(file);
        const originalPath = pathOf(file);
        // Attach → media-cache only. R2 upload happens at send time so
        // every R2 object is born with a task to be tied to.
        const cacheId = await cacheOf(file);
        sink.add({ type: 'image_url', url: '', role, file_name: file.name, cacheId, thumbnailUrl, ...(originalPath ? { originalPath } : {}) });
      } catch (e: any) { rejected.push(`${file.name}: 처리 실패 — ${e.message || ''}`); }

    } else if (file.type.startsWith('video/') || /\.(mp4|mov|m4v|webm)$/i.test(file.name)) {
      // Trust the extension regardless of MIME. Chromium reports .mov as '',
      // 'video/quicktime', or even the non-standard 'video/mov' depending on
      // build/OS — checking only video/* MIME drops valid files. The
      // <video> metadata decode in validateVideoFile is the real gatekeeper.
      if (mode === 'image_to_video_first' || mode === 'image_to_video_first_last') {
        rejected.push(`${file.name}: 이 모드는 이미지만 받습니다.`); continue;
      }
      const existingVideos = assets.filter(a => a.type === 'video_url');
      const vidCount = existingVideos.length;
      const maxVid = modeRefCaps(model, mode).video;
      // edit_video with a 1-video cap (2.0 계열). When the user drops a new video while one
      // is already attached, treat it as a replace (preserve asset id so any
      // "@[Video 1]" mention keeps pointing to the same slot) rather than
      // rejecting with the over-limit alert. 여러 개 받는 모델(2.5)은 더한다.
      const shouldReplace = mode === 'edit_video' && maxVid === 1 && vidCount >= 1;
      if (!shouldReplace && vidCount >= maxVid) {
        rejected.push(`${file.name}: 비디오 한도 ${maxVid}개 초과`); continue;
      }
      const vidErr = await validateVideoFile(file, modelRefVideoSec(model), refVideoMinSecFor(model, mode), modelRefVideoMaxPx(model), modelMediaShape(model));
      if (vidErr) { rejected.push(`${file.name}: ${vidErr}`); continue; }
      const vidDuration = await getMediaDurationSec(file, 'video');
      // Combined cap: all reference videos in one request ≤ 15s total.
      // When replacing, the outgoing video's duration doesn't count.
      const vidOthers = shouldReplace ? assets.filter(a => a.id !== existingVideos[0].id) : assets;
      const vidTotErr = totalDurationError(vidOthers, 'video_url', vidDuration, modelRefSumSec(model, 'video_url'));
      if (vidTotErr) { rejected.push(`${file.name}: ${vidTotErr}`); continue; }
      try {
        const thumbnailUrl = await createVideoThumbnail(file).catch(() => '');
        const originalPath = pathOf(file);
        // Attach → media-cache only (R2 upload deferred to send time)
        const cacheId = await cacheOf(file);
        if (shouldReplace) {
          const existing = existingVideos[0];
          sink.replace(existing.id, {
            url: '', file_name: file.name, cacheId, thumbnailUrl,
            durationSec: vidDuration ?? undefined,
            ...(originalPath ? { originalPath } : {}),
          });
        } else {
          sink.add({ type: 'video_url', url: '', role: 'reference_video', file_name: file.name, cacheId, thumbnailUrl, ...(vidDuration != null ? { durationSec: vidDuration } : {}), ...(originalPath ? { originalPath } : {}) });
        }
      } catch (e: any) { rejected.push(`${file.name}: 캐싱 실패 — ${e.message}`); }

    } else if (file.type.startsWith('audio/') || /\.(wav|mp3|mpeg|mpga)$/i.test(file.name)) {
      // 받는 모드 · 수는 modeRefCaps 한 곳(레퍼런스 · 편집, 2.5 는 연장도 — 26.10.2802~).
      const maxAud = modeRefCaps(model, mode).audio;
      if (maxAud === 0) {
        rejected.push(`${file.name}: 이 모드에서는 오디오를 사용할 수 없습니다.`); continue;
      }
      const audCount = assets.filter(a => a.type === 'audio_url').length;
      if (audCount >= maxAud) { rejected.push(`${file.name}: 오디오 한도 ${maxAud}개 초과`); continue; }
      const audErr = await validateAudioFile(file, modelRefAudioSec(model));
      if (audErr) { rejected.push(`${file.name}: ${audErr}`); continue; }
      const audDuration = await getMediaDurationSec(file, 'audio');
      // Combined cap: all reference audio in one request ≤ the model's limit
      // (2.0 15.2s / 2.5 30.2s). Was defaulting to 15 for every model.
      const audTotErr = totalDurationError(assets, 'audio_url', audDuration, modelRefSumSec(model, 'audio_url'));
      if (audTotErr) { rejected.push(`${file.name}: ${audTotErr}`); continue; }
      try {
        const originalPath = pathOf(file);
        // Attach → media-cache only (R2 upload deferred to send time)
        const cacheId = await cacheOf(file);
        sink.add({ type: 'audio_url', url: '', role: 'reference_audio', file_name: file.name, cacheId, ...(audDuration != null ? { durationSec: audDuration } : {}), ...(originalPath ? { originalPath } : {}) });
      } catch (e: any) { rejected.push(`${file.name}: 캐싱 실패 — ${e.message}`); }
    } else {
      rejected.push(`${file.name}: 지원하지 않는 파일 형식 (${file.type || '알 수 없음'})`);
    }
  }
  return rejected;
}

/* ─── HappyWan 요청 몸통 (26.12.08~) ───
 * 문서(happywan-video-generation-api-reference, 12/8 읽음)의 모양:
 *   { model, input: { prompt, media: [{ type, url }] }, parameters: { reference_task_type, resolution, ratio, duration, audio, return_last_frame, output_format, watermark } }
 *   media.type = first_frame · last_frame · reference_image · reference_video · reference_audio. 프레임과 reference_* 는 섞지 못한다.
 *   프롬프트는 레퍼런스를 'Image 1' · 'Video 1' · 'Audio 1' 로 부른다(대괄호 · @ 없음). 종류마다 media 순서대로 센다 — 앱의 [Image N] 과 같은 번호다
 *   (패널 순서대로 content 를 만들고, @이름 사진은 그 뒤에 붙인다).
 *   글 → 영상 · 첫(끝) 프레임은 reference_task_type 이 auto 여야 한다. 편집 = ratio adaptive · duration -1(applyTaskConstraints 가 이미 맞춤).
 * content 는 위에서 만든 BytePlus 모양 목록(0번은 글)이다 — 같은 목록에서 바꾸므로 순서 · 번호가 어긋나지 않는다. 키 · 계정 값은 여기 없다(서버가 붙인다). */
function hwPayload(cs: GenerationSettings, content: any[], outFmt: string | undefined, bill: { project: string; id: string }): any {
  const frameMode = cs.mode === 'image_to_video_first' || cs.mode === 'image_to_video_first_last';
  const media = content.slice(1).map((c: any, i: number) => {
    const kind = c.type === 'image_url' ? 'image' : c.type === 'video_url' ? 'video' : 'audio';
    let type = `reference_${kind}`;
    if (frameMode && kind === 'image') {
      // 첫 프레임 모드는 role 을 싣지 않는다(위 content) — 사진 하나가 곧 첫 프레임. 첫+끝은 칸의 역할을 따른다(Start → End 로 줄 세운 뒤).
      type = c.role === 'last_frame' ? 'last_frame' : c.role === 'first_frame' || cs.mode === 'image_to_video_first' || i === 0 ? 'first_frame' : 'last_frame';
    }
    return { type, url: c[c.type]?.url };
  });
  const text = hwPromptText(content[0]?.text);
  // 모드를 못 박는다 — 단, 요청이 뒷받침할 때만(refTaskTypeFor 와 같은 규칙: 편집 · 연장은 영상이, 레퍼런스는 레퍼런스가 실려야). 아니면 auto.
  const want = modelRefTaskType(cs.model, cs.mode);
  const types = media.map(m => m.type);
  const task = want === 'reference' ? (types.some(t => t.startsWith('reference_')) ? 'reference' : 'auto')
    : want === 'edit' || want === 'extend' ? (types.includes('reference_video') ? want : 'auto') : 'auto';
  const parameters: any = {
    reference_task_type: task,
    resolution: String(cs.resolution || '720p').toUpperCase(),
    ratio: cs.ratio, duration: cs.duration,
    audio: !!cs.generate_audio,
    watermark: false,
  };
  if (cs.return_last_frame) parameters.return_last_frame = true;
  if (outFmt) parameters.output_format = outFmt;
  // 4K(happywan-prime 만, 26.12.18~ 문서 12/17): mp4 만 — 보내기 앞에서 맞췄지만 몸통이 문서를 어기지 않게 여기서 한 번 더(서버도 본다).
  // HDR 은 4K 에서 고른 때만 싣는다 — SDR 은 API 기본이라 칸을 안 실어 4K SDR 요청도 문서 예시와 같은 모양이다.
  if (parameters.resolution === '4K') {
    parameters.output_format = 'mp4';
    if (modelHdrAt(cs.model, cs.resolution) && cs.dynamic_range === 'hdr') parameters.dynamic_range = 'hdr';
  }
  return {
    model: cs.model,
    input: { prompt: text, ...(media.length ? { media } : {}) },
    parameters,
    // 앱 칸 — 서버가 떼어 과금 확인 · 시트 보고에 쓴다(BytePlus 길과 같음).
    project: bill.project, project_id: bill.id,
  };
}

/* ─── Send ─── */
// ★ 개인판은 보내기 앞부분에서 서버에 '보내는 길' 을 다시 묻는다(await) · 레퍼런스가 있으면 R2 를 확인한다(await). 화면의 두 번 누름 막기
//   (ChatArea sendLock · sendingNow)는 io.busy(true) 를 부를 때에야 잡히므로, 그 사이에 Enter · 클릭이 한 번 더 오면 둘 다 지나가 두 번 과금될 수
//   있었다(12/9 검수). 그래서 개인판은 들어오자마자 잠금을 잡고, 끝나면(보냈든 · 경고로 멈췄든) 푼다. 잠금은 겹쳐 잡아도 하나다(held).
//   회사판은 io.busy(true) 앞에 await 가 없어 예전 그대로 둔다.
export async function sendRequest(input: SendInput, io: SendIO): Promise<string[] | undefined> {
  if (!PERSONAL) return sendRequestInner(input, io);
  io.busy?.(true);
  try { return await sendRequestInner(input, io); } finally { io.busy?.(false); }
}
// 보내기 = 검사(prepareSend) → 보내기(executeSend). 둘로 나눈 것은 두 모델 같이 보내기(sendDual, 26.12.18~) 때문이다 —
// 두 모델의 검사를 다 지난 뒤에만 어느 쪽이든 올리고 · 카드를 붙이고 · 보낸다. 한 모델 보내기는 예전과 같은 순서 · 같은 요청 · 같은 경고다.
async function sendRequestInner(input: SendInput, io: SendIO): Promise<string[] | undefined> {
  const p = await prepareSend(input, io);
  if (!p) return;
  if (p.kind === 'omni') return await p.run;
  return await executeSend(p, io);
}

type Bill = NonNullable<ReturnType<typeof projectBilling>>;
type Project = ReturnType<typeof useAppStore.getState>['projects'][number];
// 검사를 지난 요청 — executeSend 가 이것만 보고 보낸다(설정 · 레퍼런스는 이미 맞춘 보내는 사본).
type PreparedSend = {
  kind: 'send';
  input: SendInput; project: Project; bill: Bill; route: SendRoute;
  isAtlas: boolean; isHw: boolean; isMm: boolean; isKl: boolean; isFl: boolean; isMt: boolean; offBp: boolean;
  settings: GenerationSettings;            // 받은 설정(개수는 여기서 읽는다 — 예전과 같이)
  currentSettings: GenerationSettings;     // 보내는 설정(작업 규칙 · 해상도 · 형식을 맞춘 사본)
  currentAssets: Asset[];                  // 보내는 레퍼런스(프레임은 Start → End 로 줄 세운 사본)
  mentionedElements: ElementAssetT[];
  plainText: string; promptHtml: string;
  writeBack?: string;                      // 둘 같이 보내기만 — 4K 를 낮춘 값(두 검사가 다 지나간 뒤 sendDual 이 되쓴다)
};

// 개인판 — 보낼 때마다 서버에 '보내는 길' · 키를 다시 묻는다(아래 prepareSend 주석). 못 물어보면 알리고 false.
async function syncPersonalRoute(warn: (msg: string) => void): Promise<boolean> {
  const ks = await refreshPersonalKeyStatus();
  if (!ks || ks.pending) { warn('저장된 키 · 보내는 길을 아직 읽지 못했어요. 잠시 뒤 다시 보내 주세요.'); return false; }
  useAppStore.getState().setPersonalRoute(ks.route === 'atlas' ? 'atlas' : 'direct', !!ks.atlas?.set);
  useAppStore.getState().setHappywanOn(!!ks.happywan?.set);
  useAppStore.getState().setMinimaxOn(!!ks.minimax?.set);
  useAppStore.getState().setByteplusOn(!!ks.byteplus?.set);
  useAppStore.getState().setKlingOn(!!ks.kling?.set);
  return true;
}

// 검사 — 처음부터 에셋 ID 막기까지. 막히면 알리고 undefined(그때는 올리기 · 카드 · 요청이 없다). 옴니는 { kind: 'omni', run: sendOmni(…) }.
// 지나가면 잠금(io.busy(true))을 예전 자리에서 잡고 돌려준다 — 회사판은 누른 실행 안에서 잠근다(앞에 await 가 없다).
// dual(sendDual): 개인판 길 묻기 · R2 확인은 sendDual 이 한 번만 하고, 4K 되쓰기는 writeBack 에 담아 돌려준다(io 에 busy 가 없다).
async function prepareSend(input: SendInput, io: SendIO, dual = false): Promise<PreparedSend | { kind: 'omni'; run?: Promise<string[] | undefined> } | undefined> {
  const { warn } = io;
  // 프로젝트는 스토어에서 새로 읽는다(이름 · 코드 · 아직 있는지). 보낼 설정 · 레퍼런스 · 프롬프트는 input 의 것 —
  // 화면은 그 프로젝트의 지금 값을, 에이전트는 메모리에서 합친 값을 준다. 이 함수는 어느 쪽도 프로젝트에 쓰지 않는다
  // (4K 되쓰기만 화면이 writeBack4k 로 부탁할 때).
  const project = useAppStore.getState().projects.find(p => p.id === input.projectId);
  if (!project) return;
  const settings = input.settings;
  const assets = input.assets;

  // ─── Project gate (strict) — applies to ALL providers, Gemini Omni included ───
  // A project MUST be selected to generate — no exceptions, even if the list is
  // empty / offline (no project → no send). Every send path (Enter / 전송 버튼 /
  // 재생성) funnels through here. Read FRESH from the store (never a stale closure)
  // → a just-picked code is always honored. 코드는 앱 전체에 하나(공동 코드, 26.10.2004~) — projectBilling 이 정책을 안다.
  // 선택은 key 로 들고 있다 — 이름·id 는 지금 목록에서 찾는다(이름이 바뀌었으면 새 이름).
  const bill = projectBilling(useAppStore.getState(), project.id);
  if (!bill) {
    warn(useAppStore.getState().billingProjectKey
      ? '골라 둔 프로젝트 코드를 목록에서 찾을 수 없습니다(종료됐을 수 있어요).\n코드를 다시 골라 주세요.'
      : '프로젝트 코드를 먼저 골라 주세요.\n(설정 패널 맨 위 "프로젝트 코드")');
    return;
  }
  // 에이전트: 가져갈 때 본 코드와 지금 코드가 같아야 한다 — 그 사이 사람이 바꿨으면 보내지 않는다(과금은 사람이 정한다).
  if (input.expectBillingKey !== undefined && bill.key !== input.expectBillingKey) {
    warn(`프로젝트 코드가 바뀌어(지금 "${bill.project}") 보내지 않았습니다.\n확인한 뒤 다시 보내 주세요.`);
    return;
  }
  // ★ Model grant (tracker sheet column G → allow25). Blocks rather than downgrading:
  // clamping 4k→1080p is a graceful loss of a knob, but silently swapping 2.5 for 2.0
  // would hand back a different model's output under the user's own settings. And the
  // stored settings.model is left ALONE — permission can be false before the tracker list
  // lands or while a project has no code yet, so rewriting it here would knock a saved 2.5
  // project back to 2.0. Same rule as the 4k hydration clamp in §5-2.
  // 개인판 보내는 길(26.12.9~) — 원천 API / Atlas Cloud. 이 함수 안에서는 처음 읽은 길로 끝까지 간다(보내기 직전에 다시 확인).
  // 길의 원본은 서버 '내 키' 파일이다 — 켤 때 상태를 못 받았으면 화면 값이 '원천' 으로 남아 Atlas 를 고른 사람의 요청이 원천(본인 BytePlus)으로
  // 나갈 수 있다(12/9 검수). 그래서 보낼 때마다 서버에 다시 묻고 그 값으로 간다. 못 물어보면 보내지 않는다. 둘 같이 보내기는 sendDual 이 한 번만 묻는다.
  if (PERSONAL && !dual && !(await syncPersonalRoute(warn))) return;
  const route = sendRoute();
  const isAtlas = route === 'atlas';
  if (!modelOnRoute(settings.model)) {
    const label = MODELS.find(m => m.id === settings.model)?.name || '이 모델';
    warn(isAtlas
      ? `${label} 은(는) Atlas Cloud 로 보낼 수 없어요(${routeBlockReason(settings.model)}).\n설정 › 내 키 에서 보내는 길을 '원천 API' 로 바꾸거나 다른 모델을 골라 주세요.`
      : `${label} 은(는) Atlas Cloud 로만 보낼 수 있어요.\n설정 › 내 키 에서 보내는 길을 'Atlas Cloud' 로 바꿔 주세요.`);
    return;
  }
  if (isAtlas && !useAppStore.getState().atlasOn) {
    warn('Atlas Cloud 키가 없어요 — 설정 › 내 키 에서 본인 Atlas Cloud API 키를 넣어 주세요.\n(보내는 길을 원천 API 로 바꾸면 본인 BytePlus · 알리바바 키로 보낼 수 있어요.)');
    return;
  }
  if (!modelModes(settings.model).includes(settings.mode)) {
    warn(modeRouteReason(settings.model, settings.mode) || `${MODELS.find(m => m.id === settings.model)?.name || '이 모델'} 에는 이 모드가 없어요 — Generation Mode 를 다시 골라 주세요.`);
    return;
  }
  // 개인판 시댄스(BytePlus) 키(12/20) — 아래 HappyWan · MiniMax 와 같이 이유를 따로 말한다. 두 모델 같이 보내기도 이 검사를 둘 다 지나야 나간다.
  if (PERSONAL && !isAtlas && modelProvider(settings.model) === 'byteplus' && !useAppStore.getState().byteplusOn) {
    warn('BytePlus 키가 없어요 — 설정 › 내 키 에서 본인 BytePlus API 키를 넣어 주세요.\n(다른 모델로 바꾸면 바로 생성할 수 있습니다.)');
    return;
  }
  // HappyWan 은 팀 키가 있어야 한다(isModelAllowed 가 막는다) — 프로젝트 코드 권한 문제로 읽히지 않게 이유를 따로 말한다.
  if (!isAtlas && modelProvider(settings.model) === 'alibaba' && !useAppStore.getState().happywanOn) {
    warn(PERSONAL
      ? 'HappyWan 키가 없어요 — 설정 › 내 키 에서 본인 알리바바 Model Studio 키와 워크스페이스 주소를 넣어 주세요.\n(다른 모델로 바꾸면 바로 생성할 수 있습니다.)'
      : '이 팀에는 HappyWan 키가 없거나 아직 확인되지 않았어요 — 관리자에게 알려 주세요.\n(다른 모델로 바꾸면 바로 생성할 수 있습니다.)');
    return;
  }
  // MiniMax(26.12.12~)도 같은 까닭으로 따로 말한다.
  if (!isAtlas && modelProvider(settings.model) === 'minimax' && !useAppStore.getState().minimaxOn) {
    warn(PERSONAL
      ? 'MiniMax 키가 없어요 — 설정 › 내 키 에서 본인 MiniMax API 키를 넣어 주세요.\n(다른 모델로 바꾸면 바로 생성할 수 있습니다.)'
      : '이 팀에는 MiniMax 키가 없거나 아직 확인되지 않았어요 — 관리자에게 알려 주세요.\n(다른 모델로 바꾸면 바로 생성할 수 있습니다.)');
    return;
  }
  // Kling 출시 예정 잠금(26.12.17~ · 4.0 계열은 늘 26.12.30~) — 키 이야기보다 먼저(열리기 전엔 키가 있어도 안 나간다).
  if (!isAtlas && modelComingSoon(settings.model)) {
    warn(klSoonText(settings.model) + '\n(다른 모델로 바꾸면 바로 생성할 수 있습니다.)');
    return;
  }
  // Kling(26.12.15~)도 같은 까닭으로 따로 말한다.
  if (!isAtlas && modelProvider(settings.model) === 'kling' && !useAppStore.getState().klingOn) {
    warn(PERSONAL
      ? 'Kling 키가 없어요 — 설정 › 내 키 에서 본인 Kling API 키를 넣어 주세요.\n(다른 모델로 바꾸면 바로 생성할 수 있습니다.)'
      : '이 팀에는 Kling 키가 없거나 아직 확인되지 않았어요 — 관리자에게 알려 주세요.\n(다른 모델로 바꾸면 바로 생성할 수 있습니다.)');
    return;
  }
  // FLUX(26.12.25~)도 같은 까닭으로 따로 말한다.
  if (!isAtlas && modelProvider(settings.model) === 'bfl' && !useAppStore.getState().bflOn) {
    warn((PERSONAL ? 'FLUX 키가 없어요 — 설정 › 내 키 에서 본인 FLUX(BFL) API 키를 넣어 주세요.' : '이 팀에는 FLUX 키가 없거나 아직 확인되지 않았어요 — 관리자에게 알려 주세요.') + '\n(다른 모델로 바꾸면 바로 생성할 수 있습니다.)');
    return;
  }
  // Muse Video 2(26.12.25~)도 같다.
  if (!isAtlas && modelProvider(settings.model) === 'meta' && !useAppStore.getState().metaOn) {
    warn((PERSONAL ? 'Meta 키가 없어요 — 설정 › 내 키 에서 본인 Meta API 키를 넣어 주세요.' : '이 팀에는 Meta 키가 없거나 아직 확인되지 않았어요 — 관리자에게 알려 주세요.') + '\n(다른 모델로 바꾸면 바로 생성할 수 있습니다.)');
    return;
  }
  if (!isModelAllowed(settings.model, billingOf(useAppStore.getState(), project.id))) {
    const label = MODELS.find(m => m.id === settings.model)?.name || '이 모델';
    warn(`프로젝트 코드 "${bill.project}" 는 ${label} 권한이 없습니다.\n(다른 모델로 바꾸면 바로 생성할 수 있습니다.)`);
    return;
  }

  // Gemini Omni = separate provider → its own send path (no BytePlus payload).
  // (Success reporting to the sheet is Seedance-only; Omni still requires the gate above.)
  // 한 모델 보내기는 여기서 바로 시작한다(예전처럼 같은 실행 안에서 — 옴니도 잠금 앞에 await 가 없는 길이 있다). 둘 같이 보내기에는 옴니가 없다.
  if (modelProvider(settings.model) === 'gemini') { return { kind: 'omni', run: dual ? undefined : sendOmni(input, bill, io) }; }
  // HappyWan(알리바바, 26.12.08~)은 시댄스 길을 그대로 탄다 — 검사 · 카드 · 보내기 직전 확인 · 폴링 · 보관 · 시트가 같다.
  // 다른 것만 isHw 로 가른다: BytePlus 에셋(asset://) · 자동 인증 · 대기열 줄 서기를 건너뛰고, R2 서명은 24시간,
  // 요청은 알리바바 모양(input.media · parameters)으로 /api/happywan/tasks 에 보낸다(서버가 응답을 BytePlus 모양으로 바꿔 준다).
  // Atlas 길(26.12.9~)도 BytePlus 전용(에셋 asset:// · 자동 인증 · 대기열 줄 서기)을 건너뛴다 — offBp. 알리바바 직통 모양(hwPayload)은 isHw 만.
  const isHw = !isAtlas && modelProvider(settings.model) === 'alibaba';
  // MiniMax(26.12.12~)도 같은 시댄스 길 — 요청 몸통만 mmPayload(src/lib/minimax.ts), 주소는 /api/minimax/tasks(taskApiBase). BytePlus 전용은 건너뛴다(offBp).
  const isMm = !isAtlas && modelProvider(settings.model) === 'minimax';
  // Kling(26.12.15~)도 같은 시댄스 길 — 요청 몸통만 klPayload(src/lib/kling.ts), 주소는 /api/kling/tasks(taskApiBase). BytePlus 전용은 건너뛴다(offBp).
  const isKl = !isAtlas && modelProvider(settings.model) === 'kling';
  // FLUX(26.12.25~)도 같은 시댄스 길 — 요청 몸통만 flPayload(src/lib/flux.ts), 주소는 /api/bfl/tasks(taskApiBase). 동시 한도를 넘으면 429 로 거절하므로 줄 서기는 BytePlus 처럼 탄다(아래 post · waitTurn).
  const isFl = !isAtlas && modelProvider(settings.model) === 'bfl';
  // Muse Video 2(26.12.25~)도 같은 시댄스 길 — 요청 몸통만 mtPayload(src/lib/meta.ts), 주소는 /api/meta/tasks. 분당 한도에 걸리면 429 라 FLUX 처럼 줄을 탄다.
  // 넣은 영상을 메타 규격(정확한 크기 · 24fps)에 맞추는 일은 서버가 보내기 직전에 한다 — 만들기 답이 그만큼 늦게 올 수 있다.
  const isMt = !isAtlas && modelProvider(settings.model) === 'meta';
  const offBp = isHw || isMm || isKl || isFl || isMt || isAtlas;
  // Force mention labels to the CURRENT asset order before reading the prompt.
  // The [project.assets] sync effect (ChatArea) is async (passive), so if the user
  // reorders/replaces and sends in the same tick, the pills could still hold
  // stale "[Image N]" labels — which would mismatch the (current-order)
  // content[] array sent to the API and point a mention at the wrong asset.
  // Re-resolving each pill by its stable data-asset-id closes that race.
  // 작성 칸이 아니라 떨어진 사본에서 — 보내는 쪽(화면 · 에이전트)의 칸을 건드리지 않는다.
  const box = document.createElement('div');
  box.innerHTML = input.promptHtml;
  {
    const namedNow = getAssetNames(assets);
    box.querySelectorAll('.mention-pill').forEach(pill => {
      const id = pill.getAttribute('data-asset-id');
      const a = id ? namedNow.find(n => n.id === id) : null;
      if (a) {
        pill.setAttribute('data-name', a.name);
        const t = pill.querySelector('span[style*="font-weight"]');
        if (t) t.textContent = `[${a.name}]`;
      }
    });
  }
  const plainText = getPlainText(box.innerHTML);
  if (!plainText.trim()) return;
  // Snapshot the pill-bearing HTML so 재사용 can restore mentions exactly —
  // element mentions resolve to bare names in plainText and are otherwise lost.
  const promptHtml = box.innerHTML;

  // Validate required assets BEFORE anything else
  const mode = settings.mode;
  if (mode === 'image_to_video_first' && !assets.some(a => a.role === 'first_frame')) {
    warn('시작 프레임 이미지를 첨부해주세요.'); return;
  }
  if (mode === 'image_to_video_first_last') {
    if (!assets.some(a => a.role === 'first_frame') || !assets.some(a => a.role === 'last_frame')) {
      warn('시작 프레임과 끝 프레임 이미지를 모두 첨부해주세요.'); return;
    }
  }
  if ((mode === 'edit_video' || mode === 'extend_video') && !assets.some(a => a.type === 'video_url')) {
    warn('비디오를 첨부해주세요.'); return;
  }
  // API rule: on 2.0 audio can never be the only reference — at least one image or
  // video must accompany it. Only multimodal can reach this state (other
  // modes either reject audio or already require an image/video above).
  // 2.5 lifted this ("newly supports generating videos with pure audio references"),
  // so it is a per-model capability now, not a blanket rule.
  if (mode === 'multimodal_reference' && !modelAllowsAudioOnly(settings.model)
      && assets.length > 0 && assets.every(a => a.type === 'audio_url')) {
    warn('이 모델은 오디오만으로 생성할 수 없습니다.\n이미지 또는 비디오를 최소 1개 함께 첨부하거나, Seedance 2.5 로 바꿔주세요.'); return;
  }
  // Re-check combined reference durations at send time — assets can arrive
  // via reuse/restore without passing through the attach-time check.
  for (const refType of ['video_url', 'audio_url'] as const) {
    // Each type has its OWN per-model cap. Passing the video one for both meant a 2.5
    // project summed its audio against the video limit — same number by luck on 2.5,
    // but wrong on 2.0 the moment the two ever differ.
    const cap = modelRefSumSec(settings.model, refType);
    const totErr = totalDurationError(assets, refType, null, cap);
    if (totErr) { warn(totErr); return; }
  }

  // ─── Element-library mentions → reference images (merged at send only) ───
  // Collect distinct .element-pill ids in document order, resolve to assets.
  const mentionedElementIds: string[] = [];
  {
    const seen = new Set<string>();
    box.querySelectorAll('.element-pill').forEach(p => {
      const id = p.getAttribute('data-element-id');
      if (id && !seen.has(id)) { seen.add(id); mentionedElementIds.push(id); }
    });
  }
  const elementById = new Map(useAppStore.getState().elementAssets.map(e => [e.id, e] as const));
  const mentionedElements = mentionedElementIds
    .map(id => elementById.get(id))
    .filter(Boolean) as ElementAssetT[];
  if (mentionedElements.length > 0) {
    // Reference images only carry in modes that take them — reference · edit, and extend on a
    // model whose extend takes images (2.5, 26.10.2801~).
    const takesImages = mode === 'multimodal_reference' || mode === 'edit_video'
      || (mode === 'extend_video' && modeRefCaps(settings.model, mode).image > 0);
    if (!takesImages) {
      warn('어셋 멘션은 레퍼런스 이미지를 받는 모드(Multimodal Reference · Edit Video · 2.5 의 Extend Video)에서만 전송됩니다.\n해당 모드로 바꾸거나 프롬프트의 어셋 멘션을 지워주세요.');
      return;
    }
  }
  // Image cap — deliberately OUTSIDE the mention branch above. It used to run only when
  // element mentions existed, so a panel full of images sailed straight through to an
  // API 400. That became reachable once caps differ per model: switch 2.5 (30 images)
  // → 2.0 (9) and the leftovers are over the limit with no mention involved.
  {
    const panelImageCount = assets.filter(a => a.type === 'image_url').length;
    const elementImageCount = mentionedElements.reduce((n, e) => n + e.images.length, 0);
    const cap = mode === 'extend_video' ? modeRefCaps(settings.model, mode).image : modelImageMax(settings.model);
    if (panelImageCount + elementImageCount > cap) {
      warn(`이미지 합산 ${panelImageCount + elementImageCount}장 — 최대 ${cap}장까지만 보낼 수 있습니다.\n(래퍼런스 패널 ${panelImageCount}장 + 어셋 멘션 ${elementImageCount}장)\n이미지를 줄이거나 모델을 바꿔주세요.`);
      return;
    }
  }
  // Same story for video/audio COUNT. Attach-time already caps these, but a model switch
  // can strand assets that were legal under the previous model (2.5 allows 10 videos,
  // 2.0 only 3) — without this the request goes out and BytePlus 400s with an English
  // message the user can't act on. Edit/extend counts vary by model too since 26.10.2801
  // (2.5 edit 10 · extend 10, 2.0 edit 1 · extend 3) — the same stranding applies, so they
  // read their own caps from modeRefCaps.
  if (mode === 'multimodal_reference' || mode === 'edit_video' || mode === 'extend_video') {
    const vCount = assets.filter(a => a.type === 'video_url').length;
    const aCount = assets.filter(a => a.type === 'audio_url').length;
    const caps = modeRefCaps(settings.model, mode);
    const vCap = mode === 'multimodal_reference' ? modelVideoMax(settings.model) : caps.video;
    const aCap = mode === 'multimodal_reference' ? modelAudioMax(settings.model) : caps.audio;
    if (vCount > vCap) { warn(`비디오 ${vCount}개 — 최대 ${vCap}개까지만 보낼 수 있습니다.\n비디오를 줄이거나 모델을 바꿔주세요.`); return; }
    if (aCount > aCap) { warn(`오디오 ${aCount}개 — 최대 ${aCap}개까지만 보낼 수 있습니다.\n오디오를 줄이거나 모델을 바꿔주세요.`); return; }
  }
  // 레퍼런스 합계 상한(26.12.12~ MiniMax 12 — 종류별 9 · 3 · 3 을 다 채우면 15라 따로 본다). 적은 모델만 — 나머지는 지나간다.
  // 편집도 같은 상한을 쓰는 모델(FLUX, 26.12.25~)은 편집에서도 — modelRefTotalFor.
  if (modelRefTotalFor(settings.model, mode) !== undefined) {
    const cap = modelRefTotalFor(settings.model, mode)!;
    const total = assets.length + mentionedElements.reduce((n, e) => n + e.images.length, 0);
    if (total > cap) { warn(`레퍼런스 합계 ${total}개 — 이 모델은 이미지 · 영상 · 오디오를 합쳐 ${cap}개까지만 보낼 수 있습니다.\n레퍼런스를 줄여 주세요.`); return; }
    if ((isMm || isFl) && total === 0) { warn('레퍼런스 모드인데 레퍼런스가 없어요 — 넣거나 Text to Video 로 바꿔 주세요.'); return; }
  }
  // 레퍼런스가 이 모델 · 모드에 맞나 다시 본다(26.12.18~, store refFit — 패널이 칸을 거르는 것과 같은 규칙). 둘 같이 보내기는 같은 레퍼런스를
  // 두 모델에 보내므로 모델마다 여기서 걸러진다. 위 검사가 먼저다(같은 일은 예전 문구로). 비BytePlus 길의 에셋 ID(asset://)는 아래 막기가
  // 예전 문구로 말하게 둔다. 맞지 않는 것이 있으면 하나도 빼지 않고 멈춘다 — 조용히 빼고 보내면 사람이 고른 것과 다른 요청이 과금된다.
  {
    const fit = refFit(settings.model, settings, assets, { mentionedElementImages: mentionedElements.reduce((n, e) => n + e.images.length, 0) });
    const assetIdBlock = offBp && assets.some(a => isAssetUri(a.url) && !a.cacheId && !a.originalPath);
    if ((fit.drop.length || fit.blockers.length) && !assetIdBlock) {
      const kindOf = (a: Asset) => a.type === 'image_url' ? '사진' : a.type === 'video_url' ? '영상' : '오디오';
      const lines = [...fit.drop.map(d => `· ${d.asset.file_name || kindOf(d.asset)} — ${d.reason}`), ...fit.blockers.map(b => `· ${b}`)];
      warn(`이 모델에 맞지 않는 레퍼런스가 있어 보내지 않았습니다.\n${lines.join('\n')}\n레퍼런스를 고치거나 모델 · 모드를 바꿔 주세요.`);
      return;
    }
  }

  // ★ Task-type constraints BEFORE anything reads these settings, so the payload, the
  // stored usedSettings and the card tag all show what was actually sent. Getting this
  // wrong is expensive in a way a 400 is not: the API accepts the request, queues it,
  // classifies it, and only then fails with InvalidParameter.TaskTypeConstraint — the
  // wait and the slot are already spent. Applied here rather than in the panel because a
  // project restored by 재사용 never passes through the panel at all.
  // ★ Deliberately NOT written back to the project. The constraint belongs to (model,
  // mode), not to the project: writing it would leave Edit Video's forced -1 sitting in
  // the settings after the user moves to a mode that allows a duration, with nothing to
  // restore their own value. Same rule the 4k clamp follows in reverse — that one writes
  // back because the permission really did change; this one must not, because nothing
  // about the user's choice changed. usedSettings below still records what was SENT.
  const currentSettings = applyTaskConstraints(settings.model, settings.mode, { ...settings });
  let writeBack: string | undefined;
  // 소리가 늘 들어가고 마지막 프레임이 없는 모델(MAGI-2 · Atlas 길의 MiniMax) — 카드 기록(usedSettings · 태그 · 재사용)이 실제로 나간 것과 같게
  { const mm = MODELS.find(m => m.id === currentSettings.model); if (modelAudioAlways(currentSettings.model)) currentSettings.generate_audio = true; if (mm?.noLastFrame) currentSettings.return_last_frame = false; }
  // Clamp resolution up-front so the payload, the stored usedSettings, the card tag,
  // and 재사용 all agree on the value actually sent. Two things are enforced here:
  //   · model capability (Fast/Mini/Flash have no 1080p/4k)
  //   · the live per-project 2.5 4K permission from the tracker sheet (column F, 26.11.1801~ — 2.0 4K is open to all)
  // This is the ONLY place the 4k grant is enforced. The settings panel deliberately
  // never rewrites the setting when permission disappears — doing that mid-typing
  // would yank the config out from under the user. Instead it shows a locked chip and
  // we clamp here, at the moment the queue is fired, exactly as intended.
  {
    const allow4k = isFourKAllowed(billingOf(useAppStore.getState(), project.id));
    const clamped = clampResolution(currentSettings.model, currentSettings.resolution, allow4k);
    if (clamped !== currentSettings.resolution) {
      // 4K 를 낮출 때 '권한' 을 말하는 것은 그 모델에 4K 가 있을 때만(26.12.16~) — 2.6 Flash · 2.0 Fast 처럼 4K 가 아예 없는 모델에
      // 남은 4k 저장값(4K 모델에서 바꿔 옴)은 권한이 아니라 '이 모델엔 없음' 이다. 보내는 값(clamped)은 예전과 같다.
      const was4k = currentSettings.resolution === '4k' && modelResolutions(currentSettings.model).includes('4k');
      const no4k = currentSettings.resolution === '4k' && !was4k;
      // 모델엔 4K 가 있는데 Atlas 길에만 없음(HappyWan Prime — atlasCaps.res, 12/20 개인판 점검) — 길 이야기로 말하고 프로젝트에 되쓰지 않는다
      // (되쓰면 원천 길로 돌아와도 4K 가 사라져 있었다). HDR 도 4K 에서만이라 같이 빠진다.
      const routeNo4k = no4k && sendRoute() === 'atlas' && (MODELS.find(m => m.id === currentSettings.model)?.res || []).includes('4k');
      const hadHdr = currentSettings.dynamic_range === 'hdr';
      if (input.strictResolution) {
        warn(was4k
          ? `프로젝트 코드 "${bill.project}" 는 4K 권한이 없어 보내지 않았습니다(낮춰 보내지 않습니다).\n해상도를 낮추거나, 4K 권한(크레딧 시트 F열)이 있는 코드로 바꿔 달라고 사람에게 말해 주세요.`
          : `${MODELS.find(m => m.id === currentSettings.model)?.name || '이 모델'} 에 없는 해상도(${currentSettings.resolution})라 보내지 않았습니다.`);
        return;
      }
      currentSettings.resolution = clamped;
      // Write back ONLY now, so the panel visibly returns to the allowed tier once the
      // user actually sends — never while they're still composing.
      // 둘 같이 보내기는 두 모델 검사가 다 지나간 뒤에 되쓴다(sendDual — 한쪽이 막히면 프로젝트를 바꾸지 않게).
      if (input.writeBack4k && !routeNo4k) { if (dual) writeBack = clamped; else useAppStore.getState().updateProjectSettings(project.id, { resolution: clamped }); }
      if (routeNo4k) warn(`Atlas Cloud 길에는 ${MODELS.find(m => m.id === currentSettings.model)?.name || '이 모델'} 4K 가 없어 ${clamped}로 전송합니다${hadHdr ? '(HDR 도 4K 에서만이라 빠져요)' : ''}.\n설정 › 내 키 에서 보내는 길을 '원천 API' 로 바꾸면 4K 로 보낼 수 있어요.`);
      else if (was4k) warn(`이 프로젝트 코드는 4K 권한이 없어 ${clamped}로 전송합니다.`);
      else if (no4k) warn(`${MODELS.find(m => m.id === currentSettings.model)?.name || '이 모델'} 에는 4K 가 없어 ${clamped}로 전송합니다.`);
    }
  }
  // HappyWan Prime 4K(26.12.18~) — 4K 는 mp4 만(formats4k) · HDR 은 4K 에서만(modelHdrAt). 해상도를 정한 뒤에 맞춘다 — 카드 기록(usedSettings ·
  // 형식 태그 · 재사용)이 실제로 나간 것과 같게. 다른 모델은 resolveOutputFormat 이 예전 값을 그대로 돌려주고 dynamic_range 는 원래 없다.
  if (currentSettings.output_format) currentSettings.output_format = resolveOutputFormat(currentSettings.model, currentSettings.output_format, currentSettings.resolution);
  if (!modelHdrAt(currentSettings.model, currentSettings.resolution)) delete currentSettings.dynamic_range;
  else currentSettings.dynamic_range = currentSettings.dynamic_range === 'hdr' ? 'hdr' : 'sdr';
  // 4K 전용 비율(DCI — HappyWan Prime 4K 글→영상 · 레퍼런스, 26.12.18~). 해상도를 정한 뒤에 — 4K 를 낮춰 보내면(Atlas 길 등) 16:9 로, 그렇다고 알린다.
  if (!ratioFitsAt(currentSettings.model, currentSettings.mode, currentSettings.resolution, currentSettings.ratio)) {
    warn(`${currentSettings.ratio} 비율은 ${RATIO_4K_WHY}이라 16:9 로 보냅니다.`);
    currentSettings.ratio = '16:9';
  }
  // 첫 · 끝 프레임은 늘 첫 프레임 항목을 먼저 보낸다(26.11.24~). BytePlus 는 역할(first_frame · last_frame)이 붙어 있어도 '앞에 온 사진' 으로
  // 영상을 시작했다 — 11/24 실측: [끝 프레임 B, 첫 프레임 A] 로 보내자 영상이 B 로 시작해 A 로 끝났다. 패널은 늘 Start → End 로 보여 주지만
  // (SettingsPanel FRAME_RANK) 스토어 순서는 넣은 순서라, 첫 프레임 칸을 지웠다 다시 넣으면 [끝, 첫] 이 되어 거꾸로 나갔다.
  // 패널과 같은 규칙: 모두 프레임일 때만 줄 세운다(섞인 목록은 손대지 않는다). 스토어는 그대로 — 보내는 사본만. 카드 · 재사용도 이 순서를 받는다.
  const FRAME_RANK: Record<string, number> = { first_frame: 0, last_frame: 1 };
  const currentAssets = assets.length > 1 && assets.every(a => a.role in FRAME_RANK)
    ? [...assets].sort((a, b) => FRAME_RANK[a.role] - FRAME_RANK[b.role])
    : [...assets];

  // Pre-flight: legacy data URL safety check (only matters for old assets pre-URL migration)
  const totalPayloadBytes = currentAssets.reduce((sum, a) => {
    if (a.url.startsWith('data:')) return sum + a.url.length;
    return sum;
  }, 0);
  const totalMB = totalPayloadBytes / (1024 * 1024);
  if (totalMB > 60) {
    warn(`전체 에셋 크기 초과: ${totalMB.toFixed(1)}MB\n이미지를 다시 첨부해주세요.`);
    return;
  }

  // 개인판(26.10.2005~): 레퍼런스는 사용자의 R2 로 올린다. R2 를 안 넣었으면 아래 실패 문구('원본이 지워졌을 수 있다')
  // 대신 R2 가 필요하다고 말한다 — 레퍼런스 없는 텍스트 → 영상은 R2 없이 그대로 간다. 둘 같이 보내기는 sendDual 이 한 번만 본다.
  if (!dual && PERSONAL && needsR2(currentAssets, mentionedElements)
      && !(await personalR2Ready())) {
    warn(R2_NEEDED_MSG);
    return;
  }

  // Refresh each reference before sending — all media types go through R2 now,
  // so a single recovery path: cacheId hit → fresh presigned URL, then
  // originalPath fallback (re-read from disk). User-pasted asset:// URIs and
  // raw public URLs have no cacheId, so they're passed through unchanged.
  // HappyWan 은 BytePlus 에셋을 모른다 — 'URL / Asset ID 로 추가' 로 넣은 asset://(원본 없음)는 보낼 수 없다. 원본이 있는 칸은 아래에서 R2 로 올라간다.
  if (offBp && currentAssets.some(a => isAssetUri(a.url) && !a.cacheId && !a.originalPath)) {
    warn(`${isAtlas ? 'Atlas Cloud' : isMm ? 'MiniMax' : isKl ? 'Kling' : isFl ? 'FLUX' : isMt ? 'Muse Video 2' : 'HappyWan'} 에는 BytePlus 에셋 ID(asset://…)를 보낼 수 없어요.\n그 칸을 사진 · 영상 파일로 다시 넣거나 지운 뒤 보내 주세요.`);
    return;
  }
  // 잠금은 예전 자리(검사 끝 바로 뒤, 회사판은 누른 그 실행 안에서 — 앞에 await 가 없다)에서 잡는다. 푸는 것은 executeSend. 둘 같이 보내기는 io 에 busy 가 없다.
  io.busy?.(true);
  return {
    kind: 'send', input, project, bill, route, isAtlas, isHw, isMm, isKl, isFl, isMt, offBp,
    settings, currentSettings, currentAssets, mentionedElements, plainText, promptHtml,
    ...(writeBack !== undefined ? { writeBack } : {}),
  };
}

// 개인판 — 레퍼런스가 있으면(원본이 있는 칸 · @이름 사진) R2 가 있어야 한다.
const needsR2 = (currentAssets: Asset[], mentionedElements: ElementAssetT[]) =>
  currentAssets.some(a => a.cacheId || a.originalPath) || mentionedElements.some(el => el.images.length > 0);

// 두 모델 같이 보내기(sendDual)가 두 executeSend 에 같이 넘기는 것 — 같은 파일은 한 번만 올리고(같은 열쇠 = 같은 약속), 서명은 24시간(두 길 다에 맞게).
// BytePlus 쪽의 에셋 바꾸기(asset://)는 모델마다 그대로 — 그 칸이 필요한 쪽(HappyWan · MiniMax …)만 원본을 올린다(늦게, 필요할 때).
type SendShared = {
  pair: { id: string; models: [string, string] };   // 카드마다 굽는 짝(usedSettings 밖) · 만들기 요청 헤더 x-seedance-pair
  r2: Map<string, Promise<unknown>>;                // 패널 칸 — c:캐시id → R2 주소 · p:원본경로|캐시id → { url, cacheId }
  el: Map<string, Promise<unknown>>;                // @이름 사진 — libId|cacheId|data 주소 → R2 주소
  once: Map<string, Promise<unknown>>;              // BytePlus 쪽 기다림(같은 사진 확인 · 프로젝트 이름) — 둘 다 BytePlus 여도 한 번
  ready: (urls: string[], recheck: () => string) => Promise<boolean>;   // 두 모델이 다 올리기를 마칠 때까지 기다린다 — false 면 보내지 않는다
};
function shareOn<T>(m: Map<string, Promise<unknown>>, key: string, make: () => Promise<T>): Promise<T> {
  let p = m.get(key) as Promise<T> | undefined;
  if (!p) { p = make(); m.set(key, p); }
  return p;
}

// 보내기 — 레퍼런스 올리기 · 카드 · 요청 · 자동 고치기 · 대기열. 잠금은 prepareSend 끝에서 잡았고 여기서 푼다(예전 그대로).
// shared 는 둘 같이 보내기만(그때 io 에는 busy 가 없다 — 잠금은 sendDual 이 처음 · 끝 한 번씩).
// 요청 내용(글 + 레퍼런스) — 패널 레퍼런스 뒤에 @어셋 사진(elementContent). [Image N] 은 패널 사진 다음 번호부터(제공처마다 띄어쓰기만 다름).
function contentOf(prep: PreparedSend, assets: Asset[], elementContent: any[]): { apiText: string; content: any[] } {
  const { isAtlas, isHw, isMm, isKl, isFl, isMt, currentSettings, mentionedElements, promptHtml } = prep;
  let imgN = assets.filter(a => a.type === 'image_url').length;
  const elementTagMap = new Map<string, string>();
  for (const el of mentionedElements) {
    elementTagMap.set(el.id, el.images.map(() => `[Image ${++imgN}]`).join(isHw || isMm || isKl || isFl || isMt || (isAtlas && atlasSpacedTags(currentSettings.model)) ? ' ' : ''));
  }
  const apiText = getPlainText(promptHtml, elementTagMap);
  const content: any[] = [{ type: 'text', text: apiText }];
  content.push(...assets.map(asset => {
    const item: any = { type: asset.type, [asset.type]: { url: asset.url } };
    if (currentSettings.mode !== 'image_to_video_first') item.role = asset.role;
    return item;
  }));
  content.push(...elementContent); // element-library mentions as extra reference images
  return { apiText, content };
}
// 제공처 몸통 규칙(Atlas · MiniMax · Kling · FLUX 의 글자 수 · 개수 · 길이) — 못 보내면 그 까닭. 한 모델이면 카드를 붙인 뒤 그 이유로 닫지만(과금 없음),
// 둘 같이 보내기는 다른 쪽이 이미 나갔을 수 있어 미리 대 본다. 설정은 복사해 넘긴다(Kling 이 고친 값은 여기서 버림).
// 넣은 영상들의 길이(패널에서 잰 값, 모르면 0) — content 의 영상 순서와 같다(@이름 은 사진뿐).
const videoSecsOf = (assets: Asset[]): number[] => assets.filter(a => a.type === 'video_url').map(a => Number(a.durationSec) || 0);
function providerBodyProblem(prep: PreparedSend, content: any[]): string | undefined {
  const { input, isAtlas, isMm, isKl, isFl, isMt, currentSettings, currentAssets } = prep;
  const outFmt = resolveOutputFormat(currentSettings.model, currentSettings.output_format, currentSettings.resolution);
  if (isAtlas) {
    const ab = atlasPayload(currentSettings.model, currentSettings.mode, { ...currentSettings }, content,
      { outFmt, refTaskType: refTaskTypeFor(currentSettings.model, currentSettings.mode, content), videoSecs: videoSecsOf(currentAssets) });
    if (!ab.body) return ab.error || 'Atlas Cloud 로 보낼 수 없는 조합이에요.';
  }
  if (isMm) {
    const mb = mmPayload({ ...currentSettings }, content);
    if (!mb.body) return mb.error || 'MiniMax 로 보낼 수 없는 조합이에요.';
  }
  if (isKl) {
    const videoSecs = currentAssets.filter(a => a.type === 'video_url').map(a => Number(a.durationSec) || 0);
    const kb = klPayload({ ...currentSettings }, content, videoSecs, !!input.strictResolution);
    if (!kb.body || !kb.used) return kb.error || 'Kling 으로 보낼 수 없는 조합이에요.';
  }
  if (isFl) {
    const fb = flPayload({ ...currentSettings }, content, videoSecsOf(currentAssets));
    if (!fb.body || !fb.used) return fb.error || 'FLUX 로 보낼 수 없는 조합이에요.';
  }
  if (isMt) {
    const mb = mtPayload({ ...currentSettings }, content, videoSecsOf(currentAssets));
    if (!mb.body || !mb.used) return mb.error || 'Muse Video 2 로 보낼 수 없는 조합이에요.';
  }
  return undefined;
}
// 올리기 전 — 자리 주소(https)로 같은 몸통을 만들어 본다. 몸통 규칙은 주소의 모양(http 인지)만 보므로 자리 주소로 충분하다. asset:// 는 그대로.
function providerBodyProblemBeforeUpload(prep: PreparedSend): string | undefined {
  const place = (i: number) => `https://placeholder.invalid/ref-${i}`;
  const assets = prep.currentAssets.map((a, i) => (typeof a.url === 'string' && /^asset:\/\//.test(a.url) ? a : { ...a, url: place(i) }));
  let k = assets.length;
  const els = prep.mentionedElements.flatMap(el => el.images.map(() => ({ type: 'image_url', image_url: { url: place(k++) }, role: 'reference_image' })));
  return providerBodyProblem(prep, contentOf(prep, assets, els).content);
}

async function executeSend(prep: PreparedSend, io: SendIO, shared?: SendShared): Promise<string[] | undefined> {
  const { warn } = io;
  const { input, project, bill, route, isAtlas, isHw, isMm, isKl, isFl, isMt, offBp, settings, currentSettings, currentAssets, mentionedElements, plainText, promptHtml } = prep;
  // R2 올리기 — 한 모델이면 예전 그대로(BytePlus 12시간 · 나머지 24시간), 둘 같이면 같은 파일을 한 번만 24시간으로.
  const hours = offBp ? 24 : undefined;
  const fromCache = (cacheId: string) => shared ? shareOn(shared.r2, `c:${cacheId}`, () => reuploadFromCache(cacheId, 24)) : reuploadFromCache(cacheId, hours);
  const fromPath = (originalPath: string, cacheId?: string) => shared
    ? shareOn(shared.r2, `p:${originalPath}|${cacheId || ''}`, () => reuploadFromPath(originalPath, cacheId, 24)) : reuploadFromPath(originalPath, cacheId, hours);
  const fromElement = (img: ElementImage) => shared
    ? shareOn(shared.el, `${img.libId || ''}|${img.cacheId || ''}|${img.libId || img.cacheId ? '' : img.url || ''}`, () => resolveElementImageUrl(img, 24)) : resolveElementImageUrl(img, hours);
  // BytePlus 에셋으로 등록된(Active) 사진은 올리지 않고 asset://id 로 보낸다(26.11.2301~, lib/bp-assets.ts) — 실사 얼굴 차단을 받지 않는다.
  //   ① @이름 으로 부른 라이브러리 인물(아래 elementContent)
  //   ② 패널 · 첫/끝 프레임 칸에 그대로 넣은 같은 사진(바로 아래 — 바이트가 같으면, 26.11.24~)
  // 에셋은 BytePlus 프로젝트마다 따로라 이 PC 팀 키의 프로젝트(게이트웨이가 알려 줌)에 등록된 것만. 프로젝트 이름은 아는 만큼만 기다린다(3초) —
  // 게이트웨이가 느려도 생성이 멈추지 않는다. 모르면 예전처럼 사진을 올린다. '인증 완료' 사진이 있을 때만 기다린다(대기 · 실패만 있으면
  // 기다릴 까닭이 없다). 켤 때 App 이 미리 물어 두므로 보통은 바로 나온다. 옴니 길(sendOmni)은 여기를 지나지 않는다.
  // 화면에 안 떠 있던 칸(다른 프로젝트 · 에이전트)도 여기서 — 화소가 같은 등록 사진이 있으면 아래가 그 에셋을 고른다. 등록한 것이 없으면 바로 지나가고, 3초를 넘기지 않는다.
  if (!PERSONAL && !offBp) {
    const ask = currentAssets.filter(a => a.type === 'image_url' && a.cacheId && !certifiedAnywhere(a.cacheId))
      .map(a => shared ? shareOn(shared.once, `same:${a.cacheId}`, () => checkSamePhoto(a.cacheId)) : checkSamePhoto(a.cacheId));
    if (ask.length) await Promise.race([Promise.all(ask), new Promise(r => setTimeout(r, 3000))]);
  }
  const bpScopeNow = !offBp && (currentAssets.some(a => (a.type === 'image_url' && certifiedAnywhere(a.cacheId)) || (a.type === 'video_url' && videoKnown(a.cacheId))) || mentionedElements.some(el => hasActiveBp(el.images)))
    ? await (shared ? shareOn(shared.once, 'scope', () => bpScopeQuick(3000)) : bpScopeQuick(3000)) : null;
  for (let i = 0; i < currentAssets.length; i++) {
    const a = currentAssets[i];
    if (!a.cacheId && !a.originalPath) continue;
    // ② 칸 하나가 항목 하나로 그대로 바뀐다 — 역할 · 순서 · [Image N] 은 흔들리지 않는다. 첨부 때 바이트(cacheId)로 맞추므로 원본 파일이
    // 그 뒤 고쳐졌어도 패널에 보이는 그 사진의 에셋이 나간다. 11/24 실측: 에셋을 첫 프레임(role 없이 · first_frame) · 끝 프레임으로 받는다.
    if (a.type === 'image_url' && !offBp) {
      const asAsset = certifiedAssetUrl(a.cacheId, bpScopeNow);
      if (asAsset) { currentAssets[i] = { ...a, url: asAsset }; continue; }
    }
    // 이 PC 가 이 프로젝트에서 이미 인증한 영상(v2v 인물, lib/bp-certify certifyVideo — 메모리 기억)이면 올리지 않고 asset:// (26.11.24~)
    if (a.type === 'video_url' && !offBp) {
      const asAsset = videoAssetUrl(a.cacheId, bpScopeNow ?? knownBpScope());
      if (asAsset) { currentAssets[i] = { ...a, url: asAsset }; continue; }
    }

    let done = false;
    if (a.cacheId) {
      try {
        const newUrl = await fromCache(a.cacheId);
        currentAssets[i] = { ...a, url: newUrl };
        done = true;
      } catch { /* fall through to originalPath */ }
    }
    if (!done && a.originalPath) {
      try {
        // 첨부 때의 cacheId 로 '패널에 보이는 그 파일' 인지 확인한다. 같은 이름의 수정본이
        // 덮어써져 있으면 패널 썸네일과 다른 것이 나가므로, 대신 보내지 않고 멈춘다.
        const result = await fromPath(a.originalPath, a.cacheId);
        currentAssets[i] = { ...a, url: result.url, cacheId: result.cacheId };
        done = true;
      } catch (err: any) {
        if (err instanceof SourceChangedError) {
          warn(`래퍼런스 '${a.file_name || a.type}' 의 원본 파일이 첨부한 뒤 수정됐습니다.\n첨부할 때의 내용은 캐시가 지워져 되살릴 수 없어서, 수정본을 대신 보내지 않고 멈췄습니다.\n지금 파일로 보내려면 ↻로 다시 첨부해주세요.`);
          io.busy?.(false);
          return;
        }
        /* 그 밖의 실패는 아래에서 한꺼번에 알린다 */
      }
    }

    if (!done) {
      warn(`래퍼런스 파일 재업로드 실패: ${a.file_name || a.type}\n원본 파일이 이동/삭제됐을 수 있습니다. 다시 첨부해주세요.`);
      io.busy?.(false);
      return;
    }
  }

  // Resolve mentioned element images → fresh R2 URLs (same cache→R2 path as
  // panel assets). Built as reference_image content items, appended AFTER the
  // panel assets so the panel's own [Image N] numbering is unaffected.
  const elementContent: any[] = [];
  const elementSrc: { elementId: string; imageId: string; name: string }[] = [];   // elementContent 와 같은 순서 — 막혔을 때 어느 사진인지(자동 인증)
  // ① @이름 — '인증 완료'(위 bpScopeNow 의 프로젝트에서 Active)면 asset://id. 사진 하나 = 항목 하나는 그대로라 [Image N] 번호는 바뀌지 않는다.
  for (const el of mentionedElements) {
    for (const img of el.images) {
      const asAsset = offBp ? null : assetUrlFor(img, bpScopeNow);
      if (asAsset) { elementContent.push({ type: 'image_url', image_url: { url: asAsset }, role: 'reference_image' }); elementSrc.push({ elementId: el.id, imageId: img.id, name: el.name }); continue; }
      try {
        const url = await fromElement(img);
        elementContent.push({ type: 'image_url', image_url: { url }, role: 'reference_image' });
        elementSrc.push({ elementId: el.id, imageId: img.id, name: el.name });
      } catch {
        warn(`어셋 '${el.name}'의 이미지 업로드에 실패했습니다. 다시 시도해주세요.`);
        io.busy?.(false);
        return;
      }
    }
  }

  // All checks passed — keep prompt/settings/assets intact for fast iteration; user manually clears if needed

  // 1~3 으로 막는다 — 설정은 받은 영상이나 에이전트 요청에서도 들어온다(26.10.801 검토: 50 이 들어오면 50번 결제된다).
  const outputCount = Math.min(Math.max(1, Math.floor(Number(settings.output_count) || 1)), OUTPUT_COUNT_MAX);
  const systemMessageIds: string[] = [];

  // Build a snapshot of the assets at send time. Used by past message cards
  // to render the prompt mention pills + side thumbnails *frozen* — replacing
  // an asset later (replaceAsset keeps id stable) must NOT mutate any past
  // message. Keeps id/type/role/file_name/cacheId/thumbnailUrl as-is.
  //
  // For images we additionally bake the thumbnail into url so that the side
  // thumbnail keeps rendering after the original tmpfiles URL expires (~24h).
  // For videos we KEEP the original url — overwriting it with the base64
  // thumbnail (added in 2404) made <video src=…> render a broken element.
  const thumbAssets = await Promise.all(currentAssets.map(async a => {
    const out: any = { ...a };
    if (a.type === 'image_url') {
      out.url = a.thumbnailUrl || (await createThumbnail(a.url)) || a.url;
    } else if (isAssetUri(a.url) && a.cacheId) {
      // 인증으로 asset:// 로 바꿔 보낸 영상(원본이 있음, 26.11.24~ v2v)은 카드 기록에 그 주소를 남기지 않는다 — 재사용 · 받은 영상의 설정 상자가 그 칸을
      // 원본으로 되살리고, 보낼 때마다 다시 판단한다(다른 팀 코드 · 다른 PC 에서 남의 에셋 id 가 나가지 않게). 카드 화면은 썸네일 · 캐시로 그린다.
      // 사람이 넣은 에셋 ID(원본 없음)는 그대로 — 그건 ID 자체가 레퍼런스다.
      out.url = '';
    }
    return out;
  }));

  // Mentioned-element images for the card's reference strip. Kept separate from
  // usedAssets (panel refs) because reuse restores usedAssets to the panel,
  // whereas element images must ride the mention, not the panel. Thumbnails only.
  const usedElementImages = mentionedElements.flatMap(el =>
    el.images.map((img) => ({ id: `${el.id}__${img.id}`, elementId: el.id, imageId: img.id, name: el.name, category: el.category, cacheId: img.cacheId, libId: img.libId, url: img.thumbnailUrl || img.url }))
  );
  // 이 요청에 에셋(asset://)이 몇 개 실렸나 — 카드 오류 글이 에셋 쪽 안내를 붙일지 가른다(ChatArea translateError hasAsset).
  // 카드 칸(message)에 둔다: usedAssets 칸마다 적으면 재사용이 그 값까지 패널로 되살린다. 썸네일은 그대로 사진이다.
  const bpAssetRefs = currentAssets.filter(a => isAssetUri(a.url)).length + elementContent.filter(c => isAssetUri(c?.image_url?.url)).length;

  // 둘 같이 보내기 — 두 모델이 다 여기까지(올리기 끝) 와야 둘 다 카드를 붙이고 보낸다. 다른 쪽이 올리기에서 멈췄거나 보내기 직전 확인에
  // 걸렸으면 이쪽도 보내지 않는다(한쪽만 나가 과금되지 않게). 기다림은 여기까지 — 아래 확인부터 요청까지는 예전처럼 await 가 없다.
  // 요청 내용(글 + 레퍼런스) — 아래 try 안에서 만든다(contentOf). 둘 같이 보내기는 문 앞에서 진짜 주소로 한 번 더 제공처 규칙을 대 본다
  // (sendDual 이 올리기 전에 자리 주소로 이미 대 봤다 — 여기는 올린 뒤 주소가 바뀐 몫까지).
  const buildContent = () => contentOf(prep, currentAssets, elementContent);
  const bodyProblem = () => providerBodyProblem(prep, buildContent().content);
  if (shared) {
    const problem = bodyProblem();
    if (problem) { warn(problem); io.busy?.(false); return; }
    const recheck = () => recheckBeforePost(project.id, bill.key, currentSettings.model, currentSettings.resolution, route);
    const urls = [...currentAssets.map(a => a.url), ...elementContent.map(c => c?.image_url?.url)].filter((u): u is string => typeof u === 'string' && /^https?:\/\//.test(u));   // R2 주소만 셈(서버가 거른다) — 옛 data: 는 싣지 않는다
    if (!(await shared.ready(urls, recheck))) {
      warn(recheck() || '함께 보내는 모델이 보내기 전에 멈춰 이 모델도 보내지 않았습니다(과금 없음).');
      io.busy?.(false);
      return;
    }
  }

  // 보내기 직전 — 위의 기다림(업로드) 사이에 프로젝트가 지워졌거나 프로젝트 코드가 바뀌었으면(종료로 비워졌으면) 보내지 않는다.
  // 여기부터 요청을 띄울 때까지는 await 가 없다 — 확인한 코드 그대로 카드 · 요청에 찍힌다.
  {
    const why = recheckBeforePost(project.id, bill.key, currentSettings.model, currentSettings.resolution, route);
    if (why) { warn(why); io.busy?.(false); return; }
  }
  for (let i = 0; i < outputCount; i++) {
    const id = crypto.randomUUID();
    systemMessageIds.push(id);
    // 보낼 때의 프로젝트 코드를 메시지에 굽는다. 프로젝트의 코드는 나중에 바뀔 수 있고 시트에서 이름이
    // 바뀔 수도 있다 — 이 카드가 어디로 찍혔는지 · NCP 폴더를 되찾는 힌트다.
    useAppStore.getState().addMessage(project.id, { id, role: 'system', content: `영상 생성 시작... (${i + 1}/${outputCount})`, status: 'queued', promptText: plainText, promptHtml, usedSettings: currentSettings, usedAssets: thumbAssets, usedElementImages, usedCollection: boundCollectionOf(project.id), videoStorage: { project: bill.project, projectId: bill.id, projectKey: bill.key }, ...(bpAssetRefs ? { bpAssetRefs } : {}), ...(isAtlas ? { via: 'atlas' } : {}), ...(shared ? { pair: shared.pair } : {}) } as any);
  }
  io.sent?.();

  try {
    // Bind each element mention to its reference image via the BytePlus
    // positional marker [Image N]. N continues AFTER the panel images and is
    // computed fresh from the CURRENT panel here (never cached) — so trimming
    // the panel 8→7 shifts the asset to [Image 8] correctly. Multi-image
    // assets take consecutive numbers ([Image 8][Image 9]). Numbering walks
    // mentionedElements in the SAME order their images are appended to
    // content below, so labels and images line up exactly. The displayed pill
    // and stored promptText stay the bare name; only this API text changes.
    const { apiText, content } = buildContent();
    // HappyWan 은 아래 BytePlus 모양 대신 hwPayload(같은 content · 같은 설정에서 만든다)를 보낸다. content 는 그대로 둔다 — 카드의 에셋 수 ·
    // R2 붙잡기가 같은 목록을 읽는다.
    const outFmt = resolveOutputFormat(currentSettings.model, currentSettings.output_format, currentSettings.resolution);
    // Atlas 길(26.12.9~): 같은 content · 같은 설정에서 Atlas 모양으로(src/lib/atlas.ts — 원본 스키마 시험 tests/harness/atlas). 원천 길이 보냈을
    // omni_reference_task_type 도 같은 함수(refTaskTypeFor)로 구해 넘긴다. 못 보내는 조합이면(앞의 검사가 못 거른 것 — 예: HappyWan 편집 영상 여러 개)
    // 요청을 띄우지 않고, 이미 붙은 카드를 그 이유로 닫는다(나가지 않았으니 과금 없음). 작성 칸 잠금은 아래 finally 가 푼다.
    let atlasBody: Record<string, unknown> | undefined;
    if (isAtlas) {
      const ab = atlasPayload(currentSettings.model, currentSettings.mode, currentSettings, content,
        { outFmt, refTaskType: refTaskTypeFor(currentSettings.model, currentSettings.mode, content), videoSecs: videoSecsOf(currentAssets) });
      if (!ab.body) {
        for (const sid of systemMessageIds) useAppStore.getState().updateMessage(project.id, sid, { content: '영상 생성 실패', status: 'failed', error: ab.error || 'Atlas Cloud 로 보낼 수 없는 조합이에요.', endTime: Date.now(), charged: 'none' } as any);
        return systemMessageIds;
      }
      atlasBody = ab.body;
      if (ab.duration !== undefined) currentSettings.duration = ab.duration;   // Muse 편집 — 원본을 재서 정한 초(27.1.2~, 아래 메타 직통과 같게)
    }
    // MiniMax(26.12.12~): 같은 content · 같은 설정에서 MiniMax 모양으로(src/lib/minimax.ts). 못 보내는 조합이면 Atlas 와 같이 카드를 그 이유로 닫는다(나가지 않음 — 과금 없음).
    let mmBody: Record<string, unknown> | undefined;
    if (isMm) {
      const mb = mmPayload(currentSettings, content);
      if (!mb.body) {
        for (const sid of systemMessageIds) useAppStore.getState().updateMessage(project.id, sid, { content: '영상 생성 실패', status: 'failed', error: mb.error || 'MiniMax 로 보낼 수 없는 조합이에요.', endTime: Date.now(), charged: 'none' } as any);
        return systemMessageIds;
      }
      mmBody = mb.body;
    }
    // Kling(26.12.15~): 같은 content · 같은 설정에서 Kling 모양으로(src/lib/kling.ts — 모델 × 모드 규칙). 못 보내는 조합이면 카드를 그 이유로 닫는다(나가지 않음 — 과금 없음).
    // 넣은 영상 길이(패널에서 잰 값)를 같이 넘긴다 — 길이 검사와 시트의 넣은 영상 초. 실제로 나간 소리 · 멀티샷은 카드 기록(usedSettings)에 남긴다.
    let klBody: Record<string, unknown> | undefined;
    if (isKl) {
      const videoSecs = currentAssets.filter(a => a.type === 'video_url').map(a => Number(a.durationSec) || 0);
      const kb = klPayload(currentSettings, content, videoSecs, !!input.strictResolution);   // 에이전트만 안 되는 소리 · 멀티샷을 거절 — 화면은 패널이 잠가 보인 값으로
      if (!kb.body || !kb.used) {
        for (const sid of systemMessageIds) useAppStore.getState().updateMessage(project.id, sid, { content: '영상 생성 실패', status: 'failed', error: kb.error || 'Kling 으로 보낼 수 없는 조합이에요.', endTime: Date.now(), charged: 'none' } as any);
        return systemMessageIds;
      }
      klBody = { ...kb.body, kind: kb.kind, kl_in_sec: kb.used.inSec };
      currentSettings.audio_mode = kb.used.audio;
      currentSettings.generate_audio = kb.used.audio !== 'off';
      delete (currentSettings as { hdr?: unknown }).hdr;   // 12/15 시험판(4.0 HDR)에서 저장된 값 — 나가지 않으니 카드 기록에도 안 남긴다
      if (kb.used.multi_shot !== undefined) currentSettings.multi_shot = kb.used.multi_shot; else delete currentSettings.multi_shot;
    }
    // FLUX(26.12.25~): 같은 content · 같은 설정에서 FLUX 모양으로(src/lib/flux.ts). 못 보내는 조합이면 카드를 그 이유로 닫는다(나가지 않음 — 과금 없음).
    // 편집 길이는 원본을 재서 정한 초다 — 실제로 나간 초를 카드 기록(usedSettings)에 남긴다. model · fl_in_sec 은 앱 칸이라 서버가 떼고 보낸다(BFL 은 모르는 칸을 거절한다).
    let flBody: Record<string, unknown> | undefined;
    if (isFl) {
      const fb = flPayload(currentSettings, content, videoSecsOf(currentAssets));
      if (!fb.body || !fb.used) {
        for (const sid of systemMessageIds) useAppStore.getState().updateMessage(project.id, sid, { content: '영상 생성 실패', status: 'failed', error: fb.error || 'FLUX 로 보낼 수 없는 조합이에요.', endTime: Date.now(), charged: 'none' } as any);
        return systemMessageIds;
      }
      flBody = { ...fb.body, model: currentSettings.model, fl_in_sec: fb.used.inSec };
      currentSettings.duration = fb.used.duration;
    }
    // Muse Video 2(26.12.25~): 같은 content · 같은 설정에서 메타 모양으로(src/lib/meta.ts). 편집 길이는 원본을 재서 정한 초 — 실제로 나간 초를 카드 기록에 남긴다.
    let mtBody: Record<string, unknown> | undefined;
    if (isMt) {
      const mb = mtPayload(currentSettings, content, videoSecsOf(currentAssets));
      if (!mb.body || !mb.used) {
        for (const sid of systemMessageIds) useAppStore.getState().updateMessage(project.id, sid, { content: '영상 생성 실패', status: 'failed', error: mb.error || 'Muse Video 2 로 보낼 수 없는 조합이에요.', endTime: Date.now(), charged: 'none' } as any);
        return systemMessageIds;
      }
      mtBody = mb.body;
      currentSettings.duration = mb.used.duration;
    }
    const payload: any = isMt ? { ...mtBody, project: bill.project, project_id: bill.id } : isFl ? { ...flBody, project: bill.project, project_id: bill.id } : isAtlas ? { ...atlasBody, project: bill.project, project_id: bill.id } : isMm ? { ...mmBody, project: bill.project, project_id: bill.id } : isKl ? { ...klBody, project: bill.project, project_id: bill.id } : isHw ? hwPayload(currentSettings, content, outFmt, bill) : {
      model: currentSettings.model, content,
      generate_audio: currentSettings.return_last_frame ? false : currentSettings.generate_audio,
      ratio: currentSettings.ratio, duration: currentSettings.duration,
      resolution: currentSettings.resolution, watermark: false,
      // app-only fields; server.ts strips both before BytePlus + maps them to the task for credit
      // reporting. project_id 가 있으면 트래커가 그것으로 프로젝트를 찾아 '지금 이름' 으로 적는다.
      project: bill.project, project_id: bill.id,
    };
    // Only models that declare one send output_format at all — omitting it keeps every
    // 2.0 request byte-for-byte what it has always been.
    // User's pick when this model offers one, else the model's default. Models that
    // never declared a format still send nothing at all — unchanged requests.
    if (!isHw && !isAtlas && !isMm && !isKl && !isFl && !isMt) {
      if (outFmt) payload.output_format = outFmt;
      // The mode the user picked, stated outright. reference / edit / extend all travel as
      // the same reference_* role, so without this the API had to read the intent out of the
      // prompt's wording — meaning the mode dropdown never actually reached the server, and a
      // plainly-worded prompt in Edit Video quietly generated a brand-new clip instead.
      // Read from `content` (already fully built above, elements included) and from
      // `currentSettings` — the same constrained copy the rest of the payload uses — so the
      // declared task can't disagree with either the attachments or the ratio/duration
      // going with it. Nothing to assert → omitted, and the API infers as it always did.
      const refTask = refTaskTypeFor(currentSettings.model, currentSettings.mode, content);
      if (refTask) payload.omni_reference_task_type = refTask;
      if (currentSettings.return_last_frame) payload.return_last_frame = true;
      // 초안. 해상도는 applyTaskConstraints 가 이미 480p 로 바꿔 두었고, 초안을 모르는 모델이면
      // 거기서 draft 자체가 꺼진다. 나머지(모델·토큰 과금·트래커 보고)는 일반 생성과 똑같다.
      if (currentSettings.draft) payload.draft = true;
    }

    // Settings + assets are preserved after send so user can iterate quickly with same setup

    // charged: BytePlus 가 거절이라고 답했으면(4xx · 코드) 생성 전 거절이라 none, 서버가 끊김을 알려 왔으면 그 값(store ChatMessage.charged)
    const post = async (cardId: string): Promise<{ taskId?: string; error?: string; busy?: boolean; charged?: 'none' | 'unknown' }> => {
      // Muse 는 서버가 보내기 전에 넣은 영상을 규격에 맞추느라 몇 초 ~ 몇 분 걸린다 — 그 사이 카드를 지우면 연결을 끊는다(서버는 끊긴 요청을 메타 · Atlas 로 보내지 않는다 → 과금 없음).
      const stop = isMt || (isAtlas && modelProvider(currentSettings.model) === 'meta') ? new AbortController() : undefined;
      const watch = stop && setInterval(() => { if (!cardOf(cardId)) stop.abort(); }, 500);
      try { return await postOnce(stop?.signal); } finally { if (watch) clearInterval(watch); }
    };
    const postOnce = async (signal?: AbortSignal): Promise<{ taskId?: string; error?: string; busy?: boolean; charged?: 'none' | 'unknown' }> => {
      // 둘 같이 보내기는 짝 id 를 헤더로만 싣는다(서버 시트 보고용) — 몸통에 넣지 않는다(BytePlus 몸통은 그대로 넘어갈 수 있다).
      const res = await fetch(isAtlas ? '/api/atlas/tasks' : taskApiBase(currentSettings.model), { method: 'POST', headers: { 'Content-Type': 'application/json', ...(shared ? { 'x-seedance-pair': shared.pair.id } : {}) }, body: JSON.stringify(payload), ...(signal ? { signal } : {}) });
      const text = await res.text();
      let data; try { data = JSON.parse(text); } catch { return { error: res.status === 413 ? '파일 크기 초과 (이미지 개당 30MB, 전체 64MB 이하)' : `서버 응답 오류 (${res.status})`, ...(res.status === 413 ? { charged: 'none' as const } : {}) }; }
      if (!res.ok || (data.code !== undefined && data.code !== 0)) {
        const charged = data.charged === 'none' || data.charged === 'unknown' ? data.charged : (res.ok || (res.status >= 400 && res.status < 500)) ? 'none' as const : undefined;
        // HappyWan 은 대기열 줄 서기를 타지 않는다 — 알리바바는 동시 한도를 넘으면 거절하지 않고 PENDING 으로 받는다. 429 는 초당 한도 · 할당량이라
        // 생성 전 거절(과금 없음)로 카드에 남기고, 사람이 잠시 뒤 다시 보낸다.
        // FLUX(26.12.25~)는 동시 한도를 넘으면 429 로 거절한다(작업이 안 생김 · 과금 없음) — BytePlus 처럼 줄에 세운다(줄은 따로).
        // Muse Video 2(26.12.25~)의 429 는 팀이 같이 쓰는 분당 요청 한도다 — 역시 작업이 안 생기므로 줄에 세워 저절로 다시 보낸다.
        return { error: byteplusErrorText(data), busy: (!offBp || isFl || isMt) && isLineFull(res.status, data), ...(charged ? { charged } : {}) };
      }
      const taskId = data.id || data.data?.task_id;
      return taskId ? { taskId } : { error: 'Task ID를 받지 못했습니다.' };
    };
    const started = (sysMsgId: string, taskId: string) => {
      const refs = content.filter(c => isAssetUri(c?.[c?.type]?.url)).length;
      const sentText = isAtlas || isFl || isMt ? String(payload?.prompt ?? '') : isMm ? String(payload?.content?.[0]?.text ?? apiText) : isKl ? String(payload?.prompt ?? payload?.contents?.[0]?.text ?? apiText) : isHw ? String(payload?.input?.prompt ?? apiText) : apiText;   // 카드에는 실제로 나간 글
      useAppStore.getState().updateMessage(project.id, sysMsgId, { content: `Task 생성 완료. ID: ${taskId}`, taskId, status: 'running', startTime: Date.now(), charged: undefined, canceled: undefined, usedSettings: currentSettings, usedAssets: thumbAssets, usedElementImages, promptText: plainText, promptHtml, ...(sentText !== plainText ? { apiPrompt: sentText } : {}), bpFix: undefined, ...(refs ? { bpAssetRefs: refs } : {}) } as any);
      // taskId 는 받자마자 디스크에(1.5초 미루지 않는다) — 그 사이 앱이 죽으면 과금된 작업이 id 없는 카드로 남아 '모름' 으로 닫힌다(26.12.08~, 시댄스도 같이).
      void flushPersist();
      useAppStore.getState().pollTask(project.id, sysMsgId, taskId);
    };
    const failed = (sysMsgId: string, error: string, charged?: 'none' | 'unknown') =>
      useAppStore.getState().updateMessage(project.id, sysMsgId, { content: '영상 생성 실패', status: 'failed', error, endTime: Date.now(), bpFix: undefined, charged } as any);
    // ── 막히면 고쳐서 같은 카드로 다시(26.11.24~, 사용자 "오류 뜨면 … 자동으로 인증 날려준다고 뜨면 되지 않을까 기다리라고" — 완전 자동을 고름) ──
    //   face: 실사 얼굴(PrivacyInformation, 이미지) → 그 칸 사진을 인증(레퍼런스 칸 방패와 같은 certifyPhoto · @이름 이면 그 인물 registerElement)
    //   gone: 'asset … is not found'(보관함 정리 · 만료로 지워진 에셋, 11/24 실측 문구) → 그 에셋을 쓰던 라이브러리 사진을 '없어짐' 으로 두고 다시 등록
    //   → Active 가 되면 그 항목만 asset:// 로 바꿔 같은 카드로 다시 보낸다. 둘 다 생성 전 동기 400 이라 막힌 쪽은 과금이 없다.
    //   BytePlus 는 막힌 칸을 하나씩(content[N]) 알려 주므로 칸마다 되풀이한다(MAX_FIX 번까지). 원본 없는 칸 · 개인판은 고치지 않는다.
    //   모드와 상관없다 — 첫 프레임 · 첫/끝 · 레퍼런스 · Edit · Extend 모두 같은 content(보내는 사본, 프레임은 Start→End 로 줄 세운 뒤)를 읽는다.
    //   뒤에서 돈다 — 화면의 보내기 · 에이전트 작업함은 기다리지 않는다. 카드의 '취소' 를 누르면(status failed) 다시 보내지 않는다.
    //   카드 여럿(출력 개수)이 같은 칸에 막히면 고치기는 한 번(fixing), 다시 보내기는 카드마다.
    // 칸마다 한 번씩 — 실린 사진 · 영상 수만큼(최소 6 · 최대 16). Extend Video 는 영상이 10개까지라 6 으로 묶으면 7번째부터 못 고쳤다(11/24).
    const MAX_FIX = Math.min(16, Math.max(6, content.filter(c => c?.type === 'image_url' || c?.type === 'video_url').length));
    const FIX_WAIT_MS = 180_000;
    type Src = { elementId?: string; imageId?: string; cacheId?: string; asset?: Asset; name: string };
    const srcOf = (index: number): Src | null => {
      const k = index - 1;
      if (k < 0) return null;
      if (k < currentAssets.length) { const a = currentAssets[k]; return a.cacheId ? { asset: a, cacheId: a.cacheId, name: a.file_name || '사진' } : null; }
      const e = elementSrc[k - currentAssets.length];
      return e ? { elementId: e.elementId, imageId: e.imageId, name: e.name } : null;
    };
    const fixPlan = (err: string) => {
      if (PERSONAL || offBp) return null;   // 자동 인증 · 에셋 다시 등록은 BytePlus 것이다
      const m = /content\[(\d+)\]/.exec(err);
      let index: number;
      if (m) index = Number(m[1]);
      else {
        // 칸 번호가 없는 문구(문서 error-codes 의 예시 문구엔 없다 — 사진은 실측에서 'content[1]' 이 왔다) — 그 종류의 칸(에셋 아닌 것)이 하나뿐이면 그 칸.
        // 둘 이상이면 어느 것인지 모르니 고치지 않는다(엉뚱한 사진을 등록하지 않게).
        const kind = /InputVideo|input video/i.test(err) ? 'video_url' : /InputImage|input image/i.test(err) ? 'image_url' : '';
        const cands = kind ? content.map((c, i) => ({ c, i })).filter(({ c, i }) => i > 0 && c?.type === kind && !isAssetUri(c?.[kind]?.url)) : [];
        if (cands.length !== 1) return null;
        index = cands[0].i;
      }
      const t = content[index]?.type;
      if (t !== 'image_url' && t !== 'video_url') return null;
      const gone = /asset\s+(asset-[A-Za-z0-9._-]+)\s+is\s+not\s+found/i.exec(err);
      const face = /PrivacyInformation|real person/i.test(err);
      if (!gone && !face) return null;
      const src = srcOf(index);
      if (!src) return null;
      if (t === 'video_url' && !src.asset) return null;   // 영상은 패널 칸만(@이름 은 사진뿐)
      const n = content.slice(1, index + 1).filter(c => c.type === t).length;
      return { index, src, kind: (gone ? 'gone' : 'face') as 'gone' | 'face', goneId: gone?.[1], label: `[${t === 'video_url' ? 'Video' : 'Image'} ${n}] ${src.name}` };
    };
    // 실사 얼굴인데 자동 인증을 시작할 수 없는 칸 — 카드에 이유를 남긴다(없으면 카드는 '재생성하면 자동 인증' 이라고 말한다).
    const whyNoFix = (err: string) => (!PERSONAL && !isHw && !isMm && !isKl && !isFl && !isMt && /PrivacyInformation|real person/i.test(err) && !err.includes('[자동 인증 못 함]')
      ? `${err}\n\n[자동 인증 못 함] 어느 사진 · 영상인지 알 수 없거나 이 PC 에 원본이 없는 칸이에요 — 그 칸을 파일로 다시 넣고 재생성(✦)해 주세요.` : err);
    const markGone = (id: string) => {
      const now = Date.now();
      const patches = useAppStore.getState().elementAssets.flatMap(el => el.images.flatMap(im => Object.entries(im.bpAssets || {})
        .filter(([, e]) => e?.id === id)
        .map(([scope]) => ({ elementId: el.id, imageId: im.id, scope, entry: { status: 'failed' as const, error: '에셋이 BytePlus 에서 없어졌어요(보관함 정리 · 만료) — 다시 등록해요', at: now } }))));
      if (patches.length) useAppStore.getState().setElementImageBp(patches);
    };
    // 그 사진(라이브러리 카드의 사진)이 이 프로젝트에서 Active 가 될 때까지 — 고치기를 시작한 뒤의 '실패' 만 끝으로 본다(그 전 기록은 지난 것).
    const waitActive = async (elementId: string, pick: (im: ElementImage) => boolean, since: number): Promise<{ url?: string; error?: string }> => {
      const t0 = Date.now();
      kickBpPoll(1500);
      while (Date.now() - t0 < FIX_WAIT_MS) {
        const scope = knownBpScope();
        const img = useAppStore.getState().elementAssets.find(e => e.id === elementId)?.images.find(pick);
        if (!img) return { error: '인물 사진이 라이브러리에서 지워졌어요' };
        const u = assetUrlFor(img, scope);
        if (u) return { url: u };
        const e = bpEntryOf(img, scope);
        if (e?.status === 'failed' && e.at > since) return { error: e.error || '등록 실패' };
        await new Promise(r => setTimeout(r, 1000));
      }
      return { error: '3분 안에 인증이 끝나지 않았어요' };
    };
    const fixItem = async (plan: NonNullable<ReturnType<typeof fixPlan>>): Promise<{ ok: boolean; why?: string }> => {
      // 영상(v2v 인물) — 라이브러리 없이 게이트웨이에 Video 에셋으로(lib/bp-certify certifyVideo). 지워진 에셋이면 기억을 지우고 다시.
      if (content[plan.index]?.type === 'video_url') {
        if (plan.goneId) forgetVideoAsset(plan.goneId);
        const r = await certifyVideo(plan.src.asset!, { waitMs: FIX_WAIT_MS });
        if (!r.ok || !r.url) return { ok: false, why: r.message };
        const it = content[plan.index];
        content[plan.index] = { ...it, video_url: { url: r.url } };
        return { ok: true };
      }
      if (plan.goneId) markGone(plan.goneId);
      const since = Date.now();
      let elementId = plan.src.elementId, pick: (im: ElementImage) => boolean;
      if (plan.src.asset) {
        const r = await certifyPhoto(plan.src.asset, project.id);
        if (!r.elementId) return { ok: false, why: r.message };
        elementId = r.elementId;
        pick = (im) => isPhotoOf(im, plan.src.cacheId);   // 화소가 같은 다른 파일일 수 있다 — 바이트로만 찾으면 '지워졌어요' 로 잘못 끝난다
      } else {
        const r = await registerElement(plan.src.elementId!);
        if (!r.ok && !/등록 중|이미 등록/.test(r.message)) return { ok: false, why: r.message };
        const imageId = plan.src.imageId;
        pick = (im) => im.id === imageId;
      }
      const w = await waitActive(elementId!, pick, since);
      if (!w.url) return { ok: false, why: w.error };
      const it = content[plan.index];
      content[plan.index] = { ...it, image_url: { url: w.url } };
      return { ok: true };
    };
    const fixing = new Map<number, Promise<{ ok: boolean; why?: string }>>();
    const cardOf = (sysMsgId: string) => useAppStore.getState().projects.find(p => p.id === project.id)?.messages.find(m => m.id === sysMsgId);
    // 아직 못 보낸 카드의 R2 파일을 붙잡는다 — ×N 카드는 같은 주소를 쓰는데, 먼저 끝난 카드가 지우면 기다리던 카드가 실패한다(server holdR2).
    const hold = (id: string, release?: 'sent' | 'end') => {
      const urls = release ? [] : content.map(c => c?.[c?.type]?.url).filter((u: any) => typeof u === 'string');
      if (!release && !urls.length) return;
      fetch('/api/r2-hold', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, urls, release }) }).catch(() => { /* 놓쳐도 하루 뒤 저절로 지워진다 */ });
    };
    // 대기열이 꽉 참(429 — 생성 전 거절 · 과금 없음, 26.11.25~ lib/busy-line): 실패시키지 않고 줄에 세워 자리가 나면 같은 카드로 보낸다.
    // 보내기 직전 확인(프로젝트 · 코드 · 권한)은 물어볼 때마다. 취소하면(카드 '취소') 더 보내지 않는다.
    const waitTurn = (sysMsgId: string, error: string) => {
      const who = isFl ? 'FLUX' : isMt ? '메타' : 'BytePlus';
      const mark = (tries: number) => useAppStore.getState().updateMessage(project.id, sysMsgId, {
        status: 'queued', error: undefined, content: isFl ? 'FLUX 동시 작업이 꽉 참 — 자리가 나면 저절로 보냄' : isMt ? '메타 분당 요청 한도에 걸림 — 풀리면 저절로 보냄' : 'BytePlus 대기열이 꽉 참 — 자리가 나면 저절로 보냄',
        bpFix: { kind: 'busy', label: '', at: Date.now(), tries },
      } as any);
      mark(1);
      hold(sysMsgId);
      joinLine({
        left: (sent) => { if (sent || (cardOf(sysMsgId) as any)?.bpFix?.kind !== 'face' && (cardOf(sysMsgId) as any)?.bpFix?.kind !== 'gone') hold(sysMsgId, sent ? 'sent' : 'end'); },   // 줄에서 자동 인증으로 넘어갔으면 그쪽이 이어서 붙잡는다
        wanted: () => { const m = cardOf(sysMsgId) as any; return !!m && m.status === 'queued' && m.bpFix?.kind === 'busy'; },
        tell: (n) => mark(n + 1),
        giveUp: () => failed(sysMsgId, `${error}\n\n[대기열] 6시간 동안 자리가 나지 않아 그만 기다렸어요(거절된 요청은 과금이 없어요).`, 'none'),
        attempt: async () => {
          // 보내는 동안 앱이 꺼지면 받아졌는지 모른다(같은 요청을 거르는 번호가 없다). 보내기 전에 디스크에 적어 두면 다시 켤 때 '과금 없음' 으로 잘못 말하지 않는다.
          const waiting = () => { const m = cardOf(sysMsgId) as any; return !!m && m.status === 'queued' && m.bpFix?.kind === 'busy'; };
          useAppStore.getState().updateMessage(project.id, sysMsgId, { bpFix: { ...(cardOf(sysMsgId) as any)?.bpFix, sending: true } } as any);
          try { await flushPersist(); } catch { /* 저장이 안 돼도 보낸다 */ }
          if (!waiting()) return 'end';
          const why = recheckBeforePost(project.id, bill.key, currentSettings.model, currentSettings.resolution);
          if (why) { failed(sysMsgId, `${why}\n\n(${who} 대기열을 기다리던 중이었어요 — 거절된 요청은 과금이 없어요)`, 'none'); return 'end'; }
          try {
            const r = await post(sysMsgId);
            if (r.taskId) { started(sysMsgId, r.taskId); return 'sent'; }
            // 답을 기다리는 사이 사람이 취소했다 — 줄 · 자동 인증으로 되돌리지 않는다(되돌리면 취소한 카드가 나중에 나가 과금된다, 12/25 검수).
            if (!waiting()) {
              if (r.charged !== 'unknown' && (cardOf(sysMsgId) as any)?.canceled === 'waiting') useAppStore.getState().updateMessage(project.id, sysMsgId, { charged: 'none', error: WAIT_CANCELED_TEXT } as any);
              return 'end';
            }
            if (r.busy) return 'busy';
            if (fixPlan(r.error!)) { void recover(sysMsgId, r.error!); return 'end'; }
            failed(sysMsgId, whyNoFix(r.error!), r.charged);
          } catch (e: any) { if (waiting()) failed(sysMsgId, e?.message || String(e)); }
          return 'end';
        },
      }, isFl ? 'bfl' : isMt ? 'meta' : 'byteplus');
    };
    const recover = async (sysMsgId: string, firstError: string) => {
      let err = firstError, left: 'sent' | 'end' | 'line' = 'end', ch: 'none' | 'unknown' | undefined = 'none';   // 처음 막힘은 생성 전 거절
      hold(sysMsgId);
      try {
        for (let n = 0; n < MAX_FIX; n++) {
          const plan = fixPlan(err);
          if (!plan) break;
          useAppStore.getState().updateMessage(project.id, sysMsgId, {
            status: 'queued', error: undefined,
            content: plan.kind === 'face' ? `실사 얼굴 — ${plan.label} 인증 중` : `에셋이 지워짐 — ${plan.label} 다시 등록 중`,
            bpFix: { kind: plan.kind, label: plan.label, at: Date.now() },
          } as any);
          let p = fixing.get(plan.index);
          if (!p) {
            const mine: Promise<{ ok: boolean; why?: string }> = fixItem(plan);
            p = mine;
            fixing.set(plan.index, mine);
            mine.finally(() => { if (fixing.get(plan.index) === mine) fixing.delete(plan.index); }).catch(() => { /* 기다리는 쪽(아래 await)이 받는다 */ });
          }
          const fixed = await p;
          const card = cardOf(sysMsgId);
          if (!card || card.status === 'failed') return;   // 사람이 취소했거나 카드를 지움 — 다시 보내지 않는다
          if (!fixed.ok) { failed(sysMsgId, `${err}\n\n[자동 인증 못 함] ${fixed.why || ''}`, ch); return; }
          // 다시 보내기 직전에도 처음 보낼 때와 같은 확인(26.11.24~) — 인증을 기다린 몇십 초 ~ 몇 분 사이 프로젝트가 지워졌거나 코드가 바뀌었거나
          // 종료됐거나 모델 · 4K 권한이 풀렸으면 보내지 않는다(그 사이 바뀐 코드로 과금되지 않게). 인증은 끝났으니 재생성하면 에셋으로 나간다.
          const why = recheckBeforePost(project.id, bill.key, currentSettings.model, currentSettings.resolution);
          if (why) { failed(sysMsgId, `${why}\n\n(자동 인증은 끝났어요 — 확인한 뒤 재생성(✦)하면 인증된 사진으로 나가요)`, ch); return; }
          const r = await post(sysMsgId);
          if (r.taskId) { left = 'sent'; started(sysMsgId, r.taskId); return; }
          if (cardOf(sysMsgId)?.status !== 'queued') return;   // 보내는 사이 취소했거나 카드를 지움 — 줄 · 인증으로 되돌리지 않는다
          if (r.busy) { left = 'line'; waitTurn(sysMsgId, r.error!); return; }
          err = r.error || '알 수 없는 오류'; ch = r.charged;
        }
        failed(sysMsgId, whyNoFix(err), ch);
      } catch (e: any) { failed(sysMsgId, `${err}\n\n[자동 인증 못 함] ${e?.message || e}`, ch); }
      finally { if (left !== 'line') hold(sysMsgId, left); }   // 줄에 섰으면 줄이 이어서 붙잡는다
    };

    await Promise.allSettled(systemMessageIds.map(async (sysMsgId) => {
      try {
        const r = await post(sysMsgId);
        if (r.taskId) { started(sysMsgId, r.taskId); return; }
        if (r.busy) { waitTurn(sysMsgId, r.error!); return; }
        if (fixPlan(r.error!)) { void recover(sysMsgId, r.error!); return; }
        failed(sysMsgId, whyNoFix(r.error!), r.charged);
      } catch (error: any) {
        failed(sysMsgId, error.message);
      }
    }));
  } catch (error: any) {
    systemMessageIds.forEach(id => useAppStore.getState().updateMessage(project.id, id, { content: '영상 생성 실패', status: 'failed', error: error.message, endTime: Date.now() }));
  } finally { io.busy?.(false); }
  // 만든 카드 id — 에이전트 작업함이 진행을 따라가는 데 쓴다. 위에서 멈춘 경우는 undefined.
  return systemMessageIds;
}

/* ─── 두 모델 같이 보내기(26.12.18~) ─── */
// 글 하나 · 레퍼런스 한 벌을 두 모델(예: Seedance 2.6 + HappyWan · Seedance + MiniMax)에 한 번에 보낸다. 요청은 모델마다 한 모델 보내기와 똑같이
// 만든다(prepareSend → executeSend). sendRequest 를 두 번 부르지 않는 까닭: 잠금이 따로 놀고 · A 가 나가 과금된 뒤 B 가 검사에 걸리고 ·
// 4K 되쓰기에 B 값이 들어가고 · 같은 파일을 두 번 올리고 · 먼저 끝난 쪽이 같이 쓰는 R2 파일을 지우고 · 길 묻기 · R2 확인을 두 번 한다.
// 순서: ① 개인판 길 · 키 한 번 → ② 두 모델 검사(하나라도 막히면 아무것도 하지 않는다) → ③ 개인판 R2 한 번 → ④ 둘을 같이 — 올리기는 한 번 ·
// 24시간 서명, 둘 다 올리기를 마치면 R2 를 붙잡고 둘 다 보내기 직전 확인 → A 카드 · 요청 → B 카드 · 요청 → ⑤ 첫 요청이 다 끝나면 붙잡기를 놓는다.
// 잠금(io.busy)은 처음 · 끝 한 번씩(부르는 쪽 sendLock) — 안쪽은 건드리지 않는다. 4K 되쓰기는 A 만. 카드는 모델마다 N개(A 의 출력 개수) — 모든 카드에 pair.
// 한쪽 요청이 거절되면 그쪽 카드만 실패로 닫힌다(과금 칸은 평소대로). 옴니는 빠진다. settingsB 는 부르는 쪽이 settingsForModel 로 맞춘 B 설정.
export async function sendDual(inA: SendInput, settingsB: GenerationSettings, io: SendIO): Promise<{ ids: string[]; pairId: string } | undefined> {
  io.busy?.(true);
  try {
    if (modelProvider(inA.settings.model) === 'gemini' || modelProvider(settingsB.model) === 'gemini') {
      io.warn('Omni(구글)는 두 모델 같이 보내기를 할 수 없어요 — 한 모델로 보내 주세요.');
      return;
    }
    const inB: SendInput = { ...inA, settings: { ...settingsB, output_count: inA.settings.output_count }, writeBack4k: false };
    const sides = [inA, inB] as const;
    const named = (i: 0 | 1, msg: string) => `${MODELS.find(m => m.id === sides[i].settings.model)?.name || sides[i].settings.model}: ${msg}`;

    // ① 개인판 — 보내는 길 · 키를 한 번만 묻는다(두 검사가 같은 길을 본다)
    if (PERSONAL && !(await syncPersonalRoute(io.warn))) return;

    // ② 두 모델 검사. 알림은 모아 두었다가 — 막힌 쪽 것만 알리거나(그때는 아무것도 하지 않았다), 둘 다 지나가면 다 알린다(예: 4K 를 낮춰 보냄).
    const notes: string[][] = [[], []];
    const prepIo = (i: 0 | 1): SendIO => ({ warn: (msg) => notes[i].push(named(i, msg)) });
    const pA = await prepareSend(inA, prepIo(0), true);
    if (!pA || pA.kind !== 'send') { notes[0].forEach(n => io.warn(n)); return; }
    const pB = await prepareSend(inB, prepIo(1), true);
    if (!pB || pB.kind !== 'send') { notes[1].forEach(n => io.warn(n)); return; }
    // 제공처 몸통 규칙 — 올리기 전에(못 나가는데 R2 에 올려 두지 않게). 걸리면 그쪽 까닭만 알리고 아무것도 하지 않는다.
    for (const [i, p] of [[0, pA], [1, pB]] as const) {
      const why = providerBodyProblemBeforeUpload(p);
      if (why) { notes[i].forEach(n => io.warn(n)); io.warn(named(i, why)); return; }
    }

    // ③ 개인판 R2 — 한 번만
    if (PERSONAL && (needsR2(pA.currentAssets, pA.mentionedElements) || needsR2(pB.currentAssets, pB.mentionedElements)) && !(await personalR2Ready())) {
      io.warn(R2_NEEDED_MSG);
      return;
    }
    [...notes[0], ...notes[1]].forEach(n => io.warn(n));
    if (pA.writeBack !== undefined) useAppStore.getState().updateProjectSettings(pA.project.id, { resolution: pA.writeBack });

    // ④ 둘을 같이
    const pairId = `pair-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    const pair = { id: pairId, models: [pA.settings.model, pB.settings.model] as [string, string] };
    // R2 붙잡기(server /api/r2-hold — 자동 고치기 · 대기열의 hold 와 같은 길). 먼저 나간 쪽 작업이 빨리 끝나 같이 쓰는 파일을 지우면 뒤에 나가는 쪽이
    // '파일을 못 받음' 으로 실패한다. 서버가 열쇠 하나에 64개까지 받으니 나눠 붙잡는다. 보내기 전에 서버에 닿아야 해서 기다린다(3초까지).
    const holdIds: string[] = [];
    const holdJobs: Promise<unknown>[] = [];
    const r2Hold = (body: { id: string; urls: string[]; release?: 'end' }) =>
      fetch('/api/r2-hold', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).catch(() => { /* 놓쳐도 하루 뒤 저절로 지워진다 */ });
    const holdAll = async (urls: string[]) => {
      const uniq = [...new Set(urls)];
      const jobs: Promise<unknown>[] = [];
      for (let k = 0; k * 64 < uniq.length; k++) {
        const id = `${pairId}-${k}`;
        holdIds.push(id);
        const job = r2Hold({ id, urls: uniq.slice(k * 64, k * 64 + 64) });
        jobs.push(job); holdJobs.push(job);
      }
      if (jobs.length) await Promise.race([Promise.all(jobs), new Promise(r => setTimeout(r, 3000))]);
    };
    // 문 — 둘 다 올리기를 마치고 오면 붙잡고 · 둘 다 보내기 직전 확인을 한 뒤 A 를 연다. B 는 A 가 카드를 붙인 뒤에 연다(카드 순서 A → B).
    // 한쪽이 문에 오지 않고 끝나면(올리기 실패 등) 다른 쪽도 열지 않는다.
    const at: ({ urls: string[]; recheck: () => string } | undefined)[] = [undefined, undefined];
    let goA!: (go: boolean) => void, goB!: (go: boolean) => void;
    const gate = [new Promise<boolean>(r => { goA = r; }), new Promise<boolean>(r => { goB = r; })];
    const ready = (i: 0 | 1) => async (urls: string[], recheck: () => string): Promise<boolean> => {
      at[i] = { urls, recheck };
      const [a, b] = at;
      if (a && b) {
        await holdAll([...a.urls, ...b.urls]);
        if (a.recheck() || b.recheck()) { goA(false); goB(false); } else goA(true);
      }
      return gate[i];
    };
    const r2 = new Map<string, Promise<unknown>>(), el = new Map<string, Promise<unknown>>(), once = new Map<string, Promise<unknown>>();
    let sentOnce = false;
    const said = new Set<string>();   // 같이 쓰는 파일이 못 올라가면 두 쪽이 같은 글을 낸다 — 한 번만
    const runIo = (i: 0 | 1): SendIO => ({
      warn: (msg) => { if (said.has(msg)) return; said.add(msg); io.warn(named(i, msg)); },
      sent: () => { if (i === 0) goB(true); if (!sentOnce) { sentOnce = true; io.sent?.(); } },
    });
    const runs = [
      executeSend(pA, runIo(0), { pair, r2, el, once, ready: ready(0) }).finally(() => goB(false)),   // A 가 카드 없이 끝났으면 B 도 보내지 않는다
      executeSend(pB, runIo(1), { pair, r2, el, once, ready: ready(1) }).finally(() => goA(false)),   // B 가 문에 오지 않고 끝났으면 A 도
    ];
    const done = await Promise.allSettled(runs);
    // ⑤ 첫 요청이 다 끝났다 — 만들어진 작업은 서버가 따로 세고, 대기열 · 자동 고치기로 간 카드는 제 것을 붙잡았다. 놓기는 1분 뒤 지우는 쪽('end')으로 —
    // 카드의 붙잡기 요청보다 먼저 닿아도 파일이 남게.
    await Promise.allSettled(holdJobs);   // 3초를 넘겨 늦게 닿는 붙잡기가 놓기보다 뒤에 오면 영영 안 놓인다 — 닿은 뒤에 놓는다
    for (const id of holdIds) void r2Hold({ id, urls: [], release: 'end' });
    const ids: string[] = [];
    done.forEach((r, i) => {
      if (r.status === 'fulfilled') ids.push(...(r.value || []));
      else io.warn(named(i as 0 | 1, r.reason?.message || String(r.reason)));
    });
    return ids.length ? { ids, pairId } : undefined;
  } finally { io.busy?.(false); }
}

/* ─── Gemini Omni Flash send (separate provider, sync) ─── */
// /api/gemini/generate holds ~30-40s and returns a cached .mp4 URL. No BytePlus
// task/poll — the message goes running → (awaited) → succeeded. Panel images
// (max 10) ride as inline base64; ratio→aspect(16:9|9:16), duration→"Ns"(모델 범위 — 1.2 는 3-15),
// thinking always high, task always explicit (no Unspecified). Seedance path untouched.
async function sendOmni(input: SendInput, bill: { project: string; id: string; key: string }, io: SendIO): Promise<string[] | undefined> {
  const { warn } = io;
  const projectId = input.projectId;
  const assets = input.assets;   // ★ 이름을 따로 — 아래 Omni 요청의 지역 변수 input 과 겹친다(그 블록 안에서 input 을 읽으면 TDZ)
  let sentIds: string[] | undefined;   // 만든 카드 id (에이전트 작업함용)
  const promptHtml = input.promptHtml;
  const userPrompt = getPlainText(promptHtml);
  const s = input.settings;
  const box = document.createElement('div');
  box.innerHTML = promptHtml;

  // @element mentions — shared across the image tasks
  const mentionedElementIds: string[] = [];
  { const seen = new Set<string>(); box.querySelectorAll('.element-pill').forEach(p => { const id = p.getAttribute('data-element-id'); if (id && !seen.has(id)) { seen.add(id); mentionedElementIds.push(id); } }); }
  const elementById = new Map(useAppStore.getState().elementAssets.map(e => [e.id, e] as const));
  const mentionedElements = mentionedElementIds.map(id => elementById.get(id)).filter(Boolean) as ElementAssetT[];

  // Resolved against THIS model — a stored task the selected model doesn't offer (1.1's
  // Extend on the Flash preview) must never reach the wire. The API validates the request
  // schema, not the model, so it would accept 'extend' addressed to the preview and we
  // would only find out from the output. Never read s.omniTask raw on the send path.
  const task = resolveOmniTask(s.model, s.omniTask);
  // `resolution` for a model that offers more than one, clamped by the 4K grant.
  // Used by every Omni task including edit/extend — verified 2026-08-28 that BOTH honour
  // it (360p source + resolution:'1080p' returned 1920x1080). They reject aspect_ratio,
  // which is what made "geometry comes from the source" look true for resolution too;
  // omitting it actually caps the output at 720p, so a 4K source came back 720p.
  const omniResolution = (): string | undefined => {
    if (modelResolutions(s.model).length <= 1) return undefined;
    const st = useAppStore.getState();
    return clampResolution(s.model, s.resolution, isFourKAllowed(billingOf(st, projectId)));
  };
  // Element @mentions only mean something for reference_to_video, where they become
  // <IMAGE_REF_N>. Switching the task clears the ASSETS but not the PROMPT, so a pill
  // outlives the task it was written for — and the failure was silent in both directions:
  // image_to_video with no start frame quietly promoted the element's image TO the start
  // frame, and edit dropped it while leaving the bare element name sitting in the
  // instruction text. Mirrors the Seedance guard in handleSend (mode !== reference/edit).
  if (mentionedElements.length > 0 && task !== 'reference_to_video') {
    warn(`어셋 멘션은 Reference to Video에서만 레퍼런스로 전송됩니다.\n(현재 ${OMNI_TASK_LABELS[task] || task})\nReference to Video로 바꾸거나 프롬프트의 어셋 멘션을 지워주세요.`);
    return;
  }
  // Read a cached IMAGE as {base64,mime}. (Edit's source video skips this: the server
  // reads it straight off the media-cache disk by id — see _uploadCacheId below.)
  const readCacheB64 = async (cacheId?: string, rawUrl?: string): Promise<{ data: string; mime: string } | null> => {
    let dataUrl = '';
    if (cacheId) { try { dataUrl = await readCacheAsDataUrl(cacheId); } catch { /* fall through */ } }
    if (!dataUrl && typeof rawUrl === 'string' && rawUrl.startsWith('data:')) dataUrl = rawUrl;
    const m = dataUrl.match(/^data:([^;]+);base64,(.*)$/);
    return m ? { data: m[2], mime: m[1] } : null;
  };
  const videoMimeOf = (fn?: string) => { const n = (fn || '').toLowerCase(); return n.endsWith('.mov') ? 'video/quicktime' : n.endsWith('.webm') ? 'video/webm' : n.endsWith('.mpeg') || n.endsWith('.mpg') ? 'video/mpeg' : n.endsWith('.wmv') ? 'video/x-ms-wmv' : n.endsWith('.3gp') || n.endsWith('.3gpp') ? 'video/3gpp' : n.endsWith('.flv') ? 'video/x-flv' : 'video/mp4'; };

  let payload: any;
  let usedImgAssets: any[] = [];
  let usedElementImages: any[] = [];

  if (task === 'extend') {
    // ── Extend Video: 1 source VIDEO → appends to its end ────────────────────────────
    // Same asset shape as Edit on purpose — 1 clip, no images — so Extend never touches
    // the reference/element path. Measured 2026-08-28: response_format.duration is the
    // number of seconds to APPEND (10s source + '3s' → 13.0s), aspect_ratio is REJECTED
    // outright ("Aspect ratio cannot be set in response format for extend task"), and
    // `resolution` IS honoured — omitting it caps the output at 720p regardless of the
    // source, so it must be sent. Source clip must be <= 30s; output tops out at 40s.
    const video = assets.find((a: any) => a.type === 'video_url');
    if (!video) { warn('Extend Video는 이어붙일 원본 영상 1개가 필요합니다. 아래 에셋 영역에서 영상을 올려주세요.'); return; }
    if (!video.cacheId) { warn('원본 영상 캐시를 찾지 못했습니다. 영상을 다시 올려주세요.'); return; }
    // The API refuses a source over 30s outright ("Videos longer than 30s are not supported
    // for extension."), and Omni's call is synchronous — sending anyway costs the user a
    // ~30s wait for a certain failure. Measured 2026-08-28: 30.016s passed, 33.0s did not.
    {
      const srcCap = modelExtendMaxSrcSec(s.model);
      const d = (video as any).durationSec;
      if (srcCap !== undefined && typeof d === 'number' && d > srcCap) {
        warn(`원본이 ${d.toFixed(1)}초입니다 — ${srcCap}초를 넘는 영상은 이어붙일 수 없습니다.
(만들 수 있는 최대 길이는 ${modelExtendMaxOutSec(s.model)}초입니다.)`);
        return;
      }
    }
    if (!userPrompt.trim()) { warn('이어서 무슨 일이 일어날지 설명을 입력해주세요. (예: 그대로 걸어가 문을 연다)'); return; }
    if (assets.some((a: any) => a.type === 'image_url')) { warn('Extend Video는 이미지를 사용하지 않습니다. 원본 영상 1개만 남겨주세요.'); return; }
    // Continuation instruction over 1 clip — no positional markers exist for this task,
    // so strip any Seedance [Image/Video/Audio N] a stray panel mention would leave behind.
    const extText = userPrompt.replace(/\[(?:Image|Video|Audio) \d+\]\s*/g, '').trim();
    const [addLo, addHi] = modelExtendAddRange(s.model);
    const addSec = Math.max(addLo, Math.min(addHi, Math.round(s.duration || 5)));
    // 원본 + 붙일 길이의 상한(1.2: 30s — 27+3 됨, 28+3 · 22+10 거절, 실측). 거절은 1~2분을 기다린 뒤에야 오므로 여기서 멈춘다.
    {
      const outCap = modelExtendMaxOutSec(s.model);
      const d = (video as any).durationSec;
      if (outCap !== undefined && typeof d === 'number' && d + addSec > outCap + 0.1) {
        const room = Math.floor(outCap - d);
        warn(`원본 ${d.toFixed(1)}초 + ${addSec}초 = ${(d + addSec).toFixed(1)}초 — 이어붙인 결과는 ${outCap}초까지입니다.\n${room >= addLo ? `이어붙일 길이를 ${room}초 이하로 줄여주세요.` : '더 늘리려면 새로 생성해야 합니다.'}`);
        return;
      }
    }
    payload = {
      model: s.model,
      input: [{ type: 'video', _uploadCacheId: video.cacheId, mime_type: videoMimeOf(video.file_name) }, { type: 'text', text: extText }],
      response_format: { type: 'video', duration: `${addSec}s`, delivery: 'uri', ...(omniResolution() ? { resolution: omniResolution() } : {}) }, // no aspect_ratio — the API rejects it for extend
      generation_config: { video_config: { task: 'extend' }, thinking_level: 'high' },
    };
    usedImgAssets = [{ ...video, url: video.thumbnailUrl || video.url }];
    io.busy?.(true);
  } else if (task === 'edit') {
    // ── Edit Video: exactly 1 source VIDEO → Files API (uploaded server-side by cacheId) ──
    const video = assets.find((a: any) => a.type === 'video_url');
    if (!video) { warn('Edit Video는 편집할 소스 영상 1개가 필요합니다. 아래 에셋 영역에서 영상을 올려주세요.'); return; }
    if (!video.cacheId) { warn('소스 영상 캐시를 찾지 못했습니다. 영상을 다시 올려주세요.'); return; }
    if (!userPrompt.trim()) { warn('영상을 어떻게 편집할지 설명을 입력해주세요. (예: 화면 전체에 눈 내리는 효과 추가)'); return; }
    if (assets.some((a: any) => a.type === 'image_url')) { warn('Edit Video는 이미지를 사용하지 않습니다. 소스 영상 1개만 남겨주세요.'); return; }
    {
      // 1.2 는 15s 를 넘는 원본을 거절한다(실측 "exceeds maximum supported source video duration (15s)").
      const cap = modelEditMaxSrcSec(s.model);
      const d = (video as any).durationSec;
      if (cap !== undefined && typeof d === 'number' && d > cap + 0.05) { warn(`편집할 원본이 ${d.toFixed(1)}초입니다 — ${cap}초까지만 편집할 수 있습니다.\n원본을 ${cap}초 이하로 잘라서 다시 넣어주세요.`); return; }
    }
    // Edit is a plain instruction over the 1 source video — it uses no positional markers,
    // so strip any Seedance [Image/Video/Audio N] that a stray panel mention would leave in.
    const editText = userPrompt.replace(/\[(?:Image|Video|Audio) \d+\]\s*/g, '').trim();
    payload = {
      model: s.model,
      input: [{ type: 'video', _uploadCacheId: video.cacheId, mime_type: videoMimeOf(video.file_name) }, { type: 'text', text: editText }],
      response_format: { type: 'video', delivery: 'uri', ...(omniResolution() ? { resolution: omniResolution() } : {}) }, // edit: duration/aspect rejected by the API; resolution IS honoured
      generation_config: { video_config: { task: 'edit' }, thinking_level: 'high' },
    };
    usedImgAssets = [{ ...video, url: video.thumbnailUrl || video.url }];
    io.busy?.(true);
  } else {
    // ── Text / Image / Reference tasks (+ unofficial end-frame under image_to_video) ──
    const firstFrame = assets.find((a: any) => a.type === 'image_url' && a.role === 'first_frame');
    const lastFrame = assets.find((a: any) => a.type === 'image_url' && a.role === 'last_frame');
    const refImgs = assets.filter((a: any) => a.type === 'image_url' && a.role !== 'first_frame' && a.role !== 'last_frame');
    // reference_to_video may also take a video reference — VERIFIED to work (the clip's scene
    // is reproduced, image refs restyle it). Capped at 1 (doc: multiple videos unsupported).
    const refVideos = task === 'reference_to_video' ? assets.filter((a: any) => a.type === 'video_url') : [];
    // 결과 길이 — 모델 범위 안으로(1.2: 3~15s). 첫·끝 프레임 · 참조 영상 수가 이 길이에 따라 달라서 먼저 정한다.
    const [durLo, durHi] = modelDurationRange(s.model);
    const outSec = Math.max(durLo, Math.min(durHi, Math.round(s.duration || 5)));

    // Ordered image inputs = [firstFrame?, lastFrame?, panel refImgs…, element images…].
    // The doc's <IMAGE_REF_N> tags map 1:1 to this array order (0-based), so element
    // @mentions can be bound to their image positionally — the Omni analogue of the
    // Seedance [Image N] marker. A reference video (if any) is appended after the images.
    const imgSources: { asset?: any; img?: any }[] = [];
    if (firstFrame) imgSources.push({ asset: firstFrame });
    if (lastFrame) imgSources.push({ asset: lastFrame });
    for (const a of refImgs) imgSources.push({ asset: a });
    for (const el of mentionedElements) for (const img of el.images) imgSources.push({ img });

    if (!userPrompt.trim() && imgSources.length === 0) return;
    if (lastFrame && !firstFrame) { warn('끝 프레임만은 넣을 수 없습니다 — 시작 프레임을 먼저 넣어주세요.'); return; }
    // modelImageMax, not a literal — the panel counter and this check disagreed (9 vs 10)
    // once before, exactly because one of them held its own copy of the number.
    const omniImgCap = modelImageMax(s.model);
    if (imgSources.length > omniImgCap) { warn(`${MODELS.find(m => m.id === s.model)?.name || 'Omni'}는 이미지 최대 ${omniImgCap}장입니다. 현재 ${imgSources.length}장(프레임 + 래퍼런스 + 어셋멘션 합산) — 줄여주세요.`); return; }

    io.busy?.(true);
    const imageParts: any[] = [];
    try {
      // 원본만 보낸다. 못 읽으면 멈춘다 — 예전에는 빠뜨리고 보내거나(<IMAGE_REF_N> 번호가 밀린다) 썸네일을 대신 보냈다.
      for (const src of imgSources) { const b = await readCacheB64(src.asset?.cacheId || src.img?.libId || src.img?.cacheId, src.asset?.url || src.img?.url); if (!b) throw new Error(`'${src.asset?.file_name || src.img?.file_name || '레퍼런스'}' 원본을 읽지 못했습니다. 다시 넣어주세요.`); imageParts.push({ type: 'image', data: b.data, mime_type: b.mime }); }
    } catch (e: any) { warn('이미지 읽기 실패: ' + e.message); io.busy?.(false); return; }
    if (imgSources.length > 0 && imageParts.length === 0) { warn('첨부 이미지를 읽지 못했습니다. 다시 넣어주세요.'); io.busy?.(false); return; }

    // Gemini's image rules differ from BytePlus's, and every upload route in this app
    // validates against BytePlus (30MB · JPEG/PNG/WebP/BMP/GIF/TIFF). Google's model card
    // says 20MB inline and PNG/JPEG/WebP/HEIC/HEIF — so BMP/GIF/TIFF pass our uploader and
    // fail at Google, and a 21–30MB image does the same. Checked HERE, once, because the
    // eight upload sites (panel, replace, drop, paste, element library…) all converge on
    // this array; putting it in the uploader would mean eight copies of the same rule and
    // would wrongly restrict the element library, whose images are shared with Seedance.
    const GEMINI_IMG_MIME = ['image/png', 'image/jpeg', 'image/webp', 'image/heic', 'image/heif'];
    for (const p of imageParts) {
      const mb = (p.data?.length || 0) * 0.75 / (1024 * 1024); // base64 → bytes
      if (mb > 20) { warn(`이미지 하나가 ${mb.toFixed(1)}MB입니다 — Gemini는 20MB까지입니다.\n(Seedance는 30MB라 업로드는 통과했습니다.)`); io.busy?.(false); return; }
      if (!GEMINI_IMG_MIME.includes(p.mime_type)) { warn(`Gemini가 지원하지 않는 이미지 형식입니다: ${p.mime_type}\n(PNG · JPEG · WebP · HEIC · HEIF만 가능. Seedance는 BMP/GIF/TIFF도 받습니다.)`); io.busy?.(false); return; }
    }

    // Documented per-task image rules — fail clearly HERE instead of with a raw API error.
    if (task === 'text_to_video' && imageParts.length > 0) { warn('Text to Video는 이미지를 사용하지 않습니다.\n이미지를 빼거나 Image / Reference to Video로 바꿔주세요.'); io.busy?.(false); return; }
    if (task === 'image_to_video' && imageParts.length === 0) { warn('Image to Video는 이미지가 필요합니다. 시작 프레임을 넣어주세요.'); io.busy?.(false); return; }
    if (task === 'image_to_video' && !lastFrame && imageParts.length > 1) { warn('Image to Video는 시작 프레임 1장만 지원합니다.\n여러 장이면 Reference to Video로 바꾸거나, 끝 프레임을 쓰려면 시작·끝 2장만 두세요.'); io.busy?.(false); return; }
    if (task === 'reference_to_video' && imageParts.length === 0) { warn('Reference to Video는 참조 이미지가 최소 1장 필요합니다.\n위 래퍼런스 영역에서 이미지를 올리거나 @어셋을 멘션해주세요.'); io.busy?.(false); return; }

    // Build the API prompt with the doc's image-role tags (<FIRST_FRAME>, <IMAGE_REF_N>).
    let effTask = task;
    let promptText: string;
    const videoParts: any[] = []; // reference_to_video: optional video reference (server-uploaded)
    if (task === 'image_to_video' && lastFrame && modelHasFirstLastFrame(s.model)) {
      // Documented first+last frame interpolation (model card: "Videos from first and last
      // frames - Supported"). Stays on image_to_video and tags the two frames directly, so it
      // needs none of the reference route's "do not treat these as literal frames" hedging.
      // Verified 2026-08-28 by measurement, not eyeball: a red ball at left as the first
      // image and at right as the second came back as frame 0 and the final frame.
      const flMax = modelFirstLastMaxSec(s.model);
      if (outSec > flMax) { warn(`시작·끝 프레임을 둘 다 넣으면 ${flMax}초까지입니다(지금 ${outSec}초).\n길이를 줄이거나 끝 프레임을 빼주세요.`); io.busy?.(false); return; }
      promptText = ('<FIRST_FRAME> ' + getPlainText(promptHtml) + ' <LAST_FRAME>').replace(/\s+/g, ' ').trim();
    } else if (task === 'image_to_video' && lastFrame) {
      // Models WITHOUT the documented feature (the Flash preview): interpolation is
      // doc-unsupported there, so route as reference_to_video with REAL tags (no fake
      // <LAST_FRAME>). Best-effort only — the UI says so. Unchanged from before 1.1.
      effTask = 'reference_to_video';
      promptText = `${getPlainText(promptHtml)} Begin the video on <IMAGE_REF_0> and finish on <IMAGE_REF_1>, transitioning smoothly between them.`.trim();
    } else if (task === 'image_to_video') {
      // Single start frame → <FIRST_FRAME> binds image[0] (doc: "<FIRST_FRAME> a woman is walking").
      promptText = `<FIRST_FRAME> ${getPlainText(promptHtml)}`.trim();
    } else if (task === 'reference_to_video') {
      // Bind BOTH mention kinds to <IMAGE_REF_N> in place (N = the image's index in the
      // input array), so @mentions carry Omni's tag syntax instead of Seedance's [Image N].
      // Shared counter walks the SAME order the images are appended: panel assets first
      // (each 1 image), then element images (an element may contribute several).
      let refN = 0;
      const mentionTagMap = new Map<string, string>(); // panel-asset id → <IMAGE_REF_N>
      for (const a of [firstFrame, lastFrame, ...refImgs].filter(Boolean) as any[]) mentionTagMap.set(a.id, `<IMAGE_REF_${refN++}>`);
      // Video mentions have NO positional tag (Omni tags are image-only) — replace with a
      // natural-language phrase so an @Video mention never leaks the Seedance "[Video N]" marker.
      // With more than one clip a single shared phrase can't point at a specific one, so
      // number them the way the images are numbered (3 reference videos verified working).
      (refVideos as any[]).forEach((v, i) => mentionTagMap.set(v.id,
        refVideos.length > 1 ? `reference video clip ${i + 1}` : 'the reference video clip'));
      const elementTagMap = new Map<string, string>(); // element id → its <IMAGE_REF_N>(s)
      for (const el of mentionedElements) elementTagMap.set(el.id, el.images.map(() => `<IMAGE_REF_${refN++}>`).join(' '));
      const body = getPlainText(promptHtml, elementTagMap, mentionTagMap);
      // The video reference has NO positional tag (doc defines only <IMAGE_REF_N> for images),
      // and the model IGNORES an attached clip unless the prompt explicitly names it — so when a
      // reference video is present we call it out in the guiding suffix (verified: without this the
      // output used only the images).
      promptText = (refVideos.length
        ? `${body} Use the given image(s) as style/subject references and the given video ${refVideos.length > 1 ? 'clips' : 'clip'} as the scene and motion reference; do not treat any of them as literal initial frames.`
        : `${body} Use the given image(s) as references for the video; do not treat them as literal initial frames.`).trim();
      // Optional reference video → Files API (server uploads by cacheId, appended after images).
      const vidCap = omniRefVideoMax(s.model, outSec);
      if (refVideos.length > vidCap) {
        warn(vidCap < modelVideoMax(s.model)
          ? `결과 길이 ${outSec}초에서는 참조 영상이 ${vidCap}개까지입니다(지금 ${refVideos.length}개).\n길이를 줄이거나 참조 영상을 ${vidCap}개로 줄여주세요.`
          : `Reference to Video의 참조 영상은 ${vidCap}개까지입니다.`);
        io.busy?.(false); return;
      }
      for (const v of refVideos) {
        if (!v.cacheId) { warn(`참조 영상(${v.file_name || ''}) 캐시를 찾지 못했습니다. 다시 올려주세요.`); io.busy?.(false); return; }
        videoParts.push({ type: 'video', _uploadCacheId: v.cacheId, mime_type: videoMimeOf(v.file_name) });
      }
    } else {
      // text_to_video — no images.
      promptText = getPlainText(promptHtml);
    }
    // Safety net: Omni has no [Video N]/[Audio N] markers (Seedance-only syntax). A stray
    // media mention must never leak that into the prompt. (Reference already turns @Video
    // into "the reference video clip"; this catches audio + the other tasks.)
    promptText = promptText.replace(/\[(?:Video|Audio) \d+\]\s*/g, '').trim();

    const parts = [...imageParts, ...videoParts];
    const input = parts.length ? [...parts, { type: 'text', text: promptText }] : promptText;
    const aspect = s.ratio === '9:16' ? '9:16' : '16:9';
    const dur = outSec;
    const rf: any = { type: 'video', aspect_ratio: aspect, duration: `${dur}s`, delivery: 'uri' };
    // `resolution` is sent ONLY by models that declare more than one. The Flash preview
    // declares ['720p'], so its request stays byte-for-byte what it has always been — it
    // has never sent this field and this patch must not be the thing that starts.
    // Measured on 1.1 (2026-08-28): 720p/1080p/4k all return the real pixel dimensions.
    const rres = omniResolution();
    if (rres) rf.resolution = rres;
    payload = {
      model: s.model,
      input,
      response_format: rf,
      generation_config: { video_config: { task: effTask }, thinking_level: 'high' },
    };
    usedImgAssets = [firstFrame, lastFrame, ...refImgs, ...refVideos].filter(Boolean).map((a: any) => ({ ...a, url: a.thumbnailUrl || a.url }));
    usedElementImages = mentionedElements.flatMap(el => el.images.map(img => ({ id: `${el.id}__${img.id}`, elementId: el.id, imageId: img.id, name: el.name, category: el.category, cacheId: img.cacheId, libId: img.libId, url: img.thumbnailUrl || img.url })));
  }

  // 보내기 직전 — 그 사이 프로젝트가 지워졌거나 코드가 바뀌었으면 보내지 않는다(sendRequest 와 같은 확인).
  {
    const why = recheckBeforePost(projectId, bill.key, s.model, payload?.response_format?.resolution);
    if (why) { warn(why); io.busy?.(false); return; }
  }
  const settingsSnapshot = { ...s };
  try {
    const count = Math.min(Math.max(1, Math.floor(Number(s.output_count) || 1)), OUTPUT_COUNT_MAX);   // 위 Seedance 와 같이 1~3
    const ids: string[] = [];
    // 과금 프로젝트는 보낼 때 한 번 정한다(sendRequest 가 읽고 바로 위에서 다시 확인한 그 코드). 이름은 NCP 폴더,
    // id·key 는 이름이 바뀌어도 같은 프로젝트를 가리키는 값.
    const omniStorage = { project: bill.project, projectId: bill.id, projectKey: bill.key };
    // 실제로 보낸 문장 — 보이는 프롬프트와 같으면 카드에 넣지 않는다(26.11.1802~, store.ts dropSameApiPrompt 주석).
    const omniApiText: string | undefined = typeof payload?.input === 'string' ? payload.input : (payload?.input?.find?.((x: any) => x?.type === 'text')?.text ?? undefined);
    for (let i = 0; i < count; i++) {
      const id = crypto.randomUUID(); ids.push(id);
      useAppStore.getState().addMessage(projectId, { id, role: 'system', content: `Omni 생성 중... (${i + 1}/${count})`, status: 'running', startTime: Date.now(), promptText: userPrompt, promptHtml, ...(omniApiText !== undefined && omniApiText !== userPrompt ? { apiPrompt: omniApiText } : {}),usedSettings: settingsSnapshot, usedAssets: usedImgAssets, usedElementImages, usedCollection: boundCollectionOf(projectId), videoStorage: omniStorage } as any);
    }
    sentIds = ids;
    io.sent?.();

    // Fire each generation in the BACKGROUND (no await). Omni's HTTP call is synchronous
    // (~40–90s), but we must NOT hold the composer locked that whole time — Seedance only
    // locks it for the ~2s task submit, then the video renders in the background. So we
    // kick the fetches off unawaited and unlock immediately; each card resolves on its own,
    // letting the user queue more Omni prompts while one is still rendering. A 4-min timeout
    // guards against a rare server stall leaving a card spinning "생성 중" forever.
    ids.forEach((id) => { void (async () => {
      const ctrl = new AbortController();
      // 40 minutes. This was 4, which was shorter than the server's own limits — so a slow
      // job was cut off by US before any answer could arrive, and the card said "생성 시간
      // 초과 (4분)" with nothing else to act on. Sized from measurement, not taste:
      // 2026-08-28, same 10s 4K source: +3s returned HTTP 200 after 1311s (21.9 min) and
      // +10s came back in about 10 — the bigger append was faster, so this tracks load
      // rather than output length and cannot be predicted from the request. 40 min leaves
      // room above the slower sample. 360p lands in ~50s and 1080p in ~2min, so this
      // ceiling only ever matters to 4K. Omni is synchronous, but the
      // fetch is fired unawaited, so a long wait holds one card open and nothing else.
      const timer = window.setTimeout(() => ctrl.abort(), 2400000);
      try {
        // project·project_id 는 앱 전용 필드다 — 서버가 NCP 보관 폴더(id 가 있으면 id, 없으면 이름)를 정하는 데만 쓰고 구글로 보내기 전에 지운다.
        const r = await fetch('/api/gemini/generate', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...payload, project: omniStorage.project, project_id: omniStorage.projectId }), signal: ctrl.signal });
        const t = await r.text();
        let d: any; try { d = JSON.parse(t); } catch { throw new Error(`서버 응답 오류 (${r.status})`); }
        if (!r.ok) throw new Error(d.error || `생성 오류 (${r.status})`);
        if (!d.videoUrl) throw new Error('영상 URL을 받지 못했습니다.');
        // Omni 는 서버가 항상 .mp4 로 캐시에 쓴다.
        useAppStore.getState().updateMessage(projectId, id, { status: 'succeeded', videoUrl: d.videoUrl, taskId: d.id, content: 'Omni 완료', videoStorage: { ...omniStorage, ext: '.mp4' }, endTime: Date.now() });
      } catch (error: any) {
        const msg = error.name === 'AbortError'
          ? '응답 없이 40분이 지나 중단했습니다.\n4K 이어붙이기는 20분 이상 걸리는 게 정상이지만 여기까지는 아닙니다 — 요청이 중간에 끊겼거나 앱이 재시작된 경우입니다.'
          : error.message;
        useAppStore.getState().updateMessage(projectId, id, { status: 'failed', content: '생성 실패', error: msg, endTime: Date.now() });
      } finally {
        window.clearTimeout(timer);
      }
    })(); });
  } finally {
    // Brief visible spin (~0.8s) like Seedance's task-submit, THEN unlock — not the whole
    // 40–90s. The delay also un-batches the true→false so the spinner actually renders.
    // The generation keeps rendering in the background card; the composer is free to queue more.
    if (io.busy) window.setTimeout(() => io.busy?.(false), 800);
  }
  return sentIds;
}
