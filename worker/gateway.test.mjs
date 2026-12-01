// seedance-gateway v3 시험 — 워커를 그대로 불러 가짜 KV 로 돌린다. Cloudflare · BytePlus · 진짜 키는 안 쓴다.
//   node worker/gateway.test.mjs
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const worker = (await import(pathToFileURL(path.join(HERE, 'seedance-gateway.js')).href)).default;

let pass = 0, fail = 0;
const ok = (c, name, d = '') => { c ? pass++ : fail++; console.log(`  ${c ? 'PASS' : 'FAIL'}  ${name}${d ? '  — ' + d : ''}`); };

class MemKV {
  constructor() { this.m = new Map(); this.reads = 0; this.writes = 0; this.lists = 0; }
  get ops() { return this.reads + this.writes + this.lists; }   // Cloudflare 는 실행 한 번에 KV 1,000번까지
  async get(k) { this.reads++; const v = this.m.get(k); return v ? v.value : null; }
  async put(k, value, o = {}) { this.writes++; this.m.set(k, { value: String(value), metadata: o.metadata, ttl: o.expirationTtl }); }
  async delete(k) { this.writes++; this.m.delete(k); }   // Cloudflare 도 지우기를 쓰기로 센다
  async list({ prefix = '', cursor, limit = 1000 } = {}) {   // Cloudflare 처럼 이름순 · 한 번에 1,000개 · cursor
    this.lists++;
    const all = [...this.m.entries()].filter(([k]) => k.startsWith(prefix)).sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
    const from = Number(cursor || 0);
    const keys = all.slice(from, from + limit).map(([name, v]) => ({ name, metadata: v.metadata }));
    const done = from + limit >= all.length;
    return { keys, list_complete: done, ...(done ? {} : { cursor: String(from + limit) }) };
  }
}

const hmac = (k, m) => crypto.createHmac('sha256', k).update(m).digest('hex');
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const ticket = (key) => hmac(key, 'seedance-ticket-v1');

// 가짜 값 — 'k-' 로 시작하는 건 응답에 새면 안 되는 값(관리 화면 · 목록 · 오류문)
const KEY_T6 = 'k-bp-team6-aaaaaaaa', KEY_TA = 'k-bp-teamTA-bbbbbbb', KEY_SP = 'k-bp-special-ccccc';
const baseEnv = () => ({
  SD_TOKENS: new MemKV(),
  ADMIN_KEY: 'k-admin-zzzz',
  BP_KEY_T6: KEY_T6, BP_KEY_TA: KEY_TA, BP_KEY_Special: KEY_SP,
  R2_ENDPOINT: 'https://acct.r2.cloudflarestorage.com', R2_BUCKET: 'refs', R2_ACCESS_KEY_ID: 'k-r2-id', R2_SECRET: 'k-r2-secret-1',
  NCP_ENDPOINT: 'https://kr.object.ncloudstorage.com', NCP_REGION: 'kr-standard', NCP_BUCKET: 'videos',
  NCP_ACCESS_KEY_ID: 'k-ncp-id', NCP_SECRET_ACCESS_KEY: 'k-ncp-secret', NCP_PRESIGN_EXPIRES_SECONDS: '3600',
  TRACKER_URL: 'https://script.google.com/macros/s/TEST/exec',
  GEMINI_KEY: 'k-gemini-1',
  ENROLL_OPEN: '1',
});
const SECRET_VALUES = (env) => Object.entries(env).filter(([, v]) => typeof v === 'string' && v.startsWith('k-')).map(([, v]) => v);

const RESP = [];   // 모든 응답 본문 — 어셋 서명 키가 어디에도 안 나갔나 마지막에 본다
async function call(env, method, p, { body, token, raw, ip } = {}) {
  const waits = [];
  const ctx = { waitUntil: (pr) => waits.push(pr) };
  const headers = {};
  if (ip) headers['CF-Connecting-IP'] = ip;
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined || raw !== undefined) headers['Content-Type'] = 'application/json';
  const req = new Request('https://gw.test' + p, { method, headers, body: raw ?? (body !== undefined ? JSON.stringify(body) : undefined) });
  const res = await worker.fetch(req, env, ctx);
  await Promise.all(waits);
  const text = await res.text();
  RESP.push(text);
  let j = null; try { j = JSON.parse(text); } catch {}
  return { status: res.status, j, text, headers: res.headers };
}

console.log('\n[1] v1 길(/ncp/credentials)은 그대로 — 깔려 있는 앱(801 이하)이 쓴다');
{
  const env = baseEnv();
  const ts = Date.now();
  const r = await call(env, 'POST', '/ncp/credentials', { body: { ts, sig: hmac(env.R2_SECRET, `ncp:${ts}`), team: '' } });
  ok(r.status === 200 && r.j.ok && r.j.accessKeyId === 'k-ncp-id' && r.j.bucket === 'videos' && r.j.presignExpiresSeconds === 3600, 'R2 서명 → NCP 자격 증명(v1 모양)');
  const bad = await call(env, 'POST', '/ncp/credentials', { body: { ts, sig: hmac('wrong', `ncp:${ts}`) } });
  ok(bad.status === 403, '틀린 서명 403');
  const old = await call(env, 'POST', '/ncp/credentials', { body: { ts: ts - 10 * 60 * 1000, sig: hmac(env.R2_SECRET, `ncp:${ts - 600000}`) } });
  ok(old.status === 401, '시계 5분 넘게 어긋남 401');
  const closed = await call({ ...env, LEGACY_NCP: '0' }, 'POST', '/ncp/credentials', { body: { ts, sig: hmac(env.R2_SECRET, `ncp:${ts}`) } });
  ok(closed.status === 410, 'LEGACY_NCP=0 이면 410');
  const h = await call(env, 'GET', '/health');
  ok(h.j.configured === true && h.j.bucket === 'videos' && h.j.version === 3 && !SECRET_VALUES(env).some((v) => h.text.includes(v)), '/health — v1 필드 그대로, 값 없음');
}

console.log('\n[2] 등록 — 팀 bat 의 키로 만든 입장권 → 출입증');
const env = baseEnv();
let tok6, id6;
{
  const r = await call(env, 'POST', '/v1/enroll', { body: { ticket: ticket(KEY_T6), pc: 'PC-6팀-01', app: '26.10.802' } });
  ok(r.status === 200 && r.j.ok && r.j.token.startsWith('sfv_') && r.j.team === 'T6' && r.j.label === '6팀', '6팀 키 → T6 · 6팀', `${r.j && r.j.team} ${r.j && r.j.label}`);
  tok6 = r.j.token; id6 = r.j.token_id;
  const stored = env.SD_TOKENS.m.get(`tok:${id6}`).value;
  ok(!stored.includes(tok6) && JSON.parse(stored).h === sha(tok6), 'KV 에 출입증 원문 없음(해시만)');
  ok(!r.text.includes(KEY_T6), '응답에 키 원문 없음');
  const ta = await call(env, 'POST', '/v1/enroll', { body: { ticket: ticket(KEY_TA), pc: 'PC-TA' } });
  ok(ta.j.team === 'TA' && ta.j.label === 'TA팀', 'TA 코드 → TA팀');
  const sp = await call(env, 'POST', '/v1/enroll', { body: { ticket: ticket(KEY_SP), pc: 'PC-SP' } });
  ok(sp.j.label === 'Special팀', 'Special 코드 → Special팀');
  const unknown = await call(env, 'POST', '/v1/enroll', { body: { ticket: ticket('k-not-a-team-key'), pc: 'x' } });
  ok(unknown.status === 403 && unknown.j.code === 'ticket', '모르는 키 403');
  const rawKey = await call(env, 'POST', '/v1/enroll', { body: { ticket: KEY_T6, pc: 'x' } });
  ok(rawKey.status === 400, '키 원문을 보내면 받지 않음(입장권 모양 아님)');
  const closed = await call({ ...env, ENROLL_OPEN: '0' }, 'POST', '/v1/enroll', { body: { ticket: ticket(KEY_T6), pc: 'x' } });
  ok(closed.status === 403 && closed.j.code === 'closed', 'ENROLL_OPEN=0 이면 닫힘');
  const dup = await call({ ...env, BP_KEY_T7: KEY_T6 }, 'POST', '/v1/enroll', { body: { ticket: ticket(KEY_T6), pc: 'x' } });
  ok(dup.status === 409, '같은 키가 두 팀에 있으면 추측하지 않고 409');
  const over = await call({ ...env, TEAM_LABELS: '{"T6":"6팀(영상)"}' }, 'POST', '/v1/enroll', { body: { ticket: ticket(KEY_T6), pc: 'x' } });
  ok(over.j.label === '6팀(영상)', 'TEAM_LABELS 로 이름을 정할 수 있음');
}

console.log('\n[3] 묶음 — 출입증으로 키 · 주소를 받는다');
let rev1;
{
  const r = await call(env, 'POST', '/v1/config', { token: tok6, body: { app: '26.10.802' } });
  const e = r.j && r.j.env;
  ok(r.status === 200 && e.SEEDANCE_API_KEY === KEY_T6 && e.SEEDANCE_TEAM === 'T6' && e.SEEDANCE_TEAM_LABEL === '6팀', '팀 키 · 팀 이름');
  ok(e.R2_ENDPOINT === env.R2_ENDPOINT && e.R2_BUCKET === 'refs' && e.R2_ACCESS_KEY_ID === 'k-r2-id' && e.R2_SECRET_ACCESS_KEY === 'k-r2-secret-1', 'R2 네 개(R2_SECRET → R2_SECRET_ACCESS_KEY)');
  ok(e.SEEDANCE_NCP_ACCESS_KEY_ID === 'k-ncp-id' && e.SEEDANCE_NCP_BUCKET === 'videos' && e.SEEDANCE_NCP_PRESIGN_EXPIRES_SECONDS === '3600', 'NCP');
  ok(e.SEEDANCE_TRACKER_URL === env.TRACKER_URL && e.SEEDANCE_TRACKER_SECRET === hmac('k-r2-secret-1', 'seedance-tracker-v1'), '시트 주소 · 서명 재료(앱 v1 과 같은 값)');
  ok(e.SEEDANCE_GEMINI_KEY === 'k-gemini-1' && !('SEEDANCE_BP_BASE' in e), '옴니 키 · 비운 값은 안 보냄');
  ok(r.headers.get('Cache-Control') === 'no-store', 'Cache-Control: no-store');
  ok(/^[0-9a-f]{12}$/.test(r.j.rev), '묶음 지문(rev)', r.j.rev);
  rev1 = r.j.rev;
  const rec = JSON.parse(env.SD_TOKENS.m.get(`tok:${id6}`).value);
  ok(rec.rev === rev1 && rec.app === '26.10.802' && rec.seen, '받은 기록(관리 화면용)');
  const ta = await call(env, 'POST', '/v1/config', { token: (await call(env, 'POST', '/v1/enroll', { body: { ticket: ticket(KEY_TA), pc: 'PC-TA2' } })).j.token });
  ok(ta.j.env.SEEDANCE_API_KEY === KEY_TA && ta.j.env.SEEDANCE_TEAM_LABEL === 'TA팀', '다른 팀은 자기 팀 키만');
}

console.log('\n[4] KV 쓰기는 아껴 쓴다 — 같은 묶음을 또 받으면 기록을 다시 쓰지 않는다');
{
  const w0 = env.SD_TOKENS.writes;
  for (let i = 0; i < 5; i++) await call(env, 'POST', '/v1/config', { token: tok6, body: { app: '26.10.802' } });
  ok(env.SD_TOKENS.writes === w0, '5번 받아도 쓰기 0', `쓰기 ${env.SD_TOKENS.writes - w0}`);
}

console.log('\n[5] 관리자가 값을 바꾸면 다음 실행에 새 값 — 시트 서명은 R2 키를 바꿔도 그대로');
{
  env.R2_SECRET = 'k-r2-secret-2'; env.R2_ENDPOINT = 'https://new.r2.cloudflarestorage.com';
  env.BP_KEY_T6 = 'k-bp-team6-NEWKEY';
  const r = await call(env, 'POST', '/v1/config', { token: tok6, body: { app: '26.10.802' } });
  const e = r.j.env;
  ok(e.SEEDANCE_API_KEY === 'k-bp-team6-NEWKEY' && e.R2_SECRET_ACCESS_KEY === 'k-r2-secret-2' && e.R2_ENDPOINT.includes('new.'), '새 팀 키 · 새 R2');
  ok(e.SEEDANCE_TRACKER_SECRET === hmac('k-r2-secret-1', 'seedance-tracker-v1'), '★ 시트 서명 재료는 처음 값 그대로(박아 둠) — R2 키를 바꿔도 시트 기록이 안 끊김');
  ok(r.j.rev !== rev1, '묶음 지문이 바뀜');
  ok(JSON.parse(env.SD_TOKENS.m.get(`tok:${id6}`).value).rev === r.j.rev, '받은 기록에 새 지문(관리자가 다 받았는지 본다)');
  ok(e.SEEDANCE_TEAM_LABEL === '6팀', '키를 바꿔도 팀 이름은 그대로');
}

console.log('\n[6] ★ 키를 재발급해도 옛 bat 으로 등록된다 — 입장권을 기억하므로');
{
  const r = await call(env, 'POST', '/v1/enroll', { body: { ticket: ticket(KEY_T6), pc: 'PC-6팀-새직원' } });
  ok(r.status === 200 && r.j.team === 'T6' && r.j.label === '6팀', '옛 6팀 키(재발급 전) 입장권 → 6팀');
  const c = await call(env, 'POST', '/v1/config', { token: r.j.token });
  ok(c.j.env.SEEDANCE_API_KEY === 'k-bp-team6-NEWKEY', '받는 키는 새 키');
  // 등록한 PC 가 하나도 없던 팀도 — 묶음 · 관리 화면이 지금 키의 입장권을 미리 기억해 둔다
  const env2 = baseEnv();
  const t = (await call(env2, 'POST', '/v1/enroll', { body: { ticket: ticket(KEY_TA), pc: 'p' } })).j.token;
  await call(env2, 'POST', '/v1/config', { token: t });   // 이때 Special 의 입장권도 기억
  env2.BP_KEY_Special = 'k-bp-special-NEW';
  const sp = await call(env2, 'POST', '/v1/enroll', { body: { ticket: ticket(KEY_SP), pc: 'p' } });
  ok(sp.status === 200 && sp.j.label === 'Special팀', '아무도 등록 안 한 팀(Special)도 재발급 뒤 옛 bat 으로 등록');
  delete env2.BP_KEY_Special;
  const gone = await call(env2, 'POST', '/v1/enroll', { body: { ticket: ticket(KEY_SP), pc: 'p' } });
  ok(gone.status === 403, '팀 키를 지우면 그 팀 입장권도 죽음');
}

console.log('\n[7] 끊기 · 모르는 출입증');
{
  const adm = { token: env.ADMIN_KEY };
  const rv = await call(env, 'POST', '/admin/revoke', { ...adm, body: { token_id: id6 } });
  ok(rv.status === 200 && rv.j.revoked, '관리자가 끊음');
  const c = await call(env, 'POST', '/v1/config', { token: tok6 });
  ok(c.status === 401 && c.j.code === 'revoked', "끊긴 PC 는 401 code='revoked'(앱은 다시 등록하지 않는다)");
  const u = await call(env, 'POST', '/v1/config', { token: 'sfv_nope' });
  ok(u.status === 401 && u.j.code === 'unknown', "모르는 출입증 401 code='unknown'(앱은 다시 등록해 본다)");
  const rs = await call(env, 'POST', '/admin/restore', { ...adm, body: { token_id: id6 } });
  const c2 = await call(env, 'POST', '/v1/config', { token: tok6 });
  ok(rs.status === 200 && c2.status === 200, '되살리기');
  const noAdmin = await call(env, 'GET', '/admin/tokens', { token: 'k-wrong' });
  ok(noAdmin.status === 401, '관리 길은 관리자 키 없으면 401');
}

console.log('\n[8] 관리 화면 — 값은 안 나온다');
{
  const s = await call(env, 'GET', '/admin/status', { token: env.ADMIN_KEY });
  const t = await call(env, 'GET', '/admin/tokens', { token: env.ADMIN_KEY });
  ok(s.status === 200 && s.j.teams.length === 3 && s.j.teams.every((x) => /^[0-9a-f]{8}$/.test(x.key8)), '팀 3개, 키는 해시 앞 8자만');
  ok(s.j.teams.every((x) => x.ticket), '지금 키의 입장권 모두 기억됨');
  ok(s.j.tracker.secret === 'pinned' && s.j.gemini === true && s.j.r2.keys === true, '설정 상태');
  ok(t.status === 200 && t.j.tokens.length >= 3 && t.j.tokens.every((x) => x.token_id && !('h' in x)), 'PC 목록(해시 없음)');
  const all = s.text + t.text;
  const leaked = SECRET_VALUES(env).filter((v) => all.includes(v));
  ok(leaked.length === 0 && !all.includes(tok6), '관리 응답에 키 · 출입증 값 없음', leaked.join(','));
  const page = await call(env, 'GET', '/admin');
  ok(page.status === 200 && page.headers.get('Content-Type').startsWith('text/html') && !SECRET_VALUES(env).some((v) => page.text.includes(v)), '관리 페이지(값 없음)');
  ok(/frame-ancestors|DENY/.test(page.headers.get('X-Frame-Options') || '') , '다른 사이트에 끼워 넣기 막음');
}

