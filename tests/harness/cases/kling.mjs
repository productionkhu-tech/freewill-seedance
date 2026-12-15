// Kling(26.12.15~, 회사판) — 화면에서 보내 가짜 Kling 까지: 모드 × 모델마다 실제로 나가는 주소 · 몸통(4K · HDR · 비율 adaptive · 소리 · 멀티샷 · 프레임 id) ·
// 대기 → 생성 → 끝 · 시트(usage_sec) · 보관(NCP kling/) · 받기 · 죽은 결과 주소 새로 받기 · 취소(Kling 은 취소 API 없음) · 오류와 과금 표시 ·
// 보낸 뒤 답이 끊김 → external_task_id 로 되찾기 · 같은 순간 Enter 두 번 · 패널이 막는 조합은 안 나감 · 에이전트 · 키 없음.
// 시험 앱 · 가짜 Kling(fakes/kling-fake.mjs — 문서 규칙 fakes/kling-rules.mjs 를 어기면 400 · 1201) · 가짜 시트. 과금 없음.
import P from '../lib/ports.mjs';
import path from 'node:path'; import fs from 'node:fs'; import crypto from 'node:crypto';
import { connect } from '../lib/cdp.mjs';
import { ok, done } from '../lib/t.mjs';
import { FIX } from '../lib/fixtures.mjs';
const API = P.API, FAKE = P.FAKE, HOOK = P.HOOK;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const R = (f) => path.join(FIX, f);
const K4 = 'kling-4.0', KF = 'kling-4.0-flash', K3 = 'kling-3.0', KO = 'kling-3.0-omni';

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
const kl = async () => (await (await fetch(FAKE + '/__kl')).json());
const hwRows = async () => (await (await fetch(FAKE + '/__hw')).json());
const puts = async () => (await (await fetch(FAKE + '/__puts')).json());
const waitFor = async (fn, pred, ms = 60000, step = 500) => { let v; for (let t = 0; t < ms; t += step) { v = await fn(); if (pred(v)) return v; await sleep(step); } return v; };
const cacheOf = async (f, name) => (await (await fetch(API + '/api/cache', { method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'x-filename': encodeURIComponent(name) }, body: (await import('node:fs')).readFileSync(f) })).json()).cacheId;
const keysOf = (o) => Object.keys(o || {}).sort().join(',');
const textOf = (b) => String(b?.prompt ?? ((b?.contents || []).find((c) => c.type === 'prompt') || {}).text ?? '');

// ── 0. 팀에 키가 있으면 보인다 · 모델 표 ──
const team = await (await fetch(API + '/api/team')).json();
ok('0 /api/team 이 kling: true(환경의 SEEDANCE_KLING_KEY)', team.kling === true, team);
const on = await waitFor(() => S(`return S.getState().klingOn;`), (v) => v === true, 45000);
ok('0 화면 klingOn 켜짐 · 네 모델 다 쓸 수 있음', on === true && await S(`const st = S.getState(); const b = { billingProjectKey: st.billingProjectKey, billingProjects: st.billingProjects }; return ['${K4}','${KF}','${K3}','${KO}'].every(id => M.isModelAllowed(id, b));`), on);
ok('0 해상도: 4.0 · 3.0 · 3.0 Omni 720p·1080p·4k · Flash 720p 만', await S(`return JSON.stringify(M.modelResolutions('${K4}')) === '["720p","1080p","4k"]' && JSON.stringify(M.modelResolutions('${KF}')) === '["720p"]' && JSON.stringify(M.modelResolutions('${K3}')) === '["720p","1080p","4k"]' && JSON.stringify(M.modelResolutions('${KO}')) === '["720p","1080p","4k"]';`));
const rat = await S(`const f = (m, d) => M.modelRatiosFor(m, d).join(' '); return JSON.stringify({ t4: f('${K4}','text_to_video'), r4: f('${K4}','multimodal_reference'), t3: f('${K3}','text_to_video'), ro: f('${KO}','multimodal_reference'), f4: f('${K4}','image_to_video_first') });`).then(JSON.parse);
ok('0 비율: 4.0 글→영상 adaptive 없음(여섯) · 4.0 레퍼런스 adaptive 있음 · 3.0 셋 · 3.0 Omni 레퍼런스 adaptive 없음 · 첫 프레임 adaptive',
  !rat.t4.includes('adaptive') && rat.t4.split(' ').length === 6 && rat.r4.includes('adaptive') && rat.t3 === '16:9 9:16 1:1' && !rat.ro.includes('adaptive') && rat.f4.includes('adaptive'), rat);

const pid = (await cmd('project.create', { name: 'KL ' + Date.now() % 100000, open: true }))?.result?.id;
ok('프로젝트', !!pid);
// 소리 · 멀티샷은 안 적으면 비운다(앞 시험의 값이 남지 않게) — JSON 은 undefined 를 빼므로 화면 쪽에서 undefined 로 넣는다.
const setS = (o) => S(`const o = ${JSON.stringify({ model: K4, mode: 'text_to_video', ratio: '16:9', resolution: '1080p', duration: 5, output_count: 1, generate_audio: true, return_last_frame: false, hdr: false, ...o })};
  for (const k of ['audio_mode', 'multi_shot']) if (!(k in o)) o[k] = undefined;
  S.getState().updateProjectSettings(${JSON.stringify(pid)}, o); return 1;`);
const add = (type, role, cacheId, name) => S(`S.getState().addAsset(${JSON.stringify(pid)}, { type: ${JSON.stringify(type)}, url: '', role: ${JSON.stringify(role)}, file_name: ${JSON.stringify(name)}, cacheId: ${JSON.stringify(cacheId)}, thumbnailUrl: 'data:image/png;base64,iVBORw0KGgo=' }); return 1;`);
const panelClear = () => S(`S.getState().replaceAllAssets(${JSON.stringify(pid)}, []); return 1;`);
let lastWarn = [];
const send = (text) => S(`const w = []; const pr = S.getState().projects.find(x => x.id === ${JSON.stringify(pid)}); await R.sendRequest({ projectId: pr.id, promptHtml: ${JSON.stringify(text)}, settings: pr.settings, assets: pr.assets }, { warn: (m) => w.push(m) }); return JSON.stringify(w);`).then(JSON.parse)
  .then((w) => { lastWarn = w; if (w.length) console.log(`  보내기 경고(${text.slice(0, 14)}): ${w.join(' | ').replace(/\n/g, ' ').slice(0, 300)}`); return w; });
