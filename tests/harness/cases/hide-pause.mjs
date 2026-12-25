// 창을 접으면(최소화 · 트레이) 영상이 멈춘다(26.12.25, 사용자 "접어도 재생됐던 영상이 계속 틀어지던데") — 시험 앱 · 가짜 BytePlus. 과금 없음.
// 접는 순간 돌던 것만 멈추면 모자란다: 접기 단추로 가며 커서가 지나간 카드가 접힌 뒤에 다 받아져 돌기 시작했고(2 · 3),
// 장면 캡처가 끝나며 다시 틀었다(4). 펴도 저절로 돌지 않고, 커서를 다시 대면 멈춘 곳부터 돈다(재생 규칙 — ChatArea).
import P from '../lib/ports.mjs';
import { connect } from '../lib/cdp.mjs';
import { ok, done } from '../lib/t.mjs';
const API = P.API, FAKE = P.FAKE, HOOK = P.HOOK;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const waitFor = async (fn, pred, ms = 30000, step = 200) => { let v; for (let t = 0; t < ms; t += step) { v = await fn().catch(() => undefined); if (pred(v)) return v; await sleep(step); } return v; };
const hook = async (p) => (await fetch(HOOK + p)).json();

for (let i = 0; i < 300; i++) { try { if ((await hook('/state')).tray) break; } catch {} await sleep(500); }
await hook('/show'); await hook('/no-mouse');   // 창이 보이는 시험이라 사람의 커서가 지나가면 그 카드가 돈다
const main = await connect(P.CDP, (t) => t.url.includes(P.APP_HOST) && !t.url.includes('mini'));
const booted = () => waitFor(() => main.ev(`!!document.querySelector('[data-mini-toggle]')`), Boolean, 120000, 500);
await booted();
const S = (code) => main.ev(`(async () => { const M = window.__M || (window.__M = await import('/src/store.ts')); const R = window.__R || (window.__R = await import('/src/lib/send-request.ts')); const S = M.useAppStore; ${code} })()`);
let manual = '';
for (let i = 0; i < 120 && !manual; i++) { try { const r = await fetch(API + '/api/agent/manual'); if (r.ok) manual = (await r.json()).version || ''; } catch {} if (!manual) await sleep(1000); }
await waitFor(() => S(`return S.getState().billingProjects.length > 0;`), Boolean, 60000, 1000);
await S(`S.getState().setBillingProjectKey('EVK'); return 1;`);
await fetch(FAKE + '/__set', { method: 'POST', body: JSON.stringify({ delayMs: 300 }) });
const made = await (await fetch(API + '/api/agent/commands', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ manual, command: 'project.create', args: { name: 'HIDE ' + Date.now() % 100000, open: true }, wait: 30 }) })).json();
const pid = made?.result?.id;
ok('프로젝트', !!pid);
await S(`S.getState().updateProjectSettings(${JSON.stringify(pid)}, { model: 'dreamina-seedance-2-0-260128', mode: 'text_to_video', ratio: '16:9', resolution: '480p', duration: 5, output_count: 1, draft: false }); return 1;`);
for (const tag of ['HP-A', 'HP-B']) await S(`const p = S.getState().projects.find(x => x.id === ${JSON.stringify(pid)}); await R.sendRequest({ projectId: p.id, promptHtml: ${JSON.stringify(tag + ' 천천히 움직인다')}, settings: p.settings, assets: [] }, { warn() {} }); return 1;`);
const cards = () => S(`const p = S.getState().projects.find(x => x.id === ${JSON.stringify(pid)}); return JSON.stringify(p.messages.filter(m => m.role === 'system').map(m => ({ id: m.id, st: m.status, t: (m.promptText || '').slice(0, 4) })));`).then(JSON.parse);
const cs = await waitFor(cards, (c) => c?.length === 2 && c.every((x) => x.st === 'succeeded'), 90000, 500);
ok('완성 카드 둘', cs?.length === 2 && cs.every((x) => x.st === 'succeeded'), cs);
const A = cs.find((x) => x.t === 'HP-A')?.id, B = cs.find((x) => x.t === 'HP-B')?.id;
await sleep(2500);   // 기록이 써지게

