// MiniMax(26.12.12~) API 키 → 게이트웨이 비밀값. 2026-12-12 에 --teams 로 15팀을 넣었다(AFX · T10 은 키 없음 — 그 팀엔 MiniMax 가 안 보임).
//
//   cd worker
//   node setup-minimax-keys.mjs --all "<키 파일>"                ← 모든 팀이 같은 키: 비밀값 PC_SEEDANCE_MINIMAX_KEY (키 파일 첫 줄 끝 단어)
//   node setup-minimax-keys.mjs --teams "<키 파일>"              ← 팀마다 다른 키: 줄마다 '<팀> <키>' → PC_SEEDANCE_MINIMAX_KEY__<팀>
//   node setup-minimax-keys.mjs --list                           ← 어느 팀에 MiniMax 비밀값이 있나(값 없이)
//   node setup-minimax-keys.mjs --remove <팀|all>                ← 팀 몫(또는 모든 팀 몫) 비밀값을 지운다 — 그 팀 PC 는 다음 실행부터 MiniMax 가 안 보인다
//
// MiniMax 는 키를 API 로 만들 수 없다(문서에 없다 — 2026-12-12) — 관리자가 platform.minimax.io › API Keys 에서 만들고(쓴 만큼 내는 키) 키 파일에 적는다.
// 팀 목록은 게이트웨이의 BP_KEY_<팀> 비밀값 이름에서 읽는다(시댄스 팀이 곧 MiniMax 팀 — 따로 적어 두면 어긋난다). 모르는 팀 이름은 건너뛴다.
// 넣기 전에 없는 작업을 조회해 본다(돈 안 듦) — 401 · 코드 1004/2049 면 그 키를 넣지 않고 멈춘다. 확인을 못 하면(인터넷 · 5xx) 넣지 않고 멈춘다.
// 게이트웨이 코드는 그대로다(bundleFor 의 PC_<이름> · PC_<이름>__<팀>) — 앱은 이 비밀값을 PC 의 SEEDANCE_MINIMAX_KEY 로 받고, 다음 실행 때 받아 /api/team 의 minimax 로 목록에 보인다(켜 둔 PC 는 다시 켜야 한다).
// ★ 키 값은 화면에 찍지 않는다. 게이트웨이 비밀값은 다시 못 꺼낸다 — 사람이 볼 사본은 관리자 기록 파일(키 파일 자체)에 둔다. 공개 저장소에 키를 쓰지 않는다.
// wrangler: 환경변수 WRANGLER_JS(wrangler.js 경로)가 있으면 그걸, 없으면 npx wrangler.
import fs from 'node:fs';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';

const argv = process.argv.slice(2);
const MODE = argv.includes('--all') ? 'all' : argv.includes('--teams') ? 'teams' : argv.includes('--list') ? 'list' : argv.includes('--remove') ? 'remove' : '';
const opt = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
const BASE = 'https://api.minimax.io';
const usage = () => { console.log('사용법: node setup-minimax-keys.mjs --all "<키 파일>" | --teams "<키 파일>" | --list | --remove <팀|all>'); process.exit(1); };
if (!MODE) usage();

const wrangler = (args, input) => process.env.WRANGLER_JS
  ? spawnSync(process.execPath, [process.env.WRANGLER_JS, ...args], { encoding: 'utf8', input })
  : spawnSync('npx', ['wrangler', ...args], { encoding: 'utf8', shell: true, input });
function secretNames() {
  const r = wrangler(['secret', 'list']);
  const names = [...String(r.stdout || '').matchAll(/"name":\s*"([^"]+)"/g)].map((m) => m[1]);
  if (!names.length) { console.log('게이트웨이 비밀값 목록을 못 읽음 — worker 폴더에서 wrangler 로그인 상태로 돌려 주세요'); process.exit(1); }
  return new Set(names);
}
// 12/12 실제로 넣을 때 15팀 중 한 번(T6) 일시 실패 → 다시 넣으니 됐다. 세 번까지 5초 쉬고 다시.
const putSecret = (name, value) => {
  for (let n = 1; n <= 3; n++) {
    const r = wrangler(['secret', 'put', name], value);
    if (r.status === 0 && /Success|Uploaded/i.test(String((r.stdout || '') + (r.stderr || '')))) return true;
    if (n < 3) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5000);
  }
  return false;
};
// wrangler 4.x 에는 --force 가 없다(12/21 실제로 지울 때 15개 모두 '모르는 옵션'으로 실패) — 묻는 말에 y 로 답하고, 성공 문구까지 본다.
const delSecret = (name) => { const r = wrangler(['secret', 'delete', name], 'y\n'); return r.status === 0 && /Success|Deleted/i.test(String((r.stdout || '') + (r.stderr || ''))); };

