// 모델 드롭다운의 회사 묶음 · SOTA 표시(26.12.12~) — 설정 패널 Model 칸(SettingsPanel ModelSelect)이 쓴다.
// 순수 함수만 — 스토어를 읽지 않는다. provider 는 그냥 문자열이라 store.ts 타입에 아직 없는 회사(minimax)도 그대로 묶인다.

/** provider → 화면에 보이는 회사 이름. 여기 없으면 provider 그대로. */
const COMPANY_LABEL: Record<string, string> = {
  byteplus: 'ByteDance',
  alibaba: 'Alibaba',
  minimax: 'MiniMax',
  kling: 'Kling',
  bfl: 'Black Forest Labs',
  meta: 'Meta',
  gemini: 'Google',
  sandai: 'Sand AI',
};

/** 묶음 순서. 여기 없는 provider 는 맨 뒤(처음 나온 순서). 묶음 안은 들어온 목록 순서 그대로. */
const COMPANY_ORDER = ['byteplus', 'alibaba', 'kling', 'minimax', 'bfl', 'meta', 'gemini', 'sandai'];   // 사용자 26.12.12 — ByteDance → Alibaba → MiniMax → Google · 26.12.15 Kling 은 Alibaba 바로 아래 (Sand AI 는 개인판 Atlas 길에서만)

// ★ SOTA — 회사마다 지금 가장 좋은 모델(대표) 하나. 대표가 바뀌면 이 줄만 고친다.
// Alibaba 는 Prime(12/20 사용자 "알리바바 프라임에 SOTA" — 4K · HDR 이 Prime 에만 있다).
export const SOTA_MODEL_IDS: ReadonlySet<string> = new Set(['dreamina-seedance-2-6-261215', 'happywan-prime', 'MiniMax-H3', 'kling-3.0-omni', 'flux-3.1-video', 'muse-video-2.0', 'gemini-omni-1.2-flash', 'magi-2']);

export type ModelOptionLike = { id: string; name: string; provider?: string };
export type ModelGroup<T extends ModelOptionLike = ModelOptionLike> = { provider: string; label: string; options: T[] };

export const isSotaModel = (id: string) => SOTA_MODEL_IDS.has(id);
/** provider 가 없으면 BytePlus(시댄스) — store.ts modelProvider 와 같은 규칙. */
export const providerOf = (m: { provider?: string }) => m.provider || 'byteplus';
export const companyLabel = (provider: string) => COMPANY_LABEL[provider] ?? provider;

/** 목록을 회사별로 묶는다. 옵션이 있어야 묶음이 생기므로 빈 묶음은 없다. */
export function groupModelsByCompany<T extends ModelOptionLike>(options: readonly T[]): ModelGroup<T>[] {
  const byProvider = new Map<string, T[]>();
  for (const o of options) {
    const p = providerOf(o);
    const list = byProvider.get(p);
    if (list) list.push(o); else byProvider.set(p, [o]);
  }
  const rank = (p: string) => { const i = COMPANY_ORDER.indexOf(p); return i < 0 ? COMPANY_ORDER.length : i; };
  // sort 는 안정 정렬 — 모르는 회사끼리는 처음 나온 순서를 지킨다
  return [...byProvider.keys()].sort((a, b) => rank(a) - rank(b))
    .map(p => ({ provider: p, label: companyLabel(p), options: byProvider.get(p)! }));
}
