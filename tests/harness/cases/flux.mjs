// FLUX 3.1 Video(BFL, 26.12.25~, 회사판) — 화면에서 보내 가짜 BFL 까지: 모드 × 모델마다 실제로 나가는 몸통(해상도 · 비율 · 길이 · 레퍼런스 순서 · 앱 칸이 안 섞임) ·
// 대기 → 생성 → 끝 · 시트(usage_sec, provider bfl) · 보관(NCP bfl/) · 받기 · 죽은 결과 주소 새로 받기 · 취소(API 없음) · 오류와 과금 표시 ·
// 동시 한도 429 는 FLUX 줄에 서서 저절로(BytePlus 줄과 따로) · 답이 끊기면 다시 안 보냄 · 같은 순간 Enter 두 번 · 패널이 막는 조합은 안 나감 · 동시 생성 · 에이전트 · 키 없음.
// 시험 앱 · 가짜 FLUX(fakes/flux-fake.mjs — 문서 규칙 fakes/flux-rules.mjs 를 어기면 422) · 가짜 시트. 과금 없음.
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
const FQ = 'flux-3.1-video', FF = 'flux-3.1-video-fast', S20 = 'dreamina-seedance-2-0-260128';
// 이 시험만 쓰는 재료 — FLUX 편집 원본은 4.5초 이상(앱) · 레퍼런스 영상은 20초까지. 폴더는 다른 시험과 같이 쓰므로 있으면 그대로.
const clip = (f, sec) => { if (!fs.existsSync(R(f))) { const tmp = R(`${process.pid}-${f}`); execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', `testsrc2=s=1280x720:r=24:d=${sec}`, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-g', '24', tmp]); try { fs.renameSync(tmp, R(f)); } catch { fs.rmSync(tmp, { force: true }); } } };
clip('fl-7s.mp4', 7.375); clip('fl-22s.mp4', 22);
const WAV = R('fl-tone.wav');
if (!fs.existsSync(WAV)) execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=330:sample_rate=16000', '-t', '4', WAV]);
// 21MB 사진 — PNG 끝(IEND) 뒤에 빈 바이트를 붙인다(그림은 그대로 열린다).
const BIG = path.join(DATA, `slot${P.SLOT}`, 'fl-big.png'); fs.writeFileSync(BIG, Buffer.concat([fs.readFileSync(R('S.png')), Buffer.alloc(21 * 1024 * 1024)]));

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
const fl = () => getJ('/__fl'), hw = () => getJ('/__hw'), puts = () => getJ('/__puts');
const waitFor = async (fn, pred, ms = 60000, step = 500) => { let v; for (let t = 0; t < ms; t += step) { v = await fn(); if (pred(v)) return v; await sleep(step); } return v; };
const cacheOf = async (f, name) => (await (await fetch(API + '/api/cache', { method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'x-filename': encodeURIComponent(name) }, body: fs.readFileSync(f) })).json()).cacheId;
const keysOf = (o) => Object.keys(o || {}).sort().join(',');
const md5of = (f) => crypto.createHash('md5').update(fs.readFileSync(f)).digest('hex').slice(0, 8);
const keyOf = (u) => decodeURIComponent(String(u)).split('?')[0].split('/').pop();

// ── 0. 팀에 키가 있으면 보인다 · 모델 표 ──
const team = await (await fetch(API + '/api/team')).json();
ok('0 /api/team 이 bfl: true(환경의 SEEDANCE_BFL_KEY)', team.bfl === true, team);
const on = await waitFor(() => S(`return S.getState().bflOn;`), (v) => v === true, 45000);
ok('0 화면 bflOn 켜짐 · 두 모델 다 쓸 수 있음', on === true && await S(`const st = S.getState(); const b = { billingProjectKey: st.billingProjectKey, billingProjects: st.billingProjects }; return ['${FQ}','${FF}'].every(id => M.isModelAllowed(id, b));`), on);
const tbl = await S(`const f = (m) => ({ ids: M.MODELS.filter(x => M.modelProvider(x.id) === 'bfl').map(x => x.id), res: M.modelResolutions(m), dur: M.modelDurationRange(m), modes: M.modelModes(m), rat: M.modelRatiosFor(m, 'text_to_video'),
  img: M.modelImageMax(m), vid: M.modelVideoMax(m), aud: M.modelAudioMax(m), tot: M.modelRefTotalFor(m, 'multimodal_reference'), totE: M.modelRefTotalFor(m, 'edit_video'), alw: M.modelAudioAlways(m) }); return JSON.stringify([f('${FQ}'), f('${FF}')]);`).then(JSON.parse);
ok('0 두 줄(Quality · Fast) · 720p~4K · 5~20초 · 모드 넷 · 레퍼런스 8/8/8 합계 8(편집도) · 소리 늘 켜짐', J(tbl[0]) === J(tbl[1]) && J(tbl[0].ids) === J([FQ, FF]) && J(tbl[0].res) === J(['720p', '1080p', '2k', '4k']) && J(tbl[0].dur) === '[5,20]'
  && J([...tbl[0].modes].sort()) === J(['edit_video', 'image_to_video_first', 'multimodal_reference', 'text_to_video']) && tbl[0].img === 8 && tbl[0].vid === 8 && tbl[0].aud === 8 && tbl[0].tot === 8 && tbl[0].totE === 8 && tbl[0].alw === true, tbl[0]);
ok('0 표에 없는 flux-* 도 FLUX 길(BytePlus 로 떨어지지 않음)', await S(`return M.modelProvider('flux-9-video') === 'bfl' && M.modelProvider('${S20}') === 'byteplus';`));

const pid = (await cmd('project.create', { name: 'FL ' + Date.now() % 100000, open: true }))?.result?.id;
ok('프로젝트', !!pid);
const setS = (o, p = pid) => S(`S.getState().updateProjectSettings(${J(p)}, ${J({ model: FQ, mode: 'text_to_video', ratio: '16:9', resolution: '720p', duration: 5, output_count: 1, generate_audio: true, return_last_frame: false, ...o })}); return 1;`);
const add = (type, role, cacheId, name, extra = {}, p = pid) => S(`S.getState().addAsset(${J(p)}, ${J({ type, url: '', role, file_name: name, cacheId, thumbnailUrl: 'data:image/png;base64,iVBORw0KGgo=', ...extra })}); return 1;`);
const panelClear = (p = pid) => S(`S.getState().replaceAllAssets(${J(p)}, []); return 1;`);
// 영상 · 오디오 길이는 앱이 저절로 잰다(ensureAssetMeta) — 화면이 하는 대로 다 재어질 때까지 기다린다.
const measured = (p = pid) => waitFor(() => S(`return S.getState().projects.find(x => x.id === ${J(p)}).assets.filter(a => a.type !== 'image_url').every(a => Number(a.durationSec) > 0);`), (v) => v === true, 15000);
let lastWarn = [];
const send = (text, p = pid) => S(`const w = []; const pr = S.getState().projects.find(x => x.id === ${J(p)}); await R.sendRequest({ projectId: pr.id, promptHtml: ${J(text)}, settings: pr.settings, assets: pr.assets }, { warn: (m) => w.push(m) }); return JSON.stringify(w);`).then(JSON.parse)
  .then((w) => { lastWarn = w; if (w.length) console.log(`  보내기 경고(${text.slice(0, 14)}): ${w.join(' | ').replace(/\n/g, ' ').slice(0, 300)}`); return w; });
