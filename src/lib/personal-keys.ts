// 개인판의 '내 키' 상태(26.10.2005~) — 값은 서버만 들고 있고(PC 에 암호화 저장, server.ts personal*), 화면은 있는지 · 끝 네 글자만 안다.
// 설정 패널 카드 · 안내 띠 · 키 창 · 보내기(레퍼런스에 R2 가 필요한지)가 같은 상태를 본다.
import { useEffect, useState } from 'react';

export type PersonalKeyStatus = {
  byteplus: { set: boolean; tail: string };
  gemini: { set: boolean; tail: string };
  r2: { set: boolean; bucket: string; host: string };
  /** HappyWan(알리바바 Model Studio, 26.12.801~) — 본인 키 · 워크스페이스 주소. 옛 서버엔 없다. */
  happywan?: { set: boolean; tail: string; host: string };
  /** Atlas Cloud(올인원, 26.12.9~) — 본인 키 하나로 시댄스 · HappyWan · MiniMax · Muse Video 2 · MAGI-2. 옛 서버엔 없다. */
  atlas?: { set: boolean; tail: string };
  /** MiniMax(26.12.12~) — 본인 키(원천 길에서만 — Atlas 길은 Atlas 키로 보낸다). 옛 서버엔 없다. */
  minimax?: { set: boolean; tail: string };
  /** Kling(26.12.15~) — 본인 API 키(원천 길에서만). 옛 서버엔 없다. */
  kling?: { set: boolean; tail: string };
  /** FLUX(BFL, 26.12.25~) — 본인 API 키(원천 길에서만). 옛 서버엔 없다. */
  bfl?: { set: boolean; tail: string };
  /** Meta(26.12.25~ Muse Video 2) — 본인 API 키(원천 길에서만). 옛 서버엔 없다. */
  meta?: { set: boolean; tail: string };
  /** 보내는 길 — direct = 원천 API(BytePlus · 알리바바 · Google 직통) · atlas = Atlas Cloud. 옛 서버엔 없다(= direct). */
  route?: 'direct' | 'atlas';
  /** 켤 때 확인해 보니 쓸 수 없는 키여서 지웠다(회사 팀 키 등) — 사용자에게 한 번 알린다. */
  refused?: string;
  /** 저장된 키를 서버가 아직 여는 중(켠 직후 암호화 준비 전) — 이때는 '키 없음' 으로 보지 않는다. */
  pending?: boolean;
  /** encrypted = Windows 계정 암호화(DPAPI) · dev-plain = 개발 실행(평문 파일) · none = 저장할 수 없음 */
  storage: 'encrypted' | 'dev-plain' | 'none';
};

const OPEN_EVENT = 'seedance:open-personal-keys';
let cache: PersonalKeyStatus | null = null;
let retrying = false;
const listeners = new Set<(s: PersonalKeyStatus | null) => void>();

export async function refreshPersonalKeyStatus(): Promise<PersonalKeyStatus | null> {
  try {
    const r = await fetch('/api/personal/status');
    if (r.ok) {
      cache = await r.json();
      for (const f of listeners) f(cache);
      if (cache?.pending) setTimeout(() => { void refreshPersonalKeyStatus(); }, 1000);   // 다 열 때까지 다시 묻는다
    }
  } catch {
    // 서버가 아직 안 떴다 — 한 번도 못 받았으면 2초 뒤 다시(켤 때 못 받은 채로 남으면 보내는 길 · 키 띠가 실행 내내 틀린다, 12/9 검수).
    if (!cache && !retrying) { retrying = true; setTimeout(() => { retrying = false; void refreshPersonalKeyStatus(); }, 2000); }
  }
  return cache;
}

export function usePersonalKeyStatus(): PersonalKeyStatus | null {
  const [s, setS] = useState(cache);
  useEffect(() => {
    listeners.add(setS);
    if (!cache) void refreshPersonalKeyStatus();
    return () => { listeners.delete(setS); };
  }, []);
  return s;
}

/** 보내는 길 바꾸기(26.12.9~) — 서버 '내 키' 파일에 저장된다(껐다 켜도 그대로). 키가 없어도 바꿀 수 있다. 실패하면 이유 글. */
export async function savePersonalRoute(route: 'direct' | 'atlas'): Promise<string | null> {
  try {
    const r = await fetch('/api/personal/keys', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ route }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) return j?.error || `저장하지 못했어요 (HTTP ${r.status}).`;
    return null;
  } catch { return '앱 서버에 닿지 않았어요. 잠시 뒤 다시 해 주세요.'; }
  finally { void refreshPersonalKeyStatus(); }
}

export function openPersonalKeys() { window.dispatchEvent(new CustomEvent(OPEN_EVENT)); }
export function onOpenPersonalKeys(cb: () => void): () => void {
  window.addEventListener(OPEN_EVENT, cb);
  return () => window.removeEventListener(OPEN_EVENT, cb);
}

/** 레퍼런스를 BytePlus 에 넘기려면 R2 가 있어야 한다 — 보내기 직전에 서버에 다시 묻는다(창에서 방금 넣었을 수 있다). */
export async function personalR2Ready(): Promise<boolean> {
  const s = await refreshPersonalKeyStatus();
  return !!s?.r2.set;
}

export const R2_NEEDED_MSG =
  '레퍼런스(이미지 · 영상 · 오디오 · 어셋)를 보내려면 R2 가 필요해요.\n'
  + 'BytePlus · 알리바바 · MiniMax · Kling · FLUX · Meta · Atlas Cloud 가 파일을 가져갈 수 있게 잠깐 올려 둘 곳이에요. 설정 패널 › 내 키 › R2 에 만드는 법이 있어요.\n'
  + '(레퍼런스 없이 텍스트로만은 지금 바로 보낼 수 있어요.)';
