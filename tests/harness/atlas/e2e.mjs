// 개인판 Atlas Cloud 길(26.12.9~) — 진짜 앱(개인판, 개발 실행) + 가짜 Atlas(원본 스키마를 어기면 400). 과금 없음.
//   '내 키' 의 Atlas 키(틀림 · 관리 키 · 맞음) · 보내는 길 토글(화면 클릭) · 길마다 모델 목록 · 모드별로 실제로 나가는 요청(MAGI-2 · 시댄스 2.5 초안 →
//   본편 · HappyWan 편집) · 응답 두 모양(data 감쌈 · 맨 위) · 실패(1039 · 402) · 취소 없음 · 길을 바꿔도 Atlas 카드는 Atlas 에서 끝남 · 썸네일.
// 실행: node tests/harness/atlas/e2e.mjs   (HARNESS_SLOT 기본 9 — 포트 24180~24183 · CDP 24409)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, execFileSync } from 'node:child_process';
import { connect, sleep } from '../lib/cdp.mjs';
import { ok, done, skip } from '../lib/t.mjs';
import { makeFixtures, FIX } from '../lib/fixtures.mjs';
import { portsOf } from '../lib/ports.mjs';
import { REPO, HARNESS } from '../lib/app.mjs';

const P = portsOf(Number(process.env.HARNESS_SLOT || 9));
const APP = process.env.HARNESS_APP_REPO || REPO;   // 띄울 앱 코드 — break-check 가 일부러 망가뜨린 사본을 넘긴다(27.1.2~)
const at = (n) => `http://127.0.0.1:${n}`;
const API = at(P.app), FAKE = at(P.fake);
makeFixtures();
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'fw-atlas-'));
const LOG = path.join(ROOT, 'logs'); fs.mkdirSync(LOG, { recursive: true });
const R = (f) => path.join(FIX, f);
const procs = [];
const launch = (name, exe, args, env) => {
  const out = fs.openSync(path.join(LOG, `${name}.log`), 'w');
  const c = spawn(exe, args, { cwd: APP, env, stdio: ['ignore', out, out], windowsHide: true });
  c.on('error', () => {}); procs.push(c); return c;
};
// 끝낼 때: 우리가 켠 것(나무째)만. 앱이 먼저 죽어 서버가 남으면 그 포트를 쥔 node 중 명령줄에 이 시험 폴더가 있는 것만.
async function stopAll() {
  for (const c of procs.reverse()) { try { execFileSync('taskkill', ['/T', '/F', '/PID', String(c.pid)], { stdio: 'ignore' }); } catch { /* 이미 끝남 */ } }
  await sleep(800);
  killAppPort();
}
// 앱 포트를 쥔 서버(server.ts)가 남았으면 끈다 — 끝낼 때와 3-17(앱 껐다 켜기)이 같이 쓴다.
function killAppPort() {
  try {
    const out = execFileSync('powershell', ['-NoProfile', '-Command', `Get-NetTCPConnection -LocalPort ${P.app} -State Listen -ErrorAction SilentlyContinue | ForEach-Object { $p = Get-CimInstance Win32_Process -Filter "ProcessId=$($_.OwningProcess)"; if ($p.CommandLine -match 'server.ts') { $p.ProcessId } }`], { encoding: 'utf8' });
    for (const pid of out.split(/\s+/).filter(Boolean)) { try { execFileSync('taskkill', ['/F', '/PID', pid], { stdio: 'ignore' }); } catch { /* */ } }
  } catch { /* 없음 */ }
}
process.on('exit', () => { for (const c of procs) { try { c.kill(); } catch { /* */ } } });

launch('fake', process.execPath, [path.join(HARNESS, 'fakes', 'byteplus.mjs')], { ...process.env, FAKE_PORT: String(P.fake), FAKE_CLIPS: path.join(FIX, 'clips') });
// 앱은 개발 방식일 때 서버를 'npx tsx server.ts' 로 켠다 — 시험에서는 곧장 tsx 를 켜는 npx.cmd 를 PATH 앞에(lib/app.mjs 와 같은 까닭)
const bin = path.join(ROOT, 'bin'); fs.mkdirSync(bin, { recursive: true });
// ★ 경로를 파일에 적지 않는다 — cmd 는 .cmd 를 OEM 코드 페이지로 읽어 한글 경로가 깨진다(12/9 '모듈을 못 찾음'). 환경변수 %REPO% 로 넘긴다(lib/app.mjs 와 같음).
fs.writeFileSync(path.join(bin, 'npx.cmd'), ['@"%FW_NODE%" "%REPO%', 'node_modules', 'tsx', 'dist', 'cli.mjs" %2 %3 %4'].join(String.fromCharCode(92)) + '\r\n');
const pathKey = Object.keys(process.env).find((k) => k.toLowerCase() === 'path') || 'Path';
const appEnv = { ...process.env, REPO: APP, HARNESS_ROOT: ROOT, HARNESS_FAKE: FAKE, HARNESS_APP_PORT: String(P.app), HARNESS_HOOK_PORT: String(P.hook), HARNESS_CDP_PORT: String(P.cdp), DISABLE_HMR: 'true', FW_NODE: process.execPath, [pathKey]: `${bin}${path.delimiter}${process.env[pathKey] || ''}` };
delete appEnv.ELECTRON_RUN_AS_NODE;
const ELECTRON = path.join(REPO, 'node_modules', 'electron', 'dist', 'electron.exe');
let appProc = launch('app', ELECTRON, [path.join(HARNESS, 'fakes', 'app-personal.cjs')], appEnv);

const j = async (p, o) => { const r = await fetch(API + p, o); return { st: r.status, j: await r.json().catch(() => null) }; };
const post = (p, b) => j(p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) });
const fakeSet = (o) => fetch(FAKE + '/__set', { method: 'POST', body: JSON.stringify(o) });
const seen = async () => (await (await fetch(FAKE + '/__atlas')).json()).seen;
const waitFor = async (fn, pred, ms = 60000, step = 500) => { let v; for (let t = 0; t < ms; t += step) { try { v = await fn(); if (pred(v)) return v; } catch { /* 아직 */ } await sleep(step); } return v; };

