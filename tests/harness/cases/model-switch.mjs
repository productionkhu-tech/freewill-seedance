// 모델 바꾸기(26.12.18~, c865d34) — 패널 Model 칸을 눌러 바꿔도 레퍼런스가 남는다(refFit) · 설정 정리(settingsForModel) · 안내(바뀐 것 · 뺀 것 · 까닭) ·
// 리뷰 고침(12/18) 반영: 오디오만 · 합계 길이 넘침은 빼지 않고 빨간 줄 · 끝 프레임 하나는 last_frame 그대로 · 다른 설정/레퍼런스 손대면 안내 닫힘 · 같은 모델 다시 누름은 무시.
// 되돌리기(설정 · 레퍼런스 · 알약) · 닫힘(확인 · 다음 바꾸기 · 보내기 · 초기화) · 모양 재기(ensureAssetMeta) · HDR 지우기 · 보낼 때 다시 검사 · Kling 출시 예정 그대로.
// 시험 앱 · 가짜 BytePlus / 알리바바 / MiniMax / R2. 과금 없음. 모델은 실제 화면 클릭으로 바꾼다.
import P from '../lib/ports.mjs';
import path from 'node:path'; import fs from 'node:fs'; import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { connect } from '../lib/cdp.mjs';
import { ok, done } from '../lib/t.mjs';
import { FIX } from '../lib/fixtures.mjs';
import { REPO } from '../lib/app.mjs';
const API = P.API, FAKE = P.FAKE, HOOK = P.HOOK;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const R = (f) => path.join(FIX, f);
const J = JSON.stringify;

// ── 픽스처: 오디오 셋(길이가 달라 내용도 다름) · 20초 클립(MiniMax 클립 한도 15초를 넘김) ──
function wav(file, sec) {
  const sr = 16000, n = Math.round(sr * sec), b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVE', 8); b.write('fmt ', 12); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22); b.writeUInt32LE(sr, 24); b.writeUInt32LE(sr * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40);
  fs.writeFileSync(file, b);
}
wav(R('ms-au1.wav'), 3); wav(R('ms-au2.wav'), 2.5); wav(R('ms-au3.wav'), 3.5);
const FFB = path.join(REPO, 'node_modules', '@ffmpeg-installer', 'win32-x64', 'ffmpeg.exe');
const FF = fs.existsSync(FFB) ? FFB : 'ffmpeg';
const LONG = R('ms-long20.mp4');
if (!fs.existsSync(LONG)) execFileSync(FF, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=864x496:r=24:d=20', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', LONG]);
// 12초 둘(그림이 달라 cacheId 다름) — 하나씩은 되고 합이 넘치는 것
for (const [n, src] of [['ms-v12a.mp4', 'testsrc2'], ['ms-v12b.mp4', 'testsrc']]) if (!fs.existsSync(R(n))) execFileSync(FF, ['-v', 'error', '-y', '-f', 'lavfi', '-i', `${src}=s=864x496:r=24:d=12`, '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', R(n)]);

const S25 = 'dreamina-seedance-2-5-260628', S20 = 'dreamina-seedance-2-0-260128', HW = 'happywan', HWP = 'happywan-prime', H3 = 'MiniMax-H3', HS = 'MiniMax-H3-Highspeed', OMNI = 'gemini-omni-1.2-flash', K3 = 'kling-3.0', KO = 'kling-3.0-omni';

// ── 띄우기(다른 시험과 같음) ──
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
const post = async (p, b) => { const r = await fetch(API + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: J(b) }); return { st: r.status, j: await r.json().catch(() => null) }; };
const cmd = (command, args) => post('/api/agent/commands', { manual, command, args, wait: 30 }).then((r) => r.j);
const getJ = async (p) => (await (await fetch(FAKE + p)).json());
const waitFor = async (fn, pred, ms = 60000, step = 500) => { let v; for (let t = 0; t < ms; t += step) { v = await fn(); if (pred(v)) return v; await sleep(step); } return v; };
const cacheOf = async (f, name) => (await (await fetch(API + '/api/cache', { method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'x-filename': encodeURIComponent(name) }, body: fs.readFileSync(f) })).json()).cacheId;
const md5of = (f) => crypto.createHash('md5').update(fs.readFileSync(f)).digest('hex').slice(0, 8);
const keyOf = (u) => decodeURIComponent(String(u)).split('?')[0].split('/').pop();
// 키 순서와 상관없이 같은지
const canon = (x) => J(x, (k, v) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.keys(v).sort().map((q) => [q, v[q]])) : v));

const on = await waitFor(() => S(`const st = S.getState(); return st.happywanOn === true && st.minimaxOn === true;`), (v) => v === true, 45000);
ok('0 HappyWan · MiniMax 켜짐(팀 키)', on === true, on);
const pid = (await cmd('project.create', { name: 'MS ' + Date.now() % 100000, open: true }))?.result?.id;
ok('0 프로젝트', !!pid);
await S(`S.getState().setCurrentProjectId(${J(pid)}); return 1;`);
await waitFor(() => main.ev(`!!document.querySelector('[data-model-select]') && !!document.querySelector('[contenteditable="true"]')`), (v) => v, 30000);

// ── 도구 ──
// 설정은 통째로 — 남은 칸(형식 · HDR · 초안 · Omni 작업)은 비운다
const setS = (o) => S(`S.getState().updateProjectSettings(${J(pid)}, Object.assign({ output_format: undefined, dynamic_range: undefined, draft: undefined, omniTask: undefined, ratio: '16:9', resolution: '720p', duration: 5, output_count: 1, generate_audio: true, return_last_frame: false }, ${J(o)})); return 1;`);
const add = (type, role, cacheId, name) => S(`S.getState().addAsset(${J(pid)}, { type: ${J(type)}, url: '', role: ${J(role)}, file_name: ${J(name)}, cacheId: ${J(cacheId)}, thumbnailUrl: 'data:image/png;base64,iVBORw0KGgo=' }); return 1;`);
const panelClear = () => S(`S.getState().replaceAllAssets(${J(pid)}, []); return 1;`);
const proj = () => S(`const p = S.getState().projects.find(x => x.id === ${J(pid)}); return JSON.stringify({ s: p.settings, a: p.assets, n: p.messages.length });`).then(JSON.parse);
const patchAsset = (id, upd) => S(`S.getState().replaceAsset(${J(pid)}, ${J(id)}, ${J(upd)}); return 1;`);
// 모델 칸을 열고 그 줄을 누른다(화면 클릭)
const pick = (id) => main.ev(`(async () => { const w = (ms) => new Promise(r => setTimeout(r, ms)); if (document.querySelector('[data-model-option]')) { document.querySelector('.fixed.inset-0.z-40')?.click(); await w(350); }
  const b = document.querySelector('[data-model-select]'); if (!b) return 'no-select'; b.click(); await w(350);
  const o = document.querySelector('[data-model-option="${id}"]'); if (!o) { document.querySelector('.fixed.inset-0.z-40')?.click(); await w(300); return 'no-option'; }
  const soon = o.hasAttribute('data-model-soon'); o.click(); await w(350); if (document.querySelector('[data-model-option]')) { document.querySelector('.fixed.inset-0.z-40')?.click(); await w(300); } return soon ? 'soon' : 'ok'; })()`);
