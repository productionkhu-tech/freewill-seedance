// HappyWan(알리바바 Model Studio) 팀별 API 키 → 게이트웨이 비밀값. 2026-12-08 에 17팀을 이걸로 만들었다.
//
//   cd worker
//   node setup-happywan-keys.mjs "<액세스키 파일>" [--out "<키 기록 파일>"]           ← 비밀값이 없는 팀만 만들어 넣는다(새 팀이 생기면 다시 돌린다)
//   node setup-happywan-keys.mjs "<액세스키 파일>" --reset <팀|all> [--out "<파일>"]  ← 다시 발급(번호 그대로 · 값만 새로) → 비밀값 교체
//   node setup-happywan-keys.mjs "<액세스키 파일>" --base                              ← PC_SEEDANCE_HAPPYWAN_BASE(워크스페이스 주소)가 없으면 넣는다
//   node setup-happywan-keys.mjs "<액세스키 파일>" --list                              ← 알리바바 쪽 키 목록(값 없이)
//
// 팀 목록은 게이트웨이의 BP_KEY_<팀> 비밀값 이름에서 읽는다 — 시댄스 팀이 곧 HappyWan 팀이다(따로 적어 두면 어긋난다).
// 액세스키 파일: 첫 줄 끝 단어 = AccessKey ID(LTAI…), 둘째 줄 끝 단어 = Secret. RAM 사용자에 Model Studio API 키 권한이 있어야 한다.
// 키마다: 설명 seedance-<팀> · 모델 범위 happywan · happywan-prime 만(Custom). 만든 뒤 목록에서 다시 읽어 범위가 그대로인지 보고,
// 아니면 그 키를 지우고 멈춘다. 없는 작업을 조회해(돈 안 듦) 키가 이 워크스페이스에서 통하는지 본 뒤 `wrangler secret put` 의 stdin 으로 넣는다.
// ★ 키 값은 화면에 찍지 않는다. 알리바바는 값을 만들 때 한 번만 주고(목록은 가림) 게이트웨이 비밀값도 다시 못 꺼낸다 — 사람이 볼 사본이
//   필요하면 --out 으로 관리자 기록 파일에 적는다(2026-12-08 사용자: G:\내 드라이브\앱개발\시댄스\완 키). 값을 받은 즉시 파일에 먼저 쓰고
//   비밀값을 넣는다 — 중간에 끊겨도 새 값을 잃지 않는다(다시 발급하면 옛 값은 바로 못 쓴다).
// 앱은 이 비밀값을 PC 의 SEEDANCE_HAPPYWAN_KEY · SEEDANCE_HAPPYWAN_BASE 로 받는다(seedance-gateway.js bundleFor 의 PC_<이름>__<팀>).
// wrangler: 환경변수 WRANGLER_JS(wrangler.js 경로)가 있으면 그걸, 없으면 npx wrangler.
import fs from 'node:fs';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';

const argv = process.argv.slice(2);
const akFile = argv[0];
const opt = (name) => { const i = argv.indexOf(name); return i > 0 ? argv[i + 1] : undefined; };
const MODE = argv.includes('--base') ? 'base' : argv.includes('--list') ? 'list' : argv.includes('--reset') ? 'reset' : 'create';
const RESET = opt('--reset');
const OUT = opt('--out');
const MODELS = ['happywan', 'happywan-prime'];
const REGION = 'ap-southeast-1';
const HOST = `modelstudio.${REGION}.aliyuncs.com`;
if (!akFile || !fs.existsSync(akFile)) { console.log('사용법: node setup-happywan-keys.mjs "<액세스키 파일>" [--reset <팀|all>] [--out "<파일>"] [--base | --list]'); process.exit(1); }
if (MODE === 'reset' && !RESET) { console.log('--reset 뒤에 팀 코드나 all 을 적어 주세요'); process.exit(1); }

const lines = fs.readFileSync(akFile, 'utf8').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
const word = (l) => l.split(/\s+/).pop();
const AK = word(lines[0] || ''), SK = word(lines[1] || '');
if (!/^LTAI/.test(AK) || SK.length < 20) { console.log('액세스키 파일 모양이 예상과 다름(첫 줄 LTAI…, 둘째 줄 시크릿) — 중단'); process.exit(1); }