try {
  const st0 = await waitFor(() => j('/api/personal/status').then((r) => r.j), (s) => s && !s.pending, 150000, 1000);
  ok('0 개인판 서버가 뜸 · 처음 길은 원천 · Atlas 키 없음', st0 && st0.route === 'direct' && st0.atlas && st0.atlas.set === false && st0.r2.set === true, st0 && { route: st0.route, atlas: st0.atlas, r2: st0.r2 });
  ok('0 회사판 길은 그대로 — 개인판 에이전트 막힘(403)', (await j('/api/agent/status')).st === 403);

  // ── 1. Atlas 키 저장(무료 확인) ──
  const k1 = await post('/api/personal/keys', { atlas: 'apikey-wrong-0000000' });
  ok('1 틀린 키 → 저장 안 함(401)', k1.j?.results?.atlas?.saved === false && /401/.test(k1.j.results.atlas.message), k1.j?.results?.atlas);
  const k2 = await post('/api/personal/keys', { atlas: 'mgmt-0123456789abcdef' });
  ok('1 관리 키(mgmt-) → 저장 안 함', k2.j?.results?.atlas?.saved === false && /관리 키/.test(k2.j.results.atlas.message), k2.j?.results?.atlas);
  const k3 = await post('/api/personal/keys', { atlas: 'apikey-atlas-mgmt-scope' });
  ok('1 권한 밖 키(403) → 저장 안 함', k3.j?.results?.atlas?.saved === false && /403/.test(k3.j.results.atlas.message), k3.j?.results?.atlas);
  const k4 = await post('/api/personal/keys', { atlas: 'apikey-atlas-test-0001' });
  ok('1 맞는 키 → 확인 · 저장', k4.j?.results?.atlas?.saved === true, k4.j?.results?.atlas);
  const st1 = (await j('/api/personal/status')).j;
  ok('1 상태 atlas set · 끝 네 글자 · 길은 아직 원천', st1?.atlas?.set === true && st1.atlas.tail === '0001' && st1.route === 'direct', st1?.atlas);

  // ── 2. 화면 ──
  let main;
  let errsBefore = '[]';   // 3-17 에서 앱을 다시 켜기 전 화면 오류(새 화면은 새로 센다)
  for (let i = 0; i < 120 && !main; i++) { try { main = await connect(P.cdp, (t) => t.url.includes(`:${P.app}/`) && !t.url.includes('mini')); } catch { await sleep(1000); } }
  ok('2 화면에 붙음', !!main);
  const S = (code) => main.ev(`(async () => { const M = window.__M || (window.__M = await import('/src/store.ts')); const R = window.__R || (window.__R = await import('/src/lib/send-request.ts')); const S = M.useAppStore; ${code} })()`);
  await waitFor(() => S(`return S.getState()._hasHydrated === true;`), (v) => v === true, 90000, 1000);
  await main.ev(`window.__errs = []; window.addEventListener('error', (e) => window.__errs.push('error: ' + (e.message || e.error))); window.addEventListener('unhandledrejection', (e) => window.__errs.push('rejection: ' + (e.reason && (e.reason.message || e.reason)))); 1`);
  const pid = await S(`const id = S.getState().createProject(undefined, { open: true }); return id;`);
  ok('2 프로젝트', typeof pid === 'string' && pid.length > 0, pid);
  await waitFor(() => main.ev(`!!document.querySelector('[data-personal-keys-card] [data-route="atlas"]')`), (v) => v === true, 30000);
  ok('2 설정 패널 맨 위 카드에 보내는 길 토글', await main.ev(`!!document.querySelector('[data-personal-keys-card] [data-route-toggle]')`));
  ok('2 원천 길: MAGI-2 는 목록에 없고 옴니 · HappyWan 은 있음', await S(`return !M.modelOnRoute('magi-2') && M.modelOnRoute('gemini-omni-1.2-flash') && M.modelOnRoute('happywan');`));
  await main.ev(`document.querySelector('[data-personal-keys-card] [data-route="atlas"]').click(); 1`);
  const st2 = await waitFor(() => j('/api/personal/status').then((r) => r.j), (s) => s?.route === 'atlas', 15000);
  ok('2 토글 클릭 → 서버에 Atlas 길로 저장', st2?.route === 'atlas', st2?.route);
  const keysFile = JSON.parse(fs.readFileSync(path.join(ROOT, 'user', 'personal-keys.bin'), 'utf8'));
  ok('2 키 파일에 길 · 키가 남음(껐다 켜도 그대로 — 개발 실행은 평문, 설치본은 암호화)', keysFile.route === 'atlas' && keysFile.atlas === 'apikey-atlas-test-0001' && !!keysFile.r2, Object.keys(keysFile));
  ok('2 화면 스토어도 Atlas 길', await waitFor(() => S(`return S.getState().personalRoute === 'atlas' && S.getState().atlasOn === true;`), (v) => v === true, 15000));
  ok('2 Atlas 길: MAGI-2 · 시댄스 · HappyWan 은 있고 옴니는 없음', await S(`return M.modelOnRoute('magi-2') && M.modelOnRoute('dreamina-seedance-2-5-260628') && M.modelOnRoute('happywan-prime') && !M.modelOnRoute('gemini-omni-1.2-flash');`));
  // 12/17~ 앞 카드는 스위치만(키 칩 · 길 설명 · 없을 때 안내는 '키 넣기' 창으로 옮김 — 사용자 "대문에 내용이 너무 많고 너무 김")
  ok('2 앞 카드는 제목 · 버튼 · 스위치만(키 칩 · 설명 없음)', await main.ev(`(() => { const c = document.querySelector('[data-personal-keys-card]'); const t = c?.textContent || ''; return !!c?.querySelector('[data-route-toggle]') && !/••••|키로 각 회사에|시댄스용|레퍼런스용|넣어야 생성/.test(t); })()`));

  // ── 3. 보내기 ──
  const cacheOf = async (f, name) => (await (await fetch(API + '/api/cache', { method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'x-filename': encodeURIComponent(name) }, body: fs.readFileSync(f) })).json()).cacheId;
  const wavFile = path.join(ROOT, 'a.wav');
  { const sr = 16000, n = sr * 3, b = Buffer.alloc(44 + n * 2); b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVE', 8); b.write('fmt ', 12); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(sr, 24); b.writeUInt32LE(sr * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40); fs.writeFileSync(wavFile, b); }
  const cA = await cacheOf(R('A.png'), 'a.png'), cB = await cacheOf(R('B.png'), 'b.png'), cV = await cacheOf(R('asset-video.mp4'), 'v.mp4'), cAu = await cacheOf(wavFile, 'a.wav');
  ok('3 레퍼런스 캐시', !!(cA && cB && cV && cAu));
  const setS = (o) => S(`S.getState().updateProjectSettings(${JSON.stringify(pid)}, ${JSON.stringify({ output_count: 1, generate_audio: true, return_last_frame: false, ...o })}); return 1;`);
  const add = (type, role, cacheId, name) => S(`S.getState().addAsset(${JSON.stringify(pid)}, { type: ${JSON.stringify(type)}, url: '', role: ${JSON.stringify(role)}, file_name: ${JSON.stringify(name)}, cacheId: ${JSON.stringify(cacheId)}, thumbnailUrl: 'data:image/png;base64,iVBORw0KGgo=' }); return 1;`);
  const clear = () => S(`S.getState().replaceAllAssets(${JSON.stringify(pid)}, []); return 1;`);
  const send = (text) => S(`const w = []; const pr = S.getState().projects.find(x => x.id === ${JSON.stringify(pid)}); await R.sendRequest({ projectId: pr.id, promptHtml: ${JSON.stringify(text)}, settings: pr.settings, assets: pr.assets }, { warn: (m) => w.push(m) }); return JSON.stringify(w);`).then(JSON.parse);
  const cards = (tag) => S(`const pr = S.getState().projects.find(x => x.id === ${JSON.stringify(pid)}); return JSON.stringify(pr.messages.filter(m => m.role === 'system' && (m.promptText || '').includes(${JSON.stringify(tag)})).map(m => ({ id: m.id, st: m.status, task: m.taskId || '', err: (m.error || '').slice(0, 300), charged: m.charged || '', video: m.videoUrl || '', api: m.apiPrompt || '', via: m.via || '', draft: !!(m.usedSettings && m.usedSettings.draft), draftOf: m.draftOf || '' })));`).then(JSON.parse);
  const req = async (tag) => (await seen()).filter((x) => String(x?.prompt || '').includes(tag));
  const settle = (tag, n = 1, ms = 60000) => waitFor(() => cards(tag), (c) => c.length >= n && c.every((x) => x.st === 'succeeded' || x.st === 'failed'), ms, 700);
  const keysOf = (o) => Object.keys(o || {}).sort().join(',');
  await fakeSet({ atlasPendMs: 800, atlasRunMs: 1500 });

  // 3-1 MAGI-2 글 → 영상(9:16 · 12초) — 칸은 model · prompt · duration · aspect_ratio 넷뿐
  await clear(); await setS({ model: 'magi-2', mode: 'text_to_video', ratio: '9:16', duration: 12, resolution: '1080p' });
  let w = await send('AT-MT2V 여우가 숲에서 [Image 1] 없이 걷는다');
  const mt = (await waitFor(() => req('AT-MT2V'), (r) => r.length >= 1, 20000))[0];
  ok('3-1 MAGI-2 글→영상: sand-ai/magi-2/text-to-video · 12초 · 9:16 · 다른 칸 없음', mt && mt.model === 'sand-ai/magi-2/text-to-video' && mt.duration === 12 && mt.aspect_ratio === '9:16' && keysOf(mt) === 'aspect_ratio,duration,model,prompt', { mt, w });
  const mtc = (await settle('AT-MT2V'))[0];
  ok('3-1 카드: atlas- 작업 번호 · 성공 · 영상 주소 · 보낸 길 atlas', mtc && mtc.task.startsWith('atlas-') && mtc.st === 'succeeded' && /\/v\/[0-9a-f]+\.mp4/.test(mtc.video) && mtc.via === 'atlas', mtc);
  const poster = await waitFor(() => fetch(`${API}/api/media/${mtc.task}/poster`).then((r) => r.status), (s) => s === 200, 45000, 1000);
  ok('3-1 썸네일(개인판 — 영상은 받지 않고 링크에서 한 장)', poster === 200, poster);

  // 3-2 MAGI-2 첫 · 끝 프레임 — image · last_image(R2 주소) · 비율 칸 없음 · [Start Frame] → 말로
  await clear(); await setS({ model: 'magi-2', mode: 'image_to_video_first_last', duration: 5 });
  await add('image_url', 'last_frame', cB, 'b.png'); await add('image_url', 'first_frame', cA, 'a.png');
  await send('AT-MFL 문이 열린다');
  const mf = (await waitFor(() => req('AT-MFL'), (r) => r.length >= 1, 30000))[0];
  ok('3-2 MAGI-2 첫·끝: image-to-video · image · last_image(http) · 비율 없음', mf && mf.model === 'sand-ai/magi-2/image-to-video' && /^http/.test(mf.image) && /^http/.test(mf.last_image) && mf.image !== mf.last_image && !('aspect_ratio' in mf) && keysOf(mf) === 'duration,image,last_image,model,prompt', mf && keysOf(mf));

  // 3-3 MAGI-2 레퍼런스 — 이미지 2 · 영상 1 · 오디오 1, [Image 1] → @Image1
  await clear(); await setS({ model: 'magi-2', mode: 'multimodal_reference', duration: 8, ratio: '16:9' });
  await add('image_url', 'reference_image', cA, 'a.png'); await add('image_url', 'reference_image', cB, 'b.png');
  await add('video_url', 'reference_video', cV, 'v.mp4'); await add('audio_url', 'reference_audio', cAu, 'a.wav');
  await send('AT-MREF [Image 1] 의 여자가 [Image 2] 의 거리를 [Video 1] 처럼 걷고 [Audio 1] 이 깔린다');
  const mr = (await waitFor(() => req('AT-MREF'), (r) => r.length >= 1, 30000))[0];
  ok('3-3 MAGI-2 레퍼런스: 배열 2 · 1 · 1 · 16:9 · 8초', mr && mr.model === 'sand-ai/magi-2/reference-to-video' && mr.reference_images?.length === 2 && mr.reference_videos?.length === 1 && mr.reference_audios?.length === 1 && mr.aspect_ratio === '16:9' && mr.duration === 8, mr && keysOf(mr));
  ok('3-3 프롬프트 태그 → @Image1 @Image2 @Video1 @Audio1', mr && /@Image1\b/.test(mr.prompt) && /@Image2\b/.test(mr.prompt) && /@Video1\b/.test(mr.prompt) && /@Audio1\b/.test(mr.prompt) && !/\[Image/.test(mr.prompt), mr?.prompt);
  const mrc = (await settle('AT-MREF'))[0];
  ok('3-3 카드에 실제로 나간 글(@Image1)', mrc && mrc.st === 'succeeded' && /@Image1/.test(mrc.api), mrc);
  const dels = await waitFor(async () => (await (await fetch(FAKE + '/__dels')).json()), (d) => d.length >= 4, 20000, 1000);
  ok('3-3 끝나면 R2 레퍼런스 정리(4개)', Array.isArray(dels) && dels.length >= 4, dels && dels.length);

  // 3-4 MAGI-2 에는 편집 모드가 없다 → 보내지 않음
  await clear(); await setS({ model: 'magi-2', mode: 'edit_video' }); await add('video_url', 'reference_video', cV, 'v.mp4');
  w = await send('AT-MEDIT 편집');
  ok('3-4 MAGI-2 편집 → 보내지 않고 이유', w.some((m) => /모드가 없어요/.test(m)) && (await req('AT-MEDIT')).length === 0, w);

  // 3-5 시댄스 2.5 — 초안(480p) → 화면의 '1080p 본편' 버튼 → Atlas draft-complete
  await clear(); await setS({ model: 'dreamina-seedance-2-5-260628', mode: 'text_to_video', ratio: '16:9', duration: 5, resolution: '1080p', draft: true, output_format: 'mp4' });
  await send('AT-S25 빗속의 골목');
  const sd = (await waitFor(() => req('AT-S25'), (r) => r.length >= 1, 20000))[0];
  ok('3-5 2.5 초안: bytedance/seedance-2.5/text-to-video · draft · 480p · ratio · mp4 · 시댄스 글은 그대로', sd && sd.model === 'bytedance/seedance-2.5/text-to-video' && sd.draft === true && sd.resolution === '480p' && sd.ratio === '16:9' && sd.output_format === 'mp4' && sd.watermark === false, sd);
  const sdc = (await settle('AT-S25'))[0];
  ok('3-5 초안 카드 성공', sdc && sdc.st === 'succeeded' && sdc.draft, sdc);
  const clicked = await waitFor(() => main.ev(`(() => { const b = document.querySelector('#msg-${sdc?.id} [data-draft-final="1080p"]') || [...document.querySelectorAll('[data-draft-final="1080p"]')].pop(); if (!b) return false; b.click(); return true; })()`), (v) => v === true, 20000, 1000);
  ok('3-5 본편(1080p) 버튼을 누름', clicked === true);
  const fin = (await waitFor(async () => (await seen()).filter((x) => x.model === 'bytedance/seedance-2.5/draft-complete'), (r) => r.length >= 1, 20000))[0];
  ok('3-5 본편 요청: draft-complete · 초안 결과의 draft_id · 1080p · 칸 맞음', fin && /^dr-/.test(fin.draft_id) && fin.resolution === '1080p' && fin.output_format === 'mp4' && keysOf(fin) === 'draft_id,model,output_format,resolution,watermark', fin);
  const finCard = await waitFor(() => S(`const pr = S.getState().projects.find(x => x.id === ${JSON.stringify(pid)}); const m = pr.messages.find(x => x.draftOf === ${JSON.stringify(sdc?.task || '')}); return m ? JSON.stringify({ st: m.status, task: m.taskId || '', via: m.via || '' }) : '';`).then((s) => (s ? JSON.parse(s) : null)), (c) => c && (c.st === 'succeeded' || c.st === 'failed'), 40000, 1000);
  ok('3-5 본편 카드 성공(atlas- · Atlas 길)', finCard && finCard.st === 'succeeded' && finCard.task.startsWith('atlas-') && finCard.via === 'atlas', finCard);

  // 3-6 HappyWan 편집 — 영상 1개 → video-edit(video · 길이 -1 · auto) / 2개 → 막음
  await clear(); await setS({ model: 'happywan', mode: 'edit_video', resolution: '720p', output_format: 'mp4' }); await add('video_url', 'reference_video', cV, 'v.mp4'); await add('image_url', 'reference_image', cA, 'a.png');
  await send('AT-HWE [Video 1] 의 하늘을 [Image 1] 처럼 바꿔');
  const he = (await waitFor(() => req('AT-HWE'), (r) => r.length >= 1, 30000))[0];
  ok('3-6 HappyWan 편집: alibaba/happywan/video-edit · video · reference_images · -1 · auto · 720p · Image 1(원천과 같은 글)', he && he.model === 'alibaba/happywan/video-edit' && /^http/.test(he.video) && he.reference_images?.length === 1 && he.duration === -1 && he.aspect_ratio === 'auto' && he.resolution === '720p' && /Video 1/.test(he.prompt) && /Image 1/.test(he.prompt), he);
  ok('3-6 Atlas 길: HappyWan 편집 영상 한도 1(atlasCaps)', await S(`return M.modeRefCaps('happywan', 'edit_video').video === 1 && M.modeRefCaps('happywan', 'extend_video').video === 1;`));
  await clear(); await add('video_url', 'reference_video', cV, 'v.mp4'); await add('video_url', 'reference_video', cV, 'v2.mp4');
  w = await send('AT-HWE2 두 개');
  const he2 = await waitFor(() => cards('AT-HWE2'), (c) => c.length >= 1 && c[0].st === 'failed', 10000);
  ok('3-6 HappyWan 편집 영상 2개 → 보내지 않음(이유 · 과금 없음)', (await req('AT-HWE2')).length === 0 && (w.some((m) => /비디오 2개/.test(m)) || (he2?.[0]?.charged === 'none' && /1개만/.test(he2[0].err))), { w, he2 });

  // 3-7 응답이 맨 위 모양이어도(모델 페이지 스키마) 읽는다
  await fakeSet({ atlasWrap: 'top', atlasColonIds: true });
  await clear(); await setS({ model: 'magi-2', mode: 'text_to_video', ratio: '1:1', duration: 5 });
  await send('AT-TOP 맨 위 모양');
  const top = (await settle('AT-TOP'))[0];
  ok('3-7 맨 위 모양 응답 · 콜론 섞인 번호(pred:…) → 카드 번호 atlas-pred~… · 성공', top && top.st === 'succeeded' && top.task.startsWith('atlas-pred~'), top);
  await fakeSet({ atlasWrap: 'data', atlasColonIds: false });

  // 3-8 생성 실패(콘텐츠 검수 1039) · 만들기 거절(402 잔액)
  await send('AT-FAIL ATLASFAIL');
  const fl = (await settle('AT-FAIL'))[0];
  ok('3-8 실패 1039 → 카드 실패 · atlas_1039 · 과금 없음', fl && fl.st === 'failed' && /atlas_1039/.test(fl.err) && fl.charged === 'none', fl);
  const flText = await S(`const T = await import('/src/lib/translate-error.ts'); const pr = S.getState().projects.find(x => x.id === ${JSON.stringify(pid)}); const m = pr.messages.find(x => (x.promptText || '').includes('AT-FAIL')); return T.translateError(m.error, { model: m.usedSettings.model, atlas: true });`);
  ok('3-8 카드 글: 콘텐츠 검수 · 청구 없음', /콘텐츠 검수/.test(flText) && /청구 없음/.test(flText), flText);
  await fakeSet({ atlasBodyCode: 1039 });
  await send('AT-BODY 몸통 코드');
  const fb = (await settle('AT-BODY'))[0];
  const tb = await S(`const T = await import('/src/lib/translate-error.ts'); const pr = S.getState().projects.find(x => x.id === ${JSON.stringify(pid)}); const m = pr.messages.find(x => (x.promptText || '').includes('AT-BODY')); return T.translateError(m.error, { model: m.usedSettings.model, atlas: m.via === 'atlas' });`);
  ok('3-8 HTTP 200 + 몸통 code 1039(번호 없음) → 카드 실패 · 과금 없음 · "콘텐츠 검수" · 서버 그대로', fb && fb.st === 'failed' && fb.charged === 'none' && !fb.task && /콘텐츠 검수/.test(tb) && (await j('/api/personal/status')).st === 200, { fb, tb });
  await fakeSet({ atlas402: 1 });
  await send('AT-402 잔액');
  const f402 = (await settle('AT-402'))[0];
  const t402 = await S(`const T = await import('/src/lib/translate-error.ts'); const pr = S.getState().projects.find(x => x.id === ${JSON.stringify(pid)}); const m = pr.messages.find(x => (x.promptText || '').includes('AT-402')); return T.translateError(m.error, { model: m.usedSettings.model, atlas: m.via === 'atlas' });`);
  ok('3-8 402 → 카드 실패 · 과금 없음 · "잔액이 부족해요"', f402 && f402.st === 'failed' && f402.charged === 'none' && /잔액이 부족/.test(t402), { f402, t402 });

  // 3-9 취소 — Atlas 는 취소가 없다: 카드는 그대로 돌고 이유가 뜬다
  await fakeSet({ atlasPendMs: 500, atlasRunMs: 9000 });
  await send('AT-CXL 취소 시험');
  const cx = await waitFor(() => cards('AT-CXL'), (c) => c[0]?.task, 15000);
  const cxMsg = await S(`let msg = ''; const h = (e) => { msg = e.detail.message; }; window.addEventListener('seedance:cancel-failed', h); const pr = S.getState().projects.find(x => x.id === ${JSON.stringify(pid)}); const m = pr.messages.find(x => x.taskId === ${JSON.stringify(cx?.[0]?.task || '')}); await S.getState().cancelTask(pr.id, m.id, m.taskId); window.removeEventListener('seedance:cancel-failed', h); return msg;`);
  ok('3-9 취소 → "Atlas Cloud 는 … 취소하는 기능이 없어요" · 카드는 계속', /취소하는 기능이 없어요/.test(cxMsg || '') && (await cards('AT-CXL'))[0].st !== 'failed', cxMsg);

  // 3-10 길을 원천으로 바꿔도 Atlas 카드는 Atlas 에서 끝난다 · 원천 길에서는 MAGI-2 를 막는다
  await main.ev(`document.querySelector('[data-personal-keys-card] [data-route="direct"]').click(); 1`);
  await waitFor(() => S(`return S.getState().personalRoute;`), (v) => v === 'direct', 15000);
  const cxDone = (await settle('AT-CXL', 1, 40000))[0];
  ok('3-10 원천 길로 바꾼 뒤에도 그 카드는 Atlas 에서 성공', cxDone && cxDone.st === 'succeeded', cxDone);
  w = await send('AT-DIRECT-MAGI 막혀야 함');
  ok('3-10 원천 길에서 MAGI-2 → 보내지 않고 "Atlas Cloud 로만"', w.some((m) => /Atlas Cloud 로만/.test(m)) && (await req('AT-DIRECT-MAGI')).length === 0, w);
  // 다시 Atlas 길 — 옴니는 막는다
  await main.ev(`document.querySelector('[data-personal-keys-card] [data-route="atlas"]').click(); 1`);
  await waitFor(() => S(`return S.getState().personalRoute;`), (v) => v === 'atlas', 15000);
  await clear(); await setS({ model: 'gemini-omni-1.2-flash', mode: 'text_to_video', ratio: '16:9', duration: 5 });
  w = await send('AT-OMNI 막혀야 함');
  ok('3-10 Atlas 길에서 옴니 → 보내지 않고 이유', w.some((m) => /Atlas Cloud 로 보낼 수 없어요/.test(m)), w);

  // 3-12 Atlas 로 만든 카드를 원천 길에서 재생성 · 재사용 — 카드에 남은 것은 앱 기준 설정과 원래 글([Image 1] 알약)이라, 그때의 길 모양으로 새로 만든다.
  //      Atlas 용 글(@Image1) · Atlas 칸(reference_images · 슬래시 모델 id)이 원천으로 새면 안 된다. MAGI-2 카드는 원천 길에서 이유를 띄우고 막힌다.
  const bpSave = await post('/api/personal/keys', { byteplus: 'personal-bp-test-key-0001' });
  ok('3-12 원천 길용 본인 BytePlus 키 저장', bpSave.j?.results?.byteplus?.saved === true, bpSave.j?.results?.byteplus);
  await clear(); await setS({ model: 'dreamina-seedance-2-0-260128', mode: 'multimodal_reference', ratio: '16:9', duration: 5, resolution: '720p' });
  await add('image_url', 'reference_image', cA, 'a.png');
  await send('AT-RE [Image 1] 의 고양이가 지붕 위를 뛴다');
  const reA = (await settle('AT-RE'))[0];
  const reAtlasReq = (await req('AT-RE'))[0];
  ok('3-12 Atlas 카드(2.0 레퍼런스) — bytedance/seedance-2.0/reference-to-video · 글은 원천과 같은 [Image 1]', reA?.st === 'succeeded' && reA.task.startsWith('atlas-')
    && reAtlasReq?.model === 'bytedance/seedance-2.0/reference-to-video' && reAtlasReq.reference_images?.length === 1 && /\[Image 1\]/.test(reAtlasReq.prompt), { reA, reAtlasReq });
  await main.ev(`document.querySelector('[data-personal-keys-card] [data-route="direct"]').click(); 1`);
  await waitFor(() => S(`return S.getState().personalRoute;`), (v) => v === 'direct', 15000);
  const bpSeen = async () => (await (await fetch(FAKE + '/__seen')).json()).filter((p) => String((p.content || []).find((c) => c.type === 'text')?.text || '').includes('AT-RE'));
  const atlasBefore = (await seen()).length;
  ok('3-12 원천 길에서 재생성 버튼', await waitFor(() => main.ev(`(() => { const b = document.querySelector('#msg-${reA?.id} button[title^="재생성"]'); if (!b || b.disabled) return false; b.click(); return true; })()`), (v) => v === true, 20000, 1000));
  const bpReq = (await waitFor(bpSeen, (r) => r.length >= 1, 30000))[0];
  const bpText = String((bpReq?.content || []).find((c) => c.type === 'text')?.text || '');
  const bpImgs = (bpReq?.content || []).filter((c) => c.type === 'image_url');
  ok('3-12 재생성 → BytePlus 원천 모양(모델 id · content · [Image 1] · 레퍼런스 R2 주소) · Atlas 칸 없음',
    bpReq && bpReq.model === 'dreamina-seedance-2-0-260128' && /\[Image 1\]/.test(bpText) && !/@Image/.test(bpText) && bpImgs.length === 1 && /^http/.test(bpImgs[0].image_url?.url) && bpImgs[0].role === 'reference_image'
    && !('reference_images' in bpReq) && !('aspect_ratio' in bpReq) && !('prompt' in bpReq) && bpReq.ratio === '16:9' && bpReq.resolution === '720p', bpReq);
  ok('3-12 그 재생성은 Atlas 로 나가지 않음', (await seen()).length === atlasBefore, (await seen()).length - atlasBefore);
  const reB = await waitFor(() => cards('AT-RE'), (c) => c.length >= 2 && c.every((x) => x.st === 'succeeded' || x.st === 'failed'), 40000, 1000);
  const reNew = (reB || []).find((x) => x.id !== reA?.id);
  ok('3-12 새 카드는 원천 작업 번호(cgt-) · 성공 · 보낸 길 표시 없음', reNew && !reNew.task.startsWith('atlas-') && reNew.task.startsWith('cgt-') && reNew.st === 'succeeded' && !reNew.via, reNew);
  // 재사용 — 작성 칸 · 패널에 앱 기준 설정 · 레퍼런스가 돌아온다
  await clear(); await setS({ model: 'happywan', mode: 'text_to_video', ratio: '9:16', duration: 7 });
  await main.ev(`document.querySelector('#msg-${reA?.id} button[title="프롬프트 재사용"]').click(); 1`);
  const reused = await waitFor(() => S(`const pr = S.getState().projects.find(x => x.id === ${JSON.stringify(pid)}); return JSON.stringify({ model: pr.settings.model, mode: pr.settings.mode, ratio: pr.settings.ratio, n: pr.assets.length, draft: pr.draftPrompt || pr.draft || '' });`).then(JSON.parse), (r) => r.model === 'dreamina-seedance-2-0-260128' && r.n === 1, 20000, 1000);
  ok('3-12 재사용 → 모델 · 모드 · 비율 · 레퍼런스 1장이 앱 기준 값으로 돌아옴', reused?.model === 'dreamina-seedance-2-0-260128' && reused.mode === 'multimodal_reference' && reused.ratio === '16:9' && reused.n === 1, reused);
  const editorText = await main.ev(`(document.querySelector('[contenteditable="true"]')?.textContent || '')`);
  ok('3-12 작성 칸 글은 원래 글(Atlas 용 @Image1 아님)', /고양이가 지붕 위를 뛴다/.test(editorText) && !/@Image/.test(editorText), editorText.slice(0, 120));
  // MAGI-2 카드를 원천 길에서 재생성 → 이유(Atlas Cloud 로만) · 아무 데도 안 나감
  const atlasBefore2 = (await seen()).length;
  await main.ev(`(() => { const b = document.querySelector('#msg-${mtc?.id} button[title^="재생성"]'); b && b.click(); return 1; })()`);
  const toast = await waitFor(() => main.ev(`document.body.innerText.includes('Atlas Cloud 로만')`), (v) => v === true, 15000);
  await sleep(2000);
  ok('3-12 MAGI-2 카드 재생성(원천 길) → "Atlas Cloud 로만" · 요청 없음', toast === true && (await seen()).length === atlasBefore2, { toast, extra: (await seen()).length - atlasBefore2 });
  await main.ev(`document.querySelector('[data-personal-keys-card] [data-route="atlas"]').click(); 1`);
  await waitFor(() => S(`return S.getState().personalRoute;`), (v) => v === 'atlas', 15000);

  // 3-13 @이름 어셋(라이브러리) — Atlas 길 MAGI-2 레퍼런스: 패널 사진 1 + 어셋 사진 2 → reference_images 3(R2 주소) ·
  //      글은 [Image 1] → @Image1, @Bora → @Image2 @Image3(띄어 씀 — atlasSpacedTags). 어셋 사진도 R2 로 올라가 주소로 나간다.
  await fakeSet({ atlasPendMs: 500, atlasRunMs: 1500 });
  const libOf = async (f, name) => (await (await fetch(API + '/api/library', { method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'x-filename': encodeURIComponent(name) }, body: fs.readFileSync(f) })).json()).libId;
  const lB = await libOf(R('B.png'), 'b.png'), lC = await libOf(R('C.png'), 'c.png');
  const thumb = 'data:image/png;base64,iVBORw0KGgo=';
  const elId = await S(`const st = S.getState(); const cid = st.createCollection('Atlas 시험'); st.setProjectCollection(${JSON.stringify(pid)}, cid);
    st.addElementAsset({ collectionId: cid, category: 'character', name: 'Bora', description: '', images: [{ id: 'bora-1', libId: ${JSON.stringify(lB)}, thumbnailUrl: ${JSON.stringify(thumb)}, file_name: 'b.png' }, { id: 'bora-2', libId: ${JSON.stringify(lC)}, thumbnailUrl: ${JSON.stringify(thumb)}, file_name: 'c.png' }] });
    return S.getState().elementAssets.find(a => a.name === 'Bora')?.id || '';`);
  ok('3-13 어셋 Bora(사진 2장) 만듦', !!(lB && lC && elId), { lB, lC, elId });
  await clear(); await setS({ model: 'magi-2', mode: 'multimodal_reference', duration: 5, ratio: '16:9' });
  await add('image_url', 'reference_image', cA, 'a.png');
  w = await send(`AT-ELEM [Image 1] 의 거리에서 <span class="element-pill" data-element-id="${elId}" data-name="Bora" contenteditable="false">@Bora</span> 가 걷는다`);
  const el = (await waitFor(() => req('AT-ELEM'), (r) => r.length >= 1, 30000))[0];
  ok('3-13 MAGI-2 + @어셋: reference_images 3(모두 R2 주소) · @Image1 · @Bora → @Image2 @Image3 · @Bora 글자 안 나감',
    el && el.model === 'sand-ai/magi-2/reference-to-video' && el.reference_images?.length === 3 && el.reference_images.every((u) => /^http/.test(u))
    && /@Image1\b/.test(el.prompt) && /@Image2 @Image3\b/.test(el.prompt) && !/Bora/.test(el.prompt), { el, w });
  const elc = await waitFor(() => S(`const pr = S.getState().projects.find(x => x.id === ${JSON.stringify(pid)}); const m = pr.messages.find(x => (x.promptText || '').includes('AT-ELEM')); return m ? JSON.stringify({ st: m.status, n: (m.usedElementImages || []).length }) : '';`).then((s) => (s ? JSON.parse(s) : null)), (c) => c && (c.st === 'succeeded' || c.st === 'failed'), 30000, 700);
  ok('3-13 카드 성공 · 어셋 사진 2장 기록(재사용 · 받은 영상에서 되살릴 때 쓴다)', elc?.st === 'succeeded' && elc.n === 2, elc);

  // 3-14 BytePlus 에셋 ID(asset://) — Atlas 는 모른다: 'URL / Asset ID로 추가' 칸이 Atlas 길에서는 안 보이고(원천 길에서는 보임),
  //      원천 길에서 넣어 둔 칸이 남은 채 Atlas 로 보내면 보내지 않고 이유를 말한다.
  await clear(); await setS({ model: 'dreamina-seedance-2-0-260128', mode: 'multimodal_reference', ratio: '16:9', duration: 5, resolution: '720p' });
  const assetIdBox = () => main.ev(`[...document.querySelectorAll('label')].some(l => (l.textContent || '').includes('URL / Asset ID'))`);
  await main.ev(`document.querySelector('[data-personal-keys-card] [data-route="direct"]').click(); 1`);
  await waitFor(() => S(`return S.getState().personalRoute;`), (v) => v === 'direct', 15000);
  const boxDirect = await waitFor(assetIdBox, (v) => v === true, 10000);
  await main.ev(`document.querySelector('[data-personal-keys-card] [data-route="atlas"]').click(); 1`);
  await waitFor(() => S(`return S.getState().personalRoute;`), (v) => v === 'atlas', 15000);
  const boxAtlas = await waitFor(assetIdBox, (v) => v === false, 10000);
  ok('3-14 "URL / Asset ID로 추가" 칸: 원천 길엔 보이고 Atlas 길엔 숨김(같은 시댄스 2.0 레퍼런스)', boxDirect === true && boxAtlas === false, { boxDirect, boxAtlas });
  const assetUri = 'asset://asset-20261209120000-abcde';
  const isUri = await S(`const B = await import('/src/lib/byteplus-asset.ts'); S.getState().addAsset(${JSON.stringify(pid)}, { type: 'image_url', url: ${JSON.stringify(assetUri)}, role: 'reference_image', file_name: ${JSON.stringify(assetUri.slice(8))} }); return B.isAssetUri(${JSON.stringify(assetUri)});`);
  w = await send('AT-ASSETID [Image 1] 의 인물이 웃는다');
  ok('3-14 에셋 ID 칸이 남은 채 Atlas 로 → 보내지 않고 "BytePlus 에셋 ID" 이유 · 요청 없음', isUri === true && w.some((m) => /Atlas Cloud 에는 BytePlus 에셋 ID/.test(m)) && (await req('AT-ASSETID')).length === 0, { isUri, w });

  // 3-15 영상 받기 — 결과가 atlascloud.ai 가 아닌 https CDN 에 있어도, Atlas 응답에서 배운 그 호스트는 받기 허용(껐다 켜도 — 파일).
  //      모르는 호스트 · 비슷한 이름(evilatlascloud.ai · atlascloud.ai.invalid)은 403. 원본 링크는 Atlas 13일 · 원천 20시간. 파일 이름에 콜론 없음.
  //      (가짜 CDN 이름은 .invalid — 서버의 확인 요청은 어디에도 닿지 않고 502 로 끝난다. 허용이면 403 이 아니다.)
  await clear(); await setS({ model: 'magi-2', mode: 'text_to_video', ratio: '16:9', duration: 5 });
  await send('AT-CDN ATLASCDN 다른 CDN 의 결과');
  const cdn = (await settle('AT-CDN'))[0];
  ok('3-15 결과 주소가 다른 https CDN — 카드 성공 · 그 주소 그대로', cdn?.st === 'succeeded' && cdn.video.startsWith('https://cdn-fw-atlas.invalid/'), cdn);
  const dl = async (u) => (await fetch(`${API}/api/download?check=1&url=${encodeURIComponent(u)}`)).status;
  const dlLearned = await dl('https://cdn-fw-atlas.invalid/v/x.mp4'), dlOther = await dl('https://other-fw-atlas.invalid/v/x.mp4');
  const dlLook = await dl('https://evilatlascloud.ai/v/x.mp4'), dlLook2 = await dl('https://static.atlascloud.ai.invalid/v/x.mp4');
  ok('3-15 받기: 응답에서 배운 호스트는 통과(403 아님) · 모르는 호스트 · 비슷한 이름은 403', dlLearned !== 403 && dlOther === 403 && dlLook === 403 && dlLook2 === 403, { dlLearned, dlOther, dlLook, dlLook2 });
  const hostsFile = path.join(ROOT, 'cache', 'atlas-result-hosts.json');
  const hostsSaved = fs.existsSync(hostsFile) ? fs.readFileSync(hostsFile, 'utf8') : '';
  ok('3-15 배운 호스트는 파일에 남음(앱을 껐다 켜도 받기 허용)', /"cdn-fw-atlas\.invalid"/.test(hostsSaved), hostsSaved);
  const alive = await S(`const C = await import('/src/components/ChatArea.tsx'); const D = 86400000, n = Date.now();
    return JSON.stringify([C.originMaybeAlive({ endTime: n - 3 * D, taskId: 'atlas-p1' }), C.originMaybeAlive({ endTime: n - 14 * D, taskId: 'atlas-p1' }),
      C.originMaybeAlive({ endTime: n - 3 * D, taskId: 'cgt-20261209000000-abcde' }), C.originMaybeAlive({ endTime: n - 3600000, taskId: 'cgt-20261209000000-abcde' })]);`).then(JSON.parse);
  ok('3-15 원본 링크로 받기: Atlas 3일 ✓ · 14일 ✗ · 원천 3일 ✗ · 1시간 ✓', JSON.stringify(alive) === '[true,false,false,true]', alive);
  const fname = await S(`return M.downloadFilenameFor({ taskId: 'atlas-pred~ab12', usedSettings: { model: 'magi-2' }, videoUrl: 'https://cdn-fw-atlas.invalid/v/x.mp4' });`);
  ok('3-15 받은 파일 이름: Windows 금지 글자 없음 · sandai · .mp4', typeof fname === 'string' && !/[:\\/*?"<>|]/.test(fname) && /sandai/.test(fname) && /\.mp4$/.test(fname), fname);

  // 3-16 받은 영상 끌어다 놓기(프롬프트 불러오기) — 3-3 의 MAGI-2 레퍼런스 카드로 받은 영상을 만들어(영상 끝 암호화 free 상자 — electron/main.cjs 와 같은 모양)
  //      화면의 '그때 설정 그대로' 칸에 놓는다. 원천 길에서는 모델 · 레퍼런스 4개 · 원래 글([Image N])이 돌아오고 안내에 '못 보냄',
  //      Atlas 길로 바꿔 그 작성 칸 그대로 보내면 @Image1 로 바뀌어 같은 레퍼런스 4개가 나간다.
  const boxKey = Buffer.from(/SETTINGS_KEY_HEX = '([0-9a-f]{64})'/.exec(fs.readFileSync(path.join(REPO, 'src', 'lib', 'settings-box.ts'), 'utf8'))[1], 'hex');
  const settingsBox = (meta) => {
    const iv = crypto.randomBytes(12); const c = crypto.createCipheriv('aes-256-gcm', boxKey, iv);
    const sealed = Buffer.concat([c.update(Buffer.from(JSON.stringify(meta), 'utf8')), c.final(), c.getAuthTag()]);
    const body = Buffer.concat([Buffer.from('FWSD', 'latin1'), Buffer.from([2]), iv, sealed]);
    const head = Buffer.alloc(8); head.writeUInt32BE(8 + body.length, 0); head.write('free', 4, 'latin1');
    return Buffer.concat([head, body]);
  };
  const meta = JSON.parse(await S(`const B = await import('/src/lib/settings-box.ts'); const pr = S.getState().projects.find(x => x.id === ${JSON.stringify(pid)}); const m = pr.messages.find(x => x.id === ${JSON.stringify(mrc?.id || '')}); return JSON.stringify(await B.buildSettingsPayload(m, { id: pr.id, name: pr.name }, 'harness'));`));
  const restoreFile = Buffer.concat([fs.readFileSync(R('asset-video.mp4')), settingsBox(meta)]).toString('base64');
  await main.ev(`document.querySelector('[data-personal-keys-card] [data-route="direct"]').click(); 1`);
  await waitFor(() => S(`return S.getState().personalRoute;`), (v) => v === 'direct', 15000);
  await clear(); await setS({ model: 'happywan', mode: 'text_to_video', ratio: '9:16', duration: 7 });
  const dropped = await main.ev(`(async () => {
    const bin = atob(${JSON.stringify(restoreFile)}); const u8 = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
    const dt = new DataTransfer(); dt.items.add(new File([u8], 'magi-ref.mp4', { type: 'video/mp4' }));
    document.querySelector('[contenteditable="true"]').dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: dt }));
    let zone = null; for (let i = 0; i < 50 && !zone; i++) { zone = document.querySelector('[data-drop-zone="restore"]'); if (!zone) await new Promise(r => setTimeout(r, 100)); }
    if (!zone) return 'no-zone';
    zone.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
    return 'dropped';
  })()`);
  const restored = await waitFor(() => S(`const pr = S.getState().projects.find(x => x.id === ${JSON.stringify(pid)}); return JSON.stringify({ model: pr.settings.model, mode: pr.settings.mode, dur: pr.settings.duration, n: pr.assets.length, report: document.querySelector('[data-restore-report]')?.textContent || '', editor: document.querySelector('[contenteditable="true"]')?.textContent || '' });`).then(JSON.parse), (r) => r.model === 'magi-2' && r.n === 4 && r.report, 30000, 700);
  ok('3-16 받은 MAGI-2 영상을 "그때 설정 그대로"에 놓음(원천 길) → MAGI-2 · 레퍼런스 4 · 8초 · 원래 글 · 안내에 "못 보냄"',
    dropped === 'dropped' && restored?.model === 'magi-2' && restored.mode === 'multimodal_reference' && restored.dur === 8 && restored.n === 4
    && /AT-MREF/.test(restored.editor) && !/@Image/.test(restored.editor) && /못 보냄/.test(restored.report), { dropped, restored });
  await main.ev(`document.querySelector('[data-personal-keys-card] [data-route="atlas"]').click(); 1`);
  await waitFor(() => S(`return S.getState().personalRoute;`), (v) => v === 'atlas', 15000);
  const mrefBefore = (await req('AT-MREF')).length;
  w = await S(`const w = []; const pr = S.getState().projects.find(x => x.id === ${JSON.stringify(pid)}); const html = document.querySelector('[contenteditable="true"]').innerHTML; await R.sendRequest({ projectId: pr.id, promptHtml: html, settings: pr.settings, assets: pr.assets }, { warn: (m) => w.push(m) }); return JSON.stringify(w);`).then(JSON.parse);
  const again = await waitFor(() => req('AT-MREF'), (r) => r.length > mrefBefore, 30000);
  const ar = again?.[again.length - 1];
  ok('3-16 되살린 작성 칸 그대로 Atlas 길로 → 레퍼런스 2 · 1 · 1 · @Image1 @Image2 @Video1 @Audio1 · 8초',
    again?.length === mrefBefore + 1 && ar.model === 'sand-ai/magi-2/reference-to-video' && ar.reference_images?.length === 2 && ar.reference_videos?.length === 1 && ar.reference_audios?.length === 1
    && /@Image1\b/.test(ar.prompt) && /@Image2\b/.test(ar.prompt) && /@Video1\b/.test(ar.prompt) && /@Audio1\b/.test(ar.prompt) && ar.duration === 8, { w, ar });
  await settle('AT-MREF', 2, 40000);

  // 3-17 앱을 껐다 켜도 진행 중이던 Atlas 카드는 같은 작업 번호로 Atlas 에 이어 묻는다 — 다시 만들지 않는다(두 번 청구 없음).
  await fakeSet({ atlasPendMs: 500, atlasRunMs: 30000 });
  await clear(); await setS({ model: 'magi-2', mode: 'text_to_video', ratio: '16:9', duration: 5 });
  await send('AT-RESTART 껐다 켜기');
  const rs0 = (await waitFor(() => cards('AT-RESTART'), (c) => c[0]?.task && c[0].st === 'running', 20000))?.[0];
  await sleep(2500);   // 작업 번호는 받자마자 디스크에(flushPersist) — 여유
  errsBefore = await main.ev(`JSON.stringify(window.__errs || [])`);
  try { execFileSync('taskkill', ['/T', '/F', '/PID', String(appProc.pid)], { stdio: 'ignore' }); } catch { /* 이미 끝남 */ }
  await sleep(800); killAppPort();
  const down = await waitFor(() => fetch(API + '/api/personal/status').then(() => false, () => true), (v) => v === true, 20000, 500);
  appProc = launch('app-2', ELECTRON, [path.join(HARNESS, 'fakes', 'app-personal.cjs')], appEnv);
  const st3 = await waitFor(() => j('/api/personal/status').then((r) => r.j), (s) => s && !s.pending, 150000, 1000);
  main = null;
  for (let i = 0; i < 120 && !main; i++) { try { main = await connect(P.cdp, (t) => t.url.includes(`:${P.app}/`) && !t.url.includes('mini')); } catch { await sleep(1000); } }
  if (main) {
    await waitFor(() => S(`return S.getState()._hasHydrated === true;`), (v) => v === true, 90000, 1000);
    await main.ev(`window.__errs = []; window.addEventListener('error', (e) => window.__errs.push('error: ' + (e.message || e.error))); window.addEventListener('unhandledrejection', (e) => window.__errs.push('rejection: ' + (e.reason && (e.reason.message || e.reason)))); 1`);
  }
  ok('3-17 앱을 끄고(진행 중 카드 하나) 다시 켬 · 길 · 키 그대로', rs0 && down === true && !!main && st3?.route === 'atlas' && st3?.atlas?.set === true, { rs0, down, main: !!main, route: st3?.route });
  const rs1 = main ? (await settle('AT-RESTART', 1, 90000))?.[0] : null;
  ok('3-17 다시 켠 뒤 같은 카드가 같은 작업 번호로 Atlas 에서 성공 · 만들기 요청은 그대로 1번', rs1?.st === 'succeeded' && rs1.task === rs0?.task && (await req('AT-RESTART')).length === 1, { rs0, rs1, creates: (await req('AT-RESTART')).length });
  await fakeSet({ atlasPendMs: 500, atlasRunMs: 1500 });

  // ── 고른 키만 쓴다(사용자 12/9 "키를 골랐을 때 선택한 키만 쓰여야 · 중복 요청 안 됨 · 막 스위칭해도 딱딱 전송") ──
  const clickRoute = (r, where = '[data-personal-keys-card]') => main.ev(`(() => { const b = document.querySelector('${where} [data-route="${r}"]'); if (!b) return false; b.click(); return true; })()`);
  const routeIs = (r) => waitFor(() => S(`return S.getState().personalRoute;`), (v) => v === r, 15000);
  const bpSeenTag = async (tag) => (await (await fetch(FAKE + '/__seen')).json()).filter((p) => String((p.content || []).find((c) => c.type === 'text')?.text || '').includes(tag));
  const refreshKeys = () => S(`await (await import('/src/lib/personal-keys.ts')).refreshPersonalKeyStatus(); return 1;`);

  // 3-18 키 창 — 고른 길의 키 칸만: Atlas 길 = Atlas · R2 / 원천 길 = BytePlus · R2 · HappyWan · Gemini. 다른 길의 저장된 키는 지우지 않고 '쉬는 키' 로만 보인다.
  const dialogInputs = () => main.ev(`JSON.stringify([...document.querySelectorAll('[data-personal-keys-dialog] [data-key-input]')].map(e => e.getAttribute('data-key-input')).filter(x => !x.startsWith('r2-') || x === 'r2-endpoint'))`).then(JSON.parse);
  const resting = () => main.ev(`document.querySelector('[data-personal-keys-dialog] [data-resting-keys]')?.textContent || ''`);
  await main.ev(`(async () => { (await import('/src/lib/personal-keys.ts')).openPersonalKeys(); return 1; })()`);
  const dlgAtlas = await waitFor(dialogInputs, (v) => Array.isArray(v) && v.includes('atlas'), 10000);
  const restAtlas = await resting();
  ok('3-18 키 창(Atlas 길): Atlas · R2 칸만 — BytePlus · HappyWan · Gemini 칸 없음 · 저장된 BytePlus 키는 "쉬는 키"', JSON.stringify(dlgAtlas) === '["atlas","r2-endpoint"]' && /BytePlus ••••0001/.test(restAtlas), { dlgAtlas, restAtlas });
  await clickRoute('direct', '[data-personal-keys-dialog]'); await routeIs('direct');
  const dlgDirect = await waitFor(dialogInputs, (v) => Array.isArray(v) && v.includes('byteplus'), 10000);
  const restDirect = await resting();
  // MiniMax 칸(26.12.12~)도 원천 길에만 — HappyWan 다음.
  ok('3-18 키 창(원천 길): BytePlus · R2 · HappyWan · MiniMax · Kling(26.12.15~) · FLUX · Meta · Gemini 칸 — Atlas 칸 없음 · 저장된 Atlas 키는 "쉬는 키"', JSON.stringify(dlgDirect) === '["byteplus","r2-endpoint","happywan-key","happywan-base","minimax","kling","bfl","meta","gemini"]' && /Atlas Cloud ••••0001/.test(restDirect), { dlgDirect, restDirect });
  const keysKept = (await j('/api/personal/status')).j;
  ok('3-18 길을 바꿔도 다른 길의 키는 지워지지 않음', keysKept?.byteplus?.set === true && keysKept?.atlas?.set === true, { bp: keysKept?.byteplus, atlas: keysKept?.atlas });
  await main.ev(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); 1`);
  await waitFor(() => main.ev(`!document.querySelector('[data-personal-keys-dialog]')`), (v) => v === true, 5000);

  // 3-19 서버가 막는다 — 고른 길이 아닌 곳으로 '만들기' 는 409 route_mismatch(청구 없음 · 아무 데도 안 나감). 조회는 막지 않는다.
  const bpBefore = (await (await fetch(FAKE + '/__seen')).json()).length;
  const gAt0 = (await seen()).length;
  const rAt = await post('/api/atlas/tasks', { model: 'sand-ai/magi-2/text-to-video', prompt: 'AT-GUARD-AT', duration: 5, aspect_ratio: '16:9' });
  ok('3-19 원천 길: Atlas 로 만들기 → 409 route_mismatch · 청구 없음 · Atlas 에 안 나감', rAt.st === 409 && rAt.j?.error?.code === 'route_mismatch' && rAt.j?.charged === 'none' && (await seen()).length === gAt0, rAt);
  const qOld = await j(`/api/atlas/tasks/${mtc?.task}`);
  ok('3-19 원천 길에서도 Atlas 카드 조회는 됨(이미 낸 영상은 받아야)', qOld.st === 200 && qOld.j?.status === 'succeeded', { st: qOld.st, status: qOld.j?.status });
  await clickRoute('atlas'); await routeIs('atlas');
  const rBp = await post('/api/byteplus/tasks', { model: 'dreamina-seedance-2-0-260128', content: [{ type: 'text', text: 'AT-GUARD-BP' }], ratio: '16:9', duration: 5, resolution: '720p' });
  const rHw = await post('/api/happywan/tasks', { model: 'happywan', input: { prompt: 'AT-GUARD-HW' }, parameters: { resolution: '720P' } });
  const rGm = await post('/api/gemini/generate', { model: 'gemini-omni-1.2-flash', prompt: 'AT-GUARD-GM' });
  ok('3-19 Atlas 길: BytePlus · 알리바바 · Google 로 만들기 → 셋 다 409 route_mismatch · 청구 없음 · BytePlus 에 안 나감',
    rBp.st === 409 && rBp.j?.error?.code === 'route_mismatch' && rBp.j?.charged === 'none' && rHw.st === 409 && rHw.j?.error?.code === 'route_mismatch'
    && rGm.st === 409 && rGm.j?.code === 'route_mismatch' && (await (await fetch(FAKE + '/__seen')).json()).length === bpBefore, { rBp, rHw, rGm });
  const tGuard = await S(`const T = await import('/src/lib/translate-error.ts'); return T.translateError('route_mismatch: 지금 보내는 길이 Atlas Cloud 라서 원천 API(BytePlus · 알리바바 · Google)로는 보내지 않았어요(청구 없음).', { model: 'dreamina-seedance-2-0-260128' });`);
  ok('3-19 카드 글: 코드 없이 그 안내 그대로', /^지금 보내는 길이 Atlas Cloud/.test(tGuard), tGuard);

  // 3-20 키를 확인하는 사이(가짜 Atlas 가 2초 늦게 답함) 길을 바꾸면 — 거절(409)하지 않고 기다렸다 바꾼다 · 키도 저장 · 길은 나중 것.
  await fakeSet({ atlasVerifyDelayMs: 2000 });
  const pKey = post('/api/personal/keys', { atlas: 'apikey-atlas-test-0002' });
  await sleep(300);
  const pRoute = post('/api/personal/keys', { route: 'direct' });
  const [kr, rr] = await Promise.all([pKey, pRoute]);
  await fakeSet({ atlasVerifyDelayMs: 0 });
  const st5 = (await j('/api/personal/status')).j;
  ok('3-20 키 확인 중에 길 바꾸기 → 기다렸다 바뀜(409 아님) · 새 키 저장 · 길은 원천',
    kr.st === 200 && kr.j?.results?.atlas?.saved === true && rr.st === 200 && rr.j?.results?.route?.saved === true && st5?.route === 'direct' && st5?.atlas?.tail === '0002',
    { kr: kr.j?.results, rr: { st: rr.st, j: rr.j?.results || rr.j }, st5: { route: st5?.route, atlas: st5?.atlas } });
  await refreshKeys(); await routeIs('direct');

  // 3-21 초안 → 본편도 고른 길만 — Atlas 에서 만든 초안을 원천 길에서 본편으로 누르면 카드를 만들지 않고 이유(어디에도 안 나감) · Atlas 길로 바꾸면 그대로 나감.
  await clickRoute('atlas'); await routeIs('atlas');
  await clear(); await setS({ model: 'dreamina-seedance-2-5-260628', mode: 'text_to_video', ratio: '16:9', duration: 5, resolution: '1080p', draft: true, output_format: 'mp4' });
  await send('AT-XDRAFT 길 바꾼 초안');
  const xd = (await settle('AT-XDRAFT'))[0];
  await clickRoute('direct'); await routeIs('direct');
  const finCount = async () => (await seen()).filter((x) => x.model === 'bytedance/seedance-2.5/draft-complete').length;
  const fin0 = await finCount(), bp0 = (await (await fetch(FAKE + '/__seen')).json()).length;
  const pressFinal = () => main.ev(`(() => { const b = document.querySelector('#msg-${xd?.id} [data-draft-final="1080p"]'); if (!b) return false; b.click(); return true; })()`);
  const pressed1 = await waitFor(pressFinal, (v) => v === true, 15000, 500);
  const toast1 = await waitFor(() => main.ev(`document.body.innerText.includes('이 Draft 는 Atlas Cloud 에서 만들어')`), (v) => v === true, 10000);
  await sleep(1500);
  const xdCards = await S(`const pr = S.getState().projects.find(x => x.id === ${JSON.stringify(pid)}); return pr.messages.filter(m => m.draftOf === ${JSON.stringify(xd?.task || '')}).length;`);
  ok('3-21 Atlas 초안 · 원천 길에서 본편 → 이유 · 본편 카드 없음 · Atlas · BytePlus 어디에도 안 나감',
    xd?.st === 'succeeded' && pressed1 === true && toast1 === true && xdCards === 0 && (await finCount()) === fin0 && (await (await fetch(FAKE + '/__seen')).json()).length === bp0, { xd: xd?.st, pressed1, toast1, xdCards });
  await clickRoute('atlas'); await routeIs('atlas');
  await waitFor(pressFinal, (v) => v === true, 15000, 500);
  const xFin = await waitFor(() => S(`const pr = S.getState().projects.find(x => x.id === ${JSON.stringify(pid)}); const m = pr.messages.find(x => x.draftOf === ${JSON.stringify(xd?.task || '')}); return m ? JSON.stringify({ st: m.status, task: m.taskId || '' }) : '';`).then((s) => (s ? JSON.parse(s) : null)), (c) => c && (c.st === 'succeeded' || c.st === 'failed'), 40000, 1000);
  ok('3-21 Atlas 길로 바꾸고 누르면 → draft-complete 1건 · 본편 성공', (await finCount()) === fin0 + 1 && xFin?.st === 'succeeded' && xFin.task.startsWith('atlas-'), xFin);

  // 3-22 막 스위칭 — (가) 길이 바뀐 걸 본 뒤 보내기 6번: 매번 고른 길 한 곳에만 정확히 1건.
  //      (나) 누르자마자 보내기 6번(토글 저장과 보내기가 겹침): 어느 경우든 1건 이하 · 나간 곳과 카드 번호가 같은 길 · 안 나갔으면 '길' 이유. 끝나면 서버 · 화면 · 키 파일의 길이 같다.
  await clear(); await setS({ model: 'dreamina-seedance-2-0-260128', mode: 'text_to_video', ratio: '16:9', duration: 5, resolution: '720p', draft: false });
  const counts = async (tag) => [(await req(tag)).length, (await bpSeenTag(tag)).length];
  const settledRounds = [];
  for (let i = 0; i < 6; i++) {
    const r = i % 2 ? 'atlas' : 'direct';
    await clickRoute(r); await routeIs(r);
    const tag = `AT-SW${i}`;
    const ww = await send(`${tag} 바뀐 뒤 ${r}`);
    await waitFor(() => counts(tag), ([a, b]) => a + b >= 1, 15000);
    await sleep(800);   // 한 건 더 나가는지 본다
    const [a, b] = await counts(tag);
    settledRounds.push({ r, a, b, w: ww });
  }
  ok('3-22(가) 길을 6번 오가며 보냄 → 매번 고른 길 한 곳에만 정확히 1건(중복 없음)', settledRounds.every((x) => (x.r === 'atlas' ? x.a === 1 && x.b === 0 : x.a === 0 && x.b === 1)), settledRounds);
  const raceRounds = [];
  for (let i = 0; i < 6; i++) {
    const r = i % 2 ? 'direct' : 'atlas';
    const tag = `AT-RACE${i}`;
    const [, ww] = await Promise.all([clickRoute(r), send(`${tag} 누르자마자 ${r}`)]);
    raceRounds.push({ r, tag, w: ww });
  }
  await sleep(2000);
  const raceOut = [];
  for (const x of raceRounds) {
    const [a, b] = await counts(x.tag);
    const c = (await waitFor(() => cards(x.tag), (cs) => cs.every((m) => m.st === 'succeeded' || m.st === 'failed'), 30000, 700)) || [];
    raceOut.push({ tag: x.tag, a, b, cards: c.map((m) => ({ st: m.st, task: m.task.slice(0, 10), err: m.err.slice(0, 60) })), w: x.w.map((m) => m.slice(0, 50)) });
  }
  const raceOk = raceOut.every((x) => x.a + x.b <= 1 && x.cards.length <= 1
    && (x.a === 1 ? x.cards[0]?.task.startsWith('atlas-') && x.cards[0].st === 'succeeded'
      : x.b === 1 ? x.cards[0]?.task.startsWith('cgt-') && x.cards[0].st === 'succeeded'
      : (x.w.some((m) => /보내는 길|보내는 사이/.test(m)) || /보내는 길/.test(x.cards[0]?.err || ''))));
  ok('3-22(나) 누르자마자 보내기 6번 → 태그마다 1건 이하 · 나간 곳 = 카드 번호의 길 · 안 나간 것은 "길" 이유', raceOk, raceOut);
  await sleep(1500); await refreshKeys();
  const routeSrv = (await j('/api/personal/status')).j?.route;
  const routeUi = await S(`return S.getState().personalRoute;`);
  const routeFile = JSON.parse(fs.readFileSync(path.join(ROOT, 'user', 'personal-keys.bin'), 'utf8')).route || 'direct';
  ok('3-22 스위칭이 끝난 뒤 서버 · 화면 · 키 파일의 길이 같음', routeSrv === routeUi && routeUi === routeFile, { routeSrv, routeUi, routeFile });
  if (routeUi !== 'atlas') { await clickRoute('atlas'); await routeIs('atlas'); }

  // 3-23 두 번 누름(중복 결제) — 같은 순간 Enter 두 번. 개인판은 보내기 앞에서 서버에 길을 묻는다(await) — 그 사이 두 번째가 잠금을 지나가면 안 된다(12/9 검수).
  await clear(); await setS({ model: 'dreamina-seedance-2-0-260128', mode: 'text_to_video', ratio: '16:9', duration: 5, resolution: '720p', draft: false });
  await main.ev(`(() => { const ed = document.querySelector('[contenteditable="true"]'); ed.innerHTML = 'AT-DBL 같은 순간 두 번'; const k = () => ed.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); k(); k(); return 1; })()`);
  await waitFor(() => req('AT-DBL'), (r) => r.length >= 1, 20000);
  await sleep(2500);
  const dblReq = (await req('AT-DBL')).length, dblCards = (await cards('AT-DBL')).length;
  ok('3-23 같은 순간 Enter 두 번 → 요청 1건 · 카드 1장', dblReq === 1 && dblCards === 1, { dblReq, dblCards });

  // 3-24 본편 버튼을 같은 순간 두 번 — 길 확인(await) 뒤에 '이미 만든 본편' 을 다시 보므로 두 번째는 멈춘다 → draft-complete 1건 · 본편 카드 1장.
  await clear(); await setS({ model: 'dreamina-seedance-2-5-260628', mode: 'text_to_video', ratio: '16:9', duration: 5, resolution: '1080p', draft: true, output_format: 'mp4' });
  await send('AT-DBLDRAFT 본편 두 번');
  const dd = (await settle('AT-DBLDRAFT'))[0];
  const fin1 = await finCount();
  const twice = await waitFor(() => main.ev(`(() => { const b = document.querySelector('#msg-${dd?.id} [data-draft-final="1080p"]'); if (!b) return false; b.click(); b.click(); return true; })()`), (v) => v === true, 15000, 500);
  await waitFor(finCount, (n) => n >= fin1 + 1, 20000);
  await sleep(2500);
  const ddFinals = await S(`const pr = S.getState().projects.find(x => x.id === ${JSON.stringify(pid)}); return pr.messages.filter(m => m.draftOf === ${JSON.stringify(dd?.task || '')}).length;`);
  ok('3-24 본편 버튼 같은 순간 두 번 → draft-complete 1건 · 본편 카드 1장', dd?.st === 'succeeded' && twice === true && (await finCount()) === fin1 + 1 && ddFinals === 1, { dd: dd?.st, twice, finals: (await finCount()) - fin1, ddFinals });

  // 3-25 MiniMax H3 · H3 Highspeed 를 Atlas 로(26.12.14~) — MiniMax 키 없이도 Atlas 길이면 보인다. Highspeed 자리는 Atlas 'H3 Fast'(480p 만 · 5~15초 ·
  //      레퍼런스 비율 adaptive 없음). 소리 끄는 칸이 없어 늘 소리. 원천 길로 돌아가면 예전 한도(MiniMax 키 없으면 숨김).
  const usedOf = (tag) => S(`const pr = S.getState().projects.find(x => x.id === ${JSON.stringify(pid)}); const m = pr.messages.find(x => (x.promptText || '').includes(${JSON.stringify(tag)})); return JSON.stringify(m ? m.usedSettings : null);`).then(JSON.parse);
  const mmCaps = await S(`return JSON.stringify({ key: S.getState().minimaxOn, on: M.modelOnRoute('MiniMax-H3') && M.modelOnRoute('MiniMax-H3-Highspeed'),
    allowed: M.isModelAllowed('MiniMax-H3', { billingProjectKey: '', billingProjects: [] }) && M.isModelAllowed('MiniMax-H3-Highspeed', { billingProjectKey: '', billingProjects: [] }),
    hsRes: M.modelResolutions('MiniMax-H3-Highspeed'), h3Res: M.modelResolutions('MiniMax-H3'), hsDur: M.modelDurationRange('MiniMax-H3-Highspeed'), h3Dur: M.modelDurationRange('MiniMax-H3'),
    audio: M.modelAudioAlways('MiniMax-H3') && M.modelAudioAlways('MiniMax-H3-Highspeed'),
    hsRefAdaptive: M.modelRatiosFor('MiniMax-H3-Highspeed', 'multimodal_reference').includes('adaptive'), h3RefAdaptive: M.modelRatiosFor('MiniMax-H3', 'multimodal_reference').includes('adaptive') });`).then(JSON.parse);
  ok('3-25 Atlas 길: MiniMax 키 없이도 H3 · Highspeed 가 보임 · Highspeed 480p 만 · 5~15초 · H3 768p · 2k · 4~15초 · 늘 소리 · Highspeed 레퍼런스 adaptive 없음',
    mmCaps.key === false && mmCaps.on && mmCaps.allowed && JSON.stringify(mmCaps.hsRes) === '["480p"]' && JSON.stringify(mmCaps.h3Res) === '["768p","2k"]'
    && JSON.stringify(mmCaps.hsDur) === '[5,15]' && JSON.stringify(mmCaps.h3Dur) === '[4,15]' && mmCaps.audio && !mmCaps.hsRefAdaptive && mmCaps.h3RefAdaptive, mmCaps);
  // (가) H3 레퍼런스 — 이미지 · 영상 · 오디오 → refers[{url,type}] · 2K · adaptive · 6초 · 소리 끔으로 둬도 카드는 소리 켬(실제로 나간 대로)
  await clear(); await setS({ model: 'MiniMax-H3', mode: 'multimodal_reference', resolution: '2k', ratio: 'adaptive', duration: 6, generate_audio: false });
  const audioNote = await waitFor(() => main.ev(`document.querySelector('[data-audio-always]')?.textContent || ''`), (v) => /Atlas Cloud/.test(v), 10000);
  ok('3-25 패널: 소리 칸 대신 "Atlas Cloud 로 보내면 소리가 늘" 안내', /Atlas Cloud 로 보내면 소리가 늘/.test(audioNote), audioNote);
  await add('image_url', 'reference_image', cA, 'a.png'); await add('video_url', 'reference_video', cV, 'v.mp4'); await add('audio_url', 'reference_audio', cAu, 'a.wav');
  w = await send('AT-MM1 [Image 1] 의 사람이 [Video 1] 처럼 걷고 [Audio 1] 이 깔린다');
  const mm1 = (await waitFor(() => req('AT-MM1'), (r) => r.length >= 1, 30000))[0];
  ok('3-25(가) H3 레퍼런스: minimax/h3/reference-to-video · 2K · adaptive · 6초 · refers 이미지 · 영상 · 오디오(type 적음 · http) · 소리 칸 없음 · 확장 끔',
    mm1 && mm1.model === 'minimax/h3/reference-to-video' && mm1.resolution === '2K' && mm1.ratio === 'adaptive' && mm1.duration === 6
    && JSON.stringify((mm1.refers || []).map((r) => r.type)) === '["image","video","audio"]' && mm1.refers.every((r) => /^http/.test(r.url))
    && keysOf(mm1) === 'duration,model,prompt,prompt_expansion,ratio,refers,resolution' && mm1.prompt_expansion === false, { mm1: mm1 && keysOf(mm1), w });
  ok('3-25(가) 프롬프트 태그 → reference image 1 · reference video 1 · reference audio 1(원천과 같은 글)', mm1 && /reference image 1/.test(mm1.prompt) && /reference video 1/.test(mm1.prompt) && /reference audio 1/.test(mm1.prompt) && !/\[Image/.test(mm1.prompt), mm1?.prompt);
  const mm1c = (await settle('AT-MM1'))[0];
  const mm1u = await usedOf('AT-MM1');
  ok('3-25(가) 카드 성공 · atlas- · 카드 기록은 소리 켬 · 2k', mm1c && mm1c.st === 'succeeded' && mm1c.task.startsWith('atlas-') && mm1c.via === 'atlas' && /reference image 1/.test(mm1c.api) && mm1u?.generate_audio === true && mm1u?.resolution === '2k', { mm1c, mm1u });
  // (나) Highspeed 첫+끝 — 원천 값(768p · 4초)이 남아 있어도 Atlas H3 Fast 한도(480p · 5초)로 맞춰 나가고 카드도 그 값
  await clear(); await setS({ model: 'MiniMax-H3-Highspeed', mode: 'image_to_video_first_last', resolution: '768p', ratio: '9:16', duration: 4, generate_audio: true });
  await add('image_url', 'last_frame', cB, 'b.png'); await add('image_url', 'first_frame', cA, 'a.png');
  w = await send('AT-MM2 [Start Frame] 에서 [End Frame] 으로 문이 열린다');
  const mm2 = (await waitFor(() => req('AT-MM2'), (r) => r.length >= 1, 30000))[0];
  ok('3-25(나) Highspeed 첫+끝: minimax/h3-fast/image-to-video · 480P · 5초 · adaptive · image · end_image(http · 순서)',
    mm2 && mm2.model === 'minimax/h3-fast/image-to-video' && mm2.resolution === '480P' && mm2.duration === 5 && mm2.ratio === 'adaptive'
    && /^http/.test(mm2.image) && /^http/.test(mm2.end_image) && mm2.image !== mm2.end_image && /the first frame/.test(mm2.prompt) && /the last frame/.test(mm2.prompt), { mm2, w });
  const mm2c = (await settle('AT-MM2'))[0];
  const mm2u = await usedOf('AT-MM2');
  ok('3-25(나) 카드 성공 · 기록은 실제로 나간 480p · 5초', mm2c?.st === 'succeeded' && mm2u?.resolution === '480p' && mm2u?.duration === 5, { st: mm2c?.st, mm2u });
  // (다) Highspeed 레퍼런스에 adaptive 가 남아 있으면 → 기본 비율 16:9 로(H3 Fast 레퍼런스는 adaptive 를 안 받는다)
  await clear(); await setS({ model: 'MiniMax-H3-Highspeed', mode: 'multimodal_reference', resolution: '480p', ratio: 'adaptive', duration: 7 });
  await add('image_url', 'reference_image', cA, 'a.png');
  await send('AT-MM3 [Image 1] 이 웃는다');
  const mm3 = (await waitFor(() => req('AT-MM3'), (r) => r.length >= 1, 30000))[0];
  ok('3-25(다) Highspeed 레퍼런스 adaptive → 16:9 로 · minimax/h3-fast/reference-to-video', mm3 && mm3.model === 'minimax/h3-fast/reference-to-video' && mm3.ratio === '16:9' && mm3.refers?.length === 1, mm3);
  await settle('AT-MM3');
  // (라) 오디오만 → 보내지 않음(이유 · 과금 없음)
  await clear(); await setS({ model: 'MiniMax-H3', mode: 'multimodal_reference', resolution: '768p', ratio: '16:9', duration: 5 });
  await add('audio_url', 'reference_audio', cAu, 'a.wav');
  w = await send('AT-MM4 소리만');
  const mm4 = await waitFor(() => cards('AT-MM4'), (c) => c.length >= 1 && c[0].st === 'failed', 10000);
  ok('3-25(라) 오디오만 → Atlas 에 안 나감 · 이유(이미지나 영상) · 과금 없음', (await req('AT-MM4')).length === 0 && ((mm4?.[0]?.charged === 'none' && /이미지나 영상/.test(mm4[0].err)) || w.length > 0), { w, mm4 });
  // (마) 원천 길로 돌아가면 예전 한도 · MiniMax 키가 없으니 숨김
  await clickRoute('direct'); await routeIs('direct');
  const mmDirect = await S(`return JSON.stringify({ allowed: M.isModelAllowed('MiniMax-H3', { billingProjectKey: '', billingProjects: [] }), hsRes: M.modelResolutions('MiniMax-H3-Highspeed'), hsDur: M.modelDurationRange('MiniMax-H3-Highspeed'), audio: M.modelAudioAlways('MiniMax-H3'), hsRefAdaptive: M.modelRatiosFor('MiniMax-H3-Highspeed', 'multimodal_reference').includes('adaptive') });`).then(JSON.parse);
  ok('3-25(마) 원천 길: MiniMax 키 없음 → 숨김 · Highspeed 480p · 768p · 4~15초 · 소리 켬/끔 · 레퍼런스 adaptive 있음(예전 그대로)',
    mmDirect.allowed === false && JSON.stringify(mmDirect.hsRes) === '["480p","768p"]' && JSON.stringify(mmDirect.hsDur) === '[4,15]' && mmDirect.audio === false && mmDirect.hsRefAdaptive === true, mmDirect);
  await clickRoute('atlas'); await routeIs('atlas');

  // 3-26 Muse Video 2 를 Atlas 로(27.1.2~) — Meta 키 없이 Atlas 키 하나로 · 넣는 영상은 서버가 맞춰 보냄(가짜 Atlas 가 받아 재 본다) · 이어 만들기는 없음 · 받기는 Atlas 주소로
  const MV = 'muse-video-2.0';
  const museOf = async (tag) => ((await (await fetch(FAKE + '/__atlas')).json()).muse || []).filter((x) => String(x.prompt || '').includes(tag));
  const clip = (f, size, fps, sec, more = []) => { const out = path.join(ROOT, f); execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', `testsrc2=s=${size}:r=${fps}:d=${sec}`, ...more, '-c:v', 'libx264', '-g', '24', '-pix_fmt', 'yuv420p', out]); return out; };
  const cHd = await cacheOf(clip('mu-hd30.mp4', '1920x1080', 30, 5, ['-f', 'lavfi', '-i', 'sine=frequency=440:duration=5', '-c:a', 'aac']), 'mu-hd30.mp4'), cVert = await cacheOf(clip('mu-vert.mov', '1080x1920', 60, 6.4), 'mu-vert.mov');
  const c2s = await cacheOf(clip('mu-2s.mp4', '1280x720', 24, 2), 'mu-2s.mp4'), cLong = await cacheOf(clip('mu-long.mp4', '1920x1080', 30, 25), 'mu-long.mp4');
  const measured = () => waitFor(() => S(`return S.getState().projects.find(x => x.id === ${JSON.stringify(pid)}).assets.filter(a => a.type !== 'image_url').every(a => Number(a.durationSec) > 0);`), (v) => v === true, 15000);
  const exact = (v, w0, h0) => !!v && v.width === w0 && v.height === h0 && Math.abs(v.fps - 24) < 0.001 && !v.rotate;
  const see = await S(`return JSON.stringify({ meta: S.getState().metaOn, on: M.isModelAllowed('${MV}', { billingProjectKey: '', billingProjects: [] }), modes: M.modelModes('${MV}') });`).then(JSON.parse);
  ok('3-26 Atlas 길: Meta 키가 없어도 Muse 가 보임 · 모드 셋(이어 만들기 없음)', see.meta === false && see.on === true && see.modes.join() === 'text_to_video,multimodal_reference,edit_video', see);
  // (가) 글 → 영상
  await clear(); await setS({ model: MV, mode: 'text_to_video', resolution: '720p', ratio: '21:9', duration: 4 });
  w = await send('AT-MU1 바닷가의 여우');
  const mu1 = (await waitFor(() => req('AT-MU1'), (r) => r.length >= 1, 20000))[0];
  ok('3-26(가) 글→영상: meta/muse-video-2/text-to-video · 4초 · 21:9 · 다른 칸 없음', mu1 && mu1.model === 'meta/muse-video-2/text-to-video' && mu1.duration === 4 && mu1.aspect_ratio === '21:9' && keysOf(mu1) === 'aspect_ratio,duration,model,prompt', { mu1, w });
  const mu1c = (await settle('AT-MU1'))[0];
  ok('3-26(가) 카드 성공 · atlas- 번호 · 영상 주소는 Atlas 것', mu1c?.st === 'succeeded' && mu1c.task.startsWith('atlas-') && mu1c.via === 'atlas' && mu1c.video.startsWith(FAKE + '/v/'), mu1c);
  // (나) 레퍼런스 — 1080p 30fps 를 1280x720 24fps 로 맞춰 보낸다 · 태그
  await clear(); await setS({ model: MV, mode: 'multimodal_reference', resolution: '720p', ratio: '9:16', duration: 7 });
  await add('image_url', 'reference_image', cA, 'a.png'); await add('video_url', 'reference_video', cHd, 'mu-hd30.mp4'); await add('audio_url', 'reference_audio', cAu, 'a.wav'); await measured();
  const puts0 = (await (await fetch(FAKE + '/__puts')).json()).length;
  w = await send('AT-MU2 [Image 1]이 [Video 1] 처럼 걷고 [Audio 1] 이 깔린다');
  const mu2 = (await waitFor(() => req('AT-MU2'), (r) => r.length >= 1, 60000))[0], mu2v = (await waitFor(() => museOf('AT-MU2'), (r) => r.length >= 1, 20000))[0];
  ok('3-26(나) 레퍼런스: 이미지 · 영상 · 오디오 주소 목록 · @Image1 태그 · 9:16 · 7초', mu2 && mu2.model === 'meta/muse-video-2/reference-to-video' && keysOf(mu2) === 'aspect_ratio,duration,model,prompt,reference_audios,reference_images,reference_videos'
    && mu2.reference_images.length === 1 && mu2.reference_audios.length === 1 && mu2.aspect_ratio === '9:16' && mu2.duration === 7 && /@Image1이 @Video1 처럼 걷고 @Audio1 이/.test(mu2.prompt), { mu2: mu2 && { ...mu2, reference_videos: mu2.reference_videos?.length }, w });
  ok('3-26(나) 넣은 영상이 1280x720 · 24fps 로 나감(1080p 30fps 원본 → 맞춤)', mu2v?.videos.length === 1 && exact(mu2v.videos[0], 1280, 720) && Math.abs(mu2v.videos[0].sec - 5) < 0.2, mu2v?.videos);
  const mu2c = (await settle('AT-MU2'))[0];
  ok('3-26(나) 카드 성공', mu2c?.st === 'succeeded', mu2c);
  // 이 요청 동안 올라간 것 넷 = 이미지 · 오디오 · 영상 원본 · 맞춘 사본. 앞의 셋은 끝나면 지우고, 맞춘 사본은 10분 기억했다가 지운다(×N · 다시 보내기가 또 만들지 않게 — MT_FIT_KEEP_MS).
  const put2 = (await (await fetch(FAKE + '/__puts')).json()).slice(puts0).map((p) => decodeURIComponent(p.path)), fit2 = mu2 ? decodeURIComponent(new URL(mu2.reference_videos[0]).pathname) : '';
  const gone2 = await waitFor(async () => (await (await fetch(FAKE + '/__dels')).json()), (d) => put2.every((k) => k === fit2 || d.includes(k)), 20000);
  ok('3-26(나) 끝나면 R2 의 레퍼런스 원본을 지움(맞추기 전 영상까지 · 맞춘 사본은 10분 뒤)', put2.length === 4 && put2.includes(fit2) && put2.every((k) => k === fit2 || gone2.includes(k)), { put2, fit2, gone: gone2?.slice(-6) });
  // (다) 편집 — 비율 · 길이는 원본을 따른다(세로 60fps 6.4초 → 9:16 · 24fps · 정수 초)
  await clear(); await setS({ model: MV, mode: 'edit_video', resolution: '720p', ratio: '16:9', duration: 12 }); await add('video_url', 'reference_video', cVert, 'mu-vert.mov'); await measured();
  w = await send('AT-MU3 [Video 1] 의 하늘을 노을로 바꾼다');
  const mu3 = (await waitFor(() => req('AT-MU3'), (r) => r.length >= 1, 60000))[0], mu3v = (await waitFor(() => museOf('AT-MU3'), (r) => r.length >= 1, 20000))[0];
  const mu3c = (await settle('AT-MU3'))[0], mu3u = await usedOf('AT-MU3');
  ok('3-26(다) 편집: reference-to-video · 비율 9:16(원본) · 원본에 맞춘 초 · 720x1280 24fps 로 맞춤', mu3 && mu3.model === 'meta/muse-video-2/reference-to-video' && mu3.aspect_ratio === '9:16' && [6, 7].includes(mu3.duration) && exact(mu3v?.videos[0], 720, 1280), { mu3: mu3 && { ...mu3, reference_videos: mu3.reference_videos?.length }, v: mu3v?.videos, w });
  ok('3-26(다) 카드 성공 · 기록은 실제로 나간 초 · 원본 비율', mu3c?.st === 'succeeded' && mu3u?.duration === mu3?.duration && mu3u?.ratio === 'adaptive', { st: mu3c?.st, mu3u });
  // (라) 원천 길에서 골라 둔 이어 만들기가 남아 있음 → 칸 · 안내 · 보내기 막음(첫 모드를 고른 것처럼 보이지 않게)
  await setS({ model: MV, mode: 'extend_video' });
  const why4 = await waitFor(() => main.ev(`document.querySelector('[data-mode-route]')?.textContent || ''`), (v) => /Atlas Cloud/.test(v), 10000);
  const box4 = await main.ev(`document.querySelector('[data-mode-route]')?.parentElement?.textContent || ''`);
  w = await send('AT-MU4 이어서');
  ok('3-26(라) 이어 만들기: 칸에 "사용 불가" · 까닭 · 안 나감', /Extend Video \(사용 불가\)/.test(box4) && /원천 API/.test(why4) && w.some((m) => /Atlas Cloud 에 없어요/.test(m)) && (await req('AT-MU4')).length === 0, { box4: box4.slice(0, 200), w });
  // (마) 안 넣은 번호 · 2초 영상 → 안 나감(Atlas 는 번호가 틀려도 만들어 청구한다)
  await clear(); await setS({ model: MV, mode: 'multimodal_reference', ratio: '16:9', duration: 5 }); await add('image_url', 'reference_image', cA, 'a.png');
  const w5 = await send('AT-MU5 [Image 1] 과 @Image3'), c5 = await cards('AT-MU5');
  ok('3-26(마) 안 넣은 번호를 부름 → 안 나감 · 까닭', (await req('AT-MU5')).length === 0 && /@Image3/.test(JSON.stringify([w5, c5.map((c) => c.err)])), { w5, c5 });
  await clear(); await add('video_url', 'reference_video', c2s, 'mu-2s.mp4'); await measured();
  const w6 = await send('AT-MU6 [Video 1] 처럼'), c6 = await cards('AT-MU6');
  ok('3-26(마) 2초 영상 → 안 나감 · 4초부터', (await req('AT-MU6')).length === 0 && /4/.test(JSON.stringify([w6, c6.map((c) => c.err)])), { w6, c6 });
  // (바) 서버만 두드려도 — 짧은 영상 · 따를 영상 없는 'auto' · 없는 작업 이름은 과금 없이 거절
  const srvMu = (b) => post('/api/atlas/tasks', { prompt: 'AT-MU7 x', duration: 5, aspect_ratio: '16:9', model: 'meta/muse-video-2/reference-to-video', ...b });
  const put2s = await (async () => { const f = clip('mu-3s.mp4', '1280x720', 24, 3); const r = await fetch(FAKE + '/fake/refs/mu-3s.mp4', { method: 'PUT', body: fs.readFileSync(f) }); return r.ok ? FAKE + '/fake/refs/mu-3s.mp4' : ''; })();
  const s1 = await srvMu({ reference_videos: [put2s] }), s2 = await srvMu({ reference_images: [put2s], aspect_ratio: 'auto' }), s3 = await srvMu({ reference_videos: put2s }), n7 = (await req('AT-MU7')).length, s4 = await srvMu({ model: 'meta/muse-video-2/video-extend' });
  ok('3-26(바) 서버: 3초 영상 · 영상 없는 auto · 목록이 아닌 영상 → 400 · 과금 없음 · Atlas 에 안 나감', [s1, s2, s3].every((r) => r.st === 400 && r.j?.charged === 'none') && /4초/.test(s1.j.error.message) && n7 === 0, { s1, s2, s3, n7 });
  ok('3-26(바) 없는 작업(video-extend)은 Atlas 가 거절 · 과금 없음', s4.st === 400 && s4.j?.charged === 'none', s4);
  // (사) 맞추는 사이 카드를 지움 → 보내지 않는다(받을 카드가 없는데 과금만 된다)
  await clear(); await setS({ model: MV, mode: 'multimodal_reference', ratio: '16:9', duration: 5 }); await add('video_url', 'reference_video', cLong, 'mu-long.mp4'); await measured();
  await S(`const pr = S.getState().projects.find(x => x.id === ${JSON.stringify(pid)}); window.__p26 = R.sendRequest({ projectId: pr.id, promptHtml: 'AT-MU8 [Video 1] 처럼', settings: pr.settings, assets: pr.assets }, { warn: () => {} }); return 1;`);
  const d8 = await waitFor(() => cards('AT-MU8'), (c) => c.length === 1, 20000, 100); await sleep(700); const d8n = (await req('AT-MU8')).length;
  await S(`S.getState().deleteMessage(${JSON.stringify(pid)}, ${JSON.stringify(d8[0]?.id || '')}); return 1;`);
  await main.ev(`(async () => { await window.__p26; return 1; })()`);
  const s8 = await srvMu({ prompt: 'AT-MU9 @Video1', reference_videos: [await (async () => { await fetch(FAKE + '/fake/refs/mu-again.mp4', { method: 'PUT', body: fs.readFileSync(path.join(ROOT, 'mu-long.mp4')) }); return FAKE + '/fake/refs/mu-again.mp4'; })()] });
  ok('3-26(사) 맞추는 사이 카드를 지움 → Atlas 로 보내지 않음 · 다음 요청은 나감', d8.length === 1 && d8n === 0 && (await req('AT-MU8')).length === 0 && s8.st === 200, { card: d8.length, before: d8n, after: (await req('AT-MU8')).length, s8 });
  // (아) 받기 — Atlas 로 만든 카드는 어느 회사 모델이든 Atlas 주소로(14일). 예전엔 MiniMax 카드가 MiniMax 에 물어보는 길로 가 못 받았다.
  const getIt = async (c) => { await S(`const C = await import('/src/components/ChatArea.tsx'); await C.downloadClip(${JSON.stringify(c.id)}, ${JSON.stringify(c.video)}, ${JSON.stringify(c.task)}); return 1;`);
    return waitFor(() => S(`const m = S.getState().projects.find(x => x.id === ${JSON.stringify(pid)}).messages.find(x => x.id === ${JSON.stringify(c.id)}); return m?.downloadedPath || '';`), (v) => !!v, 15000); };
  const gotMu = mu1c ? await getIt(mu1c) : '', gotMm = mm1c ? await getIt(mm1c) : '';
  const sizeOf = (f) => { try { return fs.statSync(f).size; } catch { return 0; } };
  ok('3-26(아) 받기 버튼: Muse · MiniMax(Atlas 로 만든 것) 모두 파일로 받아짐', [gotMu, gotMm].every((f) => f.startsWith(path.join(ROOT, 'downloads')) && sizeOf(f) > 1000), { gotMu, gotMm });
  const keep = await S(`const C = await import('/src/components/ChatArea.tsx'); const a = (days, taskId) => C.originMaybeAlive({ endTime: Date.now() - days * 86400e3, taskId, usedSettings: { model: '${MV}' } }); return [a(12, 'atlas-x'), a(14, 'atlas-x'), a(20, 'video_x')].join();`);
  ok('3-26(아) 받을 수 있는 기간: Atlas 카드는 14일 · 메타 직통 카드는 30일', keep === 'true,false,true', keep);
  const med = await Promise.all([[mu1c, 'meta'], [mm1c, 'minimax']].map(async ([c, p]) => { const r = await fetch(`${API}/api/media/${c?.task}?provider=${p}&ext=.mp4`); return `${r.status} ${r.headers.get('content-type') || ''} ${r.ok ? '' : (await r.json().catch(() => ({}))).code}`; }));
  ok('3-26(아) /api/media: Atlas 번호를 메타 · MiniMax 에 묻지 않음("주소가 만료" 라고 하지 않음)', med.every((x) => !/url_expired/.test(x)), med);
  await clear();

  // 3-11 Atlas 키를 지우면 보내지 않는다(이유 · '내 키')
  await post('/api/personal/keys', { clear: ['atlas'] });
  await waitFor(() => S(`await (await import('/src/lib/personal-keys.ts')).refreshPersonalKeyStatus(); return S.getState().atlasOn;`), (v) => v === false, 15000);
  await setS({ model: 'magi-2', mode: 'text_to_video', ratio: '16:9', duration: 5 });
  w = await send('AT-NOKEY 키 없음');
  ok('3-11 Atlas 키 없음 → 보내지 않고 "Atlas Cloud 키가 없어요"', w.some((m) => /Atlas Cloud 키가 없어요/.test(m)) && (await req('AT-NOKEY')).length === 0, w);
  ok('3-11 띠: Atlas 키를 넣어 달라', await waitFor(() => main.ev(`(document.querySelector('[data-personal-key-banner]')?.textContent || '').includes('Atlas Cloud 키')`), (v) => v === true, 10000));

  // 3-x HappyWan Prime 4K(원천 길 저장값)를 Atlas 길로 — 4K 는 길에 없어 1080p 로 나가되 '이 모델엔 4K 없음' 이 아니라 길 이야기 · HDR 도 빠진다고 ·
  //     프로젝트 4K 는 그대로(되쓰면 원천 길로 돌아와도 4K 가 사라져 있었다 — 12/20 개인판 점검 C)
  // 앞 칸들이 키 · 길을 바꿔 두므로 여기서 다시 맞춘다(Atlas 키 · Atlas 길)
  await post('/api/personal/keys', { atlas: 'apikey-atlas-test-0001', route: 'atlas' });
  await S(`await (await import('/src/lib/personal-keys.ts')).refreshPersonalKeyStatus(); return 1;`);
  await waitFor(() => S(`return S.getState().personalRoute === 'atlas' && S.getState().atlasOn === true;`), (v) => v === true, 15000);
  await clear(); await setS({ model: 'happywan-prime', mode: 'text_to_video', resolution: '4k', dynamic_range: 'hdr', ratio: '16:9', duration: 5, output_format: 'mp4' });
  const wHw = await S(`const w = []; const pr = S.getState().projects.find(x => x.id === ${JSON.stringify(pid)}); await R.sendRequest({ projectId: pr.id, promptHtml: 'AT-HW4K 사막의 해돋이', settings: pr.settings, assets: pr.assets, writeBack4k: true }, { warn: (m) => w.push(m) }); return JSON.stringify(w);`).then(JSON.parse);
  const qHw = (await waitFor(() => req('AT-HW4K'), (r) => r.length >= 1, 20000))[0];
  const resHw = await S(`return S.getState().projects.find(x => x.id === ${JSON.stringify(pid)}).settings.resolution;`);
  ok('3-x Prime 4K 를 Atlas 길로: 1080p 로 나감 · "Atlas Cloud 길에는 … 4K 가 없어" · HDR 도 빠진다고 · 프로젝트는 4k 그대로', qHw && /1080/i.test(String(qHw.resolution || '')) && wHw.some((m) => /Atlas Cloud 길에는 HappyWan Prime 4K 가 없어 1080p로 전송합니다\(HDR 도/.test(m)) && !wHw.some((m) => /에는 4K 가 없어/.test(m) && !/Atlas/.test(m)) && resHw === '4k', { q: qHw && { res: qHw.resolution, keys: keysOf(qHw) }, wHw, resHw });
  await settle('AT-HW4K');

  const errs = await main.ev(`JSON.stringify(window.__errs || [])`);
  ok('화면 오류 없음(다시 켜기 전 · 후)', errs === '[]' && errsBefore === '[]', { before: errsBefore, after: errs });
  // 가짜 Atlas 가 400(스키마 위반)으로 거절한 요청이 하나도 없었나 — 위 요청은 모두 받아들여졌어야 한다
  const all = await seen();
  ok(`가짜 Atlas 가 받은 요청 ${all.length}개`, all.length >= 9, all.length);
} catch (e) {
  ok('도중에 멈춤', false, String(e && (e.stack || e.message) || e).slice(0, 600));
} finally {
  await stopAll();
  console.log(`기록: ${LOG}`);
}
await done();
