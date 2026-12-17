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
// videoWidth 는 메타데이터만으로도 나온다 — 틀어서 정말 디코딩되는지(프레임 수 · 26.12.18 사본이 High 4:4:4 라 못 풀던 일)
const dec72 = await inCard(`(async () => { const v = c.querySelector('video'); if (!v) return null; v.muted = true; await Promise.race([v.play().catch(() => {}), new Promise((r) => setTimeout(r, 6000))]); await new Promise((r) => setTimeout(r, 2000)); const q = v.getVideoPlaybackQuality(); v.pause(); return { frames: q.totalVideoFrames, t: +v.currentTime.toFixed(2), w: v.videoWidth }; })()`);
ok('7-2 사본은 정말 풀린다 — 틀면 프레임이 디코딩됨(totalVideoFrames > 0 · 재생 시각이 흐름)', !!dec72 && dec72.frames > 0 && dec72.t > 0, dec72);
await fakeSet({ previewPutDelayMs: 0 });

// ── 9. HappyWan Prime 4K · HDR (26.12.18~, 문서 12/17 — 4K 는 prime 만 · mp4 만 · dynamic_range hdr 은 4K 에서만) ──
const r9 = await S(`return JSON.stringify({ std: M.modelResolutions('happywan'), prime: M.modelResolutions('happywan-prime'), grant: M.fourKNeedsGrant('happywan-prime') });`).then(JSON.parse);
ok('9-0 4K 는 prime 만 · 4K 권한(F열)을 묻지 않음(누구나)', !r9.std.includes('4k') && r9.prime.includes('4k') && r9.grant === false, r9);
// 9-1 패널: prime 4K 면 mov 잠김 + 4K 안내 · HDR 칸이 보이고 누르면 저장
await panelClear(); await setS({ model: 'happywan-prime', mode: 'text_to_video', resolution: '4k', duration: 5, output_format: 'mov', dynamic_range: undefined });
await S(`S.getState().setCurrentProjectId(${JSON.stringify(pid)}); return 1;`);
const p9 = await waitFor(() => main.ev(`({ hdr: !!document.querySelector('[data-hw-hdr]'), locked: (document.querySelector('[data-format-locked]') || {}).getAttribute ? document.querySelector('[data-format-locked]').getAttribute('data-format-locked') : '', note: (document.querySelector('[data-hw-4k-note]') || {}).textContent || '', mov: !!document.querySelector('[data-hw-mov-note]') })`), (v) => v && v.hdr && v.locked, 10000);
ok('9-1 패널: prime 4K → HDR 칸 · mov 잠김 · 4K 는 mp4 안내 · ProRes 안내는 안 뜸', p9?.hdr && p9.locked === 'mov' && /mp4/.test(p9.note) && !p9.mov, p9);
await main.ev(`(document.querySelector('[data-hw-hdr-option="hdr"]') || { click() {} }).click(), 1`);
const hdrSaved = await waitFor(() => S(`return S.getState().projects.find(x => x.id === ${JSON.stringify(pid)}).settings.dynamic_range || '';`), (v) => v === 'hdr', 5000);
const hdrNote = await waitFor(() => main.ev(`(document.querySelector('[data-hw-hdr-note]') || {}).textContent || ''`), (t) => /HDR/.test(t), 5000);
ok('9-1 HDR 을 누르면 저장 · HDR 안내', hdrSaved === 'hdr' && /HDR/.test(hdrNote), { hdrSaved, hdrNote });
const p9b = await (async () => { await setS({ model: 'happywan', mode: 'text_to_video', resolution: '1080p', output_format: 'mp4', dynamic_range: 'hdr' }); await sleep(400); return main.ev(`!!document.querySelector('[data-hw-hdr]')`); })();
ok('9-1 표준판(happywan)에는 HDR 칸이 없음', p9b === false, p9b);
// 9-2 4K HDR 요청 — 저장된 mov 여도 mp4 · dynamic_range hdr · 4K
await setS({ model: 'happywan-prime', mode: 'text_to_video', resolution: '4k', duration: 5, output_format: 'mov', dynamic_range: 'hdr' });
await send('HW-4KHDR 노을 진 바다');
const q4h = (await waitFor(() => reqs('HW-4KHDR'), (r) => r.length >= 1, 20000))[0];
ok('9-2 4K HDR: prime · 4K · mp4(저장값 mov 여도) · dynamic_range hdr', q4h?.model === 'happywan-prime' && q4h.parameters.resolution === '4K' && q4h.parameters.output_format === 'mp4' && q4h.parameters.dynamic_range === 'hdr', q4h?.parameters);
// 9-3 4K SDR — dynamic_range 칸을 싣지 않음(API 기본)
await setS({ model: 'happywan-prime', mode: 'text_to_video', resolution: '4k', duration: 4, output_format: 'mp4', dynamic_range: 'sdr' });
await send('HW-4KSDR 눈 내리는 숲');
const q4s = (await waitFor(() => reqs('HW-4KSDR'), (r) => r.length >= 1, 20000))[0];
ok('9-3 4K SDR: 4K · mp4 · dynamic_range 칸 없음', q4s?.parameters?.resolution === '4K' && q4s.parameters.output_format === 'mp4' && !('dynamic_range' in q4s.parameters), q4s?.parameters);
// 9-4 1080p 로 내리면 HDR 은 안 나가고 저장된 mov 가 돌아온다
await setS({ model: 'happywan-prime', mode: 'text_to_video', resolution: '1080p', duration: 3, output_format: 'mov', dynamic_range: 'hdr' });
await send('HW-1080HDR 강가의 아침');
const q1h = (await waitFor(() => reqs('HW-1080HDR'), (r) => r.length >= 1, 20000))[0];
ok('9-4 1080p: dynamic_range 칸 없음 · 저장된 mov 그대로', q1h?.parameters?.resolution === '1080P' && !('dynamic_range' in q1h.parameters) && q1h.parameters.output_format === 'mov', q1h?.parameters);
// 9-5 카드 · 시트: 4K HDR → '4k-hdr', 4K SDR → '4k'(정산이 값을 가른다 · 칸은 그대로 8개)
const T9 = ['HW-4KHDR', 'HW-4KSDR', 'HW-1080HDR'];
const e9 = {}; for (const t of T9) e9[t] = (await settle(t))[0];
ok('9-5 세 카드 성공', T9.every((t) => e9[t]?.st === 'succeeded'), Object.fromEntries(T9.map((t) => [t, e9[t]?.st + (e9[t]?.err ? ' ' + e9[t].err : '')])));
const us9 = await S(`const pr = S.getState().projects.find(x => x.id === ${JSON.stringify(pid)}); return JSON.stringify(Object.fromEntries(${JSON.stringify(T9)}.map(t => { const m = pr.messages.find(x => x.role === 'system' && (x.promptText || '').includes(t)); return [t, { dr: m?.usedSettings?.dynamic_range || '', fmt: m?.usedSettings?.output_format || '' }]; })));`).then(JSON.parse);
ok('9-5 카드 기록(usedSettings)이 나간 값: HDR 카드 hdr · mp4 / 1080p 카드 HDR 없음', us9['HW-4KHDR']?.dr === 'hdr' && us9['HW-4KHDR'].fmt === 'mp4' && us9['HW-4KSDR']?.dr === 'sdr' && us9['HW-1080HDR']?.dr === '', us9);
const ids9 = T9.map((t) => e9[t]?.task).filter(Boolean);
const sh9 = await waitFor(() => hw(), (h) => ids9.every((id) => h.usage.some((u) => u.task_id === id)), 60000, 1000);
const row9 = (t) => sh9.usage.find((u) => u.task_id === e9[t]?.task);
ok('9-5 시트 해상도: 4K HDR → 4k-hdr · 4K SDR → 4k · 1080p → 1080p (모델 happywan-prime)', row9('HW-4KHDR')?.resolution === '4k-hdr' && row9('HW-4KSDR')?.resolution === '4k' && row9('HW-1080HDR')?.resolution === '1080p' && row9('HW-4KHDR')?.model === 'happywan-prime',
  T9.map((t) => row9(t) && { t, res: row9(t).resolution, model: row9(t).model }));
