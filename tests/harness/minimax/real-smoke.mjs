// 진짜 MiniMax 한 편(26.12.12~) — ★ 돈이 나간다(MiniMax-H3 768P 4초 ≈ $0.32). 2026-12-12 에 만들기만 했다(키가 없어 안 돌림).
//   MINIMAX_API_KEY=… node tests/harness/minimax/real-smoke.mjs [--out <폴더>]
// 하는 일: 글→영상 768P · 4초 · 16:9 한 편 만들기 → 끝날 때까지 조회(10초마다, 20분까지) → 결과 받기 → 같은 작업을 다시 물어 새 주소도 받아 봄.
// 남기는 것(--out, 기본 %TEMP%\fw-mm-smoke-<시각>): 응답 원문(create.json · query-*.json) · 영상(result.mp4) · 요약(summary.json).
// 이것으로 HANDOFF §5-11 의 미확인을 메운다: 응답이 { task } 로 감싸 오는지 · 시각 모양 · content.url 호스트(받기 허용 MM_RESULT_HOSTS) · usage 칸 이름 ·
// 같은 작업을 다시 물으면 주소가 바뀌는지 · 걸린 시간 · 결과 코덱/크기. 앱 코드를 거치지 않는다(src/lib/minimax.ts 의 바꾸기만 써 본다).
// 키는 환경변수로만 받는다 — 화면 · 파일에 찍지 않는다.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const KEY = process.env.MINIMAX_API_KEY || '';
if (!KEY) { console.log('MINIMAX_API_KEY 가 없다 — 돈이 나가는 시험이라 키를 환경변수로 줄 때만 돈다.'); process.exit(1); }
const BASE = 'https://api.minimax.io';
const arg = (n) => { const i = process.argv.indexOf(n); return i >= 0 ? process.argv[i + 1] : undefined; };
const OUT = arg('--out') || path.join(os.tmpdir(), `fw-mm-smoke-${new Date().toISOString().replace(/[:.]/g, '-')}`);
fs.mkdirSync(OUT, { recursive: true });
const save = (name, v) => fs.writeFileSync(path.join(OUT, name), typeof v === 'string' ? v : JSON.stringify(v, null, 1));
const H = { Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const t0 = Date.now();

const body = { model: 'MiniMax-H3', content: [{ type: 'text', text: 'A paper boat drifts slowly across a calm pond at sunrise, gentle ripples, soft light.' }], resolution: '768P', duration: 4, ratio: '16:9', generate_audio: false };
console.log('만들기 — MiniMax-H3 768P 4초 16:9(소리 끔) · 돈이 나간다');
const cr = await fetch(`${BASE}/v2/video_generation`, { method: 'POST', headers: H, body: JSON.stringify(body) });
const crText = await cr.text();
save('create.json', crText);
let cj = null; try { cj = JSON.parse(crText); } catch { /* 아래 */ }
const taskId = String((cj && (cj.task_id ?? (cj.task && cj.task.id))) || '');
console.log(`  HTTP ${cr.status} · task_id ${taskId || '(없음)'} · ${crText.slice(0, 200)}`);
if (!cr.ok || !taskId) { save('summary.json', { ok: false, step: 'create', http: cr.status }); process.exit(1); }

const { mmNormalize } = await import('../../../src/lib/minimax.ts').catch(() => ({ mmNormalize: null }));
let last = null, n = 0, firstUrl = '', firstRunningAt = 0;
for (; Date.now() - t0 < 20 * 60_000; n++) {
  await sleep(10_000);
  const q = await fetch(`${BASE}/v2/query/video_generation/${encodeURIComponent(taskId)}`, { headers: { Authorization: `Bearer ${KEY}` } });
  const qt = await q.text();
  let qj = null; try { qj = JSON.parse(qt); } catch { /* */ }
  const t = qj && (qj.task || qj);
  const status = String((t && t.status) || '');
  if (status === 'running' && !firstRunningAt) firstRunningAt = Date.now();
  if (n === 0 || status !== String(last && (last.task || last).status)) save(`query-${n}-${status || 'unknown'}.json`, qt);
  console.log(`  조회 ${n + 1} · ${Math.round((Date.now() - t0) / 1000)}초 · HTTP ${q.status} · ${status}${qj && qj.task ? ' (task 로 감쌈)' : ' (맨 위)'}`);
  last = qj;
  if (['succeeded', 'failed', 'cancelled'].includes(status)) { firstUrl = String((t.content && t.content.url) || ''); break; }
}
const t = last && (last.task || last);
const norm = mmNormalize ? mmNormalize(last, 'MiniMax-H3') : null;
const summary = { taskId, status: t && t.status, wrapped: !!(last && last.task), secTotal: Math.round((Date.now() - t0) / 1000), secQueued: firstRunningAt ? Math.round((firstRunningAt - t0) / 1000) : null,
  created_at: t && t.created_at, updated_at: t && t.updated_at, usage: t && t.usage, resolution: t && t.resolution, duration: t && t.duration, ratio: t && t.ratio,
  urlHost: firstUrl ? new URL(firstUrl).hostname : '', urlQueryKeys: firstUrl ? [...new URL(firstUrl).searchParams.keys()] : [], appNormalized: norm && { status: norm.status, hw: norm.hw, error: norm.error } };
if (firstUrl) {
  const v = await fetch(firstUrl);
  const buf = Buffer.from(await v.arrayBuffer());
  fs.writeFileSync(path.join(OUT, 'result.mp4'), buf);
  summary.download = { http: v.status, bytes: buf.length, type: v.headers.get('content-type') };
  try { summary.ffprobe = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_name,width,height,r_frame_rate:format=duration', '-of', 'json', path.join(OUT, 'result.mp4')], { encoding: 'utf8' }); } catch { summary.ffprobe = '(ffprobe 없음)'; }
  // 같은 작업을 다시 물으면 주소가 바뀌나(앱은 죽은 주소를 이 길로 새로 받는다)
  const again = await fetch(`${BASE}/v2/query/video_generation/${encodeURIComponent(taskId)}`, { headers: { Authorization: `Bearer ${KEY}` } }).then((r) => r.json()).catch(() => null);
  const u2 = String((again && (again.task || again).content && (again.task || again).content.url) || '');
  summary.requeryUrlChanged = !!u2 && u2 !== firstUrl;
  summary.requeryHost = u2 ? new URL(u2).hostname : '';
}
save('summary.json', summary);
console.log(JSON.stringify(summary, null, 1));
console.log(`기록: ${OUT}`);
process.exit(summary.status === 'succeeded' && summary.download && summary.download.http === 200 ? 0 : 1);
