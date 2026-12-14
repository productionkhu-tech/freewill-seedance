// HappyWan(알리바바, 26.12.08~) — 모드별로 실제로 나가는 요청 · 대기열 → 생성 → 끝 · 오류와 과금 표시 · 취소 · 한꺼번에 보내기.
// 시험 앱 · 가짜 알리바바(가짜 서버의 /api/v1/* — 문서 규칙을 어기면 400) · 가짜 시트(usage_sec). 과금 없음.
import P from '../lib/ports.mjs';
import path from 'node:path'; import fs from 'node:fs';
import { connect } from '../lib/cdp.mjs';
import { ok, done } from '../lib/t.mjs';
import { FIX } from '../lib/fixtures.mjs';
const API = P.API, FAKE = P.FAKE, HOOK = P.HOOK;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const R = (f) => path.join(FIX, f);

// 2초 넘는 무음 wav(오디오 레퍼런스용) — 픽스처에 오디오가 없어 여기서 만든다
function wav(file, sec = 3) {
  const sr = 16000, n = sr * sec, b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVE', 8); b.write('fmt ', 12); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22); b.writeUInt32LE(sr, 24); b.writeUInt32LE(sr * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40);
  fs.writeFileSync(file, b);
}
const WAV = R('hw-silence.wav'); wav(WAV);

for (let i = 0; i < 300; i++) { try { if ((await (await fetch(HOOK + '/state')).json()).tray) break; } catch {} await sleep(500); }
await fetch(HOOK + '/show');
let main;
for (let i = 0; i < 120 && !main; i++) { try { main = await connect(P.CDP, (t) => t.url.includes(P.APP_HOST) && !t.url.includes('mini')); } catch { await sleep(1000); } }
for (let i = 0; i < 240; i++) { try { if (await main.ev(`!!document.querySelector('[data-mini-toggle]')`)) break; } catch {} await sleep(500); }
await main.ev(`window.__errs = []; window.addEventListener('error', (e) => window.__errs.push('error: ' + (e.message || e.error))); window.addEventListener('unhandledrejection', (e) => window.__errs.push('rejection: ' + (e.reason && (e.reason.message || e.reason)))); 1`);
const S = (code) => main.ev(`(async () => { const M = window.__M || (window.__M = await import('/src/store.ts')); const R = window.__R || (window.__R = await import('/src/lib/send-request.ts')); const S = M.useAppStore; ${code} })()`);
let manual = '';
for (let i = 0; i < 120 && !manual; i++) { try { const r = await fetch(API + '/api/agent/manual'); if (r.ok) manual = (await r.json()).version || ''; } catch {} if (!manual) await sleep(1000); }
for (let i = 0; i < 60; i++) { if (await S(`return S.getState().billingProjects.length > 0;`)) break; await sleep(1000); }
await S(`S.getState().setBillingProjectKey('EVK'); return 1;`);
const post = async (p, b) => { const r = await fetch(API + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) }); return { st: r.status, j: await r.json().catch(() => null) }; };
const cmd = (command, args) => post('/api/agent/commands', { manual, command, args, wait: 30 }).then((r) => r.j);
const fakeSet = (o) => fetch(FAKE + '/__set', { method: 'POST', body: JSON.stringify(o) });
const hw = async () => (await (await fetch(FAKE + '/__hw')).json());
const puts = async () => (await (await fetch(FAKE + '/__puts')).json());
const waitFor = async (fn, pred, ms = 60000, step = 500) => { let v; for (let t = 0; t < ms; t += step) { v = await fn(); if (pred(v)) return v; await sleep(step); } return v; };
const cacheOf = async (f, name) => (await (await fetch(API + '/api/cache', { method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'x-filename': encodeURIComponent(name) }, body: fs.readFileSync(f) })).json()).cacheId;

// ── 0. 팀에 키가 있으면 보인다 ──
const on = await waitFor(() => S(`return S.getState().happywanOn;`), (v) => v === true, 45000);
ok('0 팀 키가 있으면 HappyWan 켜짐(/api/team → happywanOn)', on === true, on);
const allowed = await S(`const st = S.getState(); return M.isModelAllowed('happywan', { billingProjectKey: st.billingProjectKey, billingProjects: st.billingProjects }) && M.isModelAllowed('happywan-prime', { billingProjectKey: st.billingProjectKey, billingProjects: st.billingProjects });`);
ok('0 두 모델 다 쓸 수 있음(isModelAllowed)', allowed === true, allowed);