console.log('\n[9] 앞으로 생길 값(PC_*) · 게이트웨이 이사');
{
  env.PC_SEEDANCE_NEW_FEATURE_URL = 'https://x.example/a';
  env.PC_SEEDANCE_NEW_FEATURE_URL__TA = 'https://x.example/ta-only';
  env.PC_bad_name = 'nope';
  env.GATEWAY_URL = 'https://seedance-gateway-2.example.workers.dev';
  env.BP_BASE = 'https://ark.ap-northeast.bytepluses.com/api/v3';
  const c6 = await call(env, 'POST', '/v1/config', { token: tok6 });
  const t2 = (await call(env, 'POST', '/v1/enroll', { body: { ticket: ticket(KEY_TA), pc: 'PC-TA3' } })).j.token;
  const cta = await call(env, 'POST', '/v1/config', { token: t2 });
  ok(c6.j.env.SEEDANCE_NEW_FEATURE_URL === 'https://x.example/a' && cta.j.env.SEEDANCE_NEW_FEATURE_URL === 'https://x.example/ta-only', 'PC_<이름> → 전 팀, PC_<이름>__TA → TA 만');
  ok(!('bad_name' in c6.j.env) && !Object.keys(c6.j.env).some((k) => k.startsWith('PC_')), '이름 모양이 틀린 건 안 보냄');
  ok(c6.j.env.SEEDANCE_GATEWAY_URL === env.GATEWAY_URL && c6.j.env.SEEDANCE_BP_BASE === env.BP_BASE, '새 게이트웨이 주소 · BytePlus 주소');
  env.PC_SEEDANCE_API_KEY = 'k-should-not-win';
  const c7 = await call(env, 'POST', '/v1/config', { token: tok6 });
  ok(c7.j.env.SEEDANCE_API_KEY === 'k-bp-team6-NEWKEY', 'PC_* 가 정해진 이름(팀 키)을 덮지 못함');
}

console.log('\n[9b] 팀 바꿈(/v1/leave) · 입장권의 팀(/v1/ticket)');
{
  const e2 = baseEnv();
  const t = (await call(e2, 'POST', '/v1/enroll', { body: { ticket: ticket(KEY_T6), pc: 'PC-바꿈' } })).j;
  const l = await call(e2, 'POST', '/v1/leave', { token: t.token });
  const rec = JSON.parse(e2.SD_TOKENS.m.get(`tok:${t.token_id}`).value);
  ok(l.status === 200 && rec.revoked && rec.left === 'team-change', '옛 출입증을 내려놓음 — 끊김 + 팀 바꿈 표시');
  const after = await call(e2, 'POST', '/v1/config', { token: t.token });
  ok(after.status === 401 && after.j.code === 'revoked', '내려놓은 출입증으로는 못 받음');
  const list = await call(e2, 'GET', '/admin/tokens', { token: e2.ADMIN_KEY });
  ok(list.j.tokens.some((x) => x.left === 'team-change'), '관리 목록에 팀 바꿈으로 보임');
  await call(e2, 'POST', '/admin/restore', { token: e2.ADMIN_KEY, body: { token_id: t.token_id } });
  const back = JSON.parse(e2.SD_TOKENS.m.get(`tok:${t.token_id}`).value);
  ok(!back.revoked && !back.left, '되살리면 팀 바꿈 표시도 지움');
  const w0 = e2.SD_TOKENS.writes;
  const a = await call(e2, 'POST', '/v1/ticket', { body: { ticket: ticket(KEY_TA) } });
  ok(a.status === 200 && a.j.label === 'TA팀' && !('token' in a.j), '입장권 → 팀 이름(출입증은 안 줌)');
  const n = await call(e2, 'POST', '/v1/ticket', { body: { ticket: ticket('k-unknown') } });
  ok(n.status === 404 && n.j.code === 'ticket', '모르는 키 404');
  const raw = await call(e2, 'POST', '/v1/ticket', { body: { ticket: KEY_TA } });
  ok(raw.status === 400, '키 원문은 받지 않음');
  ok(!SECRET_VALUES(e2).some((v) => (a.text + n.text).includes(v)), '응답에 키 값 없음');
  e2.BP_KEY_TA = 'k-bp-teamTA-NEW';
  const old = await call(e2, 'POST', '/v1/ticket', { body: { ticket: ticket(KEY_TA) } });
  ok(old.status === 200 && old.j.label === 'TA팀', '재발급 전 키(옛 bat)도 어느 팀 것인지 앎');
  ok(e2.SD_TOKENS.writes - w0 <= 1, 'KV 쓰기는 입장권 기억 정도', `쓰기 ${e2.SD_TOKENS.writes - w0}`);
}

console.log('\n[9c] IP — 등록 · 묶음을 받은 곳(관리 화면용)');
{
  const e3 = baseEnv();
  const t = (await call(e3, 'POST', '/v1/enroll', { body: { ticket: ticket(KEY_T6), pc: 'PC-IP' }, ip: '203.0.113.7' })).j;
  ok(JSON.parse(e3.SD_TOKENS.m.get(`tok:${t.token_id}`).value).ip === '203.0.113.7', '등록할 때 IP 기록');
  await call(e3, 'POST', '/v1/config', { token: t.token, ip: '203.0.113.7' });
  const w0 = e3.SD_TOKENS.writes;
  await call(e3, 'POST', '/v1/config', { token: t.token, ip: '203.0.113.7' });
  ok(e3.SD_TOKENS.writes === w0, '같은 IP 로 또 받으면 쓰기 없음');
  await call(e3, 'POST', '/v1/config', { token: t.token, ip: '198.51.100.20' });
  const list = await call(e3, 'GET', '/admin/tokens', { token: e3.ADMIN_KEY });
  ok(list.j.tokens.find((x) => x.token_id === t.token_id).ip === '198.51.100.20', 'IP 가 바뀌면 새 IP 로(관리 목록)');
  // PC 이름을 바꿈(앱 803~ 은 켤 때마다 지금 이름을 보낸다) — 표시만 바뀌고 출입증은 그대로
  const w1 = e3.SD_TOKENS.writes;
  await call(e3, 'POST', '/v1/config', { token: t.token, ip: '198.51.100.20', body: { app: '26.10.803', pc: 'user@PC-새이름' } });
  const rec2 = JSON.parse(e3.SD_TOKENS.m.get(`tok:${t.token_id}`).value);
  ok(rec2.pc === 'user@PC-새이름' && e3.SD_TOKENS.writes === w1 + 1, 'PC 이름이 바뀌면 관리 화면 이름도(쓰기 한 번)');
  const w2 = e3.SD_TOKENS.writes;
  await call(e3, 'POST', '/v1/config', { token: t.token, ip: '198.51.100.20', body: { app: '26.10.803', pc: 'user@PC-새이름' } });
  ok(e3.SD_TOKENS.writes === w2, '같은 이름이면 쓰기 없음');
  await call(e3, 'POST', '/v1/config', { token: t.token, ip: '198.51.100.20', body: { app: '26.10.803' } });
  ok(JSON.parse(e3.SD_TOKENS.m.get(`tok:${t.token_id}`).value).pc === 'user@PC-새이름', '이름을 안 보내는 앱(802)은 이름을 안 건드림');
}

console.log('\n[10] 앱 v1 표와 같은 이름 — 워커 표가 server.ts 표를 그대로 옮겼나');
{
  const src = fs.readFileSync(path.join(HERE, 'seedance-gateway.js'), 'utf8');
  const srv = fs.readFileSync(path.join(HERE, '..', 'server.ts'), 'utf8');
  const pick = (s) => [...s.slice(s.indexOf(s.includes('KNOWN_LABELS = {') ? 'KNOWN_LABELS = {' : 'TEAM_KEY_HASHES')).matchAll(/'([0-9a-f]{64})':\s*'([^']+)'/g)].slice(0, 40).map((m) => m[1] + '=' + m[2]).sort().join('|');
  const a = pick(src), b = pick(srv);
  ok(a === b && a.split('|').length === 17, '17팀 해시 · 이름 일치');
}

// ────────────────────────────────────────────────────────────────── 어셋
// 가짜 BytePlus — 요청마다 서명을 노드 crypto(createHmac)로 따로 다시 계산해 맞춰 본다(워커의 WebCrypto 서명 검사).
const AK = 'k-AKLTfakeassetak0001', SK = 'k-fakeAssetSecretKey==';   // SK 는 base64 처럼 보여도 글자 그대로 키
const enc3986 = (s) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
const mask = (k) => k.slice(0, 8) + '*'.repeat(20) + k.slice(-8);
const key36 = (tag) => ('k-' + tag + '-' + 'x'.repeat(40)).slice(0, 28) + tag.padEnd(8, '0').slice(0, 8);   // 36자
const KEY_TA36 = key36('ta2dt001'), KEY_T636 = key36('t6none01'), KEY_SP36 = key36('spdup001'), KEY_TA_NEW = key36('ta2dt002');

function fakeBytePlus() {
  const st = {
    calls: {}, sigBad: [], hostBad: [], groups: new Map(), assets: new Map(), seq: 0,
    createN: 0, throttleCreateAt: new Set(), throttleKeysOnce: new Set(),
    projects: ['default', '2DT', '6T', 'AFX', 'Special'],
    keys: {
      default: [{ Id: 'ak1', Key: mask(KEY_T636).replace(/^k/, 'z'), Status: 'Active' }],
      '2DT': [{ Id: 'ak2', Key: mask(KEY_TA36), Status: 'Active' }, { Id: 'ak3', Key: mask(KEY_T636), Status: 'Inactive' }],
      '6T': [],
      AFX: [{ Id: 'ak4', Key: mask(KEY_SP36), Status: 'Active' }],
      Special: [{ Id: 'ak5', Key: mask(KEY_SP36), Status: 'Active' }],
    },
  };
  const reply = (Result, status = 200) => new Response(JSON.stringify({ ResponseMetadata: { RequestId: 'r' }, Result }), { status });
  const fault = (Code, Message, status = 200) => new Response(JSON.stringify({ ResponseMetadata: { RequestId: 'r', Error: { Code, Message } } }), { status });
  st.fetch = async (url, init = {}) => {
    const u = new URL(url);
    const h = new Headers(init.headers || {});
    const method = init.method || 'GET';
    const body = init.body || '';
    const params = [...u.searchParams.entries()];
    const action = u.searchParams.get('Action');
    st.calls[action] = (st.calls[action] || 0) + 1;
    const service = action === 'ListProjects' ? 'iam' : 'ark';
    const wantHost = action === 'ListProjects' || action === 'ListApiKeys' ? 'openapi.fake' : 'ark.fake';
    if (u.hostname !== wantHost) st.hostBad.push(`${action}@${u.hostname}`);
    // ── 서명 다시 계산
    const xdate = h.get('X-Date') || '';
    const ph = crypto.createHash('sha256').update(body).digest('hex');
    const cq = params.map(([k, v]) => [enc3986(k), enc3986(v)]).sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)).map(([k, v]) => `${k}=${v}`).join('&');
    const signed = method === 'POST' ? 'content-type;host;x-content-sha256;x-date' : 'host;x-content-sha256;x-date';
    const canonH = (method === 'POST' ? `content-type:${h.get('Content-Type')}\n` : '') + `host:${u.hostname}\nx-content-sha256:${ph}\nx-date:${xdate}\n`;
    const scope = `${xdate.slice(0, 8)}/ap-southeast-1/${service}/request`;
    const creq = [method, '/', cq, canonH, signed, ph].join('\n');
    const sts = ['HMAC-SHA256', xdate, scope, crypto.createHash('sha256').update(creq).digest('hex')].join('\n');
    let k = crypto.createHmac('sha256', SK).update(xdate.slice(0, 8)).digest();
    for (const p of ['ap-southeast-1', service, 'request']) k = crypto.createHmac('sha256', k).update(p).digest();
    const sig = crypto.createHmac('sha256', k).update(sts).digest('hex');
    const want = `HMAC-SHA256 Credential=${AK}/${scope}, SignedHeaders=${signed}, Signature=${sig}`;
    if (!/^\d{8}T\d{6}Z$/.test(xdate) || h.get('X-Content-Sha256') !== ph || h.get('Authorization') !== want
        || (method === 'POST' && h.get('Content-Type') !== 'application/json')) {
      st.sigBad.push(action);
      return fault('SignatureDoesNotMatch', 'bad signature');
    }
    const b = body ? JSON.parse(body) : {};
    if (action === 'ListProjects') {
      const off = Number(u.searchParams.get('Offset') || 0), lim = Number(u.searchParams.get('Limit') || 10);
      return reply({ Projects: st.projects.slice(off, off + lim).map((ProjectName) => ({ ProjectName })), Total: st.projects.length });
    }
    if (action === 'ListApiKeys') {
      if (st.throttleKeysOnce.has(b.ProjectName)) { st.throttleKeysOnce.delete(b.ProjectName); return fault('AccountFlowLimitExceeded', 'slow down'); }
      return reply({ Items: (st.keys[b.ProjectName] || []).map((x) => ({ ...x, ProjectName: b.ProjectName, Name: 'n' })), TotalCount: 0 });
    }
    if (action === 'CreateAssetGroup') {
      const Id = `group-2026${String(++st.seq).padStart(4, '0')}`;
      st.groups.set(Id, { ...b, CreateTime: new Date().toISOString().replace(/\.\d+Z$/, 'Z') });
      return reply({ Id });
    }
    if (action === 'DeleteAssetGroup') {   // 문서: 안의 에셋까지 지운다
      const g = st.groups.get(b.Id);
      if (!g || (g.ProjectName || 'default') !== (b.ProjectName || 'default')) return fault('NotFound.AssetGroup', 'The specified asset group does not exist');
      st.groups.delete(b.Id);
      if (st.ghostGroups) (st.ghost = st.ghost || new Map()).set(b.Id, g);   // 목록이 늦게 맞춰짐 — 지운 그룹이 목록엔 한동안 더 보인다
      (st.groupsDeleted = st.groupsDeleted || []).push(b.Id);
      for (const [aid, a] of [...st.assets.entries()]) if (a.GroupId === b.Id) { st.assets.delete(aid); if (st.ghostAssets) (st.ghostA = st.ghostA || new Map()).set(aid, a); (st.deleted = st.deleted || []).push(aid); }
      return reply({});
    }
    if (action === 'DeleteAsset') {
      const a = st.assets.get(b.Id);
      if (!a || a.ProjectName !== b.ProjectName) return fault('NotFound.Asset', 'The specified asset does not exist');
      st.assets.delete(b.Id);
      (st.deleted = st.deleted || []).push(b.Id);
      return reply({});
    }
    if (action === 'CreateAsset') {
      st.createN++;
      if (st.throttleCreateAt.has(st.createN)) return fault('AccountFlowLimitExceeded', 'CreateAsset 3/min');
      if (st.cap && [...st.assets.values()].filter((a) => a.ProjectName === b.ProjectName).length >= st.cap) return fault('QuotaExceeded.AssetCount', 'The number of assets exceeds the quota limit');
      if (st.createFault) return fault(st.createFault.code, st.createFault.message);
      if (!st.groups.has(b.GroupId)) return fault('NotFound.AssetGroup', 'asset group not found');
      if (!/^https?:\/\//.test(b.URL) || !b.AssetType || !b.Name || !b.ProjectName) return fault('InvalidParameter', 'bad');
      const Id = `asset-2026${String(++st.seq).padStart(4, '0')}`;
      st.assets.set(Id, { Id, Status: 'Processing', GroupId: b.GroupId, AssetType: b.AssetType, ProjectName: b.ProjectName, URL: b.URL, Name: b.Name, CreateTime: new Date().toISOString().replace(/\.\d+Z$/, 'Z') });   // 실측 모양(ISO, 초까지)
      return reply({ Id });
    }
    if (action === 'ListAssets' || action === 'ListAssetGroups') {
      const f = b.Filter;
      if (!f || !['AIGC', 'LivenessFace'].includes(f.GroupType) || !b.ProjectName) return fault('InvalidParameter.Filter', 'Filter.GroupType required');
      (st.listBodies = st.listBodies || []).push({ action, ...b });
      if (st.countFault && b.PageNumber && st.countFault(action, b)) return fault('InternalError', 'count failed');
      let all;
      if (action === 'ListAssetGroups') {
        all = [...st.groups.entries(), ...(st.ghost ? st.ghost.entries() : [])].map(([Id, g]) => ({ Id, ...g, GroupType: g.GroupType || 'AIGC' }))
          .filter((g) => g.ProjectName === b.ProjectName && g.GroupType === f.GroupType && (!f.GroupIds || f.GroupIds.includes(g.Id)));
      } else if (f.GroupType === 'LivenessFace') {
        all = Array.from({ length: (st.face && st.face[b.ProjectName]) || 0 }, (_, i) => ({ Id: `face-${i}`, Name: `face-${i}`, CreateTime: '2026-11-01T00:00:00Z' }));
      } else {
        const eff = (a) => (/fail/.test(a.URL || '') ? 'Failed' : a.Status);
        all = [...st.assets.values(), ...(st.ghostA ? st.ghostA.values() : [])].filter((a) => a.ProjectName === b.ProjectName && (!f.Name || a.Name.includes(f.Name))   // 이름은 부분 일치(문서대로)
          && (!f.Statuses || f.Statuses.includes(eff(a))) && (!f.GroupIds || f.GroupIds.includes(a.GroupId))).map((a) => ({ ...a, Status: eff(a) }));
      }
      // 정렬 — 문서: SortBy 기본 CreateTime · SortOrder 기본 Desc
      const by = b.SortBy || 'CreateTime', dir = b.SortOrder === 'Asc' ? 1 : -1;
      all.sort((x, y) => dir * ((Date.parse(x[by]) || 0) - (Date.parse(y[by]) || 0)));
      if (b.PageNumber) {   // 쪽 번호 방식 — TotalCount 는 이때만(문서)
        const n = b.PageSize || 10, from = (b.PageNumber - 1) * n;
        return reply({ Items: all.slice(from, from + n), TotalCount: all.length, PageNumber: b.PageNumber, PageSize: n });
      }
      const from = Number(b.NextToken || 0), n = b.MaxResults || 10;
      return reply({ Items: all.slice(from, from + n), NextToken: from + n < all.length ? String(from + n) : '' });
    }
    if (action === 'GetAsset') {
      const a = st.assets.get(b.Id);
      if (!a || a.ProjectName !== b.ProjectName) return fault('NotFound.Asset', 'The specified asset does not exist');
      if (/fail/.test(a.URL)) return reply({ ...a, Status: 'Failed', Error: { Code: 'DownloadFailed', Message: 'cannot fetch url' } });
      return reply({ ...a });
    }
    return fault('InvalidAction', action, 400);
  };
  return st;
}

