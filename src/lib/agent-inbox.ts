// ─── 에이전트 작업함 — 무엇을 받아 주는가 (26.10.302~) ────────────────────────────────────
// 같은 PC 의 에이전트(Claude·Codex 의 freewill 커넥터가 내려 주는 send-to-seedance)가 넣는 생성 요청을 위해
//   · agentSettings    요청의 설정을 모델 기본값 위에 얹는다(프로젝트 설정은 읽지 않는다, 26.11.601~) — 설정 패널에서 고를 수 있는 값만 받는다.
//   · buildAgentManual 에이전트가 읽는 '사용 설명서'. MODELS 와 패널의 목록(store.ts)에서 그때그때 만든다 —
//                      모델을 추가하거나 한도를 바꾸면 설명서도 저절로 바뀐다. 사람이 쓰는 건 MODELS 의 guide·notes 뿐.
// 설명서 버전(앱 버전 + 내용 지문)은 server.ts 가 작업함 응답마다 붙이고, 에이전트가 예전에 읽은 버전으로 보내면
// "업데이트됐으니 다시 읽어" 로 돌려보낸다 — 한 채팅방을 몇 달 써도 보낼 때마다 지금 앱에 맞춰진다.
// 화면(ChatArea)이 만들어 서버에 올린다 — 서버는 store 를 import 하지 않는다.
import {
  MODELS, GENERATION_MODES, SEEDANCE_RATIOS, OMNI_RATIO_IDS, OMNI_TASK_NAMES, OUTPUT_FORMAT_LABEL,
  RETURN_LAST_FRAME_MODES, OUTPUT_COUNT_MAX, OMNI_VIDEO_MAX_MB, DRAFT_RESOLUTION, DRAFT_FINAL_RESOLUTION, DRAFT_FINAL_RESOLUTIONS, fourKNeedsGrant,
  modelProvider, modelDurationRange, modelResolutions, modelSupportsDraft, draftEffective, modelOutputFormats,
  modelOutputFormat, modelRefVideoSec, modelRefAudioSec, modelRefVideoMaxPx, modelMediaShape, refVideoMinSecFor, modelAllowsAudioOnly, modelOmniTasks,
  resolveOmniTask, modelHasFirstLastFrame, modelExtendMaxSrcSec, ratioLockedFor, durationLockedFor, modelGrant,
  modeRefCaps, omniTaskRefCaps, settingsDefaultsFor, defaultSettings, GenerationMode, GenerationSettings,
  modelModes, modelRefTotalMax, modelHasAutoDuration, ratioFitsAt, RATIO_4K_WHY,
} from '../store';
import { PICKABLE_MODELS, useAppStore, modelHdrAt, modelOutputFormatsAt, modelOnRoute, sendRoute, providerKeyOn } from '../store';
import { kindOf, isPowerShellObject, POWERSHELL_HINT, AGENT_LIMITS } from './agent-input';
import { resolveModelId } from './model-access';
import { API_LIMITS, videoPxLabel } from './utils';
import { isKlingModel, klAudioChoices, klMultiShot, klSoonName, klSoonText } from './kling';

export const AGENT_MODES: GenerationMode[] = GENERATION_MODES.map(m => m.id);

// 이 앱이 하는 일(커넥터가 보고 길을 고른다 — 옛 앱이면 예전 길). 설명서 · projects.list · /api/agent/status 에 나간다.
//   send-any-project (26.10.2002~): 요청의 projectId(또는 정확한 이름)로 보낸다 — 열린 프로젝트 · 작성 칸이 그대로다.
//     과금은 앱의 프로젝트 코드(앱 전체에 하나 — 26.10.2004~). 코드가 없으면 앱이 가져가지 않고 기다린다(작업 needsBilling).
//     projects.list 의 프로젝트마다 billing 은 그 프로젝트로 보낼 때의 코드(지금은 모두 같은 공동 코드).
//   agent_model_defaults (26.11.601~, 나노바나나와 같은 이름): 빠진 설정은 모델 기본값 — 프로젝트 설정을 따르지 않는다. model 이 없으면 거절.
// asset_refs(26.11.2301~): refs 에 { asset, type } — BytePlus 에셋(asset://)을 주소 그대로 보낸다. 없는 옛 앱은 bad_field 로 거절한다.
// wait_reason(26.11.2701~): queued 카드에 waiting('certifying' | 'queue_full') · tries, card.cancel 이 기다리는 카드도 취소.
// card_flags(26.11.2702~): 실패 카드에 charged('none' | 'unknown') · canceled('waiting' | 'task') — 문구 대신 이 칸으로 가린다.
export const AGENT_FEATURES = ['send-any-project', 'agent_model_defaults', 'asset_refs', 'wait_reason', 'card_flags'];