// 없는 작업 조회(돈 안 듦) — 'ok' · 'invalid'(틀린 키) · 그 밖(확인 못 함).
async function probe(key) {
  try {
    const r = await fetch(`${BASE}/v2/query/video_generation/fw-key-check-${crypto.randomBytes(6).toString('hex')}`, { headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(15000) });
    let j = null; try { j = await r.json(); } catch { /* 빈 몸통 */ }
    const msg = String((j && j.error && j.error.message) || (j && j.base_resp && j.base_resp.status_msg) || '');
    const code = (/\((\d{3,5})\)\s*$/.exec(msg) || [])[1] || String((j && j.base_resp && j.base_resp.status_code) || '');
    if (r.status === 401 || r.status === 403 || code === '1004' || code === '2049') return 'invalid';
    return r.status < 500 ? 'ok' : `HTTP ${r.status}`;
  } catch (e) { return e && e.name === 'TimeoutError' ? '응답 없음' : '인터넷 연결'; }
}
const readLines = (file) => {
  if (!file || !fs.existsSync(file)) usage();
  return fs.readFileSync(file, 'utf8').replace(/^﻿/, '').split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
};
const looksLikeKey = (v) => /^[\x21-\x7e]{16,512}$/.test(v || '');

const have = secretNames();
const teams = [...have].map((n) => /^BP_KEY_(.+)$/.exec(n)?.[1]).filter(Boolean);

if (MODE === 'list') {
  console.log(`모든 팀 몫 PC_SEEDANCE_MINIMAX_KEY: ${have.has('PC_SEEDANCE_MINIMAX_KEY') ? '있음' : '없음'}`);
  for (const t of teams.sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))) console.log(`${t}\t${have.has(`PC_SEEDANCE_MINIMAX_KEY__${t}`) ? '팀 몫 있음' : have.has('PC_SEEDANCE_MINIMAX_KEY') ? '모든 팀 몫을 씀' : '없음 — 이 팀에는 MiniMax 가 안 보임'}`);
  process.exit(0);
}
if (MODE === 'remove') {
  const who = opt('--remove');
  if (!who) usage();
  const names = who === 'all' ? ['PC_SEEDANCE_MINIMAX_KEY', ...teams.map((t) => `PC_SEEDANCE_MINIMAX_KEY__${t}`)] : [`PC_SEEDANCE_MINIMAX_KEY__${who}`];
  for (const n of names) if (have.has(n)) console.log(n, delSecret(n) ? '지움' : '지우기 실패');
  console.log('끝 — 그 팀 PC 는 다음 실행 때 MiniMax 가 목록에서 빠진다(게이트웨이 묶음은 켤 때 받는다)');
  process.exit(0);
}
if (MODE === 'all') {
  const key = (readLines(opt('--all'))[0] || '').split(/\s+/).pop();
  if (!looksLikeKey(key)) { console.log('키 파일 첫 줄에서 키를 못 읽음 — 멈춤'); process.exit(1); }
  const p = await probe(key);
  if (p !== 'ok') { console.log(`키 확인 ${p === 'invalid' ? '실패(MiniMax 가 이 키를 받지 않음)' : `못 함(${p})`} — 넣지 않고 멈춤`); process.exit(1); }
  console.log('PC_SEEDANCE_MINIMAX_KEY', putSecret('PC_SEEDANCE_MINIMAX_KEY', key) ? '넣음(모든 팀)' : '실패');
  process.exit(0);
}
// --teams: 줄마다 '<팀> <키>'
let done = 0;
for (const [i, line] of readLines(opt('--teams')).entries()) {
  const [team, key] = line.split(/\s+/);
  // 팀 이름 자리에 키 같은 값이 온 줄(팀 없이 값만 적은 줄)은 그 값을 화면에 찍지 않는다 — 팀 이름 모양일 때만 이름을 보인다.
  if (!teams.includes(team)) { console.log(/^[A-Za-z][A-Za-z0-9_]{0,15}$/.test(team) && key ? `${team}: 게이트웨이에 BP_KEY_${team} 가 없는 팀 — 건너뜀` : `${i + 1}번째 줄: '<팀> <키>' 모양이 아님 — 건너뜀(값은 찍지 않음)`); continue; }
  if (!looksLikeKey(key)) { console.log(`${team}: 키 모양이 아님 — 건너뜀`); continue; }
  const p = await probe(key);
  if (p !== 'ok') { console.log(`${team}: 키 확인 ${p === 'invalid' ? '실패' : `못 함(${p})`} — 멈춤(그 앞 팀까지만 넣음)`); process.exit(1); }
  if (!putSecret(`PC_SEEDANCE_MINIMAX_KEY__${team}`, key)) { console.log(`${team}: 비밀값 넣기 실패 — 멈춤`); process.exit(1); }
  console.log(`${team}: PC_SEEDANCE_MINIMAX_KEY__${team} 넣음`);
  done++;
}
console.log(`끝 — ${done}팀 · PC 는 다음 실행 때 받는다(게이트웨이 묶음은 켤 때 받는다)`);
process.exit(0);