const assetEnv = (bp) => ({
  ...baseEnv(),
  BP_KEY_T6: KEY_T636, BP_KEY_TA: KEY_TA36, BP_KEY_Special: KEY_SP36,
  BP_ASSET_AK: AK, BP_ASSET_SK: SK,
  BP_OPENAPI_HOST: 'openapi.fake', BP_ASSET_HOST: 'ark.fake',
  FETCH: bp.fetch,
  ASSET_LOCK_SETTLE_MS: '0',
});
const enrollAs = async (e, key, pc) => (await call(e, 'POST', '/v1/enroll', { body: { ticket: ticket(key), pc } })).j.token;
const img = (key, url = `https://cdn.example/${key}.png`, extra = {}) => ({ key, url, type: 'Image', ...extra });
const reg = (e, token, items, group = { key: 'char_01', name: '주인공 민지' }, extra = {}) =>
  call(e, 'POST', '/v1/assets/register', { token, body: { group, items, ...extra } });

console.log('\n[11] 어셋 — 팀 → BytePlus 프로젝트 찾기');
const bp = fakeBytePlus();
const ae = assetEnv(bp);
const tTA = await enrollAs(ae, KEY_TA36, 'PC-TA');
const t6 = await enrollAs(ae, KEY_T636, 'PC-6');
const tSP = await enrollAs(ae, KEY_SP36, 'PC-SP');
{
  const none = await call(ae, 'GET', '/v1/assets/project');
  ok(none.status === 401, '출입증 없으면 401');
  const r = await call(ae, 'GET', '/v1/assets/project', { token: tTA });
  ok(r.status === 200 && r.j.ok && r.j.project === '2DT', 'TA 키(가려진 키 앞뒤 8자) → 2DT', r.text);
  ok(bp.sigBad.length === 0 && bp.calls.ListProjects === 1 && bp.calls.ListApiKeys === 5, '서명이 노드 crypto 로 다시 계산한 것과 같음 · 프로젝트마다 한 번', `${bp.sigBad} ${JSON.stringify(bp.calls)}`);
  ok(bp.hostBad.length === 0, 'BP_OPENAPI_HOST · BP_ASSET_HOST 로 주소를 바꿀 수 있음', bp.hostBad.join(','));
  const c = JSON.parse(ae.SD_TOKENS.m.get('ast:proj:TA').value);
  ok(c.p === '2DT' && c.fp === sha(KEY_TA36).slice(0, 16) && !ae.SD_TOKENS.m.get('ast:proj:TA').value.includes(KEY_TA36), 'KV 에 프로젝트 · 키 지문만(키 없음)');
  const n0 = bp.calls.ListApiKeys;
  const again = await call(ae, 'GET', '/v1/assets/project', { token: tTA });
  ok(again.j.project === '2DT' && bp.calls.ListApiKeys === n0 && bp.calls.ListProjects === 1, '두 번째는 KV 에서(BytePlus 안 부름)');
  const w0 = ae.SD_TOKENS.writes;
  const r6 = await call(ae, 'GET', '/v1/assets/project', { token: t6 });
  ok(r6.status === 409 && r6.j.code === 'no_project', '맞는 Active 키 없음(Inactive 만) → 409 no_project', r6.text);
  const rsp = await call(ae, 'GET', '/v1/assets/project', { token: tSP });
  ok(rsp.status === 409 && rsp.j.code === 'ambiguous_project' && /AFX/.test(rsp.j.error), '두 프로젝트에 맞음 → 409 ambiguous_project');
  ok(!ae.SD_TOKENS.m.has('ast:proj:T6') && !ae.SD_TOKENS.m.has('ast:proj:Special') && ae.SD_TOKENS.m.get('ast:projmiss:T6')?.ttl === 600 && ae.SD_TOKENS.m.get('ast:projmiss:Special')?.ttl === 600 && ae.SD_TOKENS.writes - w0 === 2,
    '없음 · 여럿은 10분만 기억(ast:projmiss, TTL 600) · 프로젝트 기록엔 안 적음');
  ok(!ae.SD_TOKENS.m.get('ast:projmiss:T6').value.includes(KEY_T636), '기억에도 키 값 없음(지문만)');
  const lk0 = bp.calls.ListApiKeys, lp0 = bp.calls.ListProjects;
  const r6b = await call(ae, 'GET', '/v1/assets/project', { token: t6 });
  const rspb = await call(ae, 'GET', '/v1/assets/project', { token: tSP });
  ok(r6b.status === 409 && r6b.j.code === 'no_project' && rspb.j.code === 'ambiguous_project' && bp.calls.ListApiKeys === lk0 && bp.calls.ListProjects === lp0, '10분 안에 다시 물으면 BytePlus 안 부르고 같은 답');
  const r6c = await call({ ...ae, BP_KEY_T6: KEY_T636.slice(0, -1) + 'Z' }, 'GET', '/v1/assets/project', { token: t6 });
  ok(r6c.j.code === 'no_project' && bp.calls.ListProjects === lp0 + 1, '키가 바뀌면(지문 다름) 기억을 무시하고 다시 찾음');
  const over = await call({ ...ae, TEAM_PROJECTS: '{"T6":"6T"}' }, 'GET', '/v1/assets/project', { token: t6 });
  ok(over.j.project === '6T', 'TEAM_PROJECTS 가 이김');
  const nc = await call({ ...ae, BP_ASSET_SK: '' }, 'GET', '/v1/assets/project', { token: tTA });
  ok(nc.status === 503 && nc.j.code === 'not_configured', '어셋 키가 없으면 503 not_configured');
  // 찾는 중 한 번 막히면 쉬고 한 번 더
  const bp2 = fakeBytePlus(); bp2.throttleKeysOnce.add('2DT');
  const e2 = assetEnv(bp2);
  const t2 = await enrollAs(e2, KEY_TA36, 'PC-TA');
  const rr = await call(e2, 'GET', '/v1/assets/project', { token: t2 });
  ok(rr.j.project === '2DT' && bp2.calls.ListApiKeys === 6, '목록이 한 번 막혀도 다시 물어 찾음');
  // 끝내 막히면 429 · 다른 오류는 502
  const bp3 = fakeBytePlus(); bp3.throttleKeysOnce = { has: () => true, delete() {} };
  const e3 = assetEnv(bp3);
  const r3 = await call(e3, 'GET', '/v1/assets/project', { token: await enrollAs(e3, KEY_TA36, 'p') });
  ok(r3.status === 429 && r3.j.code === 'rate_limited' && r3.j.retryAfter > 0 && !e3.SD_TOKENS.m.has('ast:projmiss:TA'), '계속 막히면 429 rate_limited + retryAfter · 기억 안 함');
  const e4 = { ...assetEnv(fakeBytePlus()), BP_ASSET_SK: 'k-wrong-sk' };
  const r4 = await call(e4, 'GET', '/v1/assets/project', { token: await enrollAs(e4, KEY_TA36, 'p') });
  ok(r4.status === 502 && r4.j.code === 'byteplus' && /Signature/.test(r4.j.error) && !r4.text.includes('k-wrong-sk') && !e4.SD_TOKENS.m.has('ast:projmiss:TA'), '서명 틀림 → 502 byteplus(키 값은 안 나감) · 기억 안 함');
  // 프로젝트가 100개를 넘으면 넘겨 가며 읽는다(Offset 은 받은 줄 수)
  const bp5 = fakeBytePlus();
  bp5.projects = [...Array.from({ length: 150 }, (_, i) => 'p' + i), '2DT'];
  const e5 = assetEnv(bp5);
  const r5 = await call(e5, 'GET', '/v1/assets/project', { token: await enrollAs(e5, KEY_TA36, 'p') });
  ok(r5.j.project === '2DT' && bp5.calls.ListProjects === 2 && bp5.calls.ListApiKeys === 151, '프로젝트 151개 — 두 쪽 읽어 151번째에서 찾음(겹쳐 읽지 않음)', `${r5.text} ${JSON.stringify(bp5.calls)}`);
}

console.log('\n[12] 어셋 — 입력 검사(고치지 않고 거절)');
{
  const cases = [
    ['그룹 없음', { items: [img('a')] }],
    ['group.key 모양', { group: { key: 'bad key!', name: 'x' }, items: [img('a')] }],
    ['group.name 65자', { group: { key: 'g', name: 'x'.repeat(65) }, items: [img('a')] }],
    ['group.name 숫자', { group: { key: 'g', name: 5 }, items: [img('a')] }],
    ['items 0개', { group: { key: 'g', name: 'n' }, items: [] }],
    ['items 11개', { group: { key: 'g', name: 'n' }, items: Array.from({ length: 11 }, (_, i) => img('k' + i)) }],
    ['item.key 모양', { group: { key: 'g', name: 'n' }, items: [img('a/b')] }],
    ['item.key 겹침', { group: { key: 'g', name: 'n' }, items: [img('a'), img('a')] }],
    ['http 주소', { group: { key: 'g', name: 'n' }, items: [img('a', 'http://cdn.example/a.png')] }],
    ['data: 주소', { group: { key: 'g', name: 'n' }, items: [img('a', 'data:image/png;base64,AAAA')] }],
    ['127.0.0.1 (시험 꺼짐)', { group: { key: 'g', name: 'n' }, items: [img('a', 'http://127.0.0.1:9/a.png')] }],
    ['주소 4097자', { group: { key: 'g', name: 'n' }, items: [img('a', 'https://x.example/' + 'a'.repeat(4080))] }],
    ['type 틀림', { group: { key: 'g', name: 'n' }, items: [{ key: 'a', url: 'https://x.example/a', type: 'image' }] }],
    ['item.key 65자', { group: { key: 'g', name: 'n' }, items: [img('k'.repeat(65))] }],
    ['url 이 문자열 아님', { group: { key: 'g', name: 'n' }, items: [{ key: 'a', url: 5, type: 'Image' }] }],
    ['name 65자', { group: { key: 'g', name: 'n' }, items: [img('a', undefined, { name: 'n'.repeat(65) })] }],
  ];
  const n0 = (bp.calls.CreateAsset || 0) + (bp.calls.CreateAssetGroup || 0);
  const bads = [];
  for (const [name, body] of cases) {
    const r = await call(ae, 'POST', '/v1/assets/register', { token: tTA, body });
    if (!(r.status === 400 && r.j.ok === false && r.j.code === 'invalid' && r.j.error)) bads.push(name);
  }
  ok(bads.length === 0, `잘못된 본문 ${cases.length}가지 모두 400 invalid`, bads.join(', '));
  ok((bp.calls.CreateAsset || 0) + (bp.calls.CreateAssetGroup || 0) === n0, '거절한 요청은 BytePlus 를 안 부름');
  const nojson = await call(ae, 'POST', '/v1/assets/register', { token: tTA, raw: '{oops' });
  ok(nojson.status === 400 && nojson.j.code === 'invalid', 'JSON 아님 400');
  const big = await call(ae, 'POST', '/v1/assets/register', { token: tTA, raw: JSON.stringify({ pad: 'x'.repeat(70000) }) });
  ok(big.status === 400, '너무 큰 본문 400');
  const loc = await call({ ...ae, ASSET_TEST_HTTP: '1' }, 'POST', '/v1/assets/register', { token: tTA, body: { group: { key: 'g_local', name: 'n' }, items: [img('loc1', 'http://127.0.0.1:9/a.png')] } });
  ok(loc.status === 200 && loc.j.items[0].status === 'Processing', 'ASSET_TEST_HTTP=1 이면 127.0.0.1 허용');
  const ids = [['ids 없음', {}], ['ids 21개', { ids: Array.from({ length: 21 }, (_, i) => 'asset-' + i) }], ['id 모양', { ids: ['a b'] }], ['id 숫자', { ids: [5] }]];
  const badIds = [];
  for (const [name, body] of ids) { const r = await call(ae, 'POST', '/v1/assets/status', { token: tTA, body }); if (!(r.status === 400 && r.j.code === 'invalid')) badIds.push(name); }
  ok(badIds.length === 0, 'status 본문 검사 4가지 400', badIds.join(', '));
  const noTok = await call(ae, 'POST', '/v1/assets/register', { body: { group: { key: 'g', name: 'n' }, items: [img('a')] } });
  const noTok2 = await call(ae, 'POST', '/v1/assets/status', { body: { ids: ['asset-1'] } });
  ok(noTok.status === 401 && noTok2.status === 401, 'register · status 도 출입증 없으면 401');
}

console.log('\n[13] 어셋 — 등록 · 같은 내용은 한 번만 · 상태');
let firstId;
{
  const c0 = bp.calls.CreateAsset || 0, g0 = bp.calls.CreateAssetGroup || 0, w0 = ae.SD_TOKENS.writes;
  const r = await reg(ae, tTA, [img('md5aaa.png'), img('md5bbb.png', undefined, { name: '정면' })], undefined, { team: 'Special' });
  ok(r.status === 200 && r.j.ok && r.j.project === '2DT' && /^group-/.test(r.j.groupId), "팀은 출입증에서(본문의 team:'Special' 무시) → 2DT", r.text);
  ok(r.j.items.length === 2 && r.j.items.every((x) => x.status === 'Processing' && /^asset-/.test(x.id)) && r.j.items[0].key === 'md5aaa.png', '두 장 Processing · 요청 순서');
  firstId = r.j.items[0].id;
  const a0 = bp.assets.get(firstId), a1 = bp.assets.get(r.j.items[1].id);
  const grp = bp.groups.get(r.j.groupId);
  ok(a0.Name === 'md5aaa.png' && a1.Name === 'md5bbb.png' && a0.ProjectName === '2DT' && a0.GroupId === r.j.groupId && grp.Name === '주인공 민지' && grp.GroupType === 'AIGC' && grp.ProjectName === '2DT' && grp.Description === 'seedance char_01', 'BytePlus 에 간 값(Name 은 item.name 이 아니라 내용 key · 그룹 · 프로젝트)');
  const lockRows = [...ae.SD_TOKENS.m.entries()].filter(([k]) => /^ast:(g)?lock:2DT:(md5aaa|md5bbb|char_01)/.test(k));
  ok(bp.calls.CreateAsset - c0 === 2 && bp.calls.CreateAssetGroup - g0 === 1 && ae.SD_TOKENS.writes - w0 === 9, '그룹 1 · 어셋 2 · KV 쓰기 9(만들 때마다 잠금 · 기록 · done 표)', `쓰기 ${ae.SD_TOKENS.writes - w0}`);
  ok(lockRows.length === 3 && lockRows.every(([, v]) => /^done:(asset|group)-/.test(v.value) && v.ttl === 60), '만든 뒤 잠금 자리엔 done:<id> 만 60초(진행 중 표 없음)', JSON.stringify(lockRows.map(([k, v]) => k + '=' + v.value)));
  const c1 = bp.calls.CreateAsset, w1 = ae.SD_TOKENS.writes;
  const again = await reg(ae, tTA, [img('md5aaa.png'), img('md5bbb.png')]);
  ok(again.j.items[0].id === firstId && again.j.groupId === r.j.groupId && bp.calls.CreateAsset === c1 && bp.calls.CreateAssetGroup - g0 === 1, '★ 같은 key 를 또 등록 → 새로 안 만듦(같은 id)');
  ok(ae.SD_TOKENS.writes === w1 && again.j.items.every((x) => x.status === 'Processing'), '상태가 그대로면 KV 쓰기 0');
  bp.assets.get(firstId).Status = 'Active';
  const g1 = bp.calls.GetAsset;
  const act = await reg(ae, tTA, [img('md5aaa.png')]);
  ok(act.j.items[0].status === 'Active' && ae.SD_TOKENS.writes === w1 + 1, 'Processing → Active 를 읽어 한 번 기록');
  const wAct = ae.SD_TOKENS.writes;
  const act2 = await reg(ae, tTA, [img('md5aaa.png')]);
  // 26.11.23: Active 도 등록 요청 때는 다시 읽는다(BytePlus 에서 지워진 에셋을 계속 돌려주지 않게) — 상태가 그대로면 KV 는 안 쓴다.
  ok(bp.calls.GetAsset === g1 + 2 && act2.j.items[0].status === 'Active' && ae.SD_TOKENS.writes === wAct, 'Active 도 등록 때 다시 확인 · 그대로면 KV 쓰기 0');
  const st = await call(ae, 'POST', '/v1/assets/status', { token: tTA, body: { ids: [firstId, r.j.items[1].id, 'asset-nope'] } });
  ok(st.status === 200 && st.j.project === '2DT' && st.j.items.map((x) => x.status).join() === 'Active,Processing,NotFound', 'status — Active · Processing · NotFound(요청 순서)', st.text);
  // 다른 프로젝트(팀)에서는 남의 어셋이 안 보인다
  const bpO = await call({ ...ae, TEAM_PROJECTS: '{"T6":"6T"}' }, 'POST', '/v1/assets/status', { token: t6, body: { ids: [firstId] } });
  ok(bpO.j.project === '6T' && bpO.j.items[0].status === 'NotFound', '6T 팀이 2DT 어셋 id 를 물으면 NotFound');
}

