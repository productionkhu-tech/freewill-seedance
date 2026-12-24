// 무작위 조작(26.12.25~, 사용자 "태그나 콜 보내는 거 잘 안 꼬이니? 무슨 짓거리를 하든?") — 모델 · 모드 · 레퍼런스 · 순서 · 동시 생성 · 재사용 · 재생성 · 프로젝트 이동 · 연타 · 보낸 직후 딴짓을 섞어 누르고
// 실제로 나간 요청을 하나하나 대 본다. 프롬프트의 알약마다 바로 앞에 그 파일의 이름표({P3})를 적어 두어, 나간 글의 태그가 가리키는 주소가 정말 그 파일인지 글만 보고 안다(주소에 내용 md5 가 있다).
// 보는 것: 태그 = 파일 · 레퍼런스 = Enter 친 그 순간의 것 · 카드 수 = 요청 수(두 번 과금 없음) · 모델마다 제 회사로만 · 시트 줄 하나씩 · NCP 회사 폴더 · 화면 오류 0.
// 씨앗: HARNESS_SEED(기본 1) · 판 수: HARNESS_ROUNDS(기본 16). 틀리면 그 판에 한 일을 같이 적는다. 시험 앱 · 가짜 서버들. 과금 없음.
import P from '../lib/ports.mjs';
import path from 'node:path'; import fs from 'node:fs'; import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { connect } from '../lib/cdp.mjs';
import { ok, done } from '../lib/t.mjs';
import { FIX } from '../lib/fixtures.mjs';
const API = P.API, FAKE = P.FAKE, HOOK = P.HOOK, J = JSON.stringify, R = (f) => path.join(FIX, f);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const SEED = Number(process.env.HARNESS_SEED || 1), ROUNDS = Number(process.env.HARNESS_ROUNDS || 16);
let rs = (SEED * 2654435761) >>> 0;
const rnd = () => { rs = (rs + 0x6d2b79f5) >>> 0; let t = rs; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const int = (n) => Math.floor(rnd() * n), one = (a) => a[int(a.length)], hit = (p) => rnd() < p;
const mix = (a) => { const b = [...a]; for (let i = b.length - 1; i > 0; i--) { const j = int(i + 1); [b[i], b[j]] = [b[j], b[i]]; } return b; };

// ── 재료: 서로 다른 사진 6 · 영상 3(1280x720 · 24fps — 어느 회사든 그대로 나간다) · 소리 3 · 엘리먼트 사진 2 ──
const make = (f, args) => { if (fs.existsSync(R(f))) return; const tmp = R(`${process.pid}-${f}`); execFileSync('ffmpeg', ['-v', 'error', '-y', ...args, tmp]); try { fs.renameSync(tmp, R(f)); } catch { fs.rmSync(tmp, { force: true }); } };
const FILES = {};
for (let i = 1; i <= 8; i++) { const k = i > 6 ? `E${i - 6}` : `P${i}`; make(`rnd-${k}.png`, ['-f', 'lavfi', '-i', `testsrc2=s=1280x720:d=1,hue=h=${i * 43},drawbox=x=${i * 90}:y=200:w=120:h=120:color=white:t=fill`, '-frames:v', '1']); FILES[k] = `rnd-${k}.png`; }
for (let i = 1; i <= 3; i++) { make(`rnd-V${i}.mp4`, ['-f', 'lavfi', '-i', `testsrc2=s=1280x720:r=24:d=${4 + i * 0.5},hue=h=${i * 80}`, '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-g', '24']); FILES[`V${i}`] = `rnd-V${i}.mp4`; }
for (let i = 1; i <= 3; i++) { make(`rnd-A${i}.wav`, ['-f', 'lavfi', '-i', `sine=frequency=${200 + i * 110}:sample_rate=16000`, '-t', String(2 + i * 0.5)]); FILES[`A${i}`] = `rnd-A${i}.wav`; }
const MD5 = Object.fromEntries(Object.entries(FILES).map(([k, f]) => [crypto.createHash('md5').update(fs.readFileSync(R(f))).digest('hex').slice(0, 8), k]));
const markOf = (u) => MD5[(/-([0-9a-f]{8})-\d{10,}\.[A-Za-z0-9]+$/.exec(decodeURIComponent(String(u)).split('?')[0]) || [])[1]] || `?${String(u).slice(0, 40)}`;

// ── 띄우기 ──
for (let i = 0; i < 300; i++) { try { if ((await (await fetch(HOOK + '/state')).json()).tray) break; } catch {} await sleep(500); }
await fetch(HOOK + '/show');
let main;
for (let i = 0; i < 120 && !main; i++) { try { main = await connect(P.CDP, (t) => t.url.includes(P.APP_HOST) && !t.url.includes('mini')); } catch { await sleep(1000); } }
for (let i = 0; i < 240; i++) { try { if (await main.ev(`!!document.querySelector('[data-mini-toggle]')`)) break; } catch {} await sleep(500); }
await main.ev(`window.__errs = []; window.addEventListener('error', (e) => window.__errs.push('error: ' + (e.message || e.error))); window.addEventListener('unhandledrejection', (e) => window.__errs.push('rejection: ' + (e.reason && (e.reason.message || e.reason))));
  window.__warns = []; window.addEventListener('seedance:toast', (e) => window.__warns.push(String(e.detail && e.detail.msg || '')));
  setInterval(() => { for (const p of document.querySelectorAll('div.border-amber-300 p.whitespace-pre-line')) { const t = p.textContent || ''; if (t && window.__warns[window.__warns.length - 1] !== t) window.__warns.push(t); } }, 100); 1`);
const S = (code) => main.ev(`(async () => { const M = window.__M || (window.__M = await import('/src/store.ts')); const S = M.useAppStore; ${code} })()`);
let manual = '';
for (let i = 0; i < 120 && !manual; i++) { try { const r = await fetch(API + '/api/agent/manual'); if (r.ok) manual = (await r.json()).version || ''; } catch {} if (!manual) await sleep(1000); }
for (let i = 0; i < 60; i++) { if (await S(`return S.getState().billingProjects.length > 0;`)) break; await sleep(1000); }
await S(`S.getState().setBillingProjectKey('EVK'); return 1;`);
const cmd = async (command, args) => (await (await fetch(API + '/api/agent/commands', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: J({ manual, command, args, wait: 30 }) })).json());
const getJ = async (p) => (await fetch(FAKE + p)).json();
const waitFor = async (fn, pred, ms = 60000, step = 300) => { let v; for (const t0 = Date.now(); Date.now() - t0 < ms;) { v = await fn(); if (pred(v)) return v; await sleep(step); } return v; };
await fetch(FAKE + '/__set', { method: 'POST', body: J({ delayMs: 600, hwPendMs: 200, hwRunMs: 500, mmPendMs: 200, mmRunMs: 500, flPendMs: 200, flRunMs: 500, mtPendMs: 200, mtRunMs: 500 }) });
const on = await waitFor(() => S(`const s = S.getState(); return s.happywanOn && s.minimaxOn && s.bflOn && s.metaOn;`), (v) => v === true, 45000);
ok('0 HappyWan · MiniMax · FLUX · Muse 켜짐', on === true, on);
const C = {};   // cacheId → 이름표
const ID = {};
for (const [k, f] of Object.entries(FILES)) { ID[k] = (await (await fetch(API + '/api/cache', { method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'x-filename': f }, body: fs.readFileSync(R(f)) })).json()).cacheId; C[ID[k]] = k; }
const pids = [];
for (const n of ['RND가', 'RND나']) { const id = (await cmd('project.create', { name: `${n} ${Date.now() % 100000}`, open: true }))?.result?.id; pids.push(id); }
ok('0 프로젝트 둘', pids.every(Boolean), pids);
// 누를 수 있는 모델(Kling 은 출시 예정 잠금 · Omni 는 지나가기만)
const MODELS = await S(`const s = S.getState(), b = { billingProjectKey: s.billingProjectKey, billingProjects: s.billingProjects }; return JSON.stringify(M.PICKABLE_MODELS.filter(x => !['gemini', 'kling'].includes(M.modelProvider(x.id)) && M.isModelAllowed(x.id, b)).map(x => ({ id: x.id, by: M.modelProvider(x.id), modes: M.modelModes(x.id), res: M.modelResolutions(x.id).filter(r => r !== '4k'), dur: M.modelDurationRange(x.id) })));`).then(JSON.parse);
const byId = Object.fromEntries(MODELS.map((m) => [m.id, m]));
const model = () => { const by = one(['byteplus', ...new Set(MODELS.map((m) => m.by))]); return one(MODELS.filter((m) => m.by === by)); };   // 회사부터 고른다 — 모델 수가 많은 시댄스에 쏠리지 않게
// 엘리먼트(@이름, 사진 둘) — 패널 사진 뒤에 붙어 번호가 밀리는 자리
const elId = await S(`const U = await import('/src/lib/utils.ts'); const put = async (b64, n) => U.storeLibraryImage(new File([await (await fetch('data:image/png;base64,' + b64)).blob()], n, { type: 'image/png' }), n);
  const a = await put(${J(fs.readFileSync(R(FILES.E1)).toString('base64'))}, 'e1.png'), b = await put(${J(fs.readFileSync(R(FILES.E2)).toString('base64'))}, 'e2.png');
  const st = S.getState(), col = st.createCollection('RNDCOL'); st.addElementAsset({ collectionId: col, category: 'character', name: 'RNDEL', description: '', images: [{ id: 'rnd1', libId: a, thumbnailUrl: '', file_name: 'e1.png' }, { id: 'rnd2', libId: b, thumbnailUrl: '', file_name: 'e2.png' }] });
  return S.getState().elementAssets.find(e => e.name === 'RNDEL').id;`);

