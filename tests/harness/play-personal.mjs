// 사람이 직접 만져 볼 개인판 시험 앱(11번 슬롯 — 포트 4220~4223 · CDP 9631) — node tests/harness/play-personal.mjs · 끄기 --stop
//   진짜 개인판 앱(개발 실행) + 가짜 바깥(BytePlus · MiniMax · 알리바바 · Atlas — fakes/byteplus.mjs). 과금 없음.
//   켜면 '내 키' 에 시험 MiniMax 키(mm-test-…, 가짜 서버만 받는 값)를 넣어 두고 '★개인판 시험 앱 (가짜 MiniMax)' 프로젝트를 만든다.
//   설치된 개인판(포트 3100 · %APPDATA%)과 섞이지 않는다 — 데이터는 %TEMP%\fw-play-personal-* 에 따로. 다시 켜면 새로 시작.
//   보낸 요청 · 중복 · 시트 줄 보기: node tests/harness/play-log.mjs (회사판 시험 앱 play.mjs 와 같이 본다)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { connect, sleep } from './lib/cdp.mjs';
import { makeFixtures, FIX } from './lib/fixtures.mjs';
import { portsOf } from './lib/ports.mjs';
import { REPO, HARNESS, slotFree } from './lib/app.mjs';

const SLOT = 11;
const P = portsOf(SLOT);
const at = (n) => `http://127.0.0.1:${n}`;
const API = at(P.app), FAKE = at(P.fake);
const STATE = path.join(os.tmpdir(), 'fw-play-personal.json');

// 끄기 — 켤 때 적은 번호(나무째)만, 그리고 이 포트를 쥔 node 중 명령줄에 server.ts 가 있는 것만(atlas/e2e.mjs 와 같다).
function stop() {
  let st = null; try { st = JSON.parse(fs.readFileSync(STATE, 'utf8')); } catch { /* 없음 */ }
  for (const pid of (st && st.pids) || []) { try { execFileSync('taskkill', ['/T', '/F', '/PID', String(pid)], { stdio: 'ignore' }); } catch { /* 이미 끝남 */ } }
  try {
    const out = execFileSync('powershell', ['-NoProfile', '-Command', `Get-NetTCPConnection -LocalPort ${P.app} -State Listen -ErrorAction SilentlyContinue | ForEach-Object { $p = Get-CimInstance Win32_Process -Filter "ProcessId=$($_.OwningProcess)"; if ($p.CommandLine -match 'server.ts') { $p.ProcessId } }`], { encoding: 'utf8' });
    for (const pid of out.split(/\s+/).filter(Boolean)) { try { execFileSync('taskkill', ['/F', '/PID', pid], { stdio: 'ignore' }); } catch { /* */ } }
  } catch { /* 없음 */ }
  try { fs.unlinkSync(STATE); } catch { /* */ }
}
if (process.argv.includes('--stop')) { stop(); console.log('껐음'); process.exit(0); }
if (!(await slotFree(SLOT))) { console.log('이미 켜져 있음(또는 다른 것이 포트를 씀). 끄려면 --stop'); process.exit(1); }

makeFixtures();
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'fw-play-personal-'));
const LOG = path.join(ROOT, 'logs'); fs.mkdirSync(LOG, { recursive: true });
const pids = [];
const launch = (name, exe, args, env) => {
  const out = fs.openSync(path.join(LOG, `${name}.log`), 'w');
  const c = spawn(exe, args, { cwd: REPO, env, stdio: ['ignore', out, out], windowsHide: true, detached: true });
  c.on('error', () => {}); c.unref(); pids.push(c.pid); return c;
};
launch('fake', process.execPath, [path.join(HARNESS, 'fakes', 'byteplus.mjs')], { ...process.env, FAKE_PORT: String(P.fake), FAKE_CLIPS: path.join(FIX, 'clips') });
const bin = path.join(ROOT, 'bin'); fs.mkdirSync(bin, { recursive: true });
// ★ 경로를 파일에 적지 않는다 — cmd 는 .cmd 를 OEM 코드 페이지로 읽어 한글 경로가 깨진다. 환경변수 %REPO% 로 넘긴다(lib/app.mjs 와 같음).
fs.writeFileSync(path.join(bin, 'npx.cmd'), ['@"%FW_NODE%" "%REPO%', 'node_modules', 'tsx', 'dist', 'cli.mjs" %2 %3 %4'].join(String.fromCharCode(92)) + '\r\n');
const pathKey = Object.keys(process.env).find((k) => k.toLowerCase() === 'path') || 'Path';
const appEnv = { ...process.env, REPO, HARNESS_ROOT: ROOT, HARNESS_FAKE: FAKE, HARNESS_APP_PORT: String(P.app), HARNESS_HOOK_PORT: String(P.hook), HARNESS_CDP_PORT: String(P.cdp), DISABLE_HMR: 'true', FW_NODE: process.execPath, [pathKey]: `${bin}${path.delimiter}${process.env[pathKey] || ''}` };
delete appEnv.ELECTRON_RUN_AS_NODE;
launch('app', path.join(REPO, 'node_modules', 'electron', 'dist', 'electron.exe'), [path.join(HARNESS, 'fakes', 'app-personal.cjs')], appEnv);
fs.writeFileSync(STATE, JSON.stringify({ pids, root: ROOT, ports: P }));

const j = async (p, o) => { const r = await fetch(API + p, o); return { st: r.status, j: await r.json().catch(() => null) }; };
const waitFor = async (fn, pred, ms = 60000, step = 500) => { let v; for (let t = 0; t < ms; t += step) { try { v = await fn(); if (pred(v)) return v; } catch { /* 아직 */ } await sleep(step); } return v; };
const st0 = await waitFor(() => j('/api/personal/status').then((r) => r.j), (s) => s && !s.pending, 150000, 1000);
if (!st0) { console.log(`서버가 뜨지 않음 — 기록: ${LOG}`); stop(); process.exit(1); }
const k = await j('/api/personal/keys', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ minimax: 'mm-test-personal-0001' }) });
if (k.j?.results?.minimax?.saved !== true) console.log('시험 MiniMax 키를 넣지 못함:', JSON.stringify(k.j?.results?.minimax || k.j));
let main;
for (let i = 0; i < 120 && !main; i++) { try { main = await connect(P.cdp, (t) => t.url.includes(`:${P.app}/`) && !t.url.includes('mini')); } catch { await sleep(1000); } }
const S = (code) => main.ev(`(async () => { const M = await import('/src/store.ts'); const S = M.useAppStore; ${code} })()`);
await waitFor(() => S(`return S.getState()._hasHydrated === true;`), (v) => v === true, 90000, 1000);
await S(`await (await import('/src/lib/personal-keys.ts')).refreshPersonalKeyStatus(); return 1;`);
await S(`const s = S.getState(); const id = s.createProject(); s.renameProject?.(id, '★개인판 시험 앱 (가짜 MiniMax)'); s.updateProjectSettings(id, { model: 'MiniMax-H3', resolution: '768p', duration: 5, ratio: '16:9' }); return 1;`);
await fetch(`${at(P.hook)}/show`).catch(() => {});
console.log(`켰음 — 개인판 시험 앱(${API}) · ★개인판 시험 앱 (가짜 MiniMax) 프로젝트 · 끄기: node tests/harness/play-personal.mjs --stop`);
process.exit(0);
