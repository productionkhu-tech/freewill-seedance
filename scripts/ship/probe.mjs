// 무과금 프로브 — 새 BytePlus 모델이 우리 계정에 열렸나 · 표에 적은 해상도 · 초안이 맞나(HANDOFF §5-13).
// 요청마다 일부러 틀린 비율(99:1 — 11/17 2.5 4K 프로브와 같은 핀)을 보내 늘 동기 400 으로 끝나게 한다 — 작업이 만들어지지 않으니 과금이 없다
// BytePlus 는 모델 → 길이 → 해상도 → 비율 순서로 본다(12/17 2.5 Flash 실측). 그래서 모델이 열렸나는 길이 99초 핀까지 둘로,
// 해상도 · 초안은 길이를 정상값으로 두고 비율 핀 하나로 본다(길이 핀이 있으면 해상도 오류가 가려진다).
// (BytePlus 는 만들기 전에 값을 본다 · 생성 직후 취소는 무료가 아니므로 '만들고 지우기'는 쓰지 않는다).
// 오류 글이 어느 칸을 탓하는지로 앞 칸(모델 · 해상도 · 초안)이 통과했는지 본다. 모델이 안 열렸으면(ModelNotOpen · NotFound) 실패로 끝난다.
// 사용: node scripts/ship/probe.mjs [--key-file <파일>] [--project <프로젝트 코드 이름>]
//   키를 찾는 순서: 환경 변수 SEEDANCE_API_KEY → --key-file 의 첫 키 모양 낱말 → 없으면 이 PC 에 켜 둔 회사 앱(127.0.0.1:3000)의
//   /api/byteplus/tasks 를 거친다(11/17 2.5 4K 프로브와 같은 길 — 앱이 게이트웨이에서 받은 팀 키로 보내고, 키는 앱 밖으로 안 나온다).
//   앱 길은 프로젝트 코드가 있어야 앱이 보낸다 — --project 가 없으면 시트에서 '진행' 인 첫 코드를 쓴다(작업이 안 만들어지니 어느 코드에도 과금 없음).
//   어떤 모델을 볼지는 scripts/ship/next.json 의 probe 칸. 없으면 할 일 없음(0으로 끝).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const opt = (n) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : undefined; };
const next = JSON.parse(fs.readFileSync(path.join(HERE, 'next.json'), 'utf8'));
const P = next.probe;
if (!P || !Array.isArray(P.models) || !P.models.length) { console.log('next.json 에 probe 가 없음 — 볼 것 없음'); process.exit(0); }