// 에이전트 요청의 설정 — 요청에 적힌 값과 모델 기본값만으로 만든다. ★ 프로젝트의 지금 설정은 읽지 않는다(사용자 결정 2026-11-06
// "앱설정은 과금만 따르는 거임"). 예전엔 그 위에 얹어서, 같은 요청이 프로젝트에 남은 값에 따라 3편이 되거나 소리가 꺼진 채 나갔다.
// 패널에서 고를 수 있는 값만 받고, 아니면 이유를 돌려준다. 모델이 없으면 고르지 않고 거절한다 — 기본값으로 갈 값이 아니다(돈 · 결과가 다르다).
// 비율은 일부러 검사하지 않는다 — BytePlus 가 작업을 만들기 전에 검증해 과금 없이 거절한다(HANDOFF '무과금 API 프로브').
export function agentSettings(req: Record<string, unknown>): { next?: GenerationSettings; error?: string } {
  const has = (k: string) => req[k] !== undefined && req[k] !== null && req[k] !== '';
  // 글자 칸은 글자만 · 숫자 칸은 숫자만(26.11.1802~) — String() 으로 받던 때 객체가 '[object Object]' 로 바뀌어 BytePlus 까지 나가고 카드에
  // 남았다(ratio, 2026-11-18 격리 시험 minitestps-probe.ps1). 고쳐 받지 않고 거절 + 이유(src/lib/agent-input.ts).
  for (const k of ['model', 'mode', 'omniTask', 'resolution', 'ratio', 'output_format', 'dynamic_range']) {
    if (has(k) && typeof req[k] !== 'string') return { error: `${k} 칸은 글자여야 합니다(받은 것: ${kindOf(req[k])}).${isPowerShellObject(req[k]) ? ' ' + POWERSHELL_HINT : ''}` };
    if (has(k) && (req[k] as string).length > AGENT_LIMITS.short) return { error: `${k} 칸이 너무 깁니다(${(req[k] as string).length}자 — ${AGENT_LIMITS.short}자까지).` };
  }
  for (const k of ['duration', 'output_count']) {
    if (has(k) && typeof req[k] !== 'number' && typeof req[k] !== 'string') return { error: `${k} 칸은 숫자여야 합니다(받은 것: ${kindOf(req[k])}).` };
  }
  const modelList = `(있는 모델: ${PICKABLE_MODELS.map(x => x.id).join(', ')})`;
  if (!has('model')) return { error: `model 이 없습니다 — 앱의 설정을 따르지 않으므로 꼭 적어 주세요.\n${modelList}` };
  const model = resolveModelId(String(req.model));
  if (klSoonName(model)) return { error: `${klSoonText(model)}\n${modelList}` };   // 4.0 계열(26.12.30~) — '없는 모델' 이 아니라 아직 안 연 모델
  if (!PICKABLE_MODELS.some(x => x.id === model)) return { error: `앱에 없는 모델입니다: ${req.model}\n${modelList}` };
  const omni = modelProvider(model) === 'gemini';
  if (has('mode') && !omni && !AGENT_MODES.includes(req.mode as GenerationMode)) return { error: `모르는 모드입니다: ${req.mode}\n(${AGENT_MODES.join(', ')})` };
  const mode = has('mode') && !omni ? (req.mode as GenerationMode) : defaultSettings.mode;
  // 모드를 따로 적은 모델(MAGI-2 · MiniMax — 편집 · 연장 없음)에 없는 모드는 받지 않는다(보내기도 막지만 이유가 먼저 오게).
  if (!omni && !modelModes(model).includes(mode)) return { error: `${model} 에는 이 모드가 없습니다: ${mode}\n(${modelModes(model).join(', ')})` };
  // 패널에서 그 모델 · 모드를 처음 고를 때와 같은 값에서 시작한다(settingsDefaultsFor). 준 값이 그 위에 덮인다.
  const next: GenerationSettings = { ...defaultSettings, model, mode, ...settingsDefaultsFor(model, mode) };
  if (omni) {
    const tasks = modelOmniTasks(model);
    if (has('omniTask') && !tasks.includes(String(req.omniTask))) return { error: `이 모델에 없는 작업입니다: ${req.omniTask}\n(${tasks.join(', ')})` };
    next.omniTask = resolveOmniTask(model, has('omniTask') ? String(req.omniTask) : next.omniTask);
    // Omni 는 정해진 비율 · 모델 길이 범위만(자동 없음) — 모델을 Omni 로 바꿀 때 패널이 하는 정리와 같다.
    const [oLo, oHi] = modelDurationRange(model);
    if (!OMNI_RATIO_IDS.includes(next.ratio)) next.ratio = OMNI_RATIO_IDS[0];
    if (next.duration === -1 || next.duration < oLo || next.duration > oHi) next.duration = 5;
  }
  if (has('resolution')) {
    const r = String(req.resolution);
    const ok = modelResolutions(next.model);
    if (!ok.includes(r)) return { error: `이 모델에 없는 해상도입니다: ${r}\n(${ok.join(', ')})` };
    next.resolution = r;
  }
  if (has('ratio')) {
    // Omni 는 정해진 비율만 — 아니면 보낼 때 16:9 로 바뀌어 나가는데 카드에는 준 값이 남았다(26.10.2004 감사). 시댄스 비율은
    // 일부러 안 거른다(위 주석 — BytePlus 가 과금 없이 거절).
    const r = String(req.ratio);
    if (omni && !OMNI_RATIO_IDS.includes(r)) return { error: `Omni 비율은 ${OMNI_RATIO_IDS.join(' / ')} 만 됩니다: ${r}` };
    // 그 모드에서 adaptive 를 안 받는 모델(MiniMax 글→영상, 26.12.12~) — 보내면 앱이 기본 비율로 바꿔 나간다. 적은 값과 다르게 조용히 내지 않는다.
    if (r === 'adaptive' && MODELS.find(m => m.id === next.model)?.noAdaptive?.includes(next.mode)) return { error: `${next.model} 의 ${next.mode} 는 비율 adaptive 를 받지 않습니다 — 16:9 처럼 정해 주세요.` };
    // 4K 전용 비율(26.12.18~) — DCI 는 HappyWan Prime 4K 의 글→영상 · 레퍼런스만. UHD 는 4K 의 16:9 와 같아 16:9 로 받는다. 보낼 때 16:9 로 바꿔 내지 않게 여기서 거절.
    if (r === 'UHD') return { error: 'UHD 는 4K 의 16:9 와 같습니다 — ratio 를 16:9 로 적어 주세요(resolution 4k).' };
    if (!ratioFitsAt(next.model, next.mode, next.resolution, r)) return { error: `${r} 비율은 ${RATIO_4K_WHY}입니다(resolution 4k · mode text_to_video 또는 multimodal_reference).` };
    next.ratio = r;
  }
  if (has('duration')) {
    const d = Number(req.duration);
    const [lo, hi] = modelDurationRange(next.model);
    // 자동(-1)이 없는 모델(MAGI-2 · MiniMax)은 -1 을 받지 않는다 — 안 적은 모델은 예전 그대로.
    const auto = !omni && (modelHasAutoDuration(next.model) || durationLockedFor(next.model, next.mode));
    // FLUX · Muse Video 2 편집은 원본 길이로 나가고 그만큼 청구된다 — 적은 값과 다르게 조용히 내지 않는다.
    if (d !== -1 && ['bfl', 'meta'].includes(modelProvider(next.model)) && durationLockedFor(next.model, next.mode)) return { error: `${next.model} 의 ${next.mode} 는 길이를 정할 수 없습니다 — 원본 영상 길이를 따릅니다. duration 을 빼거나 -1 로 적어 주세요.` };
    if (!(d === -1 && auto) && !(Number.isInteger(d) && d >= lo && d <= hi)) return { error: `길이는 ${lo}~${hi}초${auto ? ' 또는 -1(자동)' : ''}입니다: ${req.duration}` };
    next.duration = d;
  }
  if (has('output_count')) {
    const n = Number(req.output_count);
    if (!Number.isInteger(n) || n < 1 || n > OUTPUT_COUNT_MAX) return { error: `개수는 1~${OUTPUT_COUNT_MAX}입니다: ${req.output_count}` };
    next.output_count = n;
  }
  if (has('generate_audio')) {
    if (typeof req.generate_audio !== 'boolean') return { error: 'generate_audio 는 true/false 입니다' };
    if (!req.generate_audio && ['bfl', 'meta'].includes(modelProvider(next.model))) return { error: `${next.model} 은 소리가 늘 들어갑니다 — generate_audio 를 빼거나 true 로 적어 주세요.` };
    next.generate_audio = req.generate_audio;
  }
  // Kling(26.12.15~) — 소리(audio_mode) · 멀티샷. Kling 모델에만 받는다(다른 모델에 적으면 거절 — 조용히 버리지 않는다).
  // 넣은 영상(참고 · 편집)에 따라 갈리는 조합은 보낼 때 앱이 다시 본다(klPayload — 안 되면 이유와 함께 거절, 과금 없음).
  const kl = isKlingModel(next.model);
  for (const k of ['audio_mode', 'multi_shot']) if (has(k) && !kl) return { error: `${k} 는 Kling 모델에만 있습니다(${next.model})` };
  if (kl) {
    const anyAudio = new Set<string>([...klAudioChoices(next.model, next.mode, { feature: false, base: false }),
      ...klAudioChoices(next.model, next.mode, { feature: next.mode === 'multimodal_reference', base: next.mode === 'edit_video' })]);
    if (has('audio_mode')) {
      const a = String(req.audio_mode);
      if (!['native', 'off', 'original'].includes(a)) return { error: `audio_mode 는 native · off · original 입니다: ${a}` };
      if (!anyAudio.has(a)) return { error: `${next.model} 의 ${next.mode} 는 소리 ${a} 를 받지 않습니다(${[...anyAudio].join(' / ')})` };
      next.audio_mode = a as GenerationSettings['audio_mode'];
      next.generate_audio = a !== 'off';
    } else if (has('generate_audio')) {
      // generate_audio 만 적었으면 소리 값으로 옮긴다 — 소리를 못 만드는 자리(3.0 Omni 참고 영상 · 편집)에 true 면 거절(조용히 빼지 않는다).
      const a = req.generate_audio ? 'native' : 'off';
      if (!anyAudio.has(a)) return { error: `${next.model} 의 ${next.mode} 는 소리 ${a} 를 받지 않습니다(audio_mode: ${[...anyAudio].join(' / ')})` };
      next.audio_mode = a;
    }
    if (has('multi_shot')) {
      if (typeof req.multi_shot !== 'boolean') return { error: 'multi_shot 은 true/false 입니다' };
      if (!klMultiShot(next.model, next.mode, { feature: false, base: false }).shown) return { error: `${next.model} 은 멀티샷 설정이 없습니다` };
      next.multi_shot = req.multi_shot;
    }
  }
  if (has('return_last_frame')) {
    if (typeof req.return_last_frame !== 'boolean') return { error: 'return_last_frame 는 true/false 입니다' };
    if (req.return_last_frame && (omni || !RETURN_LAST_FRAME_MODES.includes(next.mode))) return { error: '이 모드에서는 마지막 프레임을 따로 받을 수 없습니다' };
    // 마지막 프레임 반환이 없는 모델(MAGI-2 · MiniMax) — 보내기가 끄고 나간다. 적은 값과 다르게 조용히 내지 않는다.
    if (req.return_last_frame && MODELS.find(m => m.id === next.model)?.noLastFrame) return { error: `${next.model} 은 마지막 프레임을 따로 받을 수 없습니다` };
    next.return_last_frame = req.return_last_frame;
  }
  if (has('draft')) {
    if (typeof req.draft !== 'boolean') return { error: 'draft 는 true/false 입니다' };
    if (req.draft && (omni || !modelSupportsDraft(next.model))) return { error: '이 모델은 초안(Draft)이 없습니다' };
    next.draft = req.draft;
  }
  if (has('output_format')) {
    const f = String(req.output_format);
    const ok = modelOutputFormats(next.model);
    if (!ok.includes(f)) return { error: `이 모델에 없는 출력 형식입니다: ${f}${ok.length ? `\n(${ok.join(', ')})` : ''}` };
    // 그 해상도에서 안 되는 형식(26.12.18~ HappyWan Prime 4K 는 mp4 만) — 보내기가 mp4 로 바꿔 나가므로 적은 값과 다르게 조용히 내지 않는다.
    const okAt = modelOutputFormatsAt(next.model, next.resolution);
    if (!okAt.includes(f)) return { error: `${next.model} 의 ${next.resolution} 는 출력 형식 ${okAt.join(' / ')} 만 됩니다: ${f}` };
    next.output_format = f;
  }
  // HDR(26.12.18~) — HappyWan Prime 4K 만(알리바바 dynamic_range: sdr 기본 · hdr). 다른 모델 · 4K 가 아닌 해상도에 hdr 을 적으면 거절(조용히 SDR 로 내지 않는다).
  if (has('dynamic_range')) {
    const v = String(req.dynamic_range);
    if (v !== 'sdr' && v !== 'hdr') return { error: `dynamic_range 는 sdr · hdr 입니다: ${v}` };
    if (!MODELS.find(m => m.id === next.model)?.hdr4k) return { error: `dynamic_range 는 HappyWan Prime 4K 에만 있습니다(${next.model})` };
    if (v === 'hdr' && !modelHdrAt(next.model, next.resolution)) return { error: `HDR 은 resolution "4k" 일 때만 됩니다(지금 ${next.resolution}) — "resolution": "4k" 를 같이 적어 주세요.` };
    next.dynamic_range = v;
  }
  // 초안이 기본인 모델에 해상도만 적으면 초안 해상도로 나간다 — 적은 값과 다른 결과를 조용히 내지 않는다(4K 를 낮추지 않는 것과 같은 규칙).
  if (has('resolution') && !has('draft') && draftEffective(next.model, undefined) && next.resolution !== DRAFT_RESOLUTION) {
    return { error: `${next.model} 은 초안이 기본이라 draft 를 안 적으면 ${DRAFT_RESOLUTION} 로 나갑니다 — ${next.resolution} 본편이면 "draft": false, 초안이면 "draft": true 를 같이 적어 주세요.` };
  }
  return { next };
}

