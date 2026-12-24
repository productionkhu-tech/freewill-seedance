// Seedance 2.6 · 2.6 Flash(26.12.16 준비 — BytePlus API 는 아직 'coming soon') — 2.5 · 2.5 Flash 와 같은 계열이라 store MODELS 두 줄 + 권한 표뿐이다.
// 확인하는 것: 목록 · 해상도(2.6 은 480p 없음 · Flash 는 1080p 있고 4k 없음) · 초안 없음(둘 다 — 모델 페이지 아이콘 ✗) · 권한(2.6 일반 화질은 누구나 · 4K 만 F열) ·
// 실제로 나가는 요청이 같은 설정의 2.5(· 2.5 Flash) 요청과 모델 이름만 다른가(모드마다) · 2.5 에서 옮겨 온 draft 저장값 · 4K 권한 ·
// 에이전트 설명서 · Atlas 길에는 없음. 시험 앱 · 가짜 BytePlus(3946) · 가짜 시트. 과금 없음.
import P from '../lib/ports.mjs';
import path from 'node:path'; import fs from 'node:fs';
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
const WAV = R('sd26-silence.wav'); wav(WAV);
const S26 = 'dreamina-seedance-2-6-261215', F26 = 'dreamina-seedance-2-6-flash-261215';
const S25 = 'dreamina-seedance-2-5-260628', F25 = 'dreamina-seedance-2-5-flash-261115';

for (let i = 0; i < 300; i++) { try { if ((await (await fetch(HOOK + '/state')).json()).tray) break; } catch {} await sleep(500); }
await fetch(HOOK + '/show');
let main;
for (let i = 0; i < 120 && !main; i++) { try { main = await connect(P.CDP, (t) => t.url.includes(P.APP_HOST) && !t.url.includes('mini')); } catch { await sleep(1000); } }
for (let i = 0; i < 240; i++) { try { if (await main.ev(`!!document.querySelector('[data-mini-toggle]')`)) break; } catch {} await sleep(500); }
await main.ev(`window.__errs = []; window.addEventListener('error', (e) => window.__errs.push('error: ' + (e.message || e.error))); window.addEventListener('unhandledrejection', (e) => window.__errs.push('rejection: ' + (e.reason && (e.reason.message || e.reason)))); 1`);
const S = (code) => main.ev(`(async () => { const M = window.__M || (window.__M = await import('/src/store.ts')); const R = window.__R || (window.__R = await import('/src/lib/send-request.ts')); const G = window.__G || (window.__G = await import('/src/lib/model-groups.ts')); const A = window.__A || (window.__A = await import('/src/lib/atlas.ts')); const S = M.useAppStore; ${code} })()`);
let manual = '';
for (let i = 0; i < 120 && !manual; i++) { try { const r = await fetch(API + '/api/agent/manual'); if (r.ok) manual = (await r.json()).version || ''; } catch {} if (!manual) await sleep(1000); }
for (let i = 0; i < 60; i++) { if (await S(`return S.getState().billingProjects.length > 0;`)) break; await sleep(1000); }
await S(`S.getState().setBillingProjectKey('EVK'); return 1;`);
const post = async (p, b) => { const r = await fetch(API + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) }); return { st: r.status, j: await r.json().catch(() => null) }; };
const cmd = (command, args) => post('/api/agent/commands', { manual, command, args, wait: 30 }).then((r) => r.j);
const seen = async () => (await (await fetch(FAKE + '/__seen')).json());
const roster = (o) => fetch(FAKE + '/__roster', { method: 'POST', body: JSON.stringify(o) });
const waitFor = async (fn, pred, ms = 60000, step = 500) => { let v; for (let t = 0; t < ms; t += step) { v = await fn(); if (pred(v)) return v; await sleep(step); } return v; };
// 시트 권한을 바꾼 뒤 화면이 새 값을 받을 때까지(App 의 60초 확인을 기다리지 않고 바로 묻게 한다)
const grants = () => S(`const b = S.getState().billingProjects.find(x => x.id === 'EVK'); return JSON.stringify({ a25: !!b?.allow25, k25: !!b?.allow4k25 });`).then(JSON.parse);
const setGrant = async (o) => {
  await roster({ EVK: o });
  return waitFor(async () => { await main.ev(`window.dispatchEvent(new CustomEvent('seedance:refresh-projects')); 1`); return grants(); },
    (g) => ('allow25' in o ? g.a25 === o.allow25 : true) && ('allow4k25' in o ? g.k25 === o.allow4k25 : true), 70000, 2000);
};
const cacheOf = async (f, name) => (await (await fetch(API + '/api/cache', { method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'x-filename': encodeURIComponent(name) }, body: fs.readFileSync(f) })).json()).cacheId;