const keyFrom = () => {
  if (process.env.SEEDANCE_API_KEY && process.env.SEEDANCE_API_KEY.trim() !== 'managed-by-gateway') return process.env.SEEDANCE_API_KEY.trim();
  const f = opt('--key-file');
  if (f && fs.existsSync(f)) {
    const words = fs.readFileSync(f, 'utf8').split(/[\s=:"']+/).filter((w) => /^[A-Za-z0-9_\-]{24,128}$/.test(w));
    if (words[0]) return words[0];
  }
  return '';
};
const KEY = keyFrom();
const URL_ = 'https://ark.ap-southeast.bytepluses.com/api/v3/contents/generations/tasks';
const APP = 'http://127.0.0.1:3000';
let viaApp = null;   // { project } — 키가 없을 때만
if (!KEY) {
  const pj = await fetch(APP + '/api/projects', { signal: AbortSignal.timeout(30000) }).then((r) => r.json()).catch(() => null);
  const live = Array.isArray(pj?.projects) ? pj.projects.filter((p) => String(p?.status) === '진행') : [];
  const want = opt('--project');
  const row = want ? live.find((p) => String(p.project) === want) : live[0];
  if (!pj) { console.log('BytePlus 키가 없고 회사 앱(127.0.0.1:3000)도 응답이 없음 — 앱을 켜거나 --key-file <파일> 로 주세요(값은 찍지 않음)'); process.exit(2); }
  if (!row) { console.log(`회사 앱은 켜져 있지만 쓸 프로젝트 코드가 없음(${want ? `'${want}' 가 진행 목록에 없음` : '진행인 코드 0개'}) — --project <이름> 또는 --key-file`); process.exit(2); }
  viaApp = { project: String(row.project), project_id: String(row.id || row.project_id || '') };
  console.log(`키 대신 켜 둔 회사 앱으로 보냄 · 코드 '${viaApp.project}'(작업이 안 만들어지는 요청이라 과금 없음)`);
}

async function probe(model, extra) {
  const body = { model, content: [{ type: 'text', text: 'probe — 일부러 틀린 비율로 400 을 받는 확인 요청' }], ratio: '99:1', duration: 99, watermark: false, ...extra };
  const r = viaApp
    ? await fetch(APP + '/api/byteplus/tasks', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...body, project: viaApp.project, ...(viaApp.project_id ? { project_id: viaApp.project_id } : {}) }), signal: AbortSignal.timeout(60000) })
    : await fetch(URL_, { method: 'POST', headers: { Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(30000) });
  const j = await r.json().catch(() => ({}));
  if (r.status === 200 && j.id) {
    // 일어나면 안 되는 일 — 틀린 값을 받아 작업을 만들었다. 지우려 하지만 과금됐을 수 있다.
    if (!viaApp) await fetch(`${URL_}/${encodeURIComponent(j.id)}`, { method: 'DELETE', headers: { Authorization: `Bearer ${KEY}` } }).catch(() => {});
    return { st: 200, code: 'CREATED', msg: `작업이 만들어짐(${j.id}) — 지웠지만 과금됐을 수 있음` };
  }
  const e = j.error || {};
  return { st: r.status, code: String(e.code || ''), msg: String(e.message || '').replace(/Request id: \S+/i, '').slice(0, 220) };
}
const fromBP = (x) => !!x.code;   // BytePlus 오류엔 늘 code 가 있다(InvalidParameter 등) — 앱이 막은 거절(코드 · 권한)엔 없다
const closed = (x) => /ModelNotOpen|NotFound|InvalidEndpointOrModel|not (been )?activated|not open/i.test(x.code + ' ' + x.msg);
const blames = (x, word) => new RegExp(word, 'i').test(x.msg) || new RegExp(word, 'i').test(x.code);

let fail = 0, warnN = 0;
const ok = (c, m, x) => { if (!c) fail++; console.log(`${c ? '  ok  ' : '  FAIL'} ${m}${x ? ` — ${x.st} ${x.code}: ${x.msg}` : ''}`); };
const note = (c, m, x) => { if (x?.code === 'CREATED') { console.log('  FAIL 비율 핀을 받아 작업이 만들어짐 — 프로브를 멈춤', x.msg); process.exit(1); } if (!c) warnN++; console.log(`${c ? '  ok  ' : '  확인'} ${m}${x ? ` — ${x.st} ${x.code}: ${x.msg}` : ''}`); };

for (const m of P.models) {
  console.log(`· ${m.id}`);
  const base = await probe(m.id, { resolution: m.res[0] });
  if (base.code === 'CREATED') { ok(false, '틀린 비율 · 길이를 받아 작업이 만들어짐 — 프로브를 멈춤', base); break; }
  ok(base.st === 400 && fromBP(base) && !closed(base), `모델이 우리 계정에 열림(BytePlus 의 400 이고 까닭이 모델이 아님)`, base);
  if (closed(base) || base.st !== 400 || !fromBP(base)) continue;
  for (const res of m.res) {
    const x = await probe(m.id, { resolution: res, duration: m.dur || 5 });
    note(fromBP(x) && !blames(x, 'resolution'), `해상도 ${res} 통과(앱 표에 있음)`, x);
  }
  for (const res of m.notRes || []) {
    const x = await probe(m.id, { resolution: res, duration: m.dur || 5 });
    note(fromBP(x) && blames(x, 'resolution'), `해상도 ${res} 거절(앱 표에 없음 — 받아 주면 앱이 보수적인 것뿐)`, x);
  }
  if (m.draft === false) {
    const x = await probe(m.id, { resolution: m.res[0], duration: m.dur || 5, draft: true });
    note(fromBP(x) && blames(x, 'draft'), '초안(draft) 거절(앱은 초안 없음으로 둠)', x);
  }
}
console.log(fail ? `실패 ${fail} — 배포하지 말 것` : warnN ? `모델은 열림 · 표와 다른 것 ${warnN}개(위 '확인' 줄 — store 줄만 고치면 됨)` : '모두 통과');
process.exit(fail ? 1 : 0);
