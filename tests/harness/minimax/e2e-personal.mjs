// 개인판 MiniMax(26.12.12~) — 진짜 앱(개인판, 개발 실행) + 가짜 MiniMax(문서 규칙을 어기면 400 · fakes/minimax-rules.mjs). 과금 없음.
//   '내 키' 의 MiniMax 키(틀림 · 맞음) · 키 없으면 두 줄이 숨음 · 원천 길로 보내기 → 끝 → 받기(죽은 주소도 새로 받아서) · 같은 순간 Enter 두 번 = 1건 ·
//   Atlas 길이면 MiniMax 직통으로는 안 나감 — 서버가 만들기를 409 route_mismatch 로 막음(조회는 됨) · 쉬는 키 · 키를 지우면 숨음.
//   (26.12.1402~ Atlas 길에서도 두 줄이 보이고 Atlas 키로 나간다 — 그쪽은 tests/harness/atlas/e2e.mjs 3-25. 여기는 Atlas 키가 없어 이유만 말하고 멈춘다.)
// 실행: node tests/harness/minimax/e2e-personal.mjs   (HARNESS_SLOT 기본 10 — 포트 4200~4203 · CDP 9630). verify.mjs 의 units(mm-personal)가 부른다.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { connect, sleep } from '../lib/cdp.mjs';
import { ok, done } from '../lib/t.mjs';
import { makeFixtures, FIX } from '../lib/fixtures.mjs';
import { portsOf } from '../lib/ports.mjs';
import { REPO, HARNESS } from '../lib/app.mjs';

const P = portsOf(Number(process.env.HARNESS_SLOT || 10));
const at = (n) => `http://127.0.0.1:${n}`;
const API = at(P.app), FAKE = at(P.fake);
makeFixtures();
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'fw-mm-'));
const LOG = path.join(ROOT, 'logs'); fs.mkdirSync(LOG, { recursive: true });
const procs = [];
const launch = (name, exe, args, env) => {
  const out = fs.openSync(path.join(LOG, `${name}.log`), 'w');
  const c = spawn(exe, args, { cwd: REPO, env, stdio: ['ignore', out, out], windowsHide: true });
  c.on('error', () => {}); procs.push(c); return c;
};
// 끝낼 때: 우리가 켠 것(나무째)만. 앱이 먼저 죽어 서버가 남으면 그 포트를 쥔 node 중 명령줄에 server.ts 가 있는 것만(atlas/e2e.mjs 와 같다).
async function stopAll() {
  for (const c of procs.reverse()) { try { execFileSync('taskkill', ['/T', '/F', '/PID', String(c.pid)], { stdio: 'ignore' }); } catch { /* 이미 끝남 */ } }
  await sleep(800);
  try {
    const out = execFileSync('powershell', ['-NoProfile', '-Command', `Get-NetTCPConnection -LocalPort ${P.app} -State Listen -ErrorAction SilentlyContinue | ForEach-Object { $p = Get-CimInstance Win32_Process -Filter "ProcessId=$($_.OwningProcess)"; if ($p.CommandLine -match 'server.ts') { $p.ProcessId } }`], { encoding: 'utf8' });
    for (const pid of out.split(/\s+/).filter(Boolean)) { try { execFileSync('taskkill', ['/F', '/PID', pid], { stdio: 'ignore' }); } catch { /* */ } }
  } catch { /* 없음 */ }
}
process.on('exit', () => { for (const c of procs) { try { c.kill(); } catch { /* */ } } });