const pid = (await cmd('project.create', { name: 'HW ' + Date.now() % 100000, open: true }))?.result?.id;
ok('프로젝트', !!pid);
const setS = (o) => S(`S.getState().updateProjectSettings(${JSON.stringify(pid)}, ${JSON.stringify({ model: 'happywan', ratio: '16:9', resolution: '480p', duration: 5, output_count: 1, generate_audio: false, return_last_frame: false, output_format: 'mp4', ...o })}); return 1;`);
const add = (type, role, cacheId, name) => S(`S.getState().addAsset(${JSON.stringify(pid)}, { type: ${JSON.stringify(type)}, url: '', role: ${JSON.stringify(role)}, file_name: ${JSON.stringify(name)}, cacheId: ${JSON.stringify(cacheId)}, thumbnailUrl: 'data:image/png;base64,iVBORw0KGgo=' }); return 1;`);
const panelClear = () => S(`S.getState().replaceAllAssets(${JSON.stringify(pid)}, []); return 1;`);
const send = (text) => S(`const w = []; const pr = S.getState().projects.find(x => x.id === ${JSON.stringify(pid)}); await R.sendRequest({ projectId: pr.id, promptHtml: ${JSON.stringify(text)}, settings: pr.settings, assets: pr.assets }, { warn: (m) => w.push(m) }); return JSON.stringify(w);`).then(JSON.parse);
const cards = (tag) => S(`const pr = S.getState().projects.find(x => x.id === ${JSON.stringify(pid)}); return JSON.stringify(pr.messages.filter(m => m.role === 'system' && (m.promptText || '').includes(${JSON.stringify(tag)})).map(m => ({ id: m.id, st: m.status, task: m.taskId || '', err: (m.error || '').slice(0, 200), charged: m.charged || '', canceled: m.canceled || '', fix: m.bpFix || null, video: !!m.videoUrl, api: m.apiPrompt || '' })));`).then(JSON.parse);
const reqs = async (tag) => (await hw()).seen.filter((x) => String(x?.input?.prompt || '').includes(tag));
const settle = (tag, n = 1, ms = 90000) => waitFor(() => cards(tag), (c) => c.length >= n && c.every((x) => x.st === 'succeeded' || x.st === 'failed'), ms, 1000);

const cImg1 = await cacheOf(R('A.png'), 'hw_a.png'), cImg2 = await cacheOf(R('B.png'), 'hw_b.png'), cImg3 = await cacheOf(R('C.png'), 'hw_c.png');
const cVid = await cacheOf(R('asset-video.mp4'), 'hw_v.mp4'), cAud = await cacheOf(WAV, 'hw_a.wav');
await fakeSet({ hwPendMs: 1500, hwRunMs: 2500, hwRefuse: 0, hw5xx: 0 });

// ── 1. 모드마다 실제로 나가는 요청(가짜 알리바바가 문서 규칙을 어기면 400 — 어기지 않았는지도 본다) ──
const M = {};
// 1-1 글 → 영상
await panelClear(); await setS({ mode: 'text_to_video', resolution: '720p', duration: 5, generate_audio: true });
await send('HW-T2V 바람에 흔들리는 갈대');
M.t2v = (await waitFor(() => reqs('HW-T2V'), (r) => r.length >= 1, 20000))[0];
ok('1-1 글→영상: media 없음 · auto · 720P · 16:9 · 5초 · audio true · watermark false · 앱 칸(project) 안 나감',
  M.t2v && !M.t2v.input.media && M.t2v.parameters.reference_task_type === 'auto' && M.t2v.parameters.resolution === '720P' && M.t2v.parameters.ratio === '16:9'
  && M.t2v.parameters.duration === 5 && M.t2v.parameters.audio === true && M.t2v.parameters.watermark === false && !('project' in M.t2v) && !('project_id' in M.t2v) && M.t2v.model === 'happywan', M.t2v);