const cards = (tag, p = pid) => S(`const pr = S.getState().projects.find(x => x.id === ${J(p)}); return JSON.stringify(pr.messages.filter(m => m.role === 'system' && (m.promptText || '').includes(${J(tag)})).map(m => ({ id: m.id, st: m.status, task: m.taskId || '', kind: (m.bpFix && m.bpFix.kind) || '', content: m.content || '', err: (m.error || '').slice(0, 400), charged: m.charged || '', canceled: m.canceled || '', video: m.videoUrl || '', api: m.apiPrompt || '', pair: m.pair || null, used: m.usedSettings || {} })));`).then(JSON.parse);
const reqs = async (tag) => (await fl()).seen.filter((x) => String(x.body?.prompt || '').includes(tag));
const settle = (tag, n = 1, ms = 90000, p = pid) => waitFor(() => cards(tag, p), (c) => c.length >= n && c.every((x) => x.st === 'succeeded' || x.st === 'failed'), ms, 1000);
const one = async (tag, ms = 30000) => (await waitFor(() => reqs(tag), (r) => r.length >= 1, ms))[0];
const cImg1 = await cacheOf(R('A.png'), 'fl_a.png'), cImg2 = await cacheOf(R('B.png'), 'fl_b.png'), cV7 = await cacheOf(R('fl-7s.mp4'), 'fl_v7.mp4'), cV4 = await cacheOf(R('kl-720p.mp4'), 'fl_v4.mp4'),
  cV22 = await cacheOf(R('fl-22s.mp4'), 'fl_v22.mp4'), cAud = await cacheOf(WAV, 'fl_a.wav'), cBig = await cacheOf(BIG, 'fl_big.png');
await fakeSet({ flPendMs: 1200, flRunMs: 2000, flExpireFirst: false, flExpireAll: false, fl429: 0, fl402: 0, fl500: 0, flDrop: 0, flNoId: 0, flBadPoll: 0, flNoUrl: 0, flCap: 0, refuse: 0 });

// ── 1. 모드 × 모델마다 실제로 나가는 요청(가짜가 문서 규칙을 어기면 422 — 모두 받아들여졌는지는 2 에서) ──
const Q = {};
await panelClear(); await setS({ resolution: '4k', ratio: '21:9', duration: 20 });
await send('FL-T1 바다'); Q.t1 = await one('FL-T1 ');
ok('1-1 글→영상(Quality): 칸은 다섯뿐(앱 칸 · 소리 · 시드 · 워터마크 없음) · quality · uhd · 21:9 · 20', keysOf(Q.t1?.body) === 'aspect_ratio,duration,mode,prompt,resolution' && Q.t1.body.mode === 'quality' && Q.t1.body.resolution === 'uhd' && Q.t1.body.aspect_ratio === '21:9' && Q.t1.body.duration === 20 && Q.t1.body.prompt === 'FL-T1 바다', Q.t1);
ok('1-1 헤더는 x-key 만(Authorization 없음 — 다른 회사 키가 안 섞임 · 사용자 정보 헤더 없음)', J(Q.t1?.headers) === '["x-key"]', Q.t1?.headers);
await setS({ model: FF, resolution: '1080p', ratio: 'adaptive', duration: -1 });
await send('FL-T2 저장된 자동 길이'); Q.t2 = await one('FL-T2 ');
ok('1-2 글→영상(Fast): fast · fhd · adaptive → auto · 저장된 자동 길이(-1) → 정수 5~20', Q.t2?.body.mode === 'fast' && Q.t2.body.resolution === 'fhd' && Q.t2.body.aspect_ratio === 'auto' && Number.isInteger(Q.t2.body.duration) && Q.t2.body.duration >= 5 && Q.t2.body.duration <= 20, Q.t2?.body);
await panelClear(); await setS({ mode: 'image_to_video_first', resolution: '2k', ratio: '9:16', duration: 6 }); await add('image_url', 'first_frame', cImg1, 'fl_a.png');
await send('FL-F1 [Image 1] 의 사람이 돌아본다'); Q.f1 = await one('FL-F1');
ok('1-3 첫 프레임: start_frame 하나(http) · references 없음 · qhd · 글 image 1', /^https?:/.test(Q.f1?.body.start_frame || '') && !('references' in Q.f1.body) && Q.f1.body.resolution === 'qhd' && Q.f1.body.duration === 6 && /FL-F1 (image 1|the first frame) 의 사람이/.test(Q.f1.body.prompt) && keyOf(Q.f1.body.start_frame).includes(md5of(R('A.png'))), Q.f1?.body);
await panelClear(); await setS({ mode: 'multimodal_reference', resolution: '720p', ratio: '9:16', duration: 10 });
await add('image_url', 'reference_image', cImg1, 'fl_a.png'); await add('image_url', 'reference_image', cImg2, 'fl_b.png'); await add('video_url', 'reference_video', cV7, 'fl_v7.mp4'); await add('audio_url', 'reference_audio', cAud, 'fl_a.wav'); await measured();
await send('FL-R1 [Image 1] 이 [Image 2] 의 거리에서 [Video 1] 처럼 걷는다 · 소리는 [Audio 1]'); Q.r1 = await one('FL-R1');
ok('1-4 레퍼런스: references [image, image, video, audio](칸은 type · url 둘뿐) · 글 image 1 · image 2 · video 1 · audio 1', J((Q.r1?.body.references || []).map((r) => r.type)) === '["image","image","video","audio"]' && Q.r1.body.references.every((r) => keysOf(r) === 'type,url' && /^https?:/.test(r.url))
  && /image 1 이 image 2 의 거리에서 video 1 처럼 걷는다 · 소리는 audio 1/.test(Q.r1.body.prompt) && Q.r1.body.aspect_ratio === '9:16' && Q.r1.body.duration === 10 && !('start_frame' in Q.r1.body), Q.r1?.body);