console.log('\n[14] 어셋 — 실패는 다시 만들고, 사라진 것도 다시, 한도에 걸리면 Retry');
{
  const r = await reg(ae, tTA, [img('md5fail.png', 'https://cdn.example/fail.png')]);
  const failId = r.j.items[0].id;
  const stF = await call(ae, 'POST', '/v1/assets/status', { token: tTA, body: { ids: [failId] } });
  ok(stF.j.items[0].status === 'Failed' && stF.j.items[0].error.code === 'DownloadFailed', 'status — GetAsset Failed → Failed + error');
  const c0 = bp.calls.CreateAsset;
  const f = await reg(ae, tTA, [{ key: 'md5fail.png', type: 'Image' }]);
  ok(f.j.items[0].status === 'NeedUpload' && bp.calls.CreateAsset === c0, '다시 등록(앱의 첫 물음 · 주소 없음) — Failed 는 없는 것으로 보고 NeedUpload(만들지 않음)', f.text);
  ok(JSON.parse(ae.SD_TOKENS.m.get('ast:a:2DT:md5fail.png').value).status === 'Failed', 'Failed 를 기록');
  const re = await reg(ae, tTA, [img('md5fail.png', 'https://cdn.example/ok-now.png')]);
  ok(re.j.items[0].status === 'Processing' && re.j.items[0].id !== failId && bp.calls.CreateAsset === c0 + 1, '★ 주소를 붙인 두 번째 물음에서 바로 새로 만듦(60초 안이어도 — 죽은 id 의 done 표는 비어 있는 것으로)', re.text);
  ae.SD_TOKENS.m.set('ast:a:2DT:md5fail2.png', { value: JSON.stringify({ id: failId, status: 'Processing', at: 'x' }) });
  const re1 = await reg(ae, tTA, [img('md5fail2.png', 'https://cdn.example/ok-2.png')]);
  ok(re1.j.items[0].status === 'Processing' && re1.j.items[0].id !== failId && bp.calls.CreateAsset === c0 + 2, 'KV 엔 Processing 인데 BytePlus 는 Failed → 같은 호출에서 새로 만듦(두 번 누를 필요 없음)', re1.text);
  // BytePlus 쪽에서 지워진 어셋 → 새로
  const gone = re.j.items[0].id;
  bp.assets.delete(gone);
  const re2 = await reg(ae, tTA, [img('md5fail.png', 'https://cdn.example/ok-now.png')]);
  ok(re2.j.items[0].status === 'Processing' && re2.j.items[0].id !== gone && bp.calls.CreateAsset === c0 + 3, 'GetAsset NotFound → 없는 것으로 보고 새로 만듦', re2.text);
  // 그룹이 지워졌으면 한 번 다시 만들어 이어 간다
  const gid = re2.j.groupId;
  bp.groups.delete(gid);
  const g0 = bp.calls.CreateAssetGroup;
  const rg = await reg(ae, tTA, [img('md5new1.png')]);
  ok(rg.j.items[0].status === 'Processing' && rg.j.groupId !== gid && bp.calls.CreateAssetGroup === g0 + 1 && JSON.parse(ae.SD_TOKENS.m.get('ast:g:2DT:char_01').value).id === rg.j.groupId, '그룹이 사라졌으면 다시 만들고 이어서 등록');
  // 한도 — 이번 묶음의 두 번째 CreateAsset 이 막힘
  bp.throttleCreateAt.add(bp.createN + 2);
  const w0 = ae.SD_TOKENS.writes, n0c = bp.createN;
  const t = await reg(ae, tTA, [img('md5t1.png'), img('md5t2.png'), img('md5aaa.png'), img('md5t3.png')]);
  const s = t.j.items.map((x) => x.status).join();
  ok(t.status === 200 && s === 'Processing,Retry,Active,Retry', '막힌 것부터 Retry · 이미 있는 건 그대로 답함', s);
  ok(t.j.items[1].retryAfter === 25 && t.j.items[3].retryAfter === 25 && !t.j.items[1].id, 'Retry 에 retryAfter 25');
  ok(bp.createN - n0c === 2 && !ae.SD_TOKENS.m.has('ast:a:2DT:md5t2.png') && !ae.SD_TOKENS.m.has('ast:a:2DT:md5t3.png') && !ae.SD_TOKENS.m.has('ast:lock:2DT:md5t2.png'), '막힌 뒤로는 만들지 않음 · 막힌 줄은 기록 없고 잠금도 풀림', `쓰기 ${ae.SD_TOKENS.writes - w0}`);
  const c2 = bp.calls.CreateAsset;
  const t2 = await reg(ae, tTA, [img('md5t1.png'), img('md5t2.png'), img('md5t3.png')]);
  ok(t2.j.items.map((x) => x.status).join() === 'Processing,Processing,Processing' && bp.calls.CreateAsset === c2 + 2, '다시 보내면 남은 둘만 만듦');
  // 그룹을 만들다 막히면 — 그룹은 만들 어셋이 있을 때만 만드므로 그 줄부터 Retry(통째로 막지 않는다)
  const bpT = fakeBytePlus(); const eT = assetEnv(bpT);
  const tT = await enrollAs(eT, KEY_TA36, 'p');
  const origFetch = bpT.fetch;
  eT.FETCH = async (u, i) => (new URL(u).searchParams.get('Action') === 'CreateAssetGroup' ? new Response('{}', { status: 429 }) : origFetch(u, i));
  const gt = await reg(eT, tT, [img('x1')]);
  ok(gt.status === 200 && gt.j.items[0].status === 'Retry' && gt.j.items[0].retryAfter === 25 && gt.j.groupId === null && !eT.SD_TOKENS.m.has('ast:g:2DT:char_01') && !eT.SD_TOKENS.m.has('ast:glock:2DT:char_01') && bpT.calls.CreateAsset === undefined, '그룹 만들다 막히면 그 줄 Retry 25 · 어셋 안 만듦 · 기록 · 잠금 없음', gt.text);
  // 그 밖의 오류는 그 줄만 Failed
  eT.FETCH = async (u, i) => (new URL(u).searchParams.get('Action') === 'CreateAsset'
    ? new Response(JSON.stringify({ ResponseMetadata: { Error: { Code: 'InvalidParameter.URL', Message: `bad url (${AK})` } } }), { status: 200 }) : origFetch(u, i));
  const ft = await reg(eT, tT, [img('x1')]);
  ok(ft.status === 200 && ft.j.items[0].status === 'Failed' && ft.j.items[0].error.code === 'InvalidParameter.URL' && !ft.text.includes(AK), 'CreateAsset 오류 → 그 줄 Failed + error(문구 속 서명 키는 가림)');
  ok(!eT.SD_TOKENS.m.has('ast:a:2DT:x1'), '만들지 못한 건 기록 안 함');
}

console.log('\n[15] 어셋 — 겹치지 않게: 주소 없이 묻기 · BytePlus 에서 같은 이름 찾기 · 잠금');
{
  // 주소 없이 — 이미 있는 건 답하고, 없는 건 NeedUpload(만들지 않음 · 그룹도 안 만듦)
  const c0 = bp.calls.CreateAsset, g0 = bp.calls.CreateAssetGroup;
  const nu = await reg(ae, tTA, [{ key: 'md5aaa.png', type: 'Image' }, { key: 'md5new9.png', type: 'Image' }], { key: 'char_nu', name: '새 인물' });
  ok(nu.status === 200 && nu.j.items.map((x) => x.status).join() === 'Active,NeedUpload' && nu.j.items[0].id === firstId && !('id' in nu.j.items[1]), '주소 없이: 있는 건 그대로(Active) · 없는 건 NeedUpload', nu.text);
  ok(bp.calls.CreateAsset === c0 && bp.calls.CreateAssetGroup === g0 && nu.j.groupId === null && !ae.SD_TOKENS.m.has('ast:g:2DT:char_nu'), 'NeedUpload 만이면 BytePlus 에 아무것도 안 만듦(그룹도)');
  const up = await reg(ae, tTA, [{ key: 'md5new9.png', type: 'Image', url: 'https://r2.example/md5new9.png' }], { key: 'char_nu', name: '새 인물' });
  ok(up.j.items[0].status === 'Processing' && bp.calls.CreateAsset === c0 + 1 && /^group-/.test(up.j.groupId), '주소를 붙여 다시 → 그때 그룹 · 어셋을 만듦');
  // 다른 PC 가 먼저 올린 같은 내용 — KV 엔 없지만 BytePlus 에 있다(이름이 정확히 같은 것만, 가장 먼저 만든 것)
  const mk = (Id, Name, CreateTime, extra = {}) => bp.assets.set(Id, { Id, Name, Status: 'Active', GroupId: 'group-elsewhere', AssetType: 'Image', ProjectName: '2DT', URL: 'https://x/' + Id, CreateTime, ...extra });
  mk('asset-fuzzy1', 'xmd5shared.pngx', 1);                    // 부분 일치일 뿐 — 쓰면 안 됨
  mk('asset-other-proj', 'md5shared.png', 2, { ProjectName: '6T' });
  mk('asset-late', 'md5shared.png', 900);
  mk('asset-early', 'md5shared.png', 800, { Status: 'Processing' });
  mk('asset-failed', 'md5shared.png', 5, { URL: 'https://x/fail' });   // Failed — 쓰면 안 됨
  const c1 = bp.calls.CreateAsset, w1 = ae.SD_TOKENS.writes;
  const sh = await reg(ae, tTA, [{ key: 'md5shared.png', type: 'Image', url: 'https://r2.example/md5shared.png' }]);
  ok(sh.j.items[0].id === 'asset-early' && sh.j.items[0].status === 'Processing' && bp.calls.CreateAsset === c1, '★ BytePlus 에 같은 이름이 있으면 새로 안 만들고 가장 먼저 만든 것을 씀(부분 일치 · Failed · 다른 프로젝트는 무시)', sh.text);
  ok(ae.SD_TOKENS.writes - w1 === 1 && JSON.parse(ae.SD_TOKENS.m.get('ast:a:2DT:md5shared.png').value).id === 'asset-early', '찾은 것을 KV 에 한 번 기록 · 다른 그룹에 있어도 옮기지 않음');
  // 부분 일치만 있으면 새로 만든다
  const fz = await reg(ae, tTA, [{ key: 'md5shared', type: 'Image', url: 'https://r2.example/md5shared' }]);
  ok(fz.j.items[0].status === 'Processing' && /^asset-2026/.test(fz.j.items[0].id) && bp.calls.CreateAsset === c1 + 1, '이름이 정확히 같지 않으면(md5shared ⊂ md5shared.png) 새로 만듦');
  // KV 가 가리키는 어셋이 사라짐 → 다시 찾고(있으면 그것), 없으면 다시 만든다
  ae.SD_TOKENS.m.set('ast:a:2DT:md5ghost.png', { value: JSON.stringify({ id: 'asset-vanished', status: 'Processing', at: 'x' }) });
  mk('asset-ghost-copy', 'md5ghost.png', 50);
  const gh = await reg(ae, tTA, [{ key: 'md5ghost.png', type: 'Image' }]);
  ok(gh.j.items[0].id === 'asset-ghost-copy' && gh.j.items[0].status === 'Active', 'KV 의 어셋이 NotFound → BytePlus 에서 다시 찾아 씀(주소 없이도)');
  ae.SD_TOKENS.m.set('ast:a:2DT:md5ghost3.png', { value: JSON.stringify({ id: 'asset-vanished3', status: 'Processing', at: 'x' }) });
  const c2 = bp.calls.CreateAsset;
  const gh3 = await reg(ae, tTA, [{ key: 'md5ghost3.png', type: 'Image' }]);
  ok(gh3.j.items[0].status === 'NeedUpload' && bp.calls.CreateAsset === c2, 'KV 의 어셋이 NotFound · BytePlus 에도 없음 · 주소 없음 → NeedUpload');
  const gh3b = await reg(ae, tTA, [{ key: 'md5ghost3.png', type: 'Image', url: 'https://r2.example/g3' }]);
  ok(gh3b.j.items[0].status === 'Processing' && gh3b.j.items[0].id !== 'asset-vanished3' && bp.calls.CreateAsset === c2 + 1, '… 주소를 주면 새로 만듦');
  // 잠금 — 다른 PC 가 같은 내용을 만드는 중
  ae.SD_TOKENS.m.set('ast:lock:2DT:md5busy.png', { value: 'x' });
  const c3 = bp.calls.CreateAsset;
  const bz = await reg(ae, tTA, [{ key: 'md5busy.png', type: 'Image', url: 'https://r2.example/b' }, { key: 'md5aaa.png', type: 'Image' }, { key: 'md5free.png', type: 'Image', url: 'https://r2.example/f' }]);
  ok(bz.j.items.map((x) => x.status).join() === 'Busy,Active,Processing' && bz.j.items[0].retryAfter === 10 && bp.calls.CreateAsset === c3 + 1, '잠긴 내용은 Busy(retryAfter 10) · 나머지는 그대로', bz.text);
  ok(ae.SD_TOKENS.m.has('ast:lock:2DT:md5busy.png'), '남의 잠금은 건드리지 않음');
  ae.SD_TOKENS.m.delete('ast:lock:2DT:md5busy.png');
  // 그룹 잠금 — 다른 PC 가 이 인물의 그룹을 만드는 중이면 만들 줄은 Busy, 이미 있는 건 답함
  ae.SD_TOKENS.m.set('ast:glock:2DT:char_g', { value: 'x' });
  const g1 = bp.calls.CreateAssetGroup;
  const gb = await reg(ae, tTA, [{ key: 'md5aaa.png', type: 'Image' }, { key: 'md5g1.png', type: 'Image', url: 'https://r2.example/g1' }, { key: 'md5g2.png', type: 'Image', url: 'https://r2.example/g2' }], { key: 'char_g', name: 'G' });
  ok(gb.j.items.map((x) => x.status).join() === 'Active,Busy,Busy' && bp.calls.CreateAssetGroup === g1, '그룹이 다른 곳에서 만들어지는 중 → 만들 줄은 Busy(그룹을 두 번 만들지 않음)', gb.text);
  ae.SD_TOKENS.m.delete('ast:glock:2DT:char_g');
  const gb2 = await reg(ae, tTA, [{ key: 'md5g1.png', type: 'Image', url: 'https://r2.example/g1' }, { key: 'md5g2.png', type: 'Image', url: 'https://r2.example/g2' }], { key: 'char_g', name: 'G' });
  ok(gb2.j.items.every((x) => x.status === 'Processing') && bp.calls.CreateAssetGroup === g1 + 1, '잠금이 풀리면 그룹 하나 · 어셋 둘');
  ok([...ae.SD_TOKENS.m.entries()].filter(([k]) => /^ast:(g)?lock:/.test(k)).every(([, v]) => /^done:/.test(v.value)), '끝나면 진행 중 잠금은 남지 않음(done 표만)');
  const locks = [];
  const origPut = ae.SD_TOKENS.put.bind(ae.SD_TOKENS);
  ae.SD_TOKENS.put = async (k, v, o = {}) => { if (/lock:/.test(k)) locks.push(o.expirationTtl); return origPut(k, v, o); };
  await reg(ae, tTA, [{ key: 'md5ttl.png', type: 'Image', url: 'https://r2.example/t' }], { key: 'char_ttl', name: 'T' });
  ae.SD_TOKENS.put = origPut;
  ok(locks.length === 4 && locks.every((t) => t === 60), '잠금 · done 표는 TTL 60초(그룹 · 어셋)', JSON.stringify(locks));
  // ListAssets 를 못 물으면 만들지 않는다(겹칠 수 있어서)
  const origF = ae.FETCH;
  ae.FETCH = async (u, i) => (new URL(u).searchParams.get('Action') === 'ListAssets' ? new Response(JSON.stringify({ ResponseMetadata: { Error: { Code: 'InternalError', Message: 'x' } } })) : origF(u, i));
  const c4 = bp.calls.CreateAsset;
  const le = await reg(ae, tTA, [{ key: 'md5le.png', type: 'Image', url: 'https://r2.example/le' }]);
  ae.FETCH = origF;
  ok(le.j.items[0].status === 'Retry' && le.j.items[0].error.code === 'InternalError' && bp.calls.CreateAsset === c4, '같은 이름 찾기가 실패하면 만들지 않고 Retry');
}