const note = () => main.ev(`JSON.stringify((() => { const n = document.querySelector('[data-model-switch-note]'); return n ? { title: (n.querySelector('p') || {}).textContent || '', lines: [...n.querySelectorAll('[data-model-switch-line]')].map(e => e.textContent), blockers: [...n.querySelectorAll('[data-model-switch-blocker]')].map(e => e.textContent), undo: !!n.querySelector('[data-model-switch-undo]'), ok: !!n.querySelector('[data-model-switch-dismiss]') } : null; })())`).then(JSON.parse);
const press = async (sel) => { const r = await main.ev(`(() => { const b = document.querySelector(${J(sel)}); if (!b) return false; b.click(); return true; })()`); await sleep(450); return r; };
const composer = () => main.ev(`JSON.stringify((() => { const ed = document.querySelector('[contenteditable="true"]'); return { html: ed.innerHTML, pills: [...ed.querySelectorAll('.mention-pill')].map(p => p.getAttribute('data-asset-id')) }; })())`).then(JSON.parse);
const setComposer = (html) => main.ev(`(() => { const ed = document.querySelector('[contenteditable="true"]'); ed.innerHTML = ${J(html)}; return ed.innerHTML; })()`);
const pill = (id, name) => `<span contenteditable="false" class="mention-pill" data-name="${name}" data-asset-id="${id}"><span style="font-weight:500;">[${name}]</span></span>&nbsp;`;
// 이름표(label)가 붙은 칸(CustomSelect)을 열고 그 값을 누른다 — 해상도 · Generation Mode
const pickSel = (field, label) => main.ev(`(async () => { const w = (ms) => new Promise(r => setTimeout(r, ms)); const lab = [...document.querySelectorAll('label')].find(l => l.textContent.trim() === ${J(field)}); if (!lab) return 'no-label';
  const box = lab.parentElement; box.querySelector('button').click(); await w(350);
  const opt = [...box.querySelectorAll('button')].slice(1).find(b => b.textContent.trim().toLowerCase() === ${J(label.toLowerCase())});
  if (!opt) { const all = [...box.querySelectorAll('button')].map(b => b.textContent.trim()).join('|'); document.querySelector('.fixed.inset-0.z-40')?.click(); await w(300); return 'no-option:' + all; }
  opt.click(); await w(350); return 'ok'; })()`);
const pickRes = (label) => pickSel('Resolution', label);
let lastWarn = [];
const send = (text) => S(`const w = []; const pr = S.getState().projects.find(x => x.id === ${J(pid)}); await R.sendRequest({ projectId: pr.id, promptHtml: ${J(text)}, settings: pr.settings, assets: pr.assets }, { warn: (m) => w.push(m) }); return JSON.stringify(w);`).then(JSON.parse)
  .then((w) => { lastWarn = w; return w; });
const cards = (tag) => S(`const pr = S.getState().projects.find(x => x.id === ${J(pid)}); return JSON.stringify(pr.messages.filter(m => m.role === 'system' && (m.promptText || '').includes(${J(tag)})).map(m => ({ id: m.id, st: m.status, task: m.taskId || '', err: (m.error || '').slice(0, 200) })));`).then(JSON.parse);
const counts = async () => ({ bp: (await getJ('/__seen')).length, hw: (await getJ('/__hw')).seen.length, mm: (await getJ('/__mm')).seen.length, puts: (await getJ('/__puts')).length, msgs: (await proj()).n });
const metaOk = (a) => a.sizeBytes > 0 && !!a.mime && (a.type === 'audio_url' || (a.width > 0 && a.height > 0)) && (a.type === 'image_url' || a.durationSec > 0);
const waitMeta = () => waitFor(() => proj(), (x) => x.a.length > 0 && x.a.every(metaOk), 40000, 500);
const idsOf = (a) => a.map((x) => x.id);
const byName = (st, n) => st.a.find((x) => x.file_name === n);
const lineHas = (n, re) => !!n && n.lines.some((l) => re.test(l));

// 캐시에 올린다(같은 바이트 = 같은 cacheId)
const C = {};
for (const [k, f, n] of [['A', 'A.png', 'ms_a.png'], ['B', 'B.png', 'ms_b.png'], ['C', 'C.png', 'ms_c.png'], ['I4', 'frame-raw-first.png', 'ms_i4.png'], ['I5', 'frame-raw-last.png', 'ms_i5.png'],
  ['I6', 'frame-T1-first.png', 'ms_i6.png'], ['I7', 'frame-T1-last.png', 'ms_i7.png'], ['I8', 'frame-T2-first.png', 'ms_i8.png'], ['I9', 'frame-T2-last.png', 'ms_i9.png'], ['I10', 'frame-T4-first.png', 'ms_i10.png'],
  ['V1', 'asset-video.mp4', 'ms_v1.mp4'], ['V3', 'frame-raw.mp4', 'ms_v3.mp4'], ['V4', 'frame-T1.mp4', 'ms_v4.mp4'], ['V20', 'ms-long20.mp4', 'ms_long20.mp4'], ['V12a', 'ms-v12a.mp4', 'ms_v12a.mp4'], ['V12b', 'ms-v12b.mp4', 'ms_v12b.mp4'],
  ['Au1', 'ms-au1.wav', 'ms_au1.wav'], ['Au2', 'ms-au2.wav', 'ms_au2.wav'], ['Au3', 'ms-au3.wav', 'ms_au3.wav']]) C[k] = { id: await cacheOf(R(f), n), file: R(f), name: n };
const addC = (k, role) => add(/\.png$/.test(C[k].name) ? 'image_url' : /\.mp4$/.test(C[k].name) ? 'video_url' : 'audio_url', role, C[k].id, C[k].name);