ok('1-4 넣은 순서 그대로: 1번 = A.png · 2번 = B.png', keyOf(Q.r1?.body.references?.[0]?.url).includes(md5of(R('A.png'))) && keyOf(Q.r1?.body.references?.[1]?.url).includes(md5of(R('B.png'))), (Q.r1?.body.references || []).map((r) => keyOf(r.url)));
await panelClear(); await setS({ mode: 'multimodal_reference', resolution: '720p', ratio: '16:9', duration: 5 }); await add('audio_url', 'reference_audio', cAud, 'fl_a.wav'); await measured();
await send('FL-R2 [Audio 1] 에 맞춰 춤춘다'); Q.r2 = await one('FL-R2');
ok('1-5 오디오 하나만 있는 레퍼런스도 나감', J((Q.r2?.body.references || []).map((r) => r.type)) === '["audio"]', { b: Q.r2?.body, w: lastWarn });
await panelClear(); await setS({ model: FF, mode: 'edit_video', resolution: '1080p', ratio: '9:16', duration: 5 }); await add('video_url', 'reference_video', cV7, 'fl_v7.mp4'); await add('image_url', 'reference_image', cImg2, 'fl_b.png'); await measured();
await send('FL-E1 [Video 1] 의 하늘을 [Image 1] 처럼 바꿔 줘'); Q.e1 = await one('FL-E1');
ok('1-6 편집(원본 7.375초): references 에 영상 하나 + 사진 · 길이 8(원본에 맞춤, 저장값 5 가 아님) · 비율 auto(저장값 9:16 이 아님) · fast', Q.e1?.body.duration === 8 && Q.e1.body.aspect_ratio === 'auto' && Q.e1.body.mode === 'fast' && J(Q.e1.body.references.map((r) => r.type).sort()) === '["image","video"]' && /video 1 의 하늘을 image 1 처럼/.test(Q.e1.body.prompt), Q.e1?.body);

// ── 2. 모두 대기 → 생성 → 성공 ──
const TAGS = ['FL-T1 ', 'FL-T2 ', 'FL-F1', 'FL-R1', 'FL-R2', 'FL-E1'], ends = {};
for (const t of TAGS) ends[t] = (await settle(t))[0];
ok('2 여섯 카드 모두 성공 · 영상 주소 · 작업 번호(UUID)', TAGS.every((t) => ends[t]?.st === 'succeeded' && ends[t].video && /^[0-9a-f-]{36}$/.test(ends[t].task)), Object.fromEntries(TAGS.map((t) => [t, `${ends[t]?.st} ${ends[t]?.err || ''}`])));
ok('2 카드의 apiPrompt = 실제로 나간 글 · 편집 카드의 길이 = 실제로 나간 8초', ends['FL-R1']?.api === Q.r1?.body.prompt && ends['FL-E1']?.used?.duration === 8, { api: ends['FL-R1']?.api, dur: ends['FL-E1']?.used?.duration });
const polls = (await fl()).polls;
ok('2 조회는 만들기가 준 주소(polling_url)로만', TAGS.every((t) => polls.some((p) => p.id === ends[t]?.task && p.via === 'region') && !polls.some((p) => p.id === ends[t]?.task && p.via === 'default')), polls.slice(0, 4));

// ── 3. 시트(usage_sec, provider bfl) 한 작업 한 줄 · NCP 는 bfl/ 폴더 · 받기 ──
const ids = TAGS.map((t) => ends[t]?.task).filter(Boolean);
const us = await waitFor(hw, (h) => ids.every((id) => h.usage.some((u) => u.task_id === id)), 120000, 1000);
const rowOf = (id) => us.usage.find((u) => u.task_id === id);
ok('3 성공한 작업마다 usage_sec 한 줄(겹침 없음)', ids.length === 6 && ids.every((id) => us.usage.filter((u) => u.task_id === id).length === 1), ids.map((id) => us.usage.filter((u) => u.task_id === id).length));
const a = rowOf(ends['FL-T1 ']?.task), b = rowOf(ends['FL-R1']?.task), c = rowOf(ends['FL-E1']?.task);
ok('3 글→영상 줄: provider bfl · 모델 · 4k · 나온 20초 · 넣은 0초 · 레퍼런스 0 · 크레딧 = 접수 때 받은 cost(끝난 뒤 답에는 없다)', a?.provider === 'bfl' && a.model === FQ && a.resolution === '4k' && a.output_video_sec === 20 && !Number(a.input_video_sec) && a.ref_count === 0 && a.credits === 20.5, a);
ok('3 레퍼런스 줄: 레퍼런스 4 · 넣은 영상 7.38초 · 10초', b?.ref_count === 4 && Math.abs(Number(b.input_video_sec) - 7.38) < 0.06 && b.output_video_sec === 10, b);
ok('3 편집 줄: fast 모델 · 1080p · 8초 · 레퍼런스 2', c?.model === FF && c.resolution === '1080p' && c.output_video_sec === 8 && c.ref_count === 2, c);
ok('3 다른 회사 줄에는 ref_count · credits 가 없다(여기선 줄 전체가 FLUX — 칸 이름만 확인)', us.usage.every((u) => u.provider === 'bfl' || (!('ref_count' in u) && !('credits' in u))));
const pp = await waitFor(puts, (p) => ids.every((id) => p.some((x) => x.path.includes('/bfl/') && x.path.includes(id))), 60000, 1000);
ok('3 NCP 보관은 bfl/ 폴더', ids.every((id) => pp.some((x) => x.path.includes('/bfl/') && x.path.includes(id))), pp.map((x) => x.path).filter((x) => /flux|bfl/.test(x)).slice(0, 6));
const dl = await fetch(`${API}/api/media/${ends['FL-T1 ']?.task}?provider=bfl&ext=.mp4`), dlLen = dl.ok ? (await dl.arrayBuffer()).byteLength : 0;
ok('3 받기(/api/media) → 200 · 영상 바이트', dl.status === 200 && dlLen > 1000, { st: dl.status, dlLen });
const fname = await S(`return M.downloadFilenameFor({ videoUrl: ${J(ends['FL-T1 ']?.video)}, taskId: ${J(ends['FL-T1 ']?.task)}, usedSettings: { model: '${FQ}' } });`);
ok('3 받은 파일 이름 bfl-날짜-작업번호.mp4(회사 기호 = NCP 폴더 이름, brandOf)', new RegExp('^bfl-\\d{4}-\\d\\d-\\d\\d-' + ends['FL-T1 ']?.task + '\\.mp4$').test(fname), fname);
// 앱을 껐다 켜도 이어지게 디스크에 남긴다 — 조회 주소 · 보낸 값(조회 답에는 해상도 · 길이가 없다)
const findFile = (d, n, depth = 6) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const f = path.join(d, e.name); if (e.isFile() && e.name === n) return f; if (e.isDirectory() && depth > 0 && !/^(Cache|Code Cache|GPU.*|.*GPUCache)$/.test(e.name)) { const r = findFile(f, n, depth - 1); if (r) return r; } } return ''; };
const tpf = findFile(path.join(DATA, `slot${P.SLOT}`), 'task-project.json');
const tpj = tpf ? JSON.parse(fs.readFileSync(tpf, 'utf8'))[ends['FL-E1']?.task] : null;
ok('3 디스크 기록: provider bfl · 보낸 값 · 조회 주소(다시 켜도 이어짐)', tpj?.provider === 'bfl' && tpj.fl?.dur === 8 && tpj.fl.res === '1080p' && tpj.fl.refs === 2 && /flregion/.test(tpj.fl.poll || ''), { tpf: !!tpf, tpj });

