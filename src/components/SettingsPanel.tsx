import { useState, useEffect, useMemo, useRef, useLayoutEffect, useSyncExternalStore, type ReactNode } from 'react';
import { useAppStore, AssetRole, Asset, GenerationMode, defaultSettings, MODELS, modelOutputFormats, modelOutputFormatsAt, modelHdrAt, modelRatios4k, ratioFitsAt, ratioLabelAt, resolveOutputFormat, allowedResolutions, clampResolution, isFourKAllowed, modelProvider, modelDurationRange, modelImageMax, modelVideoMax, modelAudioMax, modelRefVideoMaxPx, modelRefVideoSec, modelRefAudioSec, modelAllowsAudioOnly, ratioLockedFor, durationLockedFor, settingsDefaultsFor, isModelAllowed, modelOmniTasks, resolveOmniTask, modelResolutions, modelExtendMaxSrcSec, modelExtendMaxOutSec, refVideoMinSecFor, modelSupportsDraft, draftEffective, modeRefCaps, billingKeyOf, findBillingProject, modelMediaShape, GENERATION_MODES, SEEDANCE_RATIOS, OMNI_RATIO_IDS, OMNI_TASK_NAMES, OUTPUT_FORMAT_LABEL, RETURN_LAST_FRAME_MODES, OUTPUT_COUNT_MAX, modelOnRoute, routeBlockReason, modelModes, modeRouteReason, modelRatios, modelHasAutoDuration, modelRatiosFor, providerKeyOn, modelRefTotalFor, modelRefSumSec } from '../store';
import { fileBaseName, modelAudioAlways, modelComingSoon, modelNoAdaptive, providerKeySig } from '../store';
import { PICKABLE_MODELS, modelExtendAddRange, modelFirstLastMaxSec, omniRefVideoMax, modelEditMaxSrcSec, modelHasFirstLastFrame } from '../store';
import { settingsForModel, refFit, ensureAssetMeta, type GenerationSettings } from '../store';
import { dualFit, dualCommon, applyTaskConstraints } from '../store';
import { Settings, Image as ImageIcon, Video, Music, Trash2, Plus, Upload, ChevronDown, GripVertical, RefreshCw, Layers, FolderOpen, PanelLeft, PanelRight, ShieldCheck, ShieldAlert, ShieldOff } from 'lucide-react';
import { PERSONAL } from '../lib/edition';
import { certifiedAssetUrl, checkSamePhoto, knownBpScope, panelBpState, registeredPhotos } from '../lib/bp-assets';
import { certifyPhoto, certifyVideo, subscribeVideoBp, videoBpState } from '../lib/bp-certify';
import { sameVersion, subscribeSame } from '../lib/same-pixels';
import { normalizeAssetRef } from '../lib/byteplus-asset';
import { PersonalKeysCard } from './PersonalKeys';
import { klHasOf, klAudioChoices, klAudioFor, klMultiShot, klMultiShotFor, KL_SOON_MODELS, klSoonName, type KlAudio } from '../lib/kling';
import { MiniToggle } from './MiniToggle';
import { Crown } from 'lucide-react';
import { groupModelsByCompany, isSotaModel } from '../lib/model-groups';
import { motion, AnimatePresence, Reorder, useDragControls } from 'motion/react';
import { copyImageToClipboard, validateImageFile, validateImageDimensions, validateVideoFile, validateAudioFile, getMediaDurationSec, totalDurationError, createThumbnail, createVideoThumbnail, getFilePath, cacheFile } from '../lib/utils';
import { HoverZoom } from './HoverZoom';
import { RevealSourceButton } from './RevealSource';
import { sourcePathOf } from '../lib/source-path';
import { ElementLibrary } from './ElementLibrary';
import { sideOf } from '../lib/split';
import { getAssetNames, attachAssetRefTo, projectAssetSink } from '../lib/send-request';

const RESOLUTIONS: { id: string; name: string }[] = [
  // Gemini Omni 1.1 · 1.2 only — no Seedance model lists it, so allowedResolutions() filters it
  // straight back out for every BytePlus model and this row never renders there.
  { id: '360p', name: '360p' },
  { id: '480p', name: '480p' },
  { id: '720p', name: '720p' },
  // 768p · 2K 는 MiniMax 만(26.12.12~) — 다른 모델의 해상도 목록에 없어 allowedResolutions() 가 걸러 낸다.
  { id: '768p', name: '768p' },
  { id: '1080p', name: '1080p' },
  { id: '2k', name: '2K' },
  // 4k only appears when the selected billing project has "4K 허용" in the tracker
  // sheet — see allowedResolutions(). Flagship Seedance 2.0 only.
  { id: '4k', name: '4K' },
];
// 해상도 드롭다운 안의 '초안' 선택지. 해상도 값이 아니라 draft 플래그를 켜는 자리라서
// 어떤 해상도 id 와도 겹치지 않는 값을 쓴다.
const DRAFT_OPTION = '__draft__';
// 모드 · 비율 · Omni 작업 이름 · 출력 형식 이름 · 마지막 프레임 모드 · 개수 상한은 store.ts 한 곳에 있다(26.10.302~).
// 에이전트 설명서(src/lib/agent-inbox.ts)가 같은 목록을 읽는다 — 여기에 따로 적으면 패널과 설명서가 갈린다.
const RATIOS = SEEDANCE_RATIOS;
const omniTaskOptions = (model: string) =>
  modelOmniTasks(model).map(id => ({ id, name: OMNI_TASK_NAMES[id] || id }));
const OMNI_RATIOS: { id: string; name: string }[] = OMNI_RATIO_IDS.map(id => ({ id, name: id }));

// File picker accept filter per asset type (used by per-asset replace).
const acceptFor = (type: 'image_url' | 'video_url' | 'audio_url') =>
  type === 'image_url' ? 'image/*'
  : type === 'video_url' ? 'video/mp4,video/quicktime,.mp4,.mov,.m4v,.webm'
  : 'audio/wav,audio/mpeg';

// One reference-asset row. Extracted to a module-level component because each
// row needs its own useDragControls (hooks can't run in a .map loop body).
// - Reorder via framer (POINTER drag from the ⠿ grip only → dragListener=false
//   + dragControls). The grabbed row physically lifts and others slide aside.
// - Replace via native HTML5 file drop on the row (different event channel from
//   framer's pointer drag, so the two never collide). id is preserved on both,
//   so mention pills stay valid.
// - `locked` (Start/End frame modes): the grip is the ONLY way a drag can start
//   (dragListener={false}), so not rendering it makes reordering impossible — no need
//   to also neuter Reorder.Group. The slot keeps its width so rows don't shift.
// 긴 파일 이름은 가운데를 줄인다 — 뒤쪽(_v002.mp4)이 갈리는 부분이라 끝을 자르면 어느 파일인지 모른다. 전체는 마우스를 올리면.
function FileName({ name }: { name: string }) {
  const TAIL = 8;
  const long = name.length > TAIL + 4;
  return (
    <span title={name} className="flex min-w-0 max-w-full overflow-hidden text-gray-500 font-normal">
      <span className="truncate">{long ? name.slice(0, -TAIL) : name}</span>
      {long && <span className="shrink-0 whitespace-pre">{name.slice(-TAIL)}</span>}
    </span>
  );
}

// 레퍼런스 칸의 방패(26.11.24~) — 칸 사진으로 라이브러리 인물 카드를 찾거나(같은 바이트) 만들어 등록한다. 길은 lib/bp-certify(자동 인증과 같은 함수).
const certifyPanelPhoto = (asset: Asset) => certifyPhoto(asset);
const PANEL_SHIELD_TITLE = '이 사진을 BytePlus 에셋으로 인증 — AI 로 만든 가상 인물이 실사처럼 보여 막힐 때 써요(막히면 보낼 때 저절로도 해요). 실존 인물은 안 돼요(BytePlus 본인 인증 에셋으로). '
  + '어셋 라이브러리에 인물 카드가 하나 생기고, 한 번 해 두면 이 사진은 어느 칸에 넣어도 계속 통과해요.';
const PANEL_SHIELD_TITLE_VIDEO = '이 영상을 BytePlus 에셋으로 인증 — AI 로 만든 가상 인물이 나오는 영상이 실사처럼 보여 막힐 때 써요(막히면 보낼 때 저절로도 해요). '
  + '이 앱(Seedance)에서 만든 영상은 원래 통과해서 필요 없어요 — 누르면 에셋 보관함 칸만 써요. 실존 배우가 나오는 실사 영상은 안 돼요(BytePlus 본인 인증 에셋으로). '
  + '인증은 이 PC 가 켜져 있는 동안 기억하고, 다시 켠 뒤 누르면 이미 있는 에셋을 바로 돌려받아요.';

function AssetRow({ asset, name, locked, bpOk, onReplaceFile, onRemove, dragOverId, setDragOverId }: {
  asset: Asset; name: string; locked?: boolean;
  bpOk?: boolean;   // 이 모델이 BytePlus 에셋을 받나(옴니 ✗)
  onReplaceFile: (a: Asset, f: File) => void;
  onRemove: (id: string) => void;
  dragOverId: string | null;
  setDragOverId: (updater: string | null | ((c: string | null) => string | null)) => void;
}) {
  const controls = useDragControls();
  const thumb = (asset as any).thumbnailUrl as string | undefined;
  // 라이브러리의 '인증 완료' 사진과 같은 바이트면 보낼 때 에셋으로 나간다(lib/bp-assets certifiedAssetUrl, 26.11.24~) — 칸에서 미리 보여 준다.
  // 프로젝트 이름은 아는 것만(묻지 않는다 — 켤 때 App 이 물어 둔다). 보낼 때 다시 정확히 고르므로 여기는 안내일 뿐이다.
  const isImg = asset.type === 'image_url', isVid = asset.type === 'video_url';
  const bpAsset = useAppStore(s => (bpOk && isImg ? certifiedAssetUrl(asset.cacheId, knownBpScope(), s.elementAssets) : null));
  // 칸의 방패(26.11.24~) — 등록 중 · 실패는 같은 바이트의 라이브러리 사진 상태를 그대로 보여 준다. 누른 직후(카드를 만드는 동안)는 bpBusy.
  const bpPanel = useAppStore(s => (bpOk && isImg && asset.cacheId ? panelBpState(asset.cacheId, knownBpScope(), s.elementAssets) : 'off'));
  // 다시 저장 · 복사로 바이트만 달라진 같은 사진인지(화소 비교, lib/same-pixels 26.11.25~) — 새로 알게 되면(sameV) 위 둘을 다시 읽는다.
  const sameV = useSyncExternalStore(subscribeSame, sameVersion);
  const regCount = useAppStore(s => (bpOk && isImg ? registeredPhotos(s.elementAssets).length : 0));
  useEffect(() => { if (bpOk && isImg && asset.cacheId && !bpAsset && regCount) void checkSamePhoto(asset.cacheId); }, [bpOk, isImg, asset.cacheId, bpAsset, sameV, regCount]);
  // 영상 칸(v2v)도 같은 배지(26.11.24~, 사용자 "이런 경우엔 어떻게 들어가는 거임 인증 버튼이") — 영상은 라이브러리에 두지 않으니 lib/bp-certify 의 메모리 기억을 본다.
  const vidBp = useSyncExternalStore(subscribeVideoBp, () => (bpOk && isVid && asset.cacheId ? videoBpState(asset.cacheId, knownBpScope()) : 'off'));
  // 누른 그 사진(내용)에만 '등록 중' — 누른 뒤 칸을 다른 사진으로 바꾸면(↻) 새 사진에 옛 표시가 붙지 않게(id 는 그대로라 칸은 같은 컴포넌트).
  const [bpBusyFor, setBpBusyFor] = useState<string | null>(null);
  const bpBusy = !!bpBusyFor && bpBusyFor === asset.cacheId;
  type Shield = 'off' | 'idle' | 'busy' | 'done' | 'gone' | 'failed';
  const { shield, doneId, bpFailed } = ((): { shield: Shield; doneId: string; bpFailed: string } => {
    if (isVid) {
      if (vidBp === 'off') return { shield: 'off', doneId: '', bpFailed: '' };
      if (vidBp.startsWith('done|')) return { shield: 'done', doneId: vidBp.slice(5), bpFailed: '' };
      if (bpBusy || vidBp === 'busy') return { shield: 'busy', doneId: '', bpFailed: '' };
      if (vidBp.startsWith('failed|')) return { shield: 'failed', doneId: '', bpFailed: vidBp.slice(7) || '등록 실패' };
      return { shield: 'idle', doneId: '', bpFailed: '' };
    }
    if (bpAsset) return { shield: 'done', doneId: bpAsset.replace('asset://', ''), bpFailed: '' };
    if (bpPanel === 'off') return { shield: 'off', doneId: '', bpFailed: '' };
    if (bpBusy || bpPanel === 'processing') return { shield: 'busy', doneId: '', bpFailed: '' };
    if (bpPanel.startsWith('failed|')) return { shield: 'failed', doneId: '', bpFailed: bpPanel.slice(7) || '등록 실패' };
    if (bpPanel === 'gone') return { shield: 'gone', doneId: '', bpFailed: '' };   // 보관함 정리로 지워짐 — 쓸 때 다시 등록
    return { shield: 'idle', doneId: '', bpFailed: '' };
  })();
  // 상태가 바뀔 때만 살짝 튀어나오게 — 프로젝트를 열 때마다 칸 배지가 다 같이 튀지 않도록 처음 그린 상태는 그냥 둔다.
  const shieldFirst = useRef(shield);
  const shieldPop = shield !== shieldFirst.current && shield !== 'idle' ? 'bp-pop' : '';
  const onCertify = async () => {
    setBpBusyFor(asset.cacheId || null);
    try {
      if (isVid) {
        const r = await certifyVideo(asset);
        const who = fileBaseName(asset.file_name || '영상') || '영상';
        window.dispatchEvent(new CustomEvent('seedance:toast', { detail: { msg: `[${who}] ${r.ok ? 'BytePlus 에셋 인증 완료 — 이 영상은 이제 에셋으로 나가요' : r.message}`, ok: r.ok } }));
      } else {
        const r = await certifyPanelPhoto(asset);
        window.dispatchEvent(new CustomEvent('seedance:toast', { detail: { msg: r.message, ok: r.ok } }));
      }
    } finally { setBpBusyFor(null); }
  };
  // 인증 배지 — 썸네일 오른쪽 아래 모서리(26.11.24~, 사용자 "저 폴더로 열기랑 인증이랑 겹치자너"). 오른쪽 줄은 파일 동작(폴더 · 바꾸기 · 지우기)만.
  // 등록 전은 그 칸에 손을 올렸을 때만(막히면 자동 인증이 알아서 한다 — 미리 하고 싶을 때만 누름), 나머지 상태는 늘 보인다. key 가 바뀌면 새로 그려져 bp-pop 이 한 번.
  const badgeBase = `absolute -right-1 -bottom-1 z-[1] w-4 h-4 rounded-full flex items-center justify-center ring-2 ring-[#fafafc] dark:ring-[#242426] ${shieldPop}`;
  const what = isVid ? '영상' : '사진';
  const bpBadge = shield === 'off' ? null
    : shield === 'done'
      ? <span key="done" data-bp-ref-state="done" className={`${badgeBase} bg-emerald-600 text-white`}
          title={isVid ? `BytePlus 인증을 마친 영상이에요 — 영상 대신 에셋(${doneId})으로 보내 실사 인물 차단을 받지 않아요(이 PC 가 켜져 있는 동안 기억)`
            : `라이브러리에서 BytePlus 인증을 마친 사진이에요 — 사진 대신 에셋(${doneId})으로 보내 실사 얼굴 차단을 받지 않아요`}>
          <ShieldCheck size={10} strokeWidth={2.5} />
        </span>
      : shield === 'busy'
        ? <span key="busy" data-bp-ref-state="processing" className={`${badgeBase} bg-[#fafafc] dark:bg-[#242426]`}
            title={`BytePlus 에셋으로 등록하는 중이에요 — ${isVid ? '영상은 조금 더 걸려요' : '보통 몇 초'}. 끝나면 초록 방패로 바뀌어요`}>
            <span className="w-3 h-3 rounded-full border-[1.5px] border-emerald-500/25 border-t-emerald-500 animate-spin" />
          </span>
        : <button key={shield} type="button" data-bp-register-ref data-bp-ref-state={shield === 'idle' ? undefined : shield}
            onClick={(e) => { e.stopPropagation(); void onCertify(); }}
            title={shield === 'failed' ? `등록 실패 — ${bpFailed}\n배지를 다시 누르면 다시 등록해요`
              : shield === 'gone' ? `보관함 정리로 BytePlus 에서 지워졌어요 — 쓸 때 자동으로 다시 등록돼요(지금 누르면 바로 다시 등록)`
              : isVid ? PANEL_SHIELD_TITLE_VIDEO : PANEL_SHIELD_TITLE}
            aria-label={`이 ${what}을 BytePlus 에셋으로 인증`}
            className={`${badgeBase} ${shield === 'failed' ? 'bg-red-500 text-white hover:bg-red-600'
              : shield === 'gone' ? 'bg-gray-400 text-white hover:bg-emerald-600'
              : 'bg-[#fafafc] dark:bg-[#242426] text-gray-400 border border-gray-300 hover:text-emerald-600 hover:border-emerald-500 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 transition-opacity duration-150'}`}>
            {shield === 'failed' ? <ShieldAlert size={10} strokeWidth={2.5} /> : shield === 'gone' ? <ShieldOff size={10} strokeWidth={2.5} /> : <ShieldCheck size={10} strokeWidth={2.25} />}
          </button>;
  return (
    <Reorder.Item
      value={asset}
      as="div"
      dragListener={false}
      dragControls={controls}
      onDragOver={(e: React.DragEvent) => { e.preventDefault(); e.stopPropagation(); setDragOverId(asset.id); }}
      onDragLeave={(e: React.DragEvent) => { if (!(e.currentTarget as Node).contains(e.relatedTarget as Node)) setDragOverId((c) => c === asset.id ? null : c); }}
      onDrop={(e: React.DragEvent) => {
        e.preventDefault(); e.stopPropagation(); setDragOverId(null);
        const f = e.dataTransfer.files?.[0]; if (f) onReplaceFile(asset, f);
      }}
      className={`group flex items-start justify-between p-2 rounded-[11px] border-[3px] transition-colors ${dragOverId === asset.id ? 'bg-indigo-50 border-indigo-300' : 'bg-[#fafafc] dark:bg-[#242426] border-black/5 dark:border-white/10'}`}
    >
      <div className="flex items-center gap-2 overflow-hidden min-w-0 flex-1">
        {locked
          ? <span className="shrink-0 -ml-0.5 w-[15px]" aria-hidden />
          : <span
              onPointerDown={(e) => controls.start(e)}
              title="끌어서 순서 변경"
              className="cursor-grab active:cursor-grabbing text-gray-300 hover:text-gray-500 shrink-0 -ml-0.5 select-none touch-none"
            >
              <GripVertical size={15} />
            </span>}
        <span className="relative shrink-0 inline-flex">
        {asset.type === 'image_url' && (
          thumb || asset.url.startsWith('data:image') || asset.url.startsWith('http')
            ? <HoverZoom className="shrink-0 inline-flex" src={thumb || asset.url} fullSrc={asset.cacheId ? `/api/cache/${asset.cacheId}` : undefined}>
                <img src={thumb || asset.url} alt="asset" className="w-8 h-8 object-cover rounded border border-gray-200 cursor-zoom-in"
                  title="우클릭: 원본 이미지 복사"
                  onContextMenu={(e) => {
                    e.preventDefault();
                    // Same fallback order as the message cards: media-cache original first,
                    // then re-cache from the on-disk path, and only then the 80px thumbnail
                    // (which announces itself as low-res).
                    copyImageToClipboard([
                      { src: asset.cacheId && `/api/cache/${asset.cacheId}`, original: true },
                      { fromPath: (asset as any).originalPath, expect: asset.cacheId, original: true },
                      { src: asset.url, original: !thumb },
                      { src: thumb },
                    ], '이미지');
                  }} />
              </HoverZoom>
            : <ImageIcon size={14} className="text-blue-500 shrink-0" />
        )}
        {asset.type === 'video_url' && (
          thumb
            ? // Hand over the real clip even when a thumbnail exists: the thumbnail is a
              // SQUARE CROP (createVideoThumbnail uses cover), so zooming it showed a
              // cropped frame. videoSrc keeps the true aspect; thumb stays as the poster.
              <HoverZoom className="shrink-0 inline-flex" src={thumb} videoSrc={asset.cacheId ? `/api/cache/${asset.cacheId}` : undefined}>
                <img src={thumb} alt="video" className="w-8 h-8 object-cover rounded border border-gray-200 cursor-zoom-in" />
              </HoverZoom>
            : asset.cacheId
              ? <HoverZoom className="shrink-0 inline-flex" src="" videoSrc={`/api/cache/${asset.cacheId}`}>
                  <span className="w-8 h-8 flex items-center justify-center rounded border border-gray-200 bg-purple-50 cursor-zoom-in shrink-0"><Video size={14} className="text-purple-500" /></span>
                </HoverZoom>
              : <Video size={14} className="text-purple-500 shrink-0" />
        )}
        {asset.type === 'audio_url' && <Music size={14} className="text-green-500 shrink-0" />}
        {bpBadge}
        </span>
        <div className="flex flex-col overflow-hidden min-w-0">
          <span className="flex flex-wrap items-baseline gap-x-1.5 min-w-0 text-xs font-medium text-gray-800"><span className="shrink-0">[{name}]</span>{asset.file_name && <FileName name={asset.file_name} />}</span>
          <span className="flex items-center gap-1 min-w-0 text-[10px] font-medium text-gray-500">
            <span className="truncate">{asset.role}</span>
          </span>
        </div>
      </div>
      <div className="flex items-center gap-0.5 shrink-0">
        <RevealSourceButton path={sourcePathOf(asset)} searchId={asset.cacheId} fileName={asset.file_name} className="text-gray-400 hover:text-indigo-500 p-1" />
        <label title="이 에셋 교체 (클릭하거나 파일을 끌어다 놓기)" className="text-gray-400 hover:text-indigo-500 p-1 cursor-pointer">
          <RefreshCw size={14} />
          <input type="file" accept={acceptFor(asset.type)} className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) onReplaceFile(asset, f); e.target.value = ''; }} />
        </label>
        <button onClick={() => onRemove(asset.id)} title="삭제" className="text-gray-400 hover:text-red-500 p-1">
          <Trash2 size={14} />
        </button>
      </div>
    </Reorder.Item>
  );
}