// ── 1. 시댄스 2.5 레퍼런스(사진 3 · 영상 1 · 오디오 1) → HappyWan: 다 남음 · 같은 id · 같은 순서 ──
await panelClear(); await setComposer('');
await setS({ model: S25, mode: 'multimodal_reference', resolution: '4k', duration: 30 });
for (const k of ['A', 'B', 'C']) await addC(k, 'reference_image');
await addC('V1', 'reference_video'); await addC('Au1', 'reference_audio');
const m0 = await waitMeta();
{
  const a = byName(m0, 'ms_a.png'), v = byName(m0, 'ms_v1.mp4'), au = byName(m0, 'ms_au1.wav');
  ok('0 ensureAssetMeta: 사진 2816×1584 · 용량 = 파일 · image/png / 영상 864×496 · 약 4초 · video/mp4 / 오디오 약 3초 · audio/*',
    a?.width === 2816 && a.height === 1584 && a.sizeBytes === fs.statSync(C.A.file).size && a.mime === 'image/png'
    && v?.width === 864 && v.height === 496 && Math.abs(v.durationSec - 4) < 0.3 && v.mime === 'video/mp4' && v.sizeBytes === fs.statSync(C.V1.file).size
    && Math.abs(au?.durationSec - 3) < 0.3 && /^audio\//.test(au.mime || '') && au.sizeBytes === fs.statSync(C.Au1.file).size,
    m0.a.map(({ file_name, width, height, sizeBytes, mime, durationSec }) => ({ file_name, width, height, sizeBytes, mime, durationSec })));
}
const r1 = await pick(HW);
const s1 = await proj(), n1 = await note();
ok('1 Seedance 2.5 → HappyWan(클릭): 모델 바뀜 · 레퍼런스 5개 다 남음 · id · 순서 · 주소(cacheId) 그대로', r1 === 'ok' && s1.s.model === HW && J(idsOf(s1.a)) === J(idsOf(m0.a)) && J(s1.a.map((x) => x.cacheId)) === J(m0.a.map((x) => x.cacheId)) && J(s1.a.map((x) => x.url)) === J(m0.a.map((x) => x.url)),
  { r1, model: s1.s.model, ids: idsOf(s1.a).length });
ok('1 역할은 새 모드(레퍼런스)에 맞음: reference_image ×3 · reference_video · reference_audio', J(s1.a.map((x) => x.role)) === J(['reference_image', 'reference_image', 'reference_image', 'reference_video', 'reference_audio']), s1.a.map((x) => x.role));
ok('1 설정 정리: 해상도 4k → 1080p · 길이 30 · 모드 그대로', s1.s.resolution === '1080p' && s1.s.duration === 30 && s1.s.mode === 'multimodal_reference', s1.s);
ok('1 안내 보임: 해상도 줄(까닭) · 뺀 레퍼런스 없음 · 막힘 없음 · 되돌리기 · 확인 버튼', !!n1 && lineHas(n1, /해상도 4K → 1080p — HappyWan 해상도는 480p · 720p · 1080p/) && !n1.lines.some((l) => /뺌/.test(l)) && n1.blockers.length === 0 && n1.undo && n1.ok, n1);

// ── 2 · 3. HappyWan(사진 10 · 영상 2 — 하나는 20초) → MiniMax H3: 넘친 마지막 사진 · 너무 긴 클립만 빠짐 ──
for (const k of ['I4', 'I5', 'I6', 'I7', 'I8', 'I9', 'I10']) await addC(k, 'reference_image');
await addC('V20', 'reference_video');
const m2 = await waitMeta();
const id = (st, k) => byName(st, C[k].name)?.id;
ok('3 20초 클립 길이를 잼(약 20초)', Math.abs(byName(m2, 'ms_long20.mp4')?.durationSec - 20) < 0.3, byName(m2, 'ms_long20.mp4')?.durationSec);
// 작성 칸 알약: [Image 1](남음) · [Image 10] · [Video 2](빠질 것)
const html0 = await setComposer(`MS 알약 ${pill(id(m2, 'A'), 'Image 1')}와 ${pill(id(m2, 'I10'), 'Image 10')}와 ${pill(id(m2, 'V20'), 'Video 2')}`);
const r2 = await pick(H3);
const s2 = await proj(), n2 = await note(), c2 = await composer();
const want2 = idsOf(m2.a).filter((x) => x !== id(m2, 'I10') && x !== id(m2, 'V20'));
ok('2 HappyWan → MiniMax H3(클릭): 사진 10번째(마지막) · 20초 클립만 빠짐 · 나머지는 id · 순서 그대로', r2 === 'ok' && s2.s.model === H3 && J(idsOf(s2.a)) === J(want2),
  { r2, got: s2.a.map((x) => x.file_name) });
ok('2 안내: 사진 뺌(이미지 최대 9개) · 클립 뺌(20초 — 최대 15초) · 해상도 1080p → 768p · 길이 30초 → 15초', !!n2 && lineHas(n2, /'ms_i10' 뺌 — 이미지 레퍼런스 최대 9개\(MiniMax H3\)/)
  && lineHas(n2, /'ms_long20' 뺌 — 클립 20(\.\d)?초 — 최대 15초\(MiniMax H3\)/) && lineHas(n2, /해상도 1080p → 768p/) && lineHas(n2, /길이 30초 → 15초 — MiniMax H3 는 4~15초/) && n2.blockers.length === 0, n2);
ok('2 설정: 768p · 15초 · 레퍼런스 모드', s2.s.resolution === '768p' && s2.s.duration === 15 && s2.s.mode === 'multimodal_reference', s2.s);
ok('2 작성 칸: 뺀 레퍼런스의 알약([Image 10] · [Video 2])은 지워지고 [Image 1] 은 남음', J(c2.pills) === J([id(m2, 'A')]), c2.pills);

// ── 5. 되돌리기 — 모델 · 설정 · 레퍼런스(id · 역할 · 순서 · 주소) 그대로, 작성 칸을 안 고쳤으면 알약도 ──
await press('[data-model-switch-undo]');
const s5 = await proj(), n5 = await note(), c5 = await composer();
ok('5 되돌리기: 안내 닫힘 · 설정 통째(HappyWan · 1080p · 30초 · 16:9 · 레퍼런스 모드) 그대로', n5 === null && canon(s5.s) === canon(m2.s) && s5.s.model === HW && s5.s.duration === 30 && s5.s.resolution === '1080p' && s5.s.ratio === '16:9' && s5.s.mode === 'multimodal_reference',
  { n5, s: s5.s, want: m2.s });
ok('5 되돌리기: 레퍼런스 목록이 바꾸기 전과 똑같음(id · 역할 · 순서 · 주소 · 모양)', canon(s5.a) === canon(m2.a), { got: s5.a.map((x) => [x.file_name, x.role]), want: m2.a.map((x) => [x.file_name, x.role]) });
ok('5 되돌리기: 작성 칸을 안 고쳤으므로 알약이 돌아옴([Image 1] · [Image 10] · [Video 2])', c5.html === html0 && J(c5.pills) === J([id(m2, 'A'), id(m2, 'I10'), id(m2, 'V20')]), { pills: c5.pills, same: c5.html === html0 });
// 5-2 바꾼 뒤 작성 칸을 고치면 알약은 안 돌린다(레퍼런스만)
await pick(H3);
const edited = await main.ev(`(() => { const ed = document.querySelector('[contenteditable="true"]'); ed.appendChild(document.createTextNode(' 고침')); return ed.innerHTML; })()`);
await press('[data-model-switch-undo]');
const s52 = await proj(), c52 = await composer();
ok('5-2 바꾼 뒤 작성 칸을 고쳤으면: 레퍼런스는 되돌아오고 작성 칸은 고친 그대로(빠진 알약 안 살림)', canon(s52.a) === canon(m2.a) && s52.s.model === HW && c52.html === edited && J(c52.pills) === J([id(m2, 'A')]),
  { model: s52.s.model, pills: c52.pills, same: c52.html === edited });