// ── 4. 죽은 결과 주소(403) → 작업을 다시 물어 새 주소로 ──
await fakeSet({ flExpireFirst: true }); await panelClear(); await setS({});
await send('FL-EXP 첫 주소가 죽어 있음'); const ex = (await settle('FL-EXP'))[0]; await fakeSet({ flExpireFirst: false });
const exPut = await waitFor(puts, (p) => p.some((x) => x.path.includes('/bfl/') && x.path.includes(ex?.task)), 60000, 1000), exHits = (await fl()).hits.filter((h) => h.id === ex?.task);
ok('4-1 보관: 죽은 주소(403) 뒤 새 주소(200)로 받아 NCP bfl/ 에 올림', ex?.st === 'succeeded' && exPut.some((x) => x.path.includes(ex.task)) && exHits.some((h) => h.st === 403) && exHits.some((h) => h.st === 200), exHits);
const dl2 = await fetch(`${API}/api/download?url=${encodeURIComponent(ex?.video || '')}&filename=x.mp4`);
ok('4-2 /api/download?url=죽은 주소 → 새 주소로 받아 200', dl2.status === 200 && (await dl2.arrayBuffer()).byteLength > 1000, dl2.status);
const goneId = crypto.randomUUID(), gone = await fetch(`${API}/api/media/${goneId}?provider=bfl&ext=.mp4`), goneJ = await gone.json().catch(() => null);
ok('4-3 새 주소를 받을 수 없는 작업 → 404 + 한국어 이유(fl_url_expired)', gone.status === 404 && goneJ?.code === 'fl_url_expired', { st: gone.status, goneJ });
const evil = await fetch(`${API}/api/download?url=${encodeURIComponent('https://bfl.ai.fw-evil.invalid/x.mp4')}&filename=x.mp4`);
ok('4-4 받기는 bfl.ai 아래만 — 비슷한 이름의 딴 호스트는 거절', evil.status >= 400 && evil.status < 500, evil.status);

// ── 5. 취소 — BFL 은 취소 API 가 없다 ──
await setS({}); await send('FL-PEND FLPEND 오래 기다리는 작업');
const p5 = await waitFor(() => cards('FL-PEND'), (x) => x[0]?.task, 20000);
await S(`await S.getState().cancelTask(${J(pid)}, ${J(p5[0]?.id)}, ${J(p5[0]?.task)}); return 1;`); await sleep(1500);
const p5b = (await cards('FL-PEND'))[0], msgs = await main.ev(`JSON.stringify(window.__cancelMsgs)`).then(JSON.parse);
ok('5 취소 → 카드는 계속 · "취소할 수 없어요" 토스트', p5b && p5b.st !== 'failed' && msgs.some((m) => m.taskId === p5[0].task && /FLUX 는 만든 작업을 취소할 수 없어요/.test(m.message)), { p5b, msgs });

// ── 6. 오류 · 과금 표시 — 한 번만 보내고 카드에 남는다 ──
const tr = (err) => S(`const T = await import('/src/lib/translate-error.ts'); return T.translateError(${J(err || '')}, { model: '${FQ}' });`);
const bad = async (tag, text, set = {}) => { await fakeSet(set); await send(`${tag} ${text}`); const x = (await settle(tag))[0]; return { x, t: await tr(x?.err), n: (await reqs(tag)).length }; };
const usageHas = async (id) => (await hw()).usage.some((u) => u.task_id === id);
const e1 = await bad('FL-X1', 'FLFAIL');
ok('6-1 생성 실패(HTTP 503 으로 온 Error) → 실패 카드로 닫힘 · charged none · 과금하지 않는다는 글', e1.x?.st === 'failed' && /fltask_failed/.test(e1.x.err) && e1.x.charged === 'none' && /과금/.test(e1.t) && e1.n === 1, e1);
const e2 = await bad('FL-X2', 'FLMODOUT');
ok('6-2 결과 검수 → 실패 · 까닭(Derivative Works Filter)이 글에 · 과금 없음', e2.x?.st === 'failed' && e2.x.charged === 'none' && /검수/.test(e2.t) && /Derivative Works/.test(e2.t), e2);
const e3 = await bad('FL-X3', 'FLMODIN');
ok('6-3 입력 검수 → 넣은 내용이 걸렸다는 글(결과 검수와 구분)', e3.x?.st === 'failed' && /넣은 내용/.test(e3.t) && !/자동 인증/.test(e3.t), e3);
const e4 = await bad('FL-X4', '크레딧', { fl402: 1 });
ok('6-4 402 → 한 번만 · charged none · 크레딧이 모자라다는 글', e4.x?.st === 'failed' && e4.x.charged === 'none' && e4.n === 1 && /크레딧이 모자라요/.test(e4.t) && /과금/.test(e4.t), e4);
const e5 = await bad('FL-X5', '서버 오류', { fl500: 1 });
ok('6-5 만들기 500 → 한 번만 · charged unknown · 바로 다시 보내지 말라는 글', e5.x?.st === 'failed' && e5.x.charged === 'unknown' && e5.n === 1 && /다시 보내지/.test(e5.t), e5);
const e6 = await bad('FL-X6', '답이 끊김', { flDrop: 1 });
ok('6-6 보낸 뒤 답이 끊김 → 다시 보내지 않음(두 번 과금 길) · charged unknown', e6.x?.st === 'failed' && e6.x.charged === 'unknown' && e6.n === 1 && !e6.x.task, e6);
const e7 = await bad('FL-X7', '번호 없는 200', { flNoId: 1 });
ok('6-7 200 인데 작업 번호 없음 → 실패 · charged unknown · 한 번만', e7.x?.st === 'failed' && e7.x.charged === 'unknown' && e7.n === 1, e7);
ok('6 실패한 작업은 시트에 안 올라감', !(await Promise.all([e1, e2, e3].map((e) => usageHas(e.x?.task)))).some(Boolean));
await fakeSet({ flBadPoll: 1 }); await send('FL-X8 딴 곳 조회 주소'); const e8 = (await settle('FL-X8'))[0], p8 = (await fl()).polls.filter((p) => p.id === e8?.task);
ok('6-8 조회 주소가 딴 호스트면 쓰지 않고 기본 조회 주소로(키가 안 나감) · 성공', e8?.st === 'succeeded' && p8.length > 0 && p8.every((p) => p.via === 'default'), { e8: e8?.st, err: e8?.err, p8: p8.slice(0, 2) });
await send('FL-XL FLLOST 앱을 끈 사이 결과가 지워짐'); const lost0 = (await waitFor(() => cards('FL-XL'), (x) => x[0]?.task, 20000))[0], lostAt = Date.now();   // 6-14 에서 본다(기다리는 동안 다른 시험)
await send('FL-X9 FLODD 처음 보는 상태'); const o9 = (await settle('FL-X9'))[0];
ok('6-9 문서에 없는 상태가 와도 닫지 않고 기다려 성공', o9?.st === 'succeeded', o9);
await fakeSet({ flNoUrl: 999 }); await send('FL-XA 성공인데 주소가 늦음'); const oA0 = (await waitFor(() => cards('FL-XA'), (x) => x[0]?.task, 20000))[0];
// 서버가 '주소 없는 완료' 를 정말 받아 본 뒤에 잰다 — 시간만 재면 아직 안 물어 본 때라 먼저 적어도 못 잡는다(12/25 고장 내기 시험에서 드러남).
const askedA = await waitFor(async () => (await fl()).noUrl.filter((id) => id === oA0?.task).length, (n) => n >= 1, 60000, 500);
await sleep(5000); const rowsA = async () => (await hw()).usage.filter((u) => u.task_id === oA0?.task), rowA0 = await rowsA(), oA1 = (await cards('FL-XA'))[0];
ok('6-10 끝났는데 주소가 비어 옴 → 카드는 닫지 않고 기다림 · 시트에도 아직(먼저 적으면 서버가 더 묻지 않아 영상을 잃는다. 하루 뒤 닫을 때 적음)', !!oA0?.task && askedA >= 1 && rowA0.length === 0 && oA1?.st !== 'failed' && oA1?.st !== 'succeeded', { askedA, rowA0, st: oA1?.st });
await fakeSet({ flNoUrl: 0 }); const oA = (await settle('FL-XA'))[0]; await sleep(1500);
const rowA = await waitFor(rowsA, (v) => v.length > 0, 60000, 1000);
ok('6-10 주소가 오면 성공 · 시트 줄 하나(정산 크레딧 그대로)', oA?.st === 'succeeded' && !!oA.video && rowA.length === 1 && rowA[0].credits === rowA[0].output_video_sec + 0.5, { oA, rowA });
await send('FL-XE 앞단이 대신 오류를 답함'); const oE0 = (await waitFor(() => cards('FL-XE'), (x) => x[0]?.task, 20000))[0]; await fakeSet({ flEdge: 2 });
const oE = (await settle('FL-XE'))[0], left = await waitFor(async () => (await fl()).polls.filter((p) => p.id === oE0?.task).length, (n) => n >= 3, 1000);
ok('6-13 조회에 503 {"status":"error"}(작업 번호 없음) → 실패로 닫지 않고 다시 물어 성공(닫으면 과금된 영상을 잃음)', left >= 3 && oE?.st === 'succeeded' && !!oE.video, { oE, left });
await send('FL-XB FLGONE 막 만든 작업이 안 보임'); await sleep(9000); const oB = (await cards('FL-XB'))[0];
ok('6-11 막 만든 작업이 "없는 작업" 이라 해도 닫지 않음(하루 안)', oB?.task && oB.st !== 'failed', oB);
const unk = await fetch(`${API}/api/bfl/tasks/${crypto.randomUUID()}?model=${FQ}`), unkJ = await unk.json().catch(() => null);
ok('6-12 이 PC 가 모르는 · 없는 작업 → expired', unk.status === 200 && unkJ?.status === 'expired' && unkJ.error?.code === 'TaskNotFound', { st: unk.status, unkJ });