launch('fake', process.execPath, [path.join(HARNESS, 'fakes', 'byteplus.mjs')], { ...process.env, FAKE_PORT: String(P.fake), FAKE_CLIPS: path.join(FIX, 'clips') });
const bin = path.join(ROOT, 'bin'); fs.mkdirSync(bin, { recursive: true });
// ★ 경로를 파일에 적지 않는다 — cmd 는 .cmd 를 OEM 코드 페이지로 읽어 한글 경로가 깨진다. 환경변수 %REPO% 로 넘긴다(lib/app.mjs 와 같음).
fs.writeFileSync(path.join(bin, 'npx.cmd'), ['@"%FW_NODE%" "%REPO%', 'node_modules', 'tsx', 'dist', 'cli.mjs" %2 %3 %4'].join(String.fromCharCode(92)) + '\r\n');
const pathKey = Object.keys(process.env).find((k) => k.toLowerCase() === 'path') || 'Path';
const appEnv = { ...process.env, REPO, HARNESS_ROOT: ROOT, HARNESS_FAKE: FAKE, HARNESS_APP_PORT: String(P.app), HARNESS_HOOK_PORT: String(P.hook), HARNESS_CDP_PORT: String(P.cdp), DISABLE_HMR: 'true', FW_NODE: process.execPath, [pathKey]: `${bin}${path.delimiter}${process.env[pathKey] || ''}` };
delete appEnv.ELECTRON_RUN_AS_NODE;
launch('app', path.join(REPO, 'node_modules', 'electron', 'dist', 'electron.exe'), [path.join(HARNESS, 'fakes', 'app-personal.cjs')], appEnv);

const j = async (p, o) => { const r = await fetch(API + p, o); return { st: r.status, j: await r.json().catch(() => null) }; };
const post = (p, b) => j(p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) });
const fakeSet = (o) => fetch(FAKE + '/__set', { method: 'POST', body: JSON.stringify(o) });
const mm = async () => (await (await fetch(FAKE + '/__mm')).json());
const textOf = (p) => String(((p && p.content) || []).find((c) => c.type === 'text')?.text || '');
const reqs = async (tag) => (await mm()).seen.filter((x) => textOf(x).includes(tag));
const waitFor = async (fn, pred, ms = 60000, step = 500) => { let v; for (let t = 0; t < ms; t += step) { try { v = await fn(); if (pred(v)) return v; } catch { /* 아직 */ } await sleep(step); } return v; };