const cards = (tag) => S(`const pr = S.getState().projects.find(x => x.id === ${JSON.stringify(pid)}); return JSON.stringify(pr.messages.filter(m => m.role === 'system' && (m.promptText || '').includes(${JSON.stringify(tag)})).map(m => ({ id: m.id, st: m.status, task: m.taskId || '', err: (m.error || '').slice(0, 300), charged: m.charged || '', canceled: m.canceled || '', video: m.videoUrl || '', api: m.apiPrompt || '', used: m.usedSettings || {} })));`).then(JSON.parse);
const reqs = async (tag) => (await kl()).seen.filter((x) => textOf(x.body).includes(tag));
const settle = (tag, n = 1, ms = 90000) => waitFor(() => cards(tag), (c) => c.length >= n && c.every((x) => x.st === 'succeeded' || x.st === 'failed'), ms, 1000);
const one = async (tag, ms = 20000) => (await waitFor(() => reqs(tag), (r) => r.length >= 1, ms))[0];

const cImg1 = await cacheOf(R('A.png'), 'kl_a.png'), cImg2 = await cacheOf(R('B.png'), 'kl_b.png'), cVid = await cacheOf(R('kl-720p.mp4'), 'kl_v.mp4');   // Kling 영상은 변 700px 이상(문서) — 1280×720 4초
await fakeSet({ klPendMs: 1200, klRunMs: 2000, klExpireFirst: false, kl1102: 0, kl1303: 0, kl5000: 0, klDrop: 0 });

// ── 0-1. 패널 소리 칸 = 다른 모델과 같은 체크박스(Generate Audio · Keep Original Audio) — 12/15 사용자 "아이콘 통일" ──
//   칸이 모델 × 모드 × 넣은 영상에 맞게 켜지고 꺼지는가 · 누르면 audio_mode 가 맞게 바뀌는가 · 어긋난 값은 켠 채 열어 두고 이유.
const panelAudio = async () => { await sleep(700); return JSON.parse(await main.ev(`JSON.stringify((() => { const g = document.querySelector('[data-kl-audio-gen]'), o = document.querySelector('[data-kl-audio-orig]');
  return { always: !!document.querySelector('[data-kl-audio-always]'), gen: g ? [g.checked, g.disabled] : null, orig: o ? [o.checked, o.disabled] : null, why: document.querySelector('[data-kl-audio-why]')?.textContent || '',
    pills: document.querySelectorAll('[data-kl-audio] button').length, ms: [...document.querySelectorAll('[data-kling-options] label span')].map(x => x.textContent).filter(t => /Multi|멀티/.test(t)) }; })())`)); };
const audioMode = () => S(`return S.getState().projects.find(x => x.id === ${JSON.stringify(pid)}).settings.audio_mode ?? null;`);
const clickEl = (sel) => main.ev(`(() => { document.querySelector('${sel}').click(); return 1; })()`);
await panelClear(); await setS({ mode: 'text_to_video' });
const pa = await panelAudio();
ok('0-1 4.0 글→영상: Generate Audio 켜진 채 잠김 + 까닭 한 줄(4.0 은 끌 수 없음) · Keep Original 없음 · 옛 알약 버튼 없음', pa.always && JSON.stringify(pa.gen) === '[true,true]' && !pa.orig && pa.pills === 0, pa);
await setS({ model: K3, mode: 'text_to_video', resolution: '720p', audio_mode: 'off' });
const pb = await panelAudio();
await clickEl('[data-kl-audio-gen]'); const pb2 = await audioMode();
ok('0-1 3.0 글→영상: Generate Audio 켜고 끔(꺼짐 → 누르면 native) · Keep Original 없음 · Multi-shot 이름', JSON.stringify(pb.gen) === '[false,false]' && !pb.orig && pb2 === 'native' && pb.ms.includes('Multi-shot'), { pb, after: pb2 });
await setS({ model: K4, mode: 'multimodal_reference', ratio: '16:9' }); await add('video_url', 'reference_video', cVid, 'kl_v.mp4');
const pc = await panelAudio();
await clickEl('[data-kl-audio-orig]'); const pc2 = await audioMode(); const pc3 = await panelAudio();
ok('0-1 4.0 레퍼런스 + 영상: Generate Audio 켜진 채 잠김(끌 수 없음) · Keep Original 누르면 original · 그때 Generate Audio 꺼져 보임',
  JSON.stringify(pc.gen) === '[true,true]' && JSON.stringify(pc.orig) === '[false,false]' && pc2 === 'original' && JSON.stringify(pc3.gen) === '[false,true]' && JSON.stringify(pc3.orig) === '[true,false]', { pc, after: pc2, pc3 });
