// Muse Video 2(Meta, 26.12.25~, 회사판) — 화면에서 보내 가짜 메타까지: 모드마다 실제로 나가는 몸통 · 넣은 영상을 메타 규격(정확한 크기 · 24fps · 회전 없음)으로 맞췄나(가짜가 정말 받아 잰다) ·
// 대기 → 생성 → 끝 · 시트(usage_sec, provider meta) · 보관(NCP meta/) · 받기(키는 서버만 — 화면 · 딴 곳에 안 나간다) · 취소(API 없음) · 오류와 과금 표시 ·
// 분당 한도 429 는 메타 줄에 서서 저절로 · 답이 끊기면 다시 안 보냄 · 같은 순간 Enter 두 번 · 패널이 막는 조합은 안 나감 · 동시 생성 · 에이전트 · 키 없음.
// 시험 앱 · 가짜 메타(fakes/muse-fake.mjs — 문서 규칙 fakes/muse-rules.mjs 를 어기면 400) · 가짜 시트. 과금 없음.
import P from '../lib/ports.mjs';
import path from 'node:path'; import fs from 'node:fs'; import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { connect } from '../lib/cdp.mjs';
import { ok, done } from '../lib/t.mjs';
import { FIX } from '../lib/fixtures.mjs';
import { DATA } from '../lib/app.mjs';
const API = P.API, FAKE = P.FAKE, HOOK = P.HOOK;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const J = JSON.stringify, R = (f) => path.join(FIX, f);
const MV = 'muse-video-2.0', S20 = 'dreamina-seedance-2-0-260128', FF = 'flux-3.1-video-fast';
// 이 시험만 쓰는 재료 — 폴더는 다른 시험과 같이 쓰므로 있으면 그대로. 규격에 맞는 것(1280x720 · 24fps)과 안 맞는 것(1080p 30fps 모노 · 세로 60fps · 30.08초 · 5:4 · 2초).
const make = (f, args) => { if (fs.existsSync(R(f))) return; const tmp = R(`${process.pid}-${f}`); execFileSync('ffmpeg', ['-v', 'error', '-y', ...args, '-pix_fmt', 'yuv420p', tmp]); try { fs.renameSync(tmp, R(f)); } catch { fs.rmSync(tmp, { force: true }); } };
const src = (s, r, d) => ['-f', 'lavfi', '-i', `testsrc2=s=${s}:r=${r}:d=${d}`], X = ['-c:v', 'libx264', '-g', '24'];
make('fl-7s.mp4', [...src('1280x720', 24, 7.375), ...X]);
make('mt-hd30.mp4', [...src('1920x1080', 30, 5), '-f', 'lavfi', '-i', 'sine=frequency=440:duration=5', '-ac', '1', ...X, '-c:a', 'aac']);
make('mt-vert.mov', [...src('1080x1920', 60, 4.5), ...X]);
make('mt-30s.mp4', [...src('1280x720', 24, 30.08), ...X]);
make('mt-red30.mp4', [...src('1280x720', 24, 30.08), '-vf', "drawbox=c=red:t=fill:enable='lt(t,0.1)'", ...X]);
make('mt-hd25.mp4', [...src('1920x1080', 30, 25), ...X]);
make('mt-54.mp4', [...src('900x720', 24, 5), ...X]);
make('mt-2s.mp4', [...src('1280x720', 24, 2), ...X]);
const WAV = R('fl-tone.wav');
if (!fs.existsSync(WAV)) execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=330:sample_rate=16000', '-t', '4', WAV]);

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
const post = async (p, b) => { const r = await fetch(API + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: J(b) }); return { st: r.status, j: await r.json().catch(() => null) }; };
const cmd = (command, args) => post('/api/agent/commands', { manual, command, args, wait: 30 }).then((r) => r.j);
const fakeSet = (o) => fetch(FAKE + '/__set', { method: 'POST', body: J(o) });
const getJ = async (p) => (await fetch(FAKE + p)).json();
const mt = () => getJ('/__mt'), hw = () => getJ('/__hw'), puts = () => getJ('/__puts');
const waitFor = async (fn, pred, ms = 60000, step = 500) => { let v; for (let t = 0; t < ms; t += step) { v = await fn(); if (pred(v)) return v; await sleep(step); } return v; };
const cacheOf = async (f, name) => (await (await fetch(API + '/api/cache', { method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'x-filename': encodeURIComponent(name) }, body: fs.readFileSync(f) })).json()).cacheId;
const keysOf = (o) => Object.keys(o || {}).sort().join(',');
const md5of = (f) => crypto.createHash('md5').update(fs.readFileSync(f)).digest('hex');
const keyOf = (u) => decodeURIComponent(String(u)).split('?')[0].split('/').pop();

// ── 0. 팀에 키가 있으면 보인다 · 모델 표 ──
const team = await (await fetch(API + '/api/team')).json();
ok('0 /api/team 이 meta: true(환경의 SEEDANCE_META_KEY)', team.meta === true, team);
const on = await waitFor(() => S(`return S.getState().metaOn;`), (v) => v === true, 45000);
ok('0 화면 metaOn 켜짐 · 쓸 수 있음', on === true && await S(`const st = S.getState(); return M.isModelAllowed('${MV}', { billingProjectKey: st.billingProjectKey, billingProjects: st.billingProjects });`), on);
const tbl = await S(`const m = '${MV}'; return JSON.stringify({ ids: M.MODELS.filter(x => M.modelProvider(x.id) === 'meta').map(x => x.id), res: M.modelResolutions(m), dur: M.modelDurationRange(m), modes: M.modelModes(m), rat: M.modelRatiosFor(m, 'text_to_video'),
  img: M.modelImageMax(m), vid: M.modelVideoMax(m), aud: M.modelAudioMax(m), min: ['multimodal_reference','edit_video','extend_video'].map(x => M.refVideoMinSecFor(m, x)), alw: M.modelAudioAlways(m) });`).then(JSON.parse);
ok('0 한 줄 · 720p · 4~30초 · 모드 넷(첫 프레임 없음) · 비율 여섯(adaptive 없음) · 레퍼런스 20/5/5 · 영상 4초부터 · 소리 늘 켜짐', J(tbl.ids) === J([MV]) && J(tbl.res) === J(['720p']) && J(tbl.dur) === '[4,30]'
  && J([...tbl.modes].sort()) === J(['edit_video', 'extend_video', 'multimodal_reference', 'text_to_video']) && J([...tbl.rat].sort()) === J(['16:9', '1:1', '21:9', '3:4', '4:3', '9:16']) && tbl.img === 20 && tbl.vid === 5 && tbl.aud === 5 && J(tbl.min) === '[4,4,4]' && tbl.alw === true, tbl);
ok('0 표에 없는 muse-* 도 메타 길(BytePlus 로 떨어지지 않음)', await S(`return M.modelProvider('muse-video-9') === 'meta' && M.modelProvider('${S20}') === 'byteplus';`));

const pid = (await cmd('project.create', { name: 'MT ' + Date.now() % 100000, open: true }))?.result?.id;
ok('프로젝트', !!pid);
const setS = (o, p = pid) => S(`S.getState().updateProjectSettings(${J(p)}, ${J({ model: MV, mode: 'text_to_video', ratio: '16:9', resolution: '720p', duration: 5, output_count: 1, generate_audio: true, return_last_frame: false, ...o })}); return 1;`);
const add = (type, role, cacheId, name, extra = {}, p = pid) => S(`S.getState().addAsset(${J(p)}, ${J({ type, url: '', role, file_name: name, cacheId, thumbnailUrl: 'data:image/png;base64,iVBORw0KGgo=', ...extra })}); return 1;`);
const panelClear = (p = pid) => S(`S.getState().replaceAllAssets(${J(p)}, []); return 1;`);
// 영상 · 오디오 길이는 앱이 저절로 잰다(ensureAssetMeta) — 화면이 하는 대로 다 재어질 때까지 기다린다.
const measured = (p = pid) => waitFor(() => S(`return S.getState().projects.find(x => x.id === ${J(p)}).assets.filter(a => a.type !== 'image_url').every(a => Number(a.durationSec) > 0);`), (v) => v === true, 15000);
let lastWarn = [];
const send = (text, p = pid) => S(`const w = []; const pr = S.getState().projects.find(x => x.id === ${J(p)}); await R.sendRequest({ projectId: pr.id, promptHtml: ${J(text)}, settings: pr.settings, assets: pr.assets }, { warn: (m) => w.push(m) }); return JSON.stringify(w);`).then(JSON.parse)
  .then((w) => { lastWarn = w; if (w.length) console.log(`  보내기 경고(${text.slice(0, 14)}): ${w.join(' | ').replace(/\n/g, ' ').slice(0, 300)}`); return w; });