await setComposer('');

// ── 1-2. 합계 한도(12) — 넘치면 뒤에서부터 뺀다 ──
await addC('V3', 'reference_video'); await addC('V4', 'reference_video'); await addC('Au2', 'reference_audio'); await addC('Au3', 'reference_audio');
const m6 = await waitMeta();
await pick(H3);
const s6 = await proj(), n6 = await note();
const drop6 = ['I10', 'V20', 'V4', 'Au2', 'Au3'].map((k) => id(m6, k));
ok('1-2 MiniMax 합계 12: 남은 것 12개(사진 9 · 영상 2 · 오디오 1) · 빠진 것은 [사진 10 · 20초 클립 · 뒤의 영상 · 뒤의 오디오 둘] · 순서 그대로', s6.a.length === 12 && J(idsOf(s6.a)) === J(idsOf(m6.a).filter((x) => !drop6.includes(x)))
  && s6.a.filter((x) => x.type === 'image_url').length === 9 && s6.a.filter((x) => x.type === 'video_url').length === 2 && s6.a.filter((x) => x.type === 'audio_url').length === 1, s6.a.map((x) => x.file_name));
ok('1-2 안내: 뒤의 셋은 "레퍼런스 합계 최대 12개"', !!n6 && ['ms_v4', 'ms_au2', 'ms_au3'].every((f) => lineHas(n6, new RegExp(`'${f}' 뺌 — 레퍼런스 합계 최대 12개\\(MiniMax H3\\)`))) && lineHas(n6, /'ms_i10' 뺌/) && lineHas(n6, /'ms_long20' 뺌/), n6 && n6.lines);

// ── 9. 보낼 때 다시 검사 — 맞지 않는 값을 스토어에 억지로 넣으면 안 나감(요청 0 · R2 0 · 카드 0) ──
const c9a = await counts();
const v1 = byName(s6, 'ms_v1.mp4'), i4 = byName(s6, 'ms_i4.png'), v3 = byName(s6, 'ms_v3.mp4');
await patchAsset(v1.id, { durationSec: 16 });
const w9a = await send('MS-BLK1 클립이 한도를 넘음');
await patchAsset(v1.id, { durationSec: v1.durationSec });
await patchAsset(i4.id, { width: 7000 });
const w9b = await send('MS-BLK2 사진 변이 한도를 넘음');
await patchAsset(i4.id, { width: i4.width });
await patchAsset(v3.id, { durationSec: 1.5 });
const w9c = await send('MS-BLK3 클립이 너무 짧음');
await patchAsset(v3.id, { durationSec: v3.durationSec });
await sleep(3000);
const c9b = await counts();
ok('9 길이 넘침(영상 16초 → 합계 20초) → 보내지 않고 까닭(합산 길이 · 최대 15초)', w9a.some((m) => /비디오 합산 길이 초과: 20\.\d초 \(모든 비디오 합산 최대 15초\)/.test(m)), w9a);
ok('9 사진 7000px(MiniMax 5760 넘음 — refFit 만 잡음) → "맞지 않는 레퍼런스" · 파일 이름 · 까닭', w9b.some((m) => /이 모델에 맞지 않는 레퍼런스가 있어 보내지 않았습니다/.test(m) && /ms_i4\.png — 사진 7000×\d+ — 변 최대 5760px\(MiniMax H3\)/.test(m)), w9b);
ok('9 클립 1.5초(최소 2초 — refFit 만 잡음) → 까닭', w9c.some((m) => /ms_v3\.mp4 — 클립 1\.5초 — 최소 2초\(MiniMax H3\)/.test(m)), w9c);
ok('9 막힌 셋: 가짜 BytePlus · 알리바바 · MiniMax 만들기 0 · R2 올리기 0 · 카드 0', J(c9a) === J(c9b), { before: c9a, after: c9b });

// ── 8. 바꾼 뒤 보내기(MiniMax) — 남은 레퍼런스만 · 맞는 역할로 나감 · 안내 닫힘 ──
const s8 = await proj();
ok('8 억지로 넣은 값은 원래대로', canon(s8.a) === canon(s6.a), s8.a.filter((x, i) => canon(x) !== canon(s6.a[i])).map((x) => x.file_name));
// 안내가 떠 있는 채로 보내려고 H3 → HappyWan → H3(해상도 줄이 생김)
await pick(HW); await pick(H3);
const n8 = await note(), s8b = await proj();
ok('8 (앞) H3 → HappyWan → H3: 레퍼런스 12개 그대로 · 안내 떠 있음', s8b.s.model === H3 && canon(s8b.a.map((x) => x.id)) === canon(s6.a.map((x) => x.id)) && !!n8, { n8, n: s8b.a.length });
const w8 = await send('MS-MMREF 사람들이 거리를 걷는다');
const q8 = (await waitFor(() => getJ('/__mm'), (m) => m.seen.some((x) => J(x).includes('MS-MMREF')), 30000)).seen.find((x) => J(x).includes('MS-MMREF'));
const med8 = (q8?.content || []).filter((x) => x.type !== 'text');
const md5s = (type) => med8.filter((x) => x.type === type).map((x) => keyOf(x[type].url));
const has = (keys, k) => keys.some((x) => x.includes(md5of(C[k].file)));
ok('8 MiniMax 요청: 칸은 model · content · resolution · duration · ratio · generate_audio · H3 · 768P · 15초', q8 && Object.keys(q8).sort().join() === 'content,duration,generate_audio,model,ratio,resolution' && q8.model === H3 && q8.resolution === '768P' && q8.duration === 15, { q8: q8 && { ...q8, content: q8.content.length }, w8 });
ok('8 역할: reference_image ×9 · reference_video ×2 · reference_audio ×1 · 종류와 역할이 맞음 · 모두 http', med8.length === 12 && med8.filter((x) => x.role === 'reference_image').length === 9 && med8.filter((x) => x.role === 'reference_video').length === 2
  && med8.filter((x) => x.role === 'reference_audio').length === 1 && med8.every((x) => ({ image_url: 'reference_image', video_url: 'reference_video', audio_url: 'reference_audio' })[x.type] === x.role) && med8.every((x) => /^https?:/.test(x[x.type].url)), med8.map((x) => x.role));