// ── 0. 표(데이터 한 줄씩)만 보고 정해지는 것 ──
// kling 가지와 합친 뒤(12/17) 순서는 H3 → Highspeed → Kling 3.0 · 3.0 Omni → 2.6 → 2.6 Flash → 2.5 (minimax 0번 순서 시험과 같은 줄)
ok('0 목록 순서: MiniMax Highspeed · Kling 둘 · FLUX 둘 · Muse 다음에 2.6 · 2.6 Flash · 2.5 · 2.5 Flash · 이름', await S(`const ids = M.MODELS.map(m => m.id); const i = ids.indexOf('MiniMax-H3-Highspeed');
  const nm = (id) => M.MODELS.find(m => m.id === id)?.name;
  return ids[i + 1] === 'kling-3.0' && ids[i + 2] === 'kling-3.0-omni' && ids.slice(i + 3, i + 6).join() === 'flux-3.1-video,flux-3.1-video-fast,muse-video-2.0' && ids[i + 6] === '${S26}' && ids[i + 7] === '${F26}' && ids[i + 8] === '${S25}' && ids[i + 9] === '${F25}' && nm('${S26}') === 'Seedance 2.6' && nm('${F26}') === 'Seedance 2.6 Flash';`));
ok('0 해상도: 2.6 720p·1080p·4k(480p 없음) · 2.6 Flash 720p·1080p · 2.5 · 2.5 Flash 는 그대로', await S(`const r = (id) => M.modelResolutions(id).join();
  return r('${S26}') === '720p,1080p,4k' && r('${F26}') === '720p,1080p' && r('${S25}') === '480p,720p,1080p,4k' && r('${F25}') === '480p,720p';`));
ok('0 해상도 내리기: 2.6 480p→720p(바닥으로 올림) · 2.6 Flash 4k→1080p · 480p→720p', await S(`const c = M.clampResolution;
  return c('${S26}', '480p', true) === '720p' && c('${F26}', '4k', true) === '1080p' && c('${F26}', '480p', true) === '720p' && c('${S26}', '4k', true) === '4k' && c('${S26}', '4k', false) === '1080p';`));
ok('0 길이 4~30 · 자동(-1) 있음 · 출력 mov/mp4(기본 mov) — 2.5 와 같음', await S(`return [M.modelDurationRange('${S26}').join(), M.modelDurationRange('${F26}').join()].join('|') === '4,30|4,30'
  && M.modelHasAutoDuration('${S26}') && M.modelHasAutoDuration('${F26}') && M.modelOutputFormats('${F26}').join() === 'mov,mp4' && M.resolveOutputFormat('${S26}') === 'mov';`));
ok('0 초안: 2.6 · 2.6 Flash 둘 다 없음(저장값 true 여도 꺼짐) · 2.5 는 그대로 있음', await S(`return !M.modelSupportsDraft('${S26}') && !M.modelSupportsDraft('${F26}') && M.modelSupportsDraft('${S25}')
  && M.draftEffective('${S26}', true) === false && M.draftEffective('${F26}', true) === false && M.draftEffective('${S25}', undefined) === true;`));
ok('0 레퍼런스 한도: 2.6 = 2.5(30·10·10 · 편집 10 · 연장 10/30/10) · 2.6 Flash = 2.5 Flash(10·5·5)', await S(`const k = (id, mo) => JSON.stringify(M.modeRefCaps(id, mo));
  return ['multimodal_reference', 'edit_video', 'extend_video'].every(mo => k('${S26}', mo) === k('${S25}', mo) && k('${F26}', mo) === k('${F25}', mo))
    && M.modelImageMax('${S26}') === 30 && M.modelImageMax('${F26}') === 10 && M.modelVideoMax('${F26}') === 5 && M.modelAudioMax('${F26}') === 5;`));