await sleep(Math.max(0, lostAt + 20000 - Date.now())); const lost1 = Date.now() - lostAt < 36000 ? (await cards('FL-XL'))[0] : null;
ok("6-14 '생성 중' 이라는 답은 정한 나이(시험 40초 · 진짜 2시간)까지 믿고 기다림", !lost1 || (lost1.st !== 'failed' && lost1.st !== 'succeeded'), lost1);
const lost2 = (await settle('FL-XL'))[0], lostRaw = await (await fetch(`${API}/api/bfl/tasks/${lost0?.task}`)).json();
ok('6-14 그 뒤에도 "생성 중" 이면 끝없이 돌지 않고 닫음 — 까닭 · 과금 확인 안내 · 과금 없음이라고 하지 않음', lost2?.st === 'failed' && lostRaw.status === 'expired' && lostRaw.error?.code === 'fl_lost' && lostRaw.charged === undefined && /fl_lost/.test(lost2.err || ''), { lost2, lostRaw });
ok('6-14 시트에는 안 올라감(끝났는지 모름)', !(await usageHas(lost0?.task)));
// 서버가 이미 받아 둔 영상이면 실패로 닫지 않고 그 영상으로 끝낸다.
await fakeSet({ flLost: [ids[0]] }); const keptJ = await (await fetch(`${API}/api/bfl/tasks/${ids[0]}`)).json(), keptV = await fetch(API + (keptJ.content?.video_url || '/x'), { headers: { Range: 'bytes=0-99' } });
ok('6-14 BFL 에서는 지워졌지만 보관된 영상 → 성공 · 보관본 주소 · 실제로 받아짐', keptJ.status === 'succeeded' && keptJ.content?.video_url === `/api/media/${ids[0]}` && (keptV.status === 200 || keptV.status === 206), { keptJ, st: keptV.status });
await fakeSet({ flLost: [] });

