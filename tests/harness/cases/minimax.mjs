// MiniMax H3(26.12.12~, 회사판) — 모드별로 실제로 나가는 요청 · 대기 → 생성 → 끝 · 받기 · 시트(usage_sec) · 보관(NCP minimax/) · 죽은 결과 주소 새로 받기 ·
// 취소(대기 중 · 생성 중 · 끝난 것) · 오류와 과금 표시 · 같은 순간 Enter 두 번 · 키 없음 → 목록에서 빠짐 · 에이전트 설정 검사.
// 시험 앱 · 가짜 MiniMax(가짜 서버의 /v2/* — 문서 규칙을 어기면 400 · fakes/minimax-rules.mjs) · 가짜 시트. 과금 없음.
import P from '../lib/ports.mjs';
import path from 'node:path'; import fs from 'node:fs'; import crypto from 'node:crypto';
import { connect } from '../lib/cdp.mjs';
import { ok, done } from '../lib/t.mjs';
import { FIX } from '../lib/fixtures.mjs';
const API = P.API, FAKE = P.FAKE, HOOK = P.HOOK;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const R = (f) => path.join(FIX, f);
function wav(file, sec = 3) {
  const sr = 16000, n = sr * sec, b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVE', 8); b.write('fmt ', 12); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22); b.writeUInt32LE(sr, 24); b.writeUInt32LE(sr * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40);
  fs.writeFileSync(file, b);
}
const WAV = R('mm-silence.wav'); wav(WAV);
const H3 = 'MiniMax-H3', HS = 'MiniMax-H3-Highspeed';

for (let i = 0; i < 300; i++) { try { if ((await (await fetch(HOOK + '/state')).json()).tray) break; } catch {} await sleep(500); }
await fetch(HOOK + '/show');
let main;
for (let i = 0; i < 120 && !main; i++) { try { main = await connect(P.CDP, (t) => t.url.includes(P.APP_HOST) && !t.url.includes('mini')); } catch { await sleep(1000); } }
for (let i = 0; i < 240; i++) { try { if (await main.ev(`!!document.querySelector('[data-mini-toggle]')`)) break; } catch {} await sleep(500); }
await main.ev(`window.__errs = []; window.__cancelMsgs = []; window.addEventListener('error', (e) => window.__errs.push('error: ' + (e.message || e.error))); window.addEventListener('unhandledrejection', (e) => window.__errs.push('rejection: ' + (e.reason && (e.reason.message || e.reason)))); window.addEventListener('seedance:cancel-failed', (e) => window.__cancelMsgs.push(e.detail)); 1`);
const S = (code) => main.ev(`(async () => { const M = window.__M || (window.__M = await import('/src/store.ts')); const R = window.__R || (window.__R = await import('/src/lib/send-request.ts')); const S = M.useAppStore; ${code} })()`);
let manual = '';
for (let i = 0; i < 120 && !manual; i++) { try { const r = await fetch(API + '/api/agent/manual'); if (r.ok) manual = (await r.json()).version || ''; } catch {} if (!manual) await sleep(1000); }
for (let i = 0; i < 60; i++) { if (await S(`return S.getState().billingProjects.length > 0;`)) break; await sleep(1000); }
await S(`S.getState().setBillingProjectKey('EVK'); return 1;`);
const post = async (p, b) => { const r = await fetch(API + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) }); return { st: r.status, j: await r.json().catch(() => null) }; };
const cmd = (command, args) => post('/api/agent/commands', { manual, command, args, wait: 30 }).then((r) => r.j);
const fakeSet = (o) => fetch(FAKE + '/__set', { method: 'POST', body: JSON.stringify(o) });
const mm = async () => (await (await fetch(FAKE + '/__mm')).json());
const hwRows = async () => (await (await fetch(FAKE + '/__hw')).json());
const puts = async () => (await (await fetch(FAKE + '/__puts')).json());
const waitFor = async (fn, pred, ms = 60000, step = 500) => { let v; for (let t = 0; t < ms; t += step) { v = await fn(); if (pred(v)) return v; await sleep(step); } return v; };
const cacheOf = async (f, name) => (await (await fetch(API + '/api/cache', { method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'x-filename': encodeURIComponent(name) }, body: fs.readFileSync(f) })).json()).cacheId;
const keysOf = (o) => Object.keys(o || {}).sort().join(',');
const textOf = (p) => String(((p && p.content) || []).find((c) => c.type === 'text')?.text || '');

