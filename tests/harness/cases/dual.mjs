// 동시 생성(26.12.18~, c865d34) — 한 프롬프트 · 한 벌 레퍼런스를 두 모델로 한 번에(send-request sendDual · 패널 project.dualModel).
// 후보 · 막힘(까닭) · 공통 비율/길이 · 요약 줄 · 빨간 줄 · '2개 모델로 생성' · 모델마다 N장 · 요청 몸통(한 모델 보내기와 같음) · R2 는 한 번 ·
// 짝(pair) · 칩 · 갤러리 배지 · 시트 pair_id(usage_log · usage_sec) · 한쪽 거절 · 둘째 모델 검사 실패 · 몸통 검사(긴 글) · 한 모델 길(재생성 · 에이전트) ·
// 둘째 카드 재사용 · 재생성의 맞바꿈 · R2 붙잡기 → 놓기 순서.
// 시험 앱 · 가짜 BytePlus · 알리바바 · MiniMax · R2 · 시트(fakes/byteplus.mjs — /__usage 로 usage_log 줄 · x-seedance-pair 헤더). 과금 없음.
import P from '../lib/ports.mjs';
import path from 'node:path'; import fs from 'node:fs';
import { connect } from '../lib/cdp.mjs';
import { ok, done } from '../lib/t.mjs';
import { FIX } from '../lib/fixtures.mjs';
const API = P.API, FAKE = P.FAKE, HOOK = P.HOOK;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const R = (f) => path.join(FIX, f);
const J = JSON.stringify;
const S26 = 'dreamina-seedance-2-6-261215', HW = 'happywan', H3 = 'MiniMax-H3';

for (let i = 0; i < 300; i++) { try { if ((await (await fetch(HOOK + '/state')).json()).tray) break; } catch {} await sleep(500); }
await fetch(HOOK + '/show');
let main;
for (let i = 0; i < 120 && !main; i++) { try { main = await connect(P.CDP, (t) => t.url.includes(P.APP_HOST) && !t.url.includes('mini')); } catch { await sleep(1000); } }
for (let i = 0; i < 240; i++) { try { if (await main.ev(`!!document.querySelector('[data-mini-toggle]')`)) break; } catch {} await sleep(500); }
// 잡히지 않은 오류 · 경고 토스트(이 칸의 토스트는 이벤트가 없어 화면 글을 모은다)
await main.ev(`window.__errs = []; window.addEventListener('error', (e) => window.__errs.push('error: ' + (e.message || e.error))); window.addEventListener('unhandledrejection', (e) => window.__errs.push('rejection: ' + (e.reason && (e.reason.message || e.reason))));
  window.__warns = []; window.addEventListener('seedance:toast', (e) => window.__warns.push(String(e.detail && e.detail.msg || '')));
  setInterval(() => { for (const p of document.querySelectorAll('div.border-amber-300 p.whitespace-pre-line, div.border-emerald-300 p.whitespace-pre-line')) { const t = p.textContent || ''; if (t && window.__warns[window.__warns.length - 1] !== t) window.__warns.push(t); } }, 100);
  // R2 붙잡기 · 놓기(/api/r2-hold) 순서 — 보낸 때 · 답이 온 때
  window.__holds = []; const of = window.fetch; window.fetch = function (u, o) { const url = typeof u === 'string' ? u : (u && u.url) || ''; if (!url.includes('/api/r2-hold')) return of.apply(this, arguments);
    let b = {}; try { b = JSON.parse((o && o.body) || '{}'); } catch {} const rec = { id: String(b.id || ''), rel: String(b.release || ''), n: (b.urls || []).length, t0: performance.now(), t1: 0 }; window.__holds.push(rec);
    return of.apply(this, arguments).then((r) => { rec.t1 = performance.now(); return r; }); }; 1`);
// 개발판(StrictMode)에선 이 칸 경고도 '[프로젝트] ' 를 달고 온다(ChatArea aliveRef) — 떼고 본다
const unTag = (m) => String(m).replace(/^\[[^\]]*\] /, '');
const S = (code) => main.ev(`(async () => { const M = window.__M || (window.__M = await import('/src/store.ts')); const R = window.__R || (window.__R = await import('/src/lib/send-request.ts')); const S = M.useAppStore; ${code} })()`);
let manual = '';
for (let i = 0; i < 120 && !manual; i++) { try { const r = await fetch(API + '/api/agent/manual'); if (r.ok) manual = (await r.json()).version || ''; } catch {} if (!manual) await sleep(1000); }
for (let i = 0; i < 60; i++) { if (await S(`return S.getState().billingProjects.length > 0;`)) break; await sleep(1000); }
await S(`S.getState().setBillingProjectKey('EVK'); return 1;`);
const post = async (p, b) => { const r = await fetch(API + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: J(b) }); return { st: r.status, j: await r.json().catch(() => null) }; };
const cmd = (command, args) => post('/api/agent/commands', { manual, command, args, wait: 30 }).then((r) => r.j);
const fakeSet = (o) => fetch(FAKE + '/__set', { method: 'POST', body: J(o) });
const getJ = async (p) => (await (await fetch(FAKE + p)).json());
const waitFor = async (fn, pred, ms = 60000, step = 500) => { let v; for (let t = 0; t < ms; t += step) { v = await fn(); if (pred(v)) return v; await sleep(step); } return v; };
const cacheOf = async (f, name) => (await (await fetch(API + '/api/cache', { method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'x-filename': encodeURIComponent(name) }, body: fs.readFileSync(f) })).json()).cacheId;
const q = (sel) => main.ev(`!!document.querySelector(${J(sel)})`);
const txt = (sel) => main.ev(`(document.querySelector(${J(sel)}) || {}).textContent || ''`);
const click = (sel) => main.ev(`(() => { const e = document.querySelector(${J(sel)}); if (e) e.click(); return !!e; })()`);