// ── 7. 동시 한도(429) — FLUX 줄에 서서 저절로 · BytePlus 줄이 막혀 있어도 따로 나감 ──
await fakeSet({ refuse: 50, fl429: 1 });
await setS({ model: S20, mode: 'text_to_video', resolution: '720p', duration: 5 }); await send('BPBUSY 시댄스 줄이 꽉 참');
const bpc = await waitFor(() => cards('BPBUSY'), (x) => x[0]?.kind === 'busy', 15000);
await setS({}); await send('FL-Q1 동시 한도'); const q1 = (await waitFor(() => cards('FL-Q1'), (x) => x[0]?.kind === 'busy', 15000))[0];
// 안내는 카드 값이 바뀐 다음 그려진다 — 여러 시험이 같이 돌아 PC 가 바쁘면 늦어서, 보일 때까지 기다렸다 읽는다(12/25).
const banner = await waitFor(() => main.ev(`[...document.querySelectorAll('[data-bp-fix="busy"]')].map((x) => x.textContent).join(' || ')`), (t) => /FLUX/.test(t), 10000);
ok('7 429 → 카드가 실패하지 않고 줄에 섬 · 안내에 FLUX(BytePlus 라고 하지 않음)', q1?.st === 'queued' && q1.kind === 'busy' && /FLUX 동시 작업이 꽉 참/.test(q1.content) && /FLUX/.test(banner), { q1, banner: banner.slice(0, 300) });
const q1b = await waitFor(() => cards('FL-Q1'), (x) => !!x[0]?.task, 60000, 500), bpStill = (await cards('BPBUSY'))[0];
const marks = (await fl()).marks.filter((m) => m.text.includes('FL-Q1')).map((m) => m.what);
ok('7 자리가 나면 저절로 나감(429 1 + 받음 1) · 그동안 시댄스 카드는 자기 줄에서 그대로', q1b[0]?.task && q1b[0].id === q1?.id && J(marks) === '["429","in"]' && bpStill?.kind === 'busy' && !bpStill.task && bpc[0]?.kind === 'busy', { marks, bpStill });
const q1e = (await settle('FL-Q1'))[0]; ok('7 그 카드가 끝까지 성공', q1e?.st === 'succeeded', q1e);
await fakeSet({ fl429: 50 }); await send('FL-Q2 기다리다 취소'); await waitFor(() => cards('FL-Q2'), (x) => x[0]?.kind === 'busy', 15000);
await S(`const pr = S.getState().projects.find(x => x.id === ${J(pid)}); const m = pr.messages.find(m => m.role === 'system' && (m.promptText || '').includes('FL-Q2')); document.querySelector('[data-bp-fix="busy"]'); return 1;`);
await main.ev(`(() => { const all = [...document.querySelectorAll('[data-bp-fix="busy"]')].filter((x) => /FLUX/.test(x.textContent) && x.getBoundingClientRect().width > 0); const b = all.pop()?.querySelector('button'); if (b) b.click(); return !!b; })()`);
await sleep(800); const nQ2 = (await reqs('FL-Q2')).length; await fakeSet({ fl429: 0, refuse: 0 }); await sleep(26000); const q2 = (await cards('FL-Q2'))[0];
ok('7 줄에서 취소하면 더 보내지 않음', q2?.st === 'failed' && !q2.task && /취소/.test(q2.err) && (await reqs('FL-Q2')).length === nQ2, { q2, nQ2 });
await waitFor(() => cards('BPBUSY'), (x) => !!x[0]?.task || x[0]?.st === 'failed', 60000);

// ── 8. 못 보내는 조합은 안 나간다(과금 없음) ──
const none = async (tag, re, setup) => { await panelClear(); await setup(); const w = await send(`${tag} 못 보냄`); await sleep(700); const cs = await cards(tag), said = [...w, ...cs.map((x) => x.err)].join(' | '); return { ok: (await reqs(tag)).length === 0 && re.test(said) && cs.every((x) => x.charged === 'none'), said, cs: cs.map((x) => [x.st, x.charged]) }; };
const n1 = await none('FL-N1', /8(개|장)까지/, async () => { await setS({ mode: 'multimodal_reference' }); for (let i = 0; i < 9; i++) await add('image_url', 'reference_image', i % 2 ? cImg1 : cImg2, `n${i}.png`); });
ok('8-1 사진 9장 → 안 나감 · 8개까지', n1.ok, n1);
const n2 = await none('FL-N2', /8개/, async () => { await setS({ mode: 'multimodal_reference' }); for (let i = 0; i < 7; i++) await add('image_url', 'reference_image', i % 2 ? cImg1 : cImg2, `n${i}.png`); await add('video_url', 'reference_video', cV7, 'v.mp4'); await add('audio_url', 'reference_audio', cAud, 'a.wav'); await measured(); });
ok('8-2 사진 7 + 영상 1 + 오디오 1(합계 9) → 안 나감 · 합쳐 8개', n2.ok, n2);
const n3 = await none('FL-N3', /4\.5|초/, async () => { await setS({ mode: 'edit_video' }); await add('video_url', 'reference_video', cV4, 'v4.mp4'); await measured(); });
ok('8-3 4초 영상 편집 → 안 나감(5초보다 짧으면 결과가 원본보다 길어짐) · 이유', n3.ok, n3);
const n4 = await none('FL-N4', /20|초/, async () => { await setS({ mode: 'multimodal_reference' }); await add('video_url', 'reference_video', cV22, 'v22.mp4'); await measured(); });
ok('8-4 22초 영상 → 안 나감 · 이유(20초까지)', n4.ok, n4);
const n5 = await none('FL-N5', /20MB/, async () => { await setS({ mode: 'multimodal_reference' }); await add('image_url', 'reference_image', cBig, 'big.png');
  await waitFor(() => S(`return S.getState().projects.find(x => x.id === ${J(pid)}).assets.every(a => Number(a.sizeBytes) > 0);`), (v) => v === true, 15000); });   // 패널로 넣으면 넣는 순간 막는다 — 여기선 다른 모델에서 넘어온 사진처럼 잰 뒤에
ok('8-5 21MB 사진 → 안 나감 · 20MB', n5.ok, n5);
const n6 = await none('FL-N6', /레퍼런스가 없/, async () => { await setS({ mode: 'multimodal_reference' }); });
ok('8-6 레퍼런스 모드에 레퍼런스 없음 → 안 나감 · 이유', n6.ok, n6);
const n7 = await none('FL-N7', /에셋/, async () => { await setS({ mode: 'multimodal_reference' }); await S(`S.getState().addAsset(${J(pid)}, { type: 'image_url', url: 'asset://asset-20260410114236-8cdfz', role: 'reference_image', file_name: 'as', thumbnailUrl: '' }); return 1;`); });
ok('8-7 BytePlus 에셋 ID → 안 나감 · 이유', n7.ok, n7);
await panelClear(); await setS({ mode: 'multimodal_reference', duration: 5 }); await add('video_url', 'reference_video', cV7, 'a.mp4'); await add('video_url', 'reference_video', cV7, 'b.mp4'); await add('video_url', 'reference_video', cV7, 'c.mp4'); await measured();
await send('FL-S3 영상 셋 합계 22초'); const s3 = await one('FL-S3', 15000);
ok('8-8 하나에 20초까지일 뿐 합계 한도는 없음 — 7.4초 셋(22초)은 나감', s3?.body.references?.length === 3 && !s3.why, { w: lastWarn, why: s3?.why });
// 화면을 거치지 않은 요청도 서버가 막는다
const srv = async (b) => { const n = (await fl()).seen.length, r = await post('/api/bfl/tasks', b); return { st: r.st, code: r.j?.error?.code, charged: r.j?.charged, sent: (await fl()).seen.length - n }; };
const sv = [await srv({ model: 'flux-9', prompt: 'x' }), await srv({ model: FQ, prompt: 'x', resolution: 'hd', aspect_ratio: '16:9', duration: 'auto', project: '시험', project_id: 'EVK' }), await srv({ model: FQ, prompt: 'x', resolution: 'hd', aspect_ratio: '16:9', duration: 5 })];
ok('8-9 서버: 모르는 모델 · 자동 길이 · 프로젝트 코드 없음 → 안 나감 · charged none', sv.every((x) => x.st >= 400 && x.st < 500 && x.charged === 'none' && x.sent === 0), sv);