const enc = (s) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
// formData style:flat — auth.type · auth.modelAccessScope.allowAllModels · auth.modelAccessScope.accessibleModels.1 …
function flat(prefix, v, out = {}) {
  if (Array.isArray(v)) v.forEach((x, i) => flat(`${prefix}.${i + 1}`, x, out));
  else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) flat(`${prefix}.${k}`, x, out);
  else out[prefix] = String(v);
  return out;
}
// ACS3-HMAC-SHA256(ROA) — Model Studio OpenAPI 2026-02-10
async function call({ method = 'GET', path, action, query = {}, form = null }) {
  const body = form ? Object.keys(form).sort().map((k) => `${enc(k)}=${enc(form[k])}`).join('&') : '';
  const h = { host: HOST, 'x-acs-action': action, 'x-acs-version': '2026-02-10', 'x-acs-date': new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
    'x-acs-signature-nonce': crypto.randomUUID(), 'x-acs-content-sha256': sha(body) };
  if (form) h['content-type'] = 'application/x-www-form-urlencoded';
  const names = Object.keys(h).sort();
  const cq = Object.keys(query).sort().map((k) => `${enc(k)}=${enc(String(query[k]))}`).join('&');
  const creq = [method, path.split('/').map(enc).join('/'), cq, names.map((n) => `${n}:${h[n]}\n`).join(''), names.join(';'), h['x-acs-content-sha256']].join('\n');
  const sig = crypto.createHmac('sha256', SK).update('ACS3-HMAC-SHA256\n' + sha(creq)).digest('hex');
  const headers = { ...h, Authorization: `ACS3-HMAC-SHA256 Credential=${AK},SignedHeaders=${names.join(';')},Signature=${sig}` };
  delete headers.host;
  const r = await fetch(`https://${HOST}${path}${cq ? '?' + cq : ''}`, { method, headers, body: form ? body : undefined });
  let j = null; try { j = JSON.parse(await r.text()); } catch { /* 빈 몸통 */ }
  return { status: r.status, j };
}
const wrangler = (args, input) => process.env.WRANGLER_JS
  ? spawnSync(process.execPath, [process.env.WRANGLER_JS, ...args], { encoding: 'utf8', input })
  : spawnSync('npx', ['wrangler', ...args], { encoding: 'utf8', shell: true, input });
function secretNames() {
  const r = wrangler(['secret', 'list']);
  const names = [...String(r.stdout || '').matchAll(/"name":\s*"([^"]+)"/g)].map((m) => m[1]);
  if (!names.length) { console.log('게이트웨이 비밀값 목록을 못 읽음 — worker 폴더에서 wrangler 로그인 상태로 돌려 주세요'); process.exit(1); }
  return new Set(names);
}
function putSecret(name, value) {
  const r = wrangler(['secret', 'put', name], value);
  return r.status === 0 && /Success|Uploaded/i.test(String((r.stdout || '') + (r.stderr || '')));
}

const ws = await call({ path: '/modelstudio/workspaces', action: 'ListWorkspaces', query: { maxResults: 100 } });
const wsList = (ws.j && (ws.j.workspaces || (ws.j.data && ws.j.data.workspaces) || ws.j.data)) || [];
if (!Array.isArray(wsList) || wsList.length !== 1) { console.log(`워크스페이스가 하나가 아님(HTTP ${ws.status}) — 어느 곳에 만들지 정해야 해서 멈춤`); process.exit(1); }
const W = wsList[0];
const BASE = `https://${W.apiHost}`;
const listKeys = async () => {
  const r = await call({ path: '/modelstudio/apikeys', action: 'ListApiKeys', query: { maxResults: 100, workspaceId: W.workspaceId } });
  return (r.j && (r.j.apiKeys || (r.j.data && r.j.data.apiKeys) || r.j.data)) || [];
};

