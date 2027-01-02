// 시험을 시험한다 — 앱 코드의 사본을 일부러 한 곳씩 망가뜨리고, 맡은 시험이 잡는지 본다(글: 검사하는 것을 검사하기).
//   node tests/harness/break-check.mjs [--only 이름] [--slots 2] [--from 7] [--plan]   (--from: 이 슬롯부터 쓴다 — 전체 시험과 같이 돌릴 때)
// 저장소는 건드리지 않는다(사본만). 실제로 났던 버그나 나면 크게 다치는 곳만 적는다. 못 잡으면 시험을 고친다.
// 먼저 '안 망가뜨린 사본' 에서 그 시험이 통과하는지도 본다 — 원래 깨져 있던 걸 잡았다고 하지 않게.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { DATA, HARNESS, startSlot, stopSlot, slotFree } from './lib/app.mjs';
import { makeFixtures } from './lib/fixtures.mjs';
import { dropTree, makeTree, mutate } from './lib/tree.mjs';
import { friction } from './lib/friction.mjs';

const S = 'src/lib/send-request.ts', C = 'src/lib/bp-certify.ts', P = 'src/lib/same-pixels.ts';
// [이름, 시험, 파일, 찾을 글, 바꿀 글, 같이 망가뜨릴 곳?[[파일, 찾을 글, 바꿀 글], …]]
const BREAKS = [
  ['자동 인증이 같은 그림을 못 알아봄', 'same-picture', S, 'pick = (im) => isPhotoOf(im, plan.src.cacheId);', "pick = (im) => (im.libId || '').slice(0, 12) === (plan.src.cacheId || '').slice(0, 12);"],
  ['점 하나 다른 사진을 같다고 함', 'same-picture', P, "const sum = new Uint8Array(await crypto.subtle.digest('SHA-256', all));", "const sum = new Uint8Array(await crypto.subtle.digest('SHA-256', new Uint8Array(32)));"],
  ['움직이는 PNG 를 멈춘 그림으로 봄', 'same-picture', P, "if (t === 'acTL') return null;", ''],
  ['캐시 정리해도 영상 기록이 남음', 'video-record', 'src/components/Sidebar.tsx', 'if (mediaOk) forgetAllVideos();', ''],
  ['다른 팀 프로젝트의 기록을 씀', 'video-record', C, 'const v = videoAssets.get(vKey(scope, cacheId));', 'const v = [...videoAssets].find(([k]) => k.endsWith(`:${contentKey(cacheId)}`))?.[1];'],
  ['첫 · 끝 프레임 순서(옛 버그)', 'frames', S, 'const currentAssets = assets.length > 1 && assets.every(a => a.role in FRAME_RANK)', 'const currentAssets = assets.length < 0 && assets.every(a => a.role in FRAME_RANK)'],
  ['기다리는 사이 코드가 바뀌어도 보냄', 'cancel', S, '          if (why) { failed(sysMsgId, `${why}\\n\\n(자동 인증은', '          if (false as boolean) { failed(sysMsgId, `${why}\\n\\n(자동 인증은'],
  ['취소해도 다시 보냄', 'cancel', S, "if (!card || card.status === 'failed') return;", 'if (!card) return;'],
  ['저작권 막힘도 자동 인증하려 함', 'auto-certify', S, 'const face = /PrivacyInformation|real person/i.test(err);', 'const face = /PrivacyInformation|real person|PolicyViolation/i.test(err);'],
  ['막힌 칸을 6번까지만 고침(옛 버그)', 'modes', S, 'const MAX_FIX = Math.min(16,', 'const MAX_FIX = Math.min(6,'],
  ['정리 확인을 10분마다', 'evict-watch', C, 'setInterval(run, 60 * 60_000)', 'setInterval(run, 10 * 60_000)'],
  ['대기열이 꽉 차면 카드를 실패시킴(옛 동작)', 'busy-line', S, 'busy: (!offBp || isFl || isMt) && isLineFull(res.status, data),', 'busy: false,'],
  ['줄에서 취소해도 보냄', 'busy-line', 'src/lib/busy-line.ts', 'for (let i = line.length - 1; i >= 0; i--) if (!line[i].w.wanted()) line.splice(i, 1)[0].w.left?.(false);', '',
    [[S, "          if (!waiting()) return 'end';", '']]],   // 막는 곳이 둘(줄 정리 · 보내기 직전, 12/25~) — 한 곳만 망가뜨리면 다른 곳이 막아 준다
  ['보내는 순간 취소한 카드를 줄로 되돌림(나중에 나가 과금)', 'busy-line', S, "            if (!waiting()) {\n              if (r.charged", "            if (false as boolean) {\n              if (r.charged"],
  ['쓰기 한도(안 풀리는 429)도 줄에 세움', 'busy-line', 'src/lib/busy-line.ts', '  return !/SetLimit|Overdue', '  return true || !/SetLimit|Overdue'],
  ['기다린 카드가 저마다 물어봄', 'busy-line', 'src/lib/busy-line.ts', '  if (l.pumping) return;', ''],
  ['보내던 중 끊긴 것도 다시 보냄(두 번 과금)', 'busy-line', 'server.ts', 'if (!neverSent(e)) throw e;', ''],
  ['줄에 선 카드의 파일을 붙잡지 않음', 'busy-line', 'server.ts', 'for (const k of keys) r2KeyRefCount.set(k, (r2KeyRefCount.get(k) || 0) + 1);', ''],
  ['줄에서 기다린 카드도 코드를 다시 안 봄', 'busy-line', S, '          if (why) { failed(sysMsgId, `${why}\\n\\n(${who} 대기열', '          if (false as boolean) { failed(sysMsgId, `${why}\\n\\n(${who} 대기열'],
  ['오류 글이 상자 밖으로 나감(옛 모양)', 'error-card', 'src/components/ChatArea.tsx', 'min-w-0 flex-1 [overflow-wrap:anywhere]', ''],
  ['2.5 영상 화소를 2.0 값으로 막음', 'error-card', 'src/store.ts', '  refVideoMaxPx: 4096 * 2160,', ''],
  ['설정 패널만 화소 한도를 안 넘김', 'error-card', 'src/components/SettingsPanel.tsx', 'refVidMin, modelRefVideoMaxPx(settings.model), modelMediaShape(settings.model))', 'refVidMin, undefined, modelMediaShape(settings.model))'],
  ['고칠 수 없는 칸의 이유를 안 남김', 'error-card', S, 'const whyNoFix = (err: string) => (!PERSONAL', 'const whyNoFix = (err: string) => (false as boolean'],
  ['에이전트에게 기다리는 이유를 안 알림', 'agent-wait', 'src/components/ChatArea.tsx', "const waitingOf = (m: any) => (m?.status === 'queued' && !m.taskId && m.bpFix", "const waitingOf = (m: any) => (false && m.bpFix"],
  ['에이전트가 기다리는 카드를 못 멈춤(옛 동작)', 'agent-wait', 'src/components/ChatArea.tsx', "if (!m.taskId && m.status === 'queued' && (m as any).bpFix) {", "if (false as boolean) {"],
  ['에이전트에게 charged · canceled 칸을 안 줌', 'agent-wait', 'src/components/ChatArea.tsx', "const flagsOf = (m: any) => ({", "const flagsOf = (m: any) => ({} || {"],
  ['끊김의 charged 를 서버가 안 알림', 'agent-wait', 'server.ts', "error: createFailText(error), ...(neverSent(error) ? { charged: 'none' } : net ? { charged: 'unknown' } : {})", "error: createFailText(error)"],
  ['본편이 대기열에 막히면 실패', 'busy-line', 'src/components/ChatArea.tsx', "if (!atlasDraft && isLineFull(res.status, data)) { busyError = byteplusErrorText(data); return 'busy'; }", ''],
  ['HappyWan 편집 · 연장을 auto 로 보냄(모드가 서버에 안 감)', 'happywan', S, "    : want === 'edit' || want === 'extend' ? (types.includes('reference_video') ? want : 'auto') : 'auto';", "    : 'auto';"],
  ['HappyWan 프롬프트에 [Image N] 을 그대로 보냄', 'happywan', S, 'const text = hwPromptText(content[0]?.text);', "const text = String(content[0]?.text || '');"],
  ['HappyWan 5xx 를 과금 없음으로 판정(두 번 과금 길)', 'happywan', 'server.ts', "const charged = response.ok || response.status >= 500 || response.status === 408 ? 'unknown' : 'none';", "const charged = response.ok ? 'unknown' : 'none';"],
  ['HappyWan 젊은 UNKNOWN 을 만료로 닫음', 'happywan', 'server.ts', "if (data.raw_status === 'UNKNOWN' && madeAt && Date.now() - madeAt < 23 * 3600_000) {", 'if (false as boolean) {'],
  ['화면을 못 푸는 원본(ProRes)을 검은 화면으로 둠(12/12)', 'happywan', 'src/components/ChatArea.tsx', "if (v.videoWidth === 0 && !isProxySrc(activeSrc)) { autoPause(v); setNoPicture(true); }", 'if (false as boolean) { autoPause(v); setNoPicture(true); }'],
  ['사본이 생겨도 다시 안 물음(12/12)', 'happywan', 'src/components/ChatArea.tsx', "if (!noPicture || !proxySrc || PERSONAL) return;", 'return;'],
  ['정리 뒤 옛 번호를 돌려줌(옛 버그)', 'evict', 'worker/seedance-gateway.js', 'try { await env.SD_TOKENS.delete(`ast:lock:${project}:${x.Name}`); } catch {}', ''],
  // MiniMax(26.12.12~)
  ['MiniMax 프롬프트에 [Image N] 을 그대로 보냄', 'minimax', 'src/lib/minimax.ts', '  return swapTags(text, { ref: (k, n) => `reference', "  if (text) return text;\n  return swapTags(text, { ref: (k, n) => `reference"],
  ['MiniMax 생성 중 · 끝난 작업에도 DELETE 를 부름(끝난 기록이 지워짐)', 'minimax', 'server.ts', '      const st = q.data?.status;\n      if (st === \'running\') return res.status(409).json(running);', "      const st = 'queued' as string;\n      if (st === 'running') return res.status(409).json(running);"],
  ['MiniMax 죽은 결과 주소를 새로 받지 않음(보관 실패)', 'minimax', 'ncp.ts', '        if (r.status === 403 || r.status === 410) {', '        if (false as boolean) {'],
  ['MiniMax 5xx 를 과금 없음으로 판정(두 번 과금 길)', 'minimax', 'src/lib/minimax.ts', "  if (code && MM_RETRY_CODES.has(code)) return 'unknown';", "  if (code && MM_RETRY_CODES.has(code)) return 'none';"],
  // 무작위 조작(26.12.25~)
  ['순서를 바꾼 틱에 보내면 옛 번호로 나감', 'random', S, "      if (a) {\n        pill.setAttribute('data-name', a.name);", "      if (a && (false as boolean)) {\n        pill.setAttribute('data-name', a.name);"],
  ['Enter 를 연타하면 두 번 나감', 'random', 'src/components/ChatArea.tsx', '    if (!project || sendingNow(project.id)) return;\n    const pid = project.id;\n    // 동시 생성', '    if (!project) return;\n    const pid = project.id;\n    // 동시 생성'],
  ['새 회사 영상이 보관함의 unknown 폴더로 감', 'random', 'src/lib/model-access.ts', "  [/^muse-/i, 'meta'],", ''],
  // FLUX(26.12.25~)
  ['FLUX 앞단의 일시 오류를 작업 실패로 닫음(과금된 영상을 잃음)', 'flux', 'src/lib/flux.ts', "!['error', 'failed'].includes(rawStatus(j)) ||", 'true ||'],
  ['FLUX 주소 없이 끝난 작업을 먼저 시트에 적음(서버가 더 안 물어 영상을 잃음)', 'flux', 'server.ts', "(data?.no_url && data?.hw && data?.status === 'expired')", '(data?.no_url && data?.hw)'],
  ['FLUX 접수 크레딧을 안 남김(시트의 크레딧 칸이 늘 빔)', 'flux', 'server.ts', "...(typeof j?.cost === 'number' && j.cost >= 0 ? { cost: j.cost } : {})", '...{}'],
  ['FLUX 결과가 지워진 작업을 끝없이 생성 중으로 둠', 'flux', 'src/lib/flux.ts', "return ageMs > (raw === 'generating' ? staleMs : FL_KEEP_MS);", 'return false;'],
  ['FLUX 보관된 영상을 실패로 닫음', 'flux', 'server.ts', "if (q.data.raw_status === 'lost' && (PERSONAL", "if (false && (PERSONAL"],
  ['FLUX 카드를 BytePlus 줄에 같이 세움', 'flux', S, "}, isFl ? 'bfl' : isMt ? 'meta' : 'byteplus');", "}, 'byteplus');"],
  ['FLUX 편집 동시 생성을 길이로 막음', 'flux', 'src/store.ts', 'const srcLen = !nextOmni && !!nm?.noAutoDuration && durationLockedFor(model, next.mode);', 'const srcLen = false;'],
  // Muse Video 2(26.12.25~)
  ['메타 영상을 맞추지 않고 그대로 보냄(거의 다 거절됨)', 'meta', 'server.ts', 'if (small && v.info.mp4 && fitsAsIs(v.info, w, h, MT_FPS, maxSec))', 'if (small || v.info.mp4)'],
  ['메타 영상을 맞추는 사이 카드를 지워도 보냄(받을 카드가 없는데 과금)', 'meta', 'server.ts', "if (res.destroyed) { letGo();", "if (false) { letGo();"],
  ['메타의 모르는 실패를 과금 없음으로 읽음', 'meta', 'server.ts', "code: `mt_${(charged === 'none' && mtErrorCode(j)) || http}`", "code: `mt_${mtErrorCode(j) || response.status}`"],
  ['메타 결과를 키 없이 받음(보관 · 재생이 모두 실패)', 'meta', 'server.ts', "headers: { ...(init.headers || {}), Authorization: `Bearer ${mtKey()}` } });", "headers: { ...(init.headers || {}) } });"],
  ['메타가 딴 곳으로 넘기면 키까지 보냄', 'meta', 'server.ts', "    r = await fetch(next, { ...init, redirect: 'manual' });", "    r = await fetch(next, { ...init, redirect: 'manual', headers: { ...(init.headers || {}), Authorization: `Bearer ${mtKey()}` } });"],
  ['메타 앞단의 일시 오류를 작업 실패로 닫음(과금된 영상을 잃음)', 'meta', 'server.ts', "if (!r.ok || (!mtIsJob(j, taskId) && String(j?.id ?? '') !== taskId)) {", 'if (!j) {'],
  ['메타 실패 작업에 과금 없음이라고 적음(문서에 없음)', 'meta', 'src/lib/meta.ts', '    // 실패 · 검수에 걸린 작업을 청구하는지는', "    out.charged = 'none';\n    // 실패 · 검수에 걸린 작업을 청구하는지는"],
  // Kling 열기 · 4.0 출시 예정(26.12.30~)
  ['3.0 을 열면 4.0 도 보내짐(출시 예정이 풀림)', 'kling', 'src/store.ts', "return !!klSoonName(model) || (modelProvider(model)", "return (modelProvider(model)"],
  ['4.0 줄이 목록에서 사라짐', 'kling', 'src/components/SettingsPanel.tsx', "pickRows.some(m => m.provider === 'kling') ?", "(false as boolean) ?"],
  ['Kling 키가 없는 팀에 4.0 줄만 남음', 'kling', 'src/components/SettingsPanel.tsx', "pickRows.some(m => m.provider === 'kling') ?", "(true as boolean) ?"],
  ['4.0 을 서버에 바로 보내면 까닭이 딴 말', 'kling', 'server.ts', "if (klSoonName(model)) return res", "if (false as boolean) return res"],
  ['열려 있어도 3.0 이 계속 잠김', 'kling', 'src/store.ts', "(useAppStore.getState() as any).klingOpen !== true);", "true);"],
  // Muse Video 2 를 Atlas 로(27.1.2~) — 'atlas-e2e' 는 개인판을 스스로 띄우는 시험(atlas/e2e.mjs)이다
  ['Atlas 길에서는 Muse 영상을 맞추지 않음(거의 다 거절됨)', 'atlas-e2e', 'server.ts', '      if (museSrc.length) {\n', '      if (false as boolean) {\n'],
  ['Atlas 길에서 영상을 맞추는 사이 카드를 지워도 보냄(받을 카드가 없는데 과금)', 'atlas-e2e', 'server.ts', 'if (res.destroyed) { fit.letGo();', 'if (false as boolean) { fit.letGo();'],
  ['Atlas 로 만든 MiniMax 카드를 MiniMax 길로 받음(옛 버그 — 못 받음)', 'atlas-e2e', 'src/components/ChatArea.tsx', "const via = isAtlasTaskId(taskId) ? 'atlas' : modelProvider(msgModel);", 'const via = modelProvider(msgModel) as string;',
    [['server.ts', "MM_TASK_RE.test(id) && !isAtlasTaskId(id) &&", 'MM_TASK_RE.test(id) &&']]],
  ['Atlas 길 Muse 에 이어 만들기가 그대로 보임', 'atlas-e2e', 'src/store.ts', 'if (m?.atlasCaps?.modes && onAtlasRoute()) return m.atlasCaps.modes;', ''],
  // 창 접기(26.12.25~)
  ['받는 중에 접은 영상이 접힌 채 돌기 시작함', 'hide-pause', 'src/components/ChatArea.tsx', '    hiddenSeq++;\n    lastHovered = null;\n', '    hiddenSeq++;\n'],
  ['장면 캡처 도중에 접으면 접힌 채 다시 돎', 'hide-pause', 'src/components/ChatArea.tsx', ' && seq === hiddenSeq', ''],
  ['접었다 편 뒤 처음 댄 커서가 안 먹음', 'hide-pause', 'src/components/ChatArea.tsx', 'hoverDoneRef.current === hiddenSeq) return;', 'hoverDoneRef.current !== -1) return;'],
  ['펴는 순간 커서 밑의 카드가 저절로 돎', 'hide-pause', 'src/components/ChatArea.tsx', ' || e.nativeEvent === firstMove', ''],
  ['창을 접어도 화면에 안 알림', 'hide-pause', 'src/store.ts', "window.dispatchEvent(new Event('seedance:hidden')); ", ''],
];
const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i < 0 ? d : process.argv[i + 1] || true; };
const list = BREAKS.filter(([name, c]) => !arg('only', '') || String(arg('only')).split(',').some((x) => name.includes(x) || c === x));
// 자리가 아직 있는지 먼저 다 본다(앱을 띄우기 전에)
const probe = makeTree('break-probe');
let stale = 0;
const editsOf = ([, , file, find, rep, also = []]) => [[file, find, rep], ...also];
for (const x of list) for (const [file, find, rep] of editsOf(x)) { const raw = fs.readFileSync(path.join(probe, file), 'utf8'); try { mutate(probe, file, find, rep); } catch (e) { stale++; console.log(`STALE ${x[0]} → ${e.message}`); } fs.writeFileSync(path.join(probe, file), raw); }
if (arg('plan', false) || stale) { console.log(`${list.length}가지 · 자리 없음 ${stale}`); process.exit(stale ? 1 : 0); }

