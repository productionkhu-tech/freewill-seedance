// Model facts that BOTH the client and server.ts need to agree on.
//
// Deliberately free of React / zustand / any UI import: server.ts bundles this file, and
// pulling the store in would drag the whole frontend into the server bundle.
//
// Why it exists: these ids used to be hand-synced across the two sides with a comment
// ("must match MODELS[] in src/store.ts"). That is fine for a label and not fine for a
// permission — a grant that drifts is a grant that silently stops working.

/**
 * Model ids that no longer exist → what they become.
 *
 * `seedance-2-5-demo` was the BytePlus demo endpoint (its own key, its own contract, never
 * billed to a project). The demo ended 2026-08-14 and the model is gone from the app.
 *
 * It cannot simply be deleted, because projects and past messages still hold that id.
 * Hydration turns an unknown model into the app default, which is 2.0 — that would quietly
 * halve the image cap (30 → 9) and clamp saved durations (30s → 15s) on work that was set
 * up for 2.5. The official 2.5 row has the identical capability set, so mapping there
 * changes nothing about the project except which contract pays, which is now the only
 * option anyway.
 */
export const LEGACY_MODEL_IDS: Record<string, string> = {
  'seedance-2-5-demo': 'dreamina-seedance-2-5-260628',
  // 26.11.1001 — Google 이 12/3 부터 1.1 요청을 1.2 로 돌리고(값 · 요금도 1.2), 앱도 1.1 을 고를 수 없게 했다. 1.1 로 저장된 프로젝트 ·
  // 카드 재생성 · 에이전트 요청은 1.2 로 간다. 옛 카드의 이름 · 태그는 store MODELS 의 retired 줄이 그대로 읽는다.
  'gemini-omni-1.1-flash': 'gemini-omni-1.2-flash',
  // 26.11.1002 — 미리보기도 뺐다(사용자 11/10). 미리보기는 720p 고정 · 연장 없음 · 끝 프레임 비공식이라 1.2 로 옮겨도 잃는 게 없다.
  'gemini-omni-flash-preview': 'gemini-omni-1.2-flash',
};

/** Current id for a possibly-retired one. Unknown ids pass through untouched. */
export function resolveModelId(id: string): string {
  return LEGACY_MODEL_IDS[id] || id;
}

/**
 * model id → the Project_Status column that must be true for the SELECTED billing project
 * before this model may be used. Absent = open to everyone, which is every other model.
 *
 * Adding a gated model is one line here: the client's isModelAllowed() and the server's
 * pre-send check both read this map, so neither can be updated without the other.
 */
export const MODEL_GRANTS: Record<string, 'allow25'> = {
  'dreamina-seedance-2-5-260628': 'allow25',
  // 2.6 은 여기 없다 — 일반 화질(720p · 1080p)은 누구나, 4K 만 아래 FOUR_K_GRANTS(allow4k25)로 막는다(사용자 결정 26.12.16). 2.6 Flash 도 누구나.
};

/**
 * model id → the tracker field that must be true for the SELECTED billing project before this model may render 4K.
 * Absent = 4K is open to everyone on that model (if the model has 4K at all).
 *
 * 26.11.1801~ (사용자 11/18 "2.0 4k 는 이제 그냥 풀고 2.5 4k 는 우리 시트에서 관리"): 시트 Project_Status F열이 4K 스위치다.
 * 12/17~ (GAS v78, 사용자 결정) F열 글자는 '4K 허용' — 2.6 4K 도 같은 스위치라 '2.5' 를 뺐다. GAS 는 '4K 허용' · 옛 글자 '4K 허용' 둘 다
 * allow4k25:true 로 읽는다(빈칸 · '-' 는 꺼짐, 기본 꺼짐). 이름 allow4k25 는 그대로 둔다(앱 · GAS · 시험이 다 이 이름을 읽는다).
 * 옛 필드 allow4k 는 GAS 가 늘 true 로 준다 — 업데이트 안 한 앱(≤26.11.1702)은 그 값으로 2.0 4K 를 막았으므로 그 앱들도 2.0 4K 가 풀린다.
 * 새 앱은 allow4k 를 읽지 않는다. 화면(allowedResolutions)과 서버(server.ts 생성 전 확인)가 이 표 하나를 읽는다.
 */