// ── 화면 조작 ──
let pid = pids[0], log = [];
const goto = async (p) => { pid = p; await S(`S.getState().setCurrentProjectId(${J(p)}); return 1;`); await sleep(350); };
const pick = (id) => main.ev(`(async () => { const w = (ms) => new Promise(r => setTimeout(r, ms)); const b = document.querySelector('[data-model-select]'); if (!b) return 'no-select'; b.click(); await w(200);
  const o = document.querySelector('[data-model-option="${id}"]'); if (!o) { document.querySelector('.fixed.inset-0.z-40')?.click(); await w(200); return 'no-option'; } o.click(); await w(250); return 'ok'; })()`);
const pickMode = (name) => main.ev(`(async () => { const w = (ms) => new Promise(r => setTimeout(r, ms)); const lab = [...document.querySelectorAll('label')].find(l => l.textContent.trim() === 'Generation Mode'); if (!lab) return 'no-label';
  const box = lab.parentElement; box.querySelector('button').click(); await w(200); const o = [...box.querySelectorAll('button')].slice(1).find(b => b.textContent.trim() === ${J(name)}); if (!o) { document.querySelector('.fixed.inset-0.z-40')?.click(); await w(200); return 'no-option'; } o.click(); await w(250); return 'ok'; })()`);