// 9-6 에이전트: 안 되는 조합은 이유와 함께 거절(조용히 바꿔 내지 않는다)
const ag9 = await S(`const A = await import('/src/lib/agent-inbox.ts'); const f = (r) => { const x = A.agentSettings(r); return x.error ? 'ERR' : (x.next.dynamic_range || '-') + '/' + (x.next.output_format || '-'); };
  return JSON.stringify({ hdr1080: f({ model: 'happywan-prime', resolution: '1080p', dynamic_range: 'hdr' }), mov4k: f({ model: 'happywan-prime', resolution: '4k', output_format: 'mov' }),
    std: f({ model: 'happywan', resolution: '1080p', dynamic_range: 'sdr' }), std4k: f({ model: 'happywan', resolution: '4k' }), good: f({ model: 'happywan-prime', resolution: '4k', dynamic_range: 'hdr' }) });`).then(JSON.parse);
ok('9-6 에이전트: 1080p HDR · 4K mov · 표준판 HDR · 표준판 4K 는 거절, prime 4K HDR 은 받음', ag9.hdr1080 === 'ERR' && ag9.mov4k === 'ERR' && ag9.std === 'ERR' && ag9.std4k === 'ERR' && ag9.good.startsWith('hdr/'), ag9);

// ── 9-7~ 4K 전용 비율 DCI(17:9 · 4096×2160, 12/18 문서) — prime 4K 글→영상 · 레퍼런스만 · 4K 의 16:9 = UHD ──
const r97 = await S(`return JSON.stringify({ t2v: M.modelRatios4k('happywan-prime', 'text_to_video', '4k'), ref: M.modelRatios4k('happywan-prime', 'multimodal_reference', '4k'),
  first: M.modelRatios4k('happywan-prime', 'image_to_video_first', '4k'), fl: M.modelRatios4k('happywan-prime', 'image_to_video_first_last', '4k'), ed: M.modelRatios4k('happywan-prime', 'edit_video', '4k'),
  p1080: M.modelRatios4k('happywan-prime', 'text_to_video', '1080p'), std: M.modelRatios4k('happywan', 'text_to_video', '4k'), sd: M.modelRatios4k('dreamina-seedance-2-0-260128', 'text_to_video', '4k'),
  uhd: M.ratioLabelAt('happywan-prime', '4k', '16:9'), plain: M.ratioLabelAt('happywan-prime', '1080p', '16:9'), sdUhd: M.ratioLabelAt('dreamina-seedance-2-0-260128', '4k', '16:9') });`).then(JSON.parse);