await setS({ model: KO, mode: 'multimodal_reference', ratio: '16:9', resolution: '720p', audio_mode: 'off' });
const pd = await panelAudio();
ok('0-1 3.0 Omni 레퍼런스 + 영상: Generate Audio 꺼진 채 잠김(문서 — 소리 없음만) · Keep Original 없음', JSON.stringify(pd.gen) === '[false,true]' && !pd.orig && !pd.why, pd);
await setS({ model: KO, mode: 'multimodal_reference', ratio: '16:9', resolution: '720p', audio_mode: 'native' });
const pe = await panelAudio();
await clickEl('[data-kl-audio-gen]'); const pe2 = await audioMode(); const pe3 = await panelAudio();
ok('0-1 어긋난 값(3.0 Omni 참고 영상에 native) → 켠 채 열어 두고 이유 · 끄면 off 로 풀림', JSON.stringify(pe.gen) === '[true,false]' && /Generate Audio/.test(pe.why) && pe2 === 'off' && !pe3.why, { pe, after: pe2, pe3 });
await panelClear(); await setS({ model: KO, mode: 'edit_video', resolution: '720p', audio_mode: 'off' }); await add('video_url', 'reference_video', cVid, 'kl_v.mp4');
const pf = await panelAudio();
await clickEl('[data-kl-audio-orig]'); const pf2 = await audioMode();
ok('0-1 3.0 Omni 편집 + 영상: Generate Audio 잠김 · Keep Original 누르면 original', JSON.stringify(pf.gen) === '[false,true]' && JSON.stringify(pf.orig) === '[false,false]' && pf2 === 'original', { pf, after: pf2 });
await panelClear(); await setS({ model: K4, mode: 'multimodal_reference', ratio: '16:9', audio_mode: 'original' });
const pg = await panelAudio();
await clickEl('[data-kl-audio-orig]'); const pg2 = await audioMode();
ok('0-1 영상 없이 남은 original → "소리는 늘" 글 + Keep Original 켠 채 · 이유 · 끄면 native', pg.always && JSON.stringify(pg.orig) === '[true,false]' && /Keep Original Audio/.test(pg.why) && pg2 === 'native', { pg, after: pg2 });
await panelClear(); await setS({});

// ── 1. 모드 × 모델마다 실제로 나가는 요청(가짜 Kling 이 문서 규칙을 어기면 400 — 모두 받아들여졌는지는 2 에서) ──
const Q = {};
await panelClear(); await setS({ resolution: '4k', hdr: true, ratio: '21:9', duration: 12 });
await send('KL-T4 4K HDR 바다');
Q.t4 = await one('KL-T4');
ok('1-1 4.0 글→영상: text-to-video/kling-4.0 · prompt · settings{resolution 4k · dynamic_range hdr · aspect_ratio 21:9 · duration 12}(audio 칸 없음) · options{external_task_id fw- · 워터마크 끔}',
  Q.t4?.path === 'text-to-video/kling-4.0' && keysOf(Q.t4.body) === 'options,prompt,settings' && keysOf(Q.t4.body.settings) === 'aspect_ratio,duration,dynamic_range,resolution'
  && Q.t4.body.settings.resolution === '4k' && Q.t4.body.settings.dynamic_range === 'hdr' && Q.t4.body.settings.aspect_ratio === '21:9' && Q.t4.body.settings.duration === 12
  && /^fw-/.test(Q.t4.body.options?.external_task_id || '') && Q.t4.body.options?.watermark_info?.enabled === false, Q.t4);
await setS({ resolution: '720p', hdr: true, ratio: 'adaptive', duration: -1 });
await send('KL-T4B 720p 에 HDR · adaptive · 자동 길이');
Q.t4b = await one('KL-T4B');
const t4bCard = (await waitFor(() => cards('KL-T4B'), (c) => c[0]?.task, 20000))[0];
ok('1-2 4.0 글→영상 720p 의 HDR 은 빼고 · 저장된 adaptive → 16:9 · 자동 길이면 duration 칸 없음 · 카드 기록 hdr false',
  Q.t4b && Q.t4b.body.settings.dynamic_range === undefined && Q.t4b.body.settings.aspect_ratio === '16:9' && Q.t4b.body.settings.duration === undefined && t4bCard?.used?.hdr === false, { sent: Q.t4b?.body?.settings, used: t4bCard?.used });
await panelClear(); await setS({ mode: 'image_to_video_first', resolution: '1080p', hdr: true, ratio: 'adaptive', duration: 8 }); await add('image_url', 'first_frame', cImg1, 'kl_a.png');
await send('KL-F4 [Image 1] 의 사람이 돌아본다');
Q.f4 = await one('KL-F4');
ok('1-3 4.0 첫 프레임: image-to-video/kling-4.0 · contents [prompt, first_frame{url · id start_frame}] · 비율 칸 없음 · 1080p HDR · 프롬프트 @start_frame',
  Q.f4?.path === 'image-to-video/kling-4.0' && Q.f4.body.contents.length === 2 && Q.f4.body.contents[1].type === 'first_frame' && Q.f4.body.contents[1].id === 'start_frame' && /^https?:/.test(Q.f4.body.contents[1].url)
  && Q.f4.body.settings.aspect_ratio === undefined && Q.f4.body.settings.dynamic_range === 'hdr' && textOf(Q.f4.body).includes('@start_frame 의 사람이'), Q.f4);
await setS({ model: K3, mode: 'image_to_video_first', resolution: '720p', duration: 5, audio_mode: 'native', multi_shot: false });
await send('KL-F3 [Image 1] 의 사람이 웃는다');
Q.f3 = await one('KL-F3');
ok('1-4 3.0 첫 프레임: image-to-video/kling-3.0 · first_frame 에 id 칸 없음(문서 모양) · 프롬프트는 the first frame · 소리 native · multi_shot false',
  Q.f3?.path === 'image-to-video/kling-3.0' && keysOf(Q.f3.body.contents[1]) === 'type,url' && textOf(Q.f3.body).includes('the first frame 의 사람이') && !textOf(Q.f3.body).includes('@')
  && Q.f3.body.settings.audio === 'native' && Q.f3.body.settings.multi_shot === false, Q.f3);
await panelClear(); await setS({ model: K3, mode: 'image_to_video_first_last', resolution: '1080p', duration: 6 }); await add('image_url', 'last_frame', cImg2, 'kl_b.png'); await add('image_url', 'first_frame', cImg1, 'kl_a.png');
await send('KL-FL3 [Start Frame] 에서 [End Frame] 으로');
Q.fl3 = await one('KL-FL3');
ok('1-5 3.0 첫+끝: [first_frame, last_frame](끝을 먼저 넣어도) · 두 주소 다름 · 기본 소리 off · 기본 멀티샷 true',
  Q.fl3 && JSON.stringify(Q.fl3.body.contents.slice(1).map((c) => c.type)) === '["first_frame","last_frame"]' && Q.fl3.body.contents[1].url !== Q.fl3.body.contents[2].url
  && Q.fl3.body.settings.audio === 'off' && Q.fl3.body.settings.multi_shot === true && /the first frame 에서 the last frame 으로/.test(textOf(Q.fl3.body)), Q.fl3);