const press = (sel) => main.ev(`(() => { const b = document.querySelector(${J(sel)}); if (!b) return false; b.click(); return true; })()`);
const MODE = { text_to_video: 'Text to Video', image_to_video_first: 'Image to Video (First Frame)', image_to_video_first_last: 'Image to Video (First & Last)', multimodal_reference: 'Multimodal Reference', edit_video: 'Edit Video', extend_video: 'Extend Video' };
const proj = () => S(`const p = S.getState().projects.find(x => x.id === ${J(pid)}); return JSON.stringify({ s: p.settings, a: p.assets.map(a => ({ id: a.id, type: a.type, role: a.role, k: a.cacheId })), dual: p.dualModel || '', caps: M.modeRefCaps(p.settings.model, p.settings.mode), cards: p.messages.filter(m => m.role === 'system' && m.promptText).map(m => ({ id: m.id, st: m.status, task: m.taskId || '' })) });`).then(JSON.parse);
const T = { P: 'image_url', V: 'video_url', A: 'audio_url' };
const add = (k, role) => S(`S.getState().addAsset(${J(pid)}, { type: ${J(T[k[0]])}, url: '', role: ${J(role)}, file_name: ${J(FILES[k])}, cacheId: ${J(ID[k])}, thumbnailUrl: ${k[0] === 'A' ? `''` : `'data:image/png;base64,iVBORw0KGgo='`} }); return 1;`);
// 모드에 맞게 파일을 채운다(이미 있는 것은 두고 모자란 만큼, 가끔 비우고 새로)
async function fill() {
  let p = await proj();
  if (hit(0.35)) { await S(`S.getState().replaceAllAssets(${J(pid)}, []); return 1;`); log.push('비움'); p = await proj(); }
  const mode = p.s.mode, has = (t) => p.a.filter((a) => a.type === t).length, used = new Set(p.a.map((a) => C[a.k]));
  const more = async (c, n, role) => { for (const k of mix(Object.keys(FILES).filter((x) => x[0] === c && !used.has(x))).slice(0, Math.max(0, n))) { used.add(k); await add(k, role); log.push('+' + k); } };
  if (mode === 'text_to_video') return;
  if (mode === 'image_to_video_first') { if (!p.a.some((a) => a.role === 'first_frame')) await more('P', 1, 'first_frame'); return; }
  if (mode === 'image_to_video_first_last') { const need = ['first_frame', 'last_frame'].filter((r) => !p.a.some((a) => a.role === r)); for (const r of hit(0.5) ? need.reverse() : need) await more('P', 1, r); return; }
  if (mode === 'edit_video') await more('V', 1 - has('video_url'), 'reference_video');
  if (mode === 'extend_video') { await more('V', 1 - has('video_url'), 'reference_video'); return; }
  for (const [c, t, cap] of mix([['P', 'image_url', p.caps.image], ['V', 'video_url', mode === 'edit_video' ? 0 : Math.min(p.caps.video, 2)], ['A', 'audio_url', p.caps.audio]])) await more(c, Math.min(cap, int(c === 'P' ? 4 : 2)) - has(t), { P: 'reference_image', V: 'reference_video', A: 'reference_audio' }[c]);
  if (!(await proj()).a.length) await more('P', 2, 'reference_image');
}
const shuffleAssets = async () => { const p = await proj(); if (p.a.length < 2) return; const o = mix(p.a.map((a) => a.id)); await S(`const st = S.getState(), p = st.projects.find(x => x.id === ${J(pid)}); st.replaceAllAssets(p.id, ${J(o)}.map(id => p.assets.find(a => a.id === id))); return 1;`); log.push('순서 섞기'); };
const dropOne = async () => { const p = await proj(); if (!p.a.length) return; const a = one(p.a); await S(`S.getState().removeAsset(${J(pid)}, ${J(a.id)}); return 1;`); log.push('-' + C[a.k]); };
const setSome = async () => { const p = await proj(), m = byId[p.s.model]; if (!m) return; const o = { resolution: one(m.res), output_count: hit(0.2) ? 2 : 1 }; if (p.s.duration !== -1) o.duration = m.dur[0] + int(Math.min(m.dur[1], 10) - m.dur[0] + 1); if (p.s.ratio !== 'adaptive') o.ratio = one(['16:9', '9:16', '1:1']);
  await S(`S.getState().updateProjectSettings(${J(pid)}, ${J(o)}); return 1;`); log.push(`설정 ${J(o)}`); };
