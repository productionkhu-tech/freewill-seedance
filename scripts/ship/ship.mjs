// 배포 한 번에(26.12.17~) — HANDOFF §2-3 의 순서를 그대로 한 줄로: 버전 → (커밋) → 깨끗한 사본에서 빌드 · 패키징 → 설치본 대조 → 푸시 → 초안 → 바이트 비교 → 공개.
// 그동안 판마다 scratchpad 에 bump · build · asarcheck · release-gh 를 새로 짰고, 임시 폴더 정리로 세 번 지워져 대화 기록에서 되살렸다. 이제 저장소에 둔다.
//
//   node scripts/ship/ship.mjs                    리허설 — 프로브 · 사본에 빌드 · 패키징 · 대조까지(커밋 · 푸시 · 공개 없음, 아무것도 안 바뀜)
//   node scripts/ship/ship.mjs --go               실제 배포 — 위 + 버전 커밋 · main 푸시 · 회사판 · 개인판 공개 · 로컬 main 맞추기
//   옵션: --skip-probe(새 모델 확인 건너뜀) · --key-file <파일>(프로브용 BytePlus 키 — 없으면 SEEDANCE_API_KEY, 그것도 없으면 켜 둔 회사 앱을 거침)
//         · --project <코드 이름>(앱을 거칠 때 쓸 프로젝트 코드) · --version 26.12.1801(날짜 대신 직접)
//
// 이번 판의 설명 · 확인할 모델 · 설치본 표지는 scripts/ship/next.json 하나. 푸시 · 공개는 GH_TOKEN(환경 변수)으로만 — 값은 찍지 않는다.
// 지켜야 하는 것(HANDOFF §2): 버전은 오늘 날짜(KST) · 앞자리 0 금지 · 빌드 전에 버전(화면 표기) · 푸시 전에 공개 금지(태그가 엉뚱한 커밋에) ·
// electron-builder 는 파이프에 물리지 않는다(여기선 파일로만 받는다) · 패키징은 다른 세션이 못 건드리는 사본에서.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..', '..');
const argv = process.argv.slice(2);
const GO = argv.includes('--go');
const opt = (n) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : undefined; };
const next = JSON.parse(fs.readFileSync(path.join(HERE, 'next.json'), 'utf8'));
const TOKEN = process.env.GH_TOKEN || '';
const COMPANY = 'productionkhu-tech/freewill-seedance', PERSONAL = 'productionkhu-tech/freewill-seedance-personal';
const mask = (s) => String(s).replace(/(gh[pousr]_|cfut_)[A-Za-z0-9_]+/g, '***').replace(/x-access-token:[^@\s]+@/g, 'x-access-token:***@');