await panelClear(); await setS({ model: K3, mode: 'text_to_video', resolution: '4k', ratio: '9:16', duration: 10, multi_shot: true, audio_mode: 'native' });
await send('KL-MS shot 1, 4, 문을 연다; shot 2, 6, 복도를 달린다');
Q.ms = await one('KL-MS');
ok('1-6 3.0 글→영상 멀티샷: text-to-video/kling-3.0 · 4k · 9:16 · 10초 · multi_shot true · 컷 글 그대로', Q.ms?.path === 'text-to-video/kling-3.0' && Q.ms.body.settings.resolution === '4k'
  && Q.ms.body.settings.aspect_ratio === '9:16' && Q.ms.body.settings.duration === 10 && Q.ms.body.settings.multi_shot === true && /shot 1, 4, 문을 연다; shot 2, 6, 복도를 달린다/.test(Q.ms.body.prompt), Q.ms);
await panelClear(); await setS({ model: K4, mode: 'multimodal_reference', resolution: '1080p', ratio: 'adaptive', duration: 10, audio_mode: 'original' });
await add('image_url', 'reference_image', cImg1, 'kl_a.png'); await add('image_url', 'reference_image', cImg2, 'kl_b.png'); await add('video_url', 'reference_video', cVid, 'kl_v.mp4');
await send('KL-R4 [Image 1] 이 [Image 2] 의 거리에서 [Video 1] 처럼 걷는다');
Q.r4 = await one('KL-R4', 30000);
ok('1-7 4.0 레퍼런스: omni-video/kling-4.0 · [prompt, refer_image ×2(image_01 · image_02), feature_video(video_1)] · adaptive 는 칸을 뺌 · 소리 original · 글 @image_01 · @video_1',
  Q.r4?.path === 'omni-video/kling-4.0' && JSON.stringify(Q.r4.body.contents.slice(1).map((c) => `${c.type}:${c.id}`)) === '["refer_image:image_01","refer_image:image_02","feature_video:video_1"]'
  && Q.r4.body.settings.aspect_ratio === undefined && Q.r4.body.settings.audio === 'original' && /@image_01 이 @image_02 의 거리에서 @video_1 처럼 걷는다/.test(textOf(Q.r4.body)), Q.r4);
await panelClear(); await setS({ model: KO, mode: 'multimodal_reference', resolution: '720p', ratio: '1:1', duration: 5 }); await add('image_url', 'reference_image', cImg1, 'kl_a.png');
await send('KL-RO [Image 1] 이 춤춘다');
Q.ro = await one('KL-RO');
ok('1-8 3.0 Omni 레퍼런스(사진만): omni-video/kling-3.0-omni · 비율 1:1 을 꼭 적음(첫 프레임 · 영상 없음) · multi_shot · audio 적힘', Q.ro?.path === 'omni-video/kling-3.0-omni'
  && Q.ro.body.settings.aspect_ratio === '1:1' && typeof Q.ro.body.settings.multi_shot === 'boolean' && Q.ro.body.settings.audio === 'off', Q.ro);
await panelClear(); await setS({ model: KO, mode: 'edit_video', resolution: '1080p', ratio: 'adaptive', duration: 5 }); await add('video_url', 'reference_video', cVid, 'kl_v.mp4');
await send('KL-EO [Video 1] 의 하늘을 붉게');
Q.eo = await one('KL-EO');
ok('1-9 3.0 Omni 편집: base_video 하나 · multi_shot false(문서: 편집은 멀티샷 안 됨) · 소리 off · 비율 칸 없음', Q.eo?.path === 'omni-video/kling-3.0-omni'
  && Q.eo.body.contents[1]?.type === 'base_video' && Q.eo.body.settings.multi_shot === false && Q.eo.body.settings.audio === 'off' && Q.eo.body.settings.aspect_ratio === undefined, Q.eo);
await panelClear(); await setS({ model: KF, mode: 'image_to_video_first', resolution: '1080p', hdr: true, duration: 20 }); await add('image_url', 'first_frame', cImg1, 'kl_a.png');
await send('KL-FF Flash [Image 1]');
Q.ff = await one('KL-FF');
ok('1-10 4.0 Flash 첫 프레임: 저장된 1080p → 720p · HDR 없음 · 20초 · first_frame 에 id 없음', Q.ff?.path === 'image-to-video/kling-4.0-flash' && Q.ff.body.settings.resolution === '720p'
  && Q.ff.body.settings.dynamic_range === undefined && Q.ff.body.settings.duration === 20 && keysOf(Q.ff.body.contents[1]) === 'type,url', Q.ff);

// ── 2. 모두 대기 → 생성 → 성공 · 카드 글은 실제로 나간 글 · 카드 기록은 실제로 나간 값 ──
const TAGS = ['KL-T4 ', 'KL-T4B', 'KL-F4', 'KL-F3', 'KL-FL3', 'KL-MS', 'KL-R4', 'KL-RO', 'KL-EO', 'KL-FF'];
const ends = {};
for (const t of TAGS) ends[t] = (await settle(t))[0];
ok('2 열 카드 모두 성공 · 영상 주소 있음 · 작업 번호(18자리 숫자 글자)', TAGS.every((t) => ends[t]?.st === 'succeeded' && ends[t].video && /^\d{18}$/.test(ends[t].task)), Object.fromEntries(TAGS.map((t) => [t, `${ends[t]?.st} ${ends[t]?.task} ${ends[t]?.err || ''}`])));
ok('2 레퍼런스 카드의 apiPrompt = Kling 에 나간 글', ends['KL-R4']?.api === textOf(Q.r4?.body), ends['KL-R4']?.api);
ok('2 카드 기록: 4K HDR 카드 hdr true · 3.0 소리 native · 멀티샷 카드 multi_shot true · 3.0 Omni 편집 multi_shot false', ends['KL-T4 ']?.used?.hdr === true && ends['KL-F3']?.used?.audio_mode === 'native'
  && ends['KL-MS']?.used?.multi_shot === true && ends['KL-EO']?.used?.multi_shot === false, TAGS.map((t) => [t, ends[t]?.used?.hdr, ends[t]?.used?.audio_mode, ends[t]?.used?.multi_shot]));