// ── 0. 팀에 키가 있으면 보인다 ──
const team = await (await fetch(API + '/api/team')).json();
ok('0 /api/team 이 minimax: true(게이트웨이 · 환경의 SEEDANCE_MINIMAX_KEY)', team.minimax === true, team);
const on = await waitFor(() => S(`return S.getState().minimaxOn;`), (v) => v === true, 45000);
ok('0 화면 minimaxOn 켜짐 · 두 모델 다 쓸 수 있음(isModelAllowed)', on === true && await S(`const st = S.getState(); const b = { billingProjectKey: st.billingProjectKey, billingProjects: st.billingProjects }; return M.isModelAllowed('MiniMax-H3', b) && M.isModelAllowed('MiniMax-H3-Highspeed', b);`), on);
ok('0 목록 순서: HappyWan Prime · HappyWan(12/25 사용자 — Prime 먼저) 바로 다음에 H3 · Highspeed · 그다음 Kling 둘(26.12.15~ · 4.0 계열은 12/16 뺐다) · FLUX 둘 · Muse(26.12.25~) · 그다음 2.6(26.12.16~ — 2.5 는 그 아래, cases/seedance26)', await S(`const ids = M.MODELS.map(m => m.id); const i = ids.indexOf('happywan'); return ids[i + 1] === 'MiniMax-H3' && ids[i + 2] === 'MiniMax-H3-Highspeed' && ids.slice(i + 3, i + 5).join() === 'kling-3.0,kling-3.0-omni' && ids.slice(i + 5, i + 8).join() === 'flux-3.1-video,flux-3.1-video-fast,muse-video-2.0' && ids[i + 8] === 'dreamina-seedance-2-6-261215' && ids[0] === 'magi-2' && ids[1] === 'happywan-prime' && i === 2;`));
ok('0 해상도: H3 768p·2k(480p 없음 — RunningHub) · Highspeed 480p·768p · 길이 4~15 · 자동 없음 · 모드 넷', await S(`return JSON.stringify(M.modelResolutions('MiniMax-H3')) === '["768p","2k"]' && JSON.stringify(M.modelResolutions('MiniMax-H3-Highspeed')) === '["480p","768p"]' && M.modelDurationRange('MiniMax-H3').join() === '4,15' && !M.modelHasAutoDuration('MiniMax-H3') && M.modelModes('MiniMax-H3').length === 4 && !M.modelModes('MiniMax-H3').includes('edit_video');`));
ok('0 해상도 내리기: H3 720p→768p(바닥) · 1080p→768p · 4k→2k / 시댄스 2.0 2k→1080p · 768p→720p · Fast 4k→720p(예전 그대로)', await S(`const c = M.clampResolution; return c('MiniMax-H3','720p',false) === '768p' && c('MiniMax-H3','480p',false) === '768p' && c('MiniMax-H3','1080p',false) === '768p' && c('MiniMax-H3','4k',false) === '2k' && c('MiniMax-H3-Highspeed','2k',false) === '768p' && c('dreamina-seedance-2-0-260128','2k',false) === '1080p' && c('dreamina-seedance-2-0-260128','768p',false) === '720p' && c('dreamina-seedance-2-0-fast-260128','4k',false) === '720p' && c('dreamina-seedance-2-0-260128','1080p',false) === '1080p';`));
ok('0 비율: 글→영상은 adaptive 없음 · 레퍼런스는 있음 · 첫 프레임은 adaptive 고정 · 시댄스 2.0 은 그대로', await S(`return !M.modelRatiosFor('MiniMax-H3','text_to_video').includes('adaptive') && M.modelRatiosFor('MiniMax-H3','multimodal_reference').includes('adaptive') && M.ratioLockedFor('MiniMax-H3','image_to_video_first') && M.modelRatiosFor('dreamina-seedance-2-0-260128','text_to_video').includes('adaptive');`));

const pid = (await cmd('project.create', { name: 'MM ' + Date.now() % 100000, open: true }))?.result?.id;
ok('프로젝트', !!pid);
const setS = (o) => S(`S.getState().updateProjectSettings(${JSON.stringify(pid)}, ${JSON.stringify({ model: H3, mode: 'text_to_video', ratio: '16:9', resolution: '768p', duration: 5, output_count: 1, generate_audio: true, return_last_frame: false, ...o })}); return 1;`);
const add = (type, role, cacheId, name) => S(`S.getState().addAsset(${JSON.stringify(pid)}, { type: ${JSON.stringify(type)}, url: '', role: ${JSON.stringify(role)}, file_name: ${JSON.stringify(name)}, cacheId: ${JSON.stringify(cacheId)}, thumbnailUrl: 'data:image/png;base64,iVBORw0KGgo=' }); return 1;`);
const panelClear = () => S(`S.getState().replaceAllAssets(${JSON.stringify(pid)}, []); return 1;`);
// 보내기가 카드 없이 멈춘 까닭(경고 글)을 남긴다 — 12/12 전체 시험(부하)에서 6-2~6-5 가 카드 없이 끝난 원인을 보려고. 실패 확인의 detail 에 lastWarn 을 싣는다.
let lastWarn = [];
const send = (text) => S(`const w = []; const pr = S.getState().projects.find(x => x.id === ${JSON.stringify(pid)}); await R.sendRequest({ projectId: pr.id, promptHtml: ${JSON.stringify(text)}, settings: pr.settings, assets: pr.assets }, { warn: (m) => w.push(m) }); return JSON.stringify(w);`).then(JSON.parse)
  .then((w) => { lastWarn = w; if (w.length) console.log(`  보내기 경고(${text.slice(0, 14)}): ${w.join(' | ').replace(/\n/g, ' ').slice(0, 300)}`); return w; });
const cards = (tag) => S(`const pr = S.getState().projects.find(x => x.id === ${JSON.stringify(pid)}); return JSON.stringify(pr.messages.filter(m => m.role === 'system' && (m.promptText || '').includes(${JSON.stringify(tag)})).map(m => ({ id: m.id, st: m.status, task: m.taskId || '', err: (m.error || '').slice(0, 300), charged: m.charged || '', canceled: m.canceled || '', fix: m.bpFix || null, video: m.videoUrl || '', api: m.apiPrompt || '', ratio: m.usedSettings && m.usedSettings.ratio, res: m.usedSettings && m.usedSettings.resolution })));`).then(JSON.parse);
const reqs = async (tag) => (await mm()).seen.filter((x) => textOf(x).includes(tag));
const settle = (tag, n = 1, ms = 90000) => waitFor(() => cards(tag), (c) => c.length >= n && c.every((x) => x.st === 'succeeded' || x.st === 'failed'), ms, 1000);