ok('9-7 DCI 는 prime 4K 글→영상 · 레퍼런스만(프레임 · 편집 · 1080p · 표준판 · 시댄스 없음) · prime 4K 16:9 = UHD 표시',
  r97.t2v.join() === 'DCI' && r97.ref.join() === 'DCI' && !r97.first.length && !r97.fl.length && !r97.ed.length && !r97.p1080.length && !r97.std.length && !r97.sd.length
  && r97.uhd === '16:9 · UHD' && r97.plain === '16:9' && r97.sdUhd === '16:9', r97);
// 9-8 패널: DCI 가 비율 칸에 보이고, 해상도를 1080p 로 내리면 16:9 로 돌아오고 목록에서 빠진다
const box = (label) => `[...document.querySelectorAll('label')].find(l => l.textContent.trim() === ${JSON.stringify(label)})?.parentElement`;
const openNames = (label) => main.ev(`(async () => { const b = ${box(label)}; const btn = b?.querySelector('button'); if (!btn) return 'no-btn'; btn.click(); await new Promise(r => setTimeout(r, 400));
  const names = [...b.querySelectorAll('button, [data-option-disabled]')].slice(1).map(x => x.textContent.trim()); btn.click(); await new Promise(r => setTimeout(r, 400)); return JSON.stringify(names); })()`).then((v) => { try { return JSON.parse(v); } catch { return v; } });