const cards = (tag, p = pid) => S(`const pr = S.getState().projects.find(x => x.id === ${J(p)}); return JSON.stringify(pr.messages.filter(m => m.role === 'system' && (m.promptText || '').includes(${J(tag)})).map(m => ({ id: m.id, st: m.status, task: m.taskId || '', kind: (m.bpFix && m.bpFix.kind) || '', content: m.content || '', err: (m.error || '').slice(0, 400), charged: m.charged || '', canceled: m.canceled || '', video: m.videoUrl || '', api: m.apiPrompt || '', pair: m.pair || null, used: m.usedSettings || {} })));`).then(JSON.parse);
const reqs = async (tag) => (await mt()).seen.filter((x) => String(x.body?.prompt || '').includes(tag));
const settle = (tag, n = 1, ms = 120000, p = pid) => waitFor(() => cards(tag, p), (c) => c.length >= n && c.every((x) => x.st === 'succeeded' || x.st === 'failed'), ms, 1000);
const one = async (tag, ms = 40000) => (await waitFor(() => reqs(tag), (r) => r.length >= 1 && (r[0].videos || !(r[0].body.reference_videos || r[0].body.previous_video)), ms))[0];
const cImg1 = await cacheOf(R('A.png'), 'mt_a.png'), cImg2 = await cacheOf(R('B.png'), 'mt_b.png'), cV7 = await cacheOf(R('fl-7s.mp4'), 'mt_v7.mp4'), cHd = await cacheOf(R('mt-hd30.mp4'), 'mt_hd30.mp4'),
  cVert = await cacheOf(R('mt-vert.mov'), 'mt_vert.mov'), c30 = await cacheOf(R('mt-30s.mp4'), 'mt_30.mp4'), c54 = await cacheOf(R('mt-54.mp4'), 'mt_54.mp4'), c2 = await cacheOf(R('mt-2s.mp4'), 'mt_2.mp4'), cAud = await cacheOf(WAV, 'mt_a.wav'), cRed = await cacheOf(R('mt-red30.mp4'), 'mt_red30.mp4'), cHd25 = await cacheOf(R('mt-hd25.mp4'), 'mt_hd25.mp4');
await fakeSet({ mtPendMs: 1200, mtRunMs: 2000, mtRetryAfter: 2, mt429: 0, mt401: 0, mt402: 0, mt500: 0, mtDrop: 0, mtNoId: 0, mtPoll429: 0, mtPoll500: 0, mtEdge: 0, mtFile429: 0, mtFile500: 0, mtRedirect: '', mtGone: false, refuse: 0 });

// ── 1. 모드마다 실제로 나가는 요청(가짜가 문서 규칙 · 넣은 영상 규격을 어기면 400 — 모두 받아들여졌는지는 2 에서) ──
const Q = {}, fits = (v, w, h) => !!v && v.width === w && v.height === h && v.fps === 24 && !v.rotate && v.codec === 'h264';
await panelClear(); await setS({ ratio: '21:9', duration: 30 });
await send('MT-T1 바다'); Q.t1 = await one('MT-T1 ');
ok('1-1 글→영상: 칸은 다섯뿐(앱 칸 · 소리 · 시드 없음) · 720p · 21:9 · 30', keysOf(Q.t1?.body) === 'duration,model,prompt,ratio,resolution' && Q.t1.body.model === MV && Q.t1.body.resolution === '720p' && Q.t1.body.ratio === '21:9' && Q.t1.body.duration === 30 && Q.t1.body.prompt === 'MT-T1 바다', Q.t1);
ok('1-1 헤더는 Authorization 만(다른 회사 키가 안 섞임)', J(Q.t1?.headers) === '["authorization"]', Q.t1?.headers);
await setS({ ratio: 'adaptive', duration: -1, resolution: '1080p' });
await send('MT-T2 다른 모델에서 저장된 값'); Q.t2 = await one('MT-T2 ');
ok('1-2 저장된 adaptive · 자동 길이(-1) · 1080p → 이 모델의 비율 · 정수 4~30 · 720p', /^\d+:\d+$/.test(Q.t2?.body.ratio || '') && Number.isInteger(Q.t2.body.duration) && Q.t2.body.duration >= 4 && Q.t2.body.duration <= 30 && Q.t2.body.resolution === '720p', { b: Q.t2?.body, w: lastWarn });
await panelClear(); await setS({ mode: 'multimodal_reference', ratio: '9:16', duration: 10 });
await add('image_url', 'reference_image', cImg1, 'mt_a.png'); await add('image_url', 'reference_image', cImg2, 'mt_b.png'); await add('video_url', 'reference_video', cHd, 'mt_hd30.mp4'); await add('audio_url', 'reference_audio', cAud, 'mt_a.wav'); await measured();
await send('MT-R1 [Image 1] 이 [Image 2] 의 거리에서 [Video 1] 처럼 걷는다 · 소리는 [Audio 1]'); Q.r1 = await one('MT-R1');
ok('1-3 레퍼런스: 사진 2 · 영상 1 · 오디오 1(칸은 주소 하나씩) · 글 @Image1 · @Image2 · @Video1 · @Audio1', Q.r1?.body.reference_images?.length === 2 && Q.r1.body.reference_images.every((r) => keysOf(r) === 'image_url' && /^https?:/.test(r.image_url)) && Q.r1.body.reference_videos?.length === 1 && Q.r1.body.reference_audios?.length === 1
  && /@Image1 이 @Image2 의 거리에서 @Video1 처럼 걷는다 · 소리는 @Audio1/.test(Q.r1.body.prompt) && Q.r1.body.ratio === '9:16' && Q.r1.body.duration === 10, Q.r1?.body);