export const FOUR_K_GRANTS: Record<string, 'allow4k25'> = {
  'dreamina-seedance-2-5-260628': 'allow4k25',
  'dreamina-seedance-2-6-261215': 'allow4k25',   // 2.6 4K 도 F열 '4K 허용' 하나로(26.12.16 준비). 2.6 Flash 는 4K 가 없다.
};

/**
 * 모델 상징 id — 그 모델을 만든 곳을 한 단어로 부르는 이름.
 *
 * 저장되는 모든 이름이 여기서 나온다. 두 곳 다 같은 값을 쓴다:
 *   다운로드 파일  {brand}-{날짜}-{taskId}.{ext}
 *   NCP 객체 키     {brand}/{프로젝트}/{taskId}.{ext}
 * 그래서 받아둔 파일 이름만 보고 NCP 어디에 있는지 알 수 있고, 반대도 된다.
 *
 * ★ 왜 모델 id 접두어로 판정하나 — 같은 회사의 버전 업은 아무것도 안 해도 따라오게
 *   하려고. dreamina-seedance-3-0-… 이 들어와도 규칙이 이미 맞는다. 예전에는
 *   `provider === 'gemini' ? 'google' : 'seedance'` 같은 삼항이 코드 곳곳에 흩어져
 *   있어서, 세 번째 회사가 들어오면 그 삼항을 전부 찾아 고쳐야 했고 하나라도 놓치면
 *   조용히 남의 폴더에 쌓였다. 이제 새 회사는 아래 배열에 한 줄이면 된다.
 *
 * 규칙은 위에서부터 먼저 맞는 것을 쓴다. 더 좁은 규칙을 위에 둘 것.
 */
export const BRAND_RULES: ReadonlyArray<readonly [RegExp, string]> = [
  [/^dreamina-seedance-/i, 'seedance'],
  [/^gemini-/i,            'google'],
  // 알리바바 Model Studio(26.12.08~ HappyWan). 같은 회사의 HappyHorse · Wan 도 들어오면 같은 폴더로.
  [/^(happywan|happyhorse|wan\d)/i, 'alibaba'],
  // Sand AI(26.12.9~ MAGI-2 — 개인판 Atlas Cloud 길). 받은 파일 이름이 sandai-날짜-atlas-….mp4.
  [/^magi-/i, 'sandai'],
  // MiniMax(26.12.12~ H3 · H3 Highspeed). NCP 폴더 minimax/ · 받은 파일 minimax-날짜-id.mp4.
  [/^minimax-/i, 'minimax'],
  // Kling(26.12.15~ 3.0 · 3.0 Omni — 4.0 계열은 12/16 뺐다). NCP 폴더 kling/ · 받은 파일 kling-날짜-id.mp4.
  [/^kling-/i, 'kling'],
  // Black Forest Labs(26.12.25~ FLUX 3.1 Video · Fast). NCP 폴더 bfl/ · 받은 파일 bfl-날짜-id.mp4.
  [/^flux-/i, 'bfl'],
  // Meta(26.12.25~ Muse Video 2). NCP 폴더 meta/ · 받은 파일 meta-날짜-id.mp4.
  [/^muse-/i, 'meta'],
  // 새 회사는 여기 한 줄.
];

/**
 * 모르는 모델은 'unknown' 이다 — 기존 회사 폴더에 섞지 않는다.
 *
 * 예전에는 미등록 id 가 조용히 byteplus 로 떨어져서, 남의 브랜드 이름을 달고 남의
 * 폴더에 쌓였다. 오류도 경고도 없었다. 'unknown/' 으로 모이면 최소한 눈에 띈다.
 */
export function brandOf(modelId: string | undefined | null): string {
  const id = resolveModelId(String(modelId || ''));
  for (const [re, brand] of BRAND_RULES) if (re.test(id)) return brand;
  return 'unknown';
}