// 1-2 첫 프레임
await panelClear(); await setS({ mode: 'image_to_video_first' }); await add('image_url', 'first_frame', cImg1, 'hw_a.png');
await send('HW-F1 천천히 다가간다');
M.f1 = (await waitFor(() => reqs('HW-F1'), (r) => r.length >= 1, 20000))[0];
ok('1-2 첫 프레임: media [first_frame](http 주소) · auto', JSON.stringify((M.f1?.input?.media || []).map((m) => m.type)) === '["first_frame"]' && /^https?:/.test(M.f1.input.media[0].url) && M.f1.parameters.reference_task_type === 'auto', M.f1?.input?.media?.map((m) => m.type));
// 1-3 첫 + 끝(끝을 먼저 넣어도 첫 → 끝 순서로)
await panelClear(); await setS({ mode: 'image_to_video_first_last' }); await add('image_url', 'last_frame', cImg2, 'hw_b.png'); await add('image_url', 'first_frame', cImg1, 'hw_a.png');
await send('HW-FL 하늘이 밝아진다');
M.fl = (await waitFor(() => reqs('HW-FL'), (r) => r.length >= 1, 20000))[0];
ok('1-3 첫+끝: media [first_frame, last_frame](끝을 먼저 넣어도) · auto', JSON.stringify((M.fl?.input?.media || []).map((m) => m.type)) === '["first_frame","last_frame"]' && M.fl.parameters.reference_task_type === 'auto', M.fl?.input?.media?.map((m) => m.type));
// 1-4 레퍼런스(이미지 2 · 영상 1 · 오디오 1) · [Image N] → Image N · 마지막 프레임 받아도 소리 켬 · mov
await panelClear(); await setS({ mode: 'multimodal_reference', generate_audio: true, return_last_frame: true, output_format: 'mov' });
await add('image_url', 'reference_image', cImg1, 'hw_a.png'); await add('image_url', 'reference_image', cImg2, 'hw_b.png');
await add('video_url', 'reference_video', cVid, 'hw_v.mp4'); await add('audio_url', 'reference_audio', cAud, 'hw_a.wav');
await send('HW-REF [Image 1] 의 인물이 [Image 2] 의 거리에서 [Video 1] 처럼 걷는다 [Audio 1]');
M.ref = (await waitFor(() => reqs('HW-REF'), (r) => r.length >= 1, 30000))[0];
const refPrompt = String(M.ref?.input?.prompt || '');
ok('1-4 레퍼런스: media [이미지, 이미지, 영상, 오디오] · reference', JSON.stringify((M.ref?.input?.media || []).map((m) => m.type)) === '["reference_image","reference_image","reference_video","reference_audio"]' && M.ref.parameters.reference_task_type === 'reference', M.ref?.input?.media?.map((m) => m.type));
ok('1-4 프롬프트 표기 [Image N] → Image N (대괄호 없음)', /Image 1 의 인물이 Image 2 의 거리에서 Video 1 처럼 걷는다 Audio 1/.test(refPrompt) && !/\[(Image|Video|Audio) \d+\]/.test(refPrompt), refPrompt);
ok('1-4 마지막 프레임을 받아도 소리는 켠 그대로(audio true) · return_last_frame · mov', M.ref?.parameters?.audio === true && M.ref.parameters.return_last_frame === true && M.ref.parameters.output_format === 'mov', M.ref?.parameters);
// 1-5 편집(저장된 16:9 · 5초여도 adaptive · -1 로)
await panelClear(); await setS({ mode: 'edit_video', ratio: '16:9', duration: 5 });
await add('video_url', 'reference_video', cVid, 'hw_v.mp4'); await add('image_url', 'reference_image', cImg3, 'hw_c.png');
await send('HW-EDIT Video 1 의 하늘을 노을로 바꾼다');
M.edit = (await waitFor(() => reqs('HW-EDIT'), (r) => r.length >= 1, 30000))[0];
ok('1-5 편집: edit · adaptive · -1 · media [영상, 이미지]', M.edit?.parameters?.reference_task_type === 'edit' && M.edit.parameters.ratio === 'adaptive' && M.edit.parameters.duration === -1 && JSON.stringify(M.edit.input.media.map((m) => m.type)) === '["reference_video","reference_image"]', M.edit?.parameters);
// 1-6 연장(영상만 · adaptive)
await panelClear(); await setS({ mode: 'extend_video', ratio: '16:9', duration: 4 });
await add('video_url', 'reference_video', cVid, 'hw_v.mp4');
await send('HW-EXT 이어서 계속 걷는다');
M.ext = (await waitFor(() => reqs('HW-EXT'), (r) => r.length >= 1, 30000))[0];
ok('1-6 연장: extend · adaptive · media [영상]', M.ext?.parameters?.reference_task_type === 'extend' && M.ext.parameters.ratio === 'adaptive' && JSON.stringify(M.ext.input.media.map((m) => m.type)) === '["reference_video"]', M.ext?.parameters);
// 1-7 prime 도 같은 길
await panelClear(); await setS({ model: 'happywan-prime', mode: 'text_to_video', resolution: '1080p', duration: 3 });
await send('HW-PRIME 빠른 판');
M.prime = (await waitFor(() => reqs('HW-PRIME'), (r) => r.length >= 1, 20000))[0];
ok('1-7 happywan-prime · 1080P', M.prime?.model === 'happywan-prime' && M.prime.parameters.resolution === '1080P', M.prime && { model: M.prime.model, res: M.prime.parameters.resolution });