// ─── 사용 설명서 ─────────────────────────────────────────────────────────────────────────

// 설정 키 — agentSettings 가 받는 것과 같아야 한다(여기 없는 키는 받지 않는다).
const SETTING_DOCS: Record<string, string> = {
  model: '모델 ID — 아래 모델 목록. 꼭 적는다(없으면 보내지 않는다)',
  mode: `시댄스 생성 모드 — 모델별 모드 표. Omni 는 mode 대신 omniTask. 안 적으면 ${defaultSettings.mode}`,
  omniTask: 'Omni 작업 — 모델별 작업 목록. 안 적으면 그 모델의 첫 작업',
  ratio: '비율 — 공통의 비율 목록. 안 적으면 모델 기본',
  duration: '길이(정수 초) — 모델 범위 안. 시댄스는 -1(자동)도. 안 적으면 모델 기본',
  resolution: '해상도 — 모델의 목록 중. 안 적으면 모델 기본',
  output_count: `한 번에 만드는 개수 1~${OUTPUT_COUNT_MAX}. 안 적으면 ${defaultSettings.output_count}`,
  generate_audio: `오디오 생성 true/false — Omni 는 없음. 안 적으면 ${defaultSettings.generate_audio}`,
  return_last_frame: `마지막 프레임도 받기 true/false — 시댄스는 켜면 오디오가 꺼져서 나간다(HappyWan 은 따로). 안 적으면 ${defaultSettings.return_last_frame}`,
  draft: '초안 true/false — 초안이 있는 모델만. 안 적으면 모델 기본(초안이 기본인 모델에 해상도를 적으려면 draft 도 같이 적는다)',
  output_format: '출력 형식 — 고를 수 있는 모델만. 안 적으면 모델 기본',
  audio_mode: 'Kling 만 — 소리 native(만들기) · off(없음) · original(넣은 영상의 소리 유지). 고를 수 있는 값은 모델 · 모드 · 넣은 영상마다 다르다(Kling 규칙). 안 적으면 generate_audio 를 따르고, 그것도 없으면 off',
  dynamic_range: 'HappyWan Prime 4K 만 — sdr(기본) · hdr. hdr 은 resolution "4k" 와 같이(4K 가 아니면 거절). HDR 은 값이 조금 더 든다',
  multi_shot: 'Kling 3.0 · 3.0 Omni 만 — 멀티샷 true/false. 안 적으면 true(3.0 Omni 는 참고 영상이 있으면 늘 true · 편집이면 늘 false)',
};