const GLUE = ['', '', '2명이 ', 'a cat ', '이 걷고 ', ' ', '\u00a0', ', ', '와'];
async function compose(tag) {
  const pills = await S(`const p = S.getState().projects.find(x => x.id === ${J(pid)}); const { getAssetNames } = await import('/src/lib/send-request.ts'); return JSON.stringify(getAssetNames(p.assets).map(a => ({ id: a.id, name: a.name, k: a.cacheId })));`).then(JSON.parse);
  const p = await proj(), el = p.s.mode === 'multimodal_reference' && pills.length <= 3 && hit(0.3);
  const bits = mix([...pills, ...(pills.length && hit(0.3) ? [one(pills)] : [])]).map((a) => `{${C[a.k] || '??'}}<span contenteditable="false" class="mention-pill" data-name="${a.name}" data-asset-id="${a.id}"><span style="font-weight:500;">[${a.name}]</span></span>${one(GLUE)}`);
  if (el) { bits.splice(int(bits.length + 1), 0, `{EL}<span class="element-pill" data-element-id="${elId}" contenteditable="false">@RNDEL</span> `); log.push('@엘리먼트'); }
  const html = `${tag} ${bits.join('')}끝`;
  await main.ev(`(() => { const ed = document.querySelector('[contenteditable="true"]'); ed.focus(); ed.innerHTML = ${J(html)}; ed.dispatchEvent(new Event('input', { bubbles: true })); return 1; })()`);
}
// 재사용한 글은 그대로 두고 판 이름만 바꾼다(되살린 알약을 시험한다)
const retag = (tag) => main.ev(`(() => { const ed = document.querySelector('[contenteditable="true"]'); const w = document.createTreeWalker(ed, NodeFilter.SHOW_TEXT); let n, k = 0; while ((n = w.nextNode())) { const t = n.nodeValue.replace(/RND\\d+x\\d+;/g, () => { k++; return ${J(tag)}; }); if (t !== n.nodeValue) n.nodeValue = t; } ed.dispatchEvent(new Event('input', { bubbles: true })); return k; })()`);
// Enter — 치는 그 순간의 패널 · 작성 칸을 같은 틱에 적고, after 는 같은 틱(또는 조금 뒤)에 하는 딴짓
const enter = (tag, twice, after, wait, flip) => S(`${flip ? `{ const q = S.getState().projects.find(x => x.id === ${J(pid)}); S.getState().replaceAllAssets(q.id, [...q.assets].reverse()); }` : ''}
  const st = S.getState(), p = st.projects.find(x => x.id === ${J(pid)}), ed = document.querySelector('[contenteditable="true"]');
  const snap = { tag: ${J(tag)}, pid: p.id, s: p.settings, dual: p.dualModel || '', busy: (st.sendingProjects[p.id] || 0) > 0, warns: window.__warns.length, a: p.assets.map(a => ({ id: a.id, type: a.type, role: a.role, k: a.cacheId })), cur: st.currentProjectId === p.id,
    pills: [...ed.querySelectorAll('.mention-pill')].filter(x => p.assets.some(a => a.id === x.getAttribute('data-asset-id'))).length, els: ed.querySelectorAll('.element-pill').length, text: ed.textContent.includes(${J(tag)}) };
  const key = () => ed.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); key(); ${twice ? 'key();' : ''}
  ${wait ? `await new Promise(r => setTimeout(r, ${wait}));` : ''} { ${after} } return JSON.stringify(snap);`).then(JSON.parse);