// ── 8-10. @어셋(라이브러리 인물) 섞기 — 번호 · 순서가 꼬이지 않고 BytePlus 에셋(asset://)이 새지 않는다 ──
const libId = JSON.parse(await main.ev(`(async () => { const U = await import('/src/lib/utils.ts'); const b = await (await fetch('data:image/png;base64,${fs.readFileSync(R('S.png')).toString('base64')}')).blob(); return JSON.stringify({ id: await U.storeLibraryImage(new File([b], 'S.png', { type: 'image/png' }), 'S.png') }); })()`)).id;
const elId = await S(`const st = S.getState(); const col = st.createCollection('FLW'); const act = { id: 'asset-flw', status: 'active', at: Date.now() };
  st.addElementAsset({ collectionId: col, category: 'character', name: 'FLW', description: '', images: [{ id: 'flw1', libId: ${J(libId)}, thumbnailUrl: '', file_name: 'S.png', bpAssets: { '2DT': act, 'EVK': act, 'TA': act } }] }); return S.getState().elementAssets.find(e => e.name === 'FLW').id;`);
await panelClear(); await setS({ mode: 'multimodal_reference' }); await add('image_url', 'reference_image', cImg1, 'fl_a.png');
await send(`FL-EL [Image 1] 의 거리에 <span class="element-pill" data-element-id="${elId}" contenteditable="false">@FLW</span> 가 서 있다`); Q.el = await one('FL-EL');
ok('8-10 패널 사진 + @어셋: image 1 · image 2 · 둘 다 http · 1번 A.png · 2번 S.png', /image 1 의 거리에 image 2 가 서 있다/.test(Q.el?.body.prompt || '') && Q.el.body.references.length === 2 && Q.el.body.references.every((r) => /^https?:/.test(r.url)) && keyOf(Q.el.body.references[0].url).includes(md5of(R('A.png'))) && keyOf(Q.el.body.references[1].url).includes(md5of(R('S.png'))), Q.el?.body);

// ── 9. 같은 순간 Enter 두 번 → 요청 1건 · 카드 1장 ──
await panelClear(); await setS({}); await S(`S.getState().setCurrentProjectId(${J(pid)}); return 1;`); await sleep(800);
await main.ev(`(() => { const ed = document.querySelector('[contenteditable="true"]'); ed.innerHTML = 'FL-DBL 같은 순간 두 번'; const k = () => ed.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); k(); k(); return 1; })()`);
await one('FL-DBL', 20000); await sleep(2500);
ok('9 같은 순간 Enter 두 번 → 만들기 1건 · 카드 1장', (await reqs('FL-DBL')).length === 1 && (await cards('FL-DBL')).length === 1, { r: (await reqs('FL-DBL')).length, c: (await cards('FL-DBL')).length });

// ── 10. 패널 — 목록 · 칸이 모델에 맞게 ──
await panelClear(); await setS({ mode: 'multimodal_reference' }); await add('image_url', 'reference_image', cImg1, 'fl_a.png'); await sleep(700);
const panel = await main.ev(`(async () => { const b = document.querySelector('[data-model-select]'); b.click(); await new Promise(r => setTimeout(r, 400));
  const opts = [...document.querySelectorAll('[data-model-option]')].map(e => e.dataset.modelOption).filter(x => /^flux/.test(x)); document.querySelector('.fixed.inset-0.z-40')?.click(); await new Promise(r => setTimeout(r, 300));
  const t = document.body.innerText; return JSON.stringify({ opts, sum: /합계/.test(t), always: /소리는 늘 함께/.test(t), mb20: /개당 20MB/.test(t), mb50: /개당 50MB/.test(t), cert: /자동 인증/.test(t) }); })()`).then(JSON.parse);
ok('10 모델 목록에 FLUX 두 줄 · 합계 줄 · 소리 늘 들어감 · 사진 20MB · 영상 50MB', J(panel.opts) === J([FQ, FF]) && panel.sum && panel.always && panel.mb20 && panel.mb50, panel);

// ── 11. 동시 생성 — Seedance 2.0 + FLUX ──
const pd = (await cmd('project.create', { name: 'FLD ' + Date.now() % 100000, open: true }))?.result?.id; await sleep(600);
await setS({ model: S20, mode: 'multimodal_reference', ratio: '16:9', resolution: '720p', duration: 5 }, pd); await add('image_url', 'reference_image', cImg1, 'fl_a.png', {}, pd);
await S(`S.getState().setDualModel(${J(pd)}, ${J(FQ)}); return 1;`); await S(`S.getState().setCurrentProjectId(${J(pd)}); return 1;`);
const dualBtn = await waitFor(() => main.ev(`(document.querySelector('[data-send-dual]') || {}).textContent || ''`), (v) => /2개 모델/.test(v), 8000);
await main.ev(`(() => { const ed = document.querySelector('[contenteditable="true"]'); ed.focus(); ed.innerHTML = 'FL-DUAL [Image 1] 이 걷는다'; ed.dispatchEvent(new Event('input', { bubbles: true })); return 1; })()`); await sleep(300);
await main.ev(`(() => { document.querySelector('[contenteditable="true"]').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); return 1; })()`);
Q.d = await one('FL-DUAL', 40000); const dc = await settle('FL-DUAL', 2, 90000, pd);
const bpSeen = (await getJ('/__seen')).filter((x) => J(x).includes('FL-DUAL'));
ok('11 동시 생성: 시댄스 1 · FLUX 1 · 카드 둘 성공 · 같은 짝 · FLUX 몸통에 짝 칸 없음', /2개 모델/.test(dualBtn) && bpSeen.length === 1 && (await reqs('FL-DUAL')).length === 1 && dc.length === 2 && dc.every((x) => x.st === 'succeeded') && dc[0].pair?.id && dc[0].pair.id === dc[1].pair?.id && !/pair/i.test(J(Q.d?.body)), { dualBtn, bp: bpSeen.length, dc: dc.map((x) => [x.st, x.err, x.pair?.id]) });
const flCard = dc.find((x) => /^[0-9a-f-]{36}$/.test(x.task)), row = await waitFor(async () => (await hw()).usage.find((u) => u.task_id === flCard?.task), (v) => !!v, 60000, 1000);
ok('11 시트 FLUX 줄에 pair_id', row?.provider === 'bfl' && row.pair_id === flCard?.pair?.id, row);

// 11-2 편집을 두 모델로 — 둘 다 원본 길이를 따른다(26.12.25 검수: '자동 길이가 없음' 으로 막혔다)
await panelClear(pd); await setS({ model: FQ, mode: 'edit_video', ratio: 'adaptive', resolution: '720p', duration: -1 }, pd); await add('video_url', 'reference_video', cV7, 'v7.mp4', {}, pd); await measured(pd);
await S(`S.getState().setDualModel(${J(pd)}, ${J(FF)}); return 1;`); await sleep(500);
const de = await S(`const p = S.getState().projects.find(x => x.id === ${J(pd)}); const f = (a, b) => { const s = { ...p.settings, model: a, ...M.settingsDefaultsFor(a, 'edit_video'), mode: 'edit_video' }; return M.dualFit(s, b, p.assets, { allow4k: true }).reasons; };
  return JSON.stringify({ qf: f('${FQ}', '${FF}'), fq: f('${FF}', '${FQ}'), sd: f('dreamina-seedance-2-5-260628', '${FQ}'), ch: M.settingsForModel(p.settings, '${FF}', { allow4k: true }).changes.map(c => c.key) });`).then(JSON.parse);