ok('1-3 넣은 순서 그대로: 1번 = A.png · 2번 = B.png', keyOf(Q.r1?.body.reference_images?.[0]?.image_url).includes(md5of(R('A.png')).slice(0, 8)) && keyOf(Q.r1?.body.reference_images?.[1]?.image_url).includes(md5of(R('B.png')).slice(0, 8)), (Q.r1?.body.reference_images || []).map((r) => keyOf(r.image_url)));
ok('1-3 1080p · 30fps · 모노 영상 → 1280x720 · 24fps · 5초로 맞춰 보냄', fits(Q.r1?.videos?.[0], 1280, 720) && Math.abs(Q.r1.videos[0].sec - 5) < 0.12, Q.r1?.videos);
await panelClear(); await setS({ mode: 'multimodal_reference', duration: 5 }); await add('audio_url', 'reference_audio', cAud, 'mt_a.wav'); await measured();
await send('MT-R2 [Audio 1] 에 맞춰 춤춘다'); Q.r2 = await one('MT-R2');
ok('1-4 오디오 하나만 있는 레퍼런스도 나감', Q.r2?.body.reference_audios?.length === 1 && !Q.r2.body.reference_images && !Q.r2.body.reference_videos, { b: Q.r2?.body, w: lastWarn });
await panelClear(); await setS({ mode: 'edit_video', ratio: '9:16', duration: 5 }); await add('video_url', 'reference_video', cV7, 'mt_v7.mp4'); await add('image_url', 'reference_image', cImg2, 'mt_b.png'); await measured();
await send('MT-E1 [Video 1] 의 하늘을 [Image 1] 처럼 바꿔 줘'); Q.e1 = await one('MT-E1');
ok('1-5 편집(원본 7.375초 16:9): 영상 하나 + 사진 · 길이 8(원본에 맞춤, 저장값 5 가 아님) · 비율 16:9(원본, 저장값 9:16 이 아님)', Q.e1?.body.duration === 8 && Q.e1.body.ratio === '16:9' && Q.e1.body.reference_videos?.length === 1 && Q.e1.body.reference_images?.length === 1 && !Q.e1.body.previous_video && /@Video1 의 하늘을 @Image1 처럼/.test(Q.e1.body.prompt), Q.e1?.body);
ok('1-5 이미 규격에 맞는 영상은 손대지 않고 그대로(바이트 같음)', Q.e1?.videos?.[0]?.md5 === md5of(R('fl-7s.mp4')), Q.e1?.videos);
await panelClear(); await setS({ mode: 'extend_video', ratio: '16:9', duration: 6 }); await add('video_url', 'reference_video', cVert, 'mt_vert.mov'); await measured();
await send('MT-X1 [Video 1] 다음에 문이 열린다'); Q.x1 = await one('MT-X1');
ok('1-6 이어 만들기(세로 60fps mov): previous_video 하나 · 720x1280 · 24fps 로 맞춤 · 비율 9:16(앞 영상) · 새로 만드는 6초 · 글은 the previous video', !!Q.x1?.body.previous_video && !Q.x1.body.reference_videos && fits(Q.x1.videos?.[0], 720, 1280) && Q.x1.body.ratio === '9:16' && Q.x1.body.duration === 6 && /the previous video 다음에 문이/.test(Q.x1.body.prompt), { b: Q.x1?.body, v: Q.x1?.videos });
await panelClear(); await setS({ mode: 'multimodal_reference', duration: 4 }); await add('video_url', 'reference_video', c30, 'mt_30.mp4'); await measured();
await send('MT-R3 [Video 1] 의 움직임'); Q.r3 = await one('MT-R3', 60000);
ok('1-7 30.08초 영상 → 30초 안으로 끝을 조금 깎아 보냄(거절당하지 않게)', fits(Q.r3?.videos?.[0], 1280, 720) && Q.r3.videos[0].sec <= 30 && Q.r3.videos[0].sec > 29.7, Q.r3?.videos);
// 이어 만들기는 끝 장면에서 이어진다 — 앞 0.1초만 빨간 30.08초 영상을 보내 앞이 깎였는지(첫 장면이 빨강이 아닌지) 본다. 레퍼런스로 넣으면 끝이 깎여 빨강 그대로.
const redFirst = async (u) => { const f = R(`${process.pid}-first.mp4`); fs.writeFileSync(f, Buffer.from(await (await fetch(u)).arrayBuffer())); const b = execFileSync('ffmpeg', ['-v', 'error', '-i', f, '-frames:v', '1', '-vf', 'scale=1:1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-']); fs.rmSync(f, { force: true }); return b[0] > 200 && b[1] < 60; };
await panelClear(); await setS({ mode: 'extend_video', duration: 4 }); await add('video_url', 'reference_video', cRed, 'mt_red30.mp4'); await measured();
await send('MT-XR 이어서'); Q.xr = await one('MT-XR', 60000); const xrRed = Q.xr?.videos?.[0]?.url ? await redFirst(Q.xr.videos[0].url) : null;
await setS({ mode: 'multimodal_reference', duration: 4 }); await send('MT-RR [Video 1] 처럼'); Q.rr = await one('MT-RR', 60000); const rrRed = Q.rr?.videos?.[0]?.url ? await redFirst(Q.rr.videos[0].url) : null;
ok('1-8 30.08초 영상 — 이어 만들기는 앞을, 레퍼런스는 끝을 깎음 · 둘 다 30초 안', !Q.xr?.why && !Q.rr?.why && Q.xr?.videos?.[0]?.sec <= 30 && Q.xr.videos[0].sec > 29.7 && Q.rr?.videos?.[0]?.sec <= 30 && xrRed === false && rrRed === true, { xr: Q.xr?.videos, rr: Q.rr?.videos, xrRed, rrRed });

// ── 2. 모두 대기 → 생성 → 성공 ──
const TAGS = ['MT-T1 ', 'MT-T2 ', 'MT-R1', 'MT-R2', 'MT-E1', 'MT-X1', 'MT-R3'], ends = {};
for (const t of TAGS) ends[t] = (await settle(t))[0];
ok('2 일곱 카드 모두 성공 · 작업 번호', TAGS.every((t) => ends[t]?.st === 'succeeded' && /^video_/.test(ends[t].task)), Object.fromEntries(TAGS.map((t) => [t, `${ends[t]?.st} ${ends[t]?.err || ''}`])));
ok('2 카드의 영상 주소는 이 PC 서버(/api/media) — 메타 주소가 아님(키가 있어야 열린다)', TAGS.every((t) => ends[t]?.video === `/api/media/${ends[t].task}?provider=meta&ext=.mp4`), ends['MT-T1 ']?.video);
ok('2 카드의 apiPrompt = 실제로 나간 글 · 편집 카드의 길이 = 실제로 나간 8초', ends['MT-R1']?.api === Q.r1?.body.prompt && ends['MT-E1']?.used?.duration === 8, { api: ends['MT-R1']?.api, dur: ends['MT-E1']?.used?.duration });
ok('2 편집 · 이어 만들기 카드의 비율 기록은 다른 모델과 같이 adaptive(화면에는 원본 비율)', ends['MT-E1']?.used?.ratio === 'adaptive' && ends['MT-X1']?.used?.ratio === 'adaptive', { e: ends['MT-E1']?.used?.ratio, x: ends['MT-X1']?.used?.ratio });
ok('2 저장된 값이 바뀐 카드의 기록도 실제로 나간 값(720p)', ends['MT-T2 ']?.used?.resolution === '720p' && ends['MT-T2 '].used.duration === Q.t2?.body.duration && ends['MT-T2 '].used.ratio === Q.t2?.body.ratio, ends['MT-T2 ']?.used);
const leak = await S(`return /mt-test|\\/v1\\/videos/.test(JSON.stringify(S.getState().projects));`);
ok('2 화면 저장소에 키 · 메타 주소가 없음', leak === false);

// ── 3. 시트(usage_sec, provider meta) 한 작업 한 줄 · NCP 는 meta/ 폴더 · 받기 · 재생 ──
const ids = TAGS.map((t) => ends[t]?.task).filter(Boolean);
const us = await waitFor(hw, (h) => ids.every((id) => h.usage.some((u) => u.task_id === id)), 120000, 1000);
const rowOf = (id) => us.usage.find((u) => u.task_id === id);
ok('3 성공한 작업마다 usage_sec 한 줄(겹침 없음)', ids.length === 7 && ids.every((id) => us.usage.filter((u) => u.task_id === id).length === 1), ids.map((id) => us.usage.filter((u) => u.task_id === id).length));
const a = rowOf(ends['MT-T1 ']?.task), b = rowOf(ends['MT-R1']?.task), c = rowOf(ends['MT-E1']?.task), d = rowOf(ends['MT-X1']?.task);
ok('3 글→영상 줄: provider meta · 모델 · 720p · 나온 30초 · 넣은 0초', a?.provider === 'meta' && a.model === MV && a.resolution === '720p' && a.output_video_sec === 30 && !Number(a.input_video_sec), a);
ok('3 레퍼런스 줄: 넣은 영상 5초 · 나온 10초 / 편집 줄: 7.38초 · 8초 / 이어 만들기 줄: 4.5초 · 새로 만든 6초', Math.abs(Number(b?.input_video_sec) - 5) < 0.12 && b.output_video_sec === 10 && Math.abs(Number(c?.input_video_sec) - 7.38) < 0.06 && c.output_video_sec === 8 && Math.abs(Number(d?.input_video_sec) - 4.5) < 0.12 && d.output_video_sec === 6, { b, c, d });
const pp = await waitFor(puts, (p) => ids.every((id) => p.some((x) => x.path.includes('/meta/') && x.path.includes(id))), 90000, 1000);
ok('3 NCP 보관은 meta/ 폴더', ids.every((id) => pp.some((x) => x.path.includes('/meta/') && x.path.includes(id))), pp.map((x) => x.path).filter((x) => /meta|muse/.test(x)).slice(0, 6));
const dl = await fetch(`${API}${ends['MT-T1 ']?.video}`), dlLen = dl.ok ? (await dl.arrayBuffer()).byteLength : 0;
ok('3 받기(/api/media) → 200 · 영상 바이트', dl.status === 200 && dlLen > 1000, { st: dl.status, dlLen });
const hits3 = (await mt()).hits;
ok('3 결과는 키를 붙여 받음(키 없이 두드린 적 없음)', hits3.length > 0 && hits3.every((h) => h.st !== 401), hits3.filter((h) => h.st === 401).slice(0, 3));
const fname = await S(`return M.downloadFilenameFor({ videoUrl: ${J(ends['MT-T1 ']?.video)}, taskId: ${J(ends['MT-T1 ']?.task)}, usedSettings: { model: '${MV}' } });`);
ok('3 받은 파일 이름 meta-날짜-작업번호.mp4(회사 기호 = NCP 폴더 이름, brandOf)', new RegExp('^meta-\\d{4}-\\d\\d-\\d\\d-' + ends['MT-T1 ']?.task + '\\.mp4$').test(fname), fname);
await S(`S.getState().setCurrentProjectId(${J(pid)}); return 1;`);
const vid = await waitFor(() => main.ev(`(() => { const c = document.getElementById('msg-${ends['MT-R3']?.id}'); if (!c) return ''; c.scrollIntoView({ block: 'center' }); const v = c.querySelector('video'); if (!v) c.querySelector('.aspect-video')?.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, movementX: 6, movementY: 2 })); return JSON.stringify({ v: !!v, w: v ? v.videoWidth : 0, err: v && v.error ? v.error.code : 0 }); })()`), (v) => v && JSON.parse(v).w > 0, 25000, 700);
ok('3 카드에서 재생됨', !!vid && JSON.parse(vid).w > 0 && !JSON.parse(vid).err, vid);
// 앱을 껐다 켜도 이어지게 디스크에 남긴다 — 넣은 영상의 초는 조회 답에 없다
const findFile = (dir, n, depth = 6) => { for (const e of fs.readdirSync(dir, { withFileTypes: true })) { const f = path.join(dir, e.name); if (e.isFile() && e.name === n) return f; if (e.isDirectory() && depth > 0 && !/^(Cache|Code Cache|GPU.*|.*GPUCache)$/.test(e.name)) { const r = findFile(f, n, depth - 1); if (r) return r; } } return ''; };
const tpf = findFile(path.join(DATA, `slot${P.SLOT}`), 'task-project.json');
const tpj = tpf ? JSON.parse(fs.readFileSync(tpf, 'utf8'))[ends['MT-E1']?.task] : null;
ok('3 디스크 기록: provider meta · 보낸 값(다시 켜도 이어짐)', tpj?.provider === 'meta' && tpj.mt?.dur === 8 && tpj.mt.ratio === '16:9' && tpj.mt.refs === 2 && Math.abs(tpj.mt.inSec - 7.38) < 0.06, { tpf: !!tpf, tpj });