console.log('\n[15b] 어셋 — 두 PC 가 같은 순간 · 방금 만든 표 · 개수 한도 · 저장소 쓰기 실패');
{
  // 같은 순간 두 PC(같은 곳) — 잠금을 적고 기다렸다 다시 읽어, 하나만 만든다
  const bpR = fakeBytePlus(); const eR = { ...assetEnv(bpR), ASSET_LOCK_SETTLE_MS: '30' };
  const tA = await enrollAs(eR, KEY_TA36, 'PC-A'), tB = await enrollAs(eR, KEY_TA36, 'PC-B');
  const item = [{ key: 'md5race.png', type: 'Image', url: 'https://r2.example/race' }];
  const [ra, rb] = await Promise.all([reg(eR, tA, item), reg(eR, tB, item)]);
  const sts = [ra.j.items[0], rb.j.items[0]];
  ok(bpR.calls.CreateAsset === 1 && bpR.calls.CreateAssetGroup === 1 && sts.filter((x) => x.status === 'Processing').length === 1 && sts.filter((x) => x.status === 'Busy').length === 1, '★ 같은 순간 두 PC → 어셋 하나 · 그룹 하나(나머지는 Busy)', JSON.stringify(sts));
  const made = sts.find((x) => x.id).id;
  const loser = sts[0].status === 'Busy' ? tA : tB;
  const again = await reg(eR, loser, item);
  ok(again.j.items[0].id === made && bpR.calls.CreateAsset === 1, 'Busy 였던 PC 가 다시 물으면 같은 id');
  // 방금 만든 표(done) — KV 기록 · ListAssets 에 아직 안 보여도 그 id 를 받아 간다
  eR.SD_TOKENS.m.set('ast:lock:2DT:md5just.png', { value: 'done:asset-just-made', ttl: 60 });
  const jm = await reg(eR, tA, [{ key: 'md5just.png', type: 'Image', url: 'https://r2.example/just' }]);
  ok(jm.j.items[0].id === 'asset-just-made' && jm.j.items[0].status === 'Processing' && bpR.calls.CreateAsset === 1 && JSON.parse(eR.SD_TOKENS.m.get('ast:a:2DT:md5just.png').value).id === 'asset-just-made', '★ 잠금 자리의 done:<id> → 또 만들지 않고 그 id', jm.text);
  // 개수 한도(에셋 50개)는 잠깐 막힘이 아니다 — Failed + 이유(앱이 끝없이 다시 하지 않게)
  const origR = eR.FETCH;
  for (const code of ['QuotaExceeded.AssetCount', 'LimitExceeded.Asset', 'AssetLimitExceeded']) {
    eR.FETCH = async (u, i) => (new URL(u).searchParams.get('Action') === 'CreateAsset'
      ? new Response(JSON.stringify({ ResponseMetadata: { Error: { Code: code, Message: 'asset quota 50 reached' } } }), { status: 400 }) : origR(u, i));
    const q = await reg(eR, tA, [{ key: 'md5quota.png', type: 'Image', url: 'https://r2.example/q' }]);
    // 26.11.24~ 개수 한도면 보관함 정리를 해 본다 — 여기 에셋은 이름이 내용 key 꼴이 아니라(md5…) 지울 것이 없다 → asset_quota_full + 원래 코드
    ok(q.j.items[0].status === 'Failed' && q.j.items[0].error.code === 'asset_quota_full' && q.j.items[0].error.message.includes(code) && !(bpR.deleted || []).length
      && !eR.SD_TOKENS.m.has('ast:lock:2DT:md5quota.png'), `개수 한도 ${code} → Failed asset_quota_full(원래 코드 포함 · 지울 것 없음 · Retry 아님) · 잠금 풀림`, q.text);
  }
  for (const code of ['AccountFlowLimitExceeded', 'Throttling', 'TooManyRequests', 'RequestLimitExceeded']) {
    eR.FETCH = async (u, i) => (new URL(u).searchParams.get('Action') === 'CreateAsset'
      ? new Response(JSON.stringify({ ResponseMetadata: { Error: { Code: code, Message: 'slow down' } } }), { status: 200 }) : origR(u, i));
    const q = await reg(eR, tA, [{ key: 'md5slow.png', type: 'Image', url: 'https://r2.example/s' }]);
    ok(q.j.items[0].status === 'Retry' && q.j.items[0].retryAfter === 25, `속도 한도 ${code} → Retry 25`);
  }
  eR.FETCH = origR;
  // 만든 뒤 KV 쓰기가 실패해도 500 이 아니라 만든 id 를 돌려준다
  const origPutR = eR.SD_TOKENS.put.bind(eR.SD_TOKENS);
  eR.SD_TOKENS.put = async (k, v, o) => { if (/^ast:(a|g):/.test(k)) throw new Error('KV down'); return origPutR(k, v, o); };
  const c5 = bpR.calls.CreateAsset;
  const kd = await reg(eR, tA, [{ key: 'md5kvdown.png', type: 'Image', url: 'https://r2.example/kv' }]);
  eR.SD_TOKENS.put = origPutR;
  ok(kd.status === 200 && kd.j.items[0].status === 'Processing' && /^asset-/.test(kd.j.items[0].id) && bpR.calls.CreateAsset === c5 + 1, '기록 쓰기가 실패해도 200 + 만든 id', kd.text);
  const kd2 = await reg(eR, tB, [{ key: 'md5kvdown.png', type: 'Image', url: 'https://r2.example/kv' }]);
  ok(kd2.j.items[0].id === kd.j.items[0].id && bpR.calls.CreateAsset === c5 + 1, '… 다음 물음은 done 표 · ListAssets 로 같은 id(또 안 만듦)', kd2.text);
}

console.log('\n[15c] 어셋 — 보관함이 차면 오래 안 쓴 것부터 정리(26.11.24~)');
{
  const bpE = fakeBytePlus();
  const eE = assetEnv(bpE);
  const tE = await enrollAs(eE, KEY_TA36, 'PC-E');
  const day = 86400e3, now = Date.now();
  const iso = (ms) => new Date(ms).toISOString().replace(/\.\d+Z$/, 'Z');   // 실측 모양 "2026-11-24T01:39:55Z"
  const seed = (Id, Name, last, created = last) => bpE.assets.set(Id, { Id, Name, Status: 'Active', GroupId: 'g0', AssetType: 'Image', ProjectName: '2DT', URL: 'https://x/' + Name, CreateTime: iso(created), LastInferenceTime: iso(last) });
  seed('asset-old20', '000000000020.png', now - 20 * day);
  seed('asset-old10', '000000000010.png', now - 10 * day);
  seed('asset-recent', '00000000000e.png', now - 3600e3, now - 30 * day);   // 30일 전에 만들었지만 1시간 전에 씀 → 남김
  seed('asset-manual', 'hero_manual', now - 40 * day);                       // 콘솔에서 사람이 올린 것(이름이 내용 key 꼴이 아님) → 남김
  bpE.cap = 4;
  eE.SD_TOKENS.m.set('ast:a:2DT:000000000020.png', { value: JSON.stringify({ id: 'asset-old20', status: 'Active' }) });
  const r1 = await reg(eE, tE, [{ key: 'aaaaaaaaaaaa.png', type: 'Image', url: 'https://r2.example/new1' }]);
  ok(r1.j.items[0].status === 'Processing' && JSON.stringify(r1.j.evicted) === '["asset-old20"]' && !bpE.assets.has('asset-old20')
    && ['asset-old10', 'asset-recent', 'asset-manual'].every((x) => bpE.assets.has(x)),
    '★ 찼으면 가장 오래 안 쓴 것 하나만 지우고 만든다(최근에 쓴 것 · 사람이 올린 것은 남김)', r1.text);
  ok(!eE.SD_TOKENS.m.has('ast:a:2DT:000000000020.png'), '지운 에셋의 KV 기록도 지움(같은 사진을 다시 등록하면 새로 만든다)');
  // 지운 기록 — 앱이 '지워짐' 을 그리려고 묻는다(26.11.24~)
  const ev0 = await call(eE, 'POST', '/v1/assets/evicted', { token: tE, body: { since: 0 } });
  ok(ev0.status === 200 && ev0.j.project === '2DT' && JSON.stringify(ev0.j.items.map((x) => x.id)) === '["asset-old20"]' && ev0.j.until <= Date.now() - 100000, '★ /v1/assets/evicted since 0 → 지운 것(asset-old20) · 기준 시각은 2분 앞', ev0.text);
  const evNow = await call(eE, 'POST', '/v1/assets/evicted', { token: tE, body: { since: Date.now() } });
  ok(evNow.status === 200 && evNow.j.items.length === 0, '그 뒤로는 지운 것 없음 → 빈 목록(목록을 훑지 않음)', evNow.text);
  ok((await call(eE, 'POST', '/v1/assets/evicted', { token: tE, body: { since: -1 } })).status === 400 && (await call(eE, 'POST', '/v1/assets/evicted', { token: tE, body: {} })).status === 400, 'since 가 없거나 음수면 400');
  const t6E = await enrollAs(eE, KEY_T636, 'PC-6E');
  const ev6 = await call(eE, 'POST', '/v1/assets/evicted', { token: t6E, body: { since: 0 } });
  ok(ev6.status !== 200 || (ev6.j.items || []).length === 0, '다른 팀(프로젝트)은 2DT 에서 지운 것을 못 받는다', ev6.text);
  ok(Object.keys(Object.fromEntries(eE.SD_TOKENS.m)).filter((k) => k.startsWith('ast:ev:2DT:')).every((k) => eE.SD_TOKENS.m.get(k).ttl === 30 * 86400), '지운 기록은 30일 뒤 저절로 사라짐(TTL)');
  // 두 장 — 지울 수 있는 것이 하나(old10)뿐: 첫 장은 그 자리에, 둘째 장은 '이미 정리함' 으로 Failed(한 호출에 정리는 한 번)
  const r2 = await reg(eE, tE, [{ key: 'bbbbbbbbbbbb.png', type: 'Image', url: 'https://r2.example/b' }, { key: 'cccccccccccc.png', type: 'Image', url: 'https://r2.example/c' }]);
  ok(r2.j.items[0].status === 'Processing' && JSON.stringify(r2.j.evicted) === '["asset-old10"]' && r2.j.items[1].status === 'Failed'
    && r2.j.items[1].error.code === 'asset_quota_full' && /이미 정리함/.test(r2.j.items[1].error.message), '남은 줄 수만큼 지우려 하되 한 호출에 정리는 한 번 — 모자라면 asset_quota_full', r2.text);
  // 지울 것이 없다(모두 24시간 안에 썼거나 만든 것) → 아무것도 안 지우고 asset_quota_full + 이유
  const d0 = (bpE.deleted || []).length;
  const r3 = await reg(eE, tE, [{ key: 'dddddddddddd.png', type: 'Image', url: 'https://r2.example/d' }]);
  ok(r3.j.items[0].status === 'Failed' && r3.j.items[0].error.code === 'asset_quota_full' && /24시간/.test(r3.j.items[0].error.message) && (bpE.deleted || []).length === d0 && !r3.j.evicted,
    '지울 것이 없으면 안 지우고 asset_quota_full(이유 · 원래 코드 포함)', r3.text);
  // 규격 거절(크기 · 해상도 …)은 보관함 문제가 아니다 — 지우지 않는다
  bpE.cap = 0; bpE.createFault = { code: 'InvalidParameter.Image', message: 'image size exceeds the limit of 30MB' };
  const r4 = await reg(eE, tE, [{ key: 'eeeeeeeeeeee.png', type: 'Image', url: 'https://r2.example/e' }]);
  ok(r4.j.items[0].status === 'Failed' && r4.j.items[0].error.code === 'InvalidParameter.Image' && (bpE.deleted || []).length === d0, '규격 거절은 정리하지 않음(원래 오류 그대로)', r4.text);
  bpE.createFault = null;
  // 정리하려는데 목록을 못 읽으면 지우지 않는다
  bpE.cap = 99; seed('asset-old30', '000000000030.png', now - 30 * day); bpE.cap = 1;
  const origE = eE.FETCH;
  eE.FETCH = async (u, i) => (new URL(u).searchParams.get('Action') === 'ListAssets' && JSON.parse(i.body).Filter.Name === undefined
    ? new Response(JSON.stringify({ ResponseMetadata: { Error: { Code: 'InternalError', Message: 'x' } } })) : origE(u, i));
  const r5 = await reg(eE, tE, [{ key: 'ffffffffffff.png', type: 'Image', url: 'https://r2.example/f' }]);
  eE.FETCH = origE;
  ok(r5.j.items[0].status === 'Failed' && r5.j.items[0].error.code === 'asset_quota_full' && /목록을 읽지 못했/.test(r5.j.items[0].error.message) && bpE.assets.has('asset-old30'), '목록을 못 읽으면 지우지 않고 asset_quota_full', r5.text);
  // 지운 에셋의 잠금 자리 done 표도 지운다 — 남으면 다시 등록할 때 '방금 만든 것' 으로 지운 옛 id 를 돌려준다(11/24 시험 앱에서 찾음)
  bpE.cap = 0; bpE.createFault = null; bpE.assets.delete('asset-old30');
  const m1 = await reg(eE, tE, [{ key: 'abcabcabcabc.png', type: 'Image', url: 'https://r2.example/m1' }]);
  const m1id = m1.j.items[0].id;
  ok(eE.SD_TOKENS.m.get('ast:lock:2DT:abcabcabcabc.png')?.value === `done:${m1id}`, '만든 뒤 잠금 자리에 done 표', m1.text);
  const a1 = bpE.assets.get(m1id); a1.CreateTime = iso(now - 9 * day); a1.LastInferenceTime = iso(now - 9 * day);
  bpE.cap = [...bpE.assets.values()].filter((a) => a.ProjectName === '2DT').length;
  const m2 = await reg(eE, tE, [{ key: 'defdefdefdef.png', type: 'Image', url: 'https://r2.example/m2' }]);
  ok((m2.j.evicted || []).includes(m1id) && !eE.SD_TOKENS.m.has('ast:lock:2DT:abcabcabcabc.png'), '★ 지울 때 그 사진의 done 표도 지움', m2.text);
  bpE.cap = 0;
  const m3 = await reg(eE, tE, [{ key: 'abcabcabcabc.png', type: 'Image', url: 'https://r2.example/m1' }]);
  ok(m3.j.items[0].status === 'Processing' && m3.j.items[0].id !== m1id && bpE.assets.has(m3.j.items[0].id), '★ 지운 사진을 다시 등록 → 옛 id 가 아니라 새로 만듦', m3.text);
  ok(bpE.sigBad.length === 0 && (bpE.calls.DeleteAsset || 0) === (bpE.deleted || []).length, `DeleteAsset ${bpE.calls.DeleteAsset || 0}번 · 서명 모두 맞음`);
  const evList = (bpE.listBodies || []).filter((x) => x.action === 'ListAssets' && !x.Filter.Name);
  ok(evList.length > 0 && evList.every((x) => x.SortBy === 'CreateTime' && x.SortOrder === 'Asc'), '★ 정리 목록은 만든 순 오래된 것부터(기본 Desc 면 가장 새것 2,000개만 봤다, 12/1 고침)');
}