ok('8 실제로 나간 파일 = 남은 것(사진 A·B·C·4~9 · 영상 1·3 · 오디오 1) · 뺀 것(사진 10 · 20초 · 영상 4 · 오디오 2·3)은 안 나감',
  ['A', 'B', 'C', 'I4', 'I5', 'I6', 'I7', 'I8', 'I9'].every((k) => has(md5s('image_url'), k)) && !has(md5s('image_url'), 'I10') && has(md5s('video_url'), 'V1') && has(md5s('video_url'), 'V3')
  && !has(md5s('video_url'), 'V20') && !has(md5s('video_url'), 'V4') && has(md5s('audio_url'), 'Au1') && !has(md5s('audio_url'), 'Au2') && !has(md5s('audio_url'), 'Au3'), { img: md5s('image_url'), vid: md5s('video_url'), aud: md5s('audio_url') });
const k8 = await waitFor(() => cards('MS-MMREF'), (c) => c[0]?.task || c[0]?.st === 'failed', 30000);
ok('8 가짜 MiniMax 가 받아들임(작업 번호 · 실패 아님)', /^\d+$/.test(k8[0]?.task || '') && k8[0].st !== 'failed', k8);
ok('8 보내면 안내가 닫힘', await waitFor(() => note(), (n) => n === null, 8000) === null);

// ── 2. 오디오만 — HappyWan · MiniMax 는 오디오만으로 못 만든다 → 빼지 않고 남긴 채 빨간 줄(막힘) · 보내기는 막힘 ──
// (리뷰 고침 반영: 예전엔 오디오를 뺐다)
const AUDIO_ONLY = /이미지나 영상/;
await panelClear();
await setS({ model: S25, mode: 'multimodal_reference', resolution: '720p', duration: 5 });
await addC('Au1', 'reference_audio');
const mb1 = await waitMeta();
await pick(HW);
const sb1 = await proj(), nb1 = await note();
ok('2-1 Seedance 2.5(오디오만) → HappyWan: 오디오 남음(같은 id) · 뺌 줄 없음 · 빨간 줄 "이미지나 영상을 함께"', sb1.s.model === HW && J(idsOf(sb1.a)) === J(idsOf(mb1.a)) && !!nb1 && !nb1.lines.some((l) => /뺌/.test(l)) && nb1.blockers.some((b) => AUDIO_ONLY.test(b)),
  { a: sb1.a.map((x) => x.file_name), nb1 });
// 빈 칸이면 글만으로 나가 버린다 — 오디오가 남았을 때만 보내 본다
if (sb1.a.length) {
  const cb1 = await counts();
  const wb1 = await send('MS-AUONLY 오디오만');
  await sleep(1500);
  const cb2 = await counts();
  ok('2-1 그대로 보내면 막힘(까닭 · 만들기 0 · 카드 0)', wb1.length > 0 && wb1.some((m) => /오디오만|이미지나 영상/.test(m)) && cb2.hw === cb1.hw && cb2.msgs === cb1.msgs, { wb1, cb1, cb2 });
} else ok('2-1 그대로 보내면 막힘(오디오가 빠져 시험 못 함)', false, { a: sb1.a.length });
// ── 6. 확인 → 닫힘 · 바뀐 것 없는 바꾸기 → 안내 없음 ──
await press('[data-model-switch-dismiss]');
ok('6 확인을 누르면 안내 닫힘', (await note()) === null);
await panelClear();
const r6 = await pick(HWP);
ok('6 바뀐 것이 없는 바꾸기(HappyWan → Prime, 레퍼런스 없음) → 안내 없음', r6 === 'ok' && (await proj()).s.model === HWP && (await note()) === null, { r6 });
await setS({ model: S25, mode: 'multimodal_reference', resolution: '720p', duration: 5 });
await addC('Au1', 'reference_audio');
const mb2 = await waitMeta();
await pick(H3);
const sb2 = await proj(), nb2 = await note();
ok('2-2 Seedance 2.5(오디오만) → MiniMax H3: 오디오 남음 · 빨간 줄', sb2.s.model === H3 && J(idsOf(sb2.a)) === J(idsOf(mb2.a)) && !!nb2 && !nb2.lines.some((l) => /뺌/.test(l)) && nb2.blockers.some((b) => AUDIO_ONLY.test(b)), { a: sb2.a.length, nb2 });
// 6-4 안내가 뜬 뒤 레퍼런스를 넣으면 저절로 닫힘
await addC('A', 'reference_image');
await sleep(400);
ok('6-4 바꾼 뒤 레퍼런스를 넣으면 안내가 저절로 닫힘', (await note()) === null);
// 6-5 다음 바꾸기에 닫힘 — HappyWan 1080p → H3(해상도 줄) → Highspeed(바뀐 것 없음)
await panelClear();
await setS({ model: HW, mode: 'text_to_video', resolution: '1080p', duration: 5 });
await sleep(300);
await pick(H3);
const n65 = await note();
await pick(HS);
ok('6-5 안내가 떠 있는 채 바뀐 것 없는 바꾸기(H3 → Highspeed) → 안내 닫힘', !!n65 && (await proj()).s.model === HS && (await note()) === null, { n65 });
// 6-8 이미 고른 모델을 다시 눌러도 아무 일 없음 — 안내 · 되돌리기 그대로(되돌리면 HappyWan 1080p)
await setS({ model: HW, mode: 'text_to_video', resolution: '1080p', duration: 5 });
await sleep(300);
await pick(H3);
const n68 = await note(), s68 = await proj();
const r68 = await pick(H3);
const n68b = await note(), s68b = await proj();
const u68 = await press('[data-model-switch-undo]');
const s68c = await proj();
ok('6-8 이미 고른 H3 을 다시 누름 → 안내 그대로 · 설정 안 바뀜 · 되돌리기 되어 HappyWan 1080p', !!n68 && r68 === 'ok' && J(n68b) === J(n68) && canon(s68b.s) === canon(s68.s) && u68 && s68c.s.model === HW && s68c.s.resolution === '1080p',
  { n68, n68b, u68, back: [s68c.s.model, s68c.s.resolution] });
// 6-6 바꾼 뒤 모드를 바꾸면(화면 Generation Mode 칸) 저절로 닫힘
await setS({ model: HW, mode: 'text_to_video', resolution: '1080p', duration: 5 });
await sleep(300);
await pick(H3);
const n66 = await note();
const rm66 = await pickSel('Generation Mode', 'Image to Video (First Frame)');
ok('6-6 바꾼 뒤 모드를 바꾸면 안내가 저절로 닫힘', !!n66 && rm66 === 'ok' && (await proj()).s.mode === 'image_to_video_first' && (await note()) === null, { n66, rm66 });
// 6-3 바꾼 뒤 레퍼런스를 빼면 저절로 닫힘 · 되돌리기 없음
await panelClear();
await setS({ model: HW, mode: 'multimodal_reference', resolution: '1080p', duration: 5 });
await addC('A', 'reference_image'); await addC('B', 'reference_image');
const m63 = await waitMeta();
await pick(H3);
const n63 = await note();
await S(`S.getState().removeAsset(${J(pid)}, ${J(byName(m63, 'ms_b.png').id)}); return 1;`);
await sleep(400);
const n63b = await note(), undo63 = await press('[data-model-switch-undo]');
ok('6-3 바꾼 뒤 레퍼런스를 빼면 안내가 저절로 닫힘 · 되돌리기 없음(H3 그대로)', !!n63 && n63b === null && undo63 === false && (await proj()).s.model === H3, { n63, n63b, undo63 });