// ── 3. 시트(usage_sec, provider kling) 한 작업 한 줄 · NCP 는 kling/ 폴더 · 받기 ──
const taskIds = TAGS.map((t) => ends[t]?.task).filter(Boolean);
// 120초 — 시험 앱(0번 슬롯)을 같이 켠 채 돌린 12/15 한 번, 열 줄 중 하나가 60초 안에 안 왔다(다시 돌리니 다 옴 — 느린 탓).
const us = await waitFor(() => hwRows(), (h) => taskIds.every((id) => h.usage.some((u) => u.task_id === id)), 120000, 1000);
const rowOf = (id) => us.usage.find((u) => u.task_id === id);
ok('3 성공한 작업마다 usage_sec 한 줄(겹침 없음)', taskIds.every((id) => us.usage.filter((u) => u.task_id === id).length === 1), { want: taskIds.length, got: taskIds.filter((id) => rowOf(id)).length, missing: TAGS.filter((t) => ends[t]?.task && !rowOf(ends[t].task)), dup: taskIds.filter((id) => us.usage.filter((u) => u.task_id === id).length > 1).length });
const r4k = rowOf(ends['KL-T4 '].task), r3 = rowOf(ends['KL-MS'].task);
ok('3 줄: provider kling · model · 해상도 · 4.0 은 usage 의 나온 초(12.00) · HDR 줄 dynamic_range hdr · 3.0 은 요청 길이(10) · 소리', r4k?.provider === 'kling' && r4k.model === K4 && r4k.resolution === '4k'
  && r4k.output_video_sec === 12 && r4k.dynamic_range === 'hdr' && r3?.model === K3 && r3.output_video_sec === 10 && r3.sound === 'native', { r4k, r3 });
const pp = await waitFor(() => puts(), (p) => taskIds.every((id) => p.some((x) => x.path.includes('/kling/') && x.path.includes(id))), 60000, 1000);
ok('3 NCP 보관은 kling/ 폴더', taskIds.every((id) => pp.some((x) => x.path.includes('/kling/') && x.path.includes(id))), pp.filter((x) => x.path.includes('/kling/')).length);
const dl = await fetch(`${API}/api/media/${ends['KL-T4 '].task}?provider=kling&ext=.mp4`);
const dlLen = dl.ok ? (await dl.arrayBuffer()).byteLength : 0;
ok('3 받기(/api/media) → 200 · 영상 바이트', dl.status === 200 && dlLen > 1000, { st: dl.status, dlLen });
ok('3 받은 파일 이름 kling-날짜-작업번호.mp4', await S(`return /^kling-\\d{4}-\\d\\d-\\d\\d-\\d+\\.mp4$/.test(M.downloadFilenameFor({ videoUrl: ${JSON.stringify(ends['KL-T4 '].video)}, taskId: ${JSON.stringify(ends['KL-T4 '].task)}, usedSettings: { model: '${K4}' } }));`));

// ── 4. 죽은 결과 주소(403) → 작업을 다시 물어 새 주소로 ──
await fakeSet({ klExpireFirst: true });
await panelClear(); await setS({ model: K4, mode: 'text_to_video', resolution: '1080p', ratio: '16:9', duration: 4 });
await send('KL-EXP 첫 주소가 죽어 있음');
const ex = (await settle('KL-EXP'))[0];
await fakeSet({ klExpireFirst: false });
ok('4 카드 성공 · 카드에 남은 주소는 이미 죽음(403)', ex?.st === 'succeeded' && (await fetch(ex.video)).status === 403, ex && { st: ex.st });
const exPut = await waitFor(() => puts(), (p) => p.some((x) => x.path.includes('/kling/') && x.path.includes(ex?.task)), 60000, 1000);
const exHits = (await kl()).hits.filter((h) => h.id === ex?.task);
ok('4-1 보관: 죽은 주소(403) 뒤 새 주소(200)로 받아 NCP kling/ 에 올림', exPut.some((x) => x.path.includes(ex?.task)) && exHits.some((h) => h.st === 403) && exHits.some((h) => h.st === 200), exHits);
const dl2 = await fetch(`${API}/api/download?url=${encodeURIComponent(ex.video)}&filename=x.mp4`);
ok('4-2 /api/download?url=죽은 주소 → 새 주소로 받아 200', dl2.status === 200 && (await dl2.arrayBuffer()).byteLength > 1000, dl2.status);
const gone = await fetch(`${API}/api/media/900000000000000001?provider=kling&ext=.mp4`);
const goneJ = await gone.json().catch(() => null);
ok('4-3 새 주소를 받을 수 없는 Kling 작업 → 404 + 한국어 이유(kl_url_expired)', gone.status === 404 && goneJ?.code === 'kl_url_expired', { st: gone.status, goneJ });