console.log('\n[15d] 어셋 — 보관함 미리 비우기(크론 · 26.12.01~)');
{
  const day = 86400e3, now = Date.now();
  const iso = (ms) => new Date(ms).toISOString().replace(/\.\d+Z$/, 'Z');
  const hex12 = (i) => i.toString(16).padStart(12, '0') + '.png';
  const tick = async (e) => {   // 크론 한 번 — Cloudflare 처럼 scheduled(event, env, ctx)
    const waits = [];
    const kv0 = e.SD_TOKENS.ops, bp0 = Object.values(e.__bp.calls).reduce((a, b) => a + b, 0), d0 = (e.__bp.deleted || []).length, g0 = (e.__bp.groupsDeleted || []).length;
    const t0 = Date.now();
    await worker.scheduled({ cron: '* * * * *', scheduledTime: Date.now() }, e, { waitUntil: (p) => waits.push(p) });
    await Promise.all(waits);
    const st = JSON.parse(e.SD_TOKENS.m.get('sweep:assets')?.value || 'null');
    return { st, ms: Date.now() - t0, kv: e.SD_TOKENS.ops - kv0, bp: Object.values(e.__bp.calls).reduce((a, b) => a + b, 0) - bp0,
      gone: (e.__bp.deleted || []).slice(d0), gGone: (e.__bp.groupsDeleted || []).slice(g0) };
  };
  const setState = (e, patch) => { const s = JSON.parse(e.SD_TOKENS.m.get('sweep:assets').value); e.SD_TOKENS.m.set('sweep:assets', { value: JSON.stringify({ ...s, ...patch }) }); };
  // 분당 1 · 여유 30분 → 시작선 1,000 · 목표 2,000 · 40분치 1,000. 간격(초당 몇 번)은 끈다(따로 한 번 잰다).
  const mkEnv = (extra = {}) => {
    const bpS = fakeBytePlus();
    bpS.projects.push('RND_Mimesis_1');
    const e = { ...assetEnv(bpS), ASSET_QPM: '1', ASSET_BUFFER_HOURS: '0.5', ASSET_SWEEP_PACE: '0', TEAM_PROJECTS: '{"Special":"AFX"}', ...extra };
    e.__bp = bpS;
    let n = 0;
    // 그룹은 기본으로 에셋마다 하나(12/1 실측: 에셋 353 · 그룹 354). gid 를 주면 그 그룹에 같이 넣는다.
    e.seed = (p, Name, created, last, gid) => {
      const Id = `asset-s${String(++n).padStart(5, '0')}`;
      const G = gid || `group-s${String(n).padStart(5, '0')}`;
      if (!bpS.groups.has(G)) bpS.groups.set(G, { Name: G, GroupType: 'AIGC', ProjectName: p, CreateTime: iso(created) });
      bpS.assets.set(Id, { Id, Name, Status: 'Active', GroupId: G, AssetType: 'Image', ProjectName: p, URL: 'https://x/' + Name, CreateTime: iso(created), ...(last ? { LastInferenceTime: iso(last) } : {}) });
      return Id;
    };
    e.emptyGroup = (p, created, type = 'AIGC') => {
      const G = `group-e${String(++n).padStart(5, '0')}`;
      bpS.groups.set(G, { Name: G, GroupType: type, ProjectName: p, CreateTime: iso(created) });
      return G;
    };
    return e;
  };
  const realNow = Date.now;
  let skew = 0;
  Date.now = () => realNow() + skew;   // 시계를 앞으로 돌리는 시험용(끝에서 되돌린다)
  // 이 앱의 프로젝트 2DT(TA · 앱이 찾아 둔 것) · AFX(Special · TEAM_PROJECTS) / 다른 팀 프로젝트 RND_Mimesis_1 — 12/1 부터 다 같이 정리
  const hex64 = (i) => i.toString(16).padStart(64, '0');
  const eS = mkEnv({ ASSET_CAP: '2400' });
  const tS = await enrollAs(eS, KEY_TA36, 'PC-S');
  await call(eS, 'GET', '/v1/assets/project', { token: tS });
  const eligible = [];
  for (let i = 0; i < 1000; i++) eligible.push({ id: eS.seed('2DT', hex12(i), now - 100 * day + i * 120e3), t: now - 100 * day + i * 120e3 });
  for (let i = 0; i < 100; i++) eligible.push({ id: eS.seed('AFX', hex12(3000 + i), now - 100 * day + i * 1200e3 + 60e3), t: now - 100 * day + i * 1200e3 + 60e3 });   // 2DT 사이사이
  const recent = Array.from({ length: 50 }, (_, i) => eS.seed('2DT', hex12(5000 + i), now - 200 * day, now - 3600e3));   // 더 옛날에 만들었지만 1시간 전에 씀
  const manual = Array.from({ length: 10 }, (_, i) => eS.seed('2DT', `hero_${i}`, now - 300 * day));                      // 콘솔에서 사람이 올린 것
  const fresh = Array.from({ length: 20 }, (_, i) => eS.seed('2DT', hex12(9000 + i), now - 3600e3));                     // 하루 안에 만든 것
  const mim = Array.from({ length: 300 }, (_, i) => eS.seed('RND_Mimesis_1', hex12(20000 + i), now - 400 * day + i * 60e3));   // 다른 팀 — 같은 꼴 이름
  const mimSha = Array.from({ length: 20 }, (_, i) => eS.seed('RND_Mimesis_1', hex64(30000 + i), now - 350 * day + i * 60e3));  // 다른 팀 — sha256 꼴(확장자 없음)
  const mimHand = Array.from({ length: 10 }, (_, i) => eS.seed('RND_Mimesis_1', `char_hero_${i}`, now - 450 * day));               // 다른 팀이 손으로 올린 것
  const mimRecent = Array.from({ length: 30 }, (_, i) => eS.seed('RND_Mimesis_1', hex12(40000 + i), now - 500 * day, now - 3600e3)); // 다른 팀 — 1시간 전에 씀
  mim.forEach((id, i) => eligible.push({ id, t: now - 400 * day + i * 60e3 }));
  mimSha.forEach((id, i) => eligible.push({ id, t: now - 350 * day + i * 60e3 }));
  manual.forEach((id) => eligible.push({ id, t: now - 300 * day }));     // 12/1~ 이름은 안 본다(해시 꼴이 아니어도 지운다)
  mimHand.forEach((id) => eligible.push({ id, t: now - 450 * day }));
  eS.__bp.face = { '2DT': 0 };
  eligible.sort((a, b) => a.t - b.t);
  const keep = new Set([...recent, ...fresh, ...mimRecent]);
  // 1,540개 / 한도 2,400 → 빈자리 860 < 시작선 1,000 → 2,000 이 될 때까지(1,140개) 지운다 — 한 번에 400개까지
  const r1 = await tick(eS);
  ok(r1.st.assets === 1540 && r1.st.sweeping === true && r1.gone.length === 400, '★ 계정 전체(다른 팀 포함 1,540)를 세고 빈자리 860 < 시작선 1,000 → 이번에 400개', JSON.stringify({ a: r1.st.assets, sw: r1.st.sweeping, g: r1.gone.length }));
  const want1 = new Set(eligible.slice(0, 400).map((x) => x.id));
  ok(r1.gone.every((id) => want1.has(id)), '★ 세 프로젝트를 섞어 만든 순 가장 오래된 400개(최근에 쓴 옛 것은 건너뜀)');
  ok([...mim, ...mimSha].every((id) => r1.gone.includes(id)), '★ 다른 팀 프로젝트도 지운다 — 우리 꼴 이름 · sha256 꼴 이름 모두(가장 오래돼서 첫 번에)');
  ok([...manual, ...mimHand].every((id) => r1.gone.includes(id)), '★ 해시 꼴이 아닌 이름(콘솔에서 손으로 올린 것 · 규칙을 안 지킨 것)도 오래 안 썼으면 지운다 — 어느 팀이든');
  ok(r1.kv <= 1000, `KV 는 실행 한 번에 1,000번 안(${r1.kv}번)`);
  const r2 = await tick(eS);
  const r3 = await tick(eS);
  const rMore = [];
  let rLast = r3;
  while (rLast.st.sweeping && rMore.length < 3) { rLast = await tick(eS); rMore.push(rLast); }
  const allGone = [...r1.gone, ...r2.gone, ...r3.gone, ...rMore.flatMap((x) => x.gone)];
  const rEnd = rMore.length ? rMore[rMore.length - 1] : r3;
  ok(r2.gone.length === 400 && allGone.length >= 1140 && allGone.length <= 1143 && rEnd.st.sweeping === false && rEnd.st.scan === undefined,
    '정리 중엔 셈을 기다리지 않고 다음 분에 이어서(읽던 자리부터) → 목표(빈자리 2,000)에 닿으면 멈추고 자리를 비움', `${r2.gone.length} · ${allGone.length} · ${rEnd.st.sweeping}`);
  ok(allGone.every((id) => !keep.has(id)), '★ 최근에 쓴 것 · 하루 안에 만든 것은 하나도 안 지움(어느 팀이든)');
  ok(eS.__bp.calls.DeleteAssetGroup === allGone.length && !eS.__bp.calls.DeleteAsset && eS.__bp.groups.size === 1540 - allGone.length && eS.__bp.sigBad.length === 0,
    `★ 에셋마다 그룹이 하나면 그룹째 지운다(DeleteAssetGroup ${eS.__bp.calls.DeleteAssetGroup}번 · DeleteAsset ${eS.__bp.calls.DeleteAsset || 0}번) — 그룹 자리도 같이 빈다 · 서명 모두 맞음`);
  ok(rEnd.st.gDeletedTotal === allGone.length, '상태에 지운 그룹 수', JSON.stringify({ g: rEnd.st.gDeletedTotal }));
  const r4 = await tick(eS);
  ok(r4.gone.length === 0 && r4.bp === 0 && r4.kv === 1, '할 일 없으면 KV 한 번 읽고 끝(BytePlus 0번)', JSON.stringify({ bp: r4.bp, kv: r4.kv }));
  ok(r1.st.next - r1.st.at === 5 * 60e3, '정리 중엔 5분 뒤 다시 셈');
  const ev = await call(eS, 'POST', '/v1/assets/evicted', { token: tS, body: { since: 0 } });
  const in2DT = allGone.filter((id) => id <= 'asset-s01000' || manual.includes(id));   // s00001~s01000 · 손 이름 10개가 2DT, s01001~s01100 이 AFX
  ok(ev.status === 200 && ev.j.items.length === in2DT.length && in2DT.length > 0, `앱이 '지워짐' 을 받는다(2DT 에서 지운 ${in2DT.length}개)`, ev.text.slice(0, 120));
  // '지워짐' 목록은 since 뒤만 읽는다 — 한 달 치가 1만 개를 넘어도 최근 것에 닿는다 · 한 번에 다 못 주면 until 을 당겨 다음에 이어 준다(12/1 검토)
  {
    const put = (at, id) => eS.SD_TOKENS.m.set(`ast:ev:2DT:${at}:${id}`, { value: '{}', metadata: { id, at } });
    for (let i = 0; i < 12000; i++) put(now - 2 * day + i, `asset-old${i}`);
    const late = Array.from({ length: 5 }, (_, i) => `asset-late${i}`);
    late.forEach((id, i) => put(now - 600e3 + i, id));
    eS.SD_TOKENS.m.set('ast:evv:2DT', { value: String(now) });
    const l1 = await call(eS, 'POST', '/v1/assets/evicted', { token: tS, body: { since: now - 3600e3 } });
    const l1ids = l1.j.items.map((x) => x.id);
    ok(l1.status === 200 && late.every((id) => l1ids.includes(id)) && !l1ids.some((id) => id.startsWith('asset-old')) && !l1.j.more, '★ 그 앞에 1만 2천 개가 쌓여 있어도 since 뒤 것(5개 + 방금 정리한 것)만 — 옛 것은 하나도 안 섞임', l1.text.slice(0, 160));
    const many = Array.from({ length: 25000 }, (_, i) => `asset-many${i}`);
    many.forEach((id, i) => put(now - 3000e3 + i * 100, id));
    const seen = new Set();
    let since = now - 3600e3, rounds = 0, more = false;
    for (; rounds < 5; rounds++) {
      const q = await call(eS, 'POST', '/v1/assets/evicted', { token: tS, body: { since } });
      q.j.items.forEach((x) => seen.add(x.id));
      if (rounds === 0) more = q.j.more === true;
      if (!q.j.more) break;
      since = q.j.until;
    }
    ok(more && rounds >= 1 && [...many, ...late].every((id) => seen.has(id)), `★ 한 번에 다 못 주면 until 을 당겨 다음 물음이 이어 받는다(${rounds + 1}번에 25,005개 모두)`, `${seen.size}`);
  }
  // 한 그룹에 여럿 — 고른 것이 그룹의 전부면 그룹째 한 번, 아니면(최근에 쓴 것이 같이 있으면) 에셋만
  const eSh = mkEnv({ ASSET_CAP: '2005' });   // 1,007개 → 빈자리 998 < 1,000
  for (let i = 0; i < 1003; i++) eSh.seed('2DT', hex12(100 + i), now - 40 * day, now - 600e3);
  const a1 = eSh.seed('2DT', hex12(1), now - 30 * day, 0, 'group-sh1'), a2 = eSh.seed('2DT', 'pose_ref', now - 30 * day, 0, 'group-sh1');
  const b1 = eSh.seed('2DT', hex12(3), now - 30 * day, 0, 'group-sh2'), b2 = eSh.seed('2DT', hex12(4), now - 30 * day, now - 600e3, 'group-sh2');
  const sh = await tick(eSh);
  const evKeys = [...eSh.SD_TOKENS.m.keys()].filter((k) => k.startsWith('ast:ev:2DT:'));
  ok(sh.gone.length === 3 && [a1, a2, b1].every((id) => sh.gone.includes(id)) && eSh.__bp.assets.has(b2)
    && eSh.__bp.calls.DeleteAssetGroup === 1 && eSh.__bp.calls.DeleteAsset === 1 && !eSh.__bp.groups.has('group-sh1') && eSh.__bp.groups.has('group-sh2') && evKeys.length === 3,
    '★ 한 그룹의 전부를 고르면 그룹째 한 번(두 개 같이) · 최근에 쓴 것과 같이 있는 그룹은 에셋만 지우고 그룹은 둔다 · 지운 기록 셋',
    JSON.stringify({ g: sh.gone.length, dg: eSh.__bp.calls.DeleteAssetGroup, da: eSh.__bp.calls.DeleteAsset, ev: evKeys.length }));
  // ② 에셋은 넉넉한데 빈 그룹이 쌓여 그룹 자리만 모자라면 — 오래된 빈 AIGC 그룹부터 지운다
  const eE = mkEnv({ ASSET_CAP: '2400' });
  const busyG = Array.from({ length: 300 }, (_, i) => eE.seed('2DT', hex12(i), now - 50 * day, now - 600e3));   // 안 빈 그룹 300(에셋 300, 10분 전에 씀)
  const oldEmpty = new Set(Array.from({ length: 1800 }, (_, i) => eE.emptyGroup('RND_Mimesis_1', now - 100 * day + i * 60e3)));
  const newEmpty = Array.from({ length: 20 }, () => eE.emptyGroup('RND_Mimesis_1', now - 1800e3));
  const faceEmpty = Array.from({ length: 5 }, () => eE.emptyGroup('RND_Mimesis_1', now - 100 * day, 'LivenessFace'));
  // 그룹 2,125 / 한도 2,400 → 그룹 빈자리 275 < 1,000 · 에셋 빈자리 2,100 → 그룹 빈자리 2,000 이 될 때까지(1,726개)
  const eRuns = [];
  for (let k = 0; k < 12; k++) { const x = await tick(eE); eRuns.push(x); if (!x.st.gSweeping) break; }
  const gDel = eE.__bp.groupsDeleted || [];
  ok(eRuns[0].st.gSweeping === true && eRuns.length >= 7 && eRuns.length <= 8 && gDel.length >= 1726 && gDel.length <= 1760 && eRuns.every((x) => (x.st.gLast ? x.st.gLast.gone : 0) <= 250),
    `★ 그룹만 모자라면 빈 그룹을 지운다 — ${eRuns.length}번에 ${gDel.length}개(한 번에 250개까지), 목표에 닿으면 멈춤`, JSON.stringify(eRuns.map((x) => x.st.gLast && x.st.gLast.gone)));
  ok(gDel.every((g) => oldEmpty.has(g)) && busyG.every((id) => eE.__bp.assets.has(id)) && newEmpty.every((g) => eE.__bp.groups.has(g)) && faceEmpty.every((g) => eE.__bp.groups.has(g))
    && !(eE.__bp.deleted || []).length && !eE.__bp.calls.DeleteAsset,
    '★ 빈 그룹만 — 에셋이 든 그룹 · 1시간 안에 만든 빈 그룹 · 실존 인물 그룹은 안 지우고, 에셋은 하나도 안 지움');
  const eIdle = await tick(eE);
  ok(eIdle.bp === 0 && eIdle.kv === 1 && eIdle.st.gScan === undefined && eIdle.st.gKeepStep === undefined, '그 뒤 크론은 KV 한 번 읽고 끝 · 자리 · 단계 비움');
  // 목록이 늦게 맞춰져 지운 그룹이 다시 보여도 — '이미 없음' 은 지운 수에 안 넣는다(빈자리를 부풀려 일찍 멈추지 않게)
  const eGh = mkEnv({ ASSET_CAP: '2400' });
  for (let i = 0; i < 300; i++) eGh.seed('2DT', hex12(i), now - 50 * day, now - 600e3);
  for (let i = 0; i < 600; i++) eGh.emptyGroup('RND_Mimesis_1', now - 100 * day + i * 60e3);
  for (let i = 0; i < 600; i++) eGh.emptyGroup('RND_Mimesis_1', now - 100 * day, 'LivenessFace');
  eGh.__bp.ghostGroups = true;
  // 그룹 1,500 → 빈자리 900. 지울 빈 그룹은 600뿐이라 첫 바퀴 뒤 다음 바퀴에서 지운 600개를 '이미 없음' 으로 다시 만난다
  const gh = [];
  for (let k = 0; k < 10; k++) { const x = await tick(eGh); gh.push(x); if (!x.st.gSweeping || x.st.gPauseUntil) break; }
  const uniq = new Set(eGh.__bp.groupsDeleted || []);
  ok(gh.every((x) => (x.st.gLast ? x.st.gLast.gone : 0) === new Set(x.gGone).size) && gh[gh.length - 1].st.gDeletedTotal === uniq.size && uniq.size === 600 && gh.length >= 5,
    `★ 다시 보인 지운 그룹(이미 없음)은 안 센다 — 센 수 ${gh[gh.length - 1].st.gDeletedTotal} = 실제로 지운 수 ${uniq.size}`, JSON.stringify(gh.map((x) => [x.st.gLast && x.st.gLast.gone, new Set(x.gGone).size])));
  // 에셋도 — 지운 에셋이 목록에 다시 보여 그룹째 지우기가 '이미 없음' 이면 지운 수에 안 넣는다(빈자리를 부풀려 일찍 멈추지 않게)
  const eGa = mkEnv({ ASSET_CAP: '2100' });
  for (let i = 0; i < 1000; i++) eGa.seed('2DT', hex12(i), now - 50 * day, now - 600e3);
  const gaOld = Array.from({ length: 300 }, (_, i) => eGa.seed('2DT', hex12(5000 + i), now - 40 * day + i * 60e3));
  eGa.__bp.ghostAssets = true;
  const ga = [];
  for (let k = 0; k < 6; k++) { const x = await tick(eGa); ga.push(x); if (x.st.pauseUntil || !x.st.sweeping) break; }
  const gaLast = ga[ga.length - 1];
  ok(gaLast.st.deletedTotal === 300 && new Set(eGa.__bp.deleted).size === 300 && gaOld.every((id) => !eGa.__bp.assets.has(id)) && gaLast.st.sweeping === true && ga.length >= 3,
    `★ 다시 보인 지운 에셋(이미 없음)은 안 센다 — 센 수 ${gaLast.st.deletedTotal} = 실제로 지운 수 300 · 그래서 목표에 닿은 척 멈추지 않음`, JSON.stringify(ga.map((x) => [x.gone.length, x.st.deletedSince, x.st.stuck])));
  // 빈 AIGC 그룹이 없어 한 바퀴 돌아도 못 지우면 — 보호 시간을 줄여 보고, 그래도 없으면 이유를 적고 1시간 쉰다
  const eE2 = mkEnv({ ASSET_CAP: '2400' });
  for (let i = 0; i < 300; i++) eE2.seed('2DT', hex12(i), now - 50 * day, now - 600e3);
  for (let i = 0; i < 1900; i++) eE2.emptyGroup('RND_Mimesis_1', now - 100 * day, 'LivenessFace');
  const young2 = Array.from({ length: 20 }, () => eE2.emptyGroup('RND_Mimesis_1', now - 1800e3));   // 빈 AIGC 그룹이지만 30분 전에 만든 것(이제 막 등록하는 중일 수 있다)
  const e2 = [];
  for (let k = 0; k < 5; k++) { const x = await tick(eE2); e2.push(x); if (x.st.gPauseUntil) break; }
  const e2Last = e2[e2.length - 1];
  const e2Idle = await tick(eE2);
  ok(!(eE2.__bp.groupsDeleted || []).length && young2.every((g) => eE2.__bp.groups.has(g)) && /6시간으로 줄임/.test(e2[0].st.gStuck || '') && e2.length === 3
    && /빈 그룹\(1시간 넘은 것\)이 없음/.test(e2Last.st.gStuck || '') && e2Last.st.gPauseUntil > Date.now() && e2Idle.bp === 0,
    '★ 1시간 안에 만든 빈 그룹은 안 지움 · 한 바퀴에 못 지우면 24 → 6 → 1시간으로 줄여 보고, 그래도 없으면 이유를 적고 쉰다(그동안 BytePlus 0번)',
    JSON.stringify({ n: e2.length, s: e2.map((x) => x.st.gStuck), b: e2Idle.bp }));
  // 하루 안에 만든 빈 그룹만 쌓였으면 — 보호 시간을 줄여 3시간 된 빈 그룹을 지운다(12/1 검토: 줄이기가 ①에만 있었다)
  const eE3 = mkEnv({ ASSET_CAP: '2400' });
  const busy3 = Array.from({ length: 300 }, (_, i) => eE3.seed('2DT', hex12(i), now - 50 * day, now - 600e3));
  const empty3h = new Set(Array.from({ length: 1800 }, (_, i) => eE3.emptyGroup('RND_Mimesis_1', now - 3 * 3600e3 + i)));
  const e3 = [];
  for (let k = 0; k < 14; k++) { const x = await tick(eE3); e3.push(x); if (!x.st.gSweeping) break; }
  const g3 = eE3.__bp.groupsDeleted || [];
  ok(e3[0].gGone.length === 0 && e3[1].gGone.length === 0 && e3[2].gGone.length > 0 && g3.length >= 1700 && g3.every((g) => empty3h.has(g)) && busy3.every((id) => eE3.__bp.assets.has(id))
    && !e3[e3.length - 1].st.gSweeping && e3[e3.length - 1].st.gKeepStep === undefined,
    '★ 빈 그룹도 24 → 6 → 1시간으로 줄여 3시간 된 빈 그룹을 지운다 · 에셋 든 그룹은 그대로 · 끝나면 24시간으로', JSON.stringify(e3.map((x) => x.gGone.length)));
  // ③ 에셋은 넉넉한데 그룹 빈자리가 40분치 밑이고 빈 그룹이 다 어리면 — 오래 안 쓴 에셋을 그룹째 지워 그룹 자리를 낸다(그룹이 안 비는 지우기는 안 함)
  const eU = mkEnv({ ASSET_CAP: '3000' });
  const oldU = Array.from({ length: 1500 }, (_, i) => eU.seed('2DT', hex12(i), now - 40 * day + i * 60e3));
  const sharedOld = eU.seed('2DT', hex12(9000), now - 60 * day, 0, 'group-shU'), sharedNew = eU.seed('2DT', hex12(9001), now - 60 * day, now - 600e3, 'group-shU');
  const youngU = Array.from({ length: 698 }, () => eU.emptyGroup('RND_Mimesis_1', now - 1800e3));
  // 에셋 1,502 → 빈자리 1,498 ≥ 1,000 / 그룹 1,501 + 698 = 2,199 → 빈자리 801 < 40분치 1,000
  const u1 = await tick(eU), u2 = await tick(eU);
  ok(u1.gone.length === 399 && u1.gone.every((id) => oldU.includes(id)) && u1.st.last.mode === 'groups' && !eU.__bp.calls.DeleteAsset && eU.__bp.assets.has(sharedOld) && eU.__bp.assets.has(sharedNew)
    && youngU.every((g) => eU.__bp.groups.has(g)) && u2.gone.length === 0 && !u2.st.sweeping,
    '★ 그룹만 급하면 오래 안 쓴 에셋을 그룹째 지워(이번에 고른 400개 중 399개) 그룹 자리를 낸다(에셋만 지우기는 안 함 · 같이 쓰는 그룹은 둠 · 어린 빈 그룹은 그대로) · 40분치를 넘기면 멈춤',
    JSON.stringify({ g1: u1.gone.length, mode: u1.st.last && u1.st.last.mode, da: eU.__bp.calls.DeleteAsset || 0, g2: u2.gone.length }));
  // 여유가 있으면 세기만 · 다음 셈은 스스로(빈자리 ÷ 분당 한도, 5분~1시간)
  const eI = mkEnv({ ASSET_CAP: '1000000' });
  for (let i = 0; i < 30; i++) eI.seed('2DT', hex12(i), now - 50 * day);
  const i1 = await tick(eI);
  ok(i1.gone.length === 0 && i1.st.assets === 30 && i1.st.next - i1.st.at === 60 * 60e3 && !i1.st.sweeping, '여유 많으면 세기만, 다음 셈은 1시간 뒤', JSON.stringify({ n: i1.st.next - i1.st.at }));
  const i2 = await tick(eI);
  ok(i2.bp === 0 && i2.kv === 1, '그 사이 크론은 KV 한 번 읽고 끝');
  // 실제로 들어온 속도가 ASSET_QPM 보다 빠르면(등급을 올리고 변수를 안 바꿈) 그 속도로 어림하고 알린다
  for (let i = 0; i < 3000; i++) eI.seed('2DT', hex12(100000 + i), now - 50 * day);
  skew += 61 * 60e3;
  const i3 = await tick(eI);
  const iStat = (await call(eI, 'GET', '/admin/status', { token: eI.ADMIN_KEY })).j.assets.sweep;
  ok(i3.st.obsQpm >= 45 && i3.st.obsQpm <= 55 && /ASSET_QPM\(1\)보다 빠름/.test(i3.st.warn || '') && iStat.rate === i3.st.obsQpm,
    '★ 두 셈 사이 실제로 들어온 속도(분당 약 49)가 ASSET_QPM 보다 빠르면 그 속도로 어림 · 관리 화면에 알림', JSON.stringify({ obs: i3.st.obsQpm, warn: i3.st.warn }));
  skew = 0;
  // 지울 것이 모자라면 — 있는 만큼 지우고, 한 바퀴에 못 지우면 보호 시간을 줄여 보고, 그래도 없으면 '없음' 을 적고 10분 쉰다
  const eF = mkEnv({ ASSET_CAP: '2100' });   // 1,103개 → 빈자리 997 < 1,000 (목표 2,000 < 한도 2,100)
  const few = [0, 1, 2].map((i) => eF.seed('2DT', hex12(i), now - 30 * day));
  for (let i = 0; i < 1100; i++) eF.seed('2DT', hex12(100 + i), now - 40 * day, now - 600e3);   // 옛날에 만들었지만 10분 전에 씀
  const tF = await enrollAs(eF, KEY_TA36, 'PC-F'); await call(eF, 'GET', '/v1/assets/project', { token: tF });
  const f1 = await tick(eF), f2 = await tick(eF), f3 = await tick(eF), f4 = await tick(eF), f5 = await tick(eF);
  ok(f1.gone.length === 3 && few.every((id) => f1.gone.includes(id)) && f2.gone.length === 0 && /6시간으로 줄임/.test(f2.st.stuck || '') && !f2.st.pauseUntil
    && f3.gone.length === 0 && /1시간으로 줄임/.test(f3.st.stuck || '') && f4.gone.length === 0 && /1시간 넘게 안 쓴 것\)이 없음/.test(f4.st.stuck || '') && f4.st.pauseUntil > Date.now() && f5.bp === 0,
    '지울 게 다 떨어지면 보호 시간을 24 → 6 → 1시간으로 줄여 보고, 그래도 없으면(10분 전에 쓴 것뿐) 이유를 적고 10분 쉰다(그동안 BytePlus 0번)',
    JSON.stringify({ g1: f1.gone.length, s2: f2.st.stuck, s3: f3.st.stuck, s4: f4.st.stuck, b5: f5.bp }));
  // 24시간 안에 쓴 것만으로 차면 — 보호 시간을 줄여 지운다(1시간 안에 쓴 것은 그래도 안 지움) · 정리가 끝나면 24시간으로 돌아간다
  const eK = mkEnv({ ASSET_CAP: '2100' });
  const used3h = Array.from({ length: 1098 }, (_, i) => eK.seed('2DT', hex12(i), now - 40 * day + i * 60e3, now - 3 * 3600e3));
  const used10m = Array.from({ length: 5 }, (_, i) => eK.seed('2DT', hex12(5000 + i), now - 50 * day, now - 600e3));
  const k1 = await tick(eK), k2 = await tick(eK), k3 = await tick(eK);
  const kRest = []; for (let i = 0; i < 4; i++) { const x = await tick(eK); kRest.push(x); if (!x.st.sweeping) break; }
  const kGone = [k3, ...kRest].flatMap((x) => x.gone);
  const kLast = kRest[kRest.length - 1] || k3;
  ok(k1.gone.length === 0 && k2.gone.length === 0 && k3.gone.length === 400 && kGone.every((id) => used3h.includes(id)) && used10m.every((id) => eK.__bp.assets.has(id))
    && !kLast.st.sweeping && kLast.st.keepStep === undefined,
    '★ 24시간 안에 쓴 것만으로 차면 보호 시간을 6 → 1시간으로 줄여 지운다(3시간 전에 쓴 것) · 1시간 안에 쓴 것은 안 지움 · 끝나면 24시간으로 돌아감',
    JSON.stringify({ k: [k1, k2, k3].map((x) => x.gone.length), rest: kRest.map((x) => x.gone.length), step: kLast.st.keepStep }));
  // 셈이 고르기 시간을 먹어도 '못 찾음' 으로 보지 않는다(12/1 검토: 고르기 시간을 셈 시작부터 재서 괜히 보호 시간을 줄였다)
  const eT1 = mkEnv({ ASSET_CAP: '2100' });
  const oldT1 = Array.from({ length: 1103 }, (_, i) => eT1.seed('2DT', hex12(i), now - 40 * day + i * 60e3));
  const fT1 = eT1.FETCH;
  eT1.FETCH = async (u, i) => { const b = JSON.parse(i.body || '{}'); if (new URL(u).searchParams.get('Action') === 'ListAssetGroups' && b.PageNumber && b.Filter.GroupType === 'LivenessFace') skew += 4000; return fT1(u, i); };
  const t1r = await tick(eT1);
  skew = 0; eT1.FETCH = fT1;
  ok(t1r.gone.length > 0 && t1r.gone.every((id) => oldT1.includes(id)) && t1r.st.keepStep === undefined && !t1r.st.stuck,
    '★ 셈이 24초 걸려도 그 뒤 15초 동안 골라 지운다 · 보호 시간을 줄이지 않는다', JSON.stringify({ g: t1r.gone.length, step: t1r.st.keepStep, stuck: t1r.st.stuck }));
  // 앞쪽에 '옛날에 만들었지만 요즘 쓰는 것' 이 많아도 — 읽던 자리에서 이어 읽어 뒤의 지울 것에 닿는다(보호 시간은 안 줄인다)
  const eR = mkEnv({ ASSET_CAP: '7299' });
  for (let i = 0; i < 6000; i++) eR.seed('2DT', hex12(i), now - 100 * day + i * 1000, now - 600e3, `group-hot${Math.floor(i / 100)}`);
  const behind = Array.from({ length: 300 }, (_, i) => eR.seed('2DT', hex12(10000 + i), now - 50 * day + i * 1000));
  const fR = eR.FETCH;
  eR.FETCH = async (u, i) => { const b = JSON.parse(i.body || '{}'); if (new URL(u).searchParams.get('Action') === 'ListAssets' && b.SortBy) skew += 1000; return fR(u, i); };
  const rr = [];
  for (let k = 0; k < 7; k++) { const x = await tick(eR); rr.push(x); if (x.gone.length) break; }
  skew = 0; eR.FETCH = fR;
  const rGone = rr.flatMap((x) => x.gone);
  ok(rGone.length === 300 && rGone.every((id) => behind.includes(id)) && rr.length >= 4 && rr.every((x) => x.st.keepStep === undefined),
    `★ 앞쪽 6,000개(10분 전에 씀)를 실행마다 이어 읽어 ${rr.length}번째에 뒤의 300개를 지운다 · 보호 시간은 그대로 24시간`, JSON.stringify(rr.map((x) => [x.gone.length, x.st.scan && x.st.scan['2DT']])));
  // 만든 때를 못 읽는 것 · 종류 칸이 실존 인물인 것은 안 지운다(목록 거르기가 빠져도)
  const eB = mkEnv({ ASSET_CAP: '2005' });
  for (let i = 0; i < 1003; i++) eB.seed('2DT', hex12(100 + i), now - 40 * day, now - 600e3);
  const badT = [eB.seed('2DT', hex12(1), now - 300 * day), eB.seed('2DT', hex12(2), now - 300 * day)];
  eB.__bp.assets.get(badT[0]).CreateTime = 'not-a-time';
  eB.__bp.assets.get(badT[1]).CreateTime = '';
  const okB = eB.seed('2DT', hex12(3), now - 30 * day);
  const badG = eB.emptyGroup('2DT', now - 300 * day); eB.__bp.groups.get(badG).CreateTime = 'garbage';
  const lateEmpty = eB.emptyGroup('2DT', now - 35 * day);   // 목록 뒤쪽(21쪽째)의 오래된 빈 그룹 — 앞의 '못 읽는 때' 그룹을 '어린 것' 으로 보고 훑기를 끝내면 못 닿는다
  const fB = eB.FETCH;
  const touched = [];
  eB.FETCH = async (u, i) => {
    const a = new URL(u).searchParams.get('Action'), b = JSON.parse(i.body || '{}');
    if (a === 'DeleteAsset' || a === 'DeleteAssetGroup') touched.push(b.Id);
    const r = await fB(u, i);
    if (a === 'ListAssets' && b.SortBy && !b.NextToken) {   // 서버 거르기가 빠진 날 — 실존 인물 항목이 섞여 온다
      const j = await r.json();
      j.Result.Items.unshift({ Id: 'face-x', Name: 'f', GroupType: 'LivenessFace', GroupId: 'face-g', CreateTime: iso(now - 900 * day), ProjectName: '2DT' });
      return new Response(JSON.stringify(j));
    }
    return r;
  };
  for (let k = 0; k < 4; k++) await tick(eB);
  ok(badT.every((id) => eB.__bp.assets.has(id)) && !eB.__bp.assets.has(okB) && eB.__bp.groups.has(badG) && !eB.__bp.groups.has(lateEmpty) && !touched.includes('face-x') && !touched.includes('face-g'),
    '★ 만든 때를 못 읽는 에셋 · 빈 그룹은 안 지움(방금 만든 것일 수 있다) — 건너뛰기만 하고 뒤쪽 빈 그룹까지 훑음 · 종류가 실존 인물인 항목은 거르기가 빠져도 안 지움', JSON.stringify({ touched: touched.slice(0, 5), late: eB.__bp.groups.has(lateEmpty) }));
  // 호출 하나가 멈춰도 10초(여기선 0.3초)에서 끊고 나머지를 지운다 — 다음 크론과 겹치지 않게
  const eH = mkEnv({ ASSET_CAP: '2100', ASSET_SWEEP_CALL_MS: '300' });
  for (let i = 0; i < 1103; i++) eH.seed('2DT', hex12(i), now - 40 * day + i * 60e3);
  const fH = eH.FETCH;
  let hung = false;
  eH.FETCH = (u, i) => {
    if (!hung && new URL(u).searchParams.get('Action') === 'DeleteAssetGroup') {
      hung = true;
      return new Promise((res, rej) => { const t = setTimeout(() => res(fH(u, i)), 5000); i.signal?.addEventListener('abort', () => { clearTimeout(t); rej(new Error('timed out')); }); });
    }
    return fH(u, i);
  };
  const hr = await tick(eH);
  ok(hung && hr.ms < 3000 && hr.gone.length >= 399 && (hr.st.last.failed || []).some((f) => f.code === 'network'),
    '★ 응답이 멈춘 호출은 끊고(network) 나머지 399개를 지운다', JSON.stringify({ ms: hr.ms, g: hr.gone.length, f: hr.st.last.failed }));
  // 셈을 못 하면 아무것도 안 지운다
  const eC = mkEnv({ ASSET_CAP: '100' });
  eC.seed('2DT', hex12(1), now - 30 * day);
  eC.__bp.countFault = (action, b) => action === 'ListAssets' && b.Filter.GroupType === 'AIGC' && b.ProjectName === 'Special';
  const c1 = await tick(eC);
  ok(c1.gone.length === 0 && c1.st.error && c1.st.error.project === 'Special' && c1.st.next - c1.st.error.at === 5 * 60e3, '처음 보는 프로젝트를 못 세면 안 지우고 5분 뒤 다시', JSON.stringify(c1.st.error));
  // 한 번 센 프로젝트를 못 읽으면 지난 값으로 · 처음 보는 프로젝트를 1시간 넘게 못 읽으면 0 으로 치고 넘어간다(그 하나 때문에 정리가 영영 멈추지 않게)
  const eP = mkEnv({ ASSET_CAP: '1000000' });
  for (let i = 0; i < 30; i++) eP.seed('AFX', hex12(i), now - 50 * day);
  for (let i = 0; i < 20; i++) eP.seed('2DT', hex12(100 + i), now - 50 * day);
  const p1 = await tick(eP);
  eP.__bp.countFault = (action, b) => action === 'ListAssets' && b.Filter.GroupType === 'AIGC' && (b.ProjectName === 'AFX' || b.ProjectName === 'NEWP');
  const p2 = (await call(eP, 'POST', '/admin/assets/sweep', { token: eP.ADMIN_KEY })).j.sweep.state;
  eP.__bp.projects.push('NEWP');
  const p3 = (await call(eP, 'POST', '/admin/assets/sweep', { token: eP.ADMIN_KEY })).j.sweep.state;
  setState(eP, { countFail: { ...p3.countFail, NEWP: Date.now() - 2 * 3600e3 } });
  const p4 = (await call(eP, 'POST', '/admin/assets/sweep', { token: eP.ADMIN_KEY })).j.sweep.state;
  ok(p1.st.assets === 50 && !p2.error && JSON.stringify(p2.byProject.AFX) === JSON.stringify(p1.st.byProject.AFX) && p2.partial.includes('AFX') && p2.assets === 50
    && p3.error && p3.error.project === 'NEWP' && p3.countFail.NEWP > 0 && !p4.error && p4.partial.includes('NEWP') && p4.assets === 50,
    '★ 센 적 있는 프로젝트를 못 읽으면 지난 값(partial) · 처음 보는 프로젝트는 1시간까지 기다렸다 0 으로 치고 넘어감',
    JSON.stringify({ p2: [p2.error, p2.partial], p3: p3.error && p3.error.project, p4: [p4.error, p4.partial] }));
  // 30분 넘게 못 셌으면 지우지 않는다(어림은 최대 속도로 들어온다고 보니 오래 두면 끝없이 지운다)
  const eL = mkEnv({ ASSET_CAP: '2100' });
  for (let i = 0; i < 1103; i++) eL.seed('2DT', hex12(i), now - 40 * day + i * 60e3);
  eL.__bp.countFault = (action, b) => action === 'ListAssets' && b.Filter.GroupType === 'AIGC' && b.ProjectName === 'RND_Mimesis_1';
  const l0 = await tick(eL);   // 처음 셈부터 실패 → 안 지움
  eL.__bp.countFault = null;
  const l1 = await tick(eL);   // 셈 성공 → 정리
  setState(eL, { at: Date.now() - 31 * 60e3, next: Date.now() + 3600e3, sweeping: true });
  const l2 = await tick(eL);   // 마지막 셈이 31분 전 — 안 지운다
  ok(l0.st.error && l0.gone.length === 0 && l1.gone.length > 0 && l2.bp === 0 && l2.gone.length === 0,
    '★ 셈이 실패하면 · 마지막 셈이 30분 넘게 낡았으면 안 지운다', JSON.stringify({ l0: l0.gone.length, l1: l1.gone.length, l2: [l2.bp, l2.gone.length] }));
  // 예외가 나도 상태에 crash 로 남기고 5분 안에 다시 센다(조용히 멈추지 않게)
  const eX = mkEnv({ ASSET_CAP: '2100' });
  eX.seed('2DT', hex12(1), now - 30 * day);
  await tick(eX);
  Object.defineProperty(eX, 'ASSET_KEEP_HOURS', { get() { throw new Error('boom'); }, configurable: true });
  const x1 = await tick(eX);
  ok(x1.st.crash && /boom/.test(x1.st.crash.message) && x1.st.next <= Date.now() + 5 * 60e3, '예외 → 상태에 crash · 5분 안에 다시', JSON.stringify(x1.st.crash));
  // 실존 인물 · 그룹도 센다 / 실존 인물 개수를 못 읽어도 막지 않는다(partial)
  const eG = mkEnv({ ASSET_CAP: '1000000' });
  eG.__bp.face = { '2DT': 7 };
  eG.__bp.groups.set('group-x1', { Name: 'a', GroupType: 'AIGC', ProjectName: '6T' });
  eG.__bp.groups.set('group-x2', { Name: 'b', GroupType: 'LivenessFace', ProjectName: '6T' });
  eG.__bp.countFault = (action, b) => action === 'ListAssetGroups' && b.Filter.GroupType === 'LivenessFace' && b.ProjectName === 'AFX';
  const g1 = await tick(eG);
  ok(g1.st.assets === 7 && g1.st.groups === 2 && JSON.stringify(g1.st.byProject['2DT']) === '[0,7,0]' && JSON.stringify(g1.st.partial) === '["AFX"]', '실존 인물 에셋 · 그룹(두 종류) 도 셈, 못 읽은 곳은 partial', JSON.stringify(g1.st));
  // 끄는 스위치 · 한도가 목표 빈자리보다 작으면 안 지움
  const eO = mkEnv({ ASSET_CAP: '1050', ASSET_SWEEP: '0' });
  eO.seed('2DT', hex12(1), now - 30 * day);
  const o1 = await tick(eO);
  ok(o1.bp === 0 && o1.kv === 0 && o1.st === null, 'ASSET_SWEEP=0 이면 아무것도 안 함');
  const eT = mkEnv({ ASSET_CAP: '1500', ASSET_QPM: '120' });   // 시작선 4,000 · 목표 8,000 > 한도 1,500
  const tT = await enrollAs(eT, KEY_TA36, 'PC-T'); await call(eT, 'GET', '/v1/assets/project', { token: tT });
  for (let i = 0; i < 10; i++) eT.seed('2DT', hex12(i), now - 30 * day);
  const t1 = await tick(eT);
  ok(t1.gone.length === 0 && /정리하지 않음/.test(t1.st.note || ''), '한도가 목표 빈자리보다 작으면(무료 등급으로 떨어졌을 때 등) 다 지우지 않는다', t1.st.note);
  // 초당 부르는 수를 지킨다(BytePlus 한도는 계정 전체 — 앱 실시간 등록 몫을 남긴다)
  const eQ = mkEnv({ ASSET_CAP: '1000000', ASSET_SWEEP_PACE: undefined });
  eQ.seed('2DT', hex12(1), now - 30 * day);
  const q1 = await tick(eQ);
  ok(q1.ms >= 2500 && q1.st.assets === 1, `★ 셈 24번(ListAssets 12 · ListAssetGroups 12)을 초당 5 · 4번 안으로 — ${q1.ms}ms`);
  // 관리 화면 — 지금 세기(관리자 키) · 상태 보기
  const noKey = await call(eS, 'POST', '/admin/assets/sweep', {});
  const withKey = await call(eS, 'POST', '/admin/assets/sweep', { token: eS.ADMIN_KEY });
  const stS = await call(eS, 'GET', '/admin/status', { token: eS.ADMIN_KEY });
  ok(noKey.status === 401 && withKey.status === 200 && withKey.j.sweep.cap === 2400 && withKey.j.sweep.start === 1000 && withKey.j.sweep.target === 2000
    && stS.j.assets.sweep.state.assets === withKey.j.sweep.state.assets, '관리 화면: 지금 세기(키 필요) · 한도 · 시작선 · 목표 · 상태', JSON.stringify(withKey.j.sweep).slice(0, 160));
  const dflt = { ASSET_QPM: undefined, ASSET_CAP: undefined, ASSET_BUFFER_HOURS: undefined };
  const adv = (await call(mkEnv(dflt), 'GET', '/admin/status', { token: eS.ADMIN_KEY })).j.assets.sweep;
  const pre = (await call(mkEnv({ ...dflt, ASSET_QPM: '300', ASSET_CAP: '5000000' }), 'GET', '/admin/status', { token: eS.ADMIN_KEY })).j.assets.sweep;
  ok(adv.cap === 1000000 && adv.qpm === 120 && adv.start === 173000 && adv.target === 346000 && adv.urgent === 5000 && pre.start === 432000 && pre.target === 864000 && pre.urgent === 12000 && adv.keepHours === 24 && adv.bufferHours === 24,
    '시작선은 분당 한도 × 하루 — 기본(Advanced) 100만 · 120 → 173,000(17%) · 목표 346,000 / Premium 300 → 432,000 · 864,000', JSON.stringify({ adv, pre }));
  ok([withKey.text, stS.text].every((t) => !t.includes(AK) && !t.includes(SK)), '상태에 AK/SK 없음');
  Date.now = realNow;
}