const pickIn = (label, re) => main.ev(`(async () => { const b = ${box(label)}; const btn = b?.querySelector('button'); if (!btn) return 'no-btn'; btn.click(); await new Promise(r => setTimeout(r, 400));
  const o = [...b.querySelectorAll('button')].slice(1).find(x => new RegExp(${JSON.stringify(re)}).test(x.textContent.trim())); if (!o) { btn.click(); return 'no-opt'; } o.click(); await new Promise(r => setTimeout(r, 400)); return 'ok'; })()`);
await panelClear(); await setS({ model: 'happywan-prime', mode: 'text_to_video', resolution: '4k', duration: 5, ratio: '16:9', dynamic_range: undefined });
await sleep(500);
const n98 = await openNames('Ratio');
const pickDci = await pickIn('Ratio', '^DCI');
const st98 = await S(`return S.getState().projects.find(x => x.id === ${JSON.stringify(pid)}).settings.ratio;`);
const shown98 = await main.ev(`(${box('Ratio')})?.querySelector('button')?.textContent.trim() || ''`);
ok('9-8 패널 prime 4K 글→영상: 비율 목록에 16:9 · UHD 와 DCI · 17:9 · DCI 를 고르면 저장 · 칸에 DCI · 17:9', Array.isArray(n98) && n98.includes('16:9 · UHD') && n98.includes('DCI · 17:9') && pickDci === 'ok' && st98 === 'DCI' && shown98 === 'DCI · 17:9', { n98, pickDci, st98, shown98 });
const pick1080 = await pickIn('Resolution', '^1080');
const st98b = await S(`return JSON.stringify(S.getState().projects.find(x => x.id === ${JSON.stringify(pid)}).settings);`).then(JSON.parse);
const n98b = await openNames('Ratio');
ok('9-8 해상도를 1080p 로 내리면 DCI → 16:9 · 목록에서 DCI 가 빠지고 16:9 는 그냥 16:9', pick1080 === 'ok' && st98b.resolution === '1080p' && st98b.ratio === '16:9' && Array.isArray(n98b) && !n98b.some((x) => /DCI|UHD/.test(x)) && n98b.includes('16:9'), { pick1080, res: st98b.resolution, ratio: st98b.ratio, n98b });
await setS({ model: 'happywan-prime', mode: 'image_to_video_first', resolution: '4k', duration: 5, ratio: '16:9' });
await sleep(500);
const n98c = await openNames('Ratio');
ok('9-8 첫 프레임 모드 4K 에는 DCI 가 없음', Array.isArray(n98c) ? !n98c.some((x) => /DCI/.test(x)) : n98c === 'no-btn', n98c);
// 9-9 DCI 4K 요청 — ratio 'DCI' · 4K · mp4 그대로 나가고 카드 기록도 DCI
await setS({ model: 'happywan-prime', mode: 'text_to_video', resolution: '4k', duration: 5, ratio: 'DCI', dynamic_range: undefined });
const w99 = await send('HW-DCI 사막의 일출');
const q99 = (await waitFor(() => reqs('HW-DCI'), (r) => r.length >= 1, 20000))[0];
ok('9-9 DCI 4K: 요청 ratio DCI · 4K · mp4 · 경고 없음', q99?.parameters?.ratio === 'DCI' && q99.parameters.resolution === '4K' && q99.parameters.output_format === 'mp4' && w99.length === 0, { par: q99?.parameters, w99 });
const e99 = (await settle('HW-DCI'))[0];
const us99 = await S(`const pr = S.getState().projects.find(x => x.id === ${JSON.stringify(pid)}); return pr.messages.find(x => x.role === 'system' && (x.promptText || '').includes('HW-DCI'))?.usedSettings?.ratio || '';`);
ok('9-9 카드 성공 · usedSettings.ratio DCI', e99?.st === 'succeeded' && us99 === 'DCI', { st: e99?.st, err: e99?.err, us99 });
// 9-10 남은 DCI(저장값을 억지로 1080p 와 같이) — 보낼 때 16:9 로 · 그렇다고 알림
await setS({ model: 'happywan-prime', mode: 'text_to_video', resolution: '1080p', duration: 3, ratio: 'DCI' });
const w910 = await send('HW-DCI1080 바람 부는 들판');
const q910 = (await waitFor(() => reqs('HW-DCI1080'), (r) => r.length >= 1, 20000))[0];
ok('9-10 1080p 에 남은 DCI → 16:9 로 나감 · 경고에 DCI', q910?.parameters?.ratio === '16:9' && q910.parameters.resolution === '1080P' && w910.some((m) => /DCI/.test(m) && /16:9/.test(m)), { par: q910?.parameters, w910 });
await settle('HW-DCI1080');
// 9-11 모델을 바꾸면 DCI → 16:9 · 안내에 이유
const r911 = await S(`const x = M.settingsForModel({ ...S.getState().projects.find(p => p.id === ${JSON.stringify(pid)}).settings, model: 'happywan-prime', mode: 'text_to_video', resolution: '4k', ratio: 'DCI' }, 'dreamina-seedance-2-0-260128', { allow4k: true });
  const y = M.settingsForModel({ ...S.getState().projects.find(p => p.id === ${JSON.stringify(pid)}).settings, model: 'happywan-prime', mode: 'text_to_video', resolution: '4k', ratio: 'DCI' }, 'happywan', { allow4k: true });
  return JSON.stringify({ sd: x.settings.ratio, sdWhy: (x.changes.find(c => c.key === 'ratio') || {}).reason || '', std: y.settings.ratio, stdWhy: (y.changes.find(c => c.key === 'ratio') || {}).reason || '' });`).then(JSON.parse);