makeFixtures();
const queue = [];
if (!arg('no-control', false)) for (const c of [...new Set(list.map((x) => x[1]))]) queue.push({ name: `(안 망가뜨림) ${c}`, c, want: 'pass' });
for (const x of list) queue.push({ name: x[0], c: x[1], edits: editsOf(x), want: 'fail' });
const OWN = { 'atlas-e2e': ['atlas', 'e2e.mjs'] };   // 앱을 스스로 띄우는 시험 — 사본의 자리만 넘긴다
const runCase = (slot, c, dir) => new Promise((r) => {
  let text = '';
  const p = spawn(process.execPath, [path.join(HARNESS, ...(OWN[c] || ['cases', `${c}.mjs`]))], { cwd: HARNESS, env: { ...process.env, HARNESS_SLOT: String(slot), HARNESS_EVIDENCE: '', ...(OWN[c] ? { HARNESS_APP_REPO: dir } : {}) }, windowsHide: true });
  p.stdout.on('data', (x) => { text += x; }); p.stderr.on('data', (x) => { text += x; });
  const t = setTimeout(() => { text += '\nTIMEOUT'; p.kill(); }, 15 * 60_000);
  p.on('close', (code) => { clearTimeout(t); r({ code, text }); });
});
let bad = 0;
const broken = new Set(), used = [];
async function worker(n) {
  await new Promise((r) => setTimeout(r, n * 15_000));
  let slot = 0;
  for (let s = Number(arg('from', 1)); s <= 12 && !slot; s++) if (![9, 10].includes(s) /* 전체 시험의 개인판 둘(atlas-e2e · mm-personal) 자리 — 겹치면 서로 남의 앱을 본다 */ && !used.includes(s) && await slotFree(s)) { used.push(s); slot = s; }
  if (!slot) return;
  for (let q; (q = queue.shift());) {
    const dir = makeTree(`break-${slot}-${Date.now()}`);
    for (const [file, find, rep] of q.edits || []) mutate(dir, file, find, rep);
    try { if (!OWN[q.c]) await startSlot(slot, { repo: dir }); } catch (e) { dropTree(dir); bad++; console.log(`--   ${q.name} → 시작 못 함 ${e.message}`); continue; }
    const t0 = Date.now(), r = await runCase(slot, q.c, dir);
    if (!OWN[q.c]) await stopSlot(slot);
    dropTree(dir);
    const ok = (r.text.match(/^ok /gm) || []).length, fails = r.text.split('\n').filter((l) => /^(FAIL|STOP|TIMEOUT)/.test(l));
    const sec = Math.round((Date.now() - t0) / 1000);
    const caught = fails.some((l) => l.startsWith('FAIL'));
    if (q.want === 'pass') {
      const good = r.code === 0 && ok && !fails.length;
      if (!good) { bad++; broken.add(q.c); }
      console.log(`${good ? 'ok  ' : 'FAIL'} ${q.name} → ${good ? `통과 ok ${ok}` : `원래 코드에서도 안 됨: ${(fails[0] || '').slice(0, 160)}`}  ${sec}초`);
    } else {
      if (!caught) bad++;
      console.log(`${caught ? 'ok  ' : 'FAIL'} ${q.name} → ${caught ? `${q.c} 이(가) 잡음: ${fails.find((l) => l.startsWith('FAIL')).slice(5, 110)}` : fails.length ? `잡은 게 아니라 멈춤: ${fails[0].slice(0, 140)}` : `${q.c} 이(가) 못 잡음(ok ${ok})`}  ${sec}초`);
    }
    friction({ kind: 'break', case: q.c, name: q.name, caught, sec });
  }
}
const runs = await Promise.allSettled(Array.from({ length: Math.max(1, Math.min(4, Number(arg('slots', 2)))) }, (_, n) => worker(n)));
for (const r of runs) if (r.status === 'rejected') { bad++; console.log(`STOP 도중에 멈춤 — ${r.reason.message}`); }
for (const s of used) await stopSlot(s);
if (queue.length) { bad++; console.log(`못 돌린 것 ${queue.length}: ${queue.map((q) => q.name).join(' · ')}`); }
console.log(`\n${broken.size ? `원래 코드에서 안 되는 시험 ${[...broken].join(', ')} — 그 시험의 '잡음' 은 믿지 말 것\n` : ''}${bad ? `${bad} FAIL` : `ALL OK — ${list.length}가지 모두 잡음`}`);
process.exit(bad ? 1 : 0);