// ── 5. 취소 — Kling 은 취소 API 가 없다: 카드는 계속 · 이유 토스트 · Kling 에 아무것도 안 부름 ──
await panelClear(); await setS({ model: K4, mode: 'text_to_video', resolution: '720p', duration: 5 });
await send('KL-PEND KLPEND 오래 기다리는 작업');
const p5 = await waitFor(() => cards('KL-PEND'), (c) => c[0]?.task, 20000);
await S(`await S.getState().cancelTask(${JSON.stringify(pid)}, ${JSON.stringify(p5[0].id)}, ${JSON.stringify(p5[0].task)}); return 1;`);
await sleep(1500);
const p5b = (await cards('KL-PEND'))[0];
const msgs = await main.ev(`JSON.stringify(window.__cancelMsgs)`).then(JSON.parse);
ok('5 취소 → 카드는 계속(실패로 닫지 않음) · "취소할 수 없어요" 토스트', p5b && p5b.st !== 'failed' && msgs.some((m) => m.taskId === p5[0].task && /Kling 은 만든 작업을 취소할 수 없어요/.test(m.message)), { p5b, msgs });

// ── 6. 오류 · 과금 표시 — 한 번만 보내고 카드에 남는다 ──
const tr = (err) => S(`const T = await import('/src/lib/translate-error.ts'); return T.translateError(${JSON.stringify(err || '')}, { model: '${K4}' });`);
await send('KL-FAIL KLFAIL 결과 검수');
const f6 = (await settle('KL-FAIL'))[0];
const f6t = await tr(f6?.err);
ok('6-1 생성 실패 → 실패 카드 · kltask_failed · 과금 표시 없음(문서에 없다) · "차감 내역" 확인 글', f6?.st === 'failed' && /kltask_failed/.test(f6.err) && !f6.charged && /차감 내역/.test(f6t) && !/과금 없음/.test(f6t), { f6, f6t });
await fakeSet({ kl1102: 1 });
await send('KL-1102 팩 소진');
const b6 = (await settle('KL-1102'))[0];
const b6t = await tr(b6?.err);
ok('6-2 429 · 1102(리소스 팩 소진) → 실패 · charged none · 한 번만 · "리소스 팩" · "과금 없음"', b6?.st === 'failed' && b6.charged === 'none' && /kl_1102/.test(b6.err) && (await reqs('KL-1102')).length === 1
  && /리소스 팩/.test(b6t) && /과금 없음/.test(b6t), { b6, b6t, warn: lastWarn });
await fakeSet({ kl1303: 1 });
await send('KL-1303 동시 한도');
const c6 = (await settle('KL-1303'))[0];
ok('6-3 429 · 1303(동시 한도) → 대기열 줄 서기 없이 실패 · charged none · 한 번만', c6?.st === 'failed' && c6.charged === 'none' && (await reqs('KL-1303')).length === 1, { c6, warn: lastWarn });
await fakeSet({ kl5000: 1 });
await send('KL-500 서버 오류');
const s6 = (await settle('KL-500'))[0];
ok('6-4 500 · 5000 → 실패 · charged unknown(작업이 생겼는지 모름) · 한 번만', s6?.st === 'failed' && s6.charged === 'unknown' && (await reqs('KL-500')).length === 1, { s6, warn: lastWarn });
await panelClear(); await setS({ model: KO, mode: 'multimodal_reference', resolution: '720p', ratio: '16:9', duration: 5, audio_mode: 'native' });
await add('image_url', 'reference_image', cImg1, 'kl_a.png'); await add('video_url', 'reference_video', cVid, 'kl_v.mp4');
await send('KL-CONF [Video 1] 처럼 · 소리 만들기');
const x6 = (await settle('KL-CONF'))[0];
ok('6-5 3.0 Omni 참고 영상 + 소리 만들기(문서: off 만) → Kling 에 안 나감 · 실패 · charged none · 이유(소리)', x6?.st === 'failed' && x6.charged === 'none' && /소리/.test(x6.err) && (await reqs('KL-CONF')).length === 0, x6);
await panelClear(); await setS({ model: K3, mode: 'text_to_video', resolution: '720p', duration: 5 });
await send('KL-LONG ' + 'a'.repeat(3100));
const l6 = (await settle('KL-LONG'))[0];
ok('6-6 3.0 프롬프트 3072자 넘음 → 안 나감 · charged none', l6?.st === 'failed' && l6.charged === 'none' && (await reqs('KL-LONG')).length === 0, l6 && { st: l6.st, err: l6.err.slice(0, 80) });

// ── 7. 보낸 뒤 답이 끊김 → external_task_id 로 다시 물어 작업 번호를 되찾는다(두 번 만들지 않음) ──
await setS({ model: K4, mode: 'text_to_video', resolution: '720p', duration: 5 });
await fakeSet({ klDrop: 1 });
await send('KL-DROP 답이 끊김');
const d7 = (await settle('KL-DROP'))[0];
const d7req = await reqs('KL-DROP'), ext7 = d7req[0]?.body?.options?.external_task_id;
ok('7 답이 끊겨도 카드 성공 · 만들기 1번 · 외부 번호로 조회함', d7?.st === 'succeeded' && /^\d{18}$/.test(d7.task) && d7req.length === 1 && (await kl()).extQueries.includes(ext7), { d7, n: d7req.length, ext7, extQ: (await kl()).extQueries });

// ── 8. 같은 순간 Enter 두 번 → 요청 1건 · 카드 1장 ──
await panelClear(); await setS({ model: K4, mode: 'text_to_video', ratio: '16:9', duration: 5, resolution: '720p' });
await S(`S.getState().setCurrentProjectId(${JSON.stringify(pid)}); return 1;`);
await sleep(800);
await main.ev(`(() => { const ed = document.querySelector('[contenteditable="true"]'); ed.innerHTML = 'KL-DBL 같은 순간 두 번'; const k = () => ed.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); k(); k(); return 1; })()`);
await waitFor(() => reqs('KL-DBL'), (r) => r.length >= 1, 20000);
await sleep(2500);
ok('8 같은 순간 Enter 두 번 → Kling 만들기 1건 · 카드 1장', (await reqs('KL-DBL')).length === 1 && (await cards('KL-DBL')).length === 1, { reqs: (await reqs('KL-DBL')).length, cards: (await cards('KL-DBL')).length });

