// 캐시 합계 · keep · 비우기가 서버를 막지 않나(12/21 — 설치본이 통째로 굳은 일, server.ts '캐시 합계' 주석).
// 그날: 사이드바가 5초마다 /api/cache/stats 를 물었고, 서버가 그때마다 캐시 약 4천 개를 statSync 로 하나씩 훑어서
// 한 번에 5~10초씩 멈췄다(설치본은 서버 = 창의 메인 스레드). 시험 앱 캐시에 파일 6천 개를 넣고 같은 일을 시킨다. 과금 없음.
import fs from 'node:fs'; import path from 'node:path';
import P from '../lib/ports.mjs'; import { connect } from '../lib/cdp.mjs';
import { ok, done } from '../lib/t.mjs';
import { DATA } from '../lib/app.mjs';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const CACHE = path.join(DATA, `slot${P.SLOT}`, 'cache'), POST = path.join(CACHE, 'posters');
const N = 3000;

for (let i = 0; i < 300; i++) { try { if ((await (await fetch(P.HOOK + '/state')).json()).tray) break; } catch {} await sleep(500); }
await fetch(P.HOOK + '/show');
const main = await connect(P.CDP, (t) => t.url.includes(P.APP_HOST) && !t.url.includes('mini'));
const ready = async () => { for (let i = 0; i < 240; i++) { try { if (await main.ev(`!!document.querySelector('[data-mini-toggle]')`)) break; } catch {} await sleep(500); } };
await main.send('Page.enable');
await main.send('Page.addScriptToEvaluateOnNewDocument', { source: `window.__stats = []; window.__errs = []; addEventListener('error', (e) => __errs.push('error: ' + e.message)); addEventListener('unhandledrejection', (e) => __errs.push('rej: ' + (e.reason && e.reason.message))); const f0 = window.fetch; window.fetch = function (u, o) { const s = String(u && u.url || u); if (s.includes('/api/cache/stats')) window.__stats.push({ at: Date.now(), fresh: s.includes('fresh=1') }); return f0.apply(this, arguments); };` });
await main.send('Page.reload'); await sleep(3000); await ready();

// 0. 사이드바 — 켠 뒤 16초 동안 서버 합계를 몇 번 묻나(예전: 5초마다 = 3~4번)
await sleep(16000);
const asked = JSON.parse(await main.ev('JSON.stringify(window.__stats)'));
// 개발판은 StrictMode 라 처음 붙을 때 두 번 묻는다(설치본은 한 번) — 그래서 첫 물음 3초 뒤부터 센다. 예전(5초마다)이면 여기서 2~3번.
const first = asked.length ? asked[0].at : 0, later = asked.filter((x) => !x.fresh && x.at > first + 3000);
ok('0 사이드바가 서버 캐시 합계를 1분에 한 번만 물음(켠 직후 뒤 13초 동안 0번)', asked.length >= 1 && later.length === 0, { 모두: asked.length, 뒤에: later.length });

// 1~2. 파일 6천 개 — 합계가 맞나 · 세는 동안 서버가 바로 응답하나
fs.mkdirSync(POST, { recursive: true });
for (let i = 0; i < N; i++) fs.writeFileSync(path.join(CACHE, `hz${i}.bin`), Buffer.alloc(1 + (i % 7)));
for (let i = 0; i < N; i++) fs.writeFileSync(path.join(POST, `hz${i}.webp`), Buffer.alloc(2 + (i % 5)));
const sum = (dir) => { let n = 0, b = 0; for (const f of fs.readdirSync(dir)) { const st = fs.statSync(path.join(dir, f)); if (st.isFile()) { n++; b += st.size; } } return { n, b }; };
const team = async () => { const t0 = performance.now(); await fetch(P.API + '/api/team'); return performance.now() - t0; };
const whileRunning = async (p) => { const lat = []; let end = false; p.finally(() => { end = true; }).catch(() => {}); while (!end) { lat.push(await team()); await sleep(20); } return lat; };

const t0 = performance.now();
const statsP = fetch(P.API + '/api/cache/stats?fresh=1').then((r) => r.json());
const lat = await whileRunning(statsP);
const st = await statsP, took = Math.round(performance.now() - t0);
const c = sum(CACHE), p = sum(POST);
ok('1 합계가 실제 파일과 같음(원본 · 썸네일 따로)', st.count === c.n + p.n && st.bytes === c.b + p.b && st.posters === p.n && st.posterBytes === p.b, { st, 실제: { 원본: c, 썸네일: p } });
ok('2 6천 개를 세는 동안에도 서버가 바로 응답(가장 늦은 응답 300ms 안쪽)', lat.length >= 1 && Math.max(...lat) < 300, { 세는데: took + 'ms', 응답수: lat.length, 가장늦은: Math.round(Math.max(0, ...lat)) + 'ms' });