const cImg1 = await cacheOf(R('A.png'), 'mm_a.png'), cImg2 = await cacheOf(R('B.png'), 'mm_b.png');
const cVid = await cacheOf(R('asset-video.mp4'), 'mm_v.mp4'), cAud = await cacheOf(WAV, 'mm_a.wav');
await fakeSet({ mmPendMs: 1200, mmRunMs: 2000, mmExpireFirst: false, mm400: 0, mm429: 0, mm5xx: 0 });

// ── 1. 모드마다 실제로 나가는 요청(가짜 MiniMax 가 문서 규칙을 어기면 400 — 어기지 않았는지도 본다) ──
const Q = {};
await panelClear(); await setS({});
await send('MM-T2V 바람에 흔들리는 갈대');
Q.t2v = (await waitFor(() => reqs('MM-T2V '), (r) => r.length >= 1, 20000))[0];
ok('1-1 글→영상: 칸은 model · content · resolution · duration · ratio · generate_audio 뿐(project · watermark 없음) · 768P · 16:9 · 5 · 소리 켬',
  Q.t2v && keysOf(Q.t2v) === 'content,duration,generate_audio,model,ratio,resolution' && Q.t2v.model === H3 && Q.t2v.content.length === 1 && Q.t2v.resolution === '768P' && Q.t2v.ratio === '16:9' && Q.t2v.duration === 5 && Q.t2v.generate_audio === true, Q.t2v);
await setS({ ratio: 'adaptive', generate_audio: false });
await send('MM-T2VAD 저장된 비율이 adaptive');
Q.t2vad = (await waitFor(() => reqs('MM-T2VAD'), (r) => r.length >= 1, 20000))[0];
const adCard = (await waitFor(() => cards('MM-T2VAD'), (c) => c[0]?.task, 20000))[0];
ok('1-2 글→영상에 저장된 adaptive → 16:9 로 나감(카드 기록도 16:9) · 소리 끔', Q.t2vad?.ratio === '16:9' && adCard?.ratio === '16:9' && Q.t2vad.generate_audio === false, { sent: Q.t2vad?.ratio, card: adCard?.ratio });
await panelClear(); await setS({ mode: 'image_to_video_first', ratio: '16:9' }); await add('image_url', 'first_frame', cImg1, 'mm_a.png');
await send('MM-F1 천천히 다가간다');
Q.f1 = (await waitFor(() => reqs('MM-F1'), (r) => r.length >= 1, 20000))[0];
ok('1-3 첫 프레임: content [text, image_url(first_frame · http)] · 비율 adaptive', Q.f1 && Q.f1.content.length === 2 && Q.f1.content[1].type === 'image_url' && Q.f1.content[1].role === 'first_frame' && /^https?:/.test(Q.f1.content[1].image_url.url) && Q.f1.ratio === 'adaptive', Q.f1 && { roles: Q.f1.content.map((c) => c.role), ratio: Q.f1.ratio });
await panelClear(); await setS({ mode: 'image_to_video_first_last' }); await add('image_url', 'last_frame', cImg2, 'mm_b.png'); await add('image_url', 'first_frame', cImg1, 'mm_a.png');
await send('MM-FL [Start Frame] 에서 [End Frame] 으로');
Q.fl = (await waitFor(() => reqs('MM-FL'), (r) => r.length >= 1, 20000))[0];
ok('1-4 첫+끝: roles [first_frame, last_frame](끝을 먼저 넣어도) · 두 주소 다름 · 칸 이름은 말로', Q.fl && JSON.stringify(Q.fl.content.slice(1).map((c) => c.role)) === '["first_frame","last_frame"]' && Q.fl.content[1].image_url.url !== Q.fl.content[2].image_url.url && /the first frame 에서 the last frame/.test(textOf(Q.fl)), Q.fl && { roles: Q.fl.content.map((c) => c.role), text: textOf(Q.fl) });
await panelClear(); await setS({ mode: 'multimodal_reference', ratio: '9:16' });
await add('image_url', 'reference_image', cImg1, 'mm_a.png'); await add('image_url', 'reference_image', cImg2, 'mm_b.png');
await add('video_url', 'reference_video', cVid, 'mm_v.mp4'); await add('audio_url', 'reference_audio', cAud, 'mm_a.wav');
await send('MM-REF [Image 1] 의 인물이 [Image 2] 의 거리에서 [Video 1] 처럼 걷는다 [Audio 1]');
Q.ref = (await waitFor(() => reqs('MM-REF'), (r) => r.length >= 1, 30000))[0];
const refText = textOf(Q.ref);
ok('1-5 레퍼런스: roles [reference_image ×2, reference_video, reference_audio] · 9:16', Q.ref && JSON.stringify(Q.ref.content.slice(1).map((c) => c.role)) === '["reference_image","reference_image","reference_video","reference_audio"]' && Q.ref.content[3].type === 'video_url' && Q.ref.content[4].type === 'audio_url' && Q.ref.ratio === '9:16', Q.ref && Q.ref.content.map((c) => c.role));
ok('1-5 프롬프트 [Image N] → reference image N (종류마다 센다 · 대괄호 없음)', /reference image 1 의 인물이 reference image 2 의 거리에서 reference video 1 처럼 걷는다 reference audio 1/.test(refText) && !/\[(Image|Video|Audio) \d+\]/.test(refText), refText);
await panelClear(); await setS({ model: HS, resolution: '2k', duration: 15 });
await send('MM-HS 빠른 판');
Q.hs = (await waitFor(() => reqs('MM-HS'), (r) => r.length >= 1, 20000))[0];
await setS({ model: H3, resolution: '2k', duration: 4, ratio: '21:9' });
await send('MM-2K 2K');
Q.k2 = (await waitFor(() => reqs('MM-2K'), (r) => r.length >= 1, 20000))[0];
ok('1-6 Highspeed 에 저장된 2k → 768P 로 내려 보냄 · 15초 / H3 2K · 4초 · 21:9', Q.hs?.model === HS && Q.hs.resolution === '768P' && Q.hs.duration === 15 && Q.k2?.resolution === '2K' && Q.k2.duration === 4 && Q.k2.ratio === '21:9', { hs: Q.hs && [Q.hs.model, Q.hs.resolution, Q.hs.duration], k2: Q.k2 && [Q.k2.resolution, Q.k2.duration, Q.k2.ratio] });