// 에이전트 명령 (26.10.305~). 앱 버튼과 같은 함수로 화면(ChatArea 의 agentCommands)이 실행한다. 여기 적힌 것이
// 설명서에 나가고, 에이전트는 이것만 부를 수 있다 — 명령을 더하면 ChatArea 의 처리기도 같이 더한다.
// ★ 지우기(카드·엘리먼트·컬렉션·프로젝트)와 과금 프로젝트 고르기는 일부러 없다(사용자 결정 2026-10-03 — 되돌리기
//   어렵거나 돈이 가는 곳을 정하는 일은 사람이 앱에서). costs = 과금되는 명령(확인 카드를 받은 뒤에만).
export const AGENT_COMMANDS: { name: string; args: string; does: string; costs?: boolean; composer?: boolean }[] = [
  { name: 'projects.list', args: '{}', does: '프로젝트(사이드바) 목록 — id · 이름 · 그룹 · 카드 수 · 연결된 컬렉션 · 그 프로젝트로 보낼 때의 프로젝트 코드(billing: { name, id } — 없으면 null. 앱 전체에 하나라 모두 같다) · 그 코드로 쓸 수 있는 모델(allowedModels) · 4K(fourK = 2.0 4K 늘 true · fourK25 = 4K 권한) · 화면에 떠 있나(shown) · 지금 손대는 것(current)' },
  { name: 'project.open', args: '{ "projectId"?: "id", "project"?: "이름" }', does: '그 프로젝트를 연다(사이드바 클릭과 같음) — 보내는 데는 필요 없다. 사람에게 보여 주고 싶을 때만' },
  { name: 'project.create', args: '{ "name": "이름", "group"?: "그룹 이름", "open"?: false }', does: '새 프로젝트를 만든다. open:false 면 열지 않는다(화면 그대로 — 에이전트는 이걸 쓴다). 같은 이름이 있으면 앱 규칙대로 (1) 이 붙는다' },
  { name: 'billing.list', args: '{ "projectId"?: "id", "project"?: "이름" }', does: '과금 프로젝트(프로젝트 코드) 목록과 앱에 골라 둔 코드(앱 전체에 하나) — 코드별 영상 수 · 토큰 · 2.5/4K 권한(크레딧 대시보드의 숫자). 고르는 건 사람이 앱에서' },
  { name: 'collections.list', args: '{}', does: '어셋 라이브러리 — 컬렉션과 엘리먼트(이름 · 분류 · 설명 · 이미지 수), 연결된 프로젝트' },
  { name: 'collection.create', args: '{ "name": "이름" }', does: '컬렉션을 만든다. 같은 이름이 있으면 그걸 돌려준다(existed)' },
  { name: 'collection.bind', args: '{ "collection": "이름", "projectId" 또는 "project": "이름" }', does: '프로젝트에 컬렉션을 연결한다 — 프롬프트의 @{이름} 은 연결된 컬렉션에서 찾는다. 프로젝트는 꼭 적는다' },
  { name: 'elements.add', args: '{ "collection": "이름", "items": [{ "name": "이름", "category": "character|location|prop", "description"?: "설명", "images": ["이미지 경로", …] }] }', does: '엘리먼트를 등록한다(화면 등록과 같은 검사 · 원본 보관). 컬렉션에 같은 이름이 있으면 그 항목은 건너뛰고 알린다' },
  { name: 'element.update', args: '{ "collection": "이름", "name": "이름", "newName"?, "category"?, "description"?, "addImages"?: [경로], "replaceImages"?: [경로] }', does: '엘리먼트를 고친다' },
  { name: 'cards.list', args: '{ "projectId" 또는 "project": "이름", "limit"?: 20, "status"?: "succeeded|failed|running|queued", "starred"?: true }', does: '그 프로젝트의 카드(생성 결과) 목록 — 최신순. 프롬프트 · 설정 · 상태 · 초안 여부 · 채택 · 다운로드 경로 · 실제로 과금된 코드(billing: { name, id } — 옛 카드는 null). 프로젝트는 꼭 적는다' },
  { name: 'card.get', args: '{ "id": "카드 id" }', does: '카드 하나의 지금 상태 — 진행을 지켜볼 때. 실제로 과금된 코드(billing)도 — 지금 앱에 골라 둔 코드와 다를 수 있다' },
  { name: 'card.star', args: '{ "id": "카드 id", "on": true }', does: '채택(★)을 켜거나 끈다' },
  { name: 'card.download', args: '{ "id": "카드 id" }', does: '영상을 다운로드 폴더에 저장한다(카드의 다운로드 버튼과 같음) — 저장한 경로를 돌려준다' },
  { name: 'card.final', args: '{ "id": "초안 카드 id", "resolution"?: "1080p" | "4k" }', does: '초안(480p) 카드로 본편을 만든다(같은 시드 · 구도, 기본 1080p · 4k 는 그 코드에 4K 권한이 있을 때만 — 없으면 낮추지 않고 거절) — 과금된다. 과금은 초안을 만든 코드다(결과의 billing — 지금 코드와 다를 수 있다). 시작하지 못하면 오류로 돌아온다("응답이 없습니다" 가 들어 있으면 만들어졌는지 모르는 것 — 앱에서 카드를 확인)', costs: true },
  { name: 'card.regenerate', args: '{ "id": "카드 id" }', does: '그 카드와 같은 설정 · 레퍼런스 · 프롬프트로 한 편 다시 만든다(묶음 개수는 따르지 않는다) — 그 카드의 프로젝트로(열지 않아도 됨) · 앱의 프로젝트 코드로 과금된다(결과의 billing). 그 코드에 4K 권한이 없는데 2.5 4K 카드면 낮추지 않고 거절한다', costs: true },
  { name: 'card.cancel', args: '{ "id": "카드 id" }', does: '대기 중(queued) 작업을 취소한다 — 자동 인증 · 대기열을 기다리는 카드(waiting 이 있는 것)도 된다(아직 BytePlus 에 안 나가 과금 없음). 이미 돌기 시작했으면 앱이 거절한다(그때는 과금된다)' },
];

