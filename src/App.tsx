import { useEffect, useRef, useState } from 'react';
import { Sidebar } from './components/Sidebar';
import { Workspace } from './components/Workspace';
import { SettingsPanel } from './components/SettingsPanel';
import { useAppStore, billingKeyOf, reconcileBillingSelection } from './store';
import { KL_PERSONAL_OPEN } from './lib/kling';
import { visibleProjectIds } from './lib/split';
import { PERSONAL } from './lib/edition';
import { PersonalKeysDialog, PersonalKeyBanner } from './components/PersonalKeys';
import { usePersonalKeyStatus } from './lib/personal-keys';
import { TaskFinder } from './components/TaskFinder';
import { startMiniFeed } from './lib/mini-feed';
import { kickBpPoll, bpScope } from './lib/bp-assets';
import { primeVideos, startEvictWatch } from './lib/bp-certify';

export default function App() {
  const { projects, createProject, currentProjectId, _hasHydrated } = useAppStore();
  const persistTrouble = useAppStore((s) => s.persistTrouble);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  // Non-blocking notice when a selected project is auto-cleared on 종료 (a native alert()
  // here would de-activate the window and drop the prompt caret mid-typing).
  const [projectEndedNote, setProjectEndedNote] = useState<string | null>(null);
  // 이 PC 의 사용량이 어느 팀에도 안 잡히는 상태. 서버가 SEEDANCE_API_KEY 의 해시로
  // 팀을 찾지 못하면(팀 bat 미실행, 새로 발급된 키 등) UNKNOWN 으로 집계된다.
  // 키가 없는 경우는 서버가 아예 안 뜨므로(startServer 의 게이트) 여기 오는 경우는
  // '키는 있는데 어느 팀 것인지 모른다' 하나뿐이다.
  const [teamWarn, setTeamWarn] = useState<string | null>(null);

  useEffect(() => {
    if (_hasHydrated && projects.length === 0) createProject();
  }, [_hasHydrated, projects.length, createProject]);
  // 미니 창에 지금 상태를 보낸다(electron/mini.cjs) — 불러오기가 끝난 뒤부터.
  useEffect(() => (_hasHydrated ? startMiniFeed() : undefined), [_hasHydrated]);
  // BytePlus 에셋 등록이 끝나지 않은 채 앱을 껐으면(처리 중 · 한도로 대기) 켠 뒤 이어서 상태를 본다(26.11.2301~, lib/bp-assets.ts).
  // 등록한 적 없는 PC 는 게이트웨이를 부르지 않는다.
  const elementsHydrated = useAppStore(s => s._elementsHydrated);
  // '인증 완료' 사진이 있는 PC 는 프로젝트 이름을 켤 때 한 번 미리 물어 둔다 — 켜고 첫 보내기가 3초 안에 답을 못 받아 사진(얼굴 차단)으로
  // 나가지 않게. 등록한 적 없는 PC 는 아무것도 안 부른다.
  useEffect(() => {
    if (!elementsHydrated || PERSONAL) return;
    const all = useAppStore.getState().elementAssets.flatMap(a => a.images.flatMap(im => Object.values(im.bpAssets || {})));
    if (all.some(e => e.status === 'processing' || e.status === 'retry')) kickBpPoll(5000);
    else if (all.some(e => e.status === 'active')) void bpScope();
    void primeVideos();   // 인증한 영상의 기억이 있는 PC 만(26.11.25~) — 위와 같은 호출을 함께 쓴다
  }, [elementsHydrated]);
  // 보관함 정리로 지워진 에셋 알아차리기(26.11.24~, lib/bp-certify checkEvicted) — 켤 때 한 번 · 1시간마다(26.11.25~). 등록한 적 없는 PC 는 묻지 않는다.
  useEffect(() => (elementsHydrated ? startEvictWatch() : undefined), [elementsHydrated]);
  // 켤 때 한 번 알릴 말(공동 코드로 옮기며 코드를 비웠을 때, 26.10.2004) — 종료 안내와 같은 띠로.
  useEffect(() => {
    if (!_hasHydrated) return;
    const note = useAppStore.getState().billingNote;
    if (note) { setProjectEndedNote(note); useAppStore.getState().setBillingNote(null); }
  }, [_hasHydrated]);

  // The sidebar badges projects that finished something you haven't looked at. The open
  // project is by definition looked at, so clear it — both when you switch in, and again
  // when a clip finishes while you are sitting in it.
  // Keyed on the newest completion time (not a count): a deletion could lower a count and
  // wrongly re-badge, and re-running with an unchanged timestamp costs nothing because
  // markProjectSeen no-ops when there is nothing newer to record.
  // 나눠 보는 중(26.10.2001~)이면 두 칸 다 '보고 있는' 프로젝트다. 문자열로 묶어 둔다 — 셀렉터가 배열을 새로
  // 만들어 돌려주면 값이 같아도 매번 다시 그린다.
  const openProjectNewestDone = useAppStore((s) => visibleProjectIds(s).map((id) => {
    const p = s.projects.find((x) => x.id === id);
    if (!p) return 0;
    let newest = 0;
    for (const m of p.messages) {
      if (m.status !== 'succeeded') continue;
      const t = m.endTime || m.timestamp;
      if (t > newest) newest = t;
    }
    return newest;
  }).join(','));
  const shownProjects = useAppStore((s) => visibleProjectIds(s).join(','));
  useEffect(() => {
    if (!_hasHydrated) return;
    for (const id of visibleProjectIds(useAppStore.getState())) useAppStore.getState().markProjectSeen(id);
  }, [_hasHydrated, shownProjects, openProjectNewestDone]);


  // Tell the server which reference originals the history still points at, so its 30-day
  // pruner stops deleting them. Once per launch, after hydration — the id set only grows
  // during a session, and anything added now is fresh by definition, so the next launch
  // covers it.
  // Why this is needed at all: viewing an old message reads the thumbnail stored ON the
  // message, never media-cache, so "last used" was measuring the wrong thing entirely.
  // Fire-and-forget: this is a maintenance nicety, and a failure must never surface.
  useEffect(() => {
    if (!_hasHydrated) return;
    const ids = new Set<string>();
    for (const p of useAppStore.getState().projects) {
      for (const a of p.assets || []) if (a.cacheId) ids.add(a.cacheId);
      for (const m of p.messages) for (const a of m.usedAssets || []) if (a.cacheId) ids.add(a.cacheId);
    }
    if (!ids.size) return;
    fetch('/api/cache/keep', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids: [...ids] }),
    }).catch(() => { /* 캐시 수명 연장 실패는 조용히 넘어간다 */ });
  }, [_hasHydrated]);

  // 팀 판별 결과를 한 번 확인한다. 실패는 조용히 넘어간다 — 확인 자체가 안 되는 것을
  // 팀을 모른다고 단정하면, 서버가 잠깐 늦게 뜬 것만으로 거짓 경고가 뜬다.
  // 개인판(26.12.801~): HappyWan 은 '내 키' 에 본인 키를 넣었을 때 보인다 — 키 창에서 저장 · 지우기를 하면 상태가 바로 바뀐다.
  const personalKeys = usePersonalKeyStatus();
  useEffect(() => {
    if (PERSONAL && personalKeys && !personalKeys.pending) {
      useAppStore.getState().setHappywanOn(!!personalKeys.happywan?.set);
      // MiniMax(26.12.12~)도 내 키 상태로 보인다(원천 길에서만 본다 — Atlas 길은 Atlas 키 하나로 보낸다).
      useAppStore.getState().setMinimaxOn(!!personalKeys.minimax?.set);
      // 시댄스(BytePlus)도 내 키가 있어야 보인다(12/20 — store providerKeyOn).
      useAppStore.getState().setByteplusOn(!!personalKeys.byteplus?.set);
      // Kling(26.12.15~)도 같은 규칙.
      useAppStore.getState().setKlingOn(!!personalKeys.kling?.set);
      // FLUX(26.12.25~)도 같은 규칙.
      useAppStore.getState().setBflOn(!!personalKeys.bfl?.set);
      // Muse Video 2(Meta, 26.12.25~)도 같은 규칙.
      useAppStore.getState().setMetaOn(!!personalKeys.meta?.set);
      // 출시 예정 잠금(26.12.17~) — 개인판은 앱 판으로만 연다(게이트웨이가 없다).
      useAppStore.getState().setKlingOpen(KL_PERSONAL_OPEN);
      // 보내는 길 · Atlas 키(26.12.9~) — 서버 '내 키' 파일이 원본이다. 옛 서버(키 없음)는 원천 길.
      useAppStore.getState().setPersonalRoute(personalKeys.route === 'atlas' ? 'atlas' : 'direct', !!personalKeys.atlas?.set);
    }
  }, [personalKeys]);
  useEffect(() => {
    if (!_hasHydrated || PERSONAL) return;   // 개인판엔 팀이 없다
    let first = true;
    const check = () => fetch('/api/team')
      .then(r => r.ok ? r.json() : null)
      .then(j => {
        if (first && j && j.known === false) setTeamWarn('이 PC 의 API 키가 등록된 팀 목록에 없습니다.');
        if (j) first = false;
        // HappyWan 키가 이 팀에 있나 — 있을 때만 모델 목록에 보인다(store isModelAllowed). 확인이 실패하면 지난 값 그대로.
        // 5분마다 다시 본다: 보관본으로 켠 뒤 게이트웨이 새 묶음이 늦게 와도(키를 새로 넣었거나 뺐을 때) 끄고 켜지 않고 따라간다.
        if (j) useAppStore.getState().setHappywanOn(j.happywan === true);
        // MiniMax(26.12.12~) — 같은 규칙(게이트웨이 묶음에 키가 오면 보인다). 옛 서버(칸 없음)는 숨긴다.
        if (j) useAppStore.getState().setMinimaxOn(j.minimax === true);
        // Kling(26.12.15~) — 같은 규칙.
        if (j) useAppStore.getState().setKlingOn(j.kling === true);
        // 출시 예정 잠금(26.12.17~) — 게이트웨이 값 SEEDANCE_KLING_OPEN=1 이 오면 풀린다. 옛 서버(칸 없음)는 닫힘.
        if (j) useAppStore.getState().setKlingOpen(j.klingOpen === true);
        // FLUX(26.12.25~) — 같은 규칙.
        if (j) useAppStore.getState().setBflOn(j.bfl === true);
        // Muse Video 2(Meta, 26.12.25~) — 같은 규칙.
        if (j) useAppStore.getState().setMetaOn(j.meta === true);
      })
      .catch(() => { /* 확인 실패는 경고하지 않는다 */ });
    void check();
    // 켠 직후 두 번 더 — 앱은 보관해 둔 묶음으로 먼저 켜고 새 묶음은 뒤에서 받는다(게이트웨이 왕복 ≈0.5초, 12/8 실측). 업데이트 뒤 첫 실행은
    // 보관본에 HappyWan 키가 없어서, 첫 확인이 새 묶음보다 빠르면 5분 뒤에야 모델이 보였다. 이 PC 서버에 묻는 것이라 비용은 없다.
    const early = [10_000, 30_000].map((ms) => setTimeout(check, ms));
    const t = setInterval(check, 5 * 60_000);
    return () => { early.forEach(clearTimeout); clearInterval(t); };
  }, [_hasHydrated]);

  // Ask the browser not to throw our storage away. Without this an origin's IndexedDB is
  // "best effort": browsers evict it under disk pressure, and Safari clears script-written
  // storage for sites it hasn't seen in a while. On Windows that only costs a re-read from
  // the backup file; in the browser build the projects live here, so it matters more.
  // Granting is the browser's call, not ours — this is a request, and the file mirror
  // (store.ts) is what actually guarantees the data survives. Belt and braces.
  useEffect(() => {
    if (!navigator.storage?.persist) return;
    navigator.storage.persisted?.().then(already => {
      if (already) return;
      navigator.storage.persist().then(granted =>
        console.log(`[Storage] persistent storage ${granted ? 'granted' : 'refused'}`));
    }).catch(() => { /* 지원 안 하면 그냥 넘어간다 */ });
  }, []);

  // Single interval polls ALL active tasks every 10 seconds — no setTimeout chains
  useEffect(() => {
    if (!_hasHydrated) return;
    const poll = () => {
      const state = useAppStore.getState();
      // Collect active tasks first, skip if none
      const active: { pid: string; mid: string; tid: string }[] = [];
      for (const p of state.projects) {
        for (const m of p.messages) {
          if ((m.status === 'running' || m.status === 'queued') && m.taskId) {
            active.push({ pid: p.id, mid: m.id, tid: m.taskId });
          }
        }
      }
      if (active.length === 0) return; // nothing to poll
      active.forEach(t => state.pollTask(t.pid, t.mid, t.tid));
    };
    poll();
    const interval = setInterval(poll, 10000);
    return () => clearInterval(interval);
  }, [_hasHydrated]);

  // Billing-project list sync: pull active projects from the tracker every 60s (near
  // real-time so an ended 종료 project is detected + auto-cleared within a minute).
  // Also auto-clears a selection whose project was ended (종료) — but ONLY when the
  // fetch genuinely succeeded (ok:true) and the project is absent, so a network
  // blip / offline never wipes a valid in-session selection.
  useEffect(() => {
    // 개인판은 시트를 쓰지 않는다 — 코드는 개인 한 줄로 고정(store.ts · edition.ts).
    if (!_hasHydrated || PERSONAL) return;
    // ★ Three things this loop has to survive, all measured against the real tracker
    // on 2026-08-05: a cold Apps Script /exec takes 127s and answers 404; warm it is 2s.
    //   1) inFlight — the 60s interval used to fire regardless of whether the previous
    //      request was still open, so a 127s call meant overlapping requests piling onto
    //      the very service that was already struggling.
    //   2) AbortController — neither this fetch nor the server's had any timeout, so one
    //      cold call blocked the list for over two minutes. The BytePlus poll has had an
    //      8s hard timeout for exactly this reason; this path was simply missed.
    //   3) backoff — on failure, retry in 3s → 8s → 20s instead of waiting the full 60s.
    //      Once a fetch lands we settle back to the plain 60s cadence.
    let inFlight = false;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let failures = 0;
    const RETRY_BACKOFF_MS = [3000, 8000, 20000, 40000];
    let cancelled = false;

    const scheduleRetry = () => {
      if (cancelled || retryTimer) return;
      const wait = RETRY_BACKOFF_MS[Math.min(failures - 1, RETRY_BACKOFF_MS.length - 1)];
      retryTimer = setTimeout(() => { retryTimer = null; void loadProjects(); }, wait);
    };

    const loadProjects = async () => {
      if (cancelled || inFlight) return;
      inFlight = true;
      const ac = new AbortController();
      const t = setTimeout(() => ac.abort(), 30000);
      try {
        const r = await fetch('/api/projects', { signal: ac.signal });
        const j = await r.json();
        if (!j || j.ok !== true || !Array.isArray(j.projects)) {
          // couldn't fetch → keep list + selection untouched, but SAY so. The persisted
          // list from the last good run is still on screen, so this is informational.
          useAppStore.getState().setTrackerReachable(false);
          failures++;
          scheduleRetry();
          return;
        }
        // Landed — drop back to the plain 60s cadence and cancel any backoff still armed.
        failures = 0;
        if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
        useAppStore.getState().setTrackerReachable(true);
        const active = j.projects
          .filter((p: any) => p && p.status === '진행')
          // allow4k comes from Project_Status column F ("4K 허용"), allow25 from column G
          // ("2.5 허용") — both axes independent of 진행/종료, so a project can be active
          // with neither. Strict === true keeps them fail-closed for older trackers that
          // don't send the fields at all.
          // id = PM 프로그램(POS)의 영구 프로젝트 ID. 없는 항목(트래커 전용 프로젝트)은 '' 이고
          // 이름으로 된 key 를 쓴다(billingKeyOf). project_id 는 같은 값의 옛 필드라 id 가 없을 때만 본다.
          .map((p: any) => {
            const id = String(p.id ?? p.project_id ?? '').trim();
            const project = String(p.project);
            // allow4k25 = F열 '4K 허용'(26.11.1801~, GAS 가 정확 일치일 때만 true — 기본 꺼짐). 옛 GAS 는 이 필드가 없어 false(fail-closed).
            return { key: billingKeyOf({ id, project }), id, project, status: String(p.status), allow4k: p.allow4k === true, allow25: p.allow25 === true, allow4k25: p.allow4k25 === true };
          });
        // Skip the store write (re-renders subscribers + re-serializes the persisted
        // blob) when the active list is unchanged — this runs every 60s.
        // ★ EVERY field MUST be in this comparison. Without it a pure permission flip (or an
        // id newly attached to a project) leaves the list "unchanged", the write is skipped,
        // and the change never reaches the UI — the feature would silently never work. That
        // is the whole bug this guard exists for, so any new field added to the map above
        // belongs here too.
        const prev = useAppStore.getState().billingProjects;
        const changed = prev.length !== active.length ||
          active.some((p: any, i: number) => p.key !== prev[i]?.key
            || p.id !== prev[i]?.id
            || p.project !== prev[i]?.project
            || p.status !== prev[i]?.status
            || p.allow4k !== prev[i]?.allow4k
            || p.allow25 !== prev[i]?.allow25
            || p.allow4k25 !== prev[i]?.allow4k25);
        if (changed) useAppStore.getState().setBillingProjects(active);
        // 선택은 이름이 아니라 key 로 유지한다. 이름만 바뀐 프로젝트는 선택된 채로 남고(알림만),
        // 목록에서 정말 사라졌을 때(종료)만 풀린다. 규칙은 store.ts / reconcileBillingSelection.
        // 코드는 앱 전체에 하나(공동 코드, 26.10.2004~ — 2001~2003 은 프로젝트마다). 종료되면 비우고 알린다 — 다시 골라야
        // 보낸다(사용자 결정 2026-10-20 "지우고 다시 고르게"). 보내는 중이었으면 요청 직전 확인이 막는다(recheckBeforePost).
        // ★ 받은 목록이 비었으면 아무것도 풀지 않는다. 코드가 저장되므로(예전엔 세션 전용) 트래커가 잠깐 빈 목록을
        //   주면 코드가 풀려 다시 골라야 했다. 진짜로 다 종료됐으면 보낼 때 서버가 막는다.
        if (active.length > 0) {
          const selKey = useAppStore.getState().billingProjectKey;
          const { key, note } = reconcileBillingSelection(prev, active, selKey);
          if (key !== selKey) useAppStore.getState().setBillingProjectKey(key);
          if (note) setProjectEndedNote(note);
        }
      } catch {
        // network / abort / parse fail → keep current selection + list, retry sooner
        useAppStore.getState().setTrackerReachable(false);
        failures++;
        scheduleRetry();
      } finally {
        clearTimeout(t);
        inFlight = false;
      }
    };
    void loadProjects();
    const id = setInterval(loadProjects, 60000); // 60s — near real-time 종료 detection
    // Event-driven top-ups so a 4K grant/revoke feels immediate without shortening the
    // interval. Tightening the poll would triple GAS traffic AND triple the cost of the
    // store write, which re-renders every message card (no selectors / no memo yet).
    // Refetch when the user comes back to the window, or deliberately asks for it
    // (project dropdown opened / resolution dropdown opened — see SettingsPanel).
    const onFocus = () => loadProjects();
    window.addEventListener('focus', onFocus);
    window.addEventListener('seedance:refresh-projects', onFocus);
    return () => {
      cancelled = true;
      if (retryTimer) clearTimeout(retryTimer);
      clearInterval(id);
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('seedance:refresh-projects', onFocus);
    };
  }, [_hasHydrated]);

  if (!_hasHydrated || !currentProjectId) {
    return (
      <div className="flex h-screen w-full bg-[#000000] text-white items-center justify-center font-sans">
        <div className="animate-pulse flex flex-col items-center gap-4">
          <div className="w-8 h-8 border-4 border-blue-500 border-t-transparent rounded-full animate-spin"></div>
          <p className="text-gray-400">Initializing workspace...</p>
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-screen w-full bg-[#000000] text-gray-900 overflow-hidden font-sans relative">
      <Sidebar collapsed={sidebarCollapsed} onToggle={() => setSidebarCollapsed(!sidebarCollapsed)} />
      <Workspace />
      <SettingsPanel />
      <TaskFinder />
      {projectEndedNote && (
        <div className="fixed top-4 left-1/2 -translate-x-1/2 z-[80] w-[min(92%,30rem)] flex items-start gap-2.5 bg-amber-50 border border-amber-300 text-amber-900 rounded-xl shadow-lg px-3.5 py-2.5">
          <span className="text-[13px] leading-snug flex-1 whitespace-pre-line">{projectEndedNote}</span>
          <button onClick={() => setProjectEndedNote(null)} className="shrink-0 text-amber-500 hover:text-amber-800 text-sm font-bold leading-none mt-0.5">✕</button>
        </div>
      )}
      {/* 닫기 버튼이 없다. 이 경고는 '알림' 이 아니라 잘못된 상태의 표시라서,
          치우면 그 상태가 그대로 남은 채 보이지만 않게 된다. bat 을 돌리고 앱을
          다시 켜면 사라진다. */}
      {teamWarn && (
        <div className="fixed top-4 left-1/2 -translate-x-1/2 z-[90] w-[min(92%,34rem)] flex items-start gap-2.5 bg-red-50 border border-red-300 text-red-900 rounded-xl shadow-lg px-3.5 py-2.5">
          <span className="text-[13px] leading-snug flex-1">
            <b>사용량이 어느 팀에도 집계되지 않습니다.</b><br />
            {teamWarn} 팀 bat 파일을 실행한 뒤, 트레이 아이콘까지 완전히 종료하고 앱을 다시 켜주세요.
          </span>
        </div>
      )}
      {/* 작업 기록을 읽지 못해 이번 실행에서 저장을 멈췄다(store.ts '못 읽음' 주석). 닫기 버튼이 없다 —
          이 상태로 작업하면 저장되지 않으니, 보이는 동안은 계속 보여야 한다. */}
      {PERSONAL && <PersonalKeyBanner />}
      {PERSONAL && <PersonalKeysDialog />}
      {persistTrouble && (
        <div className="fixed top-4 left-1/2 -translate-x-1/2 z-[95] w-[min(92%,36rem)] flex items-start gap-2.5 bg-red-50 border border-red-300 text-red-900 rounded-xl shadow-lg px-3.5 py-2.5">
          <span className="text-[13px] leading-snug flex-1">
            <b>작업 기록을 지키려고 저장을 멈췄습니다.</b><br />
            {persistTrouble}
          </span>
        </div>
      )}
      <div className="fixed bottom-1 right-2 text-[10px] text-gray-400 font-mono pointer-events-none select-none z-[999]">
        v{__APP_VERSION__}{PERSONAL ? ' · 개인판' : ''}
      </div>
    </div>
  );
}