// ── 2. 모두 대기 → 생성 → 성공 · 카드 글은 실제로 나간 글 ──
const TAGS = ['MM-T2V ', 'MM-T2VAD', 'MM-F1', 'MM-FL', 'MM-REF', 'MM-HS', 'MM-2K'];
const ends = {};
for (const t of TAGS) ends[t] = (await settle(t))[0];
ok('2 일곱 카드 모두 성공 · 영상 주소 있음', TAGS.every((t) => ends[t]?.st === 'succeeded' && ends[t].video), Object.fromEntries(TAGS.map((t) => [t, ends[t]?.st + (ends[t]?.err ? ' ' + ends[t].err : '')])));
ok('2 레퍼런스 카드의 apiPrompt = MiniMax 에 나간 글', ends['MM-REF']?.api === refText, ends['MM-REF']?.api);
ok('2 가짜 MiniMax 가 400 으로 거절한 요청 없음(모두 받아들여짐 — 작업 번호가 붙음)', TAGS.every((t) => /^\d+$/.test(ends[t]?.task || '')), TAGS.map((t) => ends[t]?.task));

// ── 3. 시트(usage_sec, provider minimax) 한 작업 한 줄 · NCP 는 minimax/ 폴더 · 받기 ──
const taskIds = TAGS.map((t) => ends[t]?.task).filter(Boolean);
const us = await waitFor(() => hwRows(), (h) => taskIds.every((id) => h.usage.some((u) => u.task_id === id)), 60000, 1000);
const rowOf = (id) => us.usage.find((u) => u.task_id === id);
ok('3 성공한 작업마다 usage_sec 한 줄(겹침 없음)', taskIds.every((id) => us.usage.filter((u) => u.task_id === id).length === 1), { want: taskIds.length, got: taskIds.filter((id) => rowOf(id)).length });
ok('3 줄: provider minimax · model · 해상도(소문자) · 나온 초 · 넣은 사진 수', rowOf(ends['MM-T2V '].task)?.provider === 'minimax' && rowOf(ends['MM-T2V '].task)?.model === H3 && rowOf(ends['MM-T2V '].task)?.resolution === '768p'
  && rowOf(ends['MM-T2V '].task)?.output_video_sec === 5 && rowOf(ends['MM-HS'].task)?.model === HS && rowOf(ends['MM-REF'].task)?.input_image_count === 2 && rowOf(ends['MM-2K'].task)?.resolution === '2k', rowOf(ends['MM-T2V '].task));
const pp = await waitFor(() => puts(), (p) => taskIds.every((id) => p.some((x) => x.path.includes('/minimax/') && x.path.includes(id))), 60000, 1000);
ok('3 NCP 보관은 minimax/ 폴더', taskIds.every((id) => pp.some((x) => x.path.includes('/minimax/') && x.path.includes(id))), pp.filter((x) => x.path.includes('/minimax/')).length);
const dl = await fetch(`${API}/api/media/${ends['MM-T2V '].task}?provider=minimax&ext=.mp4`);
const dlLen = dl.ok ? (await dl.arrayBuffer()).byteLength : 0;
ok('3 받기(카드의 다운로드 = /api/media 마스터) → 200 · 영상 바이트', dl.status === 200 && dlLen > 1000, { st: dl.status, dlLen });
ok('3 받은 파일 이름 minimax-날짜-작업번호.mp4', await S(`return /^minimax-\\d{4}-\\d\\d-\\d\\d-\\d+\\.mp4$/.test(M.downloadFilenameFor({ videoUrl: ${JSON.stringify(ends['MM-T2V '].video)}, taskId: ${JSON.stringify(ends['MM-T2V '].task)}, usedSettings: { model: 'MiniMax-H3' } }));`));