// ── 8-1. 엘리먼트(@어셋 — 라이브러리 인물) 섞기 — 번호 · 순서가 꼬이지 않고, BytePlus 에셋(asset://)이 Kling 으로 새지 않는다(12/15 사용자 "엘리먼트 괜찮은지") ──
//   @어셋 사진은 패널 사진 뒤에 [Image N] 으로 이어 붙고, Kling 에는 refer_image(image_NN)로 간다. 에셋이 BytePlus 에서 '인증 완료'(Active)여도 원본을 R2 로 올려 보낸다.
const libOf = async (file) => JSON.parse(await main.ev(`(async () => { const U = await import('/src/lib/utils.ts'); const b = await (await fetch('data:image/png;base64,${fs.readFileSync(R(file)).toString('base64')}')).blob(); return JSON.stringify({ id: await U.storeLibraryImage(new File([b], '${file}', { type: 'image/png' }), '${file}') }); })()`)).id;
const libS = await libOf('S.png'), libT = await libOf('T.png');
const elId = await S(`const st = S.getState(); const col = st.createCollection('KLW'); const act = { id: 'asset-klw', status: 'active', at: Date.now() };
  st.addElementAsset({ collectionId: col, category: 'character', name: 'KLW', description: '', images: [
    { id: 'klw1', libId: ${JSON.stringify(libS)}, thumbnailUrl: '', file_name: 'S.png', bpAssets: { '2DT': act, 'EVK': act, 'TA': act } },
    { id: 'klw2', libId: ${JSON.stringify(libT)}, thumbnailUrl: '', file_name: 'T.png', bpAssets: { '2DT': act, 'EVK': act, 'TA': act } }] });
  return S.getState().elementAssets.find(e => e.name === 'KLW').id;`);
const pill = `<span class="element-pill" data-element-id="${elId}" contenteditable="false">@KLW</span>`;
const md5of = (file) => crypto.createHash('md5').update(fs.readFileSync(R(file))).digest('hex').slice(0, 8);
const keyOf = (u) => decodeURIComponent(String(u)).split('?')[0].split('/').pop();
// ① 4.0 레퍼런스: 패널 사진 A + 패널 영상 + @KLW(사진 둘)
await panelClear(); await setS({ mode: 'multimodal_reference', ratio: '16:9', resolution: '1080p', duration: 5 });
await add('image_url', 'reference_image', cImg1, 'kl_a.png'); await add('video_url', 'reference_video', cVid, 'kl_v.mp4');
await send(`KL-EL [Image 1] 의 거리에 ${pill} 가 서 있고 [Video 1] 처럼 걷는다`);
Q.el = await one('KL-EL', 30000);
const elC = (Q.el?.body?.contents || []).filter((c) => c.type !== 'prompt'), elText = textOf(Q.el?.body);
const elImgs = elC.filter((c) => c.type === 'refer_image');
ok('8-1 4.0 레퍼런스 + @어셋(사진 둘): refer_image ×3(image_01 · 02 · 03) · feature_video(video_1) · 모두 http(asset:// 아님) · 주소 셋 다름',
  JSON.stringify(elImgs.map((c) => c.id)) === '["image_01","image_02","image_03"]' && elC.some((c) => c.type === 'feature_video' && c.id === 'video_1')
  && elC.every((c) => /^https?:/.test(c.url || '')) && new Set(elImgs.map((c) => c.url)).size === 3, { path: Q.el?.path, c: elC.map((c) => [c.type, c.id, String(c.url).slice(0, 30)]) });