const other = () => pids.find((x) => x !== pid);
const AFTER = [
  ['딴짓 없음', () => ''], ['딴짓 없음', () => ''],
  ['바로 순서 뒤집기', () => `const q = S.getState().projects.find(x => x.id === p.id); S.getState().replaceAllAssets(p.id, [...q.assets].reverse());`],
  ['바로 다 비우기', () => `S.getState().replaceAllAssets(p.id, []);`],
  ['바로 모델 바꾸기', () => `S.getState().updateProjectSettings(p.id, { model: ${J(model().id)} });`],
  ['바로 다른 프로젝트로', () => `S.getState().setCurrentProjectId(${J(other())});`],
  ['바로 글 지우기', () => `ed.innerHTML = '딴 글'; ed.dispatchEvent(new Event('input', { bubbles: true }));`],
  ['바로 동시 생성 바꾸기', () => `S.getState().setDualModel(p.id, ${J(model().id)});`],
  ['바로 첫 레퍼런스 바꿔치기', () => `const a0 = p.assets[0]; if (a0 && a0.type === 'image_url') S.getState().replaceAsset(p.id, a0.id, { cacheId: ${J(ID.P6)}, file_name: 'rnd-P6.png' });`],
];

// ── 판 ──
const sends = [], gone = [], regens = [], missed = [];
const t0 = Date.now();
for (let n = 1; n <= ROUNDS; n++) {
  log = []; const tag = `RND${SEED}x${n};`;
  if (n === 2 || hit(0.3)) { await goto(other()); log.push('프로젝트 이동'); } else await goto(pid);
  await waitFor(() => S(`return S.getState().sendingProjects[${J(pid)}] || 0;`), (v) => !v, 8000, 150);
  let reused = false;
  const before = await proj();
  // 재생성 단추 — 그 카드 하나를 그대로 한 번 더(같은 글 · 같은 레퍼런스 · 같은 모델). 작성 칸은 그 카드의 것으로 바뀐다
  const ended = before.cards.filter((c) => c.st === 'succeeded');   // 만드는 중인 카드에는 이 단추가 없다
  if (ended.length && hit(0.3)) {
    const c = one(ended), had = await S(`return S.getState().projects.find(x => x.id === ${J(pid)}).messages.length;`);
    const w0 = await main.ev(`window.__warns.length`), there = await press(`#msg-${c.id} button[title^="재생성"]`);
    const x = await waitFor(() => S(`const p = S.getState().projects.find(x => x.id === ${J(pid)}), o = p.messages.find(m => m.id === ${J(c.id)}); return JSON.stringify({ n: p.messages.length, tag: (/RND\\d+x\\d+;/.exec(o?.promptText || '') || [''])[0], model: o?.usedSettings?.model });`).then(JSON.parse), (v) => v.n > had, 6000, 150);
    if (x.n > had) regens.push({ tag: x.tag, model: x.model });
    else missed.push({ tag: x.tag, there, w: (await main.ev(`JSON.stringify(window.__warns.slice(${w0}))`).then(JSON.parse)).join(' / ').slice(0, 160) });
    log.push(`재생성 ${x.tag} ${x.n > had}`);
    await waitFor(() => S(`return S.getState().sendingProjects[${J(pid)}] || 0;`), (v) => !v, 8000, 150);
  }
  if (before.cards.length && hit(0.25)) { const c = one(before.cards); await press(`#msg-${c.id} button[title="프롬프트 재사용"]`); await sleep(900); reused = (await retag(tag)) > 0; log.push(`재사용 ${reused}`); }
  if (!reused || hit(0.5)) {
    if (hit(0.15)) { await pick('gemini-omni-1.2-flash'); log.push('Omni 지나가기'); }
    const m = model(); log.push(`모델 ${m.id} ${await pick(m.id)}`);
    if (hit(0.2)) { log.push(`되돌리기 ${await press('[data-model-switch-undo]')}`); await sleep(350); }
  }
  if (!byId[(await proj()).s.model]) { await pick(MODELS[0].id); log.push(`모델 ${MODELS[0].id}`); }
  if (!reused) {
    if (hit(0.6)) { const all = byId[(await proj()).s.model].modes, md = hit(0.55) && all.includes('multimodal_reference') ? 'multimodal_reference' : one(all); log.push(`모드 ${md} ${await pickMode(MODE[md])}`); }
    await fill();
  }
  if (hit(0.5)) await setSome();
  if (hit(0.35)) { const cur = (await proj()).s.model; let b = model().id; if (b === cur) b = model().id; await S(`S.getState().setDualModel(${J(pid)}, ${J(b)}); return 1;`); log.push(`동시 ${b}`); } else if (hit(0.7)) await S(`S.getState().setDualModel(${J(pid)}, undefined); return 1;`);
  if (!reused) await compose(tag);
  // 글을 쓴 뒤 레퍼런스를 만진다 — 알약 번호가 따라와야 한다(가끔은 기다리지 않고 바로 Enter)
  if (hit(0.4)) await shuffleAssets();
  if (hit(0.1)) await dropOne();
  if (hit(0.6)) await sleep(int(400));
  const twice = hit(0.3), [what, code] = one(AFTER), wait = one([0, 0, 0, 40, 150, 300]);
  const flip = hit(0.3), snap = await enter(tag, twice, code(), wait, flip); if (flip) log.push('같은 틱에 순서 뒤집고');
  log.push(`Enter${twice ? '×2' : ''} · ${what}(${wait}ms)`);
  // 보냈거나(카드) 막혔거나(경고)
  const cardsNow = () => S(`const o = []; for (const p of S.getState().projects) for (const m of p.messages) if (m.role === 'system' && (m.promptText || '').includes(${J(tag)})) o.push({ id: m.id, pid: p.id, model: m.usedSettings.model }); return JSON.stringify({ c: o, busy: S.getState().sendingProjects[${J(snap.pid)}] || 0, w: window.__warns.slice(${snap.warns}) });`).then(JSON.parse);
  const got = await waitFor(cardsNow, (v) => v.c.length > 0 || (!v.busy && v.w.length > 0), 6000, 150);
  sends.push({ n, tag, snap, log: [...log], made: got.c, warn: got.c.length ? '' : got.w.join(' / ').slice(0, 160) || '(말 없음)' });
  if (got.c.length && hit(0.12)) { const c = one(got.c); gone.push({ tag, model: c.model }); await S(`S.getState().deleteMessage(${J(c.pid)}, ${J(c.id)}); return 1;`); sends.at(-1).log.push('카드 삭제'); }
}
const tRun = Math.round((Date.now() - t0) / 1000);