// 화면을 새로 연다 — 미리 받아 둔 영상(blobCache)이 없는 상태(어제 만든 카드를 보는 것과 같다). 받기를 붙잡았다 놓는 문(__gate)을 단다.
const fresh = async (hold = false) => {
  await hook('/show');
  await main.ev(`window.__old = 1; setTimeout(() => location.reload(), 50); 1`);
  await waitFor(() => main.ev(`!window.__old && !!document.querySelector('[data-mini-toggle]')`), Boolean, 120000, 500);
  await main.ev(`(() => { const f = window.fetch.bind(window); window.__gate = null; window.__held = 0;
    window.fetch = async (u, o) => { const s = String(u?.url || u); if (window.__gate && /\\/v\\/|\\/api\\/media\\/[^/?]+(\\/preview)?(\\?|$)/.test(s) && (o?.method || 'GET') === 'GET') { window.__held++; await window.__gate.p; } return f(u, o); };
    navigator.clipboard.write = async () => {};   // 4번 — 사람의 클립보드를 시험 그림으로 덮지 않는다
    window.__hold = () => { let r; const p = new Promise((x) => { r = x; }); window.__gate = { p, r }; };
    window.__free = () => { const g = window.__gate; window.__gate = null; g?.r(); }; })(); 1`);
  if (hold) await main.ev(`window.__hold(); 1`);
  await main.ev(`(() => { window.__log = []; const n = (e) => (e.target.closest?.('[id^="msg-"]')?.id || '').slice(4, 8); for (const t of ['play', 'pause', 'seedance:hidden']) window.addEventListener(t, (e) => window.__log.push([Math.round(performance.now()), t, e.target === window ? '' : n(e)]), true); window.addEventListener('mousemove', (e) => { const k = n(e); window.__log.push([Math.round(performance.now()), 'move', k, e.movementX, e.movementY, e.clientX, e.clientY]); }, true); })(); 1`);
  await S(`S.getState().setCurrentProjectId(null); return 1;`); await sleep(200);
  await S(`S.getState().setCurrentProjectId(${JSON.stringify(pid)}); return 1;`);
  await waitFor(() => main.ev(`!!document.getElementById('msg-${A}') && !!document.getElementById('msg-${B}')`), Boolean);
  await sleep(1200);
};
const box = (id) => main.ev(`(() => { const p = document.getElementById('msg-${id}').querySelector('.group\\\\/vp'); p.scrollIntoView({ block: 'center', behavior: 'instant' }); const r = p.getBoundingClientRect(); return JSON.stringify({ x: r.x + r.width / 2, y: r.y + r.height / 2 }); })()`).then(JSON.parse);
const hover = async (id) => { const b = await box(id); await sleep(150); for (const d of [40, 20, 0]) { await main.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: b.x - d, y: b.y - d }); await sleep(40); } };
// 붙어 있는 영상 모두 — 도는 것이 하나라도 있으면 안 되는 자리에서 쓴다
const vids = () => main.ev(`JSON.stringify([...document.querySelectorAll('video')].map(v => ({ id: (v.closest('[id^="msg-"]')?.id || '').slice(4), on: !v.paused, t: +v.currentTime.toFixed(2), rs: v.readyState })))`).then(JSON.parse);
const one = async (id) => (await vids()).find((v) => v.id === id);
const playing = async () => (await vids()).filter((v) => v.on).length;
const plays = (id) => waitFor(() => one(id), (v) => v?.on && v.t > 0, 8000);
const why = async (id) => ({ vids: await vids(), log: (await main.ev(`JSON.stringify((window.__log || []).slice(-30))`).then(JSON.parse)), st: await hook('/state').then((s) => ({ min: s.mainMin, main: s.main })) });
// 접힌 동안 ms 를 지켜보며 한 번이라도 돈 순간을 센다
const watchOff = async (ms) => { let on = 0; for (const t0 = Date.now(); Date.now() - t0 < ms;) { if (await playing()) on++; await sleep(100); } return on; };