// ── 2. 일곱 카드 모두 대기열 → 생성 → 성공 · 카드 글은 실제로 나간 글 ──
const TAGS = ['HW-T2V', 'HW-F1', 'HW-FL', 'HW-REF', 'HW-EDIT', 'HW-EXT', 'HW-PRIME'];
const ends = {};
for (const t of TAGS) ends[t] = (await settle(t))[0];
ok('2 일곱 카드 모두 성공 · 영상 있음', TAGS.every((t) => ends[t]?.st === 'succeeded' && ends[t].video), Object.fromEntries(TAGS.map((t) => [t, ends[t]?.st + (ends[t]?.err ? ' ' + ends[t].err : '')])));
ok('2 레퍼런스 카드의 apiPrompt = 알리바바에 나간 글(Image N)', ends['HW-REF']?.api === refPrompt, ends['HW-REF']?.api);

// ── 3. 시트(usage_sec) 한 작업 한 줄 · NCP 는 alibaba/ 폴더 ──
const taskIds = TAGS.map((t) => ends[t]?.task).filter(Boolean);
const us = await waitFor(() => hw(), (h) => taskIds.every((id) => h.usage.some((u) => u.task_id === id)), 60000, 1000);
const rowOf = (id) => us.usage.find((u) => u.task_id === id);
ok('3 성공한 작업마다 usage_sec 한 줄(같은 작업 두 줄 없음)', taskIds.every((id) => us.usage.filter((u) => u.task_id === id).length === 1), { want: taskIds.length, rows: us.usage.length, posts: us.usagePosts });
ok('3 줄 내용: model · 해상도(p) · 나온 초 · 넣은 영상 초 · team', rowOf(ends['HW-T2V'].task)?.resolution === '720p' && rowOf(ends['HW-T2V'].task)?.output_video_sec === 5 && rowOf(ends['HW-PRIME'].task)?.model === 'happywan-prime'
  && rowOf(ends['HW-EDIT'].task)?.input_video_sec === 3 && !!rowOf(ends['HW-T2V'].task)?.team && rowOf(ends['HW-T2V'].task)?.action === 'usage_sec', rowOf(ends['HW-T2V'].task));
const pp = await waitFor(() => puts(), (p) => taskIds.every((id) => p.some((x) => x.path.includes('/alibaba/') && x.path.includes(id))), 60000, 1000);
ok('3 NCP 보관은 alibaba/ 폴더', taskIds.every((id) => pp.some((x) => x.path.includes('/alibaba/') && x.path.includes(id))), pp.filter((x) => x.path.includes('/alibaba/')).length);

