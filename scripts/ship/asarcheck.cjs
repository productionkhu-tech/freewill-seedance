// 설치본 asar 를 목차 위치 그대로 꺼내 커밋 · dist 와 대조한다(HANDOFF §2-3 ★ — 공개 확인은 망가진 asar 도 통과한다).
// 26.11.2601 scratchpad asarcheck 를 저장소로 옮기며(26.12.17) 판마다 다른 표지(그 판에 들어간 기능 글자)는 scripts/ship/next.json 의 markers 로 뺐다.
// 사용: node scripts/ship/asarcheck.cjs <배포용 사본> <커밋 sha> <버전> [next.json 경로] [--rehearsal]
//   --rehearsal: 사본의 package.json 버전만 올린 리허설(커밋엔 옛 버전) — '커밋의 package.json 버전' 확인을 건너뛴다.
const path = require('path');
const fs = require('fs');
const { execFileSync } = require('child_process');
const args = process.argv.slice(2);
const rehearsal = args.includes('--rehearsal');
const [repo, sha, ver, nextPath] = args.filter((a) => a !== '--rehearsal');
if (!repo || !sha || !ver) { console.log('사용: asarcheck.cjs <사본> <sha> <버전> [next.json] [--rehearsal]'); process.exit(2); }
const next = nextPath && fs.existsSync(nextPath) ? JSON.parse(fs.readFileSync(nextPath, 'utf8')) : {};
const mk = next.markers || {}, keep = next.keep || {};
const asar = require(path.join(repo, 'node_modules/@electron/asar'));
const norm = (f) => f.split(path.sep).join('/').replace(/^\//, '');
const win = (f) => f.split('/').join(path.sep);
const lf = (b) => b.toString('utf8').replace(/\r\n/g, '\n');
// 리허설은 사본이 git 저장소가 아니다 — 커밋 내용은 배포 저장소(이 파일이 있는 곳)에서 꺼낸다.
const GIT = path.resolve(__dirname, '..', '..');
const atCommit = (f) => execFileSync('git', ['-C', GIT, 'show', `${sha}:${f}`], { maxBuffer: 1 << 28 });
let fail = 0;
const ok = (c, m) => { if (!c) fail++; console.log((c ? '  ok   ' : '  FAIL ') + m); };
const syntaxOf = (src) => { try { new Function('require', 'module', 'exports', '__dirname', '__filename', src); return 'ok'; } catch (e) { return e.message; } };
const missing = (text, list) => (list || []).filter((k) => !text.includes(k));

for (const [name, rel, edition, pkgName, setup] of [
  ['회사판', 'release', undefined, undefined, `Freewill-Seedance-Setup-${ver}.exe`],
  ['개인판', 'release-personal', 'personal', 'freewill-seedance-personal', `Freewill-Seedance-Personal-Setup-${ver}.exe`],
]) {
  console.log(name, rel);
  const root = path.join(repo, rel);
  ok(fs.existsSync(path.join(root, setup)), `설치 파일 ${setup} ${fs.existsSync(path.join(root, setup)) ? fs.statSync(path.join(root, setup)).size : ''}`);
  const yml = fs.readFileSync(path.join(root, 'latest.yml'), 'utf8');
  ok(yml.includes(`version: ${ver}`) && yml.includes(`path: ${setup}`), 'latest.yml 버전 · 파일 이름');
  const res = path.join(root, 'win-unpacked', 'resources');
  const a = path.join(res, 'app.asar');
  const list = asar.listPackage(a).map(norm);
  const el = list.filter((f) => /^electron\/.*\.c?js$/.test(f));
  let same = el.length > 0;
  for (const f of el) {
    const inAsar = lf(asar.extractFile(a, win(f)));
    let committed = null;
    try { committed = lf(atCommit(f)); } catch { /* 커밋에 없는 파일 */ }
    if (committed !== inAsar) { same = false; console.log('    다름:', f); }
  }
  ok(same, `electron/ ${el.length}개 == 커밋 ${sha.slice(0, 7)}`);
  const need = ['main', 'updater', 'secrets', 'gateway', 'preload', 'mini'].map((n) => `electron/${n}.cjs`);
  ok(need.every((f) => el.includes(f)), `필수 파일 ${need.length}개(빠지면 켜자마자 죽거나 키 · 게이트웨이가 조용히 꺼짐)`);
  const bad = need.filter((f) => el.includes(f)).map((f) => [f, syntaxOf(asar.extractFile(a, win(f)).toString())]).filter(([, s]) => s !== 'ok');
  ok(bad.length === 0, 'electron/ 문법' + (bad.length ? ' — ' + JSON.stringify(bad) : ''));
  const main = asar.extractFile(a, win('electron/main.cjs')).toString();
  ok(main.includes('SEEDANCE_ASSETS_TEST_GATEWAY') && main.includes('SEEDANCE_KLING_BASE') && main.includes('SEEDANCE_BFL_BASE') && main.includes('SEEDANCE_META_BASE'), 'main: 설치본에서 시험용 주소 변수를 지움(에셋 · Kling · FLUX · Meta 가짜 서버)');
  const assets = list.filter((f) => f.startsWith('dist/assets/') && f.endsWith('.js'));
  const diff = assets.filter((f) => Buffer.compare(asar.extractFile(a, win(f)), fs.readFileSync(path.join(repo, f))) !== 0);
  ok(assets.length > 1 && diff.length === 0, `화면 묶음 ${assets.length}개 == dist` + (diff.length ? ' — 다름 ' + diff.join(',') : ''));
  const texts = assets.map((f) => asar.extractFile(a, win(f)).toString());
  const all = texts.join('\n');
  ok(all.includes(ver), `화면 버전 표기 ${ver}`);
  const m1 = missing(all, mk.screen), k1 = missing(all, keep.screen);
  ok(!m1.length, `화면: 이번 판 표지 ${(mk.screen || []).length}개` + (m1.length ? ' — 없음 ' + JSON.stringify(m1) : ''));
  ok(!k1.length, `화면: 지난 판 내용 ${(keep.screen || []).length}개 그대로` + (k1.length ? ' — 없음 ' + JSON.stringify(k1) : ''));
  const dist = list.filter((f) => /^dist\/assets\/index-.*\.js$/.test(f));
  ok(dist.length === 1 && Buffer.compare(asar.extractFile(a, win(dist[0])), fs.readFileSync(path.join(repo, dist[0]))) === 0, `화면 번들 ${dist.join(',')} == dist`);
  // 서버 번들은 한글을 \uXXXX 로 적는다 — 풀어서 찾는다(2601 첫 대조에서 한글 표지를 못 찾은 까닭)
  const server = fs.readFileSync(path.join(res, 'server.cjs'), 'utf8').replace(/\\u([0-9a-fA-F]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
  ok(Buffer.compare(fs.readFileSync(path.join(res, 'server.cjs')), fs.readFileSync(path.join(repo, 'dist-server/server.cjs'))) === 0, 'resources/server.cjs == dist-server');
  ok(!/Desktop[\\/]+기획 파일/.test(server), '서버 번들에 이 PC 폴더 경로 없음');
  const m2 = missing(server, mk.server), k2 = missing(server, keep.server);
  ok(!m2.length, `서버: 이번 판 표지 ${(mk.server || []).length}개` + (m2.length ? ' — 없음 ' + JSON.stringify(m2) : ''));
  ok(!k2.length, `서버: 지난 판 내용 ${(keep.server || []).length}개 그대로` + (k2.length ? ' — 없음 ' + JSON.stringify(k2) : ''));
  const resDist = fs.readdirSync(path.join(res, 'dist/assets')).filter((f) => /^index-.*\.js$/.test(f));
  ok(resDist.length === 1 && Buffer.compare(fs.readFileSync(path.join(res, 'dist/assets', resDist[0])), fs.readFileSync(path.join(repo, 'dist/assets', resDist[0]))) === 0, `resources/dist ${resDist.join(',')} == dist`);
  const KEY = /(AIza[0-9A-Za-z_-]{30,}|sk-(proj-)?[A-Za-z0-9_-]{32,}|gh[pousr]_[A-Za-z0-9]{30,}|AKIA[0-9A-Z]{16}|AKAP[0-9A-Za-z]{16,}|AKLT[0-9A-Za-z]{16,}|-----BEGIN [A-Z ]*PRIVATE KEY-----|cfut_[A-Za-z0-9]{20,})/;
  const scan = [...assets.map((f, i) => [f, texts[i]]), ['server.cjs', server], ...el.map((f) => [f, asar.extractFile(a, win(f)).toString()])];
  const hits = scan.filter(([, t]) => KEY.test(t)).map(([n]) => n);
  ok(hits.length === 0, '키 모양 문자열 없음(BytePlus AK 모양 포함)' + (hits.length ? ' — ' + hits.join(', ') : ''));
  ok(!list.some((f) => f.startsWith('tests/') || f.startsWith('worker/') || f.startsWith('scripts/ship/')), '시험 하네스 · 워커 · 배포 도구가 설치본에 안 들어감');
  const pkg = JSON.parse(asar.extractFile(a, 'package.json').toString());
  ok(pkg.version === ver, `버전 ${pkg.version}`);
  if (edition) {
    ok(pkg.seedanceEdition === edition, `seedanceEdition ${pkg.seedanceEdition}`);
    ok(pkg.name === pkgName, `name ${pkg.name}`);
  } else {
    ok(!pkg.seedanceEdition, `회사판 표시 없음(${pkg.seedanceEdition || 'company'})`);
    if (!rehearsal) ok(JSON.parse(atCommit('package.json').toString()).version === ver, '커밋의 package.json 버전');
  }
  console.log('    app-update.yml:', fs.readFileSync(path.join(res, 'app-update.yml'), 'utf8').replace(/\r?\n/g, ' ').slice(0, 90));
}
console.log(fail ? `실패 ${fail}` : '모두 통과');
process.exit(fail ? 1 : 0);
