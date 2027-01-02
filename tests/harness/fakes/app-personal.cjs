// 개인판(26.12.9~ Atlas Cloud 시험)을 격리로 띄운다 — 진짜 electron/main.cjs + preload + server.ts, 판은 SEEDANCE_EDITION=personal(개발 실행만 환경변수로 바뀐다).
// 회사 것(게이트웨이 · 시트 · NCP · 회사 R2)은 개인판이 켤 때 지운다. 본인 키는 '내 키' 파일(개발 실행 = 평문, 시험 폴더 안)에서 —
// 여기서는 R2 만 미리 적어 둔다(가짜 서버). Atlas 키 · 보내는 길은 시험이 화면 · /api/personal/keys 로 넣는다.
// Atlas 주소는 SEEDANCE_ATLAS_BASE(서버는 127.0.0.1 만 받는다)로 가짜 서버에. 돈이 나가는 곳 없음.
const path = require('path');
const fs = require('fs');
const { app, shell } = require('electron');

const ROOT = process.env.HARNESS_ROOT;
const REPO = process.env.REPO;
for (const d of ['user', 'docs', 'cache', 'lib', 'downloads']) fs.mkdirSync(path.join(ROOT, d), { recursive: true });
const FAKE = process.env.HARNESS_FAKE || 'http://127.0.0.1:3946';
const KEYS = path.join(ROOT, 'user', 'personal-keys.bin');
if (!fs.existsSync(KEYS)) fs.writeFileSync(KEYS, JSON.stringify({ r2: { endpoint: FAKE, bucket: 'fake', keyId: 'fake', secret: 'fake' } }));

Object.assign(process.env, {
  SEEDANCE_EDITION: 'personal',
  SEEDANCE_PORT: process.env.HARNESS_APP_PORT || '3988',
  MEDIA_CACHE_DIR: path.join(ROOT, 'cache'),
  ELEMENT_LIBRARY_DIR: path.join(ROOT, 'lib'),
  SEEDANCE_PERSONAL_KEYS_FILE: KEYS,
  SEEDANCE_GATEWAY: 'off',
  // HARNESS_ATLAS_REAL=1 이면 진짜 Atlas 로(잔액 0 키로 402 만 보는 시험 — 돈이 나갈 수 없을 때만). 아니면 가짜 서버.
  ...(process.env.HARNESS_ATLAS_REAL === '1' ? {} : { SEEDANCE_ATLAS_BASE: FAKE }),
  // MiniMax(26.12.12~) — 키는 시험이 '내 키' 로 넣는다. 주소만 가짜 서버로(서버는 127.0.0.1 만 받는다).
  SEEDANCE_MINIMAX_BASE: FAKE,
  // FLUX(26.12.25~) — 회사 키가 환경에 남아 있어도 개인판 서버가 지우는지 본다(minimax/e2e-personal 0). 본인 키는 시험이 '내 키' 로 넣는다.
  SEEDANCE_BFL_KEY: 'fl-test-company',
  SEEDANCE_BFL_BASE: FAKE,
  SEEDANCE_FL_STALE_MS: '40000',
  // 메타(26.12.25~) — 같은 확인.
  SEEDANCE_META_KEY: 'mt-test-company',
  SEEDANCE_META_BASE: FAKE,
  // Kling(26.12.30 개인판도 엶) — 회사 키 · 회사 잠금 값이 남아 있어도 개인판은 안 본다(잠금은 앱 판 KL_PERSONAL_OPEN).
  SEEDANCE_KLING_KEY: 'kl-test-company',
  SEEDANCE_KLING_OPEN: '0',
  SEEDANCE_KLING_BASE: FAKE,
  // 원천 길 시험용(개인판이 회사 키로 보지 않게 — 키는 '내 키' 파일에서만 올라간다)
  SEEDANCE_BP_BASE: FAKE,
  // 회사 키인지 묻는 게이트웨이 — 닫힌 포트(못 물어봄 = 지우지 않음). 가짜 서버로 두면 POST 에 ok 를 줘서 시험 키를 회사 키로 보고 지운다.
  SEEDANCE_GATEWAY_URL: 'http://127.0.0.1:9',
});

app.setPath('userData', path.join(ROOT, 'user'));
app.setPath('documents', path.join(ROOT, 'docs'));
app.setPath('downloads', path.join(ROOT, 'downloads'));   // 받기 시험이 이 PC 의 진짜 다운로드 폴더에 쌓이지 않게(27.1.2~)
app.setPath('appData', path.join(ROOT, 'appdata'));
app.commandLine.appendSwitch('remote-debugging-port', process.env.HARNESS_CDP_PORT || '9632');
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
shell.showItemInFolder = () => {};
shell.openPath = async () => '';

require(path.join(REPO, 'electron', 'main.cjs'));

const wins = [];
app.on('browser-window-created', (_e, w) => wins.push(w));
require('http').createServer((req, res) => {
  const main = wins.find((w) => !w.isDestroyed() && !w.webContents.getURL().includes('mini=1'));
  if (req.url === '/show' && main) { main.show(); main.focus(); }
  res.end(JSON.stringify({ main: !!main && main.isVisible() }));
}).listen(Number(process.env.HARNESS_HOOK_PORT || 3989), '127.0.0.1');