const RULES = [
  '보낼 프로젝트는 요청의 projectId(projects.list 의 id — 권장) 또는 project(사이드바 이름 그대로)로 정한다. 앱 화면(열린 프로젝트 · 작성 칸 · 설정 · 레퍼런스 칸)은 바뀌지 않고, 카드는 그 프로젝트에 생긴다. 같은 이름이 둘이면 보내지 않고 후보 id 를 돌려준다 — projectId 로 다시. 프로젝트를 안 적으면 보내지 않는다.',
  '설정은 요청에 적은 값과 모델 기본값으로만 정한다 — 앱 · 프로젝트의 지금 설정은 읽지 않는다(앱에서 따르는 것은 과금 코드뿐). model 은 꼭 적는다(없으면 보내지 않는다). 안 적은 값은 "설정 키" 의 기본값이다.',
  '레퍼런스는 프롬프트에서 [Image N] · [Video N] · [Audio N] 으로 부른다 — 번호는 refs 에 넘긴 순서대로 종류별로 센다. 첫·끝 프레임은 refs 의 role(first_frame / last_frame)로 정한다.',
  '실사 얼굴(실존 인물처럼 보이는 AI 인물 포함 — 그림체는 괜찮다)이 든 레퍼런스 이미지 · 영상은 Seedance 2.0 · 2.5 가 받지 않는다(BytePlus 오류 PrivacyInformation). 사진이든 영상이든 막히면 앱이 그것을 BytePlus 에셋으로 자동 인증하고 같은 카드로 다시 보낸다(26.11.2601~ · 인증 명령은 없다 — 할 일 없음). 그동안 카드는 queued 이고 waiting 이 "certifying" — 보통 10초 안팎, 영상이거나 한도에 걸리면 몇 분. 막힌 요청은 과금이 없다. 인증이 안 되면(실존 배우로 판단 · 앱에 원본이 없는 칸 등) failed 이고 error 끝에 "[자동 인증 못 함] 이유". …PolicyViolation(저작권 · 유명인 · 유명 캐릭터)은 인증으로 풀리지 않아 바로 failed — 소재를 바꿔야 한다. 인물을 어셋 라이브러리에 넣고 @{이름} 으로 부르면 처음부터 막히지 않는다 — 그 사진이 \'BytePlus 인증 완료\'면 앱이 알아서 에셋으로 보낸다. 인증한 그 사진 파일을 refs 경로로 넘겨도(첫 · 끝 프레임 포함) 바이트가 같으면 앱이 에셋으로 바꿔 보낸다 — 캡처 · 편집본은 다른 사진이다. 에셋 ID 를 직접 넘길 때는 refs 에 { "asset": "asset-…", "type": "image" | "video" | "audio" }(공개 디지털 캐릭터 · 가상 인물 · 인증한 실존 인물, 지금 프로젝트 코드의 BytePlus 프로젝트에 등록된 것만 — 다른 프로젝트 것은 실패). 에셋도 위 [Image N] 번호에 순서대로 들어간다 — 프롬프트에 에셋 ID 를 쓰지 않는다. 같은 계정이 30일 안에 만든 원본 결과물(card.download 로 받은 영상 · 마지막 프레임 이미지 · Seedream 5.0 이미지)은 경로로 넘겨도 된다 — 캡처 · 편집 · 재압축한 것은 안 된다. Omni 는 에셋을 받지 않는다.',
  'BytePlus 대기열이 꽉 차면(동시 작업 한도 — 회사 계정 전체 합산) 카드는 실패하지 않고 queued 로 줄을 선다 — waiting 이 "queue_full", tries 는 물어본 횟수(26.11.2601~). 거절된 요청은 과금이 없고, 자리가 나면 같은 카드로 저절로 나간다 — 몇 분, 길면 몇 시간(6시간 넘으면 failed). 같은 것을 다시 보내지 말 것(나중에 둘 다 만들어진다). 그만두려면 card.cancel. 앱을 끄면 기다리던 카드는 failed 로 남고 저절로 보내지 않는다.',
  '실패 카드(BytePlus 작업이 없는 것)에는 charged 가 붙는다 — "none": 생성 전 거절 · 요청이 나가지 않음 · 기다리다 취소(과금 없음, 다시 보내도 된다) · "unknown": 보내던 중 끊김 · 보내는 중 앱이 꺼짐(BytePlus 가 받았는지 모름 — 바로 다시 보내지 말고 사람에게 확인). 사람이 취소한 카드에는 canceled — "waiting": 자동 인증 · 대기열을 기다리다 취소 · "task": 대기 중인 BytePlus 작업을 취소(무료). 문구가 아니라 이 칸으로 가린다(26.11.2702~, features card_flags).',
  '보내다 연결이 끊긴 실패는 error 로 가른다 — "요청이 나가지 않아 과금이 없어요" 면 다시 보내도 되고, "과금됐을 수 있어요" 면 BytePlus 가 받았는지 모르니 바로 다시 보내지 말고 사람에게 확인한다(26.11.2601~ 앱이 연결 전에 끊긴 것만 저절로 다시 보낸다).',
  '어셋 라이브러리의 엘리먼트는 프롬프트에서 @{이름} 으로 부른다 — 프로젝트에 연결된 컬렉션에서 찾고(collection.bind), 앱이 그 엘리먼트 이미지를 레퍼런스로 붙인다. 못 찾으면 보내지 않는다. 레퍼런스 이미지를 받는 모드에서만 된다 — 시댄스는 multimodal_reference · edit_video, 그리고 모드 표에서 extend_video 가 이미지를 받는 모델의 extend_video. Omni 는 reference_to_video.',
  '비율·길이·해상도·개수·오디오는 프롬프트에 쓰지 말고 설정으로 넘긴다.',
  '프롬프트 본문에 소수 길이 지시(예: "4.5초로")를 쓰지 않는다 — BytePlus 가 내부 오류로 실패한다.',
  '시댄스는 오디오 생성과 마지막 프레임 받기를 같이 못 켠다 — 마지막 프레임을 켜면 오디오는 꺼져서 나간다(HappyWan 은 둘 다 켜진다).',
  'HappyWan(알리바바 · happywan / happywan-prime)은 팀에 키가 있을 때만 모델 목록 · allowedModels 에 나온다. 프롬프트의 [Image N] · [Video N] · [Audio N] 은 앱이 알리바바 표기(Image N)로 바꿔 보낸다 — 똑같이 쓰면 된다. BytePlus 에셋(asset://) · 실사 얼굴 자동 인증 · 초안은 없다(에셋 ID 를 넘기면 보내지 않고 거절). 4K 는 happywan-prime 만(누구나 — 4K 권한 없음 · mp4 만 · H.265 10비트 · 파일이 크다) — dynamic_range "hdr" 로 HDR(4K 에서만, 기본 sdr). 4K 는 사용자가 4K 를 말했을 때만. 회사 전체에서 동시에 5개까지 돌고 넘치면 실패가 아니라 queued(알리바바 대기열)로 오래 기다린다 — 다시 보내지 말 것. 실패 · 취소는 과금이 없다(charged "none"). 생성 중 앱을 24시간 넘게 꺼 두면 결과를 잃는다(알리바바가 작업 기록을 24시간만 둔다). 출력 형식(output_format)은 mp4 로 보낸다 — mov 는 ProRes 4444 편집용 원본(1080p 30초 약 1GB · 받기 · 보관이 오래 걸리고 앱 미리보기는 재생용 사본이 생긴 뒤)이라, 사용자가 mov · 편집용 원본을 콕 집어 말했을 때만 mov(사용자 2026-12-13 — 시댄스 2.5 의 \'mov 기본\' 을 HappyWan 에 적용하지 않는다).',
  '과금 프로젝트(앱에서는 "프로젝트 코드", 비용이 가는 곳)는 앱 전체에 하나고 사람이 앱 설정 패널 맨 위에서 고른다 — 에이전트는 고르지 않는다. 어느 프로젝트로 보내든 그 코드로 과금된다. 코드가 없으면 앱은 요청을 가져가지 않고 기다린다(최대 10분, 작업 상태의 needsBilling) — 사람에게 시댄스의 "프로젝트 코드" 를 골라 달라고 할 것. 요청에 billing(코드 이름)을 적으면 지금 코드와 같을 때만 보낸다(다르면 실패 — 사람에게 확인).',
  '권한이 필요한 모델과 Seedance 2.5 · 2.6 의 4K 는 그 프로젝트 코드에 권한이 있어야 한다 — projects.list 의 allowedModels · fourK25(2.5 4K). 권한이 없으면 낮추거나 바꿔 보내지 않고 거절한다. Seedance 2.0 · Omni 의 4K 는 권한이 필요 없다(fourK 는 늘 true).',
  '비율은 앱이 미리 거르지 않는다 — 틀리면 BytePlus 가 과금 없이 거절한다.',
  '레퍼런스를 하나라도 못 붙이거나 앱이 경고로 멈추면 보내지 않고, 그 이유가 그대로 돌아온다.',
];
// MiniMax(26.12.12~) — 키가 있을 때만 설명서에 싣는다(모델 목록과 같은 기준).
const MM_RULE = 'MiniMax(MiniMax-H3 · MiniMax-H3-Highspeed)는 MiniMax 키가 있을 때만 모델 목록 · allowedModels 에 나온다. 모드는 text_to_video · image_to_video_first · image_to_video_first_last · multimodal_reference 뿐(편집 · 연장 · 초안 · 마지막 프레임 반환 없음). 길이 4~15초(-1 자동 없음). text_to_video 는 비율을 꼭 정한다(adaptive 를 적으면 거절). 레퍼런스는 이미지 9 · 영상 3 · 오디오 3, 합쳐 12개까지. 프롬프트의 [Image N] · [Video N] · [Audio N] 은 앱이 reference image N 처럼 바꿔 보낸다 — 똑같이 쓰면 된다. BytePlus 에셋(asset://) · 실사 얼굴 자동 인증은 없다. 생성 중(running)인 작업은 취소할 수 없다(card.cancel 은 대기 중만). 실패한 작업의 과금은 MiniMax 문서에 없다 — charged 가 없으면 모르는 것으로 본다.';