ok('9-11 DCI 에서 시댄스 · 표준판으로 바꾸면 16:9 · 이유에 DCI', r911.sd === '16:9' && /DCI/.test(r911.sdWhy) && r911.std === '16:9' && /DCI/.test(r911.stdWhy), r911);
// 9-12 에이전트: 1080p DCI · 첫 프레임 DCI · UHD 는 거절, prime 4K 글→영상 DCI 는 받음
const ag912 = await S(`const A = await import('/src/lib/agent-inbox.ts'); const f = (r) => { const x = A.agentSettings(r); return x.error ? 'ERR' : x.next.ratio; };
  return JSON.stringify({ d1080: f({ model: 'happywan-prime', resolution: '1080p', ratio: 'DCI' }), dFirst: f({ model: 'happywan-prime', mode: 'image_to_video_first', resolution: '4k', ratio: 'DCI' }),
    uhd: f({ model: 'happywan-prime', resolution: '4k', ratio: 'UHD' }), sd: f({ model: 'dreamina-seedance-2-0-260128', resolution: '1080p', ratio: 'DCI' }), good: f({ model: 'happywan-prime', mode: 'text_to_video', resolution: '4k', ratio: 'DCI' }) });`).then(JSON.parse);
ok('9-12 에이전트: 1080p DCI · 첫 프레임 DCI · UHD · 시댄스 DCI 는 거절, prime 4K 글→영상 DCI 는 받음', ag912.d1080 === 'ERR' && ag912.dFirst === 'ERR' && ag912.uhd === 'ERR' && ag912.sd === 'ERR' && ag912.good === 'DCI', ag912);

// ── 8. 화면 오류 0 ──
const er = await main.ev(`JSON.stringify(window.__errs)`).then(JSON.parse);
ok('8 시험 내내 화면의 잡히지 않은 오류 0', er.length === 0, er);

await done();