try {
  const st0 = await waitFor(() => j('/api/personal/status').then((r) => r.j), (s) => s && !s.pending, 150000, 1000);
  ok('0 개인판 서버가 뜸 · MiniMax 키 없음 · 길은 원천', st0 && st0.minimax && st0.minimax.set === false && st0.route === 'direct', st0 && { minimax: st0.minimax, route: st0.route });
  ok('0 /api/team minimax false(회사 키는 켤 때 지움)', (await j('/api/team')).j?.minimax === false);

  let main;
  for (let i = 0; i < 120 && !main; i++) { try { main = await connect(P.cdp, (t) => t.url.includes(`:${P.app}/`) && !t.url.includes('mini')); } catch { await sleep(1000); } }
  ok('1 화면에 붙음', !!main);
  const S = (code) => main.ev(`(async () => { const M = window.__M || (window.__M = await import('/src/store.ts')); const R = window.__R || (window.__R = await import('/src/lib/send-request.ts')); const S = M.useAppStore; ${code} })()`);
  await waitFor(() => S(`return S.getState()._hasHydrated === true;`), (v) => v === true, 90000, 1000);
  await main.ev(`window.__errs = []; window.addEventListener('error', (e) => window.__errs.push('error: ' + (e.message || e.error))); window.addEventListener('unhandledrejection', (e) => window.__errs.push('rejection: ' + (e.reason && (e.reason.message || e.reason)))); 1`);
  const allowed = () => S(`const st = S.getState(); const b = { billingProjectKey: st.billingProjectKey, billingProjects: st.billingProjects }; return M.isModelAllowed('MiniMax-H3', b) || M.isModelAllowed('MiniMax-H3-Highspeed', b);`);
  ok('1 키 없음 → MiniMax 두 줄 숨음(isModelAllowed false)', (await S(`return S.getState().minimaxOn;`)) === false && (await allowed()) === false);

  // ── 2. 내 키 저장(무료 확인 — 없는 작업 조회) ──
  const k1 = await post('/api/personal/keys', { minimax: 'wrong-key-0000000' });
  ok('2 틀린 키 → 저장 안 함(401)', k1.j?.results?.minimax?.saved === false && /401/.test(k1.j.results.minimax.message), k1.j?.results?.minimax);
  const k2 = await post('/api/personal/keys', { minimax: 'mm-test-personal-0001' });
  ok('2 맞는 키 → 확인 · 저장', k2.j?.results?.minimax?.saved === true, k2.j?.results?.minimax);
  const st2 = (await j('/api/personal/status')).j;
  ok('2 상태 minimax set · 끝 네 글자 · /api/team minimax true', st2?.minimax?.set === true && st2.minimax.tail === '0001' && (await j('/api/team')).j?.minimax === true, st2?.minimax);
  ok('2 키 파일(개발 실행 = 평문)에 minimax', JSON.parse(fs.readFileSync(path.join(ROOT, 'user', 'personal-keys.bin'), 'utf8')).minimax === 'mm-test-personal-0001');
  await S(`await (await import('/src/lib/personal-keys.ts')).refreshPersonalKeyStatus(); return 1;`);
  ok('2 화면 minimaxOn · 두 줄 보임', await waitFor(() => S(`return S.getState().minimaxOn;`), (v) => v === true, 15000) === true && (await allowed()) === true);

  // ── 3. 원천 길로 보내기 → 끝 → 받기(카드의 주소는 이미 죽어 있어도 서버가 새 주소로) ──
  const pid = await S(`const id = S.getState().createProject(undefined, { open: true }); return id;`);
  const setS = (o) => S(`S.getState().updateProjectSettings(${JSON.stringify(pid)}, ${JSON.stringify({ model: 'MiniMax-H3', mode: 'text_to_video', ratio: '16:9', resolution: '768p', duration: 5, output_count: 1, generate_audio: true, return_last_frame: false, ...o })}); return 1;`);
  const send = (text) => S(`const w = []; const pr = S.getState().projects.find(x => x.id === ${JSON.stringify(pid)}); await R.sendRequest({ projectId: pr.id, promptHtml: ${JSON.stringify(text)}, settings: pr.settings, assets: pr.assets }, { warn: (m) => w.push(m) }); return JSON.stringify(w);`).then(JSON.parse);
  const cards = (tag) => S(`const pr = S.getState().projects.find(x => x.id === ${JSON.stringify(pid)}); return JSON.stringify(pr.messages.filter(m => m.role === 'system' && (m.promptText || '').includes(${JSON.stringify(tag)})).map(m => ({ id: m.id, st: m.status, task: m.taskId || '', err: (m.error || '').slice(0, 300), charged: m.charged || '', video: m.videoUrl || '' })));`).then(JSON.parse);
  const settle = (tag, ms = 60000) => waitFor(() => cards(tag), (c) => c.length >= 1 && c.every((x) => x.st === 'succeeded' || x.st === 'failed'), ms, 700);
  await fakeSet({ mmPendMs: 800, mmRunMs: 1500, mmExpireFirst: true });
  await setS({});
  const w3 = await send('MMP-T2V 개인판 글→영상');
  const q3 = (await waitFor(() => reqs('MMP-T2V'), (r) => r.length >= 1, 20000))[0];
  ok('3 원천 길: 가짜 MiniMax 에 만들기 1건 · 768P · 16:9 · 앱 칸 없음', q3 && q3.resolution === '768P' && q3.ratio === '16:9' && !('project' in q3), { q3, w3 });
  const c3 = (await settle('MMP-T2V'))[0];
  await fakeSet({ mmExpireFirst: false });
  ok('3 카드 성공 · 숫자 작업 번호 · 카드 주소는 이미 죽음(403)', c3?.st === 'succeeded' && /^\d+$/.test(c3.task) && (await fetch(c3.video)).status === 403, c3);
  const md = await fetch(`${API}/api/media/${c3.task}?provider=minimax&ext=.mp4`);
  const mdLen = md.ok ? (await md.arrayBuffer()).byteLength : 0;
  ok('3 받기(/api/media — 개인판은 보관본이 없다) → MiniMax 에 다시 물어 새 주소로 200', md.status === 200 && mdLen > 1000, { st: md.status, mdLen });
  ok('3 개인판 받기는 /api/media 로(7일 안) — 링크가 죽어도', await S(`const C = await import('/src/components/ChatArea.tsx'); return C.mmMaybeAlive({ startTime: Date.now() - 3 * 86400e3 }) && !C.mmMaybeAlive({ startTime: Date.now() - 8 * 86400e3 });`));

  // ── 4. 같은 순간 Enter 두 번 → 요청 1건 · 카드 1장(개인판은 보내기 앞에서 서버에 길을 묻는다 — 그 사이 두 번째가 지나가면 안 된다) ──
  await S(`S.getState().setCurrentProjectId(${JSON.stringify(pid)}); return 1;`);
  await sleep(800);
  await main.ev(`(() => { const ed = document.querySelector('[contenteditable="true"]'); ed.innerHTML = 'MMP-DBL 같은 순간 두 번'; const k = () => ed.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); k(); k(); return 1; })()`);
  await waitFor(() => reqs('MMP-DBL'), (r) => r.length >= 1, 20000);
  await sleep(2500);
  ok('4 같은 순간 Enter 두 번 → 만들기 1건 · 카드 1장', (await reqs('MMP-DBL')).length === 1 && (await cards('MMP-DBL')).length === 1, { reqs: (await reqs('MMP-DBL')).length, cards: (await cards('MMP-DBL')).length });

  // ── 5. Atlas 길 → MiniMax 직통으로는 안 나감 · 서버가 만들기를 막음(409 · 청구 없음) · 조회는 됨 · 쉬는 키 ──
  const r5 = await post('/api/personal/keys', { route: 'atlas' });
  ok('5 길을 Atlas 로', r5.j?.results?.route?.saved === true);
  await S(`await (await import('/src/lib/personal-keys.ts')).refreshPersonalKeyStatus(); return 1;`);
  await waitFor(() => S(`return S.getState().personalRoute;`), (v) => v === 'atlas', 15000);
  ok('5 Atlas 길(26.12.1402~): MiniMax 도 Atlas 로 — 두 줄 보임(MiniMax 키가 아니라 Atlas 키로 감)', (await S(`return M.modelOnRoute('MiniMax-H3') && M.modelOnRoute('MiniMax-H3-Highspeed');`)) === true && (await allowed()) === true);
  const n5 = (await mm()).seen.length;
  const g5 = await post('/api/minimax/tasks', { model: 'MiniMax-H3', content: [{ type: 'text', text: 'MMP-GUARD' }], resolution: '768P', duration: 5, ratio: '16:9' });
  ok('5 Atlas 길에서 /api/minimax/tasks 만들기 → 409 route_mismatch · 청구 없음 · MiniMax 에 안 나감', g5.st === 409 && g5.j?.error?.code === 'route_mismatch' && g5.j?.charged === 'none' && (await mm()).seen.length === n5, g5);
  const q5 = await j(`/api/minimax/tasks/${c3?.task}`);
  ok('5 Atlas 길에서도 이미 낸 MiniMax 카드 조회는 됨', q5.st === 200 && q5.j?.status === 'succeeded', { st: q5.st, status: q5.j?.status });
  const w5 = await send('MMP-ATLAS Atlas 길에서 보내기');
  ok('5 화면 보내기: MiniMax 직통으로 안 나감 · Atlas 키가 없어 이유를 말하고 멈춤', w5.some((m) => /Atlas Cloud 키가 없어요/.test(m)) && (await reqs('MMP-ATLAS')).length === 0, w5);
  await main.ev(`(async () => { (await import('/src/lib/personal-keys.ts')).openPersonalKeys(); return 1; })()`);
  const rest = await waitFor(() => main.ev(`document.querySelector('[data-personal-keys-dialog] [data-resting-keys]')?.textContent || ''`), (v) => /MiniMax/.test(v), 10000);
  const atlasInputs = await main.ev(`JSON.stringify([...document.querySelectorAll('[data-personal-keys-dialog] [data-key-input]')].map(e => e.getAttribute('data-key-input')))`).then(JSON.parse);
  ok('5 키 창(Atlas 길): MiniMax 칸 없음 · 저장된 MiniMax 키는 "쉬는 키"', /MiniMax ••••0001/.test(rest) && !atlasInputs.includes('minimax'), { rest, atlasInputs });
  await main.ev(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); 1`);

  // ── 6. 원천 길로 돌아와 키를 지우면 다시 숨음 · 보내면 이유 ──
  await post('/api/personal/keys', { route: 'direct' });
  await post('/api/personal/keys', { clear: ['minimax'] });
  await S(`await (await import('/src/lib/personal-keys.ts')).refreshPersonalKeyStatus(); return 1;`);
  await waitFor(() => S(`return S.getState().personalRoute === 'direct' && S.getState().minimaxOn === false;`), (v) => v === true, 15000);
  ok('6 키를 지움 → 두 줄 숨음', (await allowed()) === false && (await j('/api/team')).j?.minimax === false);
  const w6 = await send('MMP-NOKEY 키 없음');
  ok('6 보내면 "MiniMax 키가 없어요" · MiniMax 에 안 나감', w6.some((m) => /MiniMax 키가 없어요/.test(m)) && (await reqs('MMP-NOKEY')).length === 0, w6);

  // ── 7. BytePlus 키 없음(12/20 개인판 점검) — MiniMax 키만 있으면 시댄스는 숨고 · 동시 생성 후보에서 빠지고 · 시댄스 + H3 를 같이 보내도 아무것도 안 나감
  //    (예전: 시댄스가 보이고 같이 보내기가 H3 만 만들어 과금 · 시댄스 카드는 서버에서 '키 없음' 실패)
  await post('/api/personal/keys', { minimax: 'mm-test-personal-0001' });
  const st7 = (await j('/api/personal/status')).j;
  if (st7?.byteplus?.set) await post('/api/personal/keys', { clear: ['byteplus'] });
  await S(`await (await import('/src/lib/personal-keys.ts')).refreshPersonalKeyStatus(); return 1;`);
  const g7 = await waitFor(() => S(`const st = S.getState(); const b = { billingProjectKey: st.billingProjectKey, billingProjects: st.billingProjects };
    return JSON.stringify({ bp: st.byteplusOn, mm: st.minimaxOn, s26: M.isModelAllowed('dreamina-seedance-2-6-261215', b), s20: M.isModelAllowed('dreamina-seedance-2-0-260128', b),
      d26: M.dualPickable('dreamina-seedance-2-6-261215', b), dH3: M.dualPickable('MiniMax-H3', b) });`).then(JSON.parse), (v) => v.bp === false && v.mm === true, 15000);
  ok('7 BytePlus 키 없음 → 시댄스 숨음 · 동시 생성 후보에서 빠짐 · H3 는 그대로', g7.bp === false && !g7.s26 && !g7.s20 && !g7.d26 && g7.dH3, g7);
  const w7 = await S(`const w = []; const pr = S.getState().projects.find(x => x.id === ${JSON.stringify(pid)});
    const A = { ...pr.settings, model: 'dreamina-seedance-2-6-261215', resolution: '720p', duration: 5, output_format: undefined };
    const B = { ...pr.settings, model: 'MiniMax-H3', resolution: '768p', duration: 5, output_format: undefined };
    await R.sendDual({ projectId: pr.id, promptHtml: 'MMP-NOBP 시댄스 + H3', settings: A, assets: [] }, B, { warn: (m) => w.push(m) }); return JSON.stringify(w);`).then(JSON.parse);
  await sleep(2500);
  const cards7 = await cards('MMP-NOBP');
  const bp7 = ((await (await fetch(FAKE + '/__seen')).json().catch(() => [])) || []).filter((x) => JSON.stringify(x).includes('MMP-NOBP')).length;
  ok('7 시댄스 + H3 같이 보내기 → "BytePlus 키가 없어요" · MiniMax · BytePlus 어디에도 안 나감 · 카드 없음', w7.some((m) => /BytePlus 키가 없어요/.test(m)) && (await reqs('MMP-NOBP')).length === 0 && cards7.length === 0 && bp7 === 0, { w7, cards7, bp7 });

  const errs = await main.ev(`JSON.stringify(window.__errs || [])`);
  ok('화면 오류 없음', errs === '[]', errs);
} catch (e) {
  ok('도중에 멈춤', false, String(e && (e.stack || e.message) || e).slice(0, 600));
} finally {
  await stopAll();
  console.log(`기록: ${LOG}`);
}
await done();