// ── 3-2. 영상 합계 길이 한도(MiniMax 15초) — 12초 × 2: 클립 하나씩은 되고 합이 넘침 → 뒤의 클립을 뺌(까닭 · 개수 넘침과 같은 규칙) ──
// (리뷰 고침 목록에 없는 규칙 — 지금 동작 그대로 적음. 남기고 빨간 줄로 바뀌면 이 둘을 고친다.)
await panelClear();
await setS({ model: S25, mode: 'multimodal_reference', resolution: '720p', duration: 5 });
await addC('A', 'reference_image'); await addC('V12a', 'reference_video'); await addC('V12b', 'reference_video');
const m32 = await waitMeta();
await pick(H3);
const s32 = await proj(), n32 = await note();
ok('3-2 Seedance 2.5(12초 영상 둘 · 합 24초) → MiniMax H3: 사진 · 앞 클립 남음 · 뒤 클립 뺌 "영상 합계 24초 — 최대 15초"', s32.s.model === H3 && J(idsOf(s32.a)) === J(idsOf(m32.a).filter((x) => x !== byName(m32, 'ms_v12b.mp4').id))
  && lineHas(n32, /'ms_v12b' 뺌 — 영상 합계 24(\.\d)?초 — 최대 15초\(MiniMax H3\)/) && n32.blockers.length === 0, { a: s32.a.map((x) => [x.file_name, x.durationSec]), n32 });

// ── 3-3. 결과 길이에 따른 참조 영상 수(Omni 1.2: 10초 넘으면 1개) — 15초 · 영상 3 → Omni: 빼지 않고 빨간 줄(길이를 10초로 · 영상 빼기) · 보내기 막힘 ──
await panelClear();
await setS({ model: S25, mode: 'multimodal_reference', resolution: '720p', duration: 15 });
await addC('A', 'reference_image'); await addC('V1', 'reference_video'); await addC('V3', 'reference_video'); await addC('V4', 'reference_video');
const m33 = await waitMeta();
await pick(OMNI);
const s33 = await proj(), n33 = await note();
ok('3-3 Seedance 2.5(15초 · 사진 1 · 영상 3) → Omni 1.2: Reference to Video · 15초 · 넷 다 남음(같은 id) · 뺌 줄 없음 · 빨간 줄(10초로 줄이거나 영상 빼기)', s33.s.model === OMNI && s33.s.omniTask === 'reference_to_video' && s33.s.duration === 15
  && J(idsOf(s33.a)) === J(idsOf(m33.a)) && !!n33 && !n33.lines.some((l) => /뺌/.test(l)) && n33.blockers.some((x) => /15초/.test(x) && /10초/.test(x) && /1개/.test(x)), { task: s33.s.omniTask, dur: s33.s.duration, a: s33.a.map((x) => x.file_name), n33 });
// 보내 본다 — Gemini 로 가는 fetch 는 화면에서 가로챈다(밖으로 안 나감)
if (s33.a.filter((x) => x.type === 'video_url').length === 3) {
  await main.ev(`(() => { if (!window.__msFetch) { window.__msFetch = window.fetch; window.__msGem = []; window.fetch = (u, o) => { const s = String(u && u.url || u); if (/\\/api\\/gemini/.test(s)) { window.__msGem.push(s); return Promise.resolve(new Response('{"error":"blocked by test"}', { status: 500 })); } return window.__msFetch(u, o); }; } window.__msGem = []; return 1; })()`);
  const c33 = await counts();
  const w33 = await send('MS-OMNI3 영상 셋 15초');
  await sleep(1500);
  const gem = await main.ev(`JSON.stringify(window.__msGem)`).then(JSON.parse);
  await main.ev(`(() => { if (window.__msFetch) { window.fetch = window.__msFetch; delete window.__msFetch; } return 1; })()`);
  ok('3-3 그대로 보내면 막힘(까닭 · Gemini 요청 0 · R2 0 · 카드 0)', w33.length > 0 && gem.length === 0 && J(await counts()) === J(c33), { w33, gem });
} else ok('3-3 그대로 보내면 막힘(영상이 빠져 시험 못 함)', false, { a: s33.a.length });

// ── 4-4 · 4-5. 프레임 역할 — 끝 프레임 하나만(같은 모드) · Omni 사진 1장 → Seedance ──
await panelClear();
await setS({ model: S20, mode: 'image_to_video_first_last', resolution: '720p', duration: 5 });
await addC('B', 'last_frame');
const m44 = await waitMeta();
await pick(S25);
const s44 = await proj();
ok('4-4 Seedance 2.0 첫+끝(끝 프레임만) → 2.5: 모드 그대로 · 그 사진은 last_frame 그대로', s44.s.model === S25 && s44.s.mode === 'image_to_video_first_last' && J(idsOf(s44.a)) === J(idsOf(m44.a)) && s44.a[0]?.role === 'last_frame',
  { mode: s44.s.mode, a: s44.a.map((x) => [x.file_name, x.role]) });
await panelClear();
await setS({ model: OMNI, mode: 'text_to_video', omniTask: 'image_to_video', resolution: '720p', duration: 8 });
await addC('A', 'first_frame');
const m45 = await waitMeta();
await pick(S25);
const s45 = await proj();
ok('4-5 Omni Image to Video(사진 1장) → Seedance 2.5: 첫 프레임 모드(image_to_video_first) · 같은 id', s45.s.model === S25 && s45.s.mode === 'image_to_video_first' && J(idsOf(s45.a)) === J(idsOf(m45.a)),
  { mode: s45.s.mode, a: s45.a.map((x) => [x.file_name, x.role]) });

// ── 5-3. 모드가 바뀌는 바꾸기 + 되돌리기 — HappyWan 연장 → MiniMax(연장 없음 → 레퍼런스) → 되돌리기 ──
await panelClear();
await setS({ model: HW, mode: 'extend_video', resolution: '720p', duration: 5 });
await addC('V1', 'reference_video');
const m53 = await waitMeta();
await pick(H3);
const s53 = await proj(), n53 = await note();
ok('5-3 HappyWan 연장 → MiniMax: 모드 Multimodal Reference(영상 살림) · 같은 id · reference_video · 안내에 모드 줄', s53.s.mode === 'multimodal_reference' && J(idsOf(s53.a)) === J(idsOf(m53.a)) && s53.a[0]?.role === 'reference_video'
  && lineHas(n53, /모드 Extend Video → Multimodal Reference — MiniMax H3 에는 Extend Video 모드가 없음/), { mode: s53.s.mode, n53 });