// Kling(26.12.15~) — 키가 있을 때만 설명서에 싣는다(모델 목록과 같은 기준).
const KL_RULE = 'Kling(kling-3.0 · kling-3.0-omni)은 Kling 키가 있을 때만 모델 목록 · allowedModels 에 나온다. 4.0 계열은 출시 예정이라 보내면 거절된다. 모델마다 모드가 다르다(표의 mode 만 — 3.0 Omni 는 글→영상이 없다). '
  + '비율: 글→영상 · 3.0 Omni 레퍼런스는 16:9 / 9:16 / 1:1 중 꼭 정한다(adaptive 안 됨) · 첫/끝 프레임 · 편집은 입력을 따른다(adaptive 고정). 길이 3~15초(자동 -1 없음). HDR 은 없다. '
  + '소리 기본 off(audio_mode native 로 켬 — 3.0 Omni 는 참고 영상이 있으면 off 만 · 편집이면 off 또는 original) · 멀티샷 기본 켬 — 컷을 직접 나누려면 프롬프트를 "shot 1, 4, 장면; shot 2, 6, 장면;"(최대 6컷 · 합 = 길이). '
  + '프롬프트의 [Image N] · [Video N] · [Start Frame] · [End Frame] 은 앱이 Kling 표기로 바꿔 보낸다 — 똑같이 쓰면 된다. 오디오 레퍼런스 · BytePlus 에셋(asset://) · 초안 · 마지막 프레임 반환은 없다. '
  + '만든 작업은 취소할 수 없다(Kling 에 취소 API 가 없음 — card.cancel 은 거절되고 끝나면 청구된다). 결과는 Kling 에 30일 남는다.';

// FLUX(26.12.25~) — 키가 있을 때만 설명서에 싣는다(모델 목록과 같은 기준).
const FL_RULE = 'FLUX(flux-3.1-video · flux-3.1-video-fast, Black Forest Labs)는 FLUX 키가 있을 때만 모델 목록 · allowedModels 에 나온다. 모드는 text_to_video · image_to_video_first · multimodal_reference · edit_video 뿐(끝 프레임 · 연장 · 초안 · 마지막 프레임 반환 없음). 길이 5~20초(-1 자동 없음), 소리는 늘 들어간다. '
  + '레퍼런스는 이미지 · 영상 · 오디오를 합쳐 8개(편집은 원본 영상 하나까지 합쳐 8개), 사진 20MB · 영상 50MB · 영상 · 오디오는 하나에 20초까지. 편집 길이 · 비율은 원본을 따른다(길이는 5~20초 정수로 맞춤). '
  + '프롬프트의 [Image N] · [Video N] · [Audio N] 은 앱이 FLUX 표기(image N)로 바꿔 보낸다 — 똑같이 쓰면 된다. BytePlus 에셋(asset://)은 없다. 만든 작업은 취소할 수 없다(취소 API 가 없음). FLUX 의 동시 작업 한도가 차도 카드는 queued · waiting "queue_full" 로 기다렸다가 저절로 나간다(BytePlus 와 다른 줄) — 다시 보내지 말 것. 만 18세 미만 인물의 사진 · 영상은 넣지 않는다.';

// Muse Video 2(26.12.25~) — 키가 있을 때만.
const MT_RULE = 'Muse Video 2(muse-video-2.0, Meta)는 Meta 키가 있을 때만 모델 목록 · allowedModels 에 나온다. 모드는 text_to_video · multimodal_reference · edit_video · extend_video 뿐(첫 · 끝 프레임 · 초안 · 마지막 프레임 반환 없음 — 첫 장면을 정하려면 레퍼런스 모드에 사진을 넣고 프롬프트에 "The shot opens on [Image 1]." 처럼 적는다). 720p 하나, 길이 4~30초(-1 자동 없음), 비율은 16:9 · 9:16 · 4:3 · 3:4 · 1:1 · 21:9 가운데 하나를 꼭 정한다(adaptive 안 됨), 소리는 늘 들어간다. '
  + '넣는 영상은 하나 4초 이상 · 모두 합쳐 30초까지 · 비율이 위 여섯 가운데 하나여야 한다(크기 · 24fps 는 앱이 보낼 때 맞춘다). edit_video 의 길이 · 비율은 원본을 따른다. extend_video 는 앞 영상에 이어지는 새 부분만 만들어 준다(결과에 앞 영상이 없다 — duration 은 새로 만드는 길이). '
  + '프롬프트의 [Image N] · [Video N] · [Audio N] 은 앱이 @ImageN 으로 바꿔 보낸다 — 똑같이 쓰면 된다. 넣지 않은 번호를 부르면 거절된다. BytePlus 에셋(asset://)은 없다. 만든 작업은 취소할 수 없다(취소 API 가 없음). 메타의 분당 요청 한도(팀이 같이 씀)에 걸려도 카드는 queued · waiting "queue_full" 로 기다렸다가 저절로 나간다 — 다시 보내지 말 것. 유명인 · 유명 캐릭터는 막힌다.';