ok('0 omni_reference_task_type · 비율 고정 · 길이 고정 모드 — 2.5 와 같음', await S(`const modes = ['text_to_video', 'image_to_video_first', 'image_to_video_first_last', 'multimodal_reference', 'edit_video', 'extend_video'];
  return modes.every(mo => M.modelRefTaskType('${S26}', mo) === M.modelRefTaskType('${S25}', mo) && M.modelRefTaskType('${F26}', mo) === M.modelRefTaskType('${F25}', mo)
    && M.ratioLockedFor('${S26}', mo) === M.ratioLockedFor('${S25}', mo) && M.durationLockedFor('${F26}', mo) === M.durationLockedFor('${F25}', mo));`));
ok('0 권한: 2.6 · 2.6 Flash 일반 화질은 누구나(사용자 12/16) · 2.6 4K 만 allow4k25 · Flash 는 4K 없음 · 2.5 는 그대로 allow25', await S(`return M.modelGrant('${S26}') === undefined && M.modelGrant('${F26}') === undefined && M.modelGrant('${S25}') === 'allow25'
  && M.fourKNeedsGrant('${S26}') === true && M.fourKNeedsGrant('${F26}') === false && M.fourKNeedsGrant('${S25}') === true;`));
ok('0 SOTA ★ 는 2.6 · 2.5 는 내려옴 · ByteDance 묶음 맨 위가 2.6', await S(`const g = G.groupModelsByCompany(M.MODELS.filter(m => !m.retired)).find(x => x.provider === 'byteplus');
  return G.isSotaModel('${S26}') && !G.isSotaModel('${S25}') && !G.isSotaModel('${F26}') && g?.options[0]?.id === '${S26}';`));
ok('0 Atlas 길에는 없다(Atlas 모드 목록에서 빠짐) · 2.5 는 그대로 있음', await S(`return !A.atlasHasModel('${S26}') && !A.atlasHasModel('${F26}') && A.atlasHasModel('${S25}');`));

ok('0 2.6 Flash 는 출시 보류(retired) — 고를 수 있는 목록 · 동시 생성 후보에 없음 · 표 줄은 남음', await S(`const st = S.getState(); const b = { billingProjectKey: st.billingProjectKey, billingProjects: st.billingProjects };
  return !M.PICKABLE_MODELS.some(m => m.id === '${F26}') && !M.dualPickable('${F26}', b) && M.MODELS.some(m => m.id === '${F26}' && m.retired) && M.PICKABLE_MODELS.some(m => m.id === '${S26}');`));
