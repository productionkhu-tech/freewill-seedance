// 초안 릴리스 → 자산 업로드 → 다시 받아 바이트 비교 → 그때만 공개 → 공개 확인 (HANDOFF §2-3)
// 26.10.802 부터 쓴 scratchpad release-gh.mjs 를 저장소로 옮긴 것(26.12.17) — 임시 폴더 정리로 세 번 지워져 대화 기록에서 되살려 썼다.
// 사용: node scripts/ship/publish.mjs <company|personal> <installer 가 든 폴더> <태그가 가리킬 커밋 sha> <버전> <직전 버전>
//   company  → productionkhu-tech/freewill-seedance          (태그 = 이 저장소의 배포 커밋)
//   personal → productionkhu-tech/freewill-seedance-personal (태그 = 그 저장소 main 의 커밋 — 소스는 여기 하나라 소스 커밋이 거기엔 없다)
// 토큰은 환경 변수 GH_TOKEN 에서만 읽고 찍지 않는다. 초안은 업데이터에 안 보인다 — 다시 받은 바이트가 같을 때만 공개한다.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const [edition, rel, sha, ver, prev] = process.argv.slice(2);
const personal = edition === 'personal';
const OR = personal ? 'productionkhu-tech/freewill-seedance-personal' : 'productionkhu-tech/freewill-seedance';
const API = 'https://api.github.com';
const TOKEN = process.env.GH_TOKEN;
if (!['company', 'personal'].includes(edition) || !TOKEN || !rel || !sha || !ver || !prev) { console.log('사용: publish.mjs <company|personal> <폴더> <sha> <버전> <직전 버전> (GH_TOKEN 필요)'); process.exit(2); }
const H = { Authorization: `Bearer ${TOKEN}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'seedance-release' };
const gh = async (method, url, body, extra = {}) => {
  const r = await fetch(url.startsWith('http') ? url : API + url, { method, headers: { ...H, ...extra.headers }, body });
  const text = await r.text();
  let json; try { json = JSON.parse(text); } catch { json = text; }
  return { status: r.status, json };
};
const die = (m, x) => { console.log('✗', m, x !== undefined ? JSON.stringify(x).slice(0, 400) : ''); process.exit(1); };

const exeName = personal ? `Freewill-Seedance-Personal-Setup-${ver}.exe` : `Freewill-Seedance-Setup-${ver}.exe`;
const assets = [
  { name: exeName, file: path.join(rel, exeName), type: 'application/octet-stream' },
  { name: exeName + '.blockmap', file: path.join(rel, exeName + '.blockmap'), type: 'application/octet-stream' },
  { name: 'latest.yml', file: path.join(rel, 'latest.yml'), type: 'text/yaml' },
  // 개인판의 고정 이름 사본 — releases/latest/download/Freewill-Seedance-Personal-Setup.exe 가 늘 최신을 준다(빠뜨리면 그 링크가 지난 판을 준다).
  ...(personal ? [{ name: 'Freewill-Seedance-Personal-Setup.exe', file: path.join(rel, exeName), type: 'application/octet-stream' }] : []),
];
for (const a of assets) if (!fs.existsSync(a.file)) die('파일이 없음 ' + a.file);
const yml = fs.readFileSync(assets[2].file, 'utf8');
if (!yml.includes(`version: ${ver}`) || !yml.includes(`path: ${exeName}`)) die('latest.yml 이 이 버전 · 파일 이름이 아님');

// 0) 이미 있는 태그 · 릴리스가 없어야
const existing = await gh('GET', `/repos/${OR}/releases/tags/v${ver}`);
if (existing.status === 200) die('이미 같은 태그 릴리스가 있음', { id: existing.json.id, draft: existing.json.draft });
const refCheck = await gh('GET', `/repos/${OR}/git/ref/tags/v${ver}`);
if (refCheck.status === 200) die('태그가 이미 있음');

// 1) 초안
const created = await gh('POST', `/repos/${OR}/releases`, JSON.stringify({ tag_name: `v${ver}`, target_commitish: sha, name: ver, body: '', draft: true, prerelease: false }));
if (created.status !== 201) die('초안 만들기 실패', created);
const id = created.json.id;
console.log('✓ 초안', id);

// 2) 업로드
const uploadBase = created.json.upload_url.replace(/\{.*$/, '');
for (const a of assets) {
  const buf = fs.readFileSync(a.file);
  const up = await gh('POST', `${uploadBase}?name=${encodeURIComponent(a.name)}`, buf, { headers: { 'Content-Type': a.type, 'Content-Length': String(buf.length) } });
  if (up.status !== 201) die('업로드 실패 ' + a.name, up);
  a.id = up.json.id;
  console.log('✓ 업로드', a.name, buf.length);
}

// 3) 다시 받아 바이트 비교
for (const a of assets) {
  const r = await fetch(`${API}/repos/${OR}/releases/assets/${a.id}`, { headers: { ...H, Accept: 'application/octet-stream' }, redirect: 'follow' });
  const got = Buffer.from(await r.arrayBuffer());
  const local = fs.readFileSync(a.file);
  if (r.status !== 200 || Buffer.compare(got, local) !== 0) die('다시 받은 바이트가 다름 ' + a.name, { status: r.status, got: got.length, local: local.length });
  console.log('✓ 다시 받아 같음', a.name);
}

// 4) 공개
const pub = await gh('PATCH', `/repos/${OR}/releases/${id}`, JSON.stringify({ draft: false, make_latest: 'true' }));
if (pub.status !== 200 || pub.json.draft !== false) die('공개 실패', pub);
console.log('✓ 공개', pub.json.html_url);

// 5) 공개 확인
let fail = 0;
const ok = (c, m, x) => { if (c) console.log('✓', m); else { fail++; console.log('✗', m, x !== undefined ? JSON.stringify(x) : ''); } };
await new Promise(r => setTimeout(r, 3000));
const r1 = await gh('GET', `/repos/${OR}/releases/${id}`);
ok(r1.json.draft === false && assets.every(a => r1.json.assets.find(x => x.name === a.name && x.state === 'uploaded')), `1. draft:false · 자산 ${assets.length}개 uploaded`);
const pubYml = await (await fetch(`https://github.com/${OR}/releases/download/v${ver}/latest.yml`)).text();
ok(pubYml.includes(`version: ${ver}`), '2. 공개 latest.yml 버전 ' + ver);
for (const a of assets) {
  const r = await fetch(`https://github.com/${OR}/releases/download/v${ver}/${a.name}`, { method: 'HEAD', redirect: 'follow' });
  ok(r.status === 200, `3. ${a.name} HTTP ${r.status}`);
}
const exeSha = crypto.createHash('sha512').update(fs.readFileSync(assets[0].file)).digest('base64');
ok(pubYml.includes(`sha512: ${exeSha}`), '4. 공개 latest.yml sha512 == 로컬 exe');
const num = v => v.split('.').map(Number);
const gt = (a, b) => { const x = num(a), y = num(b); for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i]; return false; };
ok(gt(ver, prev), `5. ${ver} > ${prev}`);
const latest = await gh('GET', `/repos/${OR}/releases/latest`);
ok(latest.json.tag_name === `v${ver}`, '/releases/latest = v' + ver, latest.json.tag_name);
const tag = await gh('GET', `/repos/${OR}/git/ref/tags/v${ver}`);
ok(tag.json?.object?.sha === sha, '태그 = 커밋 ' + sha.slice(0, 7), tag.json?.object?.sha);
console.log(fail ? `실패 ${fail}` : '모두 통과');
process.exit(fail ? 1 : 0);