// ── 4. 죽은 결과 주소(403) → 작업을 다시 물어 새 주소로(보관 · /api/download · /api/media) ──
await fakeSet({ mmExpireFirst: true });
await panelClear(); await setS({ model: H3, mode: 'text_to_video', resolution: '768p', ratio: '16:9', duration: 4 });
await send('MM-EXP 첫 주소가 죽어 있음');
const ex = (await settle('MM-EXP'))[0];
await fakeSet({ mmExpireFirst: false });
ok('4 카드 성공 · 카드에 남은 주소는 이미 죽음(403)', ex?.st === 'succeeded' && (await fetch(ex.video)).status === 403, ex && { st: ex.st, video: ex.video });
const exPut = await waitFor(() => puts(), (p) => p.some((x) => x.path.includes('/minimax/') && x.path.includes(ex?.task)), 60000, 1000);
const exHits = (await mm()).hits.filter((h) => h.id === ex?.task);
ok('4-1 보관: 죽은 주소(403) 뒤 새 주소(200)로 받아 NCP minimax/ 에 올림', exPut.some((x) => x.path.includes(ex?.task)) && exHits.some((h) => h.st === 403) && exHits.some((h) => h.st === 200), exHits);
const dl2 = await fetch(`${API}/api/download?url=${encodeURIComponent(ex.video)}&filename=x.mp4`);
const dl2Len = dl2.ok ? (await dl2.arrayBuffer()).byteLength : 0;
ok('4-2 /api/download?url=죽은 주소 → 새 주소로 받아 200', dl2.status === 200 && dl2Len > 1000, { st: dl2.status, dl2Len });
const dl3 = await fetch(`${API}/api/media/${ex.task}?provider=minimax&ext=.mp4`);
ok('4-3 /api/media(보관본 · 로컬 사본) → 200', dl3.status === 200 && (await dl3.arrayBuffer()).byteLength > 1000, dl3.status);
ok('4-4 다른 곳 주소는 여전히 막힘(받기 허용은 좁게)', (await fetch(`${API}/api/download?url=${encodeURIComponent('https://evil.example.com/a.mp4')}&filename=x.mp4`)).status === 403);
const gone = await fetch(`${API}/api/media/99990000000001?provider=minimax&ext=.mp4`);
const goneJ = await gone.json().catch(() => null);
ok('4-5 주소를 새로 받을 수 없는 MiniMax 작업(7일 지남 · 없는 작업) → 404 + 한국어 이유(mm_url_expired — 받기 버튼이 토스트로)', gone.status === 404 && goneJ?.code === 'mm_url_expired' && /새 주소도 받지 못했어요/.test(goneJ?.error || ''), { st: gone.status, goneJ });

// ── 5. 취소 — 대기 중이면 무료 취소 · 생성 중이면 거절(이유 토스트) · 끝난 작업은 MiniMax 에 부르지 않는다(기록을 지우므로) ──
await panelClear(); await setS({ mode: 'text_to_video', resolution: '768p', duration: 5 });
await send('MM-PEND MMPEND 오래 기다리는 작업');
const p5 = await waitFor(() => cards('MM-PEND'), (c) => c[0]?.task, 20000);
await S(`await S.getState().cancelTask(${JSON.stringify(pid)}, ${JSON.stringify(p5[0].id)}, ${JSON.stringify(p5[0].task)}); return 1;`);
const p5b = (await waitFor(() => cards('MM-PEND'), (c) => c[0]?.st === 'failed', 15000))[0];
ok('5-1 대기 중 취소 → 실패 · canceled task · charged none · MiniMax 에 queued 일 때 DELETE', p5b?.st === 'failed' && p5b.canceled === 'task' && p5b.charged === 'none' && (await mm()).cancels.some((x) => x.id === p5[0].task && x.st === 'queued'), p5b);
await fakeSet({ mmPendMs: 0, mmRunMs: 40000 });
await send('MM-RUN 생성 중 취소');
const q5 = await waitFor(() => cards('MM-RUN'), (c) => c[0]?.task, 20000);
await sleep(1500);
await S(`await S.getState().cancelTask(${JSON.stringify(pid)}, ${JSON.stringify(q5[0].id)}, ${JSON.stringify(q5[0].task)}); return 1;`);
await sleep(1500);
const q5b = (await cards('MM-RUN'))[0];
const msgs = await main.ev(`JSON.stringify(window.__cancelMsgs)`).then(JSON.parse);
ok('5-2 생성 중 취소 → 카드는 계속(과금된 영상을 버리지 않음) · MiniMax 에 DELETE 를 부르지 않음', q5b && q5b.st !== 'failed' && !(await mm()).cancels.some((x) => x.id === q5[0].task), { q5b, cancels: (await mm()).cancels });
ok('5-2 이유가 분명한 토스트: "MiniMax 는 생성이 시작된 작업을 취소할 수 없어요"', msgs.some((m) => m.taskId === q5[0].task && /MiniMax 는 생성이 시작된 작업을 취소할 수 없어요/.test(m.message)), msgs);
const fin = await fetch(`${API}/api/minimax/tasks/${ends['MM-T2V '].task}`, { method: 'DELETE' });
const finJ = await fin.json().catch(() => null);
ok('5-3 끝난 작업 DELETE → 409 MiniMaxFinished · MiniMax 에 안 부름 · 기록 그대로(조회 200)', fin.status === 409 && finJ?.error?.code === 'MiniMaxFinished' && !(await mm()).cancels.some((x) => x.id === ends['MM-T2V '].task)
  && (await fetch(`${API}/api/minimax/tasks/${ends['MM-T2V '].task}`)).status === 200, { st: fin.status, finJ });