let LOG = path.join(os.tmpdir(), 'seedance-ship.log');
const say = (...a) => { const line = mask(a.join(' ')); console.log(line); try { fs.appendFileSync(LOG, line + '\n'); } catch {} };
const stop = (m) => { say('✗ 멈춤 —', m); say(GO ? '(멈춘 단계 앞까지만 됐다 — 위 줄을 보고 고친 뒤 다시)' : '(리허설이라 바뀐 것 없음)'); process.exit(1); };
const run = (cmd, args, o = {}) => {
  const r = spawnSync(cmd, args, { cwd: o.cwd || REPO, encoding: 'utf8', maxBuffer: 1 << 28, shell: !!o.shell, env: { ...process.env, ...(o.env || {}) }, windowsHide: true });
  return { code: r.status ?? 1, out: String(r.stdout || '') + String(r.stderr || '') };
};
const git = (...a) => run('git', a);
const mustGit = (...a) => { const r = git(...a); if (r.code) stop(`git ${a.join(' ')} — ${r.out.trim().slice(0, 300)}`); return r.out.trim(); };
// 원격과 말하는 git(fetch · push)은 윈도우 자격 증명 창을 기다리며 멈춘다 — 토큰 헬퍼로만, 묻는 창은 끈다.
const HELPER = ['-c', 'credential.helper=', '-c', 'credential.helper=!f() { echo username=x-access-token; echo password=$GH_TOKEN; }; f'];
const gitNet = (...a) => run('git', [...(TOKEN ? HELPER : []), ...a], { env: { GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' } });
// 긴 일(npm ci · 빌드 · 패키징)은 출력을 통째로 파일로 — 파이프 · 체이닝 없이 단독 실행(HANDOFF §2-3 electron-builder 주의).
const runLogged = (label, cmd, args, o) => {
  const t0 = Date.now(), left = (o.tries || 1) - 1;
  fs.appendFileSync(o.log, `\n== ${label} ${new Date().toISOString()}\n`);
  const fd = fs.openSync(o.log, 'a');
  const r = spawnSync(cmd, args, { cwd: o.cwd, stdio: ['ignore', fd, fd], shell: !!o.shell, env: { ...process.env, ...(o.env || {}) }, windowsHide: true });
  fs.closeSync(fd);
  const code = r.status ?? 1;
  say(`${code ? '✗' : '✓'} ${label} (${Math.round((Date.now() - t0) / 1000)}초)${code ? ` — 종료 코드 ${code}, 기록 ${o.log}` : ''}`);
  if (code && left > 0) { say(`  다시 해 봄(남은 횟수 ${left})`); return runLogged(label, cmd, args, { ...o, tries: left }); }
  if (code) stop(`${label} 실패 — ${o.log} 끝부분을 볼 것`);
};
const gh = async (p) => {
  // 읽기만 하는 길 — 패키징 몇 분 동안 놀던 연결이 끊겨 첫 요청이 실패한다(ECONNABORTED, 12/20 · 12/25 둘 다 푸시 직후). 네 번까지 다시.
  let r;
  for (let i = 0; ; i++) {
    try { r = await fetch('https://api.github.com' + p, { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'seedance-ship', ...(TOKEN ? { Authorization: `Bearer ${TOKEN}` } : {}) } }); break; }
    catch (e) { if (i >= 3) throw e; await new Promise((ok) => setTimeout(ok, 1500)); }
  }
  return { status: r.status, json: await r.json().catch(() => null) };
};
const num = (v) => String(v).split('.').map(Number);
const gt = (a, b) => { const x = num(a), y = num(b); for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i]; return false; };

say(`=== 시댄스 배포 ${GO ? '— 실제(--go)' : '— 리허설'} · ${new Date().toISOString()} · ${REPO}`);
say(`이번 판: ${next.title}`);

// ── 0. 출발 확인 ──
const dirty = mustGit('status', '--porcelain', '--untracked-files=no');
if (dirty) stop(`커밋 안 된 변경이 있음 — 먼저 커밋하거나 치울 것:\n${dirty}`);
const branch = mustGit('rev-parse', '--abbrev-ref', 'HEAD');
if (gitNet('fetch', '-q', 'origin', 'main').code) stop('origin 을 못 받음(인터넷 · 인증)');
const originMain = mustGit('rev-parse', 'origin/main');
if (git('merge-base', '--is-ancestor', originMain, 'HEAD').code) stop(`origin/main(${originMain.slice(0, 7)})이 이 가지(${branch})에 없음 — 다른 판이 먼저 나갔다. main 을 병합하고 시험을 다시 돌린 뒤 배포할 것`);
if (GO && !TOKEN) stop('GH_TOKEN 이 없음(푸시 · 공개에 필요)');
say(`✓ 가지 ${branch} · HEAD ${mustGit('rev-parse', '--short', 'HEAD')} · origin/main ${originMain.slice(0, 7)} 를 품음`);

// ── 1. 새 모델이 열렸나(과금 없음) ──
if (next.probe && !argv.includes('--skip-probe')) {
  const kf = opt('--key-file'), pj = opt('--project');
  const r = run(process.execPath, [path.join(HERE, 'probe.mjs'), ...(kf ? ['--key-file', kf] : []), ...(pj ? ['--project', pj] : [])]);
  for (const l of r.out.trim().split(/\r?\n/)) say('  ' + l);
  if (r.code === 2) stop('프로브를 보낼 길이 없음 — 회사 앱을 켜 두거나(127.0.0.1:3000 · 팀 키로 보냄) --key-file <파일>, 확인 없이 내려면 --skip-probe');
  if (r.code) stop('새 모델이 아직 우리 계정에 안 열림(또는 확인 실패) — 배포하지 않음');
} else say('· 프로브 건너뜀');

// ── 2. 버전(오늘 날짜 · KST) ──
const pkgPath = path.join(REPO, 'package.json');
const curVer = JSON.parse(fs.readFileSync(pkgPath, 'utf8')).version;
const tags = [];
for (const or of [COMPANY, PERSONAL]) {
  const r = await gh(`/repos/${or}/releases?per_page=30`);
  if (r.status !== 200 || !Array.isArray(r.json)) stop(`${or} 릴리스 목록을 못 읽음(${r.status})`);
  for (const x of r.json) if (/^v\d+\.\d+\.\d+$/.test(x.tag_name)) tags.push(x.tag_name.slice(1));
}
const known = [curVer, ...tags];
const kst = new Date(Date.now() + 9 * 3600e3);
const yy = String(kst.getUTCFullYear()).slice(2), mm = kst.getUTCMonth() + 1, dd = kst.getUTCDate();
let ver = opt('--version');
if (!ver) {
  const today = known.map(num).filter(([y, m, n]) => String(y) === yy && m === mm && Math.floor(n / 100) === dd).map(([, , n]) => n % 100);
  ver = `${yy}.${mm}.${dd * 100 + (today.length ? Math.max(...today) + 1 : 1)}`;
}
if (!/^[1-9]\d*\.[1-9]\d*\.[1-9]\d*$/.test(ver)) stop(`버전 모양이 틀림(앞자리 0 · 하이픈 금지): ${ver}`);
const top = known.reduce((a, b) => (gt(b, a) ? b : a), '0.0.0');
if (!gt(ver, top)) stop(`새 버전 ${ver} 이 이미 있는 ${top} 보다 크지 않음 — 날짜가 맞는지 볼 것(--version 으로 직접 줄 수 있음)`);
say(`✓ 버전 ${curVer} → ${ver} (오늘 KST ${kst.toISOString().slice(0, 10)} · 지금까지 가장 큰 판 ${top})`);

// HANDOFF 첫 줄 · package.json 고치기(사본이든 저장소든 같은 함수)
const bump = (root) => {
  const pj = path.join(root, 'package.json');
  let s = fs.readFileSync(pj, 'utf8');
  const n = s.split(`"version": "${curVer}"`).length - 1;
  if (n !== 1) stop(`package.json 에서 "version": "${curVer}" 를 ${n}곳 찾음`);
  fs.writeFileSync(pj, s.replace(`"version": "${curVer}"`, `"version": "${ver}"`));
  const hp = path.join(root, 'HANDOFF.md');
  let h = fs.readFileSync(hp, 'utf8');
  const re = /^> 최종 정리: \*\*\d{4}-\d\d-\d\d\*\* \/ 버전 \*\*([\d.]+)\*\* \(/m;
  const m = re.exec(h);
  if (!m) stop('HANDOFF 첫 줄(> 최종 정리: …) 모양을 못 찾음');
  h = h.replace(re, `> 최종 정리: **20${yy}-${String(mm).padStart(2, '0')}-${String(dd).padStart(2, '0')}** / 버전 **${ver}** (${next.handoff} 직전 판 ${m[1]} — `);   // 지금까지의 모양: '(새 판 설명. 직전 판 X — 그 판 설명 …)'
  fs.writeFileSync(hp, h);
};

// ── 3. (실제만) 버전 커밋 — 빌드보다 먼저(화면 버전 표기가 이 값으로 구워진다) ──
let sha = mustGit('rev-parse', 'HEAD');
if (GO) {
  bump(REPO);
  mustGit('add', '--', 'package.json', 'HANDOFF.md');
  const msg = `${ver} — ${next.title}\n\nscripts/ship/ship.mjs --go 가 만든 배포 커밋(버전 · HANDOFF 첫 줄만).\n\nCo-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>\n`;
  const mf = path.join(os.tmpdir(), `seedance-ship-msg-${ver}.txt`);
  fs.writeFileSync(mf, msg);
  mustGit('commit', '-q', '-F', mf, '--', 'package.json', 'HANDOFF.md');
  sha = mustGit('rev-parse', 'HEAD');
  say(`✓ 배포 커밋 ${sha.slice(0, 7)} (${ver})`);
}

// ── 4. 깨끗한 사본에서 빌드 · 패키징 ──
const work = path.join(os.tmpdir(), 'seedance-ship', ver + (GO ? '' : '-rehearsal'));
LOG = path.join(os.tmpdir(), 'seedance-ship', `${ver}${GO ? '' : '-rehearsal'}.log`);
fs.mkdirSync(path.dirname(work), { recursive: true });
// 사본 = 그 커밋만 꺼낸 새 저장소(--shared: 객체는 이 저장소 것을 빌림 · 받기 없음). git archive + tar 는 윈도우 tar 가 한글 파일 이름을 못 풀어
// (scripts/key-check/시댄스 키 확인.bat 등) 12/17 리허설이 멈췄다. 줄바꿈은 평소 체크아웃과 같게(CRLF).
try { fs.rmSync(work, { recursive: true, force: true }); } catch (e) { stop(`지난 사본 ${work} 을 못 지움(${e.code}) — 그 폴더의 exe(리허설로 띄운 앱)가 켜져 있으면 끄고 다시`); }
{ const c = run('git', ['clone', '-q', '--shared', '--no-checkout', REPO, work]); if (c.code) stop('사본 만들기 실패 — ' + c.out.trim().slice(0, 300)); }
{ const c = run('git', ['-C', work, '-c', 'core.autocrlf=true', 'checkout', '-q', '--detach', sha]); if (c.code) stop('사본 체크아웃 실패 — ' + c.out.trim().slice(0, 300)); }
if (run('git', ['-C', work, 'rev-parse', 'HEAD']).out.trim() !== sha) stop('사본이 그 커밋이 아님');
if (!GO) bump(work);   // 리허설은 사본에서만 버전을 올린다(저장소 · 커밋 그대로)
say(`✓ 사본 ${work} (커밋 ${sha.slice(0, 7)}${GO ? '' : ' + 사본에서만 버전'})`);
const blog = LOG.replace(/\.log$/, '-build.log');
// 가끔 윈도우가 막 푼 설치 스크립트를 못 띄운다(spawn EPERM — 12/20 · 12/25, 다시 돌리면 됨). npm ci 는 매번 node_modules 를 비우고 시작하므로 다시 해도 같은 결과다.
runLogged('npm ci', 'npm', ['ci', '--no-audit', '--no-fund'], { cwd: work, log: blog, shell: true, tries: 3 });
runLogged('화면 · 서버 빌드', process.execPath, ['scripts/build.cjs'], { cwd: work, log: blog, env: { SEEDANCE_API_KEY: 'test' } });
runLogged('회사판 패키징', process.execPath, ['node_modules/electron-builder/cli.js', '--win', '--publish', 'never'], { cwd: work, log: blog });
runLogged('개인판 패키징', process.execPath, ['node_modules/electron-builder/cli.js', '--win', '--config', 'electron-builder.personal.yml', '--publish', 'never'], { cwd: work, log: blog });

// ── 5. 설치본 대조 ──
{
  const r = run(process.execPath, [path.join(HERE, 'asarcheck.cjs'), work, sha, ver, path.join(HERE, 'next.json'), ...(GO ? [] : ['--rehearsal'])]);
  for (const l of r.out.trim().split(/\r?\n/)) say('  ' + l);
  if (r.code) stop('설치본 대조 실패 — 공개하지 않음');
}
// 패키징하는 동안 저장소가 바뀌지 않았나(사본이라 영향은 없지만 커밋이 그대로인지)
if (mustGit('rev-parse', 'HEAD') !== sha) stop('패키징 중 HEAD 가 바뀜 — 다른 세션이 이 가지에 커밋했다');

if (!GO) {
  say(`✓ 리허설 끝 — 설치 파일: ${path.join(work, 'release')} · ${path.join(work, 'release-personal')}`);
  say('  실제 배포: node scripts/ship/ship.mjs --go   (오늘 날짜로 버전을 다시 매겨 처음부터 다시 만든다)');
  process.exit(0);
}

// ── 6. 푸시(공개보다 먼저 — 태그가 가리킬 커밋이 원격에 있어야) ──
{
  const r = gitNet('push', 'origin', `${sha}:refs/heads/main`);
  if (r.code) stop('푸시 실패 — ' + r.out.trim().slice(0, 400));
  if (gitNet('fetch', '-q', 'origin', 'main').code) stop('푸시 뒤 origin 을 다시 못 받음');
  if (mustGit('rev-parse', 'origin/main') !== sha) stop('푸시 뒤 origin/main 이 배포 커밋이 아님');
  say(`✓ 푸시 origin/main = ${sha.slice(0, 7)}`);
}

// ── 7. 공개 — 회사판 · 개인판(초안 → 업로드 → 다시 받아 바이트 비교 → 공개 → 확인) ──
const prevOf = async (or) => { const r = await gh(`/repos/${or}/releases/latest`); return r.json?.tag_name ? r.json.tag_name.replace(/^v/, '') : curVer; };
{
  const prev = await prevOf(COMPANY);
  const r = run(process.execPath, [path.join(HERE, 'publish.mjs'), 'company', path.join(work, 'release'), sha, ver, prev]);
  for (const l of r.out.trim().split(/\r?\n/)) say('  [회사판] ' + l);
  if (r.code) stop('회사판 공개 실패 — 초안이면 업데이터에 안 보인다. GitHub 릴리스 화면에서 상태를 볼 것');
}
{
  const head = await gh(`/repos/${PERSONAL}/commits/main`);
  if (!head.json?.sha) stop('개인판 저장소 main 커밋을 못 읽음');
  const prev = await prevOf(PERSONAL);
  const r = run(process.execPath, [path.join(HERE, 'publish.mjs'), 'personal', path.join(work, 'release-personal'), head.json.sha, ver, prev]);
  for (const l of r.out.trim().split(/\r?\n/)) say('  [개인판] ' + l);
  if (r.code) stop('개인판 공개 실패(회사판은 이미 공개됨) — publish.mjs personal 만 다시 돌리면 된다');
}

// ── 8. 로컬 main 체크아웃 맞추기(깨끗할 때만 앞으로 감기) ──
{
  const wt = run('git', ['worktree', 'list', '--porcelain']).out.split(/\r?\n\r?\n/).map((b) => ({ dir: (/^worktree (.+)$/m.exec(b) || [])[1], br: (/^branch (.+)$/m.exec(b) || [])[1] })).find((w) => w.br === 'refs/heads/main');
  if (wt?.dir && wt.dir !== REPO.split(path.sep).join('/')) {
    const st = run('git', ['-C', wt.dir, 'status', '--porcelain', '--untracked-files=no']);
    const ff = !st.out.trim() && !run('git', ['-C', wt.dir, 'merge', '--ff-only', '-q', 'origin/main']).code;
    say(ff ? `✓ 로컬 main(${wt.dir})을 ${sha.slice(0, 7)} 로 앞으로 감음` : `· 로컬 main(${wt.dir})은 그대로 — 커밋 안 된 변경이 있거나 앞으로 감기가 안 됨(git -C "${wt.dir}" merge --ff-only origin/main 을 손으로)`);
  }
}
say(`✓ 배포 끝 — v${ver} 회사판 · 개인판 공개. 켜 둔 앱은 업데이트 알림 → 다시 시작(또는 트레이 › 종료 후 다시 켜기).`);
say(`  기록: ${LOG}`);