// ── 다 끝나기를 기다린다 ──
const allCards = () => S(`const o = []; for (const p of S.getState().projects) for (const m of p.messages) if (m.role === 'system' && /RND\\d+x\\d+;/.test(m.promptText || '')) o.push({ id: m.id, pid: p.id, tag: /RND\\d+x\\d+;/.exec(m.promptText)[0], st: m.status, task: m.taskId || '', err: (m.error || '').slice(0, 160), s: m.usedSettings, a: (m.usedAssets || []).map(a => ({ type: a.type, role: a.role, k: a.cacheId })) }); return JSON.stringify(o);`).then(JSON.parse);
const cards = await waitFor(allCards, (c) => c.every((x) => ['succeeded', 'failed', 'canceled', 'cancelled'].includes(x.st)), 90000, 1000);
const done1 = cards.filter((c) => c.st === 'succeeded');
const readRows = async () => { const u = await getJ('/__usage'), h = await getJ('/__hw'); return { log: u.rows, sec: h.usage }; };
const rows = await waitFor(readRows, (r) => done1.every((c) => [...r.log, ...r.sec].some((x) => x.task_id === c.task)), 30000, 700);
const VID = /\.(mp4|mov)$/i;
const puts = await waitFor(() => getJ('/__puts'), (p) => done1.every((c) => p.some((x) => decodeURIComponent(x.path).includes(`/${c.task}.`))), 60000, 1000);