ok('8-1 글: [Image 1] → @image_01 · @KLW → @image_02 @image_03 · [Video 1] → @video_1 (남은 [Image N] · @KLW 없음)',
  /^KL-EL @image_01 의 거리에 @image_02 @image_03 가 서 있고 @video_1 처럼 걷는다$/.test(elText) && !/\[(Image|Video) \d+\]|@KLW|asset:\/\//.test(elText), elText);
ok('8-1 순서: image_01 = 패널 사진(A.png) · image_02 = @어셋 첫 사진(S.png) · image_03 = 둘째(T.png)',
  keyOf(elImgs[0]?.url).includes(md5of('A.png')) && keyOf(elImgs[1]?.url).includes(md5of('S.png')) && keyOf(elImgs[2]?.url).includes(md5of('T.png')), elImgs.map((c) => keyOf(c.url)));
const elEnd = (await settle('KL-EL'))[0];
ok('8-1 카드 성공 · 카드의 apiPrompt = Kling 에 나간 글', elEnd?.st === 'succeeded' && elEnd.api === elText, { st: elEnd?.st, err: elEnd?.err, api: elEnd?.api });
// ② 3.0 Omni: 영상이 있으면 사진 4장까지 — 패널 A · B · C + @KLW(둘) = 5장 → 안 나감 · 이유
const cImg3 = await cacheOf(R('ai-character-close.png'), 'kl_c.png');
await panelClear(); await setS({ model: KO, mode: 'multimodal_reference', ratio: '16:9', resolution: '720p', duration: 5, audio_mode: 'off' });
await add('image_url', 'reference_image', cImg1, 'kl_a.png'); await add('image_url', 'reference_image', cImg2, 'kl_b.png'); await add('image_url', 'reference_image', cImg3, 'kl_c.png');
await add('video_url', 'reference_video', cVid, 'kl_v.mp4');
const w81 = await send(`KL-EL3 ${pill} 가 [Video 1] 처럼`);
await sleep(1500);
const el3 = await cards('KL-EL3');
ok('8-1 3.0 Omni 영상 + 사진 5장(패널 3 + @어셋 2) → Kling 에 안 나감 · 이유(4장)', (await reqs('KL-EL3')).length === 0 && ([...w81, ...el3.map((c) => c.err)].some((m) => /4장/.test(m || ''))),
  { warns: w81, cards: el3.map((c) => [c.st, c.err, c.charged]) });
// ③ 첫 프레임 모드 + @어셋 → 레퍼런스를 받는 모드가 아님 — 안 나감 · 이유
await panelClear(); await setS({ mode: 'image_to_video_first', resolution: '1080p', duration: 5 });
await add('image_url', 'first_frame', cImg1, 'kl_a.png');
const w82 = await send(`KL-ELF ${pill} 가 돌아본다`);
ok('8-1 첫 프레임 모드 + @어셋 → Kling 에 안 나감 · 이유(레퍼런스 모드에서만)', (await reqs('KL-ELF')).length === 0 && w82.some((m) => /어셋 멘션은/.test(m)), w82);
await panelClear(); await setS({});

// ── 9. 에이전트 — 설정 검사 · 작업함으로 보내기 ──
const ag = await S(`const A = await import('/src/lib/agent-inbox.ts'); const r = (q) => A.agentSettings(q).error || 'OK';
  return JSON.stringify([r({ model: '${K4}', mode: 'text_to_video', ratio: 'adaptive' }), r({ model: '${K3}', mode: 'multimodal_reference' }), r({ model: '${KF}', resolution: '1080p' }), r({ model: '${K4}', resolution: '720p', hdr: true }), r({ model: 'dreamina-seedance-2-0-260128', hdr: true }),
    r({ model: '${K4}', mode: 'text_to_video', resolution: '4k', hdr: true, ratio: '21:9', duration: 30 }), r({ model: '${K3}', mode: 'text_to_video', multi_shot: true, audio_mode: 'native', duration: 15 })]);`).then(JSON.parse);
ok('9 에이전트: 4.0 글→영상 adaptive · 3.0 레퍼런스 · Flash 1080p · 720p HDR · 시댄스에 hdr 은 거절 / 4.0 4K HDR 21:9 30초 · 3.0 멀티샷 소리는 받음', ag.slice(0, 5).every((x) => x !== 'OK') && ag[5] === 'OK' && ag[6] === 'OK', ag);
const job = async (id) => (await (await fetch(API + '/api/agent/jobs/' + id)).json());
const jobEnd = (id, ms = 90000) => waitFor(() => job(id), (s) => s.status === 'done' || s.status === 'failed', ms, 1000);
const ag1 = await post('/api/agent/jobs', { manual, projectId: pid, prompt: 'KL-AG1 [Image 1] 의 사람이 [Video 1] 처럼 걷는다',
  refs: [{ path: R('A.png') }, { path: R('kl-720p.mp4') }], settings: { model: K4, mode: 'multimodal_reference', resolution: '4k', hdr: true, ratio: '9:16', duration: 6 } });
const q1 = await one('KL-AG1 ', 60000);
const s1 = await jobEnd(ag1.j?.id);
ok('9-1 에이전트 레퍼런스 작업: omni-video/kling-4.0 · 4k · hdr · 9:16 · 6초 · [refer_image, feature_video] · 작업 done · 한 번만',
  ag1.st === 200 && q1?.path === 'omni-video/kling-4.0' && q1.body.settings.resolution === '4k' && q1.body.settings.dynamic_range === 'hdr' && q1.body.settings.aspect_ratio === '9:16' && q1.body.settings.duration === 6
  && JSON.stringify(q1.body.contents.slice(1).map((c) => c.type)) === '["refer_image","feature_video"]' && s1?.status === 'done' && (await reqs('KL-AG1 ')).length === 1,
  { st: ag1.st, err: ag1.j?.error, got: q1 && [q1.path, q1.body.settings, q1.body.contents.slice(1).map((c) => c.type)], job: s1?.status, jobErr: String(s1?.error || '').slice(0, 300) });
// 에이전트가 Kling 이 못 받는 영상(변 700px 아래)을 주면 — 안 나가고 이유
const ag2 = await post('/api/agent/jobs', { manual, projectId: pid, prompt: 'KL-AG2 작은 영상', refs: [{ path: R('asset-video.mp4') }], settings: { model: K4, mode: 'multimodal_reference', resolution: '1080p', ratio: '16:9', duration: 5 } });
const s2 = ag2.j?.id ? await jobEnd(ag2.j.id, 45000) : null;
ok('9-2 에이전트 레퍼런스 영상 864×496(Kling 은 변 700px 이상) → Kling 에 안 나감 · 이유', (await reqs('KL-AG2')).length === 0 && (ag2.st !== 200 || s2?.status === 'failed') && /700/.test(String(ag2.j?.error || s2?.error || '')),
  { st: ag2.st, err: String(ag2.j?.error || s2?.error || '').slice(0, 300), status: s2?.status });

// ── 10. 키 없음 → 목록 · 허용 · 설명서에서 빠짐 · 보내면 이유 ──
const off = await S(`S.getState().setKlingOn(false); const st = S.getState(); const b = { billingProjectKey: st.billingProjectKey, billingProjects: st.billingProjects };
  const A = await import('/src/lib/agent-inbox.ts'); const ids = A.buildAgentManual('t2').manual.models.map(y => y.id);
  return JSON.stringify({ a: M.isModelAllowed('${K4}', b), b: M.isModelAllowed('${KO}', b), mm: M.isModelAllowed('MiniMax-H3', b), inManual: ids.some(i => i.startsWith('kling')) });`).then(JSON.parse);
await setS({ model: K4, mode: 'text_to_video' });
const w10 = await send('KL-NOKEY 키 없음');
await S(`S.getState().setKlingOn(true); return 1;`);
ok('10 키 없음 → 네 줄 다 막힘(MiniMax 는 그대로) · 설명서에서 빠짐', off.a === false && off.b === false && off.mm === true && off.inManual === false, off);
ok('10 키 없음 → Kling 에 안 나감 · 이유', w10.some((m) => /Kling/.test(m)) && (await reqs('KL-NOKEY')).length === 0, w10);

// ── 11. 화면 오류 0 ──
const er = await main.ev(`JSON.stringify(window.__errs)`).then(JSON.parse);
ok('11 시험 내내 화면의 잡히지 않은 오류 0', er.length === 0, er);

await done();