// 가짜 쪽 기록
const bpText = (x) => String(((x && x.content) || []).find((c) => c.type === 'text')?.text || '');
const mmText = (x) => String(((x && x.content) || []).find((c) => c.type === 'text')?.text || '');
const bpReqs = async (tag) => (await getJ('/__seen')).filter((x) => bpText(x).includes(tag));
const hwReqs = async (tag) => (await getJ('/__hw')).seen.filter((x) => String(x?.input?.prompt || '').includes(tag));
const mmReqs = async (tag) => (await getJ('/__mm')).seen.filter((x) => mmText(x).includes(tag));
const snap = async () => ({ bp: (await getJ('/__seen')).length, hw: (await getJ('/__hw')).seen.length, mm: (await getJ('/__mm')).seen.length, puts: (await getJ('/__puts')).length });
// R2 올리기 = /fake/<이름-md5앞8-시각.확장자> 한 칸(NCP 보관은 폴더가 있다)
const r2Since = async (b) => (await getJ('/__puts')).slice(b.puts).filter((p) => /^\/fake\/[^/]+-[0-9a-f]{8}-\d{10,}\.[A-Za-z0-9]+$/.test(p.path));
const hashOf = (p) => (/-([0-9a-f]{8})-\d{10,}\.[A-Za-z0-9]+$/.exec(p) || [])[1] || p;
const urlsOf = (x) => [...((x && x.content) || []).slice(1).map((c) => c?.[c.type]?.url), ...((x && x.input && x.input.media) || []).map((m) => m.url)].filter(Boolean);
const rows = async () => { const u = await getJ('/__usage'), h = await getJ('/__hw'); return { log: u.rows, sec: h.usage, hdr: u.pairHdrs }; };
// 몸통 견주기 — 서명 주소는 열쇠(이름-md5) 만, 글의 표지는 TAG 로
const keyBase = (u) => decodeURIComponent(new URL(u).pathname.split('/').pop()).replace(/-\d{10,}(\.[A-Za-z0-9]+)$/, '$1');
const flatK = (o, p = '', out = {}) => { if (o && typeof o === 'object') { for (const k of Object.keys(o)) flatK(o[k], p ? p + '.' + k : k, out); } else out[p] = o; return out; };
// 두 몸통의 차이(정규화 뒤) — 어긋나면 어느 칸이 다른지만 보이게
const bodyDiff = (x, y, tag) => { if (!x || !y) return ['몸통 없음']; const a = flatK(JSON.parse(norm(x, tag))), b = flatK(JSON.parse(norm(y, tag))); return [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => a[k] !== b[k]).map((k) => `${k}: ${J(a[k])} → ${J(b[k])}`); };
const sortK = (o) => Array.isArray(o) ? o.map(sortK) : o && typeof o === 'object' ? Object.fromEntries(Object.keys(o).sort().map((k) => [k, sortK(o[k])])) : o;
const norm = (body, tag) => J(sortK(JSON.parse(J(body), (k, v) => typeof v === 'string' ? (/^https?:\/\//.test(v) ? 'R2:' + keyBase(v) : v.split(tag).join('TAG')) : v)));

// 앱 쪽
const newProject = async (name) => { const id = (await cmd('project.create', { name: `${name} ${Date.now() % 100000}`, open: true }))?.result?.id; await sleep(600); return id; };
const BASE = { model: S26, mode: 'multimodal_reference', ratio: '16:9', resolution: '720p', duration: 5, output_count: 1, generate_audio: true, return_last_frame: false, output_format: 'mp4' };
const setS = (pid, o) => S(`S.getState().updateProjectSettings(${J(pid)}, ${J({ ...BASE, ...o })}); return 1;`);
const setDual = (pid, m) => S(`S.getState().setDualModel(${J(pid)}, ${m ? J(m) : 'undefined'}); return 1;`);
const dualOf = (pid) => S(`return S.getState().projects.find(x => x.id === ${J(pid)}).dualModel || '';`);
const add = (pid, type, role, cacheId, name) => S(`S.getState().addAsset(${J(pid)}, { type: ${J(type)}, url: '', role: ${J(role)}, file_name: ${J(name)}, cacheId: ${J(cacheId)}, thumbnailUrl: 'data:image/png;base64,iVBORw0KGgo=' }); return 1;`);
const panelClear = (pid) => S(`S.getState().replaceAllAssets(${J(pid)}, []); return 1;`);
const focus = async (pid) => { await S(`S.getState().setCurrentProjectId(${J(pid)}); return 1;`); await sleep(700); };
const cards = (pid, tag) => S(`const pr = S.getState().projects.find(x => x.id === ${J(pid)}); return JSON.stringify(pr.messages.filter(m => m.role === 'system' && (m.promptText || '').includes(${J(tag)})).map(m => ({ id: m.id, st: m.status, task: m.taskId || '', model: m.usedSettings && m.usedSettings.model, pair: m.pair || null, err: (m.error || '').slice(0, 200), charged: m.charged || '', uk: Object.keys(m.usedSettings || {}) })));`).then(JSON.parse);
const settle = (pid, tag, n, ms = 90000) => waitFor(() => cards(pid, tag), (c) => c.length >= n && c.every((x) => x.st === 'succeeded' || x.st === 'failed'), ms, 1000);
const warnsFrom = async (n) => (await main.ev(`JSON.stringify(window.__warns)`).then(JSON.parse)).slice(n);
const warnCount = async () => main.ev(`window.__warns.length`);
// 작성 칸에 글을 넣고 Enter(= handleSend — 전송 단추와 같은 길)
const typeSend = async (pid, text) => {
  await focus(pid);
  await main.ev(`(() => { const ed = document.querySelector('[contenteditable="true"]'); ed.focus(); ed.innerHTML = ${J(text)}; ed.dispatchEvent(new Event('input', { bubbles: true })); return 1; })()`);
  await sleep(300);
  await main.ev(`(() => { const ed = document.querySelector('[contenteditable="true"]'); ed.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); return 1; })()`);
};
const dualOptions = () => main.ev(`JSON.stringify([...document.querySelectorAll('[data-dual-option]')].map(e => ({ id: e.getAttribute('data-dual-option'), blocked: e.hasAttribute('data-dual-blocked'), why: e.hasAttribute('data-dual-blocked') ? (e.lastElementChild || {}).textContent || '' : '' })))`).then(JSON.parse);
// Ratio 칸을 열어 줄(잠긴 것 · 까닭)을 읽고 닫는다
const ratioOptions = () => main.ev(`(async () => { const lab = [...document.querySelectorAll('label')].find(l => l.textContent.trim() === 'Ratio'); const box = lab && lab.parentElement; const btn = box && box.querySelector('button'); if (!btn) return 'null';
  btn.click(); await new Promise(r => setTimeout(r, 400));
  const all = [...box.querySelectorAll('[data-option-disabled], .absolute button')].map(e => e.hasAttribute('data-option-disabled') ? { v: e.getAttribute('data-option-disabled'), off: true, why: e.getAttribute('title') || '' } : { v: e.textContent.trim(), off: false });
  btn.click(); await new Promise(r => setTimeout(r, 350)); return JSON.stringify(all); })()`).then(JSON.parse);
const sameSet = (a, b) => a.length === b.length && [...a].sort().join() === [...b].sort().join();
const PROMPT = (tag) => `${tag} [Image 1] 의 인물이 [Image 2] 의 거리에서 [Video 1] 처럼 걷는다`;

await waitFor(() => S(`return S.getState().happywanOn && S.getState().minimaxOn && S.getState().bflOn;`), (v) => v === true, 45000);
await fakeSet({ delayMs: 3500, hwPendMs: 1500, hwRunMs: 2500, hwRefuse: 0, hw5xx: 0, mmPendMs: 1200, mmRunMs: 2000, mm400: 0, mm429: 0, mm5xx: 0, mmExpireFirst: false });
const cA = await cacheOf(R('A.png'), 'dual_a.png'), cB = await cacheOf(R('B.png'), 'dual_b.png'), cV = await cacheOf(R('asset-video.mp4'), 'dual_v.mp4');
const refs3 = async (pid) => { await panelClear(pid); await add(pid, 'image_url', 'reference_image', cA, 'dual_a.png'); await add(pid, 'image_url', 'reference_image', cB, 'dual_b.png'); await add(pid, 'video_url', 'reference_video', cV, 'dual_v.mp4'); };
const moreVideos = async (pid, n) => { for (let i = 0; i < n; i++) await add(pid, 'video_url', 'reference_video', cV, `dual_v${i + 2}.mp4`); };

// ── 1. Seedance 2.6 + HappyWan · 레퍼런스(사진 2 · 영상 1) — 패널에서 켜고 Enter ──
const p1 = await newProject('DUAL1');
ok('프로젝트', !!p1);
await setS(p1, {}); await refs3(p1); await focus(p1);
await S(`S.getState().setKlingOpen(false); return 1;`);   // 출시 예정 잠금 — 시험 앱은 열어 둔다(환경). 여기선 닫힌 모습으로 본다(열지 않는다)
ok('1-0 처음엔 동시 생성 꺼짐 · \'+ 동시 생성\' 단추 · 전송 단추는 한 모델', !(await q('[data-dual-row]')) && await q('[data-dual-toggle]') && !(await q('[data-send-dual]')));
await click('[data-dual-toggle]');
const opts1 = await waitFor(() => dualOptions(), (o) => o.length > 0, 8000);
const want1 = await S(`const st = S.getState(); const b = { billingProjectKey: st.billingProjectKey, billingProjects: st.billingProjects };
  return JSON.stringify(M.PICKABLE_MODELS.filter(m => m.id !== ${J(S26)} && M.modelProvider(m.id) !== 'gemini' && M.modelOnRoute(m.id) && M.isModelAllowed(m.id, b)
    && (m.provider !== 'alibaba' || st.happywanOn) && (m.provider !== 'minimax' || st.minimaxOn) && (m.provider !== 'bfl' || st.bflOn) && (m.provider !== 'meta' || st.metaOn) && (m.provider !== 'kling' || (st.klingOn && st.klingOpen))).map(m => m.id));`).then(JSON.parse);
const badIds = await S(`return JSON.stringify(${J(opts1.map((o) => o.id))}.filter(id => id === ${J(S26)} || M.modelProvider(id) === 'gemini' || M.modelProvider(id) === 'kling'));`).then(JSON.parse);
ok('1-0 후보 = 고를 수 있는 모델 − 첫 모델(2.6) − Omni − 출시 예정(Kling 잠금)', sameSet(opts1.map((o) => o.id), want1) && badIds.length === 0, { got: opts1.map((o) => o.id), want: want1, badIds });
ok('1-0 막힌 후보는 회색 까닭 한 줄(data-dual-blocked) · HappyWan · MiniMax H3 는 안 막힘', opts1.filter((o) => o.blocked).every((o) => o.why.trim().length > 3) && opts1.some((o) => o.id === HW && !o.blocked) && opts1.some((o) => o.id === H3 && !o.blocked), opts1.filter((o) => o.blocked));
await click(`[data-dual-option="${HW}"]`);
const d1 = await waitFor(() => dualOf(p1), (v) => v === HW, 5000);
const inSettings = await S(`const p = S.getState().projects.find(x => x.id === ${J(p1)}); return 'dualModel' in p.settings || 'pair' in p.settings;`);
ok('1-1 HappyWan 을 누르면 project.dualModel = happywan (설정 settings 에는 없음)', d1 === HW && inSettings === false, { d1, inSettings });
const tg1 = { off: await q('[data-dual-off-toggle]'), on: await q('[data-dual-toggle]') };
ok('1-1 켜진 줄의 "끄기" = [data-dual-off-toggle] · [data-dual-toggle] 은 켜기 단추뿐(지금 없음)', tg1.off && !tg1.on, tg1);
const sum1 = await waitFor(async () => ({ a: await txt('[data-dual-summary-line="a"]'), b: await txt('[data-dual-summary-line="b"]') }), (s) => s.a && s.b, 5000);
ok('1-1 요약 두 줄: a = Seedance 2.6 · 720p · 5초 · 16:9 / b = HappyWan · 720p · 5초 · 16:9', /Seedance 2\.6/.test(sum1.a) && /HappyWan/.test(sum1.b) && [sum1.a, sum1.b].every((s) => /720p/.test(s) && /5초/.test(s) && /16:9/.test(s)), sum1);
const btn1 = await main.ev(`(() => { const b = document.querySelector('[data-send-dual]'); return b ? b.textContent : null; })()`);
ok('1-1 전송 단추 [data-send-dual] "2개 모델로 생성" · 출력 "모델마다 1개 · 모두 2개" · 빨간 줄 없음', /2개 모델로 생성/.test(btn1 || '') && /모델마다 1개 · 모두 2개/.test(await txt('[data-output-count]')) && !(await q('[data-dual-invalid]')), { btn1, oc: await txt('[data-output-count]') });
const fitB = await S(`const st = S.getState(); const p = st.projects.find(x => x.id === ${J(p1)}); return JSON.stringify(M.dualFit(p.settings, ${J(HW)}, p.assets, { allow4k: true }).settings);`).then(JSON.parse);

const b1 = await snap();
await typeSend(p1, PROMPT('DUAL-1'));
const q1bp = await waitFor(() => bpReqs('DUAL-1'), (r) => r.length >= 1, 40000);
const q1hw = await waitFor(() => hwReqs('DUAL-1'), (r) => r.length >= 1, 40000);
await sleep(2500);
const n1 = { bp: (await bpReqs('DUAL-1')).length, hw: (await hwReqs('DUAL-1')).length, mm: (await getJ('/__mm')).seen.length - b1.mm };
ok('1-2 만들기 요청: 가짜 BytePlus 1 · 가짜 알리바바 1 (MiniMax 0)', n1.bp === 1 && n1.hw === 1 && n1.mm === 0, { n1, warns: await warnsFrom(0) });
const r2a = await r2Since(b1);
ok('1-2 R2 올리기 = 서로 다른 파일 수(사진 2 · 영상 1 = 3) — 두 모델이라고 두 번 올리지 않음', r2a.length === 3 && new Set(r2a.map((p) => hashOf(p.path))).size === 3, r2a.map((p) => p.path));
const bp1 = q1bp[0], hw1 = q1hw[0];
ok('1-2 같은 R2 주소를 두 제공처가 같이 씀(올린 것 그대로)', bp1 && hw1 && sameSet(urlsOf(bp1), urlsOf(hw1)) && urlsOf(bp1).length === 3, { bp: urlsOf(bp1).map(keyBase), hw: urlsOf(hw1).map(keyBase) });
const t1bp = bpText(bp1), t1hw = String(hw1?.input?.prompt || '');
ok('1-2 같은 글 · 제공처 표기: BytePlus [Image 1] · [Video 1] / 알리바바 Image 1 · Video 1', t1bp === PROMPT('DUAL-1') && t1hw === t1bp.replace(/\[(Image|Video|Audio) (\d+)\]/g, '$1 $2') && !/\[/.test(t1hw), { t1bp, t1hw });
ok('1-2 BytePlus content [글, 사진, 사진, 영상](reference_*) · 알리바바 media 같은 순서 · reference', J((bp1?.content || []).map((c) => c.role || c.type)) === J(['text', 'reference_image', 'reference_image', 'reference_video']) && J((hw1?.input?.media || []).map((m) => m.type)) === J(['reference_image', 'reference_image', 'reference_video']) && hw1.parameters.reference_task_type === 'reference', { bp: (bp1?.content || []).map((c) => c.role || c.type), hw: (hw1?.input?.media || []).map((m) => m.type) });
ok('1-2 어느 몸통에도 pair 없음(짝은 헤더로만)', !/pair/i.test(J(bp1)) && !/pair/i.test(J(hw1)), { bp: Object.keys(bp1 || {}), hw: Object.keys(hw1 || {}) });
const c1 = await waitFor(() => cards(p1, 'DUAL-1'), (c) => c.length >= 2 && c.every((x) => x.task), 30000);
const cA1 = c1.find((x) => x.model === S26), cB1 = c1.find((x) => x.model === HW);
ok('1-3 카드 2장(모델마다 1) · 같은 pair.id · pair.models [2.6, happywan]', c1.length === 2 && cA1 && cB1 && cA1.pair?.id && cA1.pair.id === cB1.pair?.id && J(cA1.pair.models) === J([S26, HW]) && /^pair-[a-z0-9-]{4,40}$/.test(cA1.pair.id), c1);
ok('1-3 카드 usedSettings 에 dualModel · pair 없음', c1.every((x) => !x.uk.includes('dualModel') && !x.uk.includes('pair')), c1.map((x) => x.uk));
await sleep(600);
const chips1 = await main.ev(`JSON.stringify(${J(c1.map((c) => c.id))}.map(id => { const n = document.getElementById('msg-' + id); const ch = n && n.querySelector('[data-pair-chip]'); return { id, chip: ch ? ch.textContent : null }; }))`).then(JSON.parse);
const chipOf = (id) => chips1.find((x) => x.id === id)?.chip || '';
ok('1-3 짝 칩: 2.6 카드 → HappyWan · HappyWan 카드 → Seedance 2.6', /HappyWan/.test(chipOf(cA1?.id)) && /Seedance 2\.6/.test(chipOf(cB1?.id)), chips1);
await main.ev(`(document.querySelector('#msg-${cA1?.id} [data-pair-chip]') || { click() {} }).click(), 1`);
const ring = await waitFor(() => main.ev(`(() => { const c = (document.getElementById('msg-${cB1?.id}') || {}).firstElementChild; return !!c && c.classList.contains('ring-indigo-400'); })()`), (v) => v === true, 3000, 100);
ok('1-3 2.6 카드의 칩을 누르면 HappyWan 카드로 간다(테두리)', ring === true);
const e1 = await settle(p1, 'DUAL-1', 2);
ok('4-0(둘 다 끝남) 두 카드 성공', e1.length === 2 && e1.every((x) => x.st === 'succeeded'), e1);
await main.ev(`(document.querySelector('button[title="갤러리"]') || { click() {} }).click(), 1`);
const gal = await waitFor(() => main.ev(`document.querySelectorAll('[data-gallery-pair]').length`), (n) => n >= 2, 8000);
ok('1-3 갤러리: 짝 영상에 "동시" 배지(data-gallery-pair)', gal >= 2, gal);
await main.ev(`(document.querySelector('button[title="갤러리"]') || { click() {} }).click(), 1`);
await sleep(500);

// ── 1-4. 몸통 = 한 모델 보내기와 같음 — 새 프로젝트에서 같은 설정 · 레퍼런스로 하나씩 ──
const pSA = await newProject('SOLOA');
await setS(pSA, {}); await refs3(pSA);
await typeSend(pSA, PROMPT('SOLO-A'));
const qSA = (await waitFor(() => bpReqs('SOLO-A'), (r) => r.length >= 1, 40000))[0];
const pSB = await newProject('SOLOB');
await S(`S.getState().updateProjectSettings(${J(pSB)}, ${J(fitB)}); return 1;`); await refs3(pSB);
await typeSend(pSB, PROMPT('SOLO-B'));
const qSB = (await waitFor(() => hwReqs('SOLO-B'), (r) => r.length >= 1, 40000))[0];
ok('1-4 B 설정(dualFit) = happywan · 레퍼런스 · 16:9 · 5초 · 720p', fitB.model === HW && fitB.mode === 'multimodal_reference' && fitB.ratio === '16:9' && fitB.duration === 5 && fitB.resolution === '720p', fitB);
ok('1-4 BytePlus 몸통 = 2.6 한 모델 보내기와 같음(서명 주소 · 표지 빼고)', qSA && norm(bp1, 'DUAL-1') === norm(qSA, 'SOLO-A'), { dual: norm(bp1, 'DUAL-1'), solo: qSA && norm(qSA, 'SOLO-A') });
ok('1-4 알리바바 몸통 = HappyWan 한 모델 보내기와 같음(서명 주소 · 표지 빼고)', qSB && norm(hw1, 'DUAL-1') === norm(qSB, 'SOLO-B'), { dual: norm(hw1, 'DUAL-1'), solo: qSB && norm(qSB, 'SOLO-B') });
const sa = (await settle(pSA, 'SOLO-A', 1))[0], sb = (await settle(pSB, 'SOLO-B', 1))[0];
ok('1-4 한 모델 카드엔 pair 없음 · 성공', sa?.st === 'succeeded' && sb?.st === 'succeeded' && !sa.pair && !sb.pair, { sa, sb });

// ── 5. 둘 다 끝남 — 시트: 시댄스 usage_log 한 줄 · HappyWan usage_sec 한 줄 · 같은 pair_id · HappyWan 은 dynamic_range · 있던 칸 그대로 ──
const want5 = [cA1?.task, cB1?.task, sa?.task, sb?.task];
const rw5 = await waitFor(() => rows(), (r) => r.log.some((x) => x.task_id === want5[0]) && r.sec.some((x) => x.task_id === want5[1]) && r.log.some((x) => x.task_id === want5[2]) && r.sec.some((x) => x.task_id === want5[3]), 90000, 1500);
const lA = rw5.log.filter((x) => x.task_id === cA1?.task), lB = rw5.sec.filter((x) => x.task_id === cB1?.task);
const sA = rw5.log.find((x) => x.task_id === sa?.task), sB = rw5.sec.find((x) => x.task_id === sb?.task);
ok('5 시댄스 usage_log 1줄 · HappyWan usage_sec 1줄 · 둘 다 pair_id = 카드 pair.id', lA.length === 1 && lB.length === 1 && lA[0].pair_id === cA1.pair.id && lB[0].pair_id === cA1.pair.id, { lA, lB, pair: cA1?.pair?.id });
ok('5 HappyWan 줄 dynamic_range sdr · provider alibaba · 720p · 5초', lB[0]?.dynamic_range === 'sdr' && lB[0]?.provider === 'alibaba' && lB[0]?.resolution === '720p' && lB[0]?.output_video_sec === 5, lB[0]);
const VAR = ['task_id', 'timestamp', 'pair_id', 'ts', 'proof'];
const same = (d, s) => !!d && !!s && sameSet(Object.keys(d).filter((k) => k !== 'pair_id'), Object.keys(s)) && Object.keys(s).filter((k) => !VAR.includes(k)).every((k) => J(d[k]) === J(s[k]));
ok('5 있던 칸은 한 모델 줄과 같음(pair_id 만 더함) — usage_log', same(lA[0], sA) && !('pair_id' in (sA || {})), { dual: lA[0], solo: sA });
ok('5 있던 칸은 한 모델 줄과 같음(pair_id 만 더함) — usage_sec', same(lB[0], sB) && !('pair_id' in (sB || {})) && sB?.dynamic_range === 'sdr', { dual: lB[0], solo: sB });

// ── 3. 출력 2 → 카드 4(모델마다 2) · 올리기는 그대로 3 ──
await setS(p1, { output_count: 2 }); await focus(p1);
const oc3 = await waitFor(() => txt('[data-output-count]'), (t) => /모델마다 2개 · 모두 4개/.test(t), 5000);
ok('3 출력 칸: "모델마다 2개 · 모두 4개"', /모델마다 2개 · 모두 4개/.test(oc3), oc3);
const b3 = await snap();
await typeSend(p1, PROMPT('DUAL-3'));
await waitFor(async () => (await bpReqs('DUAL-3')).length >= 2 && (await hwReqs('DUAL-3')).length >= 2, (v) => v, 40000);
await sleep(2500);
const c3 = await waitFor(() => cards(p1, 'DUAL-3'), (c) => c.length >= 4 && c.every((x) => x.task), 20000);
const r2c = await r2Since(b3);
ok('3 만들기 BytePlus 2 · 알리바바 2 · 카드 4(2.6 ×2 · HappyWan ×2) · 모두 같은 pair.id', (await bpReqs('DUAL-3')).length === 2 && (await hwReqs('DUAL-3')).length === 2 && c3.length === 4
  && c3.filter((x) => x.model === S26).length === 2 && c3.filter((x) => x.model === HW).length === 2 && new Set(c3.map((x) => x.pair?.id)).size === 1 && !!c3[0].pair?.id && c3[0].pair.id !== cA1?.pair?.id, c3);
ok('3 R2 올리기는 3(카드 4장이어도 한 번)', r2c.length === 3 && new Set(r2c.map((p) => hashOf(p.path))).size === 3, r2c.map((p) => p.path));
await sleep(500);
const chip3 = await txt(`#msg-${c3.find((x) => x.model === S26)?.id} [data-pair-chip]`);
ok('3 2.6 카드의 칩 "HappyWan 2개"', /HappyWan 2개/.test(chip3), chip3);
const e3 = await settle(p1, 'DUAL-3', 4);
ok('3 네 카드 성공', e3.length === 4 && e3.every((x) => x.st === 'succeeded'), e3.map((x) => x.st + ' ' + x.err));
await setS(p1, { output_count: 1 });

// ── 4. 한쪽 거절 — 알리바바가 만들기를 거절(429) → HappyWan 카드만 실패(과금 없음) · 2.6 은 끝까지 · 시트는 한 줄(pair_id) ──
await fakeSet({ hwRefuse: 1 });
await sleep(2000);
await typeSend(p1, PROMPT('DUAL-4'));
const e4 = await settle(p1, 'DUAL-4', 2);
await fakeSet({ hwRefuse: 0 });
const a4 = e4.find((x) => x.model === S26), h4 = e4.find((x) => x.model === HW);
ok('4 HappyWan 카드 실패 · charged none / 2.6 카드 성공 · 같은 짝', h4?.st === 'failed' && h4.charged === 'none' && a4?.st === 'succeeded' && !!a4.pair?.id && a4.pair.id === h4.pair?.id, e4);
ok('4 만들기는 각 1번(거절된 쪽도 다시 안 보냄)', (await bpReqs('DUAL-4')).length === 1 && (await hwReqs('DUAL-4')).length === 1);
await sleep(500);
ok('4 2.6 카드 칩에 "짝 1개 실패"(data-pair-failed)', /짝 1개 실패/.test(await txt(`#msg-${a4?.id} [data-pair-failed]`)));
await waitFor(() => rows(), (r) => r.log.some((x) => x.task_id === a4?.task), 60000, 1500);
await sleep(8000);
const rw4 = await rows();
const pr4 = [...rw4.log, ...rw4.sec].filter((x) => x.pair_id === a4?.pair?.id);
ok('4 시트: 이 짝의 줄은 정확히 1(2.6 usage_log · pair_id) — 실패한 HappyWan 줄 없음', pr4.length === 1 && pr4[0].task_id === a4.task && !('action' in pr4[0]), pr4);

// ── 6. 막힌 후보 · 공통 값 · 고른 뒤 안 맞게 되면 빨간 줄 ──
const p6 = await newProject('DUAL6');
await setS(p6, { duration: 30 }); await refs3(p6); await focus(p6);
await click('[data-dual-toggle]');
const o6a = await waitFor(() => dualOptions(), (o) => o.length > 0, 8000);
const h3a = o6a.find((o) => o.id === H3);
ok('6-1 길이 30초 → MiniMax H3 막힘 · 까닭 "길이 30초 — … 4~15초" · HappyWan 은 됨', h3a?.blocked && /길이 30초/.test(h3a.why) && /4~15초/.test(h3a.why) && o6a.some((o) => o.id === HW && !o.blocked), h3a);
await click(`[data-dual-option="${HW}"]`);
await waitFor(() => dualOf(p6), (v) => v === HW, 5000);
await setS(p6, { duration: 5 }); await moreVideos(p6, 4);
await sleep(600);
await click('[data-dual-select]');
const o6b = await waitFor(() => dualOptions(), (o) => o.length > 0, 5000);
const h3b = o6b.find((o) => o.id === H3);
ok('6-1 영상 5개 → MiniMax H3 막힘 · 까닭 "영상 레퍼런스 최대 3개"', h3b?.blocked && /영상 레퍼런스 최대 3개/.test(h3b.why), h3b);
await click('[data-dual-select]');
await sleep(400);
// 6-2 비율 · 길이 — 2.6 글→영상 + H3 이면 adaptive 를 못 고름(H3 는 16:9 로 나감) · 길이 4~15
await panelClear(p6); await setS(p6, { mode: 'text_to_video', ratio: '16:9', duration: 5 }); await setDual(p6, H3);
await sleep(700);
const rt6 = await ratioOptions();
ok('6-2 동시(H3)면 비율 adaptive 만 잠김(data-option-disabled · 까닭) · 나머지 6개는 고를 수 있음', Array.isArray(rt6) && J(rt6.filter((x) => x.off).map((x) => x.v)) === J(['adaptive']) && /16:9/.test(rt6.find((x) => x.off)?.why || '') && rt6.filter((x) => !x.off).length === 6, rt6);
const dur6 = await main.ev(`(() => { const p = document.querySelector('[data-dual-dur]'); const r = p && p.parentElement.querySelector('input[type=range]'); return { t: p ? p.textContent : '', max: r ? r.max : '', min: r ? r.min : '' }; })()`);
ok('6-2 길이 칸: "4~15초만" 안내(data-dual-dur) · 슬라이더 4~15', /4~15초/.test(dur6.t) && dur6.max === '15' && dur6.min === '4', dur6);
await setDual(p6, undefined); await sleep(500);
const rt6off = await ratioOptions();
ok('6-2 동시를 끄면 잠긴 비율 없음 · 길이 안내 없음', Array.isArray(rt6off) && rt6off.length === 7 && !rt6off.some((x) => x.off) && !(await q('[data-dual-dur]')), rt6off);
await setS(p6, { mode: 'text_to_video', ratio: 'adaptive', duration: 5 }); await sleep(300);
await click('[data-dual-toggle]');
const o6c = await waitFor(() => dualOptions(), (o) => o.length > 0, 5000);
const h3c = o6c.find((o) => o.id === H3);
ok('6-2 저장 비율 adaptive(글→영상) → H3 막힘 · 까닭 "실제로 나갈 비율"(adaptive vs 16:9)', h3c?.blocked && /adaptive/.test(h3c.why) && /16:9/.test(h3c.why), h3c);
ok('6-2 고르는 중 "끄기"([data-dual-off-toggle])로 접힘 · 다시 "+ 동시 생성"', await click('[data-dual-off-toggle]') && await waitFor(() => q('[data-dual-toggle]'), (v) => v, 3000) && !(await q('[data-dual-row]')));
await sleep(400);
// 6-3 고른 뒤 레퍼런스가 바뀌어 B 가 안 맞게 됨 → 빨간 줄 · 단추는 한 모델 · 보내면 경고 · 요청 0 · 올리기 0
await setS(p6, { ratio: '16:9' }); await refs3(p6); await setDual(p6, H3);
const ok63 = await waitFor(async () => ({ dual: await q('[data-send-dual]'), bad: await q('[data-dual-invalid]') }), (v) => v.dual && !v.bad, 5000);
ok('6-3 2.6 + H3(사진 2 · 영상 1) → 맞음 · "2개 모델로 생성"', ok63.dual && !ok63.bad, ok63);
await moreVideos(p6, 3);
const bad63 = await waitFor(async () => ({ bad: await q('[data-dual-invalid]'), off: await q('[data-dual-off]'), row: await txt('[data-dual-row]'), dual: await q('[data-send-dual]') }), (v) => v.bad, 5000);
ok('6-3 영상 4개가 되면 빨간 줄(data-dual-invalid) · 끄기 단추 · 까닭 · 전송 단추는 한 모델', bad63.bad && bad63.off && /영상 레퍼런스 최대 3개/.test(bad63.row) && !bad63.dual, bad63);
const b63 = await snap(), w63 = await warnCount();
await typeSend(p6, PROMPT('DUAL-6X'));
await sleep(4500);
const w63s = await warnsFrom(w63);
ok('6-3 보내면 경고 "동시 생성(MiniMax H3)을 보낼 수 없어요" · 만들기 0 · R2 올리기 0 · 카드 0', w63s.some((m) => /동시 생성\(MiniMax H3\)을 보낼 수 없어요/.test(m)) && (await bpReqs('DUAL-6X')).length === 0 && (await mmReqs('DUAL-6X')).length === 0
  && (await r2Since(b63)).length === 0 && (await cards(p6, 'DUAL-6X')).length === 0, { w63s, r2: (await r2Since(b63)).length });
await click('[data-dual-off]');
ok('6-3 "동시 생성 끄기" → dualModel 없음 · 줄 사라짐', await waitFor(() => dualOf(p6), (v) => v === '', 4000) === '' && !(await q('[data-dual-row]')));

// ── 7. 둘째 모델이 제 검사에 걸림(키 없음) → 어느 쪽도 안 나감 · 경고는 모델 이름을 앞에 ──
await refs3(p6); await setDual(p6, H3);
await waitFor(() => q('[data-send-dual]'), (v) => v, 5000);
await S(`S.getState().setMinimaxOn(false); return 1;`);
await sleep(500);
const ui7 = await waitFor(async () => ({ bad: await q('[data-dual-invalid]'), dualBtn: await q('[data-send-dual]'), row: await txt('[data-dual-row]') }), (v) => v.bad && !v.dualBtn, 3000, 250);
ok('7 키가 없으면 패널 빨간 줄 · 전송 단추는 "2개 모델로 생성" 아님(dualSendOk 가 패널과 같은 판정)', ui7.bad && !ui7.dualBtn, ui7);
const b7 = await snap(), w7 = await warnCount();
await typeSend(p6, PROMPT('DUAL-7'));
await sleep(4500);
await S(`S.getState().setMinimaxOn(true); return 1;`);
const w7s = (await warnsFrom(w7)).map(unTag);
ok('7 경고에 모델 이름 — "MiniMax H3: … MiniMax 키가 없거나" 또는 "동시 생성(MiniMax H3)을 보낼 수 없어요"', w7s.some((m) => (m.startsWith('MiniMax H3: ') && /MiniMax 키가 없거나/.test(m)) || /동시 생성\(MiniMax H3\)/.test(m)), w7s);
ok('7 아무것도 안 나감 — BytePlus 0 · MiniMax 0 · R2 올리기 0 · 카드 0', (await bpReqs('DUAL-7')).length === 0 && (await mmReqs('DUAL-7')).length === 0 && (await r2Since(b7)).length === 0 && (await cards(p6, 'DUAL-7')).length === 0,
  { bp: (await bpReqs('DUAL-7')).length, mm: (await mmReqs('DUAL-7')).length, r2: (await r2Since(b7)).map((p) => p.path) });

// ── 7b. 제공처 몸통 검사(bodyProblem) — B(MiniMax H3) 몸통이 거절될 글(7,000자 넘음)이면 어느 쪽도 안 나감 ──
await waitFor(() => S(`return S.getState().minimaxOn;`), (v) => v === true, 5000);
await refs3(p6); await setDual(p6, H3);
await waitFor(() => q('[data-send-dual]'), (v) => v, 5000);
const LONG = (tag) => `${PROMPT(tag)} ${'긴 설명 '.repeat(1500)}끝`;
const bLP = await snap(), wLP = await warnCount(), hLP = await main.ev('window.__holds.length');
await typeSend(p6, LONG('DUAL-LP'));
await sleep(6000);
const wLPs = (await warnsFrom(wLP)).map(unTag), r2LP = await r2Since(bLP);
ok('7b 긴 글 2.6 + H3 → 경고 "MiniMax H3: … 7,000자까지" · BytePlus 0 · MiniMax 0 · 카드 0', wLPs.some((m) => m.startsWith('MiniMax H3: ') && /7,000자까지/.test(m))
  && (await bpReqs('DUAL-LP')).length === 0 && (await mmReqs('DUAL-LP')).length === 0 && (await cards(p6, 'DUAL-LP')).length === 0, { wLPs, bp: (await bpReqs('DUAL-LP')).length, mm: (await mmReqs('DUAL-LP')).length });
ok('7b 그때 R2 올리기 0', r2LP.length === 0, r2LP.map((p) => p.path));
ok('7b 그때 R2 붙잡기 없음(문에 안 옴)', (await main.ev('window.__holds.length')) === hLP, await main.ev('JSON.stringify(window.__holds.slice(' + hLP + '))'));
// 같은 긴 글을 2.6 하나로 — 앱의 BytePlus 길엔 글자 한도가 없다(받으면 나가야)
await setDual(p6, undefined); await sleep(500);
await typeSend(p6, LONG('SOLO-LP'));
const qLP = await waitFor(() => bpReqs('SOLO-LP'), (r) => r.length >= 1, 40000);
ok('7b 같은 긴 글을 2.6 하나로 보내면 나감(BytePlus 1 · 7,000자 넘는 글 그대로)', qLP.length === 1 && bpText(qLP[0]).length > 7000 && (await mmReqs('SOLO-LP')).length === 0, { n: qLP.length, len: qLP[0] && bpText(qLP[0]).length });
await sleep(2000);

// ── 9. Seedance 2.6 + MiniMax H3 도 짝으로 ──
await refs3(p6); await setDual(p6, H3);
await waitFor(() => q('[data-send-dual]'), (v) => v, 5000);
const b9 = await snap();
await typeSend(p6, PROMPT('DUAL-9'));
const q9bp = await waitFor(() => bpReqs('DUAL-9'), (r) => r.length >= 1, 40000);
const q9mm = await waitFor(() => mmReqs('DUAL-9'), (r) => r.length >= 1, 40000);
await sleep(2500);
const r29 = await r2Since(b9);
ok('9 만들기 BytePlus 1 · MiniMax 1 · 알리바바 0 · R2 3(같은 주소를 같이 씀)', (await bpReqs('DUAL-9')).length === 1 && (await mmReqs('DUAL-9')).length === 1 && (await getJ('/__hw')).seen.length === b9.hw
  && r29.length === 3 && sameSet(urlsOf(q9bp[0]), (q9mm[0]?.content || []).slice(1).map((c) => c?.[c.type]?.url)), { r2: r29.map((p) => p.path) });
const t9 = mmText(q9mm[0]);
ok('9 MiniMax 글 reference image 1 · reference video 1(대괄호 없음) · 몸통에 pair 없음', /reference image 1 의 인물이 reference image 2 의 거리에서 reference video 1 처럼 걷는다/.test(t9) && !/pair/i.test(J(q9mm[0])) && !/pair/i.test(J(q9bp[0])), t9);
const e9 = await settle(p6, 'DUAL-9', 2);
const a9 = e9.find((x) => x.model === S26), m9 = e9.find((x) => x.model === H3);
ok('9 카드 2장 성공 · 같은 pair.id · models [2.6, H3]', e9.length === 2 && a9?.st === 'succeeded' && m9?.st === 'succeeded' && a9.pair?.id === m9.pair?.id && J(a9.pair?.models) === J([S26, H3]), e9);
const rw9 = await waitFor(() => rows(), (r) => r.log.some((x) => x.task_id === a9?.task) && r.sec.some((x) => x.task_id === m9?.task), 90000, 1500);
const l9 = rw9.log.find((x) => x.task_id === a9?.task), s9 = rw9.sec.find((x) => x.task_id === m9?.task);
ok('9 시트: usage_log · usage_sec(provider minimax) 둘 다 같은 pair_id · MiniMax 줄엔 dynamic_range 없음', l9?.pair_id === a9?.pair?.id && s9?.pair_id === a9?.pair?.id && s9?.provider === 'minimax' && !('dynamic_range' in (s9 || {})), { l9, s9 });

// ── 8-3. 짝 카드 재사용(12/20 — 사용자 "동시에 보냈으면 그 파라미터 보낸 대로 그대로") → 어느 카드든 첫 모델 = 그때 첫 모델 · 둘째 = 그때 둘째 + 그 카드 값 · 보내지 않음 ──
const stOf = (pid) => S(`const p = S.getState().projects.find(x => x.id === ${J(pid)}); return JSON.stringify({ a: p.settings.model, d: p.dualModel || '', pick: p.dualPick || null, res: p.settings.resolution });`).then(JSON.parse);
// 알림 기록은 바로 앞과 같은 글을 거른다 — 같은 알림이 두 번 이어 떠도 잡히게 칸막이를 넣고 센다.
const reuse = async (pid, mid) => { await main.ev(`window.__warns.push('[재사용]'), 1`); const w = await warnCount(), s0 = await snap();
  await main.ev(`(document.querySelector('#msg-${mid} button[title="프롬프트 재사용"]') || { click() {} }).click(), 1`);
  await sleep(2500); const s1 = await snap();
  return { ...(await stOf(pid)), warns: (await warnsFrom(w)).map(unTag), sent: s1.bp - s0.bp + s1.mm - s0.mm + s1.hw - s0.hw }; };
await focus(p6);
const r83a = await reuse(p6, m9?.id);
const pick83 = await S(`const p = S.getState().projects.find(x => x.id === ${J(p6)}); return JSON.stringify(M.dualPickFromSent(p.messages.find(x => x.id === ${J(m9?.id)}).usedSettings));`).then(JSON.parse);
ok('8-3 H3(둘째) 카드 재사용 → 첫 모델 2.6(그때 첫 모델) · 둘째 H3 · 고른 값 = 그 카드가 실제로 나간 값 · 맞바꾸지 않음 · 보내지 않음',
  r83a.a === S26 && r83a.d === H3 && J(r83a.pick) === J(pick83) && !!pick83.resolution && r83a.sent === 0, { r83a, pick83 });
// 맞지 않는 예전 첫 모델 — 2.6 카드(5초 · 16:9 · 사진 2 · 영상 1)에 못 따라오는 모델(없으면 고를 수 없는 Omni)
const misfit = await S(`const st = S.getState(); const p = st.projects.find(x => x.id === ${J(p6)}); const m = p.messages.find(x => x.id === ${J(a9?.id)}); const b = { billingProjectKey: st.billingProjectKey, billingProjects: st.billingProjects };
  const bad = M.PICKABLE_MODELS.map(x => x.id).filter(id => id !== ${J(S26)} && M.modelProvider(id) !== 'gemini' && M.modelProvider(id) !== 'kling').find(id => (M.dualPickable && !M.dualPickable(id, b)) || M.dualFit(m.usedSettings, id, p.assets, { allow4k: true }).reasons.length);
  return bad || (M.PICKABLE_MODELS.find(x => M.modelProvider(x.id) === 'gemini') || {}).id || '';`);
await S(`S.getState().updateProjectSettings(${J(p6)}, { model: ${J(misfit)} }); S.getState().setDualModel(${J(p6)}, ${J(S26)}); return 1;`);
await sleep(800);
const r83b = await reuse(p6, a9?.id);
ok(`8-3 작성 칸이 ${misfit} + 동시 2.6 인 채 2.6(첫) 카드 재사용 → 첫 모델 2.6 · 둘째 H3(짝 그대로) · 알림 "그때 보낸 값 그대로" · 보내지 않음`,
  !!misfit && r83b.a === S26 && r83b.d === H3 && J(r83b.pick) === J(pick83) && r83b.warns.some((m) => /동시 생성: MiniMax H3 — 그때 보낸 값 그대로/.test(m)) && r83b.sent === 0, { misfit, ...r83b });

// ── 8. 한 모델 길 — 재생성(짝 카드에서) · 에이전트 작업함 ──
await focus(p1);
const before8 = { bp: (await bpReqs('DUAL-1')).length, hw: (await hwReqs('DUAL-1')).length, ids: (await cards(p1, 'DUAL-1')).map((x) => x.id) };
await main.ev(`(document.querySelector('#msg-${cA1?.id} button[title^="재생성"]') || { click() {} }).click(), 1`);
await waitFor(() => bpReqs('DUAL-1'), (r) => r.length >= before8.bp + 1, 30000);
await sleep(3000);
const c8a = (await cards(p1, 'DUAL-1')).filter((x) => !before8.ids.includes(x.id));
const bpAll8 = await bpReqs('DUAL-1');
ok('8-1 2.6 짝 카드 재생성 → BytePlus 1번만(알리바바 0) · 새 카드 1장 2.6 · pair 없음 · 동시 생성은 짝 그대로(HappyWan)', bpAll8.length === before8.bp + 1 && (await hwReqs('DUAL-1')).length === before8.hw
  && c8a.length === 1 && c8a[0].model === S26 && !c8a[0].pair && await dualOf(p1) === HW, { c8a, dual: await dualOf(p1) });
ok('8-1 재생성 BytePlus 몸통 = 그때 짝으로 보낸 몸통(서명 주소 · 표지 빼고)', norm(bpAll8[bpAll8.length - 1], 'DUAL-1') === norm(bpAll8[0], 'DUAL-1'), bodyDiff(bpAll8[0], bpAll8[bpAll8.length - 1], 'DUAL-1'));
await settle(p1, 'DUAL-1', before8.ids.length + 1);
await sleep(1600);
const ids8b = (await cards(p1, 'DUAL-1')).map((x) => x.id), w8b = await warnCount();
await main.ev(`(document.querySelector('#msg-${cB1?.id} button[title^="재생성"]') || { click() {} }).click(), 1`);
await waitFor(() => hwReqs('DUAL-1'), (r) => r.length >= before8.hw + 1, 30000);
await sleep(3000);
const c8b = (await cards(p1, 'DUAL-1')).filter((x) => !ids8b.includes(x.id)), st8b = await stOf(p1), w8bs = (await warnsFrom(w8b)).map(unTag);
ok('8-1 HappyWan 짝 카드 재생성 → 알리바바 1번만(BytePlus 그대로) · 새 카드 HappyWan · pair 없음', (await hwReqs('DUAL-1')).length === before8.hw + 1 && (await bpReqs('DUAL-1')).length === before8.bp + 1
  && c8b.length === 1 && c8b[0].model === HW && !c8b[0].pair, { c8b });
const hwAll8 = await hwReqs('DUAL-1');
ok('8-1 재생성 알리바바 몸통 = 그때 짝으로 보낸 HappyWan 몸통(첫 모델 2.6 설정이 섞이지 않음)', norm(hwAll8[hwAll8.length - 1], 'DUAL-1') === norm(hwAll8[0], 'DUAL-1'), bodyDiff(hwAll8[0], hwAll8[hwAll8.length - 1], 'DUAL-1'));
ok('8-1 그 뒤 작성 칸 = 짝 그대로(첫 모델 2.6 · 둘째 HappyWan) — 맞바꾸지 않음', st8b.a === S26 && st8b.d === HW, { st8b, w8bs });
// 혼자 보낸 카드(방금 재생성한 2.6 한 편) 재사용 → 동시 생성 끔 · 알림
const r8s = await reuse(p1, c8a[0]?.id);
ok('8-1 혼자 보낸 카드 재사용 → 동시 생성 끔 · 알림 "한 모델로 만들었어요" · 보내지 않음', r8s.a === S26 && r8s.d === '' && r8s.warns.some((m) => /동시 생성 끔 — 이 영상은 한 모델로 만들었어요/.test(m)) && r8s.sent === 0, r8s);
// 에이전트 작업함 — 동시 생성이 켜진 프로젝트여도 한 모델
const pAg = await newProject('DUALAG');
await setS(pAg, { mode: 'text_to_video' }); await panelClear(pAg); await setDual(pAg, HW);
const fitAg = await S(`const p = S.getState().projects.find(x => x.id === ${J(pAg)}); return JSON.stringify(M.dualFit(p.settings, ${J(HW)}, p.assets, { allow4k: true }).reasons);`).then(JSON.parse);
const job = await post('/api/agent/jobs', { manual, projectId: pAg, prompt: 'DUAL-AG 바닷가를 걷는 사람', settings: { model: S26, mode: 'text_to_video', resolution: '720p', ratio: '16:9', duration: 5 } });
await waitFor(() => bpReqs('DUAL-AG'), (r) => r.length >= 1, 60000);
const jEnd = await waitFor(async () => (await (await fetch(API + '/api/agent/jobs/' + job.j?.id)).json()), (s) => s.status === 'done' || s.status === 'failed', 90000, 1000);
const cAg = await cards(pAg, 'DUAL-AG');
ok('8-2 에이전트 작업(동시 생성 켜진 프로젝트 · 둘이 맞는 설정) → BytePlus 1 · 알리바바 0 · 카드 1 · pair 없음 · 동시 생성 값은 그대로', fitAg.length === 0 && job.st === 200 && (await bpReqs('DUAL-AG')).length === 1 && (await hwReqs('DUAL-AG')).length === 0
  && cAg.length === 1 && !cAg[0].pair && jEnd?.status === 'done' && await dualOf(pAg) === HW, { st: job.st, err: job.j?.error, fitAg, cAg, status: jEnd?.status });

// ── 11. 둘째 모델만의 칸(12/18 사용자 "FHD 로 뽑고 싶은데 1080p 로 통일이 안 되고 4K 를 해야지만 H3 2K") — 해상도 · 형식 · HDR 을 B 칸에서 따로 ──
// 11-1 모든 쌍 × 모드 × A 해상도 × B 해상도 · 형식 · HDR 고르기 — 고른 값이 그대로 나가고, 같아야 하는 칸(모드 · 길이 · 비율)은 안 흔들림 · 안 고르면 예전 기본
const all11 = await S(`const models = M.MODELS.filter(m => !m.soon && !['gemini', 'kling'].includes(M.modelProvider(m.id)) && m.id !== 'magi-2').map(m => m.id);
  const bad = []; let n = 0;
  for (const A of models) for (const B of models) { if (A === B) continue;
    for (const mode of M.modelModes(A)) for (const ra of M.allowedResolutions(A, true)) for (const fa of [undefined, ...M.modelOutputFormatsAt(A, ra)]) {
      const a = { ...M.defaultSettings, model: A, mode, resolution: ra, ratio: M.modelRatiosFor(A, mode)[0], duration: Math.max(4, M.modelDurationRange(A)[0]), output_format: fa, dynamic_range: undefined };
      const base = M.dualFit(a, B, [], { allow4k: true });
      const defRes = M.clampResolution(B, ra, true);
      if (base.settings.resolution !== defRes) bad.push(['기본 해상도', A, B, ra, base.settings.resolution, defRes]);
      const sameMaker = M.modelProvider(A) === M.modelProvider(B);
      const fb = M.resolveOutputFormat(B, base.settings.output_format, base.settings.resolution), fDef = M.resolveOutputFormat(B, undefined, base.settings.resolution);
      if (!sameMaker && fb !== fDef) bad.push(['다른 회사 형식 따라감', A, B, fa, fb, fDef]);
      if (base.settings.dynamic_range) bad.push(['HDR 이 저절로', A, B, ra]);
      for (const rb of M.allowedResolutions(B, true)) for (const fbp of [undefined, ...M.modelOutputFormatsAt(B, rb)]) for (const hp of [undefined, 'sdr', 'hdr']) {
        n++;
        const fit = M.dualFit(a, B, [], { allow4k: true }, { resolution: rb, output_format: fbp, dynamic_range: hp });
        const b = fit.settings;
        if (b.resolution !== rb) bad.push(['고른 해상도', A, B, rb, b.resolution]);
        const fOut = M.resolveOutputFormat(B, b.output_format, b.resolution);
        if (!M.modelOutputFormatsAt(B, b.resolution).includes(fOut) && M.modelOutputFormatsAt(B, b.resolution).length) bad.push(['못 받는 형식', A, B, rb, fOut]);
        if (fbp && fOut !== fbp) bad.push(['고른 형식', A, B, rb, fbp, fOut]);
        if ((b.dynamic_range === 'hdr') !== (hp === 'hdr' && M.modelHdrAt(B, rb))) bad.push(['HDR', A, B, rb, hp, b.dynamic_range]);
        if (b.mode !== base.settings.mode || b.duration !== base.settings.duration || (!fit.reasons.length && b.ratio !== base.settings.ratio)) bad.push(['같아야 하는 칸이 흔들림', A, B, rb]);
        if (JSON.stringify(fit.reasons) !== JSON.stringify(base.reasons) && !/비율/.test(fit.reasons[0] || '')) bad.push(['막힘이 달라짐', A, B, rb, fit.reasons[0], base.reasons[0]]);
      }
    }
  }
  return JSON.stringify({ n, bad: bad.slice(0, 12), nb: bad.length });`).then(JSON.parse);
ok('11-1 모든 쌍 · 모드 · 해상도 · 형식 · HDR 고르기: 고른 값 그대로 · 안 고르면 예전 기본(한 칸 내림) · 다른 회사 형식은 안 따라감 · HDR 저절로 안 켜짐 · 모드 · 길이 · 비율 안 흔들림',
  all11.n > 1000 && all11.nb === 0, all11);
// 11-2 화면 — Seedance 2.6 1080p + MiniMax H3: B 해상도 칸 기본 768p · 목록 768p · 2K · 2K 를 고르면 B 만 2K(A 는 1080p)
const p11 = await newProject('DUALPICK');
await setS(p11, { mode: 'text_to_video', resolution: '1080p', output_format: undefined }); await panelClear(p11); await setDual(p11, H3); await focus(p11);
const ownRes = () => main.ev(`(() => { const b = document.querySelector('[data-dual-res] button'); return b ? b.textContent.trim() : ''; })()`);
const pickIn = (sel, name) => main.ev(`(async () => { const box = document.querySelector(${J(sel)}); const btn = box && box.querySelector('button'); if (!btn) return 'no-box'; btn.click(); await new Promise(r => setTimeout(r, 400));
  const o = [...box.querySelectorAll('button')].slice(1).find(x => x.textContent.trim() === ${J(name)}); if (!o) { const names = [...box.querySelectorAll('button')].slice(1).map(x => x.textContent.trim()); btn.click(); return 'no-opt:' + names.join('/'); } o.click(); await new Promise(r => setTimeout(r, 400)); return 'ok'; })()`);
const optNames = (sel) => main.ev(`(async () => { const box = document.querySelector(${J(sel)}); const btn = box && box.querySelector('button'); if (!btn) return '[]'; btn.click(); await new Promise(r => setTimeout(r, 400));
  const names = [...box.querySelectorAll('button')].slice(1).map(x => x.textContent.trim()); btn.click(); await new Promise(r => setTimeout(r, 300)); return JSON.stringify(names); })()`).then(JSON.parse);
const r112a = await waitFor(ownRes, (v) => !!v, 5000);
const n112 = await optNames('[data-dual-res]');
const pk112 = await pickIn('[data-dual-res]', '2K');
const st112 = await S(`const p = S.getState().projects.find(x => x.id === ${J(p11)}); return JSON.stringify({ pick: p.dualPick || null, a: p.settings.resolution, inSettings: 'dualPick' in p.settings });`).then(JSON.parse);
const sum112 = await waitFor(async () => ({ a: await txt('[data-dual-summary-line="a"]'), b: await txt('[data-dual-summary-line="b"]') }), (x) => /2K/.test(x.b), 5000);
ok('11-2 B 해상도 칸: 기본 768p · 목록 768p · 2K · 2K 고르면 dualPick 2k · A 는 1080p 그대로 · 요약 B 2K / A 1080p · 설정(usedSettings 자리)엔 안 들어감',
  r112a === '768p' && J(n112) === J(['768p', '2K']) && pk112 === 'ok' && st112.pick?.resolution === '2k' && st112.a === '1080p' && !st112.inSettings && /2K/.test(sum112.b) && /1080p/.test(sum112.a),
  { r112a, n112, pk112, st112, sum112 });
// 11-3 보내기 — BytePlus 1080p · MiniMax 2K · 카드 usedSettings 도 그 값
const b113 = await snap();
await typeSend(p11, 'DUAL-PICK 해 질 녘 바닷가를 달리는 개');
const bp113 = (await waitFor(() => bpReqs('DUAL-PICK'), (r) => r.length >= 1, 30000))[0];
const mm113 = (await waitFor(() => mmReqs('DUAL-PICK'), (r) => r.length >= 1, 30000))[0];
await settle(p11, 'DUAL-PICK', 2);
const us113 = await S(`const pr = S.getState().projects.find(x => x.id === ${J(p11)}); return JSON.stringify(pr.messages.filter(m => m.role === 'system' && (m.promptText || '').includes('DUAL-PICK')).map(m => ({ model: m.usedSettings?.model, res: m.usedSettings?.resolution, pair: !!m.pair })));`).then(JSON.parse);
ok('11-3 보내면 BytePlus resolution 1080p · MiniMax resolution 2K · 카드 둘 다 짝 · usedSettings 1080p / 2k',
  bp113?.resolution === '1080p' && mm113?.resolution === '2K' && us113.length === 2 && us113.every((x) => x.pair) && us113.some((x) => x.model === S26 && x.res === '1080p') && us113.some((x) => x.model === H3 && x.res === '2k'),
  { bpRes: bp113?.resolution, mmRes: mm113?.resolution, us113, b113 });
// 11-4 A 해상도를 바꿔도 B 의 고른 값은 그대로 · B 모델을 바꾸면 고른 값은 지워짐(다른 모델 값)
await S(`S.getState().updateProjectSettings(${J(p11)}, { resolution: '720p' }); return 1;`); await sleep(500);
const r114a = await ownRes();
await setDual(p11, HW); await sleep(500);
const st114 = await S(`const p = S.getState().projects.find(x => x.id === ${J(p11)}); return JSON.stringify({ pick: p.dualPick || null, d: p.dualModel });`).then(JSON.parse);
const r114b = await ownRes();
ok('11-4 A 를 720p 로 내려도 B(H3)는 2K 그대로 · B 를 HappyWan 으로 바꾸면 고른 값 지움 · B 해상도 = A 720p', r114a === '2K' && st114.d === HW && !st114.pick && r114b === '720p', { r114a, st114, r114b });
// 11-5 형식 — A Seedance mov(직접 고름) + B HappyWan: B 는 HappyWan 기본 mp4(mov = ProRes 1GB 로 안 따라감) · B 칸에서 mov 를 고르면 그때만
await S(`S.getState().updateProjectSettings(${J(p11)}, { output_format: 'mov', resolution: '1080p' }); return 1;`); await sleep(500);
const f115a = await main.ev(`(() => { const b = document.querySelector('[data-dual-fmt] button'); return b ? b.textContent.trim() : ''; })()`);
const fit115a = await S(`const p = S.getState().projects.find(x => x.id === ${J(p11)}); const f = M.dualFit(p.settings, p.dualModel, p.assets, { allow4k: true }, p.dualPick); return M.resolveOutputFormat(f.settings.model, f.settings.output_format, f.settings.resolution);`);
const pk115 = await pickIn('[data-dual-fmt]', 'mov');
const fit115b = await S(`const p = S.getState().projects.find(x => x.id === ${J(p11)}); const f = M.dualFit(p.settings, p.dualModel, p.assets, { allow4k: true }, p.dualPick); return M.resolveOutputFormat(f.settings.model, f.settings.output_format, f.settings.resolution);`);
ok('11-5 A Seedance mov + B HappyWan → B 기본 mp4(ProRes mov 로 안 따라감) · B 칸에서 mov 를 고르면 mov', f115a === 'mp4' && fit115a === 'mp4' && pk115 === 'ok' && fit115b === 'mov', { f115a, fit115a, pk115, fit115b });
// 11-6 HDR — B HappyWan Prime: B 4K 에서만 HDR 칸 · 켜면 B 만 hdr · B 를 1080p 로 내리면 칸이 사라지고 hdr 도 안 나감
await setDual(p11, 'happywan-prime'); await sleep(500);
const h116a = await q('[data-dual-hdr]');
const pk116 = await pickIn('[data-dual-res]', '4K');
const h116b = await waitFor(() => q('[data-dual-hdr]'), (v) => v, 4000);
await click('[data-dual-hdr-option="hdr"]'); await sleep(400);
const fit116 = await S(`const p = S.getState().projects.find(x => x.id === ${J(p11)}); const f = M.dualFit(p.settings, p.dualModel, p.assets, { allow4k: true }, p.dualPick); return JSON.stringify({ res: f.settings.resolution, hdr: f.settings.dynamic_range || '', aHdr: p.settings.dynamic_range || '' });`).then(JSON.parse);
await pickIn('[data-dual-res]', '1080p');
const h116c = await q('[data-dual-hdr]');
const fit116c = await S(`const p = S.getState().projects.find(x => x.id === ${J(p11)}); const f = M.dualFit(p.settings, p.dualModel, p.assets, { allow4k: true }, p.dualPick); return f.settings.dynamic_range || '';`);
ok('11-6 B Prime: 1080p 엔 HDR 칸 없음 · B 4K 고르면 생김 · 켜면 B 만 hdr(A 는 그대로) · B 를 1080p 로 내리면 칸 사라지고 hdr 안 나감',
  !h116a && pk116 === 'ok' && h116b && fit116.res === '4k' && fit116.hdr === 'hdr' && !fit116.aHdr && !h116c && fit116c === '', { h116a, pk116, h116b, fit116, h116c, fit116c });
await setDual(p11, undefined);

// ── 12. 짝 카드 가져오기 = 보낸 그대로(12/20) ──
// 12-0 모든 쌍 · 모드 · A 해상도 · 형식 × B 해상도 · 형식 · HDR · Draft 고르기 — 보낸 값(usedSettings)으로 되살리고 다시 맞추면 두 모델 모두 같은 값이 나감
const rt12 = await S(`const models = M.MODELS.filter(m => !m.soon && !['gemini', 'kling'].includes(M.modelProvider(m.id)) && m.id !== 'magi-2').map(m => m.id);
  const sentOf = (x) => { const c = M.applyTaskConstraints(x.model, x.mode, { ...x }); const mm = M.MODELS.find(m => m.id === c.model);
    if (M.modelAudioAlways(c.model)) c.generate_audio = true; if (mm && mm.noLastFrame) c.return_last_frame = false;
    c.resolution = M.clampResolution(c.model, c.resolution, true);
    if (c.output_format) c.output_format = M.resolveOutputFormat(c.model, c.output_format, c.resolution);
    if (!M.modelHdrAt(c.model, c.resolution)) delete c.dynamic_range; else c.dynamic_range = c.dynamic_range === 'hdr' ? 'hdr' : 'sdr';
    if (!M.ratioFitsAt(c.model, c.mode, c.resolution, c.ratio)) c.ratio = '16:9';
    return c; };
  const sortK = (o) => JSON.stringify(Object.keys(o).filter(k => o[k] !== undefined).sort().map(k => [k, o[k]]));
  // 되살리기 = ChatArea cardSettings + applyReuse: 저장된 카드 기록(JSON — 빈 칸 사라짐)을 흐트러진 작성 칸 위에 병합 · 형식 · HDR 은 칸째로
  const scrambled = { ...M.defaultSettings, output_format: 'mov', dynamic_range: 'hdr', generate_audio: false, return_last_frame: true, resolution: '4k', ratio: '9:16', duration: 12 };
  const back = (used0, curRes) => { const used = JSON.parse(JSON.stringify(used0)); let r = { ...scrambled, ...used, output_format: used.output_format, dynamic_range: used.dynamic_range }; if (used.draft) r.resolution = M.modelResolutions(used.model).includes(curRes) ? curRes : (M.MODELS.find(m => m.id === used.model).defaults || {}).resolution || '720p';
    r.draft = !!used.draft; if (r.dynamic_range && !M.modelHdrAt(r.model, r.resolution)) r.dynamic_range = undefined; return r; };
  const bad = []; let n = 0;
  for (const A of models) for (const B of models) { if (A === B) continue;
    for (const mode of M.modelModes(A)) for (const ra of [...M.allowedResolutions(A, true), ...(M.modelSupportsDraft(A) ? ['DRAFT'] : [])]) for (const fa of [undefined, ...M.modelOutputFormatsAt(A, ra === 'DRAFT' ? '480p' : ra)]) {
      const a = { ...M.defaultSettings, model: A, mode, resolution: ra === 'DRAFT' ? '1080p' : ra, draft: ra === 'DRAFT' ? true : (M.modelSupportsDraft(A) ? false : undefined), ratio: M.modelRatiosFor(A, mode)[0], duration: Math.max(4, M.modelDurationRange(A)[0]), output_format: fa, dynamic_range: M.modelHdrAt(A, ra) ? 'hdr' : undefined };
      for (const rb of [undefined, ...M.allowedResolutions(B, true)]) for (const fb of [undefined, ...M.modelOutputFormatsAt(B, rb || '720p')]) for (const hp of [undefined, 'hdr']) for (const dp of M.modelSupportsDraft(B) ? [undefined, true] : [undefined]) {
        const pick = { resolution: rb, output_format: fb, dynamic_range: hp, draft: dp };
        const fit = M.dualFit(a, B, [], { allow4k: true }, pick);
        if (fit.reasons.length) continue;   // 못 보낸 조합은 가져올 것도 없다
        n++;
        const usedA = sentOf(a), usedB = sentOf(fit.settings);
        const a2 = back(usedA, '720p');
        if (M.durationLockedFor(A, usedA.mode) && !M.durationLockedFor(B, usedB.mode) && usedB.duration > 0) a2.duration = usedB.duration;   // ChatArea pairSourceOf aPatch
        if (M.ratioLockedFor(A, usedA.mode) && !M.ratioLockedFor(B, usedB.mode) && usedB.ratio) a2.ratio = usedB.ratio;
        const fit2 = M.dualFit(a2, B, [], { allow4k: true }, M.dualPickFromSent(usedB));
        const sa = sentOf(a2), sb = sentOf(fit2.settings);
        if (fit2.reasons.length) bad.push(['다시 맞추면 막힘', A, B, mode, ra, JSON.stringify(pick), fit2.reasons[0]]);
        else if (sortK(sa) !== sortK(usedA)) bad.push(['첫 모델 값이 다름', A, B, mode, ra, JSON.stringify(pick), sortK(usedA), sortK(sa)]);
        else if (sortK(sb) !== sortK(usedB)) bad.push(['둘째 모델 값이 다름', A, B, mode, ra, JSON.stringify(pick), sortK(usedB), sortK(sb)]);
      }
    }
  }
  return JSON.stringify({ n, nb: bad.length, bad: bad.slice(0, 8) });`).then(JSON.parse);
ok('12-0 모든 쌍 · 모드 · 해상도 · 형식 · HDR · Draft: 보낸 값으로 되살려 다시 맞추면 두 모델 모두 그때와 같은 값이 나감', rt12.n > 1000 && rt12.nb === 0, rt12);
// 12-1 레퍼런스(사진 2 · 영상 1) + 2.6 1080p mov + HappyWan(고름: 720p · mp4) → 보냄 → 작성 칸을 흐트러뜨림 → HappyWan(둘째) 카드에서 가져오기 → 다시 보냄 = 같은 몸통
const p12 = await newProject('DUALRT');
await setS(p12, { resolution: '1080p', output_format: 'mov' }); await refs3(p12); await setDual(p12, HW); await focus(p12);
await S(`S.getState().setDualPick(${J(p12)}, { resolution: '720p', output_format: 'mp4' }); return 1;`);
const b121 = await snap();
await typeSend(p12, PROMPT('DUAL-RT'));
const bp121 = (await waitFor(() => bpReqs('DUAL-RT'), (r) => r.length >= 1, 60000))[0];
const hw121 = (await waitFor(() => hwReqs('DUAL-RT'), (r) => r.length >= 1, 60000))[0];
await settle(p12, 'DUAL-RT', 2);
const c121 = await cards(p12, 'DUAL-RT');
const cHW = c121.find((x) => x.model === HW), cSD = c121.find((x) => x.model === S26);
ok('12-1 보냄: BytePlus 1080p · 알리바바 720p · 카드 2(짝)', bp121?.resolution === '1080p' && /720/i.test(J(hw121?.parameters || {})) && !!cHW?.pair && cHW?.pair?.id === cSD?.pair?.id, { bpRes: bp121?.resolution, hwParams: hw121?.parameters, c121 });
const assets121 = await S(`return JSON.stringify(S.getState().projects.find(x => x.id === ${J(p12)}).assets.map(a => a.cacheId));`).then(JSON.parse);
// 흐트러뜨림 — 720p · mp4 · 레퍼런스 비움 · 둘째 H3 · 작성 칸 비움
await setS(p12, { resolution: '720p', output_format: 'mp4' }); await panelClear(p12); await setDual(p12, H3);
await main.ev(`(() => { const ed = document.querySelector('[contenteditable="true"]'); ed.innerHTML = ''; ed.dispatchEvent(new Event('input', { bubbles: true })); return 1; })()`);
await sleep(500);
const r121 = await reuse(p12, cHW?.id);
const st121 = await S(`const p = S.getState().projects.find(x => x.id === ${J(p12)}); return JSON.stringify({ a: p.settings.model, res: p.settings.resolution, fmt: p.settings.output_format, mode: p.settings.mode, d: p.dualModel || '', pick: p.dualPick || null, assets: p.assets.map(a => a.cacheId) });`).then(JSON.parse);
ok('12-1 HappyWan(둘째) 카드에서 가져오기 → 첫 모델 2.6 · 1080p · mov · 레퍼런스 3(같은 파일 · 순서) · 둘째 HappyWan · 고른 값 720p · mp4 · 알림 · 보내지 않음',
  st121.a === S26 && st121.res === '1080p' && st121.fmt === 'mov' && st121.mode === 'multimodal_reference' && J(st121.assets) === J(assets121) && st121.d === HW
  && st121.pick?.resolution === '720p' && st121.pick?.output_format === 'mp4' && r121.warns.some((m) => /그때 보낸 값 그대로/.test(m)) && r121.sent === 0, { st121, assets121, r121 });
const sum121 = await waitFor(async () => ({ a: await txt('[data-dual-summary-line="a"]'), b: await txt('[data-dual-summary-line="b"]') }), (x) => !!x.a && !!x.b, 5000);
ok('12-1 요약 줄 = 그때 값(2.6 · 1080p · mov / HappyWan · 720p · mp4)', /1080p/.test(sum121.a) && /mov/.test(sum121.a) && /720p/.test(sum121.b) && /mp4/.test(sum121.b), sum121);
// 다시 보냄(가져온 작성 칸 그대로 Enter)
await focus(p12);
await main.ev(`(() => { const ed = document.querySelector('[contenteditable="true"]'); ed.focus(); ed.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); return 1; })()`);
const bp122 = await waitFor(() => bpReqs('DUAL-RT'), (r) => r.length >= 2, 60000);
const hw122 = await waitFor(() => hwReqs('DUAL-RT'), (r) => r.length >= 2, 60000);
await settle(p12, 'DUAL-RT', 4);
ok('12-1 가져온 그대로 다시 보내면 BytePlus 몸통 = 처음 몸통(서명 주소 · 표지 빼고)', bp122.length === 2 && norm(bp122[1], 'DUAL-RT') === norm(bp122[0], 'DUAL-RT'), { n: bp122.length, diff: bodyDiff(bp122[0], bp122[1], 'DUAL-RT') });
ok('12-1 가져온 그대로 다시 보내면 알리바바 몸통 = 처음 몸통', hw122.length === 2 && norm(hw122[1], 'DUAL-RT') === norm(hw122[0], 'DUAL-RT'), { n: hw122.length, diff: bodyDiff(hw122[0], hw122[1], 'DUAL-RT') });
// 12-2 2.5 가 둘째: 안 고르면 최종(예전엔 2.5 기본 Draft 480p 로 나감) · B 칸 'Draft' 를 고르면 그때만 · Draft 카드에서 가져와 다시 보내면 같은 몸통
const S25 = await S(`return M.MODELS.find(m => m.draftMode === true).id;`);
await setS(p12, { mode: 'text_to_video', resolution: '720p' }); await panelClear(p12); await setDual(p12, S25); await focus(p12);
const fit122 = await S(`const p = S.getState().projects.find(x => x.id === ${J(p12)}); const f = M.dualFit(p.settings, p.dualModel, p.assets, { allow4k: true }, p.dualPick); return JSON.stringify({ draft: M.draftEffective(f.settings.model, f.settings.draft), res: f.settings.resolution, why: f.reasons[0] || '' });`).then(JSON.parse);
const n122 = await optNames('[data-dual-res]');
const sumD0 = await txt('[data-dual-summary-line="b"]');
const pk122 = await pickIn('[data-dual-res]', 'Draft');
const sumD1 = await waitFor(() => txt('[data-dual-summary-line="b"]'), (v) => /Draft/.test(v), 4000);
ok('12-2 둘째 2.5: 안 고르면 Draft 아님(720p 최종) · 해상도 목록 끝에 Draft · 고르면 요약 "Draft 480p"',
  !fit122.draft && fit122.res === '720p' && !fit122.why && n122[n122.length - 1] === 'Draft' && !/Draft/.test(sumD0) && pk122 === 'ok' && /Draft 480p/.test(sumD1), { fit122, n122, sumD0, pk122, sumD1 });
await typeSend(p12, 'DUAL-DR 해 질 녘 바닷가를 달리는 개');
const dr1 = await waitFor(() => bpReqs('DUAL-DR'), (r) => r.length >= 2, 60000);
await settle(p12, 'DUAL-DR', 2);
const b25 = dr1.find((x) => x.model === S25), b26 = dr1.find((x) => x.model === S26);
ok('12-2 보냄: 2.5 몸통 draft · 480p / 2.6 몸통 720p · draft 없음', b25?.draft === true && b25?.resolution === '480p' && b26?.resolution === '720p' && !b26?.draft, { b25: b25 && { draft: b25.draft, res: b25.resolution }, b26: b26 && { draft: b26.draft, res: b26.resolution } });
const cDR = (await cards(p12, 'DUAL-DR')).find((x) => x.model === S25);
await setDual(p12, HW); await setS(p12, { mode: 'text_to_video', resolution: '1080p' }); await sleep(400);
const r122 = await reuse(p12, cDR?.id);
ok('12-2 2.5 Draft(둘째) 카드에서 가져오기 → 첫 모델 2.6 720p · 둘째 2.5 · 고른 값 Draft', r122.a === S26 && r122.res === '720p' && r122.d === S25 && r122.pick?.draft === true, r122);
await focus(p12);
await main.ev(`(() => { const ed = document.querySelector('[contenteditable="true"]'); ed.focus(); ed.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); return 1; })()`);
const dr2 = await waitFor(() => bpReqs('DUAL-DR'), (r) => r.length >= 4, 60000);
await settle(p12, 'DUAL-DR', 4);
const by = (arr, m) => arr.filter((x) => x.model === m);
ok('12-2 다시 보내면 2.5 · 2.6 몸통 모두 처음과 같음', dr2.length === 4 && norm(by(dr2, S25)[1], 'DUAL-DR') === norm(by(dr2, S25)[0], 'DUAL-DR') && norm(by(dr2, S26)[1], 'DUAL-DR') === norm(by(dr2, S26)[0], 'DUAL-DR'),
  { s25: bodyDiff(by(dr2, S25)[0], by(dr2, S25)[1], 'DUAL-DR'), s26: bodyDiff(by(dr2, S26)[0], by(dr2, S26)[1], 'DUAL-DR') });
// 12-3 짝 카드가 없을 때(지운 경우) — 첫 카드만 있으면 둘째 모델은 이름만(값 기본) · 알림 / 둘째 카드만 있으면 그 카드 하나로 · 동시 생성 끔 · 알림
const p123 = await newProject('DUALMISS');
await S(`const A = { ...M.defaultSettings, model: ${J(S26)}, mode: 'text_to_video', resolution: '1080p', ratio: '16:9', duration: 5, output_format: 'mp4', draft: false };
  const B = { ...A, model: ${J(H3)}, resolution: '2k', output_format: undefined, draft: undefined };
  S.getState().addMessage(${J(p123)}, { role: 'system', status: 'succeeded', promptText: 'DUAL-MISS-A', promptHtml: 'DUAL-MISS-A', usedSettings: A, usedAssets: [], pair: { id: 'pair-miss-a', models: [${J(S26)}, ${J(H3)}] }, taskId: 'miss-a' });
  S.getState().addMessage(${J(p123)}, { role: 'system', status: 'succeeded', promptText: 'DUAL-MISS-B', promptHtml: 'DUAL-MISS-B', usedSettings: B, usedAssets: [], pair: { id: 'pair-miss-b', models: [${J(S26)}, ${J(H3)}] }, taskId: 'miss-b' });
  return 1;`);
const mid = await S(`const p = S.getState().projects.find(x => x.id === ${J(p123)}); return JSON.stringify({ a: p.messages.find(m => m.taskId === 'miss-a').id, b: p.messages.find(m => m.taskId === 'miss-b').id });`).then(JSON.parse);
await setS(p123, { mode: 'text_to_video', resolution: '720p' }); await setDual(p123, HW); await focus(p123);
const r123a = await reuse(p123, mid.a);
ok('12-3 첫 카드만 있음 → 첫 모델 2.6 1080p · 둘째 H3 · 고른 값 없음(기본) · 알림 "두 번째 모델 값은 기본"', r123a.a === S26 && r123a.res === '1080p' && r123a.d === H3 && !r123a.pick && r123a.warns.some((m) => /두 번째 모델 값은 기본/.test(m)), r123a);
const r123b = await reuse(p123, mid.b);
ok('12-3 둘째 카드만 있음 → 그 카드 하나로(H3 2K) · 동시 생성 끔 · 알림', r123b.a === H3 && r123b.res === '2k' && r123b.d === '' && r123b.warns.some((m) => /이 카드 하나로 불러왔어요/.test(m)), r123b);
await S(`S.getState().deleteProject(${J(p123)}); return 1;`);

// ── 10. 짝 표시는 제공처까지 안 감(헤더) · 화면 오류 0 ──
ok('10 x-seedance-pair 헤더가 가짜 제공처에 닿은 적 없음(앱 서버에서 멈춤)', (await rows()).hdr.length === 0, (await rows()).hdr);
// R2 붙잡기 — 보낸 짝마다 붙잡고(파일 3) · 놓기('end')는 붙잡기 답이 온 뒤에 나감
const holds = await main.ev(`JSON.stringify(window.__holds)`).then(JSON.parse);
const pairsSent = [cA1, c3[0], a4, a9].map((c) => c?.pair?.id).filter(Boolean);
const holdOk = pairsSent.map((pid) => { const hs = holds.filter((h) => h.id.startsWith(pid + '-')); const on = hs.filter((h) => !h.rel), off = hs.filter((h) => h.rel === 'end');
  return { pid, on: on.length, off: off.length, n: on.map((h) => h.n), order: on.length > 0 && off.length === on.length && off.every((r) => on.every((h) => h.t1 > 0 && h.t1 <= r.t0)) }; });
ok('10 R2 붙잡기: 짝마다 붙잡기(파일 3) → 놓기(end) · 놓기는 붙잡기가 닿은 뒤', holdOk.length === 4 && holdOk.every((h) => h.order && h.n.every((n) => n === 3)), holdOk);
const er = await main.ev(`JSON.stringify(window.__errs)`).then(JSON.parse);
ok('10 시험 내내 화면의 잡히지 않은 오류 0', er.length === 0, er);

await done();