type Caps = { image: number; video: number; audio: number };
const capsText = (c: Caps) => [c.image ? `이미지 ${c.image}` : '', c.video ? `영상 ${c.video}` : '', c.audio ? `오디오 ${c.audio}` : '']
  .filter(Boolean).join(' · ') || '없음';

// 내용 지문 — 같은 내용이면 같은 값. 버전 비교에만 쓴다(보안 용도 아님).
function fingerprint(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(16).padStart(8, '0');
}

export type AgentManual = { version: string; manual: Record<string, unknown>; text: string };

export function buildAgentManual(appVersion: string): AgentManual {
  // 못 쓰는 모델을 설명서에 올리지 않는다 — 지금 보내는 길에 있고(개인판), 원천 길이면 그 회사 키가 있는 것만(패널 목록과 같은 기준 · Kling 은 출시 예정 잠금까지). ChatArea 의 설명서 캐시가 같은 값(providerKeySig)을 본다.
  const onList = PICKABLE_MODELS.filter(m => modelOnRoute(m.id) && (sendRoute() === 'atlas' || providerKeyOn(m.id)));
  const has = (provider: string) => onList.some(m => modelProvider(m.id) === provider);
  const mmOn = has('minimax'), klOn = has('kling'), flOn = has('bfl'), mtOn = has('meta');
  const models = onList.map(m => {
    const id = m.id;
    const omni = modelProvider(id) === 'gemini';
    const [dMin, dMax] = modelDurationRange(id);
    const res = modelResolutions(id);
    const { resolution, ratio, duration } = settingsDefaultsFor(id, 'text_to_video');
    return {
      id, name: m.name, provider: modelProvider(id),
      guide: m.guide ?? null,
      needsGrant: !!modelGrant(id),
      duration: { min: dMin, max: dMax, auto: !omni && modelHasAutoDuration(id) },
      resolutions: res,
      fourKNeedsGrant: fourKNeedsGrant(id),
      defaults: { resolution, ratio, duration },
      draft: modelSupportsDraft(id) ? { defaultOn: draftEffective(id, undefined), resolution: DRAFT_RESOLUTION, final: DRAFT_FINAL_RESOLUTION, finals: res.includes('4k') ? [...DRAFT_FINAL_RESOLUTIONS] : [DRAFT_FINAL_RESOLUTION] } : null,
      outputFormats: modelOutputFormats(id).map(f => ({ id: f, label: OUTPUT_FORMAT_LABEL[f] || f, isDefault: f === modelOutputFormat(id) })),
      audioOnly: !omni && modelAllowsAudioOnly(id),
      refSeconds: omni ? null : { video: modelRefVideoSec(id), audio: modelRefAudioSec(id) },
      refVideoMaxPx: omni || modelMediaShape(id) ? null : modelRefVideoMaxPx(id),
      mediaShape: modelMediaShape(id) ?? null,
      // 모드를 따로 적은 모델(MAGI-2 · MiniMax)은 그 모드만. 안 적은 모델은 예전 그대로 6개.
      modes: omni ? null : GENERATION_MODES.filter(mo => modelModes(id).includes(mo.id)).map(mo => ({
        id: mo.id, name: mo.name, refs: modeRefCaps(id, mo.id),
        ratioLocked: ratioLockedFor(id, mo.id), durationLocked: durationLockedFor(id, mo.id),
        minRefVideoSec: mo.id === 'edit_video' || m.refVideoMinSec !== undefined ? refVideoMinSecFor(id, mo.id) : null,
        returnLastFrame: RETURN_LAST_FRAME_MODES.includes(mo.id) && !m.noLastFrame,
        ...(m.noAdaptive?.includes(mo.id) ? { noAdaptive: true } : {}),
      })),
      ...(modelRefTotalMax(id) !== undefined ? { refTotalMax: modelRefTotalMax(id) } : {}),
      tasks: omni ? modelOmniTasks(id).map(t => ({ id: t, name: OMNI_TASK_NAMES[t] || t, refs: omniTaskRefCaps(id, t) })) : null,
      firstLastFrame: omni ? (modelHasFirstLastFrame(id) ? 'official' : 'unofficial') : null,
      extendMaxSourceSec: omni ? (modelExtendMaxSrcSec(id) ?? null) : null,
      notes: m.notes ?? [],
    };
  });
  const v = API_LIMITS.video, im = API_LIMITS.image, au = API_LIMITS.audio;
  const manual = {
    app: 'Freewill Seedance', appVersion,
    settings: SETTING_DOCS,
    ratios: { seedance: SEEDANCE_RATIOS, omni: OMNI_RATIO_IDS },
    outputCount: { min: 1, max: OUTPUT_COUNT_MAX },
    files: {
      image: { maxMB: im.maxSizeMB, minPx: im.minPx, maxPx: im.maxPx, types: 'JPEG·PNG·WebP·BMP·GIF·TIFF' },
      video: { maxMB: v.maxSizeMB, omniMaxMB: OMNI_VIDEO_MAX_MB, minSec: v.minDuration, minPx: v.minPx, maxPx: v.maxPx, ratio: [v.minRatio, v.maxRatio], types: 'MP4·MOV·M4V·WebM' },
      audio: { maxMB: au.maxSizeMB, minSec: au.minDuration, types: 'WAV·MP3' },
    },
    features: AGENT_FEATURES,
    rules: [...RULES, ...(mmOn ? [MM_RULE] : []), ...(klOn ? [KL_RULE] : []), ...(flOn ? [FL_RULE] : []), ...(mtOn ? [MT_RULE] : [])],
    commands: AGENT_COMMANDS,
    models,
  };
  // 구분자는 - — + 는 주소(쿼리)에 넣으면 공백으로 바뀌어 버전이 어긋난다(PowerShell 로 시험하다 걸림).
  const version = `${appVersion}-${fingerprint(JSON.stringify(manual))}`;
  return { version, manual: { ...manual, version }, text: manualText(manual, version) };
}

