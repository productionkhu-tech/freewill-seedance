// 큰 영상 · mov · 4K HDR 재생(26.12.18 c865d34) — 사본 모양(8비트 High 4:2:0 · HDR 톤매핑) · 카드가 정말 프레임을 푼다 · /preview 머리 ·
// 사본 기다리기 · 느리게 끊기는 원본 이어받기 · 썸네일 자리 줄 경쟁 · /api/download 끊김 · 보관 포기(409 · 다시 시도) · 화면 오류 0.
// 시험 앱 · 가짜 알리바바(HappyWan) · 가짜 NCP(fakes/byteplus.mjs — state.slowCut · /__slowcut). 과금 없음.
import P from '../lib/ports.mjs';
import path from 'node:path'; import fs from 'node:fs'; import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { connect } from '../lib/cdp.mjs';
import { ok, done } from '../lib/t.mjs';
import { FIX } from '../lib/fixtures.mjs';
import { DATA, REPO } from '../lib/app.mjs';
const API = P.API, FAKE = P.FAKE, HOOK = P.HOOK;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ── 픽스처(번들 ffmpeg — 앱과 같은 것). clips 밖 bv/ 에 — 다른 시험의 결과로 섞이지 않게. 가짜는 '../bv/…' 로 낸다 ──
const FF0 = path.join(REPO, 'node_modules', '@ffmpeg-installer', 'win32-x64', 'ffmpeg.exe');
const FF = fs.existsSync(FF0) ? FF0 : 'ffmpeg';
const BV = path.join(FIX, 'bv'), BVV = '1';
const ff = (...a) => execFileSync(FF, ['-v', 'error', '-y', ...a], { stdio: ['ignore', 'ignore', 'inherit'] });
if (!fs.existsSync(path.join(BV, '.v')) || fs.readFileSync(path.join(BV, '.v'), 'utf8') !== BVV) {
  fs.mkdirSync(BV, { recursive: true });
  // ProRes 4444 · 12비트 4:4:4 · 소리 없음(HappyWan mov 와 같은 코덱 — 소리도 없으면 크롬은 아예 못 연다)
  ff('-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=24:d=2', '-c:v', 'prores_ks', '-profile:v', '4', '-pix_fmt', 'yuv444p12le', '-an', path.join(BV, 'prores-na.mov'));
  // HEVC Main10 · PQ(smpte2084) · bt2020 · 4K 1초(HappyWan Prime 4K HDR 모양)
  ff('-f', 'lavfi', '-i', 'testsrc2=size=3840x2160:rate=24:d=1', '-vf', 'format=yuv420p10le', '-c:v', 'libx265', '-preset', 'ultrafast',
    '-x265-params', 'colorprim=bt2020:transfer=smpte2084:colormatrix=bt2020nc:log-level=error', '-tag:v', 'hvc1',
    '-color_primaries', 'bt2020', '-color_trc', 'smpte2084', '-colorspace', 'bt2020nc', '-an', path.join(BV, 'hevc-pq-4k.mp4'));
  fs.writeFileSync(path.join(BV, '.v'), BVV);
}
const PRORES = path.join(BV, 'prores-na.mov'), HDR4K = path.join(BV, 'hevc-pq-4k.mp4');
// ffmpeg -i 만 주면 stderr 에 스트림 정보를 찍고 1 로 끝난다(transcode.ts probe 와 같은 길)
const probeAll = (f) => { try { execFileSync(FF, ['-hide_banner', '-i', f], { stdio: ['ignore', 'pipe', 'pipe'] }); return ''; } catch (e) { return String(e.stderr || ''); } };
const videoLine = (s) => (String(s).split(/\r?\n/).find((l) => /Stream #.*Video:/.test(l)) || '').trim();
const dimsOf = (l) => { const m = /\b(\d{2,5})x(\d{2,5})\b/.exec(l || ''); return m ? [+m[1], +m[2]] : [0, 0]; };
// 사본 = H.264 High · 8비트 4:2:0(yuv420p — 10le 아님) · 짧은 변 1080 이하
const proxyOk = (l) => { const [w, h] = dimsOf(l); return /Video: h264 \(High\)/.test(l) && /,\s*yuv420p[(,]/.test(l) && w > 0 && Math.min(w, h) <= 1080; };
const fx1 = probeAll(PRORES), fx2 = probeAll(HDR4K);
ok('0 픽스처: ProRes 4444 · yuv444p12le · 소리 없음', /prores \(4444\)/.test(videoLine(fx1)) && /yuv444p12le/.test(fx1) && !/Audio:/.test(fx1), videoLine(fx1));
ok('0 픽스처: HEVC Main 10 · PQ(smpte2084) · 3840x2160', /hevc \(Main 10\)/.test(videoLine(fx2)) && /smpte2084/.test(fx2) && /3840x2160/.test(fx2), videoLine(fx2));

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
const puts = async () => (await (await fetch(FAKE + '/__puts')).json());
const slowLog = async () => (await (await fetch(FAKE + '/__slowcut')).json());
const waitFor = async (fn, pred, ms = 60000, step = 500) => { let v; for (let t = 0; t < ms; t += step) { v = await fn().catch(() => undefined); if (pred(v)) return v; await sleep(step); } return v; };

for (let i = 0; i < 90; i++) { if (await S(`return S.getState().happywanOn === true;`)) break; await sleep(1000); }
const pid = (await cmd('project.create', { name: 'BIG ' + Date.now() % 100000, open: true }))?.result?.id;
const idle = (await cmd('project.create', { name: 'BIG 쉼 ' + Date.now() % 100000, open: false }))?.result?.id;
ok('프로젝트 둘(시험 · 카드를 내려 둘 빈 곳)', !!pid && !!idle, { pid, idle });
const show = (id) => S(`S.getState().setCurrentProjectId(${JSON.stringify(id)}); return 1;`);
const setS = (o) => S(`S.getState().updateProjectSettings(${JSON.stringify(pid)}, ${JSON.stringify({ model: 'happywan', mode: 'text_to_video', ratio: '16:9', resolution: '720p', duration: 5, output_count: 1, generate_audio: false, return_last_frame: false, output_format: 'mp4', dynamic_range: 'sdr', ...o })}); return 1;`);
const send = (text) => S(`const w = []; const pr = S.getState().projects.find(x => x.id === ${JSON.stringify(pid)}); await R.sendRequest({ projectId: pr.id, promptHtml: ${JSON.stringify(text)}, settings: pr.settings, assets: pr.assets }, { warn: (m) => w.push(m) }); return JSON.stringify(w);`).then(JSON.parse);
const cards = (tag) => S(`const pr = S.getState().projects.find(x => x.id === ${JSON.stringify(pid)}); return JSON.stringify(pr.messages.filter(m => m.role === 'system' && (m.promptText || '').includes(${JSON.stringify(tag)})).map(m => ({ id: m.id, st: m.status, task: m.taskId || '', err: (m.error || '').slice(0, 200), video: m.videoUrl || '' })));`).then(JSON.parse);
const started = async (tag) => (await waitFor(() => cards(tag), (c) => c?.[0]?.task, 30000))?.[0] || {};
const settle = async (tag, ms = 150000) => (await waitFor(() => cards(tag), (c) => c?.length >= 1 && c.every((x) => x.st === 'succeeded' || x.st === 'failed'), ms, 1000))?.[0];
// 카드가 쓰는 주소 그대로(playbackChain · posterSrcFor)
const urls = (msgId) => S(`const C = window.__CA || (window.__CA = await import('/src/components/ChatArea.tsx')); const pr = S.getState().projects.find(x => x.id === ${JSON.stringify(pid)}); const m = pr.messages.find(x => x.id === ${JSON.stringify(msgId)}); return JSON.stringify({ proxy: C.playbackSrcFor(m), master: C.mediaSrcFor(m), poster: C.posterSrcFor(m), origin: m.videoUrl || '' });`).then(JSON.parse);
// 가짜 작업의 결과 파일을 바꾸고(HappyWan 은 고를 수 없어 작업 표를 고쳐 쓴다), 그 보관 자리의 HEAD 크기를 답하게 한다
// (가짜 보관함은 HEAD 에 늘 404 라 보관이 '크기 불일치' 로 끝난다 — 이 자리만 크기를 알려 보관 완료 · 사본 만들기까지 가게).
const sizes = {};
const useClip = async (task, clip, size) => {
  const all = await (await fetch(FAKE + '/__tasks')).json();
  if (!task || !all[task]) return '';
  if (clip) all[task].clip = clip;
  sizes[`/fake/alibaba/EVK/${task}.mp4`] = size ?? fs.statSync(path.join(FIX, 'clips', all[task].clip)).size;
  await fakeSet({ tasks: all, sizes });
  return all[task].clip;
};
const findPut = (p, task, preview) => (p || []).find((x) => x.path.includes(task) && (preview ? x.path.endsWith('.preview.mp4') : /\.(mp4|mov)$/.test(x.path) && !x.path.endsWith('.preview.mp4')));
const PROBE = path.join(DATA, `slot${P.SLOT}`, 'bv-probe');
fs.mkdirSync(PROBE, { recursive: true });
const probePut = async (p) => {
  if (!p) return { line: '', why: 'no put' };
  const r = await fetch(FAKE + p);
  if (!r.ok) return { line: '', st: r.status };
  const f = path.join(PROBE, path.basename(p));
  fs.writeFileSync(f, Buffer.from(await r.arrayBuffer()));
  return { size: fs.statSync(f).size, line: videoLine(probeAll(f)) };
};

// 카드 모습 — 화면에서 읽는다. 지켜보기(watch)는 화면 안에서 250ms 마다 본 모습을 모은다(잠깐 스친 '보관 기간' 도 놓치지 않게).
await main.ev(`window.__bvCard = (id) => { const c = document.getElementById('msg-' + id); if (!c) return null; const w = c.querySelector('[data-wait-proxy]'), np = c.querySelector('[data-no-picture]'), f = c.querySelector('[data-fail-reason]'), v = c.querySelector('video'); return { wait: w ? w.getAttribute('data-wait-proxy') : '', np: !!np, npText: np ? np.textContent : '', fail: f ? f.getAttribute('data-fail-reason') : '', failText: f ? f.textContent : '', expired: /보관 기간/.test(c.textContent), video: !!v, vw: v ? v.videoWidth : -1 }; };
  window.__bvSeen = {}; window.__bvTimer = setInterval(() => { for (const [id, s] of Object.entries(window.__bvSeen)) { const x = window.__bvCard(id); if (!x) continue; const k = [x.wait ? 'wait:' + x.wait : x.np ? 'nopic' : '', x.fail ? 'fail:' + x.fail : '', x.expired ? 'expiredText' : '', x.video ? 'video' : ''].filter(Boolean).join(',') || 'empty'; if (!s.includes(k)) s.push(k); } }, 250); 1`);
const card = (id) => main.ev(`window.__bvCard(${JSON.stringify(id)})`);
const watch = (id) => main.ev(`(window.__bvSeen[${JSON.stringify(id)}] ||= [], 1)`);
const seenOf = (id) => main.ev(`JSON.stringify(window.__bvSeen[${JSON.stringify(id)}] || [])`).then(JSON.parse);
const inCard = (id, js) => main.ev(`(() => { const c = document.getElementById('msg-' + ${JSON.stringify(id)}); return c ? ${js} : null; })()`);
const view = async (id) => { for (let i = 0; i < 30; i++) { if (await inCard(id, `(c.scrollIntoView({ block: 'center' }), 1)`)) return true; await sleep(500); } return false; };
// 정말 푸나 — 틀어서 디코딩된 프레임 수(getVideoPlaybackQuality) · requestVideoFrameCallback. videoWidth 만으로는 모자란다(메타데이터만으로도 나온다).
const decodes = (id) => inCard(id, `(async () => { const v = c.querySelector('video'); if (!v) return { video: false };
  v.muted = true; await Promise.race([v.play().catch(() => {}), new Promise((r) => setTimeout(r, 6000))]);
  let rvfc = 0; if (v.requestVideoFrameCallback) await new Promise((r) => { const t = setTimeout(r, 5000); v.requestVideoFrameCallback(() => { rvfc++; clearTimeout(t); r(); }); });
  await new Promise((r) => setTimeout(r, 1500)); const q = v.getVideoPlaybackQuality();
  const out = { video: true, frames: q.totalVideoFrames, rvfc, w: v.videoWidth, h: v.videoHeight, t: +v.currentTime.toFixed(2), err: v.error ? v.error.code : 0, src: String(v.currentSrc || '').slice(0, 70) }; v.pause(); return out; })()`);
const mediaHdrs = (r) => { const h = (k) => r?.headers.get(k) || ''; const out = {}; if (/immutable/.test(h('cache-control'))) out.cc = h('cache-control'); if (h('etag') && !h('etag').startsWith('W/')) out.etag = h('etag'); for (const k of ['accept-ranges', 'content-range', 'last-modified']) if (h(k)) out[k] = h(k); if (/^video\//.test(h('content-type'))) out.ct = h('content-type'); return out; };
// 미디어 머리 = 원본(NCP · S3)에서 옮겨 싣는 것(server.ts MEDIA_HEADERS). Express 가 JSON 몸마다 붙이는 약한 ETag(W/"길이-해시")는 빼고 본다.
const played = (d) => !!d && d.video && (d.frames > 0 || d.rvfc > 0) && d.t > 0;

await fakeSet({ hwPendMs: 6000, hwRunMs: 1500, hwRefuse: 0, hw5xx: 0, slowCut: null, slowCutLog: [], previewPutDelayMs: 0 });

// ── 1 · 6. ProRes 4444(소리 없음) — 원본을 못 불러와도 '사본 만드는 중' 으로 기다리다(사본 올리기 20초 늦춤) 저절로 사본으로 바뀐다 ──
await fakeSet({ previewPutDelayMs: 20000 });
await setS({ model: 'happywan-prime', resolution: '1080p', output_format: 'mov' });
await show(pid);
await send('BV-PRORES 편집용 원본 소리 없음');
const a0 = await started('BV-PRORES');
ok('1-0 ProRes(소리 없음) 원본을 결과로 물림', !!(await useClip(a0.task, '../bv/prores-na.mov', fs.statSync(PRORES).size)), a0);
await watch(a0.id);
const a1 = await settle('BV-PRORES');
ok('1-0 카드 성공', a1?.st === 'succeeded', a1);
await view(a0.id);
const aw = await waitFor(() => card(a0.id), (v) => v && (v.np || v.fail), 90000);
ok('6 원본을 못 풀어도 막다른 실패가 아니라 사본 기다리기([data-no-picture] · data-wait-proxy · 사본 만드는 중)', !!aw?.np && !aw.fail && /재생용 사본을 만드는 중/.test(aw.npText), aw);
const pv0 = await fetch(API + `/api/media/${a0.task}/preview`, { headers: { Range: 'bytes=0-0' } });
const pv0j = await pv0.json().catch(() => null);
ok('2 사본이 아직 없으면 /preview 404 · Cache-Control no-store · 까닭(archive) 실림 · 원본 미디어 머리 없음', pv0.status === 404 && /no-store/.test(pv0.headers.get('cache-control') || '') && !Object.keys(mediaHdrs(pv0)).length && !!pv0j && 'archive' in pv0j,
  { st: pv0.status, cc: pv0.headers.get('cache-control'), media: mediaHdrs(pv0), j: pv0j });
const aPut = findPut(await waitFor(puts, (p) => !!findPut(p, a0.task, true), 240000, 1000), a0.task, true);
const aPr = await probePut(aPut?.path);
ok('1-1 ProRes 4444 의 사본(가짜 NCP 에 올라온 바이트) = H.264 High · yuv420p · 짧은 변 1080 이하', proxyOk(aPr.line), aPr);
const aSw = await waitFor(() => card(a0.id), (v) => v && v.video && !v.np && !v.fail, 150000, 1000);
ok('6 사본이 생기면 다시 시도를 누르지 않아도 저절로 영상으로 바뀜', !!aSw?.video && !aSw.np && !aSw.fail, aSw);
await view(a0.id);
const aDec = await decodes(a0.id);
ok('1-1 카드가 ProRes 의 사본을 정말 푼다(프레임 > 0 · 재생 시각이 흐름)', played(aDec), aDec);
const aSeen = await seenOf(a0.id);
ok('6 그동안 실패 화면([data-fail-reason]) · "보관 기간" 이 한 번도 안 뜸', aSeen.length > 0 && !aSeen.some((k) => /fail:|expiredText/.test(k)), aSeen);
const pv1 = await fetch(API + `/api/media/${a0.task}/preview`, { headers: { Range: 'bytes=0-1' } });
await pv1.arrayBuffer().catch(() => null);
ok('2 이 PC 에 남긴 사본(디스크) → 206 · Cache-Control 에 immutable', (pv1.status === 206 || pv1.status === 200) && /immutable/.test(pv1.headers.get('cache-control') || ''), { st: pv1.status, cc: pv1.headers.get('cache-control') });
const pvX = await fetch(API + `/api/media/bvnone${Date.now()}/preview`);
const pvXj = await pvX.json().catch(() => null);
ok('2 모르는 작업의 /preview → 404 · no-store · archive 칸(none)', pvX.status === 404 && /no-store/.test(pvX.headers.get('cache-control') || '') && pvXj?.archive === 'none', { st: pvX.status, cc: pvX.headers.get('cache-control'), j: pvXj });
await fakeSet({ previewPutDelayMs: 0 });

// ── 1. HEVC Main10 PQ 4K — 사본은 1080p · 8비트 · bt709 로 톤매핑. 카드는 사본이 생긴 뒤에 붙인다(첫 단 = 사본) ──
await setS({ model: 'happywan-prime', resolution: '4k', output_format: 'mp4', dynamic_range: 'hdr', duration: 5 });
await show(pid);
await send('BV-HDR 노을 진 바다 4K HDR');
const b0 = await started('BV-HDR');
await show(idle);
ok('1-2 HEVC Main10 PQ 4K 원본을 결과로 물림', !!(await useClip(b0.task, '../bv/hevc-pq-4k.mp4', fs.statSync(HDR4K).size)), b0);
const b1 = await settle('BV-HDR');
ok('1-2 카드 성공', b1?.st === 'succeeded', b1);
const bPut = findPut(await waitFor(puts, (p) => !!findPut(p, b0.task, true), 300000, 1000), b0.task, true);
const bPr = await probePut(bPut?.path);
ok('1-2 4K HDR 의 사본 = H.264 High · yuv420p · 1920x1080', proxyOk(bPr.line) && /\b1920x1080\b/.test(bPr.line), bPr);
ok('1-2 HDR(PQ) → SDR bt709 로 톤매핑(smpte2084 · bt2020 표시 없음)', /bt709/.test(bPr.line) && !/smpte2084|bt2020|arib/.test(bPr.line), bPr.line);
await waitFor(() => fetch(API + `/api/media/${b0.task}/preview`, { headers: { Range: 'bytes=0-0' } }).then((r) => (r.body?.cancel().catch(() => {}), r.status)), (s) => s === 206, 30000, 1000);
await show(pid); await view(b0.id);
await waitFor(() => card(b0.id), (v) => v && v.video, 30000);
const bDec = await decodes(b0.id);
ok('1-2 카드가 4K HDR 의 사본을 정말 푼다(프레임 > 0) · 1920x1080(원본 3840x2160 아님)', played(bDec) && bDec.w === 1920 && bDec.h === 1080, bDec);

// ── 3 · 4. 느리게 끊기는 큰 원본(200MB 덧붙임 · 5MB 에서 두 번 끊음) — 이어받기 · 썸네일 자리 줄 경쟁 ──
const PAD = 200;
await setS({ model: 'happywan', resolution: '720p', output_format: 'mp4', dynamic_range: 'sdr', duration: 5 });
await fakeSet({ slowCut: { padMB: PAD, cutAt: 5e6, cuts: 2, bps: 6e6 }, slowCutLog: [] });
await show(pid);
await send('BV-SLOW SLOWCUT 큰 영상 느린 회선');
const c0 = await started('BV-SLOW');
await show(idle);   // 보관이 이어받기를 다 할 때까지 카드는 내려 둔다(카드 요청이 끊김 횟수를 먹지 않게)
const cClip = await useClip(c0.task, null, undefined);
const cTotal = cClip ? fs.statSync(path.join(FIX, 'clips', cClip)).size + PAD * 1048576 : -1;
sizes[`/fake/alibaba/EVK/${c0.task}.mp4`] = cTotal; await fakeSet({ sizes });
await watch(c0.id);
const c1 = await settle('BV-SLOW');
ok('3-0 카드 성공 · 원본 = 클립 + 200MB', c1?.st === 'succeeded' && cTotal > PAD * 1048576, { c1, cClip, cTotal });
// 끊김을 다 쓰고 마지막 이어받기(206)가 흐르는 중
const c2 = await waitFor(slowLog, (s) => s && s.cuts === 0 && s.log.some((l) => l.path.includes(c0.task) && l.status === 206 && !l.cut && /^bytes=[1-9]\d*-$/.test(l.range)), 180000, 300);
const cu = await urls(c0.id);
const midPut = !!findPut(await puts(), c0.task, false);
const pst = await fetch(API + cu.poster, { method: 'POST', headers: { 'Content-Type': 'image/webp' }, body: fs.readFileSync(path.join(FIX, 'S_still.webp')) });
const pstj = await pst.json().catch(() => null);
ok('4-0 보관(원본 받기) 도중에 카드처럼 썸네일을 올림(POST /api/media/:id/poster)', pstj?.ok === true && !midPut, { pstj, archivedAlready: midPut, slow: c2?.log?.length });
const m4 = await fetch(API + cu.master, { headers: { Range: 'bytes=0-0' } });
const m4j = m4.ok || m4.status === 206 ? (await m4.arrayBuffer(), null) : await m4.json().catch(() => null);
ok('4-1 썸네일 자리 줄이 생겨도 GET /api/media → 200/206(404 아님 — 보관 중엔 원본에서)', m4.status === 206 || m4.status === 200, { st: m4.status, j: m4j });
const p4 = await fetch(API + cu.proxy);
const p4j = await p4.json().catch(() => null);
ok('4-1 그때 /preview 404 의 archive = running · queued(만료 · 없음 아님)', p4.status === 404 && ['running', 'queued'].includes(p4j?.archive), p4j);
await show(pid); await view(c0.id);   // 보관이 끝나기 전에 카드를 붙인다 — 그동안 '보관 기간' 이 뜨면 안 된다
const cPut = findPut(await waitFor(puts, (p) => !!findPut(p, c0.task, false), 300000, 1000), c0.task, false);
const lg = (await slowLog()).log.filter((l) => l.path.includes(c0.task));
// 보관의 받기 줄기: 처음(Range 없음 · 끊김) → Range 시작 = 앞까지 받은 바이트인 206 들
const chain = []; let at = 0;
const first = lg.find((l) => !l.range && l.cut);
if (first) { chain.push(first); at = first.sent; for (const l of lg.slice(lg.indexOf(first) + 1)) { const m = /^bytes=(\d+)-$/.exec(l.range); if (l.status === 206 && m && +m[1] === at) { chain.push(l); at += l.sent; } } }
const brief = (l) => `${l.range || '-'} ${l.status} ${l.sent}${l.cut ? ' cut' : ''}`;
ok('3-1 끊기면 206 으로 이어받음 — Range 시작 = 앞에서 받은 크기 · 끝까지 이어 원본 크기와 같음', chain.length >= 2 && chain.slice(0, -1).every((l) => l.cut) && at === cTotal,
  { resumes: chain.length - 1, at, cTotal, chain: chain.map(brief), all: lg.slice(0, 8).map(brief) });
ok('3-2 NCP 에 올린 크기 = 클립 + 덧붙인 200MB(겹치거나 빠진 바이트 없음)', cPut?.size === cTotal, { put: cPut?.size, want: cTotal });
await view(c0.id);
await waitFor(() => card(c0.id), (v) => v && (v.video || v.fail || v.np), 60000, 1000);
const cDec = await decodes(c0.id);
ok('3-3 큰 영상 카드가 재생됨(프레임 > 0)', played(cDec), { cDec, card: await card(c0.id) });
const cSeen = await seenOf(c0.id);
ok('3-4 · 4-2 그동안 카드에 만료(data-fail-reason=expired) · "보관 기간" 이 한 번도 안 뜸', cSeen.length > 0 && !cSeen.some((k) => /fail:expired|expiredText/.test(k)), cSeen);

// ── 3-5. 느릴 때만 나눠 받기(12/18) — 연결마다 300KB/s 로 묶인 원본(12MB 덧붙임): 한 연결로 5초 → 남은 부분을 조각(bytes=시작-끝)으로 동시에 ──
const SP = 12;
await fakeSet({ slowCut: { padMB: SP, bps: 300e3 }, slowCutLog: [] });
await show(pid);
await send('BV-SPLIT SLOWCUT 느린 회선 나눠 받기');
const s0 = await started('BV-SPLIT');
await show(idle);   // 카드 요청(<video> 의 bytes=N-)이 섞이지 않게
const sClip = await useClip(s0.task, null, undefined);
const sTotal = sClip ? fs.statSync(path.join(FIX, 'clips', sClip)).size + SP * 1048576 : -1;
sizes[`/fake/alibaba/EVK/${s0.task}.mp4`] = sTotal; await fakeSet({ sizes });
const s1 = await settle('BV-SPLIT');
const sPut = findPut(await waitFor(puts, (p) => !!findPut(p, s0.task, false), 180000, 1000), s0.task, false);
const sPutAt = Date.now();
const sLog = (await slowLog()).log.filter((l) => l.path.includes(s0.task));
const sPieces = sLog.filter((l) => l.status === 206 && /^bytes=[1-9]\d*-\d+$/.test(l.range));   // bytes=0-0 같은 확인 요청은 빼고
// 조각들이 이어 붙는다: 첫 조각 시작 = 앞의 한 연결이 받은 크기, 끝 = 원본 끝, 사이에 빈틈 · 겹침 없음
const sSpan = sPieces.map((l) => l.range.slice(6).split('-').map(Number)).sort((a, b) => a[0] - b[0]);
const sHead = sLog.find((l) => !l.range);
const sSec = sHead ? +((sPutAt - sHead.at) / 1000).toFixed(1) : -1;   // 보관이 원본을 받기 시작해서 NCP 에 올라갈 때까지
const sJoined = sSpan.length >= 2 && sSpan.every((r, i) => i === 0 || r[0] === sSpan[i - 1][1] + 1) && sSpan.at(-1)?.[1] === sTotal - 1;
ok('3-5 느린 원본 → 조각 요청(bytes=시작-끝) 4개가 빈틈 · 겹침 없이 끝까지 · 첫 연결은 끊김 없이 바꿈 · 카드 성공 · 올린 크기 = 원본',
  s1?.st === 'succeeded' && sPieces.length === 4 && sJoined && !!sHead && sSpan[0][0] <= sHead.sent && sPut?.size === sTotal,
  { pieces: sPieces.map((l) => `${l.range} ${l.sent}`), head: sHead && `${sHead.status} ${sHead.sent}`, put: sPut?.size, sTotal, sSec });
// 받은 바이트 그대로 — 이 PC 사본(보관이 끝나면 /api/media 가 디스크에서 낸다) = 클립 + free 상자
const sWant = (() => { const pad = Buffer.alloc(SP * 1048576); pad.writeUInt32BE(SP * 1048576, 0); pad.write('free', 4, 'latin1'); return Buffer.concat([fs.readFileSync(path.join(FIX, 'clips', sClip)), pad]); })();
const sGot = Buffer.from(await (await fetch(API + (await urls(s0.id)).master)).arrayBuffer());
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex').slice(0, 16);
ok('3-5 나눠 받은 사본의 바이트가 원본과 같음(sha256)', sGot.length === sWant.length && sha(sGot) === sha(sWant), { got: sGot.length, want: sWant.length, gotSha: sha(sGot), wantSha: sha(sWant) });
// 한 연결이었다면 (클립 + 12MB) / 300KB/s ≈ 40초 넘게 — 나눠 받으면 그 절반보다 훨씬 빨리 보관이 끝난다
ok('3-5 보관이 한 연결로 받을 때의 절반 안에 끝남', sSec > 0 && sSec < (sTotal / 300e3) / 2, { sSec, single: +(sTotal / 300e3).toFixed(1) });
await fakeSet({ slowCut: null });

// ── 7. /api/download — 원본이 도중에 끊기면 받는 쪽은 오류(잘린 파일을 '완료' 로 받지 않음) ──
await show(idle);
await fakeSet({ slowCut: { padMB: 20, cutAt: 3e6, cuts: 1 } });
const dl = await fetch(`${API}/api/download?url=${encodeURIComponent(c1?.video || '')}&filename=bv.mp4`);
const dlLen = Number(dl.headers.get('content-length')) || 0;
let dlGot = 0, dlErr = '';
try { const rd = dl.body.getReader(); for (;;) { const { done: end, value } = await rd.read(); if (end) break; dlGot += value.length; } } catch (e) { dlErr = String(e?.cause?.message || e?.message || e); }
ok('7 /api/download 도중 끊김 → 받는 쪽에 오류 · 받은 크기 < Content-Length', dl.status === 200 && !!dlErr && dlLen > 0 && dlGot < dlLen, { st: dl.status, dlLen, dlGot, dlErr });

// ── 5. 보관 포기 — 원본 서버가 5xx(링크 만료 아님)로 여섯 번 → 409 archive_gave_up · 카드 '아직 보관하지 못했어요' · 다시 시도 ──
await fakeSet({ slowCut: { status: 503 }, slowCutLog: [] });
await show(pid);
await send('BV-GIVEUP SLOWCUT 원본 서버 오류');
const e0 = await started('BV-GIVEUP');
await show(idle);
// HEAD 크기는 주지 않는다 — 올라간 적 없는 영상이 보관함에 '있는' 것처럼 보이면 /api/media 가 힌트로 색인을 되살린다(색인 복구)
const e1 = await settle('BV-GIVEUP');
ok('5-0 카드 성공(생성은 됨 — 보관만 못 함)', e1?.st === 'succeeded', e1);
const eu = await urls(e0.id);
// 보관은 실패하면 다음 차례(조회 · 10분 타이머)에 다시 돈다 — 조회를 불러 차례를 당긴다. 여섯 번째에 포기.
let g = null, gj = null, gSt = [];
for (let i = 0; i < 40; i++) {
  await fetch(`${API}/api/happywan/tasks/${e0.task}`).then((r) => r.arrayBuffer()).catch(() => null);
  await sleep(800);
  g = await fetch(API + eu.master);
  gj = await g.json().catch(() => null);
  gSt.push(g.status);
  if (g.status === 409) break;
}
ok('5-1 원본이 계속 5xx → 보관 포기 · GET /api/media 409 { code: archive_gave_up }', g?.status === 409 && gj?.code === 'archive_gave_up', { st: g?.status, gj, seen: gSt.join(' ') });
ok('5-1 그 409 JSON 에 원본 미디어 머리(immutable · 강한 ETag · Range · video/*) 없음', g?.status === 409 && !Object.keys(mediaHdrs(g)).length, { media: mediaHdrs(g), etag: g?.headers.get('etag'), ct: g?.headers.get('content-type') });
const gp = await fetch(API + eu.proxy);
const gpj = await gp.json().catch(() => null);
ok('5-1 /preview 404 · archive gave_up', gp.status === 404 && gpj?.archive === 'gave_up', gpj);
await watch(e0.id);
await show(pid); await view(e0.id);
const ec = await waitFor(() => card(e0.id), (v) => v && !!v.fail, 60000);
ok('5-2 카드: [data-fail-reason=gave_up] · "아직 보관하지 못했어요"(만료 문구 아님)', ec?.fail === 'gave_up' && /아직 보관하지 못했어요/.test(ec.failText) && !ec.expired, ec);
await main.ev(`(() => { if (!window.__bvFetch) { const of = window.fetch; window.__bvFetch = of; window.__rearch = []; window.fetch = async function (...a) { const r = await of.apply(this, a); try { if (String((a[0] && a[0].url) || a[0]).includes('/rearchive')) r.clone().json().then((j) => window.__rearch.push({ st: r.status, j })).catch(() => {}); } catch {} return r; }; } return 1; })()`);
const clicked = await inCard(e0.id, `(() => { const f = c.querySelector('[data-fail-reason]'); if (!f) return 0; const scope = f.querySelector('button') ? f : f.parentElement; const b = [...scope.querySelectorAll('button')].find((x) => x.textContent.trim() === '다시 시도'); if (!b) return 0; b.click(); return 1; })()`);
const ra = await waitFor(() => main.ev(`JSON.stringify(window.__rearch || [])`).then(JSON.parse), (x) => x?.length > 0, 15000, 300);
await main.ev(`(() => { if (window.__bvFetch) { window.fetch = window.__bvFetch; delete window.__bvFetch; } return 1; })()`);
ok('5-3 카드의 다시 시도 → POST /rearchive → { queued: true }', clicked === 1 && ra?.[0]?.st === 200 && ra[0].j?.queued === true, { clicked, ra });
const rq = await fetch(API + eu.proxy).then((r) => r.json()).catch(() => null);
ok('5-3 다시 줄 섬 — /preview 의 archive 가 gave_up 이 아님(queued · running)', ['queued', 'running'].includes(rq?.archive), rq);
const eSeen = await seenOf(e0.id);
ok('5-2 그 카드에 만료(expired) · "보관 기간" 이 안 뜸', !eSeen.some((k) => /fail:expired|expiredText/.test(k)), eSeen);
await fakeSet({ slowCut: null });

// ── 8. 화면 오류 0 ──
const er = await main.ev(`JSON.stringify(window.__errs)`).then(JSON.parse);
ok('8 시험 내내 화면의 잡히지 않은 오류 0', er.length === 0, er);
await main.ev(`clearInterval(window.__bvTimer), 1`);

await done();