// ── 관리자 기록 파일(--out) — 팀마다 한 줄. 받은 즉시 쓴다(값을 잃지 않게). UTF-8 BOM · CRLF(메모장).
function recordKey(team, id, value) {
  if (!OUT) return;
  const rows = new Map();
  if (fs.existsSync(OUT)) {
    for (const l of fs.readFileSync(OUT, 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/)) {
      const m = /^(\S+)\t(\d+)\t(seedance-\S+)\t(\S+)$/.exec(l);
      if (m) rows.set(m[1], l);
    }
  }
  rows.set(team, `${team}\t${id}\tseedance-${team}\t${value}`);
  const now = new Date().toLocaleString('ko-KR', { timeZone: 'Asia/Seoul' });
  const head = [
    'HappyWan(알리바바 Model Studio) 팀별 API 키 — 관리자 기록. PC 에 깔 필요 없음(앱이 게이트웨이에서 받는다).',
    `워크스페이스 주소 BASE_URL=${BASE}`,
    '게이트웨이 비밀값: PC_SEEDANCE_HAPPYWAN_KEY__<팀> = 아래 키 · 공용 주소 PC_SEEDANCE_HAPPYWAN_BASE = 위 주소',
    '모델 범위: happywan · happywan-prime 만. 알리바바 콘솔(국제 · 싱가포르) Model Studio → API Key 에서 설명 seedance-<팀> 으로 찾는다.',
    '바꾸는 법: 저장소 worker 폴더에서 node setup-happywan-keys.mjs "<액세스키 파일>" --reset <팀|all> --out "<이 파일>"',
    '  → 알리바바 값 · 게이트웨이 비밀값 · 이 파일이 같이 바뀐다(손으로 이 파일만 고치면 어긋난다). 팀 PC 는 다음 실행 때 새 키를 받는다.',
    `마지막으로 쓴 때: ${now}`,
    '',
    '팀\t키 번호\t설명\t키',
  ];
  const order = [...rows.keys()].sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
  fs.writeFileSync(OUT, '\uFEFF' + [...head, ...order.map((t) => rows.get(t))].join('\r\n') + '\r\n');
}

if (MODE === 'list') {
  for (const k of await listKeys()) console.log(`${k.apiKeyId}\t${k.disabled ? '꺼짐' : '켜짐'}\t${k.description || ''}\t${k.auth && k.auth.type}${k.auth && k.auth.modelAccessScope ? ' ' + (k.auth.modelAccessScope.accessibleModels || []).join('+') : ''}`);
  process.exit(0);
}
const have = secretNames();
if (MODE === 'base') {
  if (have.has('PC_SEEDANCE_HAPPYWAN_BASE')) { console.log('PC_SEEDANCE_HAPPYWAN_BASE 이미 있음 — 그대로 둠'); process.exit(0); }
  console.log('PC_SEEDANCE_HAPPYWAN_BASE', putSecret('PC_SEEDANCE_HAPPYWAN_BASE', BASE) ? '넣음' : '실패');
  process.exit(0);
}

const teams = [...have].map((n) => /^BP_KEY_(.+)$/.exec(n)?.[1]).filter(Boolean);
// 새로 만들거나 다시 발급한 값은 알리바바에 퍼지기까지 몇 초 걸린다(12/8 실측: 다시 발급 직후 401) — 2초 간격으로 최대 30초 다시 묻는다.
const probeOk = async (value) => {
  let status = 0;
  for (let i = 0; i < 15; i++) {
    if (i) await new Promise((res) => setTimeout(res, 2000));
    const r = await fetch(`${BASE}/api/v1/tasks/${crypto.randomUUID()}`, { headers: { Authorization: `Bearer ${value}` } });
    status = r.status;
    if (status !== 401 && status !== 403) return { ok: true, status };
  }
  return { ok: false, status };
};