// 3. 1분 안의 다음 물음은 기억한 값으로 바로 · 겹친 물음은 같은 답
let t1 = performance.now(); const again = await (await fetch(P.API + '/api/cache/stats')).json(); const quick = Math.round(performance.now() - t1);
ok('3 1분 안의 다음 물음은 기억한 값으로 바로(200ms 안쪽)', quick < 200 && JSON.stringify(again) === JSON.stringify(st), { quick, again });
const many = await Promise.all([1, 2, 3, 4].map(() => fetch(P.API + '/api/cache/stats?fresh=1').then((r) => r.json())));
ok('3 동시에 네 번 새로 물어도 모두 같은 답', many.every((m) => JSON.stringify(m) === JSON.stringify(st)), many);

// 4. keep(켤 때 한 번 · id 수천 개) — 있는 것은 시계 되감기 · 없는 것은 셈 · '../' 는 캐시 밖으로 못 나감 · 그동안 서버가 바로 응답
const old = new Date(Date.now() - 40 * 86400e3);
for (let i = 0; i < 10; i++) fs.utimesSync(path.join(CACHE, `hz${i}.bin`), old, old);
const outside = path.join(DATA, `slot${P.SLOT}`, 'keep-outside.txt'); fs.writeFileSync(outside, 'x'); fs.utimesSync(outside, old, old);
const ids = [...Array.from({ length: N }, (_, i) => `hz${i}.bin`), ...Array.from({ length: 1000 }, (_, i) => `gone${i}.bin`), '../keep-outside.txt'];
const keepP = fetch(P.API + '/api/cache/keep', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids }) }).then((r) => r.json());
const klat = await whileRunning(keepP);
const kept = await keepP;
const fresh0 = fs.statSync(path.join(CACHE, 'hz0.bin')).mtimeMs > Date.now() - 120e3;
const outsideOld = fs.statSync(outside).mtimeMs < Date.now() - 30 * 86400e3;
ok('4 keep — 있는 것 3000 되감기 · 없는 것 1001 · 캐시 밖 파일은 그대로', kept.ok && kept.touched === N && kept.missing === 1001 && fresh0 && outsideOld, { kept, fresh0, outsideOld });
ok('4 keep 하는 동안에도 서버가 바로 응답(300ms 안쪽)', Math.max(0, ...klat) < 300, { 응답수: klat.length, 가장늦은: Math.round(Math.max(0, ...klat)) + 'ms' });

// 5. 비우기 — 다 지우고 · 그동안 서버가 바로 응답 · 합계 기억도 버림(바로 0 이 보임)
const clearP = fetch(P.API + '/api/cache/clear', { method: 'POST' }).then((r) => r.json());
const clat = await whileRunning(clearP);
const cleared = await clearP;
const after = await (await fetch(P.API + '/api/cache/stats')).json();
const c2 = sum(CACHE), p2 = sum(POST);
ok('5 비우기 — 시험 파일 6천 개 모두 지움', cleared.ok && cleared.deleted >= 2 * N && !fs.readdirSync(CACHE).some((f) => f.startsWith('hz')) && p2.n === 0, { cleared, 남은원본: c2.n, 남은썸네일: p2.n });
ok('5 비운 직후 합계가 바로 새 값(1분 기억을 버림)', after.count === c2.n + p2.n && after.posters === 0, { after, 실제: c2 });
ok('5 비우는 동안에도 서버가 바로 응답(300ms 안쪽)', Math.max(0, ...clat) < 300, { 응답수: clat.length, 가장늦은: Math.round(Math.max(0, ...clat)) + 'ms' });

// 6. 화면의 '캐시 정리' 를 누르면 정리창 숫자는 새로 센 것
await main.ev('window.__stats.length = 0; 1');
await main.ev(`[...document.querySelectorAll('button')].find((b) => /캐시 정리/.test(b.title || '') || b.textContent.trim().startsWith('캐시 정리')).click(); 1`);
let dialogFresh = false; for (let i = 0; i < 20 && !dialogFresh; i++) { await sleep(250); dialogFresh = JSON.parse(await main.ev('JSON.stringify(window.__stats)')).some((x) => x.fresh); }
const shown = await main.ev(`!![...document.querySelectorAll('p')].find((p) => /를 정리합니다/.test(p.textContent))`);
ok('6 정리창을 열면 서버 합계를 새로 셈(fresh=1)', dialogFresh && shown, { dialogFresh, shown });
await main.ev(`(() => { const b = [...document.querySelectorAll('div')].find((d) => String(d.className).includes('z-[125]')); b && b.click(); return 1; })()`);

const errs = JSON.parse(await main.ev('JSON.stringify(window.__errs)')).filter((e) => e !== 'rej: WebSocket closed without opened.');   // vite 개발 클라이언트(앱 아님)
ok('7 화면 오류 0', errs.length === 0, errs);
try { fs.rmSync(outside, { force: true }); } catch {}
await done();