// ── 4. 결과 받기의 갈래 — 딴 곳으로 넘김 · 한도 · 없어짐 ──
await fakeSet({ mtRedirect: 'MT-RD' }); await panelClear(); await setS({});
await send('MT-RD 결과를 딴 곳으로 넘김'); const rd = (await settle('MT-RD'))[0]; const rdPut = await waitFor(puts, (p) => p.some((x) => x.path.includes('/meta/') && x.path.includes(rd?.task)), 60000, 1000);
const rdHits = (await mt()).hits.filter((h) => h.id === rd?.task);
ok('4-1 302 로 넘기면 따라가 받아 보관 — 넘어간 곳에는 키를 안 보냄', rdPut.some((x) => x.path.includes('/meta/') && x.path.includes(rd?.task)) && rdHits.some((h) => h.st === 302) && rdHits.some((h) => h.via === 'open') && rdHits.filter((h) => h.via === 'open').every((h) => h.auth === false), rdHits);
await fakeSet({ mtFile429: 1 }); await send('MT-RL 보관이 한도에 걸림'); const rl = (await settle('MT-RL'))[0], rlPut = await waitFor(puts, (p) => p.some((x) => x.path.includes('/meta/') && x.path.includes(rl?.task)), 90000, 1000);
ok('4-2 보관이 429 를 만나도 기다렸다 받아 올림', !!rl?.task && rlPut.some((x) => x.path.includes('/meta/') && x.path.includes(rl?.task)), (await mt()).hits.filter((h) => h.id === rl?.task));
// 한도가 길면(45초 넘게) 기다리지 않는다 — 그래도 실패로 세지 않고 줄에 남겼다가 풀리면 올린다(여러 번 세면 받을 수 있는 영상을 포기한다).
await fakeSet({ mtFile429: 9, mtRetryAfter: 50 }); await send('MT-RQ 보관이 긴 한도에 걸림'); const rq = (await settle('MT-RQ'))[0];
const nq = () => { try { return JSON.parse(fs.readFileSync(findFile(path.join(DATA, `slot${P.SLOT}`), 'ncp-archive-queue.json'), 'utf8')).find((x) => x.taskId === rq?.task) || null; } catch { return null; } };
await waitFor(async () => (await mt()).hits.some((h) => h.id === rq?.task && h.st === 429), (v) => v, 30000, 500); await sleep(1500);
const rq1 = nq(); await fakeSet({ mtFile429: 0, mtRetryAfter: 2 }); await sleep(50000);
await send('MT-RQ2 다음 영상이 끝나면 줄이 다시 돈다'); await settle('MT-RQ2'); const rqPut = await waitFor(puts, (p) => p.some((x) => x.path.includes('/meta/') && x.path.includes(rq?.task)), 60000, 1000);
ok('4-2 긴 한도(50초)에 걸린 보관은 실패로 세지 않고 줄에 남았다가 풀린 뒤 올림', !!rq?.task && rq1 && rq1.tries === 0 && rqPut.some((x) => x.path.includes('/meta/') && x.path.includes(rq?.task)), { rq, tries: rq1?.tries, hits: (await mt()).hits.filter((h) => h.id === rq?.task).map((h) => h.st) });
const goneId = 'video_' + crypto.randomBytes(12).toString('hex'), gone = await fetch(`${API}/api/media/${goneId}?provider=meta&ext=.mp4`), goneJ = await gone.json().catch(() => null);
ok('4-3 없는 결과 → 404 + 한국어 이유(mt_url_expired)', gone.status === 404 && goneJ?.code === 'mt_url_expired' && /30일/.test(goneJ.error), { st: gone.status, goneJ });
await fakeSet({ mtFile429: 5 }); const lim = await fetch(`${API}/api/media/${goneId}?provider=meta&ext=.mp4`), limJ = await lim.json().catch(() => null); await fakeSet({ mtFile429: 0 });
ok('4-4 한도에 걸린 받기는 "없어짐" 이 아니라 503(다시 시도)', lim.status === 503 && limJ?.code === 'mt_unavailable' && /한도/.test(limJ.error), { st: lim.status, limJ });
const evil = await fetch(`${API}/api/download?url=${encodeURIComponent(`https://api.meta.ai.fw-evil.invalid/v1/videos/${goneId}/content`)}&filename=x.mp4`);
ok('4-5 비슷한 이름의 딴 호스트는 받기도 거절', evil.status >= 400 && evil.status < 500, evil.status);
await sleep(6000);   // 위 429 가 건 쉬는 시간(5초)이 풀리게

// ── 5. 취소 — 메타는 취소 API 가 없다 ──
await setS({}); await send('MT-PEND MTPEND 오래 기다리는 작업');
const p5 = await waitFor(() => cards('MT-PEND'), (x) => x[0]?.task, 20000);
await S(`await S.getState().cancelTask(${J(pid)}, ${J(p5[0]?.id)}, ${J(p5[0]?.task)}); return 1;`); await sleep(1500);
const p5b = (await cards('MT-PEND'))[0], msgs = await main.ev(`JSON.stringify(window.__cancelMsgs)`).then(JSON.parse);
ok('5 취소 → 카드는 계속 · "취소할 수 없어요" 토스트', p5b && p5b.st !== 'failed' && msgs.some((m) => m.taskId === p5[0].task && /Muse Video 2 는 만든 작업을 취소할 수 없어요/.test(m.message)), { p5b, msgs });

// ── 6. 오류 · 과금 표시 — 한 번만 보내고 카드에 남는다 ──
const tr = (err) => S(`const T = await import('/src/lib/translate-error.ts'); return T.translateError(${J(err || '')}, { model: '${MV}' });`);
const bad = async (tag, text, set = {}) => { await fakeSet(set); await send(`${tag} ${text}`); const x = (await settle(tag))[0]; return { x, t: await tr(x?.err), n: (await reqs(tag)).length }; };
const usageHas = async (id) => (await hw()).usage.some((u) => u.task_id === id);
const e1 = await bad('MT-X1F', 'MTFAIL');
ok('6-1 생성 실패 → 실패 카드 · 과금이 없다고 말하지 않음(문서에 없음)', e1.x?.st === 'failed' && /mttask_generation_failed/.test(e1.x.err) && e1.x.charged !== 'none' && /실패했어요/.test(e1.t) && !/과금 없음/.test(e1.t) && e1.n === 1, e1);
const e2 = await bad('MT-X2F', 'MTMOD');
ok('6-2 결과 검수 → 실패 · 검수라는 글 · 까닭', e2.x?.st === 'failed' && /검수/.test(e2.t) && e2.x.charged !== 'none' && !/자동 인증/.test(e2.t), e2);
const e3 = await bad('MT-X3F', 'MTDENY');
ok('6-3 만들기에서 검수 거절(400) → 과금 없음 · 한 번만', e3.x?.st === 'failed' && e3.x.charged === 'none' && /검수/.test(e3.t) && e3.n === 1, e3);
const e4 = await bad('MT-X4F', '결제', { mt402: 1 });
ok('6-4 402 → 한 번만 · charged none · 결제 글', e4.x?.st === 'failed' && e4.x.charged === 'none' && e4.n === 1 && /결제/.test(e4.t), e4);
const e5 = await bad('MT-X5F', '서버 오류', { mt500: 1 });
ok('6-5 만들기 500 → 한 번만 · charged unknown · 바로 다시 보내지 말라는 글', e5.x?.st === 'failed' && e5.x.charged === 'unknown' && e5.n === 1 && /다시 보내지/.test(e5.t), e5);
const e5b = await bad('MT-X5G', '처음 보는 코드의 서버 오류', { mt500: 1, mt500Code: 'api_error' }); await fakeSet({ mt500Code: '' });
ok('6-5 서버 오류가 처음 보는 코드(api_error)로 와도 "과금 없음" 이라고 말하지 않음', e5b.x?.st === 'failed' && e5b.x.charged === 'unknown' && /다시 보내지/.test(e5b.t) && !/과금 없음/.test(e5b.t), e5b);
const e6 = await bad('MT-X6F', '답이 끊김', { mtDrop: 1 });
ok('6-6 보낸 뒤 답이 끊김 → 다시 보내지 않음(두 번 과금 길) · charged unknown', e6.x?.st === 'failed' && e6.x.charged === 'unknown' && e6.n === 1 && !e6.x.task, e6);
const e7 = await bad('MT-X7F', '번호 없는 200', { mtNoId: 1 });
ok('6-7 200 인데 작업 번호 없음 → 실패 · charged unknown · 한 번만', e7.x?.st === 'failed' && e7.x.charged === 'unknown' && e7.n === 1, e7);
const e8 = await bad('MT-X8F', '번호 없는 202', { mtNoId: 1, mtNoIdSt: 202 }); await fakeSet({ mtNoIdSt: 0 });
ok('6-7 202 인데 작업 번호 없음 → "과금 없음" 이라고 말하지 않음 · 한 번만', e8.x?.st === 'failed' && e8.x.charged === 'unknown' && e8.n === 1 && /생겼는지 몰라요/.test(e8.t) && !/과금 없음/.test(e8.t), e8);
ok('6 실패한 작업은 시트에 안 올라감', !(await Promise.all([e1, e2].map((e) => usageHas(e.x?.task)))).some(Boolean));
await send('MT-X9 MTODD 처음 보는 상태'); const o9 = (await settle('MT-X9'))[0];
ok('6-8 문서에 없는 상태가 와도 닫지 않고 기다려 성공', o9?.st === 'succeeded', o9);
await fakeSet({ mtEdge: 2, mtPoll500: 1 }); await send('MT-XE 앞단이 대신 오류를 답함'); const oE = (await settle('MT-XE'))[0];
ok('6-9 조회에 500 · 503 {"status":"failed"}(작업 번호 없음) → 실패로 닫지 않고 다시 물어 성공(닫으면 과금된 영상을 잃음)', oE?.st === 'succeeded' && !!oE.video, oE);
await fakeSet({ mtPoll429: 1 }); await send('MT-XL 조회가 한도에 걸림'); const oL = (await settle('MT-XL'))[0];
ok('6-10 조회가 429 여도 카드는 진행 중으로 남아 성공', oL?.st === 'succeeded', oL);
await send('MT-XB MTGONE 막 만든 작업이 안 보임'); await sleep(9000); const oB = (await cards('MT-XB'))[0];
ok('6-11 막 만든 작업이 "없는 작업" 이라 해도 닫지 않음(하루 안)', oB?.task && oB.st !== 'failed', oB);
const unk = await fetch(`${API}/api/meta/tasks/${goneId}?model=${MV}`), unkJ = await unk.json().catch(() => null);
ok('6-12 이 PC 가 모르는 · 없는 작업 → expired', unk.status === 200 && unkJ?.status === 'expired' && unkJ.error?.code === 'TaskNotFound', { st: unk.status, unkJ });

// ── 7. 분당 한도(429) — 메타 줄에 서서 저절로 · BytePlus 줄이 막혀 있어도 따로 나감 ──
await fakeSet({ refuse: 50, mt429: 1 });
await setS({ model: S20, mode: 'text_to_video', resolution: '720p', duration: 5 }); await send('BPBUSY 시댄스 줄이 꽉 참');
const bpc = await waitFor(() => cards('BPBUSY'), (x) => x[0]?.kind === 'busy', 15000);
await setS({}); await send('MT-Q1 분당 한도'); const q1 = (await cards('MT-Q1'))[0];
const banner = await main.ev(`[...document.querySelectorAll('[data-bp-fix="busy"]')].map((x) => x.textContent).join(' || ')`);
ok('7 429 → 카드가 실패하지 않고 줄에 섬 · 안내에 메타(BytePlus 라고 하지 않음)', q1?.st === 'queued' && q1.kind === 'busy' && /메타 분당 요청 한도/.test(q1.content) && /메타의 분당 요청 한도/.test(banner), { q1, banner: banner.slice(0, 300) });
const q1b = await waitFor(() => cards('MT-Q1'), (x) => !!x[0]?.task, 60000, 500), bpStill = (await cards('BPBUSY'))[0];
const marks = (await mt()).marks.filter((m) => m.text.includes('MT-Q1')).map((m) => m.what);
ok('7 한도가 풀리면 저절로 나감(429 1 + 받음 1) · 그동안 시댄스 카드는 자기 줄에서 그대로', q1b[0]?.task && q1b[0].id === q1?.id && J(marks) === '["429","in"]' && bpStill?.kind === 'busy' && !bpStill.task && bpc[0]?.kind === 'busy', { marks, bpStill });
const q1e = (await settle('MT-Q1'))[0]; ok('7 그 카드가 끝까지 성공', q1e?.st === 'succeeded', q1e);
await fakeSet({ mt429: 50 }); await send('MT-Q2 기다리다 취소'); await waitFor(() => cards('MT-Q2'), (x) => x[0]?.kind === 'busy', 15000);
await main.ev(`(() => { const all = [...document.querySelectorAll('[data-bp-fix="busy"]')].filter((x) => /메타/.test(x.textContent) && x.getBoundingClientRect().width > 0); const b = all.pop()?.querySelector('button'); if (b) b.click(); return !!b; })()`);
await sleep(800); const nQ2 = (await reqs('MT-Q2')).length; await fakeSet({ mt429: 0, refuse: 0 }); await sleep(26000); const q2 = (await cards('MT-Q2'))[0];
ok('7 줄에서 취소하면 더 보내지 않음', q2?.st === 'failed' && !q2.task && /취소/.test(q2.err) && (await reqs('MT-Q2')).length === nQ2, { q2, nQ2 });
await waitFor(() => cards('BPBUSY'), (x) => !!x[0]?.task || x[0]?.st === 'failed', 60000);

// ── 8. 못 보내는 조합은 안 나간다(과금 없음) ──
const none = async (tag, re, setup, text = '못 보냄') => { await panelClear(); await setup(); const w = await send(`${tag} ${text}`); await sleep(700); const cs = await cards(tag), said = [...w, ...cs.map((x) => x.err)].join(' | '); return { ok: (await reqs(tag)).length === 0 && re.test(said) && cs.every((x) => x.charged === 'none'), said, cs: cs.map((x) => [x.st, x.charged]) }; };
const ref = (o = {}) => setS({ mode: 'multimodal_reference', ...o });
const n1 = await none('MT-N1', /20(개|장)까지/, async () => { await ref(); for (let i = 0; i < 21; i++) await add('image_url', 'reference_image', i % 2 ? cImg1 : cImg2, `n${i}.png`); });
ok('8-1 사진 21장 → 안 나감 · 20장까지', n1.ok, n1);
const n2 = await none('MT-N2', /4초|초/, async () => { await ref(); await add('video_url', 'reference_video', c2, 'v2.mp4'); await measured(); });
ok('8-2 2초 영상 → 안 나감 · 이유(4초부터)', n2.ok, n2);
const n3 = await none('MT-N3', /30(\.\d)?초|합/, async () => { await ref(); for (const f of ['a', 'b', 'c', 'd', 'e']) await add('video_url', 'reference_video', cV7, `${f}.mp4`); await measured(); });
ok('8-3 7.4초 영상 다섯(합계 37초) → 안 나감 · 합쳐 30초', n3.ok, n3);
const n4 = await none('MT-N4', /비율/, async () => { await ref(); await add('video_url', 'reference_video', c54, 'v54.mp4'); await measured(); await waitFor(() => S(`return S.getState().projects.find(x => x.id === ${J(pid)}).assets.every(a => Number(a.width) > 0);`), (v) => v === true, 15000); });
ok('8-4 5:4 영상 → 안 나감 · 받는 비율을 알려 줌(앱이 몰래 자르지 않음)', n4.ok, n4);
const n6 = await none('MT-N6', /레퍼런스가 없/, () => ref());
ok('8-5 레퍼런스 모드에 레퍼런스 없음 → 안 나감 · 이유', n6.ok, n6);
const n7 = await none('MT-N7', /에셋/, async () => { await ref(); await S(`S.getState().addAsset(${J(pid)}, { type: 'image_url', url: 'asset://asset-20260410114236-8cdfz', role: 'reference_image', file_name: 'as', thumbnailUrl: '' }); return 1;`); });
ok('8-6 BytePlus 에셋 ID → 안 나감 · 이유', n7.ok, n7);
const n8 = await none('MT-N8', /@Image3|Image 3/, async () => { await ref(); await add('image_url', 'reference_image', cImg1, 'a.png'); }, '[Image 3] 이 걷는다');
ok('8-7 넣지 않은 번호를 부름 → 안 나감 · 이유(메타는 거절한다)', n8.ok, n8);
// 화면을 거치지 않은 요청도 서버가 막는다
const srv = async (b) => { const n = (await mt()).seen.length, r = await post('/api/meta/tasks', b); return { st: r.st, code: r.j?.error?.code, msg: r.j?.error?.message, charged: r.j?.charged, sent: (await mt()).seen.length - n }; };
const T5 = { model: MV, prompt: 'MT-SV x', resolution: '720p', ratio: '16:9', duration: 5, project: '시험용', project_id: 'EVK' };
const sv = [await srv({ ...T5, model: 'muse-9' }), await srv({ ...T5, duration: 'auto' }), await srv({ ...T5, project: undefined, project_id: undefined }), await srv({ ...T5, reference_videos: [{ video_url: 'https://example.com/a.mp4' }] })];
ok('8-8 서버: 모르는 모델 · 자동 길이 · 프로젝트 코드 없음 · 주소로 넣은 영상 → 안 나감 · charged none', sv.every((x) => x.st >= 400 && x.st < 500 && x.charged === 'none' && x.sent === 0), sv);
// 앱이 올린 것을 이 실행이 기억하지 못해도(다시 켠 뒤 줄에서 보내기 · 에이전트) R2 에서 받아 맞춘다
const put = async (f, name) => { const url = `${FAKE}/fake/${name}`; await fetch(url, { method: 'PUT', body: fs.readFileSync(R(f)) }); return url; };
const sR = await srv({ ...T5, prompt: 'MT-SVR @Video1', reference_videos: [{ video_url: await put('mt-hd30.mp4', 'refs/mt-again.mp4') }] }), qR = await one('MT-SVR', 5000);
ok('8-9 서버: 이 PC 에 파일이 없으면 R2 에서 받아 맞춰 보냄', sR.st === 200 && fits(qR?.videos?.[0], 1280, 720), { sR, v: qR?.videos });
const s54 = await srv({ ...T5, prompt: 'MT-SV5 @Video1', reference_videos: [{ video_url: await put('mt-54.mp4', 'refs/mt-54.mp4') }] });
ok('8-10 서버: 못 맞추는 비율은 보내기 전에 막음 · 이유 · 과금 없음', s54.st === 400 && s54.code === 'bad_video' && s54.charged === 'none' && s54.sent === 0 && /900×720/.test(s54.msg), s54);

// ── 8-11. @어셋(라이브러리 인물) 섞기 — 번호 · 순서가 꼬이지 않고 BytePlus 에셋(asset://)이 새지 않는다 ──
const libId = JSON.parse(await main.ev(`(async () => { const U = await import('/src/lib/utils.ts'); const b = await (await fetch('data:image/png;base64,${fs.readFileSync(R('S.png')).toString('base64')}')).blob(); return JSON.stringify({ id: await U.storeLibraryImage(new File([b], 'S.png', { type: 'image/png' }), 'S.png') }); })()`)).id;
const elId = await S(`const st = S.getState(); const col = st.createCollection('MTW'); const act = { id: 'asset-mtw', status: 'active', at: Date.now() };
  st.addElementAsset({ collectionId: col, category: 'character', name: 'MTW', description: '', images: [{ id: 'mtw1', libId: ${J(libId)}, thumbnailUrl: '', file_name: 'S.png', bpAssets: { '2DT': act, 'EVK': act, 'TA': act } }] }); return S.getState().elementAssets.find(e => e.name === 'MTW').id;`);
await panelClear(); await ref(); await add('image_url', 'reference_image', cImg1, 'mt_a.png');
await send(`MT-EL [Image 1] 의 거리에 <span class="element-pill" data-element-id="${elId}" contenteditable="false">@MTW</span> 가 서 있다`); Q.el = await one('MT-EL');
ok('8-11 패널 사진 + @어셋: @Image1 · @Image2 · 둘 다 http · 1번 A.png · 2번 S.png', /@Image1 의 거리에 @Image2 가 서 있다/.test(Q.el?.body.prompt || '') && Q.el.body.reference_images?.length === 2 && Q.el.body.reference_images.every((r) => /^https?:/.test(r.image_url)) && keyOf(Q.el.body.reference_images[0].image_url).includes(md5of(R('A.png')).slice(0, 8)) && keyOf(Q.el.body.reference_images[1].image_url).includes(md5of(R('S.png')).slice(0, 8)), Q.el?.body);

// ── 9. 같은 순간 Enter 두 번 → 요청 1건 · 카드 1장 / ×3 은 영상을 한 번만 맞춘다 ──
await panelClear(); await setS({}); await S(`S.getState().setCurrentProjectId(${J(pid)}); return 1;`); await sleep(800);
await main.ev(`(() => { const ed = document.querySelector('[contenteditable="true"]'); ed.innerHTML = 'MT-DBL 같은 순간 두 번'; const k = () => ed.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); k(); k(); return 1; })()`);
await one('MT-DBL', 20000); await sleep(2500);
ok('9 같은 순간 Enter 두 번 → 만들기 1건 · 카드 1장', (await reqs('MT-DBL')).length === 1 && (await cards('MT-DBL')).length === 1, { r: (await reqs('MT-DBL')).length, c: (await cards('MT-DBL')).length });
await ref({ output_count: 3 }); await add('video_url', 'reference_video', cHd, 'mt_hd30.mp4'); await measured();
await send('MT-N3X [Video 1] 처럼 셋'); const x3 = await waitFor(() => reqs('MT-N3X'), (r) => r.length >= 3 && r.every((x) => x.videos), 60000);
ok('9 ×3 → 만들기 3건 · 셋 다 규격에 맞음 · 맞춘 파일은 하나(한 번만 맞춤)', x3.length === 3 && x3.every((x) => fits(x.videos?.[0], 1280, 720)) && new Set(x3.map((x) => x.videos[0].md5)).size === 1 && new Set(x3.map((x) => keyOf(x.body.reference_videos[0].video_url))).size === 1, x3.map((x) => ({ why: x.why, k: keyOf(x.body.reference_videos?.[0]?.video_url), v: x.videos?.[0]?.width })));

// ── 9-2. 영상을 맞추는 사이 카드를 지우거나 창이 끊기면 보내지 않는다(받을 카드가 없는데 과금만 된다) ──
await ref(); await add('video_url', 'reference_video', cHd25, 'mt_hd25.mp4'); await measured();
await S(`window.__p92 = R.sendRequest({ projectId: ${J(pid)}, promptHtml: 'MT-DEL [Video 1] 처럼', settings: S.getState().projects.find(x => x.id === ${J(pid)}).settings, assets: S.getState().projects.find(x => x.id === ${J(pid)}).assets }, { warn: () => {} }); return 1;`);
const d1 = await waitFor(() => cards('MT-DEL'), (c) => c.length === 1, 20000, 100); await sleep(700); const d1n = (await reqs('MT-DEL')).length;
await S(`S.getState().deleteMessage(${J(pid)}, ${J(d1[0]?.id || '')}); return 1;`);
await main.ev(`(async () => { await window.__p92; return 1; })()`); const kept = await srv({ ...T5, prompt: 'MT-AFT @Video1', reference_videos: [{ video_url: await put('mt-hd30.mp4', 'refs/mt-again.mp4') }] }); await sleep(3000);
ok('9-2 영상을 맞추는 사이 카드를 지움 → 메타로 보내지 않음 · 다음 요청은 그대로 나감', d1.length === 1 && d1n === 0 && (await reqs('MT-DEL')).length === 0 && kept.st === 200, { card: d1.length, before: d1n, after: (await reqs('MT-DEL')).length, kept });

// ── 10. 패널 — 목록 · 칸이 모델에 맞게 ──
await panelClear(); await ref(); await add('image_url', 'reference_image', cImg1, 'mt_a.png'); await sleep(700);
const panel = await main.ev(`(async () => { const b = document.querySelector('[data-model-select]'); b.click(); await new Promise(r => setTimeout(r, 400));
  const opts = [...document.querySelectorAll('[data-model-option]')].map(e => e.dataset.modelOption).filter(x => /^muse/.test(x)); const list = document.querySelector('[data-model-group="meta"]')?.getAttribute('aria-label'); document.querySelector('.fixed.inset-0.z-40')?.click(); await new Promise(r => setTimeout(r, 300));
  const t = document.body.innerText; return JSON.stringify({ opts, group: list === 'Meta', always: /소리는 늘 함께/.test(t), sec: /4~30초/.test(t), cert: /자동 인증/.test(t) }); })()`).then(JSON.parse);
ok('10 모델 목록에 Meta › Muse Video 2 · 소리 늘 들어감 · 영상 4~30초 · 실사 얼굴 자동 인증 칸 없음', J(panel.opts) === J([MV]) && panel.group && panel.always && panel.sec && !panel.cert, panel);

// 10-2 파라미터 가져오기 — 작성 칸이 다른 모델이어도 그 카드의 모델 · 모드 · 레퍼런스가 그대로 돌아온다(보내지는 않음)
const reuse = async (tag, other) => { await panelClear(); await setS(other); await sleep(400); const n = (await mt()).seen.length;
  await main.ev(`(document.querySelector('#msg-${ends[tag]?.id} button[title="프롬프트 재사용"]') || { click() {} }).click(), 1`); await sleep(2500);
  return { ...(await S(`const p = S.getState().projects.find(x => x.id === ${J(pid)}); const s = p.settings; return JSON.stringify({ model: s.model, mode: s.mode, res: s.resolution, ratio: s.ratio, dur: s.duration, a: p.assets.map(x => [x.type, x.cacheId]) });`).then(JSON.parse)), sent: (await mt()).seen.length - n, text: await main.ev(`document.querySelector('[contenteditable="true"]').innerText`) }; };
const S26o = { model: 'dreamina-seedance-2-6-261215', mode: 'text_to_video', resolution: '1080p', ratio: '4:3', duration: 12 };
const ruR = await reuse('MT-R1', S26o), ruE = await reuse('MT-E1', S26o), ruX = await reuse('MT-X1', S26o), ruT = await reuse('MT-T1 ', S26o);
ok('10-2 레퍼런스 카드 가져오기 → Muse · 720p · 9:16 · 10초 · 사진 2 + 영상 + 오디오(같은 파일 · 순서) · 글', ruR.model === MV && ruR.mode === 'multimodal_reference' && ruR.res === '720p' && ruR.ratio === '9:16' && ruR.dur === 10 && J(ruR.a) === J([['image_url', cImg1], ['image_url', cImg2], ['video_url', cHd], ['audio_url', cAud]]) && /MT-R1/.test(ruR.text) && ruR.sent === 0, ruR);
ok('10-2 편집 카드 → 편집 모드 · 원본 영상 + 사진 / 이어 만들기 카드 → 이어 만들기 · 6초 · 앞 영상 / 글→영상 카드 → 21:9 · 30초', ruE.model === MV && ruE.mode === 'edit_video' && J(ruE.a) === J([['video_url', cV7], ['image_url', cImg2]]) && ruX.model === MV && ruX.mode === 'extend_video' && ruX.dur === 6 && J(ruX.a) === J([['video_url', cVert]]) && ruT.model === MV && ruT.mode === 'text_to_video' && ruT.ratio === '21:9' && ruT.dur === 30 && !ruT.a.length && [ruE, ruX, ruT].every((x) => x.sent === 0), { ruE, ruX, ruT });
// 10-3 모델 바꾸기 — 안 맞는 값만 바뀌고 까닭을 말한다
const sw = await S(`const base = { ...M.defaultSettings, model: 'dreamina-seedance-2-6-261215', mode: 'multimodal_reference', resolution: '1080p', ratio: '9:16', duration: 12 }; const r = M.settingsForModel(base, '${MV}', { allow4k: true }), f = M.settingsForModel({ ...base, mode: 'image_to_video_first' }, '${MV}', { allow4k: true }), b = M.settingsForModel({ ...r.settings, duration: 30 }, 'MiniMax-H3', { allow4k: true });
  return JSON.stringify({ s: r.settings, ch: r.changes.map(c => c.key), fm: f.settings.mode, fch: f.changes.map(c => c.key), bd: b.settings.duration });`).then(JSON.parse);
ok('10-3 2.6 → Muse: 1080p 만 720p 로(비율 9:16 · 12초 그대로) · 첫 프레임 모드는 있는 모드로 바꾸고 알림 · Muse 30초 → H3 는 그 모델 한도(15초)로', sw.s.resolution === '720p' && sw.s.ratio === '9:16' && sw.s.duration === 12 && sw.ch.includes('resolution') && !sw.ch.includes('ratio') && !sw.ch.includes('duration') && ['text_to_video', 'multimodal_reference'].includes(sw.fm) && sw.fch.includes('mode') && sw.bd <= 15, sw);

// ── 11. 동시 생성 — Seedance 2.0 + Muse · 편집은 FLUX + Muse ──
const pd = (await cmd('project.create', { name: 'MTD ' + Date.now() % 100000, open: true }))?.result?.id; await sleep(600);
await setS({ model: S20, mode: 'multimodal_reference', ratio: '16:9', resolution: '720p', duration: 5 }, pd); await add('image_url', 'reference_image', cImg1, 'mt_a.png', {}, pd);
await S(`S.getState().setDualModel(${J(pd)}, ${J(MV)}); return 1;`); await S(`S.getState().setCurrentProjectId(${J(pd)}); return 1;`);
const dualBtn = await waitFor(() => main.ev(`(document.querySelector('[data-send-dual]') || {}).textContent || ''`), (v) => /2개 모델/.test(v), 8000);
const enter = async (html) => { await main.ev(`(() => { const ed = document.querySelector('[contenteditable="true"]'); ed.focus(); ed.innerHTML = ${J(html)}; ed.dispatchEvent(new Event('input', { bubbles: true })); return 1; })()`); await sleep(300);
  await main.ev(`(() => { document.querySelector('[contenteditable="true"]').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); return 1; })()`); };
await enter('MT-DUAL [Image 1] 이 걷는다');
Q.d = await one('MT-DUAL', 40000); const dc = await settle('MT-DUAL', 2, 120000, pd);
const bpSeen = (await getJ('/__seen')).filter((x) => J(x).includes('MT-DUAL'));
ok('11 동시 생성: 시댄스 1 · Muse 1 · 카드 둘 성공 · 같은 짝 · 메타 몸통에 짝 칸 없음', /2개 모델/.test(dualBtn) && bpSeen.length === 1 && (await reqs('MT-DUAL')).length === 1 && dc.length === 2 && dc.every((x) => x.st === 'succeeded') && dc[0].pair?.id && dc[0].pair.id === dc[1].pair?.id && !/pair/i.test(J(Q.d?.body)), { dualBtn, bp: bpSeen.length, dc: dc.map((x) => [x.st, x.err, x.pair?.id]) });
const mtCard = dc.find((x) => /^video_/.test(x.task)), row = await waitFor(async () => (await hw()).usage.find((u) => u.task_id === mtCard?.task), (v) => !!v, 60000, 1000);
ok('11 시트 메타 줄에 pair_id', row?.provider === 'meta' && row.pair_id === mtCard?.pair?.id, row);
await panelClear(pd); await setS({ model: FF, mode: 'edit_video', ratio: 'adaptive', resolution: '720p', duration: -1 }, pd); await add('video_url', 'reference_video', cV7, 'v7.mp4', {}, pd); await measured(pd);
await S(`S.getState().setDualModel(${J(pd)}, ${J(MV)}); return 1;`); await sleep(500);
const de = await S(`const p = S.getState().projects.find(x => x.id === ${J(pd)}); const f = (a, b, mode) => { const s = { ...p.settings, model: a, ...M.settingsDefaultsFor(a, mode), mode }; return M.dualFit(s, b, p.assets, { allow4k: true }).reasons; };
  return JSON.stringify({ fm: f('${FF}', '${MV}', 'edit_video'), mf: f('${MV}', '${FF}', 'edit_video'), sm: f('dreamina-seedance-2-5-260628', '${MV}', 'edit_video'), ch: M.settingsForModel(p.settings, '${MV}', { allow4k: true }).changes.map(c => c.key) });`).then(JSON.parse);
ok('11-2 편집 동시 생성 — FLUX · 시댄스와 어느 순서로도 막히지 않음', !de.fm.length && !de.mf.length && !de.sm.length && !de.ch.includes('duration') && !de.ch.includes('ratio'), de);
await enter('MT-DE [Video 1] 의 하늘을 노을로');
const dq = await waitFor(() => reqs('MT-DE'), (r) => r.length >= 1, 40000), dqF = await waitFor(async () => (await getJ('/__fl')).seen.filter((x) => String(x.body?.prompt || '').includes('MT-DE')), (r) => r.length >= 1, 20000);
ok('11-2 두 요청 — 둘 다 원본 7.4초 → 8초', dq.length === 1 && dqF.length === 1 && dq[0].body.duration === 8 && dqF[0].body.duration === 8 && !dq[0].why && !dqF[0].why, { m: dq[0]?.body, f: dqF[0]?.body });
await settle('MT-DE', 2, 120000, pd);
// 11-3 첫 모델(Muse 편집)은 비율 · 길이를 원본에 맞추고 둘째(시댄스 2.0 편집)는 작성 칸의 값으로 나간다 — 둘째 카드에서 가져와도 그 값이 돌아온다
await panelClear(pd); await setS({ mode: 'edit_video', ratio: '9:16', duration: 6 }, pd); await add('video_url', 'reference_video', cV7, 'v7.mp4', {}, pd); await measured(pd);
await S(`S.getState().setDualModel(${J(pd)}, ${J(S20)}); return 1;`); await sleep(500); await enter('MT-DR [Video 1] 을 흑백으로');
const drB = (await waitFor(async () => (await getJ('/__seen')).filter((x) => J(x).includes('MT-DR')), (r) => r.length >= 1, 40000))[0], drM = await waitFor(() => reqs('MT-DR'), (r) => r.length >= 1, 40000);
const drC = await settle('MT-DR', 2, 120000, pd), drS = drC.find((x) => x.used?.model === S20 || !/^video_/.test(x.task));
await S(`S.getState().setDualModel(${J(pd)}, ''); return 1;`); await setS({ model: S20, ratio: '4:3', duration: 11 }, pd); await sleep(400);
await main.ev(`document.getElementById('msg-${drS?.id}')?.querySelector('button[title="프롬프트 재사용"]')?.click(), 1`); await sleep(2500);
const drR = await S(`const p = S.getState().projects.find(x => x.id === ${J(pd)}); return JSON.stringify({ a: p.settings.model, mode: p.settings.mode, ratio: p.settings.ratio, dur: p.settings.duration, b: p.dualModel });`).then(JSON.parse);
ok('11-3 Muse 편집 + 시댄스 2.0 편집: 시댄스는 9:16 · 6초, Muse 는 원본(16:9 · 8초) · 둘째 카드에서 가져오면 첫 모델 Muse · 둘째 시댄스 · 9:16 · 6초 그대로', drM[0]?.body?.ratio === '16:9' && drM[0].body.duration === 8 && (drB?.ratio ?? drB?.body?.ratio) === '9:16' && Number(drB?.duration ?? drB?.body?.duration) === 6 && drR.a === MV && drR.mode === 'edit_video' && drR.ratio === '9:16' && drR.dur === 6 && drR.b === S20, { drB: J(drB)?.slice(0, 300), drM: [drM[0]?.body?.ratio, drM[0]?.body?.duration], drR, drS });

// ── 12. 에이전트 ──
const ag = await S(`const A = await import('/src/lib/agent-inbox.ts'); const r = (q) => A.agentSettings({ model: '${MV}', ...q }).error || 'OK';
  return JSON.stringify([r({ mode: 'image_to_video_first' }), r({ mode: 'text_to_video', duration: 3 }), r({ mode: 'text_to_video', duration: 31 }), r({ mode: 'text_to_video', resolution: '1080p' }), r({ mode: 'text_to_video', duration: -1 }), r({ mode: 'edit_video', duration: 5 }), r({ mode: 'text_to_video', generate_audio: false }),
    r({ mode: 'text_to_video', ratio: '21:9', duration: 30 }), r({ mode: 'edit_video' }), r({ mode: 'edit_video', duration: -1 }), r({ mode: 'extend_video', duration: 6 }), r({ mode: 'multimodal_reference', ratio: '1:1', duration: 8, resolution: '720p' })]);`).then(JSON.parse);
ok('12 에이전트: 첫 프레임 · 3초 · 31초 · 1080p · 자동 길이 · 편집에 초 · 소리 끔은 거절 / 21:9 30초 · 편집 · 이어 만들기 · 레퍼런스는 받음', ag.slice(0, 7).every((x) => x !== 'OK') && ag.slice(7).every((x) => x === 'OK'), ag);
const aj = await post('/api/agent/jobs', { manual, projectId: pid, prompt: 'MT-AG1 [Image 1] 의 사람이 [Video 1] 처럼 걷는다', refs: [{ path: R('A.png') }, { path: R('mt-vert.mov') }], settings: { model: MV, mode: 'multimodal_reference', resolution: '720p', ratio: '9:16', duration: 6 } });
const aq = await one('MT-AG1', 60000), as = aj.j?.id ? await waitFor(async () => (await (await fetch(API + '/api/agent/jobs/' + aj.j.id)).json()), (s) => s.status === 'done' || s.status === 'failed', 120000, 1000) : null;
ok('12-1 에이전트 레퍼런스 작업: 9:16 · 6초 · 사진 1 · 영상 1(맞춰서) · done · 한 번만', aj.st === 200 && aq?.body.ratio === '9:16' && aq.body.duration === 6 && aq.body.reference_images?.length === 1 && fits(aq.videos?.[0], 720, 1280) && as?.status === 'done' && (await reqs('MT-AG1')).length === 1, { st: aj.st, err: aj.j?.error, body: aq?.body, v: aq?.videos, s: as?.status, e: as?.error });

// ── 13. 키 없음 → 목록 · 허용 · 설명서에서 빠짐 · 보내면 이유 ──
const inOn = await S(`const A = await import('/src/lib/agent-inbox.ts'); const m = A.buildAgentManual('t3').manual; return JSON.stringify({ ids: m.models.map(y => y.id).filter(i => /^muse/.test(i)), rule: m.rules.some(r => /Muse Video 2/.test(r)) });`).then(JSON.parse);
const off = await S(`S.getState().setMetaOn(false); const st = S.getState(); const b = { billingProjectKey: st.billingProjectKey, billingProjects: st.billingProjects }; const A = await import('/src/lib/agent-inbox.ts'); const m = A.buildAgentManual('t2').manual;
  return JSON.stringify({ a: M.isModelAllowed('${MV}', b), fl: M.isModelAllowed('${FF}', b), man: m.models.some(y => /^muse/.test(y.id)) || m.rules.some(r => /Muse Video 2/.test(r)) });`).then(JSON.parse);
await panelClear(); await setS({}); const wk = await send('MT-NOKEY 키 없음'); await S(`S.getState().setMetaOn(true); return 1;`);
ok('13 키 없음 → 막힘(FLUX 는 그대로) · 설명서 · 규칙에서 빠짐 · 키 있으면 있음', off.a === false && off.fl === true && off.man === false && J(inOn.ids) === J([MV]) && inOn.rule, { off, inOn });
ok('13 키 없음 → 안 나감 · 이유', wk.some((m) => /Meta 키가 없거나/.test(m)) && (await reqs('MT-NOKEY')).length === 0, wk);

// ── 14. 문서 규칙을 어긴 요청 0 · 화면 오류 0 ──
const viol = (await mt()).seen.filter((x) => x.why && x.why.startsWith('['));
ok('14 시험 내내 문서 규칙(400)을 어긴 요청 0', viol.length === 0, viol.map((x) => [x.body.prompt?.slice(0, 20), x.why.slice(0, 200)]));
const er = await main.ev(`JSON.stringify(window.__errs)`).then(JSON.parse);
ok('14 시험 내내 화면의 잡히지 않은 오류 0', er.length === 0, er);
await done();