await fakeSet({ mmPendMs: 1200, mmRunMs: 2000 });

// ── 6. 오류 · 과금 표시 — 한 번만 보내고 카드에 남는다 ──
await send('MM-FAIL MMFAIL 결과 검수');
const f6 = (await settle('MM-FAIL'))[0];
const f6t = await S(`const T = await import('/src/lib/translate-error.ts'); return T.translateError(${JSON.stringify(f6?.err || '')}, { model: 'MiniMax-H3' });`);
ok('6-1 생성 실패(1027) → 실패 카드 · 코드 mmtask_1027 · 과금 표시는 없음(문서에 없다 — none 이라 하지 않음) · 한국어 "검수" · "청구 내역으로 확인"', f6?.st === 'failed' && /mmtask_1027/.test(f6.err) && f6.charged === '' && /검수/.test(f6t) && /청구 내역으로 확인/.test(f6t) && !/과금 없음/.test(f6t), { f6, f6t });
const long = 'MM-LONG ' + '가'.repeat(7100);
await send(long);
const l6 = (await settle('MM-LONG'))[0];
ok('6-2 프롬프트 7000자 넘음 → 보내지 않고 실패 · charged none · MiniMax 에 안 나감', l6?.st === 'failed' && l6.charged === 'none' && /7,000자/.test(l6.err) && (await reqs('MM-LONG')).length === 0, { card: l6 && { st: l6.st, err: l6.err.slice(0, 80) }, warn: lastWarn });
await fakeSet({ mm400: 1 });
await send('MM-400 값 틀림');
const b6 = (await settle('MM-400'))[0];
ok('6-3 400(2013) → 실패 · charged none · 한 번만', b6?.st === 'failed' && b6.charged === 'none' && /mm_2013/.test(b6.err) && (await reqs('MM-400')).length === 1, { card: b6, warn: lastWarn });
await fakeSet({ mm429: 1 });
await send('MM-429 분당 한도');
const r6 = (await settle('MM-429'))[0];
ok('6-4 429(1002) → 대기열 줄 서기 없이 실패 · charged none · 한 번만', r6?.st === 'failed' && r6.charged === 'none' && !r6.fix && (await reqs('MM-429')).length === 1, { card: r6, warn: lastWarn });
await fakeSet({ mm5xx: 1 });
await send('MM-500 서버 오류');
const s6 = (await settle('MM-500'))[0];
ok('6-5 500(1000) → 실패 · charged unknown(작업이 생겼는지 모름) · 한 번만', s6?.st === 'failed' && s6.charged === 'unknown' && (await reqs('MM-500')).length === 1, { card: s6, warn: lastWarn });

const tr = (err) => S(`const T = await import('/src/lib/translate-error.ts'); return T.translateError(${JSON.stringify(err || '')}, { model: 'MiniMax-H3' });`);
const [t3, t4, t5] = [await tr(b6?.err), await tr(r6?.err), await tr(s6?.err)];
ok('6-6 카드 글: 400 → 값 틀림 · 과금 없음 / 429 → 분당 한도 · 과금 없음 / 500 → 일시 오류 · 청구 내역 확인 — 모두 원문 코드를 같이', /값이 맞지 않는다/.test(t3) && /과금 없음/.test(t3) && /MiniMax 코드 2013/.test(t3) && /분당 요청/.test(t4) && /과금 없음/.test(t4) && /알 수 없는 오류/.test(t5) && /청구 내역으로 확인/.test(t5) && !/과금 없음/.test(t5) && /MiniMax 코드 1000/.test(t5), { t3, t4, t5 });

// ── 7. 같은 순간 Enter 두 번 → 요청 1건 · 카드 1장 ──
await panelClear(); await setS({ mode: 'text_to_video', ratio: '16:9', duration: 5, resolution: '768p' });
await S(`S.getState().setCurrentProjectId(${JSON.stringify(pid)}); return 1;`);
await sleep(800);
await main.ev(`(() => { const ed = document.querySelector('[contenteditable="true"]'); ed.innerHTML = 'MM-DBL 같은 순간 두 번'; const k = () => ed.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); k(); k(); return 1; })()`);
await waitFor(() => reqs('MM-DBL'), (r) => r.length >= 1, 20000);
await sleep(2500);
ok('7 같은 순간 Enter 두 번 → MiniMax 만들기 1건 · 카드 1장', (await reqs('MM-DBL')).length === 1 && (await cards('MM-DBL')).length === 1, { reqs: (await reqs('MM-DBL')).length, cards: (await cards('MM-DBL')).length });

// ── 8. 에이전트 설정 검사 · 설명서 ──
const ag = await S(`const A = await import('/src/lib/agent-inbox.ts'); const r = (q) => A.agentSettings(q).error || 'OK';
  return JSON.stringify([r({ model: 'MiniMax-H3', mode: 'text_to_video', ratio: 'adaptive' }), r({ model: 'MiniMax-H3', mode: 'edit_video' }), r({ model: 'MiniMax-H3', duration: -1 }), r({ model: 'MiniMax-H3-Highspeed', resolution: '2k' }), r({ model: 'MiniMax-H3', return_last_frame: true }), r({ model: 'MiniMax-H3', resolution: '2k', ratio: '21:9', duration: 15 }), r({ model: 'dreamina-seedance-2-0-260128', duration: -1, ratio: 'adaptive' })]);`).then(JSON.parse);