await press('[data-model-switch-undo]');
const s532 = await proj();
ok('5-3 되돌리기: HappyWan · 연장 모드 · 설정 · 레퍼런스 그대로', canon(s532.s) === canon(m53.s) && canon(s532.a) === canon(m53.a), { s: s532.s, want: m53.s });

// ── 4. 프레임 — Seedance 첫+끝 → Omni(Image to Video · 둘 다 남음) → Seedance(첫+끝 · 시작/끝 역할) ──
await panelClear();
await setS({ model: S25, mode: 'image_to_video_first_last', resolution: '720p', duration: 5 });
await addC('B', 'last_frame'); await addC('A', 'first_frame');   // 끝을 먼저 넣어도
const m4 = await waitMeta();
const fA = byName(m4, 'ms_a.png').id, fB = byName(m4, 'ms_b.png').id;
const r4 = await pick(OMNI);
const s4 = await proj();
ok('4-1 Seedance 첫+끝 → Gemini Omni(클릭): 작업 image_to_video · 두 장 다 남음(같은 id) · 시작 A / 끝 B', r4 === 'ok' && s4.s.model === OMNI && s4.s.omniTask === 'image_to_video' && J(idsOf(s4.a)) === J(idsOf(m4.a))
  && s4.a.find((x) => x.id === fA)?.role === 'first_frame' && s4.a.find((x) => x.id === fB)?.role === 'last_frame', { r4, task: s4.s.omniTask, a: s4.a.map((x) => [x.file_name, x.role]) });
await pick(S25);
const s42 = await proj();
ok('4-2 Omni → Seedance 2.5: 첫+끝 모드 · 같은 id · first_frame(A) / last_frame(B)', s42.s.model === S25 && s42.s.mode === 'image_to_video_first_last' && J(idsOf(s42.a)) === J(idsOf(m4.a))
  && s42.a.find((x) => x.id === fA)?.role === 'first_frame' && s42.a.find((x) => x.id === fB)?.role === 'last_frame', { mode: s42.s.mode, a: s42.a.map((x) => [x.file_name, x.role]) });
// 4-3 Omni 에 남은 모드가 첫+끝이 아니어도(끝 프레임이 있으면) HappyWan 에서 첫+끝으로 → 보내기
await pick(OMNI);
await S(`S.getState().updateProjectSettings(${J(pid)}, { mode: 'text_to_video' }); return 1;`);
await sleep(300);
await pick(HW);
const s43 = await proj();
ok('4-3 Omni(끝 프레임 있음 · 남은 모드 text) → HappyWan: 첫+끝 모드 · A 시작 · B 끝', s43.s.model === HW && s43.s.mode === 'image_to_video_first_last' && s43.a.find((x) => x.id === fA)?.role === 'first_frame' && s43.a.find((x) => x.id === fB)?.role === 'last_frame',
  { mode: s43.s.mode, a: s43.a.map((x) => [x.file_name, x.role]) });
const w43 = await send('MS-HWFL 하늘이 밝아진다');
const q43 = (await waitFor(() => getJ('/__hw'), (h) => h.seen.some((x) => String(x?.input?.prompt || '').includes('MS-HWFL')), 30000)).seen.find((x) => String(x?.input?.prompt || '').includes('MS-HWFL'));
const hm = q43?.input?.media || [];
ok('8-2 바꾼 뒤 HappyWan 보내기: media [first_frame(A), last_frame(B)] · http · auto · happywan', J(hm.map((x) => x.type)) === J(['first_frame', 'last_frame']) && keyOf(hm[0].url).includes(md5of(C.A.file)) && keyOf(hm[1].url).includes(md5of(C.B.file))
  && hm.every((x) => /^https?:/.test(x.url)) && q43.parameters.reference_task_type === 'auto' && q43.model === HW, { media: hm.map((x) => [x.type, keyOf(x.url)]), par: q43?.parameters, w43 });