ok('11-2 편집 동시 생성 — FLUX 가 둘째여도 막히지 않음 · 모델을 바꿔도 "길이 바뀜" 알림 없음', !de.qf.length && !de.fq.length && !de.sd.length && !de.ch.includes('duration'), de);
await main.ev(`(() => { const ed = document.querySelector('[contenteditable="true"]'); ed.focus(); ed.innerHTML = 'FL-DE [Video 1] 의 하늘을 노을로'; ed.dispatchEvent(new Event('input', { bubbles: true })); return 1; })()`); await sleep(300);
await main.ev(`(() => { document.querySelector('[contenteditable="true"]').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); return 1; })()`);
const dq = await waitFor(() => reqs('FL-DE'), (r) => r.length >= 2, 40000);
ok('11-2 두 요청 — quality · fast · 둘 다 원본 7.4초 → 8초 · 원본 영상 하나', dq.length === 2 && J(dq.map((r) => r.body.mode).sort()) === J(['fast', 'quality']) && dq.every((r) => r.body.duration === 8 && r.body.references?.length === 1 && !r.why), dq.map((r) => ({ m: r.body.mode, d: r.body.duration, why: r.why })));
await settle('FL-DE', 2, 90000, pd);

// ── 12. 에이전트 ──
const ag2 = await S(`const A = await import('/src/lib/agent-inbox.ts'); const r = (q) => A.agentSettings(q).error || 'OK';
  return JSON.stringify([r({ model: '${FQ}', mode: 'edit_video', duration: 5 }), r({ model: '${FQ}', mode: 'text_to_video', generate_audio: false }), r({ model: '${FQ}', mode: 'text_to_video', duration: -1 }), r({ model: '${FQ}', mode: 'edit_video', duration: -1 }), r({ model: '${FQ}', mode: 'edit_video' })]);`).then(JSON.parse);
ok('12 에이전트: 편집에 초를 적음 · 소리 끔 · 글→영상 자동 길이는 거절(다르게 조용히 안 나감) / 편집 -1 · 안 적음은 받음', ag2.slice(0, 3).every((x) => x !== 'OK') && ag2.slice(3).every((x) => x === 'OK'), ag2);
const ag = await S(`const A = await import('/src/lib/agent-inbox.ts'); const r = (q) => A.agentSettings(q).error || 'OK';
  return JSON.stringify([r({ model: '${FQ}', mode: 'image_to_video_first_last' }), r({ model: '${FQ}', mode: 'extend_video' }), r({ model: '${FQ}', mode: 'text_to_video', duration: 4 }), r({ model: '${FQ}', mode: 'text_to_video', duration: 21 }), r({ model: '${FQ}', mode: 'text_to_video', resolution: '480p' }),
    r({ model: '${FQ}', mode: 'text_to_video', resolution: '4k', ratio: '9:16', duration: 20 }), r({ model: '${FF}', mode: 'multimodal_reference', ratio: '1:1', duration: 8 })]);`).then(JSON.parse);
ok('12 에이전트: 첫+끝 · 연장 · 4초 · 21초 · 480p 는 거절 / 4K 9:16 20초 · Fast 레퍼런스는 받음', ag.slice(0, 5).every((x) => x !== 'OK') && ag.slice(5).every((x) => x === 'OK'), ag);
const aj = await post('/api/agent/jobs', { manual, projectId: pid, prompt: 'FL-AG1 [Image 1] 의 사람이 [Video 1] 처럼 걷는다', refs: [{ path: R('A.png') }, { path: R('fl-7s.mp4') }], settings: { model: FF, mode: 'multimodal_reference', resolution: '1080p', ratio: '9:16', duration: 6 } });
const aq = await one('FL-AG1', 60000), as = aj.j?.id ? await waitFor(async () => (await (await fetch(API + '/api/agent/jobs/' + aj.j.id)).json()), (s) => s.status === 'done' || s.status === 'failed', 90000, 1000) : null;
ok('12-1 에이전트 레퍼런스 작업: fast · fhd · 9:16 · 6초 · [image, video] · done · 한 번만', aj.st === 200 && aq?.body.mode === 'fast' && aq.body.resolution === 'fhd' && aq.body.aspect_ratio === '9:16' && aq.body.duration === 6 && J(aq.body.references.map((r) => r.type)) === '["image","video"]' && as?.status === 'done' && (await reqs('FL-AG1')).length === 1, { st: aj.st, err: aj.j?.error, body: aq?.body, s: as?.status, e: as?.error });

// ── 13. 키 없음 → 목록 · 허용 · 설명서에서 빠짐 · 보내면 이유 ──
const inOn = await S(`const A = await import('/src/lib/agent-inbox.ts'); return JSON.stringify(A.buildAgentManual('t3').manual.models.map(y => y.id).filter(i => /^flux/.test(i)));`).then(JSON.parse);
const off = await S(`S.getState().setBflOn(false); const st = S.getState(); const b = { billingProjectKey: st.billingProjectKey, billingProjects: st.billingProjects }; const A = await import('/src/lib/agent-inbox.ts'); const ids = A.buildAgentManual('t2').manual.models.map(y => y.id);
  return JSON.stringify({ a: M.isModelAllowed('${FQ}', b), b: M.isModelAllowed('${FF}', b), mm: M.isModelAllowed('MiniMax-H3', b), man: ids.some(i => /^flux/.test(i)) });`).then(JSON.parse);
await panelClear(); await setS({}); const wk = await send('FL-NOKEY 키 없음'); await S(`S.getState().setBflOn(true); return 1;`);
ok('13 키 없음 → 두 줄 다 막힘(MiniMax 는 그대로) · 설명서에서 빠짐 · 키 있으면 두 줄', off.a === false && off.b === false && off.mm === true && off.man === false && J(inOn) === J([FQ, FF]), { off, inOn });
ok('13 키 없음 → 안 나감 · 이유', wk.some((m) => /FLUX 키가 없거나/.test(m)) && (await reqs('FL-NOKEY')).length === 0, wk);

// ── 14. 문서 규칙을 어긴 요청 0 · 화면 오류 0 ──
const viol = (await fl()).seen.filter((x) => x.why && x.why.startsWith('['));
ok('14 시험 내내 문서 규칙(422)을 어긴 요청 0', viol.length === 0, viol.map((x) => [x.body.prompt?.slice(0, 20), x.why.slice(0, 200)]));
const er = await main.ev(`JSON.stringify(window.__errs)`).then(JSON.parse);
ok('14 시험 내내 화면의 잡히지 않은 오류 0', er.length === 0, er);
await done();