if (MODE === 'reset') {
  const want = RESET === 'all' ? teams : RESET.split(',').map((x) => x.trim()).filter(Boolean);
  const keys = await listKeys();
  let done = 0;
  for (const team of want) {
    if (!teams.includes(team)) { console.log(`${team}: 게이트웨이에 BP_KEY_${team} 가 없는 팀 — 건너뜀`); continue; }
    const k = keys.find((x) => x.description === `seedance-${team}` && !x.disabled);
    if (!k) { console.log(`${team}: 알리바바에 켜진 seedance-${team} 키가 없음 — 건너뜀(새로 만들려면 --reset 없이)`); continue; }
    const r = await call({ method: 'PUT', path: `/modelstudio/apikeys/${k.apiKeyId}/reset`, action: 'ResetApiKey' });
    const v = r.j && (r.j.apiKey || (r.j.data && r.j.data.apiKey));
    if (r.status !== 200 || !v || !v.apiKeyValue) { console.log(`${team}: 다시 발급 실패 HTTP ${r.status} ${String(r.j && (r.j.code || r.j.Code) || '')} — 멈춤`); process.exit(1); }
    recordKey(team, k.apiKeyId, v.apiKeyValue);   // 먼저 기록 — 아래가 실패해도 새 값을 잃지 않는다
    const p = await probeOk(v.apiKeyValue);
    if (!p.ok) { console.log(`${team}: 새 값으로 조회가 거절됨 HTTP ${p.status} — 멈춤(기록 파일에는 새 값이 있음)`); process.exit(1); }
    if (!putSecret(`PC_SEEDANCE_HAPPYWAN_KEY__${team}`, v.apiKeyValue)) { console.log(`${team}: 비밀값 교체 실패 — 멈춤. 기록 파일의 새 값으로 다시 넣어야 함(옛 값은 이미 못 씀)`); process.exit(1); }
    console.log(`${team}: 키 ${k.apiKeyId} 다시 발급 · 조회 HTTP ${p.status} · 비밀값 교체${OUT ? ' · 기록' : ''}`);
    done++;
  }
  console.log(`끝 — 다시 발급 ${done}팀 · PC 는 다음 실행 때(켜 둔 PC 는 401 이 나면 그때) 새 키를 받는다`);
  process.exit(0);
}

const existing = await listKeys();
let made = 0;
for (const team of teams) {
  const secretName = `PC_SEEDANCE_HAPPYWAN_KEY__${team}`;
  const desc = `seedance-${team}`;
  if (have.has(secretName)) continue;
  if (existing.some((k) => k.description === desc && !k.disabled)) { console.log(`${team}: 알리바바에 '${desc}' 키가 있는데 비밀값이 없음 — --reset ${team} 으로 다시 발급해 넣으세요`); process.exit(1); }
  const form = flat('auth', { type: 'Custom', modelAccessScope: { allowAllModels: false, accessibleModels: MODELS } });
  const cr = await call({ method: 'POST', path: '/modelstudio/apikeys', action: 'CreateApiKey', query: { workspaceId: W.workspaceId, description: desc }, form });
  const k = cr.j && (cr.j.apiKey || (cr.j.data && cr.j.data.apiKey));
  if (cr.status !== 200 || !k || !k.apiKeyValue || !k.apiKeyId) { console.log(`${team}: 만들기 실패 HTTP ${cr.status} ${String(cr.j && (cr.j.code || cr.j.Code) || '')}`); process.exit(1); }
  const row = (await listKeys()).find((x) => String(x.apiKeyId) === String(k.apiKeyId));
  const sc = row && row.auth, models = (sc && sc.modelAccessScope && sc.modelAccessScope.accessibleModels) || [];
  if (!(sc && sc.type === 'Custom' && sc.modelAccessScope.allowAllModels === false && models.length === MODELS.length && MODELS.every((m) => models.includes(m)))) {
    const del = await call({ method: 'DELETE', path: `/modelstudio/apikeys/${k.apiKeyId}`, action: 'DeleteApiKey' });
    console.log(`${team}: 모델 범위가 기대와 다름 → 키 ${k.apiKeyId} 지움(HTTP ${del.status}) · 멈춤`); process.exit(1);
  }
  recordKey(team, k.apiKeyId, k.apiKeyValue);
  const p = await probeOk(k.apiKeyValue);
  if (!p.ok) { console.log(`${team}: 새 키로 조회가 거절됨 HTTP ${p.status} — 키 ${k.apiKeyId} 확인 필요 · 멈춤`); process.exit(1); }
  if (!putSecret(secretName, k.apiKeyValue)) { console.log(`${team}: 비밀값 넣기 실패 — 키 ${k.apiKeyId} 는 알리바바에 있음(${OUT ? '기록 파일의 값으로 다시 넣기' : '--reset ' + team + ' 으로 다시'})`); process.exit(1); }
  console.log(`${team}: 키 ${k.apiKeyId} · ${models.join('+')} · 비밀값 ${secretName}${OUT ? ' · 기록' : ''}`);
  made++;
}
console.log(`끝 — 새로 ${made}팀${made ? '' : '(모든 팀이 이미 있음)'} · PC 는 다음 실행 때 받는다`);
process.exit(0);