for (const [no, how, back] of [['1', '/minimize', '최소화'], ['1b', '/close', '트레이로 숨김']]) {
  await fresh(); await hover(A);
  const p1 = await plays(A);
  await hook(how); await sleep(500);
  const st = await hook('/state'), on = await watchOff(1500), v = await one(A);
  ok(`${no} 돌던 영상 — ${back}하면 멈춤`, !!p1?.on && (st.mainMin || !st.main) && on === 0, { p1, st: { min: st.mainMin, main: st.main }, on, v });
  await hook('/show'); await sleep(800);
  const v2 = await one(A);
  ok(`${no} 펴도 저절로 돌지 않고 그 장면 그대로`, v2 && !v2.on && Math.abs(v2.t - v.t) < 0.05, { v, v2 });
  await hover(B); await hover(A);
  ok(`${no} 커서를 다시 대면 돈다`, !!(await plays(A))?.on);
}
for (const [no, how, back] of [['2', '/minimize', '최소화'], ['3', '/close', '트레이로 숨김']]) {
  await fresh(true); await hover(B);
  const held = await waitFor(() => main.ev(`window.__held`), (n) => n > 0, 10000);
  await hook(how); await sleep(400);
  await main.ev(`window.__free(); 1`);
  const on = await watchOff(3500), v = await one(B);
  ok(`${no} 받는 중이던 영상 — ${back}한 뒤 다 받아져도 돌지 않음`, held > 0 && v?.rs >= 2 && on === 0, { held, on, v });
  await hook('/show'); await sleep(600);
  ok(`${no} 펴도 저절로 돌지 않음`, (await playing()) === 0);
  // 커서는 그 카드 위에 그대로 있었다 — 떠났다 오지 않고 움직이기만 해도 돈다(첫 움직임은 5번 규칙으로 버려진다)
  const at = await box(B);
  for (const d of [30, 15, 0]) { await main.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at.x + d, y: at.y + d }); await sleep(40); }
  const p0 = await plays(B);
  ok(`${no} 카드 위에 있던 커서를 움직이면 돈다`, !!p0?.on, p0?.on ? undefined : await why(B));
  await hover(A); await hover(B);
  const p2 = await plays(B);
  ok(`${no} 커서를 다시 대면 돈다`, !!p2?.on, p2?.on ? undefined : await why(B));
}
// 5. 펴는 순간 윈도우가 알리는 커서 자리(움직임 한 번) — 커서를 댄 것이 아니다. 진짜로 움직이면 돈다.
await fresh(); const at = await box(A); await hover(A); await plays(A);
await main.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 5, y: 5 });
await hook('/minimize'); await sleep(400); await hook('/show'); await sleep(600);
await main.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at.x, y: at.y });
const on5 = await watchOff(1200);
await main.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at.x + 6, y: at.y + 4 });
ok('5 펴는 순간의 커서 자리로는 돌지 않고, 움직이면 돈다', on5 === 0 && !!(await plays(A))?.on, { on5, ...(on5 ? await why(A) : {}) });
// 4. 장면 캡처(잠깐 멈췄다 0.5초 뒤 이어 돈다) 도중에 접음
await fresh(); await hover(A); await plays(A);
const cap = await main.ev(`(() => { const b = document.getElementById('msg-${A}').querySelector('[aria-label*="클립보드에 복사"]'); if (!b) return 0; b.click(); return 1; })()`);
await hook('/minimize');
const on4 = await watchOff(3000);
await hook('/show'); await sleep(500);
ok('4 장면 캡처 도중에 접음 — 캡처가 끝나도 돌지 않음', cap === 1 && on4 <= 1, { cap, on4, v: await one(A) });
await done();