// ── 4. 오류 · 과금 표시 — 한 번만 보내고(다시 안 보냄) 카드에 남는다 ──
await panelClear(); await setS({ mode: 'text_to_video' });
await send('HW-FAIL HWFAIL 실패하는 작업');
const f4 = (await settle('HW-FAIL'))[0];
ok('4-1 생성 실패(FAILED) → 실패 카드 · charged none · 코드가 글에', f4?.st === 'failed' && f4.charged === 'none' && /DataInspectionFailed/.test(f4.err), f4);
await setS({ ratio: '5:4' });
await send('HW-BAD 틀린 비율');
const b4 = (await settle('HW-BAD'))[0];
ok('4-2 400(잘못된 값) → 실패 · charged none · 한 번만 보냄', b4?.st === 'failed' && b4.charged === 'none' && /InvalidParameter/.test(b4.err) && (await reqs('HW-BAD')).length === 1, b4);
await setS({ ratio: '16:9' });
await fakeSet({ hwRefuse: 1 });
await send('HW-429 초당 한도');
const r4 = (await settle('HW-429'))[0];
ok('4-3 429 → 대기열 줄 서기 없이 실패 · charged none · 한 번만', r4?.st === 'failed' && r4.charged === 'none' && !r4.fix && (await reqs('HW-429')).length === 1, r4);
await fakeSet({ hw5xx: 1 });
await send('HW-500 서버 오류');
const s4 = (await settle('HW-500'))[0];
ok('4-4 500 → 실패 · charged unknown(받았는지 모름) · 한 번만', s4?.st === 'failed' && s4.charged === 'unknown' && (await reqs('HW-500')).length === 1, s4);

// ── 5. 취소 — 대기 중(PENDING)이면 무료 취소 · 생성 중이면 거절되고 계속 ──
await send('HW-PEND HWPEND 오래 기다리는 작업');
const p5 = await waitFor(() => cards('HW-PEND'), (c) => c[0]?.task, 20000);
await S(`await S.getState().cancelTask(${JSON.stringify(pid)}, ${JSON.stringify(p5[0].id)}, ${JSON.stringify(p5[0].task)}); return 1;`);
const p5b = (await waitFor(() => cards('HW-PEND'), (c) => c[0]?.st === 'failed', 15000))[0];
ok('5-1 대기 중 취소 → 실패 · canceled task · charged none', p5b?.st === 'failed' && p5b.canceled === 'task' && p5b.charged === 'none', p5b);
await fakeSet({ hwPendMs: 0, hwRunMs: 40000 });
await send('HW-RUN 생성 중 취소');
const q5 = await waitFor(() => cards('HW-RUN'), (c) => c[0]?.task, 20000);
await sleep(1500);
await S(`await S.getState().cancelTask(${JSON.stringify(pid)}, ${JSON.stringify(q5[0].id)}, ${JSON.stringify(q5[0].task)}); return 1;`);
await sleep(3000);
const q5b = (await cards('HW-RUN'))[0];
ok('5-2 생성 중 취소 → 거절 · 카드는 계속(과금된 영상을 버리지 않음)', q5b && q5b.st !== 'failed' && (await hw()).cancels.some((x) => x.id === q5[0].task && x.st === 'RUNNING'), q5b);
await fakeSet({ hwPendMs: 1500, hwRunMs: 2500 });

// ── 6. 만든 지 얼마 안 된 UNKNOWN 은 닫지 않는다 ──
await send('HW-UNK HWUNK 기록 없음');
await waitFor(() => cards('HW-UNK'), (c) => c[0]?.task, 20000);
await sleep(25000);   // 화면 폴링 두 번 넘게
const u6 = (await cards('HW-UNK'))[0];
ok('6 젊은 UNKNOWN → 만료로 닫지 않고 계속 확인', u6 && u6.st !== 'failed', u6);