const MODES = GENERATION_MODES;   // store.ts (위 주석)

// 모델 바꾸기 안내(26.12.18~) — Model 칸 바로 아래. 바꾼 설정 · 뺀 레퍼런스와 까닭, 빼도 안 풀리는 것(빨강). 되돌리기는 바꾸기 전 모델 ·
// 설정 통째 · 레퍼런스 목록 그대로(id · 순서 · 역할 · 주소 · 모양 — 다시 올리지 않는다). 닫힘: 확인 · 다음 모델 바꾸기 · 보내기 · 초기화 ·
// 바꾼 뒤의 다른 손질(설정 · 레퍼런스가 after 와 다른 객체가 됨 — 모드 · 작업 · 재사용 · 레퍼런스 넣기 · 빼기 · 설정 칸 하나라도).
type SwitchNote = {
  projectId: string;
  title: string;
  lines: string[];
  blockers: string[];
  // dual: 바꾸면서 동시 생성을 맞바꾸거나 껐으면 그 전 값(되돌리기가 같이 되살린다). 안 건드렸으면 없음.
  undo: { settings: GenerationSettings; assets: Asset[]; dual?: { model: string | undefined } };
  // 바꾼 직후 스토어의 그 객체(참조) — 지금 것이 이것과 다르면 사용자가 손댄 것이라 닫는다. dual 은 바꾼 직후의 동시 생성 모델.
  after: { settings: GenerationSettings; assets: Asset[]; dual: string | undefined };
  lastMsgId: string;   // 이 값이 바뀌면(보냄) 닫는다
};
// 레퍼런스 모양 재기(store ensureAssetMeta)만 바뀐 것인가 — 바꾸기 직후 재기가 끝나 칸이 새 객체가 되어도 안내는 그대로 둔다.
// 같은 길이 · 같은 자리의 칸이 같은 객체이거나, 다르면 모양 칸(width · height · sizeBytes · mime · durationSec)만 다를 때(얕게만 본다).
const META_FILL = new Set(['width', 'height', 'sizeBytes', 'mime', 'durationSec']);
const metaFillOnly = (was: Asset[], now: Asset[]) => was.length === now.length && was.every((a, i) => {
  const b = now[i];
  if (a === b) return true;
  if (!a || !b) return false;
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const k of keys) if (!META_FILL.has(k) && (a as any)[k] !== (b as any)[k]) return false;
  return true;
});
// 작성 칸 알약(26.12.18~) — 모델을 바꾸며 뺀 레퍼런스의 알약을 되돌리기에서 다시 살린다. ChatArea 가 듣는다:
// before = 바꾸기 직전 작성 칸을 적어 둠 · undo = 그 뒤로 작성 칸을 안 고쳤으면 적어 둔 것으로 · dismiss = 버림.
const modelSwitchEvent = (projectId: string, phase: 'before' | 'undo' | 'dismiss') =>
  window.dispatchEvent(new CustomEvent('seedance:model-switch', { detail: { projectId, phase } }));
const ROLE_LABEL: Record<string, string> = {
  first_frame: '시작 프레임', last_frame: '끝 프레임', reference_image: '이미지 레퍼런스', reference_video: '영상 레퍼런스', reference_audio: '오디오 레퍼런스',
};

// disabled(26.12.18~ 동시 생성의 비율): 그 값을 못 고르는 까닭 — 흐리게 · 누를 수 없음 · 까닭은 마우스를 올리면.
function CustomSelect({ value, options, onChange, placeholder }: { value: string, options: {id: string, name: string, disabled?: string}[], onChange: (val: string) => void, placeholder?: string }) {
  const [isOpen, setIsOpen] = useState(false);
  // With a placeholder, an unmatched value (e.g. '') shows the greyed placeholder text
  // instead of silently falling back to the first option (which would look "selected").
  const selected = options.find(o => o.id === value) || (placeholder ? null : options[0]);

  return (
    <div className="relative">
      <button
        onClick={() => setIsOpen(!isOpen)}
        className="w-full flex items-center justify-between px-3 py-2 bg-[#fafafc] dark:bg-[#242426] border-[3px] border-black/5 dark:border-white/10 rounded-[11px] text-[14px] focus:outline-none focus:border-[#0071e3] transition-colors"
      >
        <span className={`truncate ${selected ? '' : 'text-gray-400'}`}>{selected ? selected.name : placeholder}</span>
        <ChevronDown size={16} className={`transition-transform duration-200 ${isOpen ? 'rotate-180' : ''}`} />
      </button>
      <AnimatePresence>
        {isOpen && (
          <>
            <div className="fixed inset-0 z-40" onClick={() => setIsOpen(false)} />
            <motion.div
              initial={{ opacity: 0, y: -10, scale: 0.95 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: -10, scale: 0.95 }}
              transition={{ duration: 0.15, ease: "easeOut" }}
              className="absolute z-50 w-full mt-1 bg-white dark:bg-[#1c1c1e] border border-gray-200 rounded-[11px] shadow-xl overflow-hidden"
            >
              {options.map(opt => opt.disabled ? (
                <div key={opt.id} aria-disabled data-option-disabled={opt.id} title={opt.disabled}
                  className={`w-full text-left px-3 py-2 text-[14px] text-gray-300 cursor-not-allowed select-none ${value === opt.id ? 'bg-[#f0f0f2] dark:bg-[#2e2e31] font-medium' : ''}`}>
                  {opt.name}
                </div>
              ) : (
                <button
                  key={opt.id}
                  onClick={() => { onChange(opt.id); setIsOpen(false); }}
                  className={`w-full text-left px-3 py-2 text-[14px] hover:bg-[#f5f5f7] dark:hover:bg-[#2e2e31] transition-colors ${value === opt.id ? 'bg-[#f0f0f2] dark:bg-[#2e2e31] font-medium text-[#0071e3] dark:text-[#4da3ff]' : 'text-gray-700'}`}
                >
                  {opt.name}
                </button>
              ))}
            </motion.div>
          </>
        )}
      </AnimatePresence>
    </div>
  );
}

// SOTA 배지 — 회사마다 지금 가장 좋은 모델(lib/model-groups SOTA_MODEL_IDS).
function SotaBadge() {
  return (
    <span data-sota title="SOTA — 이 회사에서 지금 가장 좋은 모델"
      className="shrink-0 inline-flex items-center gap-0.5 px-1.5 py-[3px] rounded-full text-[9.5px] font-semibold leading-none tracking-[0.04em] bg-[#0071e3]/10 text-[#0071e3] dark:bg-[#4da3ff]/15 dark:text-[#4da3ff]">
      <Crown size={9} strokeWidth={2.5} />SOTA
    </span>
  );
}

// 출시 예정 배지(26.12.17~) — SOTA 배지와 같은 모양 · 회색.
function SoonBadge() {
  return (
    <span data-soon-badge
      className="shrink-0 inline-flex items-center px-1.5 py-[3px] rounded-full text-[9.5px] font-semibold leading-none tracking-[0.02em] bg-black/5 text-gray-500 dark:bg-white/10 dark:text-gray-400">
      출시 예정
    </span>
  );
}

// Model 칸 드롭다운(26.12.12~) — CustomSelect 모양 · 움직임 그대로에 회사 묶음 · SOTA 배지를 더했다(묶음 · 순서 · SOTA 는 lib/model-groups).
// 모델이 열 개를 넘어 목록이 길다 — 열 때 버튼 아래(모자라면 위)에 남은 높이만큼만 펴고 안에서 굴린다. 고른 모델이 가운데 오게.
// 회사가 하나만 보여도 머리줄은 그린다(목록 모양이 늘 같게).
// soon(26.12.17~) — 출시 예정 모델: 목록에 흐리게 보이고 누를 수 없다(고른 칸으로도 안 보임 — 저장값이 그 모델이면 placeholder).
// 동시 생성의 두 번째 모델 칸(26.12.18~, dual): 칸 · 줄 표시가 data-dual-select · data-dual-option 이다(첫 모델 칸과 안 섞이게). blocked = 지금 설정 · 레퍼런스로
// 같이 못 보내는 까닭 — 흐리게 · 누를 수 없음 · 이름 아래 회색 한 줄. 고른 값이면 칸에는 그대로 보인다(빨간 줄은 패널이 그린다). defaultOpen = 처음 그릴 때 연다.
function ModelSelect({ value, options, onChange, placeholder, dual, defaultOpen }: { value: string, options: { id: string, name: string, provider?: string, soon?: boolean, blocked?: string }[], onChange: (val: string) => void, placeholder?: string, dual?: boolean, defaultOpen?: boolean }) {
  const [isOpen, setIsOpen] = useState(false);
  const [drop, setDrop] = useState({ up: false, max: 360 });
  const btnRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const selected = options.find(o => o.id === value && !o.soon) || (placeholder ? null : options.find(o => !o.soon) || null);
  const groups = groupModelsByCompany(options);
  const optAttr = dual ? 'data-dual-option' : 'data-model-option';
  const open = () => {
    const r = btnRef.current?.getBoundingClientRect();
    if (r) {
      const below = window.innerHeight - r.bottom - 12, above = r.top - 12;
      const up = below < 240 && above > below;
      setDrop({ up, max: Math.max(160, Math.min(420, up ? above : below)) });
    }
    setIsOpen(true);
  };
  useEffect(() => { if (defaultOpen) open(); }, []);   // eslint-disable-line react-hooks/exhaustive-deps
  // 열자마자 고른 모델을 목록 가운데로(그리기 전에 — 굴러가는 게 보이지 않게. 전역 smooth 스크롤은 이 목록만 끈다)
  useLayoutEffect(() => {
    const list = listRef.current;
    if (!isOpen || !list) return;
    const el = [...list.querySelectorAll<HTMLElement>(`[${optAttr}]`)].find(e => e.getAttribute(optAttr) === value);
    if (el) list.scrollTop = Math.max(0, el.offsetTop - (list.clientHeight - el.offsetHeight) / 2);
  }, [isOpen]);

  return (
    <div className="relative">
      <button
        ref={btnRef}
        type="button"
        data-model-select={dual ? undefined : true}
        data-dual-select={dual ? true : undefined}
        aria-haspopup="listbox"
        aria-expanded={isOpen}
        onClick={() => (isOpen ? setIsOpen(false) : open())}
        className="w-full flex items-center justify-between gap-2 px-3 py-2 text-left bg-[#fafafc] dark:bg-[#242426] border-[3px] border-black/5 dark:border-white/10 rounded-[11px] text-[14px] focus:outline-none focus:border-[#0071e3] transition-colors"
      >
        {selected ? (
          <span className="flex-1 min-w-0 flex items-center gap-1.5">
            <span className="truncate">{selected.name}</span>
            {isSotaModel(selected.id) && <SotaBadge />}
            {/* 회사 이름은 닫힌 칸에 적지 않는다(12/20 사용자 "어쩔 땐 회사 이름까지 붙고 어쩔 땐 아니던데") — 예전엔 남는 자리에 다 들어갈 때만 보여
                모델 이름 길이 · 창 너비에 따라 들쭉날쭉했다(Seedance 2.6 칸엔 ByteDance 가 숨고 HappyWan 칸엔 Alibaba 가 보임). 회사는 펼친 목록의 묶음 제목이 말한다. */}
          </span>
        ) : <span className="truncate text-gray-400">{placeholder}</span>}
        <ChevronDown size={16} className={`shrink-0 transition-transform duration-200 ${isOpen ? 'rotate-180' : ''}`} />
      </button>
      <AnimatePresence>
        {isOpen && (
          <>
            <div className="fixed inset-0 z-40" onClick={() => setIsOpen(false)} />
            <motion.div
              initial={{ opacity: 0, y: drop.up ? 10 : -10, scale: 0.95 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: drop.up ? 10 : -10, scale: 0.95 }}
              transition={{ duration: 0.15, ease: "easeOut" }}
              style={{ transformOrigin: drop.up ? 'bottom' : 'top' }}
              className={`absolute z-50 w-full ${drop.up ? 'bottom-full mb-1' : 'mt-1'} bg-white dark:bg-[#1c1c1e] border border-gray-200 rounded-[11px] shadow-xl overflow-hidden`}
            >
              <div ref={listRef} role="listbox" className="relative overflow-y-auto overscroll-contain py-1" style={{ maxHeight: drop.max, scrollBehavior: 'auto' }}>
                {groups.map((g, i) => (
                  <div key={g.provider} role="group" aria-label={g.label} data-model-group={g.provider} className={i ? 'mt-1 border-t border-black/5 dark:border-white/10' : ''}>
                    <div aria-hidden className="px-3 pt-2 pb-1 text-[10.5px] font-semibold uppercase tracking-[0.06em] text-gray-500 select-none">{g.label}</div>
                    {g.options.map(opt => opt.soon ? (
                      <div
                        key={opt.id}
                        role="option"
                        aria-selected={false}
                        aria-disabled
                        data-model-option={opt.id}
                        data-model-soon
                        title="출시 예정 — 아직 고를 수 없어요"
                        className="w-full flex items-center gap-1.5 text-left pl-5 pr-3 py-1.5 text-[14px] text-gray-400 dark:text-gray-500 cursor-not-allowed select-none"
                      >
                        <span className="truncate">{opt.name}</span>
                        <SoonBadge />
                      </div>
                    ) : opt.blocked ? (
                      <div
                        key={opt.id}
                        role="option"
                        aria-selected={value === opt.id}
                        aria-disabled
                        {...{ [optAttr]: opt.id }}
                        data-dual-blocked={dual ? true : undefined}
                        title={opt.blocked}
                        className={`w-full flex flex-col items-start text-left pl-5 pr-3 py-1.5 cursor-not-allowed select-none ${value === opt.id ? 'bg-[#f0f0f2] dark:bg-[#2e2e31]' : ''}`}
                      >
                        <span className="max-w-full flex items-center gap-1.5 text-[14px] text-gray-400">
                          <span className="truncate">{opt.name}</span>
                          {isSotaModel(opt.id) && <SotaBadge />}
                        </span>
                        <span className="block text-[11px] leading-4 text-gray-400 break-keep">{opt.blocked}</span>
                      </div>
                    ) : (
                      <button
                        key={opt.id}
                        type="button"
                        role="option"
                        aria-selected={value === opt.id}
                        {...{ [optAttr]: opt.id }}
                        onClick={() => { onChange(opt.id); setIsOpen(false); }}
                        className={`w-full flex items-center gap-1.5 text-left pl-5 pr-3 py-1.5 text-[14px] hover:bg-[#f5f5f7] dark:hover:bg-[#2e2e31] transition-colors ${value === opt.id ? 'bg-[#f0f0f2] dark:bg-[#2e2e31] font-medium text-[#0071e3] dark:text-[#4da3ff]' : 'text-gray-700'}`}
                      >
                        <span className="truncate">{opt.name}</span>
                        {isSotaModel(opt.id) && <SotaBadge />}
                      </button>
                    ))}
                  </div>
                ))}
              </div>
            </motion.div>
          </>
        )}
      </AnimatePresence>
    </div>
  );
}


// 동시 생성 요약 한 줄(26.12.18~) — 그 모델로 실제로 나갈 값. 보낼 때와 같은 함수(clampResolution · applyTaskConstraints · resolveOutputFormat ·
// modelHdrAt · klAudioFor)로 센다. k = 칸 이름 — 두 줄을 칸끼리 맞대어 다른 값만 칠한다. 소리(audio)는 두 줄이 다를 때만 보인다.
function dualSummaryOf(s: GenerationSettings, allow4k: boolean, videos: number): { k: string; v: string }[] {
  const meta = MODELS.find(m => m.id === s.model);
  const eff = applyTaskConstraints(s.model, s.mode, { ratio: s.ratio, duration: s.duration, resolution: clampResolution(s.model, s.resolution, allow4k), draft: s.draft });
  const res = eff.resolution || s.resolution;
  const out = [
    { k: 'model', v: meta?.name || s.model },
    { k: 'res', v: eff.draft ? 'Draft 480p' : res === '4k' ? '4K' : res === '2k' ? '2K' : res },
    { k: 'dur', v: durationLockedFor(s.model, s.mode) ? '원본 길이' : eff.duration === -1 ? 'Auto' : `${eff.duration}초` },
    { k: 'ratio', v: ratioLockedFor(s.model, s.mode) ? '원본 비율' : eff.ratio },
    { k: 'fmt', v: resolveOutputFormat(s.model, s.output_format, res) || 'mp4' },
  ];
  if (modelHdrAt(s.model, res) && s.dynamic_range === 'hdr') out.push({ k: 'hdr', v: 'HDR' });
  const kl = modelProvider(s.model) === 'kling' ? klAudioFor(s.model, s.mode, klHasOf(s.mode, videos), s.audio_mode) : undefined;
  // 마지막 프레임을 받으면 소리를 끄는 규칙은 BytePlus 쪽만(send-request · atlas 와 같게) — HappyWan 은 둘 다 된다.
  const sound = kl ? kl !== 'off'
    : modelAudioAlways(s.model) || (!!s.generate_audio && !(s.return_last_frame && !meta?.noLastFrame && modelProvider(s.model) !== 'alibaba'));
  out.push({ k: 'audio', v: kl === 'original' ? '원본 소리' : sound ? '소리' : '무음' });
  return out;
}