// ── 1. 실제로 나가는 요청 — 같은 설정의 2.5(· 2.5 Flash) 요청과 모델 이름만 달라야 한다 ──
const pid = (await cmd('project.create', { name: 'SD26 ' + Date.now() % 100000, open: true }))?.result?.id;
ok('프로젝트', !!pid);
const setS = (o) => S(`S.getState().updateProjectSettings(${JSON.stringify(pid)}, ${JSON.stringify({ mode: 'text_to_video', ratio: '16:9', resolution: '720p', duration: 5, output_count: 1, generate_audio: true, return_last_frame: false, ...o })}); S.getState().setCurrentProjectId(${JSON.stringify(pid)}); return 1;`);
const add = (type, role, cacheId, name) => S(`S.getState().addAsset(${JSON.stringify(pid)}, { type: ${JSON.stringify(type)}, url: '', role: ${JSON.stringify(role)}, file_name: ${JSON.stringify(name)}, cacheId: ${JSON.stringify(cacheId)}, thumbnailUrl: 'data:image/png;base64,iVBORw0KGgo=' }); return 1;`);
const panelClear = () => S(`S.getState().replaceAllAssets(${JSON.stringify(pid)}, []); return 1;`);
let lastWarn = [];
const send = (tag) => S(`const w = []; const pr = S.getState().projects.find(x => x.id === ${JSON.stringify(pid)}); await R.sendRequest({ projectId: pr.id, promptHtml: ${JSON.stringify(tag + ' 천천히 걸어간다')}, settings: pr.settings, assets: pr.assets }, { warn: (m) => w.push(m) }); return JSON.stringify(w);`).then(JSON.parse).then((w) => (lastWarn = w));
const card = (tag) => S(`const pr = S.getState().projects.find(x => x.id === ${JSON.stringify(pid)}); const m = pr.messages.find(m => m.role === 'system' && (m.promptText || '').includes(${JSON.stringify(tag)})); return JSON.stringify(m ? { id: m.id, st: m.status, task: m.taskId || '', used: m.usedSettings || null, err: (m.error || '').slice(0, 200) } : null);`).then(JSON.parse);
const postOf = async (tag) => { const c = await waitFor(() => card(tag), (c) => !!c && (!!c.task || c.st === 'failed'), 60000); const p = (await seen()).filter((x) => JSON.stringify(x).includes(tag)).pop(); return { c, p }; };
// 요청을 비교할 모양으로: 모델 · 글(태그) · 주소(올릴 때마다 다름)만 지운다. 칸 순서 · 역할 · 나머지 값은 그대로.
const norm = (p) => JSON.stringify(p, (k, v) => (k === 'model' ? undefined : k === 'text' ? 'T' : k === 'url' ? 'U' : v));
const cImg = await cacheOf(R('ai-character.png'), 'sd26_char.png'), cVid = await cacheOf(R('frame-T2.mp4'), 'sd26_vid.mp4'), cAud = await cacheOf(WAV, 'sd26_aud.wav');
const pair = async (name, a, b, settings, assets = []) => {
  const out = [];
  for (const [model, tag] of [[a, `S26-${name}-A`], [b, `S26-${name}-B`]]) {
    await panelClear(); for (const x of assets) await add(...x);
    await setS({ ...settings, model });
    await send(tag);
    out.push({ model, ...(await postOf(tag)), warn: lastWarn });
  }
  const [x, y] = out;
  const nm = { [S26]: '2.6', [F26]: '2.6 Flash', [S25]: '2.5', [F25]: '2.5 Flash' };
  ok(`1 ${name}: ${nm[b]} 요청 = ${nm[a]} 요청(모델만 다름) · 경고 없음`,
    !!x.p && !!y.p && x.p.model === a && y.p.model === b && norm(x.p) === norm(y.p) && !x.warn.length && !y.warn.length,
    { a: x.p && norm(x.p), b: y.p && norm(y.p), wa: x.warn, wb: y.warn, ca: x.c, cb: y.c });
  return y;
};
// 기본값끼리 — 2.6 기본(720p · 초안 없음)은 2.5 Flash 기본과 같은 요청이어야 한다(2.5 기본은 초안이라 다르다)
const t2v = await pair('글→영상 기본값', F25, S26, { draft: undefined });
ok('1 2.6 기본: 720p · draft 칸 없음', t2v.p?.resolution === '720p' && !('draft' in (t2v.p || {})), t2v.p);
await pair('글→영상 1080p', S25, S26, { draft: false, resolution: '1080p' });
await pair('첫 프레임', S25, S26, { draft: false, mode: 'image_to_video_first' }, [['image_url', 'first_frame', cImg, 'sd26_char.png']]);
await pair('레퍼런스(사진 + 소리)', S25, S26, { draft: false, mode: 'multimodal_reference' }, [['image_url', 'reference_image', cImg, 'sd26_char.png'], ['audio_url', 'reference_audio', cAud, 'sd26_aud.wav']]);
await pair('편집', S25, S26, { draft: false, mode: 'edit_video', ratio: 'adaptive', duration: -1 }, [['video_url', 'reference_video', cVid, 'sd26_vid.mp4']]);
await pair('연장', S25, S26, { draft: false, mode: 'extend_video', ratio: 'adaptive' }, [['video_url', 'reference_video', cVid, 'sd26_vid.mp4']]);
// 2.6 Flash 는 출시 보류(12/20 — retired) — 보내기 짝 시험은 뺐다(열리면 ff 이전 커밋에서 되살림: Flash 720p · 레퍼런스 · 1080p).

// ── 2. 저장된 값이 그 모델에 없을 때 · 4K 권한 ──
await panelClear();
await setS({ model: S26, draft: false, resolution: '480p' }); await send('S26-480');
const p480 = await postOf('S26-480');
ok('2 2.6 에 480p 가 저장돼 있으면 720p 로 나간다(비싼 쪽으로 튀지 않음)', p480.p?.resolution === '720p', { p: p480.p?.resolution, warn: lastWarn });
// 4K 가 아예 없는 모델에 남은 4k — 2.6 Flash 가 보류라 2.5 Flash(480p · 720p)로 본다
await setS({ model: F25, draft: false, resolution: '4k' }); await send('F25-4K');
const pF4 = await postOf('F25-4K');
ok('2 2.5 Flash 에 4k 가 저장돼 있으면 720p 로 나간다 · 알림은 "4K 가 없어"(권한 이야기 아님 — 26.12.16 고침)',
  pF4.p?.resolution === '720p' && lastWarn.length === 1 && lastWarn[0].includes('Seedance 2.5 Flash 에는 4K 가 없어') && !lastWarn[0].includes('권한'), { p: pF4.p?.resolution, warn: lastWarn });