// ── 나간 요청을 한 모양으로 ──
const bpText = (x) => String((x.content || []).find((c) => c.type === 'text')?.text || ''), bpRefs = (x) => (x.content || []).filter((c) => c.type !== 'text').map((c) => ({ t: c.type.slice(0, 5), u: c[c.type]?.url, role: c.role || '' }));
const mtRefs = (b) => [...(b.reference_images || []).map((x) => ({ t: 'image', u: x.image_url })), ...[...(b.previous_video ? [b.previous_video] : []), ...(b.reference_videos || [])].map((x) => ({ t: 'video', u: x.video_url })), ...(b.reference_audios || []).map((x) => ({ t: 'audio', u: x.audio_url }))];
const flRefs = (b) => [...(b.start_frame ? [{ t: 'image', u: b.start_frame, role: 'first_frame' }] : []), ...(b.references || []).map((x) => ({ t: x.type, u: x.url }))];
const reqs = [
  ...(await getJ('/__seen')).map((x) => ({ by: 'byteplus', model: x.model, text: bpText(x), refs: bpRefs(x) })),
  ...(await getJ('/__hw')).seen.map((x) => ({ by: 'alibaba', model: x.model, text: String(x.input?.prompt || ''), refs: (x.input?.media || []).map((m) => ({ t: m.type.includes('video') ? 'video' : m.type.includes('audio') ? 'audio' : 'image', u: m.url, role: m.type })) })),
  ...(await getJ('/__mm')).seen.map((x) => ({ by: 'minimax', model: x.model, text: bpText(x), refs: bpRefs(x) })),
  ...(await getJ('/__fl')).seen.map((x) => ({ by: 'bfl', model: x.body.mode === 'fast' ? 'flux-3.1-video-fast' : 'flux-3.1-video', why: x.why, text: String(x.body.prompt || ''), refs: flRefs(x.body) })),
  ...(await getJ('/__mt')).seen.map((x) => ({ by: 'meta', model: (x.body || x).model, why: x.why, text: String((x.body || x).prompt || ''), refs: mtRefs(x.body || x) })),
  ...(await getJ('/__kl')).seen.map((x) => ({ by: 'kling', model: 'kling', text: J(x.body || x), refs: [] })),
].map((r) => ({ ...r, tag: (/RND\d+x\d+;/.exec(r.text) || [''])[0] })).filter((r) => r.tag);
const TAGS = { byteplus: /^\s*\[(?:(Image|Video|Audio) (\d+)|(Start|End) Frame)\]/, alibaba: /^\s*(?:(Image|Video|Audio) (\d+)|the (first|last) frame)/, minimax: /^\s*(?:reference (image|video|audio) (\d+)|the (first|last) frame)/, bfl: /^\s*(?:(image|video|audio) (\d+)|the (first|last) frame)/, meta: /^\s*(?:@(Image|Video|Audio)(\d+)|the (previous) video)/ };
const bad = { tag: [], refs: [], count: [], model: [], where: [], extra: [], sheet: [], ncp: [], rec: [] };
const say = (r, why) => ({ why, tag: r.tag, log: sends.find((s) => s.tag === r.tag)?.log.join(' > ').slice(0, 400) });
let tagsSeen = 0;
for (const r of reqs) {
  const s = sends.find((x) => x.tag === r.tag); if (!s) { bad.extra.push(r.tag); continue; }
  const kinds = { image: r.refs.filter((x) => x.t === 'image'), video: r.refs.filter((x) => x.t === 'video'), audio: r.refs.filter((x) => x.t === 'audio') };
  let pillsOut = 0;
  for (const m of r.text.matchAll(/\{([PVA]\d|EL)\}/g)) {
    let rest = r.text.slice(m.index + m[0].length); const want = m[1] === 'EL' ? ['E1', 'E2'] : [m[1]];
    for (const w of want) {
      const t = TAGS[r.by]?.exec(rest); if (!t) { if (m[1] === 'EL') bad.tag.push(say(r, `@엘리먼트 태그 없음: ${rest.slice(0, 40)}`)); break; }
      rest = rest.slice(t[0].length); if (m[1] !== 'EL') pillsOut++; tagsSeen++;
      const u = t[1] ? kinds[t[1].toLowerCase()][Number(t[2]) - 1] : t[3] === 'previous' ? kinds.video[0] : /start|first/i.test(t[3]) ? kinds.image.find((x) => x.role === 'first_frame') || kinds.image[0] : kinds.image.find((x) => x.role === 'last_frame') || kinds.image.at(-1);
      const got = u ? markOf(u.u) : '없음';
      if (got !== w) bad.tag.push(say(r, `${r.model}: {${w}} 의 태그 '${t[0].trim()}' → ${got}`));
    }
  }
  if (pillsOut !== s.snap.pills) bad.tag.push(say(r, `${r.model}: 알약 ${s.snap.pills}개인데 태그 ${pillsOut}개 — ${r.text.slice(0, 160)}`));
  // 레퍼런스 = Enter 친 순간의 패널(종류마다 그 순서) + 엘리먼트
  for (const [t, k] of [['image', 'image_url'], ['video', 'video_url'], ['audio', 'audio_url']]) {
    let want = s.snap.a.filter((a) => a.type === k); if (want.some((a) => /_frame$/.test(a.role))) want = [...want].sort((a, b) => a.role.localeCompare(b.role));
    const w = [...want.map((a) => C[a.k]), ...(t === 'image' && s.snap.els ? ['E1', 'E2'] : [])].join(), g = kinds[t].map((x) => markOf(x.u)).join();
    if (w !== g) bad.refs.push(say(r, `${r.model} ${t}: 패널 ${w || '없음'} → 나감 ${g || '없음'}`));
  }
  const allow = [s.snap.s.model, s.snap.dual].filter(Boolean);
  if (!allow.includes(r.model)) bad.model.push(say(r, `패널 ${allow.join('+')} → 나감 ${r.model}`));
  if (byId[r.model]?.by !== r.by) bad.where.push(say(r, `${r.model} 이 ${r.by} 로`));
}
for (const s of sends) {
  if (s.made.length && s.snap.busy) bad.count.push({ ...s, why: '보내는 중인데 또 나감' });
  const want = (s.warn ? 0 : (Number(s.snap.s.output_count) || 1) * (s.snap.dual ? 2 : 1)) + regens.filter((g) => g.tag === s.tag).length, mine = cards.filter((c) => c.tag === s.tag), dels = gone.filter((g) => g.tag === s.tag).length, out = reqs.filter((r) => r.tag === s.tag);
  if (mine.length + dels !== want) bad.count.push({ tag: s.tag, why: `카드 ${mine.length}+지움 ${dels} ≠ ${want}`, log: s.log.join(' > ') });
  const refused = mine.filter((c) => !c.task).length;
  if (out.length > want || out.length < mine.length - refused) bad.count.push({ tag: s.tag, why: `요청 ${out.length} · 카드 ${mine.length}`, log: s.log.join(' > ') });
  for (const m of new Set(mine.map((c) => c.s.model))) { const a = mine.filter((c) => c.s.model === m && c.task).length, b = out.filter((r) => r.model === m).length, d = gone.filter((g) => g.tag === s.tag && g.model === m).length; if (b < a || b > a + d + mine.filter((c) => c.s.model === m && !c.task).length) bad.count.push({ tag: s.tag, why: `${m} 카드 ${a} · 요청 ${b}`, log: s.log.join(' > ') }); }
  for (const c of mine) { if (c.pid !== s.snap.pid) bad.rec.push(say(s, '다른 프로젝트에 카드')); const w = s.snap.a.map((a) => C[a.k]).sort().join(), g = c.a.map((a) => C[a.k] || '?').sort().join(); if (w !== g) bad.rec.push(say(s, `카드 기록 ${g} ≠ 패널 ${w}`)); if (c.s.mode !== s.snap.s.mode) bad.rec.push(say(s, `모드 ${c.s.mode} ≠ ${s.snap.s.mode}`)); }
}
const BRAND = { byteplus: 'seedance', alibaba: 'alibaba', minimax: 'minimax', bfl: 'bfl', meta: 'meta' }, PROV = { alibaba: 'alibaba', minimax: 'minimax', bfl: 'bfl', meta: 'meta' };
for (const c of done1) {
  const by = byId[c.s.model].by, l = rows.log.filter((x) => x.task_id === c.task), s = rows.sec.filter((x) => x.task_id === c.task);
  if (by === 'byteplus' ? !(l.length === 1 && !s.length) : !(s.length === 1 && !l.length && s[0].provider === PROV[by])) bad.sheet.push({ model: c.s.model, task: c.task, 시댄스줄: l.length, 초줄: s.map((x) => x.provider || '-') });
  const at = puts.map((x) => decodeURIComponent(x.path)).filter((x) => x.includes(`/${c.task}.`) && VID.test(x));
  if (!at.length || at.some((x) => !x.includes(`/${BRAND[by]}/`))) bad.ncp.push({ model: c.s.model, at: at.slice(0, 2) });
}
const failed = cards.filter((c) => c.st !== 'succeeded'), blocked = sends.filter((s) => s.warn), perModel = {};
for (const r of reqs) perModel[r.model] = (perModel[r.model] || 0) + 1;
console.log(`     씨앗 ${SEED} · 판 ${sends.length} · 보냄 ${sends.length - blocked.length} · 막힘 ${blocked.length} · 요청 ${reqs.length} · 대 본 태그 ${tagsSeen} · 재사용 ${sends.filter((s) => s.log.includes('재사용 true')).length} · 재생성 ${regens.length}(안 나감 ${J(missed)}) · 조작 ${tRun}초 · 전체 ${Math.round((Date.now() - t0) / 1000)}초\n     모델마다 ${J(perModel)}\n     막힌 까닭 ${J([...new Set(blocked.map((b) => b.warn.slice(0, 70)))])}`);
ok('1 태그가 가리키는 파일 = 알약의 파일(회사마다 다른 태그 글 · 붙여 쓴 글자 · 순서 바꿈 · 재사용 포함)', !bad.tag.length && tagsSeen > 0, bad.tag.slice(0, 4));
ok('2 나간 레퍼런스 = Enter 친 그 순간의 패널(바로 뒤에 바꿔도 안 섞임)', !bad.refs.length, bad.refs.slice(0, 4));
ok('3 카드 수 = 요청 수(연타해도 한 번 · 동시 생성은 모델마다 하나)', !bad.count.length && !bad.extra.length, [...bad.count.slice(0, 4), ...bad.extra]);
ok('4 고른 모델 그대로 · 제 회사로만', !bad.model.length && !bad.where.length, [...bad.model, ...bad.where].slice(0, 4));
ok('5 카드 기록(프로젝트 · 레퍼런스 · 모드) = 보낸 것', !bad.rec.length, bad.rec.slice(0, 4));
ok('6 끝난 카드마다 시트 한 줄 · 회사 이름 맞음', !bad.sheet.length && done1.length > 0, bad.sheet.slice(0, 4));
ok('7 끝난 카드마다 NCP 제 회사 폴더(seedance · alibaba · minimax · bfl · meta)', !bad.ncp.length, bad.ncp.slice(0, 4));
ok('8 가짜 서버(문서 규칙)가 거절한 요청 없음 · 실패 카드 없음', !failed.length, failed.slice(0, 4).map((c) => ({ tag: c.tag, m: c.s.model, st: c.st, err: c.err, log: sends.find((s) => s.tag === c.tag)?.log.join(' > ').slice(0, 260) })));
ok('9 헛돌지 않음(절반 넘게 정말 나감)', sends.length - blocked.length >= ROUNDS / 2, blocked.map((b) => ({ tag: b.tag, w: b.warn, log: b.log.join(' > ').slice(0, 200) })).slice(0, 4));
const errs = await main.ev(`JSON.stringify(window.__errs)`).then(JSON.parse);
ok('10 화면 오류 0', !errs.length, errs.slice(0, 4));
await done();