export function SettingsPanel() {
  const { projects, currentProjectId, updateProjectSettings, addAsset, removeAsset, replaceAsset, replaceAllAssets, setAssetOrder, assetCollections, projectCollectionId, mentionedElementImages, billingProjects, billingProjectKey, setBillingProjectKey, trackerReachable, split, paneFocus, agentWaitingBilling, setDualModel, setDualPick } = useAppStore();
  const [assetIdInput, setAssetIdInput] = useState('');
  const [assetIdType, setAssetIdType] = useState<'image_url' | 'video_url' | 'audio_url'>('image_url');
  const [dragOverAssetId, setDragOverAssetId] = useState<string | null>(null);
  const [elementOpen, setElementOpen] = useState(false);
  // 회사마다의 키 · 보내는 길 — 바뀌면 모델 목록이 다시 그려지게 구독한다(값은 providerKeyOn 이 스토어에서 읽는다). 훅이라 아래 '프로젝트 없으면 null' 보다 앞에 둔다.
  useAppStore(providerKeySig);
  // 출시 예정 잠금(26.12.17~) — 바뀌면 목록을 다시 그린다.
  const klingOpen = useAppStore(s => s.klingOpen);
  // 개인판 보내는 길(26.12.9~) — 바뀌면 모델 목록이 다시 그려지게 구독한다(값은 modelOnRoute 가 스토어에서 읽는다).
  const personalRoute = useAppStore(s => s.personalRoute);
  // 태스크 찾기(Ctrl+F)가 카드로 갈 때 — 라이브러리에 가려 도착한 카드가 안 보이면 안 된다.
  useEffect(() => {
    const close = () => setElementOpen(false);
    window.addEventListener('seedance:close-overlays', close);
    return () => window.removeEventListener('seedance:close-overlays', close);
  }, []);
  // Slider drafts: while dragging, the value lives in local state (re-renders this
  // panel only) and is committed to the store ONCE on release. Writing the store per
  // drag-tick re-serialized the whole persisted blob + re-rendered the entire app
  // dozens of times a second — the duration/output gauges visibly stuttered.
  const [draftDuration, setDraftDuration] = useState<number | null>(null);
  const [draftOutput, setDraftOutput] = useState<number | null>(null);
  // A project switch mid-drag must not carry a stale draft over.
  useEffect(() => { setDraftDuration(null); setDraftOutput(null); }, [currentProjectId]);

  // Clear the per-row replace highlight when a drag ends anywhere (ESC-cancel
  // or drop), so an abandoned drag doesn't leave a row stuck highlighted.
  useEffect(() => {
    const clear = () => setDragOverAssetId(null);
    window.addEventListener('dragend', clear);
    window.addEventListener('drop', clear);
    return () => { window.removeEventListener('dragend', clear); window.removeEventListener('drop', clear); };
  }, []);

  const project = projects.find((p) => p.id === currentProjectId);
  // 레퍼런스 주소 입력 칸은 그 프로젝트 것 — 칸을 바꾸면 비운다(26.10.2004 감사: A 에서 친 주소가 B 패널에 남았다).
  useEffect(() => { setAssetIdInput(''); }, [currentProjectId]);

  // 모델 바꾸기 안내(26.12.18~, 위 SwitchNote). 훅이라 아래 'if (!project) return null' 보다 위에 둔다.
  const [switchNote, setSwitchNote] = useState<SwitchNote | null>(null);
  // 보내면(카드가 생기면) 닫는다 — 되돌리기가 보낸 뒤의 상태를 뒤집지 않게. 다른 프로젝트를 보는 동안은 그 프로젝트로 돌아왔을 때 본다.
  const lastMsgId = project?.messages?.[project.messages.length - 1]?.id ?? '';
  useEffect(() => {
    setSwitchNote(n => (n && n.projectId === project?.id && n.lastMsgId !== lastMsgId ? null : n));
  }, [project?.id, lastMsgId]);
  // 초기화(설정 · 레퍼런스를 비움)도 닫는다 — 그 뒤 되돌리기는 엉뚱한 것을 되살린다.
  useEffect(() => {
    const onReset = () => setSwitchNote(null);
    window.addEventListener('seedance:reset', onReset);
    return () => window.removeEventListener('seedance:reset', onReset);
  }, []);
  // 바꾼 뒤 다른 손질도 닫는다(26.12.18 리뷰) — 설정 · 레퍼런스가 바꾼 직후의 그 객체(after)가 아니면 사용자가 손댄 것이다(모드 · 작업 ·
  // 재사용 · 레퍼런스 넣기 · 빼기 · 설정 칸 하나라도). 깊게 견주지 않는다 — 객체가 바뀌었으면 손댄 것. 모양 재기만 끝난 것은 예외(after 를 새것으로).
  // 닫으면서 ChatArea 에 'dismiss' — 되돌리기가 없으니 작성 칸 기억도 버린다.
  useEffect(() => {
    const n = switchNote;
    if (!n || !project || n.projectId !== project.id) return;
    if (project.settings === n.after.settings && project.assets === n.after.assets) return;
    if (project.settings === n.after.settings && metaFillOnly(n.after.assets, project.assets)) {
      setSwitchNote({ ...n, after: { ...n.after, assets: project.assets } });
      return;
    }
    setSwitchNote(null);
    modelSwitchEvent(n.projectId, 'dismiss');
  }, [switchNote, project?.id, project?.settings, project?.assets]);   // eslint-disable-line react-hooks/exhaustive-deps
  // 동시 생성(26.12.18~) — '+ 동시 생성'을 눌러 둘째 모델을 고르는 중(아직 project.dualModel 없음). 프로젝트를 바꾸면 접는다.
  const [dualPicking, setDualPicking] = useState(false);
  useEffect(() => { setDualPicking(false); }, [currentProjectId]);
  // 레퍼런스 파일 모양(가로 · 세로 · 용량 · 형식 · 길이)을 비어 있는 칸만 한 번 잰다 — 모델을 바꿀 때 refFit 이 새 한도로 대 본다(store ensureAssetMeta).
  useEffect(() => { if (project?.id) void ensureAssetMeta(project.id); }, [project?.id, project?.assets]);

  // 프로젝트마다 보던 자리(26.10.2001~). 작업창을 나눠 칸을 오가면 설정 패널이 그 칸의 프로젝트로 바뀌는데, 스크롤은
  // 픽셀 그대로 남아 다른 프로젝트의 엉뚱한 칸을 보여 줬다. 돌아오면 그 프로젝트에서 보던 자리로, 처음이면 맨 위로.
  // 그리기 전에(layout effect) 옮긴다 — 한 프레임이라도 다른 자리가 보이면 출렁임이 그대로다. scroll-behavior 가
  // 전역 smooth 라 instant 로. (훅이라 아래 'if (!project) return' 보다 위에 둔다.)
  const panelRef = useRef<HTMLDivElement>(null);
  const panelScrollMemo = useRef(new Map<string, number>());
  const panelProjectRef = useRef<string | null>(null);
  const rememberPanelScroll = () => {
    const el = panelRef.current;
    if (el && panelProjectRef.current) panelScrollMemo.current.set(panelProjectRef.current, el.scrollTop);
  };
  useLayoutEffect(() => {
    panelProjectRef.current = currentProjectId;
    const el = panelRef.current;
    if (el && currentProjectId) el.scrollTo({ top: panelScrollMemo.current.get(currentProjectId) ?? 0, behavior: 'instant' as ScrollBehavior });
  }, [currentProjectId]);

  if (!project) return null;
  const { settings, assets } = project;
  // 프로젝트 코드(과금) — 앱 전체에 하나(공동 코드, 26.10.2004~ · 저장). 아래 권한 · 4K · 모델 목록은 전부 이 값으로 묻는다.
  const needsBillingSelection = !billingProjectKey; // strict: no code → block generation
  // 골라 둔 코드가 지금 목록에 없다(종료 직후 60초 확인 전 · 목록이 아직 옛것). 보낼 때도 막힌다(handleSend).
  const billingMissing = !!billingProjectKey && billingProjects.length > 0 && !findBillingProject(billingProjects, billingProjectKey);
  // 코드를 기다리는 에이전트 요청 수(26.10.2002~ — 서버가 코드가 생길 때까지 붙잡아 둔다, 10분). 코드가 하나라 다 더한다.
  const agentWaiting = Object.values(agentWaitingBilling).reduce((a, b) => a + b, 0);
  const isOmni = modelProvider(settings.model) === 'gemini'; // Gemini Omni → different settings surface
  // HappyWan(알리바바, 26.12.08~) — 시댄스와 같은 화면을 쓰되 BytePlus 것(에셋 방패 · 'URL / Asset ID' · 편집/연장 뜻 안내 ·
  // '마지막 프레임이면 소리 끔')만 감춘다. 모드는 reference_task_type 으로 못 박아 보내 프롬프트 말투에 기대지 않는다.
  const isHw = modelProvider(settings.model) === 'alibaba';
  // MiniMax(26.12.12~)도 BytePlus 것을 감춘다 — 편집 · 연장 · 마지막 프레임이 없어 그 칸들은 저절로 안 보인다.
  const isMm = modelProvider(settings.model) === 'minimax';
  // Kling(26.12.15~)도 BytePlus 것을 감춘다. 소리 · 멀티샷은 아래 klOptions 한 덩어리(규칙은 src/lib/kling.ts 한 곳 — 보내기도 같은 함수로 거절한다).
  const isKl = modelProvider(settings.model) === 'kling';
  // BytePlus 전용 칸(URL / Asset ID 로 추가)을 숨길 때 — HappyWan · MiniMax · Kling · Atlas 길 · MAGI-2 는 BytePlus 에셋을 모른다(26.12.9~).
  // FLUX(26.12.25~)도 BytePlus 것을 감춘다. 소리는 늘 들어가 끄는 칸이 없고(audioAlways), 편집 길이는 원본에 맞춘다(보낼 때 flEditSec).
  const isFl = modelProvider(settings.model) === 'bfl';
  // Muse Video 2(26.12.25~) — 같은 규칙.
  const isMt = modelProvider(settings.model) === 'meta';
  const offBp = isHw || isMm || isKl || isFl || isMt || personalRoute === 'atlas' || modelProvider(settings.model) === 'sandai';
  // ── Kling 소리 · 멀티샷(26.12.15~) ──
  // 고를 수 있는 값이 모델 × 모드 × 넣은 영상(참고 · 편집)에 따라 달라진다 — 패널은 지금 넣은 것으로 계산해 보이고, 안 되는 칸은 잠가 실제로 나갈 값을 보인다
  // (화면에서 보내면 그 값으로 나간다 — klPayload 와 같은 함수). 저장값은 고치지 않는다(모드를 바꾸면 돌아온다 — 위 'DISPLAY flags' 규칙).
  const klOptions = isKl ? (() => {
    const has = klHasOf(settings.mode, assets.filter(a => a.type === 'video_url').length);
    const choices = klAudioChoices(settings.model, settings.mode, has);
    // 보이는 값 = 화면에서 보낼 때 나가는 값(klAudioFor · klMultiShotFor — klPayload 와 같은 함수). 안 되는 값을 골라 뒀어도(모드 · 영상을 바꾼 뒤) 잠근 칸이 실제 값을 보인다 —
    // 12/15 사용자 "버튼 자체를 막아두는 게 낫지 않아?" 전엔 고른 값을 켠 채 주황 글 + 보내면 거절이었다. 저장값은 그대로(모드를 되돌리면 돌아온다).
    const audioNow: KlAudio = klAudioFor(settings.model, settings.mode, has, settings.audio_mode);
    // 소리는 다른 모델과 같은 체크박스(Generate Audio)로 — 12/15 사용자 "아이콘 통일". 3갈래(만들기 · 없음 · 원본)는 칸 둘로 나눈다:
    //   Generate Audio = native ↔ off(둘 다 될 때만 켜고 끔) · Keep Original Audio = original(넣은 영상이 있을 때만 보임).
    const shownAudio = audioNow;
    const genOpen = choices.includes('off') && choices.includes('native');
    const showOrig = choices.includes('original');
    const setAudio = (c: KlAudio) => updateProjectSettings(project.id, { audio_mode: c, generate_audio: c !== 'off' });
    const otherThan = (not: KlAudio): KlAudio => choices.find(c => c !== not) ?? klAudioFor(settings.model, settings.mode, has, undefined);
    // 칸마다 [체크박스 | 이름 + 그 아래 설명] 한 모양(12/15 사용자 "설명 열도 별로고 깔끔하지도 않고") — 설명은 이름 아래 같은 줄에 맞춘다
    //   (예전엔 ml-6 으로 밀어 체크박스 폭과 어긋났고, 이름 옆 · 칸 밖 글이 섞여 있었다). 못 바꾸는 칸은 잠근 체크박스 + 까닭 한 줄, 어긋난 값은 주황 한 줄.
    const genNote = genOpen ? undefined : showOrig ? '편집에서는 소리를 새로 만들 수 없어요' : '참고 영상을 넣으면 소리를 만들 수 없어요';
    const ms = klMultiShot(settings.model, settings.mode, has);
    const msShown = klMultiShotFor(settings.model, settings.mode, has, settings.multi_shot) ?? true;
    const code = (t: string) => <span className="font-mono text-[10.5px] text-gray-500">{t}</span>;
    const shotHint = <>컷을 나누려면 프롬프트에 {code('shot 1, 3, 장면;')}<br />최대 6컷 · 컷당 1초 이상 · 합 = 영상 길이</>;
    const row = (o: { on: boolean; locked?: boolean; title: string; note?: ReactNode; tag: string; onChange?: (v: boolean) => void }) => (
      <label className={`flex items-start gap-2 ${o.locked ? 'cursor-not-allowed' : 'cursor-pointer'}`}>
        <input type="checkbox" checked={o.on} disabled={o.locked} onChange={(e) => o.onChange?.(e.target.checked)} className="rounded text-[#0071e3] dark:text-[#4da3ff] focus:ring-[#0071e3] shrink-0 mt-[3px]" {...{ [o.tag]: '' }} />
        <span className="min-w-0">
          <span className={`block text-[14px] leading-5 ${o.locked ? 'text-gray-400' : 'text-gray-700'}`}>{o.title}</span>
          {o.note ? <span className="block text-[11px] leading-4 mt-0.5 text-gray-400">{o.note}</span> : null}
        </span>
      </label>
    );
    return (
      <div className="space-y-3" data-kling-options>
        {row({ on: shownAudio === 'native', locked: !genOpen, title: 'Generate Audio', note: genNote, tag: 'data-kl-audio-gen', onChange: (v) => setAudio(v ? 'native' : otherThan('native')) })}
        {showOrig && row({ on: shownAudio === 'original', title: 'Keep Original Audio', note: '넣은 영상의 소리를 그대로 써요', tag: 'data-kl-audio-orig', onChange: (v) => setAudio(v ? 'original' : otherThan('original')) })}
        {ms.shown ? row({ on: msShown, locked: ms.fixed !== undefined, title: 'Multi-shot', tag: 'data-kl-multishot',
            note: ms.fixed === false ? '편집에서는 쓸 수 없어요' : !msShown ? '한 컷으로 만들어요' : ms.fixed ? <>참고 영상을 넣으면 늘 켜져요<br />{shotHint}</> : shotHint,
            onChange: (v) => updateProjectSettings(project.id, { multi_shot: v }) }) : null}
      </div>
    );
  })() : null;
  // 원천 길에서 골라 둔 모드가 Atlas 길에는 없나(Muse 이어 만들기, 27.1.2~) — 칸이 첫 모드를 고른 것처럼 보이지 않게 이름과 까닭을 보인다.
  const modeWhy = isOmni ? '' : modeRouteReason(settings.model, settings.mode);
  // 키가 있어야 보이는 회사(HappyWan · MiniMax)의 키가 지금 없나 — 자리 글 · 안내가 같이 본다(Atlas 길은 Atlas 키 하나라 안 따진다).
  const keyOff = (model: string) => personalRoute !== 'atlas' && !providerKeyOn(model);
  const modelMeta = MODELS.find(m => m.id === settings.model);
  // 초기화 — 모드 · 비율 · 해상도 · 길이를 따로 적은 모델(MAGI-2)은 그 모델 기본값으로(일반 기본값 16:9 · 720p 가 그 모델 목록 밖일 수 있다)
  const magiLike = (model: string) => {
    const m = MODELS.find(x => x.id === model);
    if (!m?.modes && !m?.ratios && !m?.noAutoDuration) return {};
    return { mode: (m.modes?.[0] ?? 'text_to_video') as GenerationMode, resolution: m.defaults?.resolution ?? m.res?.[0] ?? '1080p', ratio: m.defaults?.ratio ?? m.ratios?.[0] ?? '16:9',
      duration: m.defaults?.duration ?? 5, generate_audio: true, return_last_frame: false };
  };
  // The task as this model actually understands it. Never read settings.omniTask raw in
  // the render path — a project can hold a task belonging to the other Omni model.
  const omniTask = resolveOmniTask(settings.model, settings.omniTask);
  // Edit and Extend take their FRAMING from the source clip — the API rejects aspect_ratio
  // for both. Resolution is a different story, and calling it "source-driven" was my error:
  // both tasks accept and honour it (measured 2026-08-28 — a 360p source with
  // resolution:'1080p' returned 1920x1080). OMITTING it is what caps the output at 720p,
  // which is why extending a 4K clip came back 720p. Ratio picker hides; resolution stays.
  const omniRatioFromSource = isOmni && (omniTask === 'edit' || omniTask === 'extend');
  // Live 2.5 4K permission for the selected billing project (sheet column F, 26.11.1801~ — allowedResolutions applies it
  // only to gated models, so 2.0/Omni 4K never ask). Derived every render, so a grant/revoke lands as soon as the poll
  // updates billingProjects.
  const allow4k = isFourKAllowed({ billingProjectKey, billingProjects });
  const resOptions = RESOLUTIONS.filter(r => allowedResolutions(settings.model, allow4k).includes(r.id));
  // '4k' is still the saved setting but isn't currently permitted. We deliberately do NOT
  // rewrite settings here — that would mutate the project out from under someone who may
  // be mid-prompt. Show the state instead; handleSend does the actual clamp to 1080p when
  // the queue is fired (and only then writes back).
  // Derived from the OPTION LIST, not from allow4k directly: the tracker's 4K grant is a
  // BytePlus-only control now, so Omni offers 4K with allow4k false and neither notice may
  // fire there. resOptions is already structural ∩ policy for this model.
  const fourKAvailable = resOptions.some(r => r.id === '4k');
  const fourKBlocked = settings.resolution === '4k' && !fourKAvailable;
  // 4K is in this model's structural list but the project isn't granted it AND the user
  // hasn't got it selected — so fourKBlocked is false, the option is simply absent from the
  // dropdown, and nothing says why ("4k는 어디갔누"). The silence is the bug, not the gate.
  // Only shown while the picker is actually visible (edit/extend hide it entirely).
  const fourKHidden = !fourKAvailable && !fourKBlocked && modelResolutions(settings.model).includes('4k');
  // 초안 모드. 해상도를 대신 정하는 방식이라 해상도 드롭다운 안에 한 칸으로 둔다 — 토글을
  // 따로 두면 '해상도 1080p' 와 '초안 켜짐' 이 동시에 보여 둘 중 무엇이 나가는지 헷갈린다.
  // 저장된 resolution 은 그대로 두므로 초안을 끄면 쓰던 해상도로 돌아온다.
  const draftAvailable = !isOmni && modelSupportsDraft(settings.model);
  // 저장값이 없으면 모델 기본값(2.5 = Draft). 보내는 쪽(applyTaskConstraints)과 같은 함수로 판단한다.
  const draftOn = draftAvailable && draftEffective(settings.model, settings.draft);
  // 이름은 짧게 'Draft' — 이 칸은 ~140px 라 'Draft (480p) → 1080p' 는 잘린다. 흐름은 바로
  // 아래 한 줄이 말한다.
  const resSelectOptions = draftAvailable ? [...resOptions, { id: DRAFT_OPTION, name: 'Draft' }] : resOptions;
  const [durMin, durMax] = modelDurationRange(settings.model);   // 2.0: 4–15 (unchanged)
  const imgMax = modelImageMax(settings.model);                  // 2.0: 9 (unchanged)
  const vidMax = modelVideoMax(settings.model);                  // 2.0: 3 (unchanged)
  const audMax = modelAudioMax(settings.model);                  // 2.0: 3 (unchanged)
  // 편집 · 연장의 수(26.10.2801~). 2.0 은 편집 영상 1(교체) · 연장 영상 3 · 연장 이미지 0 그대로, 2.5 는 모델 정보대로.
  const editCaps = modeRefCaps(settings.model, 'edit_video');
  const extendCaps = modeRefCaps(settings.model, 'extend_video');
  const refVidSec = modelRefVideoSec(settings.model);            // 2.0: 15.2 (unchanged)
  const refVidMin = refVideoMinSecFor(settings.model, settings.mode); // 2.5 편집 4s · Muse Video 2 는 모든 모드 4s · 그 외 2s
  const refAudSec = modelRefAudioSec(settings.model);            // 2.0: 15.2 · 2.5: 30.2
  // The cap to enforce for a given asset type — video and audio have separate per-model
  // limits, so passing one for both (what totalDurationError used to get) is wrong.
  // 합계 상한은 대개 클립 하나의 상한과 같다 — 따로 적은 모델(FLUX, 26.12.25~)만 다르다(store modelRefSumSec).
  const refSecFor = (t: 'video_url' | 'audio_url') => modelRefSumSec(settings.model, t);
  // 2.5 makes editing / extension / frame-driven generation inherit framing from the source,
  // so `adaptive` is the only ratio it accepts — and editing additionally pins duration to
  // -1 (output matches the source clip). Which modes those are is declared on the model,
  // not spelled out here, so the panel and the send path can never disagree.
  // (multimodal_reference can ALSO get re-classified by prompt wording, but that we can't
  // predict from the mode — translateError handles that case instead.)
  const ratioLockedToSource = ratioLockedFor(settings.model, settings.mode);
  // 비율이 잠겼을 때 "무엇을" 따라가는지. 문구가 한 벌뿐이라 모드 넷이 나눠 쓰고 있었고,
  // 이미지를 받는 두 모드까지 "원본 영상" 이라고 말했다.
  // 잠기는 모드 목록은 store.ts(adaptiveOnly)가 갖고 있으므로 여기 또 만들지 않는다 —
  // 이미지냐 영상이냐는 모드 이름이 이미 답하고 있다. adaptiveOnly 에 새 모드가
  // 들어와도 이름만 규칙에 맞으면 문구가 따라온다.
  // Omni 는 mode 필드가 무의미하므로(옛 Seedance 잔재) omniTask 로 판단한다 —
  // edit/extend 둘 다 영상을 받는다.
  const ratioLockLabel = omniRatioFromSource ? '원본 영상 따라감'
    : /^image_to_video/.test(settings.mode) ? '원본 이미지 따라감'
    : '원본 영상 따라감';
  // 비율을 못 고르는 이유만 말하면 "그래서 뭘 어쩌라고" 가 남는다. 실제로 5504x3072(1.79:1)
  // 이미지를 넣어 1926x1076 이 나온 일이 있었다 — 1080p 픽셀 수는 그대로고 모양만 소스를
  // 따라간 것인데, 화질이 깎인 것으로 읽힌다. 손댈 수 있는 곳이 어디인지 여기서 말해준다.
  const ratioLockHint = ratioLockLabel === '원본 이미지 따라감'
    ? '비율을 첨부 이미지에서 그대로 따옵니다. 해상도 설정은 픽셀 수만 정하므로, 16:9 가 아닌 이미지를 넣으면 1920x1080 이 아닌 크기로 나옵니다.'
    : '비율을 첨부 영상에서 그대로 따옵니다. 해상도 설정은 픽셀 수만 정합니다.';
  // 그 모드에서 adaptive 를 안 받는 모델(MiniMax 글→영상, 26.12.12~) — 저장된 adaptive 는 그대로 두고(모드를 바꾸면 돌아온다), 보이는 값은 실제로 나갈
  // 기본 비율(store applyModeConstraints 와 같은 규칙). 안 적은 모델은 저장값 그대로.
  const shownRatio = settings.ratio === 'adaptive' && modelNoAdaptive(settings.model, settings.mode) ? (modelMeta?.defaults?.ratio ?? '16:9') : settings.ratio;
  const durationLockedToSource = durationLockedFor(settings.model, settings.mode);
  // ★ These are DISPLAY flags. They must never write to the project.
  // A constraint is a function of (model, mode) — it is not a property of the project, so
  // burning it into stored settings is destructive: pick Edit Video (duration pinned to -1),
  // switch to Extend Video (which pins only the ratio), and the -1 is still sitting there
  // with nothing to put the user's own duration back. It reads as "Extend forces Auto",
  // and it is really "Edit overwrote your setting and nobody restored it". The same trap
  // was already learned for the 4k clamp — §5-2's rule that the permission watcher never
  // calls updateProjectSettings and the downgrade happens at send time only.
  // So: the panel shows the effective value, the stored value is left alone, and
  // handleSend applies applyTaskConstraints() to the PAYLOAD. Leave the mode, get your
  // ratio and duration back exactly as you set them.
  // Two very different situations, and calling both "권한 해제" would be wrong. On a fresh
  // project with no code yet (new · first open after the 26.10.2001 update) has an empty key, so
  // a saved 4k setting lands here — telling the user their access was revoked would be alarming
  // and false. Picking the project's code restores 4k immediately.
  const fourKBlockedReason = !billingProjectKey ? 'no-project' : 'no-permission';
  // Model-level grant (2.5). Derived every render like allow4k, so a sheet flip lands as
  // soon as the 60s poll updates billingProjects — no second copy of the truth to sync.
  const modelAllowed = isModelAllowed(settings.model, { billingProjectKey, billingProjects });
  const modelLabel = MODELS.find(m => m.id === settings.model)?.name || klSoonName(settings.model) || '이 모델';
  // Models you can actually pick. A model this project isn't granted is FILTERED OUT, the
  // same treatment 4k gets in allowedResolutions() — a tier you don't have shouldn't be
  // selectable and then refused. Derived every render, so a sheet flip lands with the 60s poll.
  // ★ "No project picked yet" is NOT the same answer as "denied", and the list must not
  // conflate them. A project with no code yet has an empty key —
  // filtering on it would mean the panel claims 2.5 doesn't exist, before it has any
  // idea whether you have it. Nothing can be sent without a project anyway (handleSend
  // stops there first), so showing the full list while the answer is unknown gives nothing
  // away and costs nothing. Pick a project and the real answer applies immediately.
  // The stored settings.model is deliberately never rewritten to match either — that would
  // knock every saved 2.5 project down to 2.0 on restart. The placeholder below covers the
  // gap instead; the send gate (client + server) is what actually enforces this.
  // HappyWan(알리바바)은 코드를 고르기 전에도 팀 키가 있어야 보인다 — isModelAllowed 가 그 확인을 하지만 코드가 없으면 위 까닭으로 건너뛰므로 따로.
  // 보내는 길(26.12.9~): Atlas 길이면 Atlas 에 있는 모델만(옴니 ✗ · MAGI-2 ✓), 원천 길이면 MAGI-2 ✗. HappyWan 키는 원천 길에서만 본다.
  // 키로 받는 다른 회사(MiniMax · Kling · FLUX …)도 같다 — 원천 길이면 그 회사 키가 있어야 보인다(판정은 store providerKeyOn 한 곳).
  const selectableModels = PICKABLE_MODELS.filter(m => modelOnRoute(m.id) && !keyOff(m.id) && (!billingProjectKey || isModelAllowed(m.id, { billingProjectKey, billingProjects })));
  // 출시 예정(26.12.17~): Kling 은 잠금이 닫혀 있으면 키 · 권한과 상관없이 목록에 흐리게만 보인다(누를 수 없음). 순서는 PICKABLE_MODELS 그대로.
  const soonIds = new Set(PICKABLE_MODELS.filter(m => !klingOpen && m.provider === 'kling' && modelOnRoute(m.id)).map(m => m.id));
  const pickRows: { id: string, name: string, provider?: string, soon?: boolean }[] = PICKABLE_MODELS.filter(m => soonIds.has(m.id) || selectableModels.includes(m)).map(m => soonIds.has(m.id) ? { ...m, soon: true } : m);
  // Kling 4.0 계열(26.12.30~) — 3.0 이 보이는 자리에서만 그 아래 '출시 예정' 줄로(키가 없는 팀 · Atlas 길에 4.0 줄만 덩그러니 남지 않게).
  const modelOptions = pickRows.some(m => m.provider === 'kling') ? [...pickRows, ...KL_SOON_MODELS.map(m => ({ ...m, provider: 'kling', soon: true }))] : pickRows;
  // Shown when the stored model isn't in the list above, so the control reads as "not
  // available to you" instead of silently displaying the first option as if it were picked.
  // Formats this model offers, and which one is in effect right now.
  const outputFormats = modelOutputFormats(settings.model);
  const currentOutputFormat = resolveOutputFormat(settings.model, settings.output_format, settings.resolution);
  // 이 해상도에서 되는 형식(26.12.18~ HappyWan Prime 4K 는 mp4 만) — 안 되는 버튼은 잠그고 까닭을 한 줄로. 고른 값(output_format)은 그대로 둔다(1080p 로 내리면 돌아온다).
  const formatsNow = modelOutputFormatsAt(settings.model, settings.resolution);
  // HDR(dynamic_range) — HappyWan Prime 4K 에서만(modelHdrAt). 보이는 값 = 보내는 값(send-request 가 같은 함수로 맞춘다).
  const hdrShown = !isOmni && modelHdrAt(settings.model, settings.resolution);
  const hdrOn = hdrShown && settings.dynamic_range === 'hdr';
  const modelPlaceholder = selectableModels.some(m => m.id === settings.model)
    ? undefined
    : !modelOnRoute(settings.model) ? `${modelLabel} (${routeBlockReason(settings.model)})`
    : modelComingSoon(settings.model) ? `${modelLabel} (출시 예정)`
    : keyOff(settings.model) ? `${modelLabel} (${PERSONAL ? '키 없음' : '팀 키 없음'})` : `${modelLabel} (권한 없음)`;
  // ── 동시 생성(26.12.18~) — 둘째 모델(project.dualModel)로 같은 프롬프트 · 레퍼런스를 한 번에 보낸다(send-request sendDual) ──
  // 후보 = 위 Model 목록(권한 · 길 · 키) − 첫 모델 − Omni − 출시 예정. 같이 못 보내는 후보는 까닭(dualFit 첫 줄)과 함께 흐리게.
  // 고른 뒤 설정 · 레퍼런스 · 프롬프트 멘션이 바뀌어 안 맞게 되면 빨간 줄 + 끄기 버튼 — 보내기도 같은 dualFit 으로 막는다(ChatArea handleSend).
  const dualModel = project.dualModel;
  const dualPick = project.dualPick;
  const dualCtx = { allow4k, mentionedElementImages };
  // 고른 값(dualPick)은 지금 둘째 모델 것이다 — 후보 목록의 다른 모델을 대 볼 때는 싣지 않는다(그 모델로 바꾸면 지워진다).
  const tryDualFit = (b: string) => {
    try { return dualFit(settings, b, assets, dualCtx, b === dualModel ? dualPick : undefined); } catch (e) { console.warn('[동시 생성] 확인 실패', e); return { settings: { ...settings, model: b }, reasons: ['동시 생성 확인에 실패했어요'] }; }
  };
  const dualShown = !!dualModel || (!isOmni && dualPicking);
  const dualOptions = dualShown && !isOmni
    ? modelOptions.filter(m => !m.soon && m.id !== settings.model && modelProvider(m.id) !== 'gemini')
        .map(m => ({ id: m.id, name: m.name, provider: m.provider, blocked: tryDualFit(m.id).reasons[0] || undefined }))
    : [];
  const dualName = dualModel ? (MODELS.find(m => m.id === dualModel)?.name || dualModel) : '';
  const dualNow = dualModel && !isOmni && dualModel !== settings.model ? tryDualFit(dualModel) : null;
  const dualBad = !dualModel ? ''
    : isOmni ? 'Omni(구글)는 동시 생성을 할 수 없어요'
    : dualModel === settings.model ? '첫 모델과 같은 모델이에요'
    : !dualOptions.some(o => o.id === dualModel) ? `${dualName} 은(는) 지금 고를 수 없어요 — 권한 · 키 · 보내는 길을 확인해 주세요`
    : dualNow?.reasons[0] || '';
  const dualReady = !!dualModel && !dualBad && !!dualNow;
  // 비율 · 길이 칸이 받을 수 있는 값 — 둘 다 되는 것만(dualCommon: 그 값으로 바꿔 dualFit 과 같은 판정을 대 본다).
  const dualCom = dualNow ? (() => { try { return dualCommon(settings, dualNow.settings.model, { allow4k }, [durMin, durMax], dualPick); } catch { return null; } })() : null;
  // 둘째 모델만의 칸(26.12.18~) — 해상도 · 출력 형식 · HDR 은 모델마다 달라도 되므로 둘째 모델 칸에서 따로 고른다(store dualSettingsB).
  // 보이는 값 = 보낼 값(dualNow.settings). 고르면 Project.dualPick 에 남고, 둘째 모델을 바꾸면 지워진다.
  const dualB = dualNow && dualOptions.some(o => o.id === dualModel) ? dualNow.settings : null;
  // 둘째 모델이 초안을 받으면(2.5) 해상도 목록 끝에 'Draft' — 위 첫 모델 칸과 같은 모양. 안 고르면 최종(dualSettingsB 가 false 로 못 박음).
  const dualDraftOk = !!dualB && modelSupportsDraft(dualB.model);
  const dualResOpts = dualB ? [...RESOLUTIONS.filter(r => allowedResolutions(dualB.model, allow4k).includes(r.id)), ...(dualDraftOk ? [{ id: DRAFT_OPTION, name: 'Draft' }] : [])] : [];
  const dualFmtOpts = dualB ? modelOutputFormatsAt(dualB.model, dualB.resolution) : [];
  const dualFmtNow = dualB ? resolveOutputFormat(dualB.model, dualB.output_format, dualB.resolution) : undefined;
  const dualHdrShown = !!dualB && modelHdrAt(dualB.model, dualB.resolution);
  const [durLo, durHi] = dualCom?.dur ?? [durMin, durMax];
  const dualSummary = dualReady ? (() => {
    const videos = assets.filter(a => a.type === 'video_url').length;
    const a = dualSummaryOf(settings, allow4k, videos), b = dualSummaryOf(dualNow!.settings, allow4k, videos);
    const val = (l: typeof a, k: string) => l.find(t => t.k === k)?.v;
    const sameAudio = val(a, 'audio') === val(b, 'audio');
    return [a, b].map((line, i) => line.filter(t => t.k !== 'audio' || !sameAudio)
      .map(t => ({ ...t, diff: t.k !== 'model' && val(i ? a : b, t.k) !== t.v })));
  })() : null;
  const dualOff = () => { setDualPicking(false); setDualModel(project.id, undefined); };
  // Single store write on slider release (no-op if nothing is in flight).
  // Omni 길이 — 범위는 모델에서(1.2: 3~15s, 연장은 붙일 길이 3~10s). 보이는 값 = 보내는 값(send-request 도 같은 범위로 자른다).
  // 첫·끝 프레임 · 참조 영상 수는 길이에 따라 막히므로 슬라이더 밑에 바로 말한다(보낼 때도 같은 문구로 멈춘다).
  const [omniDurLo, omniDurHi] = resolveOmniTask(settings.model, settings.omniTask) === 'extend' ? modelExtendAddRange(settings.model) : modelDurationRange(settings.model);
  const omniDur = draftDuration ?? Math.max(omniDurLo, Math.min(omniDurHi, settings.duration || 5));
  const omniDurWarn = (() => {
    const t = resolveOmniTask(settings.model, settings.omniTask);
    if (t === 'image_to_video' && assets.some(a => a.role === 'last_frame') && modelHasFirstLastFrame(settings.model) && omniDur > modelFirstLastMaxSec(settings.model)) {
      return `시작·끝 프레임을 둘 다 넣으면 ${modelFirstLastMaxSec(settings.model)}초까지예요 — 길이를 줄이거나 끝 프레임을 빼 주세요`;
    }
    const nv = assets.filter(a => a.type === 'video_url').length;
    if (t === 'reference_to_video' && nv > omniRefVideoMax(settings.model, omniDur)) {
      return `${omniDur}초에서는 참조 영상이 ${omniRefVideoMax(settings.model, omniDur)}개까지예요(지금 ${nv}개) — 길이를 줄이거나 영상을 빼 주세요`;
    }
    return null;
  })();
  const commitDuration = () => { if (draftDuration != null) { updateProjectSettings(project.id, { duration: draftDuration }); setDraftDuration(null); } };
  const commitOutput = () => { if (draftOutput != null) { updateProjectSettings(project.id, { output_count: draftOutput }); setDraftOutput(null); } };
  // Start/End frames are ROLE-addressed in the payload (ChatArea sets content[].role
  // from asset.role), so their position in this list means NOTHING to the API — it is
  // pure display. But the user reads the list top-down as "start → end", so a pair that
  // renders End-above-Start looks broken, and a ⠿ grip that lets you scramble a fixed
  // pair is an affordance for a move with no meaning.
  //   → When the panel holds only frames: pin the display order and drop the grip.
  // Derived from asset.role, NOT from a mode/model list — so this covers Seedance 2.0 /
  // 2.5 / mini / fast and Omni, plus any future frame mode, with nothing to keep in sync.
  // The `every` guard is the safety belt: frame modes cap uploads at the 1-2 frames and
  // reject other types, so a mixed list shouldn't exist — if one ever does, we leave the
  // order completely alone rather than reshuffle someone's reference assets.
  const FRAME_RANK: Record<string, number> = { first_frame: 0, last_frame: 1 };
  const framesFixed = assets.length > 0 && assets.every(a => a.role in FRAME_RANK);
  const displayAssets = framesFixed
    ? [...assets].sort((a, b) => FRAME_RANK[a.role] - FRAME_RANK[b.role])
    : assets;
  // Names come from the SAME array that gets rendered — indexing a differently-ordered
  // list would put the "Start Frame" label on the End Frame row.
  const namedAssets = getAssetNames(displayAssets);
  const boundCollectionName = currentProjectId ? assetCollections.find(c => c.id === projectCollectionId[currentProjectId])?.name : undefined;

  const availableTypes = useMemo(() => {
    if (isOmni) {
      // Omni: no audio ever; text→none, edit/extend→video, else images. Coerce any
      // empty/legacy/other-model task to text_to_video (task is always explicit).
      const t = resolveOmniTask(settings.model, settings.omniTask);
      if (t === 'text_to_video') return [];
      // Extend takes exactly the same asset shape as Edit — 1 source clip, no images —
      // which is what keeps it out of the reference/element machinery entirely.
      if (t === 'edit' || t === 'extend') return ['video_url'];
      if (t === 'reference_to_video') return ['image_url', 'video_url']; // images (≥1) + optional 1 video ref
      return ['image_url']; // image_to_video
    }
    if (settings.mode === 'extend_video') {
      const c = modeRefCaps(settings.model, 'extend_video');
      return [...(c.image > 0 ? ['image_url' as const] : []), 'video_url' as const, ...(c.audio > 0 ? ['audio_url' as const] : [])];
    }
    if (settings.mode === 'edit_video') return ['image_url', 'video_url', 'audio_url'];
    if (settings.mode === 'multimodal_reference') return ['image_url', 'video_url', 'audio_url'];
    if (settings.mode === 'image_to_video_first' || settings.mode === 'image_to_video_first_last') return ['image_url'];
    return [];
  }, [settings.mode, isOmni, settings.omniTask, settings.model]);

  useEffect(() => {
    if (availableTypes.length > 0 && !availableTypes.includes(assetIdType)) {
      setAssetIdType(availableTypes[0] as any);
    }
  }, [availableTypes, assetIdType]);

  // 모델 바꾸기(26.12.18~). 설정은 settingsForModel, 레퍼런스는 refFit(store.ts) — 새 모델이 못 받는 것만 빼고 역할을 새 모드에 맞춘다.
  // 예전엔 회사가 바뀌거나 모드 · Omni 작업이 강제되면 레퍼런스를 통째로 지웠고, 같은 회사 안에서는 지우기 전 목록으로 한도 토스트를 띄웠다.
  // 남은 칸은 id 그대로(프롬프트 알약이 그 id 로 붙어 있다). 바꾼 것 · 뺀 것과 까닭은 Model 칸 아래 안내로 — 되돌리기가 있다.
  // 레퍼런스 종류 칸(assetIdType)은 위 availableTypes 효과가 새 모드에 맞춘다.
  const refLabel = (a: Asset, i: number) => {
    const n = a.file_name ? fileBaseName(a.file_name) : namedAssets.find(x => x.id === a.id)?.name;
    return n || `${i + 1}번째`;
  };
  const handleModelChange = (val: string) => {
    // 지금 모델을 다시 누름 — 아무것도 안 한다(안내 · 되돌리기 · 작성 칸 기억을 그대로 둔다).
    if (val === settings.model) return;
    const before = { settings: { ...settings }, assets: [...assets] };
    // Omni 의 Image to Video 는 첫 · 첫+끝 둘 다다 — 모드를 늘 정해 넘긴다: 끝 프레임이 있으면 첫+끝, 없으면 첫 프레임.
    // (settingsForModel 은 남은 모드로 아는데, Omni 로 오기 전의 첫+끝이 남아 있으면 끝 프레임 없이 첫+끝으로 갔다.)
    const curTask = isOmni ? resolveOmniTask(settings.model, settings.omniTask) : '';
    const prev: GenerationSettings = curTask === 'image_to_video' && modelProvider(val) !== 'gemini'
      ? { ...settings, mode: assets.some(a => a.role === 'last_frame') ? 'image_to_video_first_last' : 'image_to_video_first' } : settings;
    let next: ReturnType<typeof settingsForModel>;
    try {
      next = settingsForModel(prev, val, { allow4k });
    } catch (e) {
      // 정리가 실패해도 모델은 바꾼다 — 남은 값은 보낼 때 검사가 본다.
      console.warn('[모델 바꾸기] 설정 정리 실패', e);
      setSwitchNote(null);
      updateProjectSettings(project.id, { model: val });
      if (dualModel && (val === dualModel || modelProvider(val) === 'gemini')) dualOff();
      return;
    }
    let fit: ReturnType<typeof refFit>;
    try {
      fit = refFit(val, next.settings, assets, { mentionedElementImages });
    } catch (e) {
      console.warn('[모델 바꾸기] 레퍼런스 정리 실패 — 레퍼런스는 그대로 둔다', e);
      fit = { keep: assets, drop: [], blockers: [] };
    }
    const roleMoved = fit.keep.filter(a => assets.find(x => x.id === a.id)?.role !== a.role);
    const assetsChanged = fit.drop.length > 0 || roleMoved.length > 0;
    // 동시 생성: 첫 모델을 둘째 모델로 바꾸면 둘을 맞바꾼다(옛 첫 모델이 새 설정 · 남은 레퍼런스로 같이 나갈 수 있을 때) — 안 되면 끈다. Omni 로 가면 끈다.
    let dualNext = dualModel, dualLine = '';
    if (dualModel) {
      const oldName = MODELS.find(m => m.id === settings.model)?.name || settings.model;
      if (modelProvider(val) === 'gemini') { dualNext = undefined; dualLine = '동시 생성 끔 — Omni(구글)는 동시 생성을 할 수 없어요'; }
      else if (val === dualModel) {
        let why = !selectableModels.some(m => m.id === settings.model) || soonIds.has(settings.model) || modelProvider(settings.model) === 'gemini'
          ? `${oldName} 은(는) 두 번째 모델로 고를 수 없어요` : '';
        if (!why) { try { why = dualFit(next.settings, settings.model, fit.keep, dualCtx).reasons[0] || ''; } catch { why = '확인 실패'; } }
        dualNext = why ? undefined : settings.model;
        dualLine = why ? `동시 생성 끔 — ${why}` : `동시 생성 모델을 맞바꿈 — 두 번째 모델은 이제 ${oldName}`;
      }
    }
    // 작성 칸 알약 — 레퍼런스를 빼면 ChatArea 가 그 알약을 지운다. 되돌리기에서 되살리게 바꾸기 직전 작성 칸을 적어 두라고 알린다.
    // 안 빼면 지울 알약이 없다 — 지난 바꾸기의 기억만 버리게 한다(ChatArea 는 'before' 다음 첫 레퍼런스 변화를 이 바꾸기로 본다).
    modelSwitchEvent(project.id, fit.drop.length ? 'before' : 'dismiss');
    // 한 이벤트 안의 두 set() 은 React 가 한 번에 그린다.
    updateProjectSettings(project.id, next.settings);
    if (assetsChanged) replaceAllAssets(project.id, fit.keep);
    if (dualNext !== dualModel) { setDualModel(project.id, dualNext); if (!dualNext) setDualPicking(false); }
    const lines = next.changes.map(c => `${c.label} ${c.from} → ${c.to} — ${c.reason}`);
    if (dualLine) lines.push(dualLine);
    for (const d of fit.drop) lines.push(`레퍼런스 '${refLabel(d.asset, assets.indexOf(d.asset))}' 뺌 — ${d.reason}`);
    if (roleMoved.length) {
      const names = roleMoved.slice(0, 3).map(a => {
        const old = assets.find(x => x.id === a.id);
        return `'${refLabel(a, old ? assets.indexOf(old) : 0)}' ${ROLE_LABEL[old?.role || ''] || old?.role} → ${ROLE_LABEL[a.role] || a.role}`;
      });
      lines.push(`레퍼런스 역할을 새 모드에 맞춤 — ${names.join(', ')}${roleMoved.length > 3 ? ` 외 ${roleMoved.length - 3}개` : ''}`);
    }
    if (!lines.length && !fit.blockers.length) { setSwitchNote(null); return; }
    const name = MODELS.find(m => m.id === val)?.name || val;
    // 바꾼 직후의 그 객체 — 이것과 다르면(위 효과) 사용자가 손댄 것이라 안내를 닫는다.
    const now = useAppStore.getState().projects.find(p => p.id === project.id);
    setSwitchNote({
      projectId: project.id,
      title: lines.length ? `${name} 으로 바꾸며 정리했어요` : `${name} 으로 바꿨어요 — 보내기 전에 확인해 주세요`,
      lines,
      blockers: fit.blockers,
      undo: dualNext !== dualModel ? { ...before, dual: { model: dualModel } } : before,
      after: { settings: now?.settings ?? next.settings, assets: now?.assets ?? fit.keep, dual: dualNext },
      lastMsgId,
    });
  };
  // 되돌리기 — 바꾸기 전 모델 · 설정 통째 · 레퍼런스 목록 그대로(같은 id · 순서 · 역할 · 주소 · 모양, 다시 올리지 않는다).
  // 바꾼 뒤에 새로 넣은 레퍼런스는 버리지 않고 뒤에 붙인다 — 사용자가 한 일이다.
  const undoModelSwitch = () => {
    const n = switchNote;
    setSwitchNote(null);
    if (!n) return;
    try {
      const cur = useAppStore.getState().projects.find(p => p.id === n.projectId);
      if (!cur) return;
      // 바꾼 뒤에 생긴 키(Omni 작업 등)도 비운다 — 병합(updateProjectSettings)이 남기지 않게.
      const restore: Partial<GenerationSettings> = { ...n.undo.settings };
      for (const k of Object.keys(cur.settings) as (keyof GenerationSettings)[]) if (!(k in restore)) (restore as any)[k] = undefined;
      const had = new Set(n.undo.assets.map(a => a.id));
      const added = cur.assets.filter(a => !had.has(a.id));
      const restoredAssets = [...n.undo.assets, ...added];
      // 동시 생성 — 바꾸며 맞바꾸거나 껐으면 그 전 값으로(그 뒤 사용자가 둘째 모델을 또 바꿨으면 그것을 둔다).
      // 되살린 첫 모델이 둘째 모델과 같아지면(바꾼 뒤 옛 모델을 둘째로 고름) 맞바꾼다 — 둘째 = 되돌리기 전 첫 모델(같이 나갈 수 있을 때), 안 되면 끈다.
      let dual = n.undo.dual && cur.dualModel === n.after.dual ? n.undo.dual.model : cur.dualModel;
      let dualMsg = '';
      if (dual && dual === n.undo.settings.model) {
        const other = cur.settings.model;
        const otherName = MODELS.find(m => m.id === other)?.name || other;
        let why = other === dual || !selectableModels.some(m => m.id === other) || soonIds.has(other) || modelProvider(other) === 'gemini'
          ? `${otherName} 은(는) 두 번째 모델로 고를 수 없어요` : '';
        if (!why) { try { why = dualFit(n.undo.settings, other, restoredAssets, dualCtx).reasons[0] || ''; } catch { why = '확인 실패'; } }
        dual = why ? undefined : other;
        dualMsg = why ? `동시 생성 끔 — ${why}` : `동시 생성 모델을 맞바꿈 — 두 번째 모델은 이제 ${otherName}`;
      }
      updateProjectSettings(n.projectId, restore);
      replaceAllAssets(n.projectId, restoredAssets);
      if (dual !== cur.dualModel) { setDualModel(n.projectId, dual); if (!dual) setDualPicking(false); }
      if (dualMsg) window.dispatchEvent(new CustomEvent('seedance:toast', { detail: { msg: dualMsg, ok: !!dual } }));
      // 뺐던 레퍼런스의 알약 — ChatArea 가 바꾼 뒤로 작성 칸을 안 고쳤으면 적어 둔 작성 칸으로 되돌린다.
      modelSwitchEvent(n.projectId, 'undo');
    } catch (e) {
      console.warn('[모델 바꾸기] 되돌리기 실패', e);
    }
  };

  const handleModeChange = (newMode: GenerationMode) => {
    if (newMode === settings.mode) return;
    // Each mode starts from THIS model's defaults, not from whatever the previous mode
    // left behind. Modes differ in what they even accept (2.5 editing pins ratio+duration,
    // extension pins only ratio), so carrying values across is how a setting from one mode
    // shows up looking like a bug in another. Assets go too — the modes take different
    // reference kinds, and a leftover clip either blocks the new upload or gets sent as
    // the wrong role.
    const modeDefaults = settingsDefaultsFor(settings.model, newMode);
    updateProjectSettings(project.id, {
      mode: newMode,
      ...modeDefaults,
      // Disable return_last_frame if not applicable for the new mode
      ...(RETURN_LAST_FRAME_MODES.includes(newMode) ? {} : { return_last_frame: false }),
      // HDR 은 4K 를 떠나면 지운다(모드 기본 해상도가 4K 가 아니면) — 다시 4K 를 골라도 SDR 에서 시작한다.
      ...(!modelHdrAt(settings.model, modeDefaults.resolution) ? { dynamic_range: undefined } : {}),
    });
    assets.forEach(a => removeAsset(project.id, a.id));
    setAssetIdType('image_url');
  };

  // Omni task switch — mirror handleModeChange: each task expects different assets
  // (edit=video, reference=images, image_to_video=frame, text=none), so clear the old
  // refs on switch. Without this, stale assets from the previous task block/err the new
  // one (e.g. leftover images make Edit reject, a leftover video blocks a new upload).
  const handleOmniTaskChange = (val: string) => {
    if (val === settings.omniTask) return;
    updateProjectSettings(project.id, { omniTask: val });
    assets.forEach(a => removeAsset(project.id, a.id));
    setAssetIdType('image_url');
  };

  const handleAddAssetId = () => {
    if (!assetIdInput.trim()) return;
    if (settings.mode === 'text_to_video') return;

    let role: AssetRole = 'reference_image';
    if (assetIdType === 'video_url') role = 'reference_video';
    if (assetIdType === 'audio_url') role = 'reference_audio';

    // 받는 꼴(26.11.2301~): http(s) 주소는 그대로, 그 밖은 BytePlus 에셋 ID 로 다듬는다(asset-… → asset://asset-…). 모양이 아니면 거절 + 이유.
    // 예전에는 아무 글에나 asset:// 를 붙여 넣어(빈칸 든 글 · Asset://Asset://…) 보낼 때 BytePlus 오류로만 알았다.
    const raw = assetIdInput.trim();
    const finalUrl = /^https?:\/\//i.test(raw) ? raw : normalizeAssetRef(raw);
    if (!finalUrl) { alert('BytePlus 에셋 ID 모양이 아니에요 — asset- 로 시작하는 ID(예: asset-20260410114236-8cdfz)나 asset://… 주소를 넣어 주세요. http(s) 주소도 돼요.'); return; }
    // 에셋은 에이전트와 같은 함수로 붙인다(칸 수 · 역할 · 중복 — send-request attachAssetRefTo 한 곳). 아래는 http(s) 주소만.
    if (finalUrl.startsWith('asset://')) {
      const why = attachAssetRefTo(projectAssetSink(project.id), finalUrl, assetIdType);
      if (why) { alert(why); return; }
      setAssetIdInput('');
      return;
    }

    if (settings.mode === 'image_to_video_first' && assetIdType === 'image_url') {
      role = 'first_frame';
      if (assets.some(a => a.role === 'first_frame')) { alert('시작 프레임이 이미 있어요 — 지우고 넣어 주세요.'); return; }
    }

    if (settings.mode === 'image_to_video_first_last' && assetIdType === 'image_url') {
      const hasFirst = assets.some(a => a.role === 'first_frame');
      const hasLast = assets.some(a => a.role === 'last_frame');
      if (hasFirst && hasLast) { alert('시작 · 끝 프레임이 다 있어요 — 하나를 지우고 넣어 주세요.'); return; }
      role = hasFirst ? 'last_frame' : 'first_frame';
    }
    if (assets.some(a => a.url === finalUrl && a.type === assetIdType)) { alert('이미 넣은 레퍼런스예요.'); return; }

    let currentCount = assets.filter(a => a.type === assetIdType).length;
    let maxAllowed = Infinity;
    if (settings.mode === 'multimodal_reference') {
      if (assetIdType === 'image_url') maxAllowed = imgMax;
      if (assetIdType === 'video_url') maxAllowed = vidMax;
      if (assetIdType === 'audio_url') maxAllowed = audMax;
    } else if (settings.mode === 'edit_video') {
      if (assetIdType === 'image_url') maxAllowed = imgMax;
      if (assetIdType === 'video_url') maxAllowed = editCaps.video;
      if (assetIdType === 'audio_url') maxAllowed = audMax;
    } else if (settings.mode === 'extend_video') {
      if (assetIdType === 'video_url') maxAllowed = extendCaps.video;
      if (assetIdType === 'image_url') maxAllowed = extendCaps.image;
      if (assetIdType === 'audio_url') maxAllowed = extendCaps.audio;
    }

    if (currentCount >= maxAllowed) {
      alert(`이 모드에서는 ${assetIdType === 'image_url' ? '이미지' : assetIdType === 'video_url' ? '영상' : '오디오'}를 ${maxAllowed}개까지 넣을 수 있어요.`);
      return;
    }

    addAsset(project.id, { type: assetIdType, url: finalUrl, role, file_name: finalUrl });
    setAssetIdInput('');
  };

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>, role: AssetRole, type: 'image_url' | 'video_url' | 'audio_url') => {
    let files = Array.from(e.target.files || []);

    let currentCount = assets.filter(a => a.type === type).length;
    let maxAllowed = Infinity;

    if (isOmni) {
      // Omni limits (per task): images ≤10; video = edit/extend(1 source) / reference(1 ref) /
      // else none; no audio. No Seedance-style 15s total-duration rule (skipped below).
      // Read the task through resolveOmniTask so a value the CURRENT model doesn't offer
      // can't widen a cap (a stored 'extend' on the preview must not unlock a video slot).
      const omniT = resolveOmniTask(settings.model, settings.omniTask);
      if (type === 'image_url') maxAllowed = imgMax; // modelImageMax — never a literal (see the 9-vs-10 note in store.ts)
      // Edit/Extend act ON one clip, so exactly 1. Reference takes several: 3 verified
      // working 2026-08-28 (the old cap of 1 came from a doc line saying multiple videos
      // were unsupported — no longer true), read from the model so it can't drift.
      else if (type === 'video_url') maxAllowed = (omniT === 'edit' || omniT === 'extend') ? 1 : omniT === 'reference_to_video' ? vidMax : 0;
      else maxAllowed = 0;
    } else if (settings.mode === 'multimodal_reference') {
      if (type === 'image_url') maxAllowed = imgMax;
      if (type === 'video_url') maxAllowed = vidMax;
      if (type === 'audio_url') maxAllowed = audMax;
    } else if (settings.mode === 'edit_video') {
      if (type === 'image_url') maxAllowed = imgMax;
      if (type === 'video_url') maxAllowed = editCaps.video;
      if (type === 'audio_url') maxAllowed = audMax;
    } else if (settings.mode === 'extend_video') {
      if (type === 'video_url') maxAllowed = extendCaps.video;
      if (type === 'image_url') maxAllowed = extendCaps.image;
      if (type === 'audio_url') maxAllowed = extendCaps.audio;
    } else if (settings.mode === 'image_to_video_first' && type === 'image_url') {
      maxAllowed = 1;
    } else if (settings.mode === 'image_to_video_first_last' && type === 'image_url') {
      maxAllowed = 1;
      currentCount = assets.filter(a => a.role === role).length;
    }

    const availableSlots = Math.max(0, maxAllowed - currentCount);
    const skipped: string[] = [];
    if (files.length > availableSlots) {
      skipped.push(...files.slice(availableSlots).map(f => `${f.name}: 한도 ${maxAllowed}개 초과로 제외됨`));
      files = files.slice(0, availableSlots);
    }

    (async () => {
      const rejected = [...skipped];
      for (const file of files) {
        try {
          const originalPath = getFilePath(file);
          // Attach → media-cache only. R2 upload is deferred to send time so
          // every R2 object is created with a task to be tied to (no orphans).
          if (type === 'image_url') {
            const sizeErr = validateImageFile(file, modelMediaShape(settings.model));
            if (sizeErr) { rejected.push(`${file.name}: ${sizeErr}`); continue; }
            const dimErr = await validateImageDimensions(file, modelMediaShape(settings.model));
            if (dimErr) { rejected.push(`${file.name}: ${dimErr}`); continue; }
            const thumbnailUrl = await createThumbnail(file);
            const cacheId = await cacheFile(file);
            addAsset(project.id, { type, url: '', role, file_name: file.name, cacheId, thumbnailUrl, ...(originalPath ? { originalPath } : {}) });
          } else {
            const checked = await checkMediaFile(file, type);
            if ('error' in checked) { rejected.push(`${file.name}: ${checked.error}`); continue; }
            const { durationSec } = checked;
            const thumbnailUrl = type === 'video_url' ? await createVideoThumbnail(file).catch(() => '') : undefined;
            const cacheId = await cacheFile(file);
            addAsset(project.id, { type, url: '', role, file_name: file.name, cacheId, ...(durationSec != null ? { durationSec } : {}), ...(thumbnailUrl ? { thumbnailUrl } : {}), ...(originalPath ? { originalPath } : {}) });
          }
        } catch (e: any) {
          console.error('Failed to process file:', e);
          rejected.push(`${file.name}: ${e.message || '처리 실패'}`);
        }
      }
      if (rejected.length > 0) alert(`일부 파일이 추가되지 않았습니다:\n\n${rejected.join('\n')}`);
    })();
    e.target.value = '';
  };

  // 영상 · 오디오 검사 — 새로 넣기와 교체가 같은 규칙을 쓴다(따로 두었더니 교체만 Omni 를 몰라서, 넣을 수 있는 긴 원본이 교체로는 거절됐다).
  // exceptId: 교체라면 나가는 레퍼런스 — 합계에서 뺀다. 통과하면 길이를, 아니면 이유를 돌려준다.
  const checkMediaFile = async (file: File, type: 'video_url' | 'audio_url', exceptId?: string): Promise<{ error: string } | { durationSec: number | null | undefined }> => {
    let vErr: string | null;
    if (type === 'video_url' && isOmni) {
      // Omni edit source: only size (≤50MB) + format matter. No duration/dimension
      // caps (Seedance's 2–15s / 300–6000px rules don't apply); output is always 720p.
      const sizeMB = file.size / (1024 * 1024);
      const okFmt = /\.(mp4|mov|m4v|webm|mpeg|mpg|wmv|3gp|3gpp|flv)$/i.test(file.name) || /^video\//i.test(file.type);
      vErr = sizeMB > 50 ? `비디오 크기 초과: ${sizeMB.toFixed(1)}MB (Omni 최대 50MB)` : !okFmt ? '지원하지 않는 형식 (mp4·mov·webm·mpeg·wmv·3gpp·flv)' : null;
    } else {
      vErr = type === 'video_url' ? await validateVideoFile(file, refVidSec, refVidMin, modelRefVideoMaxPx(settings.model), modelMediaShape(settings.model)) : await validateAudioFile(file, refAudSec);
    }
    if (vErr) return { error: vErr };
    // Combined cap: reference videos ≤ 15s total, reference audio ≤ 15s
    // total. Read fresh assets — earlier loop iterations add to them.
    // Omni has no 15s rule (edit source can be longer, capped only by 50MB), so skip it there.
    const durationSec = await getMediaDurationSec(file, type === 'video_url' ? 'video' : 'audio');
    // Extend refuses a source over 30s at the API ("Videos longer than 30s are not
    // supported for extension") — and it is a hard INPUT cap, not an output budget:
    // a 33s clip is refused even when asked for only +3s. So there is no shorter
    // append that rescues it, and the honest place to say so is here, at attach.
    if (isOmni && type === 'video_url' && resolveOmniTask(settings.model, settings.omniTask) === 'edit') {
      const cap = modelEditMaxSrcSec(settings.model);
      if (cap !== undefined && typeof durationSec === 'number' && durationSec > cap + 0.05) {
        return { error: `${durationSec.toFixed(1)}초 — 편집할 원본은 ${cap}초까지입니다. 잘라서 넣어 주세요` };
      }
    }
    if (isOmni && type === 'video_url' && resolveOmniTask(settings.model, settings.omniTask) === 'extend') {
      const cap = modelExtendMaxSrcSec(settings.model);
      if (cap !== undefined && typeof durationSec === 'number' && durationSec > cap) {
        return { error: `${durationSec.toFixed(1)}초 — 이어붙일 원본은 ${cap}초까지입니다 (최대 ${modelExtendMaxOutSec(settings.model)}초까지 생성 가능)` };
      }
    }
    if (!isOmni) {
      const freshAssets = useAppStore.getState().projects.find(p => p.id === project.id)?.assets || [];
      const totErr = totalDurationError(exceptId ? freshAssets.filter(a => a.id !== exceptId) : freshAssets, type, durationSec, refSecFor(type));
      if (totErr) return { error: totErr };
    }
    return { durationSec };
  };

  // Replaces an existing asset's bytes while preserving its id (so mention pills
  // referencing it stay attached). Used in modes with single-slot assets like
  // edit_video's video, so users can swap the source without deleting+re-adding.
  // 줄마다 마지막으로 고른 교체. 검사 · 썸네일 · 캐시가 비동기라 같은 줄을 연달아 바꾸면 늦게 끝난 쪽이 덮어쓴다(큰 파일 → 작은 파일 순이면 먼저 고른 큰 파일이 남는다).
  const replaceSeq = useRef(new Map<string, number>());
  const handleReplaceFile = async (existing: Asset, file: File) => {
    // Replace must keep the SAME media type (so the asset's role/name/mention
    // stay valid). Block obvious cross-category swaps; ambiguous cases fall
    // through to the per-type validators below.
    const isVid = file.type.startsWith('video/') || /\.(mp4|mov|m4v|webm)$/i.test(file.name);
    const isAud = !isVid && (file.type.startsWith('audio/') || /\.(wav|mp3|mpeg|mpga)$/i.test(file.name));   // .mpeg 는 영상일 수도 있다 — 형식이 영상이면 영상
    const isImg = file.type.startsWith('image/') || /\.(jpe?g|png|webp|bmp|gif|tiff?|heic|heif)$/i.test(file.name);
    if (existing.type === 'image_url' && (isVid || isAud)) { alert('이미지는 이미지로만 교체할 수 있어요.'); return; }
    if (existing.type === 'video_url' && (isImg || isAud)) { alert('비디오는 비디오로만 교체할 수 있어요.'); return; }
    if (existing.type === 'audio_url' && (isImg || isVid)) { alert('오디오는 오디오로만 교체할 수 있어요.'); return; }
    const seq = (replaceSeq.current.get(existing.id) || 0) + 1;
    replaceSeq.current.set(existing.id, seq);
    try {
      const updates: Partial<Asset> = { file_name: file.name };
      const originalPath = getFilePath(file);
      if (originalPath) updates.originalPath = originalPath;
      if (existing.type === 'image_url') {
        const sizeErr = validateImageFile(file, modelMediaShape(settings.model));
        if (sizeErr) { alert(sizeErr); return; }
        const dimErr = await validateImageDimensions(file, modelMediaShape(settings.model));
        if (dimErr) { alert(dimErr); return; }
        updates.thumbnailUrl = await createThumbnail(file);
        // cache only; R2 upload deferred to send time
        updates.url = '';
        updates.cacheId = await cacheFile(file);
      } else {
        // Combined 15s cap — the asset being swapped out doesn't count
        const checked = await checkMediaFile(file, existing.type, existing.id);
        if ('error' in checked) { alert(checked.error); return; }
        updates.durationSec = checked.durationSec ?? undefined;
        if (existing.type === 'video_url') {
          updates.thumbnailUrl = await createVideoThumbnail(file).catch(() => '');
        }
        updates.url = '';
        updates.cacheId = await cacheFile(file);
      }
      if (replaceSeq.current.get(existing.id) !== seq) return;   // 그 사이 다른 파일을 골랐다
      replaceAsset(project.id, existing.id, updates);
    } catch (e: any) {
      alert(`교체 실패: ${e.message || ''}`);
    }
  };

  const renderReplaceButton = (label: string, existing: Asset, accept: string) => {
    const handleDrop = (e: React.DragEvent<HTMLLabelElement>) => {
      e.preventDefault();
      e.stopPropagation();
      const f = e.dataTransfer.files?.[0];
      if (f) handleReplaceFile(existing, f);
    };
    return (
      <label
        className="flex items-center justify-center gap-2 w-full px-3 py-2 rounded-[11px] text-[14px] font-medium transition-colors border-[3px] bg-[#fafafc] dark:bg-[#242426] hover:bg-[#f0f0f2] dark:hover:bg-[#2e2e31] text-[#1d1d1f] dark:text-gray-900 border-black/5 dark:border-white/10 cursor-pointer"
        onDrop={handleDrop}
        onDragOver={(e) => { e.preventDefault(); e.stopPropagation(); }}
        onDragEnter={(e) => { e.preventDefault(); e.stopPropagation(); }}
      >
        <RefreshCw size={16} /> {label}
        <input type="file" accept={accept} className="hidden" onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) handleReplaceFile(existing, f);
          e.target.value = '';
        }} />
      </label>
    );
  };

  // 레퍼런스 · 편집 · 연장 패널의 개수 표 — 한 모양(이름 · n/최대 · 한도). 예전엔 셋이 따로 써서 편집은 영상 줄만, 연장은 한 줄에
  // 몰아 단어 중간에서 줄이 바뀌었다(26.10.2803). 0개를 받는 종류는 부르는 쪽이 빼고 넘긴다.
  const renderRefCounts = (rows: { label: string; n: number; max: number; note: string; sub?: string }[]) => (
    <div className="text-[11px] leading-snug space-y-1">
      {rows.map(r => (
        <div key={r.label} className="flex items-baseline gap-2">
          <span className="w-10 shrink-0 font-semibold text-gray-600">{r.label}</span>
          <span className={`w-10 shrink-0 tabular-nums whitespace-nowrap ${r.n > r.max ? 'text-red-500' : r.n === r.max ? 'text-amber-600' : 'text-gray-700'}`}>{r.n}/{r.max}</span>
          <span className="min-w-0 flex-1 text-gray-400 break-keep">{r.note}{r.sub && <span className="block text-gray-500">{r.sub}</span>}</span>
        </div>
      ))}
    </div>
  );
  const countOf = (t: 'image_url' | 'video_url' | 'audio_url') => assets.filter(a => a.type === t).length;
  // 이미지는 @어셋 멘션 이미지까지 한도에 든다(보낼 때 함께 센다 — send-request).
  const imageRow = (max: number) => ({ label: '이미지', n: countOf('image_url') + mentionedElementImages, max,
    note: `개당 ${modelMediaShape(settings.model)?.image.maxMB ?? 30}MB · ${(modelMediaShape(settings.model)?.image ?? { minPx: 300, maxPx: 6000 }).minPx}~${(modelMediaShape(settings.model)?.image ?? { minPx: 300, maxPx: 6000 }).maxPx}px`, sub: mentionedElementImages > 0 ? `@어셋 ${mentionedElementImages}장 포함` : undefined });
  // 종류를 합친 상한이 종류별 상한만큼 작은 모델(FLUX 8 · 8 · 8 에 합계 8, 26.12.25~)만 한 줄 더 — 넘으면 빨갛게(보낼 때 막힌다, send-request).
  const totalRow = () => {
    const max = isFl ? modelRefTotalFor(settings.model, settings.mode) : undefined;
    return max === undefined ? [] : [{ label: '합계', n: assets.length + mentionedElementImages, max, note: '이미지 · 비디오 · 오디오를 합쳐서' }];
  };
  const audioRow = (max: number) => ({ label: '오디오', n: countOf('audio_url'), max, note: `개당 15MB · 2~${Math.floor(refAudSec)}초` });

  const renderUploadButton = (label: string, role: AssetRole, type: 'image_url' | 'video_url' | 'audio_url', accept: string, multiple: boolean = false, disabled: boolean = false) => {
    const handleDrop = (e: React.DragEvent<HTMLLabelElement>) => {
      e.preventDefault();
      e.stopPropagation();
      if (disabled) return;
      const files = Array.from(e.dataTransfer.files);
      if (files.length === 0) return;
      const syntheticEvent = { target: { files: files as unknown as FileList, value: '' } } as unknown as React.ChangeEvent<HTMLInputElement>;
      handleFileUpload(syntheticEvent, role, type);
    };

    return (
      <label
        className={`flex items-center justify-center gap-2 w-full px-3 py-2 rounded-[11px] text-[14px] font-medium transition-colors border-[3px] ${disabled ? 'bg-[#f5f5f7] dark:bg-[#242426] text-black/20 dark:text-white/25 border-black/5 dark:border-white/10 cursor-not-allowed' : 'bg-[#fafafc] dark:bg-[#242426] hover:bg-[#f0f0f2] dark:hover:bg-[#2e2e31] text-[#1d1d1f] dark:text-gray-900 border-black/5 dark:border-white/10 cursor-pointer'}`}
        onDrop={handleDrop}
        onDragOver={(e) => { e.preventDefault(); e.stopPropagation(); }}
        onDragEnter={(e) => { e.preventDefault(); e.stopPropagation(); }}
      >
        <Upload size={16} /> {label}
        <input type="file" accept={accept} multiple={multiple} disabled={disabled} className="hidden" onChange={(e) => handleFileUpload(e, role, type)} />
      </label>
    );
  };

  return (
    <div ref={panelRef} onScroll={rememberPanelScroll} className="w-80 break-keep break-words bg-[#f5f5f7] dark:bg-[#242426] border-l border-gray-200/60 flex flex-col h-full overflow-y-auto shrink-0"
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => { e.preventDefault(); setDragOverAssetId(null); }}>
      <div className="p-4 border-b border-gray-200/60 flex items-center gap-2 sticky top-0 bg-[#f5f5f7]/80 dark:bg-[#242426]/80 backdrop-blur-xl z-10">
        <Settings size={18} className="text-gray-500" />
        <h2 className="text-[21px] font-semibold text-[#1d1d1f] dark:text-gray-900 tracking-tight">Settings</h2>
        <div className="ml-auto min-w-0 flex items-center gap-2">
          {/* 나눠 보는 중(26.10.2001~)이면 이 설정이 어느 칸 것인지 — 손대는 칸(위쪽 파란 띠)의 프로젝트다. */}
          {split && (
            <span className="min-w-0 flex items-center gap-1 text-[11px] font-medium text-indigo-600 dark:text-indigo-300 bg-indigo-50 dark:bg-indigo-500/15 rounded-md px-1.5 py-0.5"
              title={`${sideOf(split, paneFocus) === 'left' ? '왼쪽' : '오른쪽'} 칸 · ${project.name}`}>
              {sideOf(split, paneFocus) === 'left' ? <PanelLeft size={12} className="shrink-0" /> : <PanelRight size={12} className="shrink-0" />}
              <span className="truncate">{project.name}</span>
            </span>
          )}
          {/* 미니 창 ON/OFF(26.11.17~ 여기 — 왼쪽 사이드바가 좁아서 옮김, MiniToggle.tsx) */}
          <MiniToggle compact={!!split} />
        </div>
      </div>

      {/* 프로젝트마다 새로 그린다(key, 26.10.2001~). 작업창을 나눠 칸을 오가면 프로젝트가 바뀔 때마다 모드별 칸이 접혔다
          펴지는 애니메이션(0.15초 + 0.15초)을 타서 패널 높이가 출렁였다 — 새로 그리면 그 자리에서 바로 뜬다(위아래
          AnimatePresence 의 initial={false}). 같은 프로젝트에서 모드를 바꿀 때의 애니메이션은 그대로다. */}
      <div key={project.id} className="p-4 space-y-6">
        {/* 프로젝트 코드(과금 · 시트 연동) — Generation Settings 위. 생성하려면 반드시 골라야 한다(strict: 없으면 생성 불가).
            앱 전체에 하나(공동 코드, 26.10.2004~ — 작업창을 나눠도 하나, 저장). 2001~2003 은 프로젝트마다였다. 이름은 '프로젝트' 에서
            '프로젝트 코드' 로 바꿨다 — 왼쪽 목록의 프로젝트와 헷갈리지 않게(사용자 2026-10-20). 시트에서 종료되면 자동 해제 후 다시 고르기. */}
        {/* 개인판(26.10.2005~)은 이 자리에 '내 키' — 코드는 개인 한 줄로 고정이라 고를 것이 없다(edition.ts). */}
        {PERSONAL ? <PersonalKeysCard /> : (
        <div className={`bg-white dark:bg-[#1c1c1e] p-4 rounded-[12px] shadow-[0_3px_15px_rgba(0,0,0,0.03)] space-y-2 ${needsBillingSelection || billingMissing || agentWaiting ? 'ring-2 ring-amber-400' : ''}`}>
          <label className="block text-[12px] font-semibold text-black/80 dark:text-white/85 tracking-[-0.12px]">프로젝트 코드</label>
          {/* ★ Empty list is not one state, it is three. Conflating them told users to go
              ask their PM about a roster that was sitting in the sheet the whole time —
              the tracker just hadn't answered yet. trackerReachable carries the server's
              own ok:false all the way to the screen. */}
          {billingProjects.length === 0 ? (
            trackerReachable === false ? (
              <p className="text-[12px] text-amber-600">크레딧 트래커에 연결하지 못했습니다. 자동으로 다시 시도하는 중입니다.<br />(계속되면 PM에게 알려주세요)</p>
            ) : trackerReachable === null ? (
              <p className="text-[12px] text-gray-500">프로젝트 코드 목록을 불러오는 중…</p>
            ) : (
              <p className="text-[12px] text-amber-600">등록된 프로젝트 코드가 없습니다. PM에게 문의하세요.<br />(코드를 고르기 전까지 생성할 수 없습니다)</p>
            )
          ) : (
            <>
              <CustomSelect
                value={billingProjectKey}
                onChange={(key) => setBillingProjectKey(key)}
                // 값은 key(id 또는 'name:이름'), 화면에는 이름만 — id 는 보이지 않게.
                options={billingProjects.map(p => ({ id: p.key || billingKeyOf(p), name: p.project }))}
                placeholder="프로젝트 코드 선택…"
              />
              {needsBillingSelection && <p className="text-[11px] text-amber-600">생성하려면 프로젝트 코드를 고르세요.</p>}
              {split && <p className="text-[11px] text-black/45 dark:text-white/45">두 칸 모두 이 코드로 생성해요.</p>}
              {billingMissing && <p className="text-[11px] text-amber-600">골라 둔 코드가 지금 목록에 없어요(종료됐거나 아직 확인 중) — 다시 골라 주세요.</p>}
              {agentWaiting > 0 && <p className="text-[11px] text-amber-600">에이전트 요청 {agentWaiting}개가 프로젝트 코드를 기다려요 — 고르면 바로 보내요(10분 지나면 취소).</p>}
            </>
          )}
        </div>
        )}

        {/* Generation Mode */}
        <div className="bg-white dark:bg-[#1c1c1e] p-4 rounded-[12px] shadow-[0_3px_15px_rgba(0,0,0,0.03)] space-y-4">
          <div className="flex items-center justify-between border-b border-gray-100 pb-2">
            <h3 className="text-[14px] font-semibold text-[#1d1d1f] dark:text-gray-900 tracking-tight">Generation Settings</h3>
            <button onClick={() => { updateProjectSettings(project.id, { ...defaultSettings, model: settings.model, ...magiLike(settings.model) }); assets.forEach(a => removeAsset(project.id, a.id)); dualOff(); window.dispatchEvent(new CustomEvent('seedance:reset', { detail: { projectId: project.id } })); }} className="text-[11px] text-gray-400 hover:text-red-500 px-2 py-1 rounded-md hover:bg-red-50 active:scale-95 transition-all">
              초기화
            </button>
          </div>

          <div className="space-y-2">
            <label className="block text-[12px] font-semibold text-black/80 dark:text-white/85 tracking-[-0.12px]">Model</label>
            <ModelSelect
              value={settings.model}
              onChange={handleModelChange}
              options={modelOptions}
              placeholder={modelPlaceholder}
            />
            {switchNote && switchNote.projectId === project.id && (
              <div data-model-switch-note className="text-[11px] leading-snug text-amber-700 bg-amber-50 ring-1 ring-inset ring-amber-100 rounded-lg px-3 py-2 space-y-1">
                <p className="font-semibold">{switchNote.title}</p>
                {switchNote.lines.map((l, i) => <p key={i} data-model-switch-line className="break-keep">{l}</p>)}
                {switchNote.blockers.map((b, i) => <p key={`b${i}`} data-model-switch-blocker className="break-keep text-red-600">{b}</p>)}
                <div className="flex justify-end gap-1 pt-0.5">
                  <button type="button" data-model-switch-undo onClick={undoModelSwitch}
                    className="px-2 py-1 rounded-md text-[11px] font-medium text-amber-700 hover:bg-amber-100 active:scale-95 transition-all">되돌리기</button>
                  <button type="button" data-model-switch-dismiss onClick={() => { setSwitchNote(null); modelSwitchEvent(switchNote.projectId, 'dismiss'); }}
                    className="px-2 py-1 rounded-md text-[11px] font-semibold text-amber-700 ring-1 ring-inset ring-amber-200 hover:bg-amber-100 active:scale-95 transition-all">확인</button>
                </div>
              </div>
            )}
            {/* 동시 생성(26.12.18~) — 둘째 모델 칸. 막힌 후보는 흐리게 + 까닭. 고른 모델이 안 맞게 되면 빨간 줄 + 끄기, 맞으면 두 모델이 실제로 나갈 값 한 줄씩. */}
            {dualShown ? (
              <div data-dual-row data-dual-invalid={dualBad ? true : undefined}
                className={`rounded-lg px-3 py-2 space-y-1.5 ring-1 ring-inset ${dualBad ? 'bg-red-50 ring-red-100' : 'bg-gray-50 ring-gray-100'}`}>
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-semibold text-gray-600">두 번째 모델</span>
                  <button type="button" data-dual-off-toggle onClick={dualOff} title="동시 생성 끄기"
                    className="text-[11px] text-gray-400 hover:text-red-500 px-1.5 py-0.5 rounded-md hover:bg-red-50 active:scale-95 transition-all">끄기</button>
                </div>
                {!isOmni && (
                  <ModelSelect dual defaultOpen={!dualModel} value={dualModel || ''} options={dualOptions}
                    onChange={(val) => { setDualModel(project.id, val); setDualPicking(false); }}
                    placeholder={dualModel ? `${dualName} (지금 고를 수 없음)` : '같이 만들 모델 고르기'} />
                )}
                {dualB && (
                  <div data-dual-own className="grid grid-cols-2 gap-1.5">
                    <div data-dual-res>
                      <span className="block text-[10px] font-semibold text-gray-500 mb-0.5">해상도</span>
                      <CustomSelect value={dualDraftOk && dualB.draft ? DRAFT_OPTION : dualB.resolution} options={dualResOpts}
                        onChange={(val) => setDualPick(project.id, val === DRAFT_OPTION ? { draft: true } : { resolution: val, draft: undefined })} />
                    </div>
                    {dualFmtOpts.length > 1 ? (
                      <div data-dual-fmt>
                        <span className="block text-[10px] font-semibold text-gray-500 mb-0.5">출력 형식</span>
                        <CustomSelect value={dualFmtNow || ''} options={dualFmtOpts.map(x => ({ id: x, name: x }))}
                          onChange={(val) => setDualPick(project.id, { output_format: val })} />
                      </div>
                    ) : dualHdrShown ? null : <div />}
                    {dualHdrShown && (
                      <div data-dual-hdr className={dualFmtOpts.length > 1 ? 'col-span-2' : ''}>
                        <span className="block text-[10px] font-semibold text-gray-500 mb-0.5">다이내믹 레인지</span>
                        <div className="grid grid-cols-2 gap-1">
                          {(['sdr', 'hdr'] as const).map(v => {
                            const on = (v === 'hdr') === (dualB.dynamic_range === 'hdr');
                            return (
                              <button key={v} type="button" data-dual-hdr-option={v} onClick={() => setDualPick(project.id, { dynamic_range: v })}
                                className={`px-2 py-1.5 rounded-[9px] border-2 text-[12px] font-medium transition-colors ${on ? 'border-[#0071e3] bg-indigo-50/50 text-[#0071e3] dark:text-[#4da3ff]' : 'border-transparent bg-white dark:bg-[#242426] text-gray-500'}`}>
                                {v.toUpperCase()}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </div>
                )}
                {dualBad ? (
                  <div className="flex items-start justify-between gap-2">
                    <p className="text-[11px] leading-snug text-red-600 break-keep">{dualBad}</p>
                    <button type="button" data-dual-off onClick={dualOff}
                      className="shrink-0 px-2 py-1 rounded-md text-[11px] font-semibold text-red-600 ring-1 ring-inset ring-red-200 hover:bg-red-100 active:scale-95 transition-all">동시 생성 끄기</button>
                  </div>
                ) : dualSummary ? (
                  <div data-dual-summary className="text-[11px] leading-snug text-gray-500 space-y-0.5">
                    {dualSummary.map((line, i) => (
                      <p key={i} data-dual-summary-line={i ? 'b' : 'a'} className="break-keep">
                        {line.map((t, j) => (
                          <span key={t.k}>{j ? ' · ' : ''}<span className={t.k === 'model' ? 'text-gray-700 font-medium' : t.diff ? 'text-indigo-600 font-semibold' : ''}>{t.v}</span></span>
                        ))}
                      </p>
                    ))}
                  </div>
                ) : null}
              </div>
            ) : !isOmni && (
              <button type="button" data-dual-toggle onClick={() => setDualPicking(true)}
                title="같은 프롬프트 · 레퍼런스로 다른 모델 하나를 같이 만들어요"
                className="text-[11px] text-gray-400 hover:text-[#0071e3] px-1 py-0.5 rounded-md transition-colors">+ 동시 생성</button>
            )}
          </div>

          {/* Model permission (tracker sheet column G → allow25). Mirrors the 4k chip:
              never rewrites the stored model, distinguishes "no project picked yet" from
              "this project isn't granted", and refreshes the grant when the user reaches
              for the control. A project with no code yet has an empty key, so without that
              distinction it would read as "your access was revoked". */}
          {!modelAllowed && (
            <p className="text-[11px] text-amber-600 leading-snug -mt-1">
              {!modelOnRoute(settings.model)
                ? (personalRoute === 'atlas' ? `${modelLabel} 은(는) Atlas Cloud 에 없어요 — 설정 › 내 키 에서 보내는 길을 '원천 API' 로 바꾸면 쓸 수 있어요.` : `${modelLabel} 은(는) Atlas Cloud 로만 보낼 수 있어요 — 설정 › 내 키 에서 보내는 길을 'Atlas Cloud' 로 바꿔 주세요.`)
                : modelComingSoon(settings.model)
                ? `${modelLabel} 은(는) 출시 예정이에요 — 지금은 다른 모델을 골라 주세요.`
                : keyOff(settings.model)
                ? (PERSONAL ? `${modelLabel} 키가 없어요 — 설정 › 내 키 에서 본인 ${isMm ? 'MiniMax' : isKl ? 'Kling' : isFl ? 'FLUX' : isMt ? 'Meta' : isHw ? '알리바바' : 'BytePlus'} 키를 넣으면 쓸 수 있어요.` : `이 팀에는 ${modelLabel} 키가 없거나 아직 확인 전이에요 — 프로젝트 코드와 상관없어요. 관리자에게 알려 주세요.`)
                : !billingProjectKey
                ? `프로젝트 코드를 고르면 ${modelLabel} 사용 가능 여부가 확인됩니다.`
                : `이 프로젝트 코드는 ${modelLabel} 권한이 없습니다`}
            </p>
          )}

          <div className="space-y-2">
            <label className="block text-[12px] font-semibold text-black/80 dark:text-white/85 tracking-[-0.12px]">{isOmni ? 'Video task' : 'Generation Mode'}</label>
            {isOmni
              ? <CustomSelect value={resolveOmniTask(settings.model, settings.omniTask)} onChange={handleOmniTaskChange} options={omniTaskOptions(settings.model)} />
              : <CustomSelect value={settings.mode} onChange={(val) => handleModeChange(val as GenerationMode)} options={MODES.filter(m => modelModes(settings.model).includes(m.id))}
                  placeholder={modeWhy ? `${MODES.find(m => m.id === settings.mode)?.name} (사용 불가)` : undefined} />}
            {modeWhy && <p data-mode-route className="text-[11px] text-amber-600 leading-snug break-keep">{modeWhy}</p>}
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-2">
              <label className="block text-[12px] font-semibold text-black/80 dark:text-white/85 tracking-[-0.12px]">Resolution</label>
              {/* When 4k isn't permitted the saved value is missing from the option list.
                  CustomSelect falls back to options[0] ("480p") in that case — a flat lie
                  about what's stored — so pass a placeholder, which it renders instead.
                  The dropdown stays FULLY USABLE: replacing it with a static notice would
                  strand the user, unable to pick 720p/480p without sending first. */}
              {(
                <div onPointerDown={() => window.dispatchEvent(new CustomEvent('seedance:refresh-projects'))}>
                  <CustomSelect
                    value={draftOn ? DRAFT_OPTION : settings.resolution}
                    // 4K 를 떠나면 HDR 도 비운다(26.12.18~ modelHdrAt) — 다시 4K 로 올리면 SDR 에서 시작한다(값이 더 드는 HDR 이 몰래 돌아오지 않게).
                    onChange={(val) => updateProjectSettings(project.id, val === DRAFT_OPTION ? { draft: true }
                      : { resolution: val, draft: false, ...(settings.dynamic_range && !modelHdrAt(settings.model, val) ? { dynamic_range: undefined } : {}),
                        // 4K 전용 비율(DCI)은 4K 를 떠나면 16:9 로 — 남겨 두면 비율 칸이 목록에 없는 값을 보인다.
                        ...(!ratioFitsAt(settings.model, settings.mode, val, settings.ratio) ? { ratio: '16:9' } : {}) })}
                    options={resSelectOptions}
                    // Short on purpose — this column is ~140px, so anything longer truncates.
                    placeholder={fourKBlocked ? '4K 잠김' : undefined}
                  />
                </div>
              )}
            </div>
            <div className="space-y-2">
              <label className="block text-[12px] font-semibold text-black/80 dark:text-white/85 tracking-[-0.12px]">Ratio</label>
              {omniRatioFromSource || ratioLockedToSource
                ? <div title={ratioLockHint} className="text-[12px] text-gray-400 py-1.5 px-1 cursor-help">{ratioLockLabel}</div>
                // 동시 생성이면 둘째 모델이 못 받는 비율은 잠근다(까닭은 마우스를 올리면 — dualCommon).
                : <CustomSelect value={shownRatio} onChange={(val) => updateProjectSettings(project.id, { ratio: val })} options={isOmni ? OMNI_RATIOS : [...(modelMeta?.ratios || modelMeta?.noAdaptive ? modelRatiosFor(settings.model, settings.mode) : RATIOS), ...modelRatios4k(settings.model, settings.mode, settings.resolution)].map(r => ({ id: r, name: ratioLabelAt(settings.model, settings.resolution, r), disabled: dualCom?.ratioWhy(r) || undefined }))} />}
            </div>
          </div>

          {/* Full width, OUTSIDE the 2-column grid. Inside the Resolution cell this wrapped
              to 3 lines and stretched that column, knocking it out of alignment with Ratio. */}
          {fourKBlocked && (
            <p className="text-[11px] text-amber-600 leading-snug -mt-2">
              {fourKBlockedReason === 'no-project'
                ? '프로젝트 코드를 고르면 4K가 복원됩니다.'
                : '이 프로젝트 코드는 4K 권한이 없습니다 · 전송 시 1080p'}
            </p>
          )}
          {fourKHidden && (
            <p className="text-[11px] text-gray-400 leading-snug -mt-2">
              {fourKBlockedReason === 'no-project'
                ? '프로젝트 코드를 고르면 4K가 목록에 나옵니다.'
                : '4K는 이 프로젝트 코드에 권한이 없어 목록에 없습니다 (크레딧 시트 F열 · 4K 허용)'}
            </p>
          )}
          {draftOn && (
            <p className="text-[11px] text-gray-500 leading-snug -mt-2">Draft (480p) → 1080p{fourKAvailable ? ' · 4K' : ''}</p>
          )}

          {durationLockedToSource ? (
            /* Seedance 2.5 editing: duration must be -1, the output matches the source clip.
               Display only — the project's own duration is untouched and comes back the
               moment the mode changes. */
            <div className="space-y-2">
              <label className="block text-[12px] font-semibold text-black/80 dark:text-white/85 tracking-[-0.12px]">Duration (s)</label>
              <div className="text-[12px] text-gray-400 px-1">원본 영상 길이 그대로 (편집은 길이 지정 불가)</div>
            </div>
          ) : isOmni ? (
            omniTask === 'edit' ? (
              <div className="space-y-2">
                <label className="block text-[12px] font-semibold text-black/80 dark:text-white/85 tracking-[-0.12px]">Duration (s)</label>
                <div className="text-[12px] text-gray-400 px-1">원본 영상 길이 그대로 (편집은 길이 지정 불가)</div>
              </div>
            ) : (
            <div className="space-y-2">
              <div className="flex justify-between items-center">
                {/* Extend's duration is the length to APPEND, not the total — measured
                    2026-08-28: a 10s source with duration:'3s' returns 13.0s, and omitting
                    it returns 20.0s. Same slider, different meaning, so say which. */}
                <label className="block text-[12px] font-semibold text-black/80 dark:text-white/85 tracking-[-0.12px]">{omniTask === 'extend' ? '이어붙일 길이 (s)' : 'Duration (s)'}</label>
                <span className="text-[12px] text-gray-500">{omniTask === 'extend' ? '+' : ''}{omniDur}s</span>
              </div>
              <input type="range" min={omniDurLo} max={omniDurHi} value={omniDur} onChange={(e) => setDraftDuration(parseInt(e.target.value))} onPointerUp={commitDuration} onKeyUp={commitDuration} onBlur={commitDuration} className="w-full accent-[#0071e3]" />
              {omniDurWarn && <p className="text-[10px] text-red-500 leading-snug break-keep">{omniDurWarn}</p>}
            </div>
            )
          ) : (
          <div className="space-y-2">
            <div className="flex justify-between items-center">
              <label className="block text-[12px] font-semibold text-black/80 dark:text-white/85 tracking-[-0.12px]">Duration (s)</label>
              <div className="flex items-center gap-2">
                {/* duration -1 = API 지능형 길이 선택 (모델이 4~15초 중 자동 결정) — 자동이 없는 모델(MAGI-2)은 버튼을 숨긴다 */}
                {/* 동시 생성이면 둘째 모델에 자동 길이가 없을 때 Auto 를 켤 수 없다(끄기는 된다). 슬라이더도 둘 다 되는 길이(durLo~durHi)만. */}
                {modelHasAutoDuration(settings.model) && <button
                  onClick={() => updateProjectSettings(project.id, { duration: settings.duration === -1 ? Math.max(durLo, Math.min(durHi, 5)) : -1 })}
                  disabled={!!dualCom && !dualCom.auto && settings.duration !== -1}
                  title={dualCom && !dualCom.auto ? `${dualName} 에는 자동 길이가 없어요` : undefined}
                  className={`text-[11px] px-2 py-0.5 rounded-full border transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${settings.duration === -1 ? 'bg-[#0071e3] text-white border-[#0071e3]' : 'bg-white dark:bg-[#1c1c1e] text-gray-400 border-gray-300 hover:border-gray-400 hover:text-gray-600'}`}
                >Auto</button>}
                <span className="text-[12px] text-gray-500">{settings.duration === -1 ? '모델 자동' : `${draftDuration ?? settings.duration}s`}</span>
              </div>
            </div>
            <input type="range" min={durLo} max={durHi} value={settings.duration === -1 ? 5 : (draftDuration ?? settings.duration)} disabled={settings.duration === -1} onChange={(e) => setDraftDuration(parseInt(e.target.value))} onPointerUp={commitDuration} onKeyUp={commitDuration} onBlur={commitDuration} className={`w-full accent-[#0071e3] ${settings.duration === -1 ? 'opacity-40 cursor-not-allowed' : ''}`} />
            {settings.duration === -1 && <p className="text-[11px] text-gray-400">{`모델이 콘텐츠에 맞는 길이(${durMin}~${durMax}초)를 자동 선택합니다.`} 길이에 따라 과금이 달라지니 주의.</p>}
            {dualCom?.dur && (durLo !== durMin || durHi !== durMax) && <p data-dual-dur className="text-[11px] text-gray-400">{`동시 생성 — ${dualName} 와 같이 되는 ${durLo}~${durHi}초만 고를 수 있어요`}</p>}
          </div>
          )}

          <div className="space-y-2">
            <div className="flex justify-between">
              <label className="block text-[12px] font-semibold text-black/80 dark:text-white/85 tracking-[-0.12px]">Output Count</label>
              {/* 동시 생성이면 모델마다 이만큼(sendDual 이 둘째 모델에도 같은 수를 쓴다) */}
              <span data-output-count className="text-[12px] text-gray-500">{dualReady ? `모델마다 ${draftOutput ?? (settings.output_count || 1)}개 · 모두 ${(draftOutput ?? (settings.output_count || 1)) * 2}개` : draftOutput ?? (settings.output_count || 1)}</span>
            </div>
            <input type="range" min="1" max={OUTPUT_COUNT_MAX} value={draftOutput ?? (settings.output_count || 1)} onChange={(e) => setDraftOutput(parseInt(e.target.value))} onPointerUp={commitOutput} onKeyUp={commitOutput} onBlur={commitOutput} className="w-full accent-[#0071e3]" />
          </div>

          {isOmni ? (
            <div className="pt-2 text-[11px] text-gray-400 leading-relaxed">
              {/* The resolution here used to be the literal "720p" — true for the Flash
                  preview, which ignores the field and renders 720p whatever you ask for,
                  and false for 1.1, which really does render 360p/1080p/4K. Edit and
                  Extend take theirs from the source clip, so they say so instead. */}
              Thinking <span className="text-gray-600 font-medium">High</span> 고정 · 오디오 자동 생성 · {
                modelResolutions(settings.model).length > 1 ? (settings.resolution === '4k' ? '4K' : settings.resolution) : '720p'
              } · SynthID 워터마크
            </div>
          ) : (
          <div className="space-y-3 pt-2">
            {isKl ? klOptions : modelAudioAlways(settings.model) ? (
              <p className="text-[12px] text-gray-500 leading-snug" data-audio-always>{modelMeta?.audioAlways
                ? <>소리는 늘 함께 만들어져요{(modelMeta.res || ['1080p']).length > 1 ? '(끄는 칸이 없어요)' : <> · {(modelMeta.res || ['1080p']).join(' · ')} 고정</>}</>
                : <>Atlas Cloud 로 보내면 소리가 늘 함께 만들어져요(끄는 칸이 없어요)</>}</p>
            ) : (
            <div>
              {/* HappyWan 은 마지막 프레임을 받아도 소리를 끄지 않는다(문서 — 두 칸이 따로다). 시댄스만 묶는다. */}
              <label className={`flex items-center gap-2 ${settings.return_last_frame && !isHw ? 'opacity-40 cursor-not-allowed' : 'cursor-pointer'}`}>
                <input type="checkbox" checked={settings.generate_audio} disabled={settings.return_last_frame && !isHw} onChange={(e) => updateProjectSettings(project.id, { generate_audio: e.target.checked })} className="rounded text-[#0071e3] dark:text-[#4da3ff] focus:ring-[#0071e3] shrink-0" />
                <span className="text-[14px] text-gray-700">Generate Audio</span>
              </label>
              {settings.return_last_frame && !isHw && <p className="text-[11px] text-amber-600 mt-1 ml-6">라스트프레임 사용 시 비활성</p>}
            </div>
            )}
            <AnimatePresence initial={false}>
            {RETURN_LAST_FRAME_MODES.includes(settings.mode) && !modelMeta?.noLastFrame && (
              <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={{ duration: 0.15 }} className="overflow-hidden">
                <label className="flex items-center gap-2 cursor-pointer">
                  <input type="checkbox" checked={settings.return_last_frame} onChange={(e) => {
                    updateProjectSettings(project.id, { return_last_frame: e.target.checked, ...(e.target.checked && !isHw ? { generate_audio: false } : {}) });
                  }} className="rounded text-[#0071e3] dark:text-[#4da3ff] focus:ring-[#0071e3]" />
                  <span className="text-[14px] text-gray-700">Return Last Frame</span>
                </label>
              </motion.div>
            )}
            </AnimatePresence>
          </div>
          )}

          {/* Output format — only for models that render more than one (2.5).
              This is a GENERATION parameter, not a download choice: the clip exists on the
              API in whichever format it was made with, so offering it at download time
              would mean re-encoding locally, and re-encoding a 4:4:4 master down is worse
              than just asking the API for mp4 up front. */}
          {outputFormats.length > 1 && (
            <div className="space-y-2">
              <label className="block text-[12px] font-semibold text-black/80 dark:text-white/85 tracking-[-0.12px]">출력 형식</label>
              <div className="grid grid-cols-2 gap-2">
                {outputFormats.map(f => {
                  const on = currentOutputFormat === f;
                  const locked = !formatsNow.includes(f);
                  return (
                    <button key={f} disabled={locked} data-format-locked={locked ? f : undefined}
                      onClick={() => updateProjectSettings(project.id, { output_format: f })}
                      className={`px-3 py-2 rounded-[10px] border-2 text-[13px] font-medium transition-colors ${on ? 'border-[#0071e3] bg-indigo-50/50 text-[#0071e3] dark:text-[#4da3ff]' : locked ? 'border-transparent bg-[#f5f5f7] dark:bg-[#242426] text-gray-300 cursor-not-allowed' : 'border-transparent bg-[#f5f5f7] dark:bg-[#242426] text-gray-600 hover:bg-[#ededf0] dark:hover:bg-[#2e2e31]'}`}>
                      {OUTPUT_FORMAT_LABEL[f] || f.toUpperCase()}
                    </button>
                  );
                })}
              </div>
              {/* HappyWan mov = ProRes 4444 12비트 편집용 원본(26.12.12 실측 — happywan-prime 1080p 30초 1.04GB · 277Mbps).
                  앱 플레이어(크롬)는 ProRes 화면을 못 풀어 재생용 사본으로 보여 준다(VideoPlayer noPicture). */}
              {modelProvider(settings.model) === 'alibaba' && currentOutputFormat === 'mov' && (
                <p data-hw-mov-note className="text-[11px] text-amber-600 leading-snug">
                  HappyWan 의 mov 는 ProRes 4444 편집용 원본이에요 — 1080p 30초에 약 1GB. 받기 · 보관이 오래 걸리고, 앱에서는 재생용 사본{PERSONAL ? '이 없어 화면이 안 나와요(받아서 편집 프로그램으로)' : '이 생긴 뒤에 화면이 나와요'}. 편집 납품이 아니면 mp4 를 권해요.
                </p>
              )}
              {/* HappyWan Prime 4K(26.12.18~, 문서 12/17): mp4 만(mov 아직 안 됨) · H.265 10비트. 크롬은 그래픽 카드가 HEVC 를 풀어야 화면이 나온다 —
                  못 풀면 VideoPlayer 가 ProRes 와 같은 안내(noPicture)로 넘어가고, 회사판은 H.264 재생용 사본(ncp makePreview — H.264 가 아니면 만든다)이 생기면 보인다. */}
              {modelProvider(settings.model) === 'alibaba' && settings.resolution === '4k' && formatsNow.length < outputFormats.length && (
                <p data-hw-4k-note className="text-[11px] text-gray-500 leading-snug">
                  4K 는 mp4(H.265 10비트)로만 나와요 — mov 는 알리바바가 아직 안 받아요. 파일이 크고, 그래픽 카드가 H.265 를 못 풀면 앱에서{PERSONAL ? ' 화면이 안 나올 수 있어요(받아서 재생 프로그램으로)' : '는 재생용 사본이 생긴 뒤에 화면이 나와요'}.
                </p>
              )}
            </div>
          )}
          {/* HDR — HappyWan Prime 4K 만(26.12.18~). 알리바바 parameters.dynamic_range(sdr 기본 · hdr). 4K 가 아니면 숨기고 보내지 않는다(고른 값은 남겨 둔다). */}
          {hdrShown && (
            <div className="space-y-2" data-hw-hdr>
              <label className="block text-[12px] font-semibold text-black/80 dark:text-white/85 tracking-[-0.12px]">다이내믹 레인지</label>
              <div className="grid grid-cols-2 gap-2">
                {(['sdr', 'hdr'] as const).map(v => {
                  const on = (v === 'hdr') === hdrOn;
                  return (
                    <button key={v} data-hw-hdr-option={v}
                      onClick={() => updateProjectSettings(project.id, { dynamic_range: v })}
                      className={`px-3 py-2 rounded-[10px] border-2 text-[13px] font-medium transition-colors ${on ? 'border-[#0071e3] bg-indigo-50/50 text-[#0071e3] dark:text-[#4da3ff]' : 'border-transparent bg-[#f5f5f7] dark:bg-[#242426] text-gray-600 hover:bg-[#ededf0] dark:hover:bg-[#2e2e31]'}`}>
                      {v.toUpperCase()}
                    </button>
                  );
                })}
              </div>
              {hdrOn && (
                <p data-hw-hdr-note className="text-[11px] text-amber-600 leading-snug">
                  HDR 은 HDR 모니터 · 편집 프로그램에서 제대로 보여요 — 일반 화면에서는 색이 다르게 보일 수 있어요. 생성 값이 4K SDR 보다 조금 더 들어요.
                </p>
              )}
            </div>
          )}
        </div>

        {/* Assets */}
        <div className="bg-white dark:bg-[#1c1c1e] p-4 rounded-[12px] shadow-[0_3px_15px_rgba(0,0,0,0.03)] space-y-4">
          <div className="flex items-center justify-between border-b border-gray-100 pb-2">
            <div className="min-w-0">
              <h3 className="text-[14px] font-semibold text-[#1d1d1f] dark:text-gray-900 tracking-tight">Reference Assets</h3>
              {boundCollectionName && (
                <button onClick={() => setElementOpen(true)} title="이 채팅의 @멘션에 사용 중인 어셋 컬렉션 (클릭: element 열기)"
                  className="flex items-center gap-1 text-[10px] text-emerald-600 hover:text-emerald-700 font-medium mt-0.5 max-w-full">
                  <FolderOpen size={11} className="shrink-0" /><span className="truncate">어셋: {boundCollectionName}</span>
                </button>
              )}
            </div>
            <button onClick={() => setElementOpen(true)} title="어셋 라이브러리 — 등록해 둔 캐릭터·로케이션·프랍을 @로 멘션"
              className="flex items-center gap-1 text-[12px] font-medium text-[#0071e3] dark:text-[#4da3ff] bg-indigo-50 hover:bg-indigo-100 px-2.5 py-1 rounded-lg transition-colors active:scale-95 shrink-0">
              <Layers size={13} /> element
            </button>
          </div>

          <div className="space-y-2">
            <Reorder.Group as="div" axis="y" values={displayAssets} onReorder={(newOrder) => setAssetOrder(project.id, (newOrder as Asset[]).map(a => a.id))} className="space-y-2">
              {displayAssets.map((asset, i) => (
                <AssetRow
                  key={asset.id}
                  asset={asset}
                  name={namedAssets[i]?.name ?? ''}
                  locked={framesFixed}
                  bpOk={!isOmni && !isHw && !isMm && !isKl && !isFl && !isMt && !PERSONAL}
                  onReplaceFile={handleReplaceFile}
                  onRemove={(id) => removeAsset(project.id, id)}
                  dragOverId={dragOverAssetId}
                  setDragOverId={setDragOverAssetId}
                />
              ))}
            </Reorder.Group>
            {assets.length === 0 && <p className="text-xs text-gray-500 text-center py-2">No assets added yet.</p>}
            {assets.length > 0 && <p className="text-[10px] text-gray-400 text-center pt-0.5">{framesFixed ? '↻ 또는 파일 드롭으로 교체 (멘션 유지)' : '⠿ 잡아서 끌면 순서 변경 · ↻ 또는 파일 드롭으로 교체 (멘션 유지)'}</p>}
          </div>

          <AnimatePresence mode="wait" initial={false}>
            <motion.div key={isOmni ? `omni-${omniTask}` : settings.mode} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -6 }} transition={{ duration: 0.15 }} className="space-y-2 pt-2">
              {/* ── Gemini Omni asset UI (mirrors the Seedance per-mode pattern, Omni values) ── */}
              {isOmni && (
                <div className="space-y-2">
                  {omniTask === 'text_to_video' ? (
                    <p className="text-xs text-gray-500 text-center">Text to Video는 에셋을 사용하지 않습니다.</p>
                  ) : omniTask === 'edit' || omniTask === 'extend' ? (
                    <>
                      {(() => {
                        const vidCount = assets.filter(a => a.type === 'video_url').length;
                        return (
                          <div className="flex items-baseline gap-x-2 gap-y-0.5 flex-wrap text-[11px] leading-snug">
                            <span className="w-10 shrink-0 font-semibold text-gray-600">비디오</span>
                            <span className={`w-12 shrink-0 tabular-nums ${vidCount > 1 ? 'text-red-500' : 'text-gray-700'}`}>{vidCount}/1</span>
                            <span className="text-gray-400 min-w-0 break-keep">{omniTask === 'extend' ? '이어붙일 원본 영상 1개' : `편집할 소스 영상 1개${modelEditMaxSrcSec(settings.model) !== undefined ? ` · ${modelEditMaxSrcSec(settings.model)}초까지` : ''}`} · 개당 50MB · mp4·mov·webm</span>
                          </div>
                        );
                      })()}
                      {(() => {
                        const existingVideo = assets.find(a => a.type === 'video_url');
                        return existingVideo
                          ? renderReplaceButton('영상 교체', existingVideo, 'video/mp4,video/quicktime,video/webm,.mp4,.mov,.m4v,.webm')
                          : renderUploadButton('영상 추가', 'reference_video', 'video_url', 'video/mp4,video/quicktime,video/webm,.mp4,.mov,.m4v,.webm', false, assets.filter(a => a.type === 'video_url').length >= 1);
                      })()}
                      {omniTask === 'extend'
                        ? (() => {
                            const v = assets.find(a => a.type === 'video_url');
                            const d = (v as any)?.durationSec as number | undefined;
                            const srcCap = modelExtendMaxSrcSec(settings.model);
                            const outCap = modelExtendMaxOutSec(settings.model);
                            const add = omniDur;
                            const over = typeof d === 'number' && srcCap !== undefined && d > srcCap;
                            return (
                              <>
                                <p className="text-[10px] text-gray-400 leading-snug break-keep">프롬프트에 <b>이어서 무슨 일이 일어날지</b> 적어주세요 (예: 그대로 걸어가 문을 연다). <b>"연장·늘려줘" 같은 지시문은 Google 필터에 막힙니다.</b> 위 슬라이더 길이만큼 원본 <b>뒤에 이어붙습니다</b>. 비율은 원본을 따라가고, <b>해상도는 위에서 고른 값</b>으로 나옵니다.</p>
                                {/* Concrete arithmetic beats a rule the user has to apply themselves —
                                    the source length is already on the asset, so just show the answer. */}
                                {typeof d === 'number' && !over && (
                                  <p className={`text-[10px] leading-snug break-keep ${outCap !== undefined && d + add > outCap + 0.1 ? 'text-red-500' : 'text-gray-500'}`}>원본 {d.toFixed(1)}초 + {add}초 → <b>{(d + add).toFixed(1)}초</b>{outCap !== undefined && d + add > outCap + 0.1 ? ` — ${outCap}초를 넘어요. 이어붙일 길이를 줄여 주세요` : ''}</p>
                                )}
                                {over && (
                                  <p className="text-[10px] text-red-500 leading-snug break-keep">
                                    원본이 {d!.toFixed(1)}초입니다 — <b>{srcCap}초를 넘으면 이어붙일 수 없습니다</b> (API 제한). 더 늘리려면 새로 생성해야 합니다.
                                  </p>
                                )}
                                {/* 4K extend is slow and, more to the point, UNPREDICTABLE: two
                                    measurements on the same 10s source came in at 22 min (+3s)
                                    and 10 min (+10s) — the bigger append was the faster one, so
                                    this tracks load, not output length. Quoting a single number
                                    would be wrong in both directions; quote the range. Saying it
                                    at all is the difference between "it's working" and "it's
                                    hung", since the card shows a timer but nothing to compare it
                                    against. Restarting the app kills the request in flight. */}
                                {settings.resolution === '4k' && (
                                  <p className="text-[10px] text-amber-600 leading-snug break-keep">4K 이어붙이기는 <b>10~20분대</b>로 오래 걸리고 편차가 큽니다 (실측 10분·22분 — 붙이는 길이보다 그때그때 상황을 탑니다). 그동안 앱을 껐다 켜면 요청이 취소됩니다. 720p·1080p는 1~2분입니다.</p>
                                )}
                                {srcCap !== undefined && (
                                  <p className="text-[10px] text-gray-400 leading-snug break-keep">원본 {srcCap}초까지 · 최대 {outCap}초까지 만들 수 있어요. 이어붙일 때마다 <b>전체가 다시 인코딩</b>되니 반복하면 앞부분 화질이 조금씩 떨어집니다.</p>
                                )}
                              </>
                            );
                          })()
                        : <p className="text-[10px] text-gray-400 leading-snug break-keep">프롬프트에 <b>어떻게 편집할지</b> 적어주세요 (예: 눈 내리는 효과 추가). 길이·비율은 원본을 따라가고, <b>해상도는 위에서 고른 값</b>으로 나옵니다.</p>}
                    </>
                  ) : omniTask === 'image_to_video' ? (
                    <p className="text-xs text-gray-500 text-center">프레임은 위 입력창 슬롯에서 넣어주세요.</p>
                  ) : (
                    <>
                      {(() => {
                        const imgCount = assets.filter(a => a.type === 'image_url').length + mentionedElementImages;
                        const vidCount = assets.filter(a => a.type === 'video_url').length;
                        return (
                          <>
                            <div className="flex items-baseline gap-x-2 gap-y-0.5 flex-wrap text-[11px] leading-snug">
                              <span className="w-10 shrink-0 font-semibold text-gray-600">이미지</span>
                              <span className={`w-12 shrink-0 tabular-nums ${imgCount > imgMax ? 'text-red-500' : imgCount === imgMax ? 'text-amber-600' : 'text-gray-700'}`}>{imgCount}/{imgMax}</span>
                              <span className="text-gray-400 min-w-0 break-keep">png·jpeg·webp·heic·heif · 멘션 합산</span>
                            </div>
                            <div className="flex items-baseline gap-x-2 gap-y-0.5 flex-wrap text-[11px] leading-snug">
                              <span className="w-10 shrink-0 font-semibold text-gray-600">비디오</span>
                              <span className={`w-12 shrink-0 tabular-nums ${vidCount > vidMax ? 'text-red-500' : vidCount === vidMax ? 'text-amber-600' : 'text-gray-700'}`}>{vidCount}/{vidMax}</span>
                              <span className="text-gray-400 min-w-0 break-keep">개당 50MB · 선택(이미지와 함께)</span>
                            </div>
                          </>
                        );
                      })()}
                      {/* imgMax, not a literal: the send-time cap is modelImageMax (2.0 → 9,
                          2.5 → 30). Hardcoding 10 both let 2.0 build a 10th image the send
                          then refused, and locked 2.5 out of 20 of its allowed 30. */}
                      {renderUploadButton('이미지 추가', 'reference_image', 'image_url', 'image/png,image/jpeg,image/webp,image/heic,image/heif', true, (assets.filter(a => a.type === 'image_url').length + mentionedElementImages) >= imgMax)}
                      {/* Reference takes several clips (3 verified 2026-08-28), so this is an
                          ADD button up to vidMax — it used to be replace-only because the cap
                          was 1. Each row still has its own ↻ for replacing that one clip. */}
                      {renderUploadButton('영상 추가', 'reference_video', 'video_url', 'video/mp4,video/quicktime,video/webm,.mp4,.mov,.m4v,.webm', true, assets.filter(a => a.type === 'video_url').length >= vidMax)}
                      <p className="text-[10px] text-gray-400 leading-snug break-keep">비디오는 <b>이미지 1장 이상과 함께</b>일 때만 참조로 쓸 수 있어요(영상만은 불가).</p>
                    </>
                  )}
                </div>
              )}

              {!isOmni && settings.mode === 'text_to_video' && (
                <p className="text-xs text-gray-500 text-center">Text to Video 모드에서는 에셋을 사용하지 않습니다.</p>
              )}

              {!isOmni && settings.mode === 'image_to_video_first' && (
                renderUploadButton('Upload First Frame', 'first_frame', 'image_url', 'image/*', false, assets.length >= 1)
              )}

              {!isOmni && settings.mode === 'image_to_video_first_last' && (
                <>
                  {renderUploadButton('Upload First Frame', 'first_frame', 'image_url', 'image/*', false, assets.some(a => a.role === 'first_frame'))}
                  {renderUploadButton('Upload Last Frame', 'last_frame', 'image_url', 'image/*', false, assets.some(a => a.role === 'last_frame'))}
                </>
              )}

              {!isOmni && settings.mode === 'multimodal_reference' && (
                <div className="space-y-2">
                  {renderRefCounts([
                    imageRow(imgMax),
                    { label: '비디오', n: countOf('video_url'), max: vidMax, note: `개당 ${isFl ? modelMediaShape(settings.model)?.video.maxMB ?? 200 : 200}MB · ${refVidMin}~${Math.floor(refVidSec)}초${isMt ? ` · 합계 ${Math.floor(refVidSec)}초` : ''}` },
                    audioRow(audMax),
                    ...totalRow(),
                  ])}
                  {/* Counts are per-model (2.5 allows 10 videos / 10 audio, 2.0 allows 3).
                      These were hardcoded 3, which locked 2.5 out of its own allowance. */}
                  {renderUploadButton('이미지 추가', 'reference_image', 'image_url', 'image/*', true, assets.filter(a => a.type === 'image_url').length >= imgMax)}
                  {renderUploadButton('비디오 추가', 'reference_video', 'video_url', 'video/mp4,video/quicktime,.mp4,.mov,.m4v,.webm', true, assets.filter(a => a.type === 'video_url').length >= vidMax)}
                  {renderUploadButton('오디오 추가', 'reference_audio', 'audio_url', 'audio/wav,audio/mpeg', true, assets.filter(a => a.type === 'audio_url').length >= audMax)}
                </div>
              )}

              {!isOmni && settings.mode === 'edit_video' && (
                <div className="space-y-2">
                  {/* 2.5 는 영상 여러 개(26.10.2801~) — 모델이 프롬프트를 보고 고칠 영상을 고르고, 결과의 비율 · 길이는 그 영상을
                      따른다(BytePlus 문서 seedance-2-5). 2.0 은 예전 그대로 1개 · 새로 넣으면 교체. 영상 길이는 모델이 실제로
                      거는 값(refVidMin · refVidSec — 2.5 편집 4~30초)을 그대로 보인다. */}
                  {renderRefCounts([
                    imageRow(editCaps.image),
                    { label: '비디오', n: countOf('video_url'), max: editCaps.video,
                      note: editCaps.video > 1 ? `각 ${refVidMin}~${Math.floor(refVidSec)}초 · 합계 ${Math.floor(refVidSec)}초` : `${refVidMin}~${Math.floor(refVidSec)}초 · 넣으면 교체` },
                    audioRow(editCaps.audio),
                    ...totalRow(),
                  ])}
                  {editCaps.video > 1 && (
                    <p className="text-[10px] text-gray-500 leading-snug break-keep">여러 개면 <b>고칠 영상을 프롬프트에서 {isHw ? 'Video 1 처럼' : '@Video로'} 지목</b>하세요 — 결과의 비율 · 길이는 그 영상을 따릅니다.</p>
                  )}
                  {/* Same trap as extend: the model re-derives the task from the prompt after
                      the task is queued, so an edit prompt that doesn't read as an edit fails
                      asynchronously (InvalidParameter.TaskTypeMismatch). BytePlus doc 2607688
                      names the wording. */}
                  {isFl && <p className="text-[10px] text-gray-500 leading-snug break-keep">프롬프트에 <b>무엇을 바꾸고 무엇을 그대로 둘지</b> 같이 적으세요. 결과 길이는 원본에 맞춘 5~20초(정수)예요.</p>}
                  {isMt && <p className="text-[10px] text-gray-500 leading-snug break-keep">결과 길이는 원본에 맞춘 4~30초(정수)예요. 소리는 새로 만들어져요 — 원본 소리를 두려면 프롬프트 끝에 <b>Keep @Video 1's original audio unchanged.</b> 를 적으세요.</p>}
                  {!isHw && !isFl && !isMt && <p className="text-[10px] text-amber-600 leading-snug break-keep">프롬프트에 <b>편집한다는 뜻</b>이 드러나야 합니다 — "@Video 1에 ~를 추가/삭제/교체", "바꿔줘". 없으면 모델이 다른 작업으로 분류해 전송 후 실패합니다.</p>}
                  {renderUploadButton('이미지 추가', 'reference_image', 'image_url', 'image/*', true, assets.filter(a => a.type === 'image_url').length >= imgMax)}
                  {editCaps.video > 1
                    ? renderUploadButton('비디오 추가', 'reference_video', 'video_url', 'video/mp4,video/quicktime,.mp4,.mov,.m4v,.webm', true, assets.filter(a => a.type === 'video_url').length >= editCaps.video)
                    : (() => {
                      const existingVideo = assets.find(a => a.type === 'video_url');
                      return existingVideo
                        ? renderReplaceButton('비디오 교체', existingVideo, 'video/mp4,video/quicktime,.mp4,.mov,.m4v,.webm')
                        : renderUploadButton('비디오 추가', 'reference_video', 'video_url', 'video/mp4,video/quicktime,.mp4,.mov,.m4v,.webm', false, false);
                    })()}
                  {renderUploadButton('오디오 추가', 'reference_audio', 'audio_url', 'audio/wav,audio/mpeg', true, assets.filter(a => a.type === 'audio_url').length >= audMax)}
                </div>
              )}

              {!isOmni && settings.mode === 'extend_video' && (
                <div className="space-y-2">
                  {/* 받는 종류만 줄을 보인다 — 2.0 계열 연장은 비디오 한 줄(이미지 · 오디오 0). */}
                  {renderRefCounts([
                    ...(extendCaps.image > 0 ? [imageRow(extendCaps.image)] : []),
                    { label: '비디오', n: countOf('video_url'), max: extendCaps.video, note: `각 ${refVidMin}~${Math.floor(refVidSec)}초 · 합계 ${Math.floor(refVidSec)}초` },
                    ...(extendCaps.audio > 0 ? [audioRow(extendCaps.audio)] : []),
                  ])}
                  {/* Seedance re-reads the task from the PROMPT after the task is queued, and
                      disagreeing with the mode we declared costs a full async failure
                      (InvalidParameter.TaskTypeMismatch) — the wait and the slot are already
                      spent by then. BytePlus doc 2607688 lists the wording it looks for.
                      Note this is the exact OPPOSITE of Gemini Omni, whose input filter
                      REJECTS "연장/extend" — same word, two providers, opposite requirements. */}
                  {isMt && <p className="text-[10px] text-gray-500 leading-snug break-keep">결과는 <b>새로 만든 뒷부분만</b> 와요(앞 영상은 들어 있지 않아요). 고른 길이가 새로 만드는 길이예요. 프롬프트에는 앞 영상 다음에 일어날 일을 적으세요.</p>}
                  {!isHw && !isMt && <p className="text-[10px] text-amber-600 leading-snug break-keep">프롬프트에 <b>이어붙인다는 뜻</b>이 드러나야 합니다 — "@Video 1 뒤를 이어서", "계속해서", "extend/continue". 없으면 모델이 다른 작업으로 분류해 전송 후 실패합니다.</p>}
                  {/* 2.5 연장은 영상 10개 · 이미지도 받는다(26.10.2801~ — 문서 예시 "@Video 1 을 연장하고 @Image 1 의 인물이 …"). */}
                  {extendCaps.image > 0 && renderUploadButton('이미지 추가', 'reference_image', 'image_url', 'image/*', true, assets.filter(a => a.type === 'image_url').length >= extendCaps.image)}
                  {renderUploadButton('비디오 추가', 'reference_video', 'video_url', 'video/mp4,video/quicktime,.mp4,.mov,.m4v,.webm', true, assets.filter(a => a.type === 'video_url').length >= extendCaps.video)}
                  {/* 2.5 연장은 오디오도 받는다(26.10.2802~ — 소리는 레퍼런스를 참고해 새로 만든다, 그대로 붙이지 않는다). */}
                  {extendCaps.audio > 0 && renderUploadButton('오디오 추가', 'reference_audio', 'audio_url', 'audio/wav,audio/mpeg', true, assets.filter(a => a.type === 'audio_url').length >= extendCaps.audio)}
                </div>
              )}
            </motion.div>
          </AnimatePresence>

          <AnimatePresence initial={false}>
          {!isOmni && !offBp && settings.mode !== 'text_to_video' && (
            <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={{ duration: 0.15 }} className="overflow-hidden">
            <div className="space-y-3 pt-2 border-t border-gray-100 mt-4">
              <label className="flex items-center gap-2 cursor-pointer">
                <input type="checkbox" checked={settings.use_asset_id} onChange={(e) => updateProjectSettings(project.id, { use_asset_id: e.target.checked })} className="rounded text-[#0071e3] dark:text-[#4da3ff] focus:ring-[#0071e3]" />
                <span className="text-[14px] text-gray-700">URL / Asset ID로 추가</span>
              </label>

              {settings.use_asset_id && (
                <div className="flex flex-col gap-2 pt-1">
                  <div className="flex items-center gap-2">
                    <select
                      value={assetIdType}
                      onChange={(e) => setAssetIdType(e.target.value as any)}
                      className="w-20 shrink-0 px-2 py-1.5 bg-[#fafafc] dark:bg-[#242426] border-[3px] border-black/5 dark:border-white/10 rounded-[8px] text-[12px] outline-none focus:border-[#0071e3]"
                    >
                      {availableTypes.includes('image_url') && <option value="image_url">Image</option>}
                      {availableTypes.includes('video_url') && <option value="video_url">Video</option>}
                      {availableTypes.includes('audio_url') && <option value="audio_url">Audio</option>}
                    </select>
                    <input
                      type="text"
                      value={assetIdInput}
                      onChange={(e) => setAssetIdInput(e.target.value)}
                      placeholder="URL or asset-12345..."
                      className="min-w-0 flex-1 px-2 py-1.5 bg-[#fafafc] dark:bg-[#242426] border-[3px] border-black/5 dark:border-white/10 rounded-[8px] text-[12px] outline-none focus:border-[#0071e3]"
                    />
                  </div>
                  {assetIdType === 'video_url' && (
                    <p className="text-[10px] text-amber-600 bg-amber-50 px-2 py-1 rounded">{`비디오: MP4/MOV, 480p~4k, 2~${Math.floor(refVidSec)}초, ${modelMediaShape(settings.model)?.video.maxMB ?? 200}MB 이하, 24~60fps`}</p>
                  )}
                  {assetIdType === 'audio_url' && (
                    <p className="text-[10px] text-amber-600 bg-amber-50 px-2 py-1 rounded">{`오디오: WAV/MP3, 2~${Math.floor(refAudSec)}초, 15MB 이하`}</p>
                  )}
                  <p className="text-[10px] text-gray-500 leading-snug">BytePlus 에셋(디지털 캐릭터 · 가상 인물 · 인증한 실존 인물)은 <b>지금 프로젝트 코드의 BytePlus 프로젝트</b>에 등록된 것만 써요. 프롬프트에서는 [Image N] 으로 부르고 에셋 ID 는 쓰지 마세요.</p>
                  <button onClick={handleAddAssetId} disabled={!assetIdInput.trim()} className="w-full py-1.5 bg-[#0071e3] text-white text-[12px] font-medium rounded-[8px] disabled:opacity-50 transition-colors hover:bg-[#0077ed] active:scale-95">
                    추가
                  </button>
                </div>
              )}
            </div>
            </motion.div>
          )}
          </AnimatePresence>
        </div>
      </div>

      <AnimatePresence>
        {elementOpen && <ElementLibrary open={elementOpen} onClose={() => setElementOpen(false)} projectId={project.id} />}
      </AnimatePresence>
    </div>
  );
}