// 에이전트가 읽는 글. 위 JSON 과 같은 내용을 사람(과 모델)이 읽기 좋게.
function manualText(m: any, version: string): string {
  const L: string[] = [];
  const mb = (n: number) => `${n}MB`;
  L.push(`# 시댄스 사용 설명서 — 앱 ${m.appVersion}`, '');
  L.push(`설명서 버전 **${version}** — 보낼 때 jobs.json 의 "manual" 에 이 값을 그대로 적는다. 앱이 바뀌면 앱이 "업데이트됐으니 설명서를 다시 읽으라" 고 돌려보낸다.`);
  L.push('이 PC 에 켜진 시댄스가 자기 코드(설정 패널과 같은 목록)에서 만든 것이다. 여기 없는 값은 보내지 않는다.');
  L.push(`기능(features): ${m.features.join(', ')} — send-any-project: 프로젝트를 열지 않고 projectId 로 보낸다. agent_model_defaults: 안 적은 설정은 모델 기본값(프로젝트 설정을 따르지 않는다) · model 이 없으면 거절.`, '');
  L.push('## 공통', '');
  L.push(`- 한 요청에 ${m.outputCount.min}~${m.outputCount.max}개. 비율 — 시댄스: ${m.ratios.seedance.join(', ')} · Omni: ${m.ratios.omni.join(', ')}`);
  for (const r of m.rules) L.push(`- ${r}`);
  L.push('', '## 설정 키', '');
  for (const [k, d] of Object.entries(m.settings)) L.push(`- \`${k}\` — ${d}`);
  L.push('', '## 명령', '');
  L.push('생성 말고도 앱 기능을 명령으로 쓴다 — 앱 버튼과 같은 함수로 실행된다. `send-to-seedance.mjs --do <명령> <JSON 인자 또는 @파일>`');
  L.push('과금되는 명령(💰)은 확인 카드를 받은 뒤에만 부른다. 지우기와 과금 프로젝트 고르기는 명령이 없다 — 사람이 앱에서 한다.', '');
  for (const c of m.commands) L.push(`- \`${c.name}\` \`${c.args}\` — ${c.does}${c.costs ? ' 💰' : ''}`);
  const f = m.files;
  L.push('', '## 파일', '');
  L.push(`- 이미지: ${mb(f.image.maxMB)} 이하 · 한 변 ${f.image.minPx}~${f.image.maxPx}px · ${f.image.types}`);
  L.push(`- 영상: ${mb(f.video.maxMB)} 이하(Omni ${mb(f.video.omniMaxMB)}) · ${f.video.minSec}초 이상(길이 상한은 모델별) · 한 변 ${f.video.minPx}~${f.video.maxPx}px · 가로÷세로 ${f.video.ratio[0]}~${f.video.ratio[1]} · ${f.video.types}`);
  L.push(`- 오디오: ${mb(f.audio.maxMB)} 이하 · ${f.audio.minSec}초 이상(상한은 모델별) · ${f.audio.types}`);
  L.push('', '## 모델');
  for (const x of m.models) {
    L.push('', `### ${x.name} · \`${x.id}\``, '');
    L.push(`- 프롬프트 가이드: ${x.guide || '(연결된 공식 가이드 없음 — 같은 회사의 가장 가까운 가이드)'}${x.needsGrant ? ' · **과금 프로젝트에 이 모델 권한이 있어야 한다**' : ''}`);
    const res = x.resolutions.join(' / ') + (x.fourKNeedsGrant ? ' (4k 는 과금 프로젝트에 4K 권한이 있을 때만 — projects.list 의 fourK25, 없으면 보내지 않는다)' : '');
    L.push(`- 길이 ${x.duration.min}~${x.duration.max}초${x.duration.auto ? ' 또는 -1(자동)' : ''} · 해상도 ${res} · 기본 ${x.defaults.resolution} · ${x.defaults.ratio} · ${x.defaults.duration === -1 ? '자동' : `${x.defaults.duration}초`}`);
    if (x.provider === 'gemini') L.push(`- 비율: ${m.ratios.omni.join(' / ')} · 오디오 레퍼런스 없음 · generate_audio 설정 없음`);
    if (x.draft) L.push(`- 초안(draft): 있음${x.draft.defaultOn ? '(기본 켬)' : ''} — ${x.draft.resolution} 로 나가고, 고른 것만 앱 카드에서 ${(x.draft.finals || [x.draft.final]).join(' 또는 ')} 본편(card.final 의 resolution, 기본 ${x.draft.final})`);
    if (x.outputFormats.length) L.push(`- 출력 형식(output_format): ${x.outputFormats.map((o: any) => `${o.id}(${o.label}${o.isDefault ? ', 기본' : ''})`).join(' / ')}`);
    if (x.mediaShape) L.push(`- 레퍼런스 파일(이 모델 — 위 공통 '파일' 대신): 이미지 한 변 ${x.mediaShape.image.minPx}~${x.mediaShape.image.maxPx}px · 영상 한 변 ${x.mediaShape.video.minPx}~${x.mediaShape.video.maxPx}px · 둘 다 긴 변이 짧은 변의 ${x.mediaShape.image.maxRatio}배 이하(화소 합 한도 없음)${x.mediaShape.video.ratios ? ` · 영상 비율은 ${x.mediaShape.video.ratios.join(' / ')} 만(5% 안)` : ''}`);
    if (x.refVideoMaxPx) L.push(`- 레퍼런스 영상 크기: ${videoPxLabel(x.refVideoMaxPx)} 상당까지(화소 합 ${x.refVideoMaxPx})`);
    if (x.refSeconds) L.push(`- 레퍼런스 길이: 영상 ${x.refSeconds.video}초 · 오디오 ${x.refSeconds.audio}초까지(각각, 그리고 합계)${x.audioOnly ? ' · 오디오만으로도 생성 가능' : ' · 오디오만으로는 생성 불가 — 이미지나 영상을 함께'}`);
    if (x.refTotalMax) L.push(`- 레퍼런스 합계: 이미지 · 영상 · 오디오를 합쳐 ${x.refTotalMax}개까지`);
    if (x.modes) {
      L.push('', '| mode | 이름 | 레퍼런스 | 고정 · 조건 | 마지막 프레임 |', '|---|---|---|---|---|');
      for (const mo of x.modes) {
        const fixed = [mo.ratioLocked ? '비율 adaptive(입력 기준)' : '', mo.noAdaptive ? '비율을 꼭 정함(adaptive 안 됨)' : '', mo.durationLocked ? '길이 자동' : '',
          mo.minRefVideoSec && mo.refs.video ? `${mo.id === 'edit_video' ? '원본 영상' : '넣는 영상'} ${mo.minRefVideoSec}초 이상` : '', mo.id === 'edit_video' ? (mo.refs.video === 1 ? '영상 1개(교체)' : '고칠 영상을 프롬프트에서 @Video 로 지목(결과 비율 · 길이는 그 영상)') : ''].filter(Boolean).join(' · ');
        L.push(`| \`${mo.id}\` | ${mo.name} | ${capsText(mo.refs)} | ${fixed || '—'} | ${mo.returnLastFrame ? '가능' : '—'} |`);
      }
    }
    if (x.tasks) {
      L.push('', '| omniTask | 이름 | 레퍼런스 |', '|---|---|---|');
      for (const t of x.tasks) {
        const extra = t.id === 'image_to_video' ? ` (시작·끝 프레임 — 끝 프레임 ${x.firstLastFrame === 'official' ? '공식' : '비공식'})`
          : t.id === 'extend' && x.extendMaxSourceSec ? ` (원본 ${x.extendMaxSourceSec}초 이하)` : '';
        L.push(`| \`${t.id}\` | ${t.name} | ${capsText(t.refs)}${extra} |`);
      }
    }
    if (x.notes.length) { L.push(''); for (const n of x.notes) L.push(`- ${n}`); }
  }
  return L.join('\n') + '\n';
}