console.log('\n[16] 어셋 — 팀 키를 재발급하면 프로젝트를 다시 찾는다');
{
  const lp = bp.calls.ListProjects;
  bp.keys['2DT'].push({ Id: 'ak9', Key: mask(KEY_TA_NEW), Status: 'Active' });
  ae.BP_KEY_TA = KEY_TA_NEW;
  const r = await call(ae, 'GET', '/v1/assets/project', { token: tTA });
  ok(r.j.project === '2DT' && bp.calls.ListProjects === lp + 1, '키 지문이 달라 다시 찾음');
  ok(JSON.parse(ae.SD_TOKENS.m.get('ast:proj:TA').value).fp === sha(KEY_TA_NEW).slice(0, 16), '새 지문으로 기록');
  const again = await reg(ae, tTA, [img('md5aaa.png')]);
  ok(again.j.items[0].id === firstId, '같은 프로젝트면 예전 어셋 기록 그대로');
  // 새 키가 다른 프로젝트로 옮겨 갔으면 그 프로젝트로
  bp.keys['2DT'] = bp.keys['2DT'].filter((x) => x.Id !== 'ak9');
  bp.keys['6T'].push({ Id: 'ak10', Key: mask(KEY_TA_NEW), Status: 'Active' });
  ae.SD_TOKENS.m.delete('ast:proj:TA');
  const moved = await call(ae, 'GET', '/v1/assets/project', { token: tTA });
  ok(moved.j.project === '6T', '키가 든 프로젝트가 바뀌면 따라감');
}