ok('8 에이전트: adaptive 글→영상 · 편집 · -1 · Highspeed 2k · 마지막 프레임은 거절 / 맞는 값 · 시댄스 -1 · adaptive 는 받음', ag.slice(0, 5).every((x) => x !== 'OK') && ag[5] === 'OK' && ag[6] === 'OK', ag);
const man = await S(`const A = await import('/src/lib/agent-inbox.ts'); const m = A.buildAgentManual('t'); const x = m.manual.models.find(y => y.id === 'MiniMax-H3'); return JSON.stringify({ ids: m.manual.models.map(y => y.id), modes: x && x.modes.map(y => y.id), noAd: x && x.modes.find(y => y.id === 'text_to_video').noAdaptive, total: x && x.refTotalMax, auto: x && x.duration.auto, notes: x && x.notes.length, rule: m.manual.rules.some(r => r.startsWith('MiniMax')) });`).then(JSON.parse);
ok('8 설명서: 키가 있으면 두 모델 · 모드 넷 · 글→영상 adaptive 안 됨 · 합계 12 · 자동 없음 · notes · 규칙 줄', man.ids.includes('MiniMax-H3') && man.ids.includes('MiniMax-H3-Highspeed') && man.modes.length === 4 && man.noAd === true && man.total === 12 && man.auto === false && man.notes >= 3 && man.rule === true, man);

// ── 8-1. 에이전트 작업함(/api/agent/jobs — MCP 커넥터가 쓰는 길)으로 MiniMax 보내기 — 화면이 받아 사람이 누른 것과 같은 보내기로 나가나(12/14 사용자 "mcp 랑 연동") ──
const job = async (id) => (await (await fetch(API + '/api/agent/jobs/' + id)).json());
const jobEnd = (id, ms = 90000) => waitFor(() => job(id), (s) => s.status === 'done' || s.status === 'failed', ms, 1000);
const ag1 = await post('/api/agent/jobs', { manual, projectId: pid, prompt: 'MM-AG1 [Image 1] 의 사람이 [Video 1] 처럼 걷는다',
  refs: [{ path: R('A.png') }, { path: R('asset-video.mp4') }], settings: { model: H3, mode: 'multimodal_reference', resolution: '768p', ratio: '16:9', duration: 4 } });
const q1 = (await waitFor(() => reqs('MM-AG1 '), (r) => r.length >= 1, 60000))[0];
const s1 = await jobEnd(ag1.j?.id);
ok('8-1 에이전트 레퍼런스 작업: 받음 → H3 · 768P · 4초 · 16:9 · [reference_image, reference_video] 둘 다 http',
  ag1.st === 200 && q1?.model === H3 && q1.resolution === '768P' && q1.duration === 4 && q1.ratio === '16:9'
  && JSON.stringify(q1.content.slice(1).map((c) => c.role)) === '["reference_image","reference_video"]' && q1.content.slice(1).every((c) => /^https?:/.test((c.image_url || c.video_url || {}).url || '')),
  { st: ag1.st, err: ag1.j?.error, got: q1 && [q1.model, q1.resolution, q1.duration, q1.ratio, q1.content.slice(1).map((c) => c.role)] });
ok('8-1 에이전트 프롬프트도 [Image 1] → reference image 1 · [Video 1] → reference video 1', /reference image 1 의 사람이 reference video 1 처럼 걷는다/.test(textOf(q1)) && !/\[(Image|Video) \d\]/.test(textOf(q1)), textOf(q1));
ok('8-1 작업 끝: done · 카드 succeeded · 카드 하나(두 번 안 나감)', s1?.status === 'done' && s1.messages?.[0]?.status === 'succeeded' && (await reqs('MM-AG1 ')).length === 1, s1 && { status: s1.status, msgs: (s1.messages || []).map((m) => m.status), n: (await reqs('MM-AG1 ')).length });
const ag2 = await post('/api/agent/jobs', { manual, projectId: pid, prompt: 'MM-AG2 천천히 다가간다', refs: [{ path: R('B.png'), role: 'first_frame' }],
  settings: { model: HS, mode: 'image_to_video_first', resolution: '480p', duration: 5 } });
const q2 = (await waitFor(() => reqs('MM-AG2 '), (r) => r.length >= 1, 60000))[0];
await jobEnd(ag2.j?.id);
ok('8-1 에이전트 첫 프레임 작업: Highspeed · 480P · 5초 · first_frame(http) · 비율 adaptive',
  q2?.model === HS && q2.resolution === '480P' && q2.duration === 5 && q2.ratio === 'adaptive' && q2.content[1]?.role === 'first_frame' && /^https?:/.test(q2.content[1]?.image_url?.url || ''),
  { st: ag2.st, err: ag2.j?.error, got: q2 && [q2.model, q2.resolution, q2.duration, q2.ratio, q2.content.slice(1).map((c) => c.role)] });
const ag3 = await post('/api/agent/jobs', { manual, projectId: pid, prompt: 'MM-AG3 에셋 ID 는 못 보냄', refs: [{ asset: 'asset-20260410114236-8cdfz', type: 'image' }],
  settings: { model: H3, mode: 'multimodal_reference', resolution: '768p', ratio: '16:9', duration: 4 } });