// ── 7. 한꺼번에 — 8번 × 3개 = 카드 24 · 알리바바 요청 24 · 모두 성공 · 시트 24줄(겹침 없음) ──
await setS({ mode: 'text_to_video', output_count: 3, duration: 2 });
await Promise.all(Array.from({ length: 8 }, (_, i) => send(`HW-BULK-${i} 한꺼번에`)));
const bulk = await waitFor(() => cards('HW-BULK-'), (c) => c.length >= 24 && c.every((x) => x.st === 'succeeded' || x.st === 'failed'), 150000, 1500);
const bulkReqs = await reqs('HW-BULK-');
const bulkTasks = bulk.map((c) => c.task).filter(Boolean);
ok('7 카드 24 · 알리바바 요청 24(두 번 보낸 것 없음) · 작업 번호 겹침 없음', bulk.length === 24 && bulkReqs.length === 24 && new Set(bulkTasks).size === 24, { cards: bulk.length, reqs: bulkReqs.length, tasks: new Set(bulkTasks).size });
ok('7 24개 모두 성공', bulk.every((c) => c.st === 'succeeded'), bulk.filter((c) => c.st !== 'succeeded').slice(0, 3));
const us7 = await waitFor(() => hw(), (h) => bulkTasks.every((id) => h.usage.some((u) => u.task_id === id)), 90000, 1500);
ok('7 시트 24줄 · 같은 작업 두 줄 없음', bulkTasks.every((id) => us7.usage.filter((u) => u.task_id === id).length === 1), { rows: us7.usage.filter((u) => bulkTasks.includes(u.task_id)).length });

// ── 7-2. 편집용 원본(ProRes 4444 — HappyWan mov, 12/12 사용자 캡처: 소리만 나고 화면이 검었다) ──
//   설정 패널에 mov 안내 · 카드는 검은 화면 대신 썸네일 + '사본 만드는 중' · 사본이 올라오면(일부러 20초 늦춤) 플레이어가 사본으로 바뀌어 화면이 나온다.
await fakeSet({ previewPutDelayMs: 20000 });
await panelClear(); await setS({ model: 'happywan-prime', mode: 'text_to_video', resolution: '1080p', duration: 5, output_format: 'mov' });
await S(`S.getState().setCurrentProjectId(${JSON.stringify(pid)}); return 1;`);
const movNote = await waitFor(() => main.ev(`(document.querySelector('[data-hw-mov-note]') || {}).textContent || ''`), (t) => /ProRes 4444/.test(t), 10000);
ok('7-2 설정 패널: HappyWan + mov 면 ProRes 4444 · 약 1GB 안내', /ProRes 4444/.test(movNote) && /1GB/.test(movNote), movNote);
await send('HWPRORES 편집용 원본');
const pr = (await settle('HWPRORES'))[0];
ok('7-2 ProRes 원본 카드 성공', pr?.st === 'succeeded', pr);
const inCard = (sel) => main.ev(`(() => { const c = document.getElementById('msg-' + ${JSON.stringify(pr?.id || '')}); return c ? ${sel} : null; })()`);
await inCard(`(c.scrollIntoView({ block: 'center' }), 1)`);
const np = await waitFor(() => inCard(`({ note: (c.querySelector('[data-no-picture]') || {}).textContent || '', video: !!c.querySelector('video') })`), (v) => v && v.note, 30000, 500);
ok('7-2 화면을 못 푸는 원본 → 검은 화면 대신 안내(사본 만드는 중) · 그 카드에 <video> 없음', !!np?.note && /재생용 사본을 만드는 중/.test(np.note) && np.video === false, np);
const sw = await waitFor(() => inCard(`(() => { const v = c.querySelector('video'); return { note: !!c.querySelector('[data-no-picture]'), w: v ? v.videoWidth : -1 }; })()`), (v) => v && !v.note && v.w > 0, 70000, 1000);
const swWhy = sw && !sw.note && sw.w > 0 ? null : { previewPuts: (await puts()).filter((p) => /\.preview\.mp4$/.test(p.path)).map((p) => p.path), previewRoute: await fetch(API + '/api/media/' + encodeURIComponent(pr?.task || '') + '/preview', { headers: { Range: 'bytes=0-0' } }).then((r) => r.status).catch((e) => String(e)), allPuts: (await puts()).slice(-6).map((p) => p.path) };
ok('7-2 사본이 올라오면(20초 늦춤) 15초 안쪽 확인으로 사본으로 바뀌어 화면이 나온다(videoWidth > 0)', sw && !sw.note && sw.w > 0, { sw, why: swWhy });
await fakeSet({ previewPutDelayMs: 0 });

// ── 8. 화면 오류 0 ──
const er = await main.ev(`JSON.stringify(window.__errs)`).then(JSON.parse);
ok('8 시험 내내 화면의 잡히지 않은 오류 0', er.length === 0, er);

await done();