// ── 7. HDR — Prime 4K HDR → 1080p 면 지움 · 다시 4K 는 SDR · 다른 모델로 가면 지움 ──
await panelClear();
await setS({ model: HWP, mode: 'text_to_video', resolution: '4k', duration: 5, output_format: 'mp4' });
await waitFor(() => main.ev(`!!document.querySelector('[data-hw-hdr]')`), (v) => v, 10000);
await press('[data-hw-hdr-option="hdr"]');
const e1 = await waitFor(() => proj(), (x) => x.s.dynamic_range === 'hdr', 5000);
ok('7 Prime 4K 에서 HDR 누름 → hdr', e1.s.dynamic_range === 'hdr', e1.s);
const rr2 = await pickRes('1080p');
const e2 = await proj(), box2 = await main.ev(`!!document.querySelector('[data-hw-hdr]')`);
ok('7 해상도 칸에서 1080p → dynamic_range 없어짐 · HDR 칸 숨김', rr2 === 'ok' && e2.s.resolution === '1080p' && !('dynamic_range' in e2.s && e2.s.dynamic_range !== undefined) && box2 === false, { rr2, s: e2.s, box2 });
const rr3 = await pickRes('4k');
const e3 = await proj(), hdr3 = await main.ev(`JSON.stringify({ box: !!document.querySelector('[data-hw-hdr]'), note: !!document.querySelector('[data-hw-hdr-note]') })`).then(JSON.parse);
ok('7 다시 4K → SDR 에서 시작(HDR 이 몰래 안 켜짐) · HDR 칸 보임 · HDR 안내 없음', rr3 === 'ok' && e3.s.resolution === '4k' && e3.s.dynamic_range !== 'hdr' && hdr3.box && !hdr3.note, { rr3, s: e3.s, hdr3 });
await press('[data-hw-hdr-option="hdr"]');
const e4 = await waitFor(() => proj(), (x) => x.s.dynamic_range === 'hdr', 5000);
await pick(S25);
const e5 = await proj(), n7 = await note();
ok('7 Prime 4K HDR → Seedance 2.5(클릭): dynamic_range 없어짐 · 안내 "HDR HDR → SDR"', e4.s.dynamic_range === 'hdr' && e5.s.model === S25 && e5.s.dynamic_range === undefined && lineHas(n7, /HDR HDR → SDR — Seedance 2\.5 에는 HDR 이 없음/), { s: e5.s, n7 });
await press('[data-model-switch-undo]');
const e6 = await proj();
ok('7 되돌리기 → Prime 4K HDR 그대로(바꾸기 전 설정 통째)', canon(e6.s) === canon(e4.s), { got: e6.s, want: e4.s });
await pick(HW);
const e7 = await proj(), n72 = await note();
ok('7 Prime 4K HDR → HappyWan(표준): dynamic_range 없어짐 · 1080p · 안내 "HappyWan 에는 HDR 이 없음"', e7.s.model === HW && e7.s.dynamic_range === undefined && e7.s.resolution === '1080p' && lineHas(n72, /HDR HDR → SDR — HappyWan 에는 HDR 이 없음/), { s: e7.s, n72 });
if (await note()) await press('[data-model-switch-dismiss]');
// 7-4 ~ 7-6 HDR 은 모델 바꾸기 · 해상도 칸 말고도 지워진다 — 초기화 · 해상도를 되돌리는 모드 바꾸기 · 4K 가 아닌 카드 재사용
const hdrOn = async () => {
  await setS({ model: HWP, mode: 'text_to_video', resolution: '4k', duration: 5, output_format: 'mp4' });
  await waitFor(() => main.ev(`!!document.querySelector('[data-hw-hdr]')`), (v) => v, 10000);
  await press('[data-hw-hdr-option="hdr"]');
  return (await waitFor(() => proj(), (x) => x.s.dynamic_range === 'hdr', 5000)).s.dynamic_range === 'hdr';
};
const resetBtn = () => main.ev(`(() => { const b = [...document.querySelectorAll('button')].find(x => x.textContent.trim() === '초기화'); if (!b) return false; b.click(); return true; })()`);
const on74 = await hdrOn();
const rb74 = await resetBtn();
await sleep(500);
const e74 = await proj();
ok('7-4 Prime 4K HDR → 초기화: dynamic_range 없어짐', on74 && rb74 && e74.s.model === HWP && e74.s.resolution !== '4k' && e74.s.dynamic_range === undefined, { on74, rb74, s: e74.s });
const on75 = await hdrOn();
const rm75 = await pickSel('Generation Mode', 'Image to Video (First Frame)');
const e75 = await proj();
ok('7-5 Prime 4K HDR → 모드 바꾸기(해상도가 기본 720p 로): dynamic_range 없어짐', on75 && rm75 === 'ok' && e75.s.mode === 'image_to_video_first' && e75.s.resolution === '720p' && e75.s.dynamic_range === undefined, { on75, rm75, s: e75.s });
// 재사용 — 8-2 의 HappyWan 720p 카드(카드의 ↻)
const reuse = async (tag) => { const c = (await cards(tag))[0]; if (!c) return false; const r = await main.ev(`(() => { const b = document.querySelector('#msg-${c.id} button[title="프롬프트 재사용"]'); if (!b) return false; b.click(); return true; })()`); await sleep(1500); return r; };
// 6-7 재사용하면 안내가 저절로 닫힘
await panelClear();
await setS({ model: HW, mode: 'text_to_video', resolution: '1080p', duration: 5 });
await sleep(300);
await pick(H3);
const n67 = await note();
const ru67 = await reuse('MS-HWFL');
const s67 = await waitFor(() => proj(), (x) => x.s.model === HW, 8000);
ok('6-7 안내가 떠 있을 때 카드 재사용 → 안내 저절로 닫힘(되돌리기 없음)', !!n67 && ru67 && s67.s.model === HW && (await note()) === null, { n67, ru67, model: s67.s.model });
const on76 = await hdrOn();
const ru76 = await reuse('MS-HWFL');
const e76 = await waitFor(() => proj(), (x) => x.s.model === HW, 8000);
ok('7-6 Prime 4K HDR → 4K 가 아닌 카드(HappyWan 720p) 재사용: dynamic_range 없어짐', on76 && ru76 && e76.s.model === HW && e76.s.resolution === '720p' && e76.s.dynamic_range === undefined, { on76, ru76, s: e76.s });
await setComposer('');

// ── 10. Kling — 출시 예정(잠금)으로 보이면 흐린 줄 · 눌러도 안 바뀜 · 안내 없음 ──
// 시험 앱은 게이트웨이 값으로 열려 있다(fakes/app.cjs) — 운영처럼 닫힌 모습을 화면 값으로 만든다. 다시 열지 않는다.
// App.tsx 가 켠 뒤 10초 · 30초에 /api/team 을 다시 물어 klingOpen 을 되돌린다 — 그 뒤(다음은 5분 뒤)에 닫는다(첫 판: 36초 만에 끝나 30초 확인과 겹침 · 켜진 뒤 넉넉히 50초).
for (let i = 0; i < 80 && (await main.ev(`performance.now()`)) < 50000; i++) await sleep(500);
await S(`S.getState().setKlingOpen(false); return 1;`);
await sleep(400);
const before10 = (await proj()).s.model;
const kl = await main.ev(`(async () => { const w = (ms) => new Promise(r => setTimeout(r, ms)); const b = document.querySelector('[data-model-select]'); b.click(); await w(400);
  const soon = [...document.querySelectorAll('[data-model-option][data-model-soon]')].map(e => [e.getAttribute('data-model-option'), e.tagName, (e.textContent || '').includes('출시 예정')]);
  const k = document.querySelector('[data-model-option="${KO}"]'); if (k) k.click(); await w(300);
  const still = !!document.querySelector('[data-model-soon]'); if (document.querySelector('[data-model-option]')) document.querySelector('.fixed.inset-0.z-40')?.click(); await w(300); return JSON.stringify({ soon, still }); })()`).then(JSON.parse);
const after10 = await proj();
const shut10 = await S(`return JSON.stringify({ open: S.getState().klingOpen, a: M.modelComingSoon(${J(K3)}), b: M.modelComingSoon(${J(KO)}) });`).then(JSON.parse);
ok('10 Kling 3.0 · 3.0 Omni(잠갔을 때) · 4.0 둘은 출시 예정(누를 수 없는 줄 DIV) · 눌러도 모델 그대로(목록도 안 닫힘) · 안내 없음', J(kl.soon) === J([K3, KO, 'kling-4.0', 'kling-4.0-flash'].map((m) => [m, 'DIV', true])) && kl.still && after10.s.model === before10 && (await note()) === null
  && shut10.open === false && shut10.a && shut10.b, { kl, model: after10.s.model, shut10 });

// ── 6-2. 초기화 → 안내 닫힘 ──
await panelClear();
await setS({ model: HW, mode: 'text_to_video', resolution: '1080p', duration: 5 });
await sleep(300);
const rg = await pick(H3);
const g1 = await note();
const resetHit = await main.ev(`(() => { const b = [...document.querySelectorAll('button')].find(x => x.textContent.trim() === '초기화'); if (!b) return false; b.click(); return true; })()`);
await sleep(500);
ok('6-2 안내가 떠 있을 때 초기화 → 안내 닫힘', rg === 'ok' && !!g1 && resetHit === true && (await note()) === null, { rg, g1, resetHit });

// ── 11. 화면 오류 0 ──
const er = await main.ev(`JSON.stringify(window.__errs)`).then(JSON.parse);
ok('11 시험 내내 화면의 잡히지 않은 오류 0', er.length === 0, er);

await done();