const g0 = await setGrant({ allow4k25: false });
await setS({ model: S26, draft: false, resolution: '4k' }); await send('S26-4K-NO');
const p4n = await postOf('S26-4K-NO');
ok('2 2.6 4K — 시트 4K 권한(allow4k25) 없으면 1080p 로 낮추고 알림(2.5 와 같은 규칙)', !g0.k25 && p4n.p?.resolution === '1080p' && lastWarn.some((w) => w.includes('4K')), { g0, p: p4n.p?.resolution, warn: lastWarn });
const g1 = await setGrant({ allow4k25: true });
await send('S26-4K-OK');
const p4y = await postOf('S26-4K-OK');
ok('2 2.6 4K — 권한 있으면 4k 그대로', g1.k25 && p4y.p?.resolution === '4k', { g1, p: p4y.p?.resolution, warn: lastWarn });

// 2.5 초안 프로젝트를 2.6 으로 바꾼 경우 — 저장된 draft:true 가 남아 있어도 초안으로 나가지 않는다(바로 720p)
await setS({ model: S26, draft: true, resolution: '720p' }); await send('S26-WASDRAFT');
const pWas = await postOf('S26-WASDRAFT');
ok('2 draft:true 저장값이 남은 2.6 → 초안 없이 720p(위 기본 요청과 같은 모양)', !!pWas.p && !('draft' in pWas.p) && pWas.p.resolution === '720p' && norm(pWas.p) === norm(t2v.p) && pWas.c?.used?.draft === false,
  { p: pWas.p && norm(pWas.p), used: pWas.c?.used, warn: lastWarn });

// ── 3. 모델 권한(2.5 칸) ──
const g2 = await setGrant({ allow25: false });
const allowedNow = await S(`const st = S.getState(); const b = { billingProjectKey: st.billingProjectKey, billingProjects: st.billingProjects }; return JSON.stringify([M.isModelAllowed('${S26}', b), M.isModelAllowed('${S25}', b)]);`).then(JSON.parse);
ok('3 시트 2.5 권한을 꺼도 2.6 은 쓸 수 있다 · 2.5 만 막힘', !g2.a25 && JSON.stringify(allowedNow) === '[true,false]', { g2, allowedNow });
await setS({ model: S26, draft: false, resolution: '720p' }); await send('S26-NO25');
const pNo25 = await postOf('S26-NO25');
ok('3 2.5 권한 없는 코드로도 2.6 720p 는 나간다(경고 없음)', pNo25.p?.model === S26 && !lastWarn.length, { p: pNo25.p?.model, warn: lastWarn });
const before = (await seen()).length;
await setS({ model: S25, draft: false, resolution: '720p' }); await send('S25-NOGRANT');
await sleep(1500);
ok('3 같은 코드로 2.5 는 아무것도 안 나간다(알림만 — 예전 그대로)', (await seen()).length === before && lastWarn.some((w) => w.includes('Seedance 2.5 권한')), { warn: lastWarn });
await setGrant({ allow25: true });

// ── 4. 에이전트 설명서 ──
const man = await (await fetch(API + '/api/agent/manual')).json();
const mm = (id) => (man.manual?.models || []).find((m) => m.id === id);
const m26 = mm(S26), mF = mm(F26);
ok('4 설명서: 2.6(권한 없음 · 4K 만 권한 · 초안 없음 draft null · 가이드 sd25-pe · 설명 셋) · 2.6 Flash 는 없음(출시 보류)',
  !!m26 && !mF && m26.needsGrant === false && m26.fourKNeedsGrant === true && m26.draft === null
  && m26.resolutions.join() === '720p,1080p,4k' && m26.guide === 'sd25-pe' && m26.notes.length === 3,
  { m26: m26 && { ...m26, modes: undefined }, mF: mF && { ...mF, modes: undefined } });

// ── 5. 화면 오류 ──
const errs = await main.ev(`JSON.stringify(window.__errs)`).then(JSON.parse);
ok('5 화면 오류 0', errs.length === 0, errs);
await done();