console.log('\n[17] 어셋 — 값은 어디에도 안 나간다 · KV 는 작게');
{
  const s = await call(ae, 'GET', '/admin/status', { token: ae.ADMIN_KEY });
  ok(s.status === 200 && s.j.assets.configured === true && s.j.assets.projects.TA === '6T' && s.j.assets.projects.T6 === null, '관리 화면 assets — 키 있음 · 팀별 프로젝트(모르면 null)', JSON.stringify(s.j.assets));
  const sOver = await call({ ...ae, TEAM_PROJECTS: '{"Special":"Special"}' }, 'GET', '/admin/status', { token: ae.ADMIN_KEY });
  ok(sOver.j.assets.projects.Special === 'Special', 'TEAM_PROJECTS 도 관리 화면에');
  ae.BP_KEY_TA = KEY_TA36;   // 재발급 전 키로 되돌리면 KV 의 지문(새 키)과 안 맞음 → 모름
  const sOld = await call(ae, 'GET', '/admin/status', { token: ae.ADMIN_KEY });
  ok(sOld.j.assets.projects.TA === null, '지문이 지금 키와 다르면 null(다음 요청 때 다시 찾음)');
  const nc = await call({ ...ae, BP_ASSET_AK: undefined }, 'GET', '/admin/status', { token: ae.ADMIN_KEY });
  ok(nc.j.assets.configured === false, '키 없으면 configured false');
  const cfg = await call({ ...ae, PC_SEEDANCE_LEAK: SK, PC_SEEDANCE_LEAK2: AK }, 'POST', '/v1/config', { token: tTA });
  ok(cfg.status === 200 && !cfg.text.includes(AK) && !cfg.text.includes(SK) && !Object.keys(cfg.j.env).some((k) => /ASSET/.test(k)), '묶음(bundleFor)에 BP_ASSET_* 없음 — PC_* 로 잘못 넣어도');
  const page = await call(ae, 'GET', '/admin');
  const h = await call(ae, 'GET', '/health');
  // 묶음은 원래 자기 팀 키 · R2 를 싣는다 — 거기선 AK/SK 만 본다(위). 관리 · health 는 값이 하나도 없어야 한다.
  const all = [s.text, sOver.text, sOld.text, nc.text, page.text, h.text].join('\n');
  const leaked = SECRET_VALUES(ae).filter((v) => all.includes(v));
  ok(leaked.length === 0 && !all.includes(AK) && !all.includes(SK), '관리 · health 응답에 AK/SK · 팀 키 값 없음', leaked.join(','));
  const big = [...ae.SD_TOKENS.m.entries()].filter(([k]) => k.startsWith('ast:'));
  ok(big.length > 0 && big.every(([, v]) => v.value.length < 200), `어셋 KV 값은 모두 200자 미만(${big.length}개)`, String(Math.max(...big.map(([, v]) => v.value.length))));
  ok(big.every(([, v]) => !SECRET_VALUES(ae).some((x) => v.value.includes(x)) && !v.value.includes(AK) && !v.value.includes(SK)), '어셋 KV 에 키 값 없음');
  ok(RESP.every((t) => !t.includes(AK) && !t.includes(SK)), `이 시험의 응답 ${RESP.length}개 어디에도 AK/SK 없음(어셋 응답 · 오류문 포함)`);
  ok(bp.sigBad.length === 0, `가짜 BytePlus 가 받은 요청 ${Object.values(bp.calls).reduce((a, b) => a + b, 0)}건 모두 서명 맞음`, bp.sigBad.join(','));
}

console.log(`\n${fail ? '실패 ' + fail + ' / ' : ''}통과 ${pass}`);
process.exit(fail ? 1 : 0);