const s3 = await jobEnd(ag3.j?.id, 45000);
ok('8-1 에이전트 BytePlus 에셋 ID 레퍼런스 → MiniMax 에 안 나감 · 작업 failed · 이유(에셋 ID)', (await reqs('MM-AG3')).length === 0 && s3?.status === 'failed' && /에셋 ID/.test(s3.error || ''),
  { st: ag3.st, status: s3?.status, err: (s3?.error || ag3.j?.error || '').slice(0, 200) });
await panelClear(); await setS({});

// ── 9. 키 없음 → 목록 · 허용 · 설명서에서 빠짐 · 보내면 이유 ──
const off = await S(`S.getState().setMinimaxOn(false); const st = S.getState(); const b = { billingProjectKey: st.billingProjectKey, billingProjects: st.billingProjects };
  const A = await import('/src/lib/agent-inbox.ts'); const ids = A.buildAgentManual('t2').manual.models.map(y => y.id);
  return JSON.stringify({ a: M.isModelAllowed('MiniMax-H3', b), b: M.isModelAllowed('MiniMax-H3-Highspeed', b), hw: M.isModelAllowed('happywan', b), inManual: ids.some(i => i.startsWith('MiniMax')) });`).then(JSON.parse);
const w9 = await send('MM-NOKEY 키 없음');
await S(`S.getState().setMinimaxOn(true); return 1;`);
ok('9 키 없음 → 두 줄 다 막힘(HappyWan 은 그대로) · 설명서에서 빠짐', off.a === false && off.b === false && off.hw === true && off.inManual === false, off);
ok('9 키 없음 → 보내지 않고 "MiniMax 키가 없거나" · MiniMax 에 안 나감', w9.some((m) => /MiniMax 키가 없거나/.test(m)) && (await reqs('MM-NOKEY')).length === 0, w9);

// ── 9-1. 패널 사진 + @에셋(라이브러리) 섞기 — 번호 · 순서가 꼬이지 않고, BytePlus 에셋(asset://)이 MiniMax 로 새지 않는다(12/14 사용자 "어셋 안 꼬이게") ──
//   패널 [Image 1] → content 1번 · @에셋 [Image 2] → content 2번. 에셋은 BytePlus 에서 '인증 완료'(Active)여도 MiniMax 엔 원본을 R2 로 올려 보낸다.
const sPng = fs.readFileSync(R('S.png')).toString('base64');
const libId = JSON.parse(await main.ev(`(async () => { const U = await import('/src/lib/utils.ts'); const b = await (await fetch('data:image/png;base64,${sPng}')).blob(); return JSON.stringify({ id: await U.storeLibraryImage(new File([b], 'S.png', { type: 'image/png' }), 'S.png') }); })()`)).id;
const elId = await S(`const st = S.getState(); const col = st.createCollection('MMW'); const act = { id: 'asset-mmw', status: 'active', at: Date.now() };
  st.addElementAsset({ collectionId: col, category: 'character', name: 'MMW', description: '', images: [{ id: 'mmw1', libId: ${JSON.stringify(libId)}, thumbnailUrl: '', file_name: 'S.png', bpAssets: { '2DT': act, 'EVK': act, 'TA': act } }] });
  return S.getState().elementAssets.find(e => e.name === 'MMW').id;`);
await panelClear(); await setS({ mode: 'multimodal_reference', ratio: '16:9', resolution: '768p', duration: 4 });
await add('image_url', 'reference_image', cImg1, 'mm_a.png');
await send(`MM-EL [Image 1] 의 거리에 <span class="element-pill" data-element-id="${elId}" contenteditable="false">@MMW</span> 가 서 있다`);
Q.el = (await waitFor(() => reqs('MM-EL'), (r) => r.length >= 1, 30000))[0];
const elText = textOf(Q.el), elUrls = (Q.el?.content || []).slice(1).map((c) => c?.image_url?.url || '');
ok('9-1 패널 사진 + @에셋: content [text, reference_image ×2] · 둘 다 http(asset:// 아님) · 두 주소 다름 · 글 reference image 1 … reference image 2',
  Q.el && JSON.stringify(Q.el.content.slice(1).map((c) => c.role)) === '["reference_image","reference_image"]' && elUrls.every((u) => /^https?:/.test(u)) && elUrls[0] !== elUrls[1]
  && /reference image 1 의 거리에 reference image 2 가 서 있다/.test(elText) && !/@MMW|asset:\/\//.test(elText), { roles: Q.el?.content?.map((c) => c.role), urls: elUrls.map((u) => u.slice(0, 40)), text: elText });
// R2 이름 = 파일이름-내용md5앞8-시각 — 내용으로 어느 사진인지 가린다(패널 = A.png, @에셋 = S.png).
const md5of = (f) => crypto.createHash('md5').update(fs.readFileSync(R(f))).digest('hex').slice(0, 8);
const keyOf = (u) => decodeURIComponent(String(u)).split('?')[0].split('/').pop();
ok('9-1 넣은 순서 그대로: 1번 = 패널 사진(A.png) · 2번 = @에셋 사진(S.png)', keyOf(elUrls[0]).includes(md5of('A.png')) && keyOf(elUrls[1]).includes(md5of('S.png')), elUrls.map(keyOf));
await settle('MM-EL');

// ── 10. 화면 오류 0 ──
const er = await main.ev(`JSON.stringify(window.__errs)`).then(JSON.parse);
ok('10 시험 내내 화면의 잡히지 않은 오류 0', er.length === 0, er);

await done();
