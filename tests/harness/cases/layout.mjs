// 화면 배치(12/20, 사용자 "gstack 에서 필요한 것만 받아 로컬 검사에") — 최악의 값을 채운 화면을 창 크기 셋 × 밝음/어두움으로 재서
// 글자 잘림 · 겹침 · 넘침 · 목록 줄 간격을 찾는다. 재는 코드는 gstack design-lint 의 앱 측정(vendor/gstack, MIT — lib/layout-lint.mjs).
// 값은 gstack qa/references/worst-case-values.md 에서 우리 앱에 맞는 것만(긴 이름 · 한글 · 이모지 · 끊을 곳 없는 주소 · 긴 파일 이름).
// 시험 앱 · 가짜 BytePlus. 과금 없음. 일부러 말줄임한 자리는 아래 WAIVE 에 이유와 함께 — 이유 없이 늘리지 않는다.
import fs from 'node:fs'; import path from 'node:path';
import P from '../lib/ports.mjs';
import { connect, sleep } from '../lib/cdp.mjs';
import { ok, done } from '../lib/t.mjs';
import { FIX } from '../lib/fixtures.mjs';
import { install, measure, describe } from '../lib/layout-lint.mjs';

await fetch(P.HOOK + '/show');
const main = await connect(P.CDP, (t) => t.url.includes(P.APP_HOST) && !t.url.includes('mini'));
for (let i = 0; i < 240; i++) { try { if (await main.ev(`!!document.querySelector('[data-mini-toggle]')`)) break; } catch { /* 다시 뜨는 중 */ } await sleep(500); }
const S = (code) => main.ev(`(async () => { const M = window.__M || (window.__M = await import('/src/store.ts')); const R = window.__R || (window.__R = await import('/src/lib/send-request.ts')); const S = M.useAppStore; ${code} })()`);
for (let i = 0; i < 60; i++) { if (await S(`return S.getState().billingProjects.length > 0;`)) break; await sleep(500); }
await S(`S.getState().setBillingProjectKey('EVK'); return 1;`);

// ── 0. 최악의 값(gstack worst-case-values 에서 고름 — 실제로 누가 넣을 법한 값만) ──
const NAMES = [
  '고객 경험 · 플랫폼 안정화 엔지니어링 2026 Q4 최종 수정본 v7 (2) 👩‍👩‍👧‍👦',
  'Customer Experience and Platform Reliability Engineering',
  'Datenschutzeinstellungen_Benachrichtigungseinstellungen_verwalten',
  '김민준', 'O', 'Ana 🌻', '佐藤 健太郎 シーン12', '  Design Review ',
];
const FILES = ['Q4 board deck FINAL revised v7 (2) — 아주 긴 레퍼런스 파일 이름 확인용.png', 'a.png', 'maximilian.alexander.featherstonehaugh_engineering-operations_ref.png'];
const LONG_URL = 'https://workspace.example.test/projects/2026/q4/customer-onboarding-redesign/files?view=grid&sort=modified&' + 'x'.repeat(80);
const PROMPTS = [
  '사막 위를 천천히 미끄러지듯 나는 항공 촬영, 해가 뜨며 모래 언덕의 그림자가 길게 늘어진다. 카메라는 낮게 깔려 능선을 따라가다 정상에서 천천히 들어 올려 지평선 전체를 보여 준다. 따뜻한 주황빛, 필름 질감, 24fps.',
  `참고 주소 ${LONG_URL} 를 그대로 따라 한다`,
  'Datenschutzeinstellungen'.repeat(6) + ' 👩‍👩‍👧‍👦🌻',
  '짧게',
];
const ids = [];
for (const n of NAMES) {
  ids.push(await S(`const b = new Set(S.getState().projects.map((x) => x.id)); S.getState().createProject(); const id = S.getState().projects.find((x) => !b.has(x.id)).id; S.getState().renameProject(id, ${JSON.stringify(n)}); return id;`));
}
const pid = ids[0];
await S(`S.getState().setCurrentProjectId(${JSON.stringify(pid)}); return 1;`);
await S(`S.getState().updateProjectSettings(${JSON.stringify(pid)}, { model: 'dreamina-seedance-2-6-261215', mode: 'multimodal_reference', ratio: '16:9', resolution: '720p', duration: 5, output_count: 1, draft: false }); return 1;`);
const img = path.join(FIX, 'ai-character.png');
const cacheId = fs.existsSync(img) ? (await (await fetch(P.API + '/api/cache', { method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'x-filename': 'wc.png' }, body: fs.readFileSync(img) })).json()).cacheId : null;
await S(`S.getState().replaceAllAssets(${JSON.stringify(pid)}, ${JSON.stringify(FILES)}.map((f) => ({ type: 'image_url', url: ${JSON.stringify(cacheId ? '/api/cache/' + cacheId : '')}, role: 'reference_image', file_name: f${cacheId ? `, cacheId: ${JSON.stringify(cacheId)}` : ''} }))); return 1;`);
// 카드: 가짜 BytePlus 로 실제로 보내 받은 카드 + 실패 카드 하나(끊을 곳 없는 오류 글)
for (const [i, pr] of PROMPTS.entries()) {
  await S(`const p = S.getState().projects.find((x) => x.id === ${JSON.stringify(pid)}); await R.sendRequest({ projectId: p.id, promptHtml: ${JSON.stringify(pr)}, settings: { ...p.settings, mode: 'text_to_video' }, assets: [] }, { warn: (m) => { (window.__wcWarn = window.__wcWarn || []).push(String(m)); } }); return 1;`);
  await sleep(300 + i * 50);
}
await S(`S.getState().addMessage(${JSON.stringify(pid)}, { role: 'system', content: '영상 생성 실패', status: 'failed', error: 'not valid ${LONG_URL}' }); return 1;`);
let cards = 0;
for (let i = 0; i < 90; i++) { cards = await S(`return S.getState().projects.find((x) => x.id === ${JSON.stringify(pid)}).messages.filter((m) => m.role === 'system' && (m.status === 'succeeded' || m.status === 'failed')).length;`); if (cards >= PROMPTS.length + 1) break; await sleep(1000); }
ok('0 최악의 값 채움 — 프로젝트 이름 8개 · 긴 파일 이름 레퍼런스 3개 · 카드(받음 4 + 실패 1)', cards >= PROMPTS.length + 1, { cards });
// 두 모델 동시 생성 칸도 켠 상태로(모델 칸 둘 · SOTA 배지 둘)
await S(`S.getState().setDual(${JSON.stringify(pid)}, 'happywan-prime'); return 1;`);
// 화면 밖 카드는 앱이 배치를 건너뛴다(content-visibility — README '알아낸 것') — 모두 그리게 한다
await main.ev(`(() => { const st = document.createElement('style'); st.textContent = '* { content-visibility: visible !important; }'; document.head.append(st); return 1; })()`);
const setup = await install(main);
ok('0 측정 준비 — 스타일시트 · 글꼴이 다 들어옴', !setup.lostSheets.length && !setup.lostFonts.length, setup);

// ── 1. 구역 × 창 크기 × 밝음/어두움 ──
// 구역은 화면 짜임으로 찾는다(시험용 표시를 앱에 넣지 않음). 못 찾으면(짜임이 바뀜) 실패로 알린다.
const REGIONS = { '왼쪽 목록': '#root > div > div:first-child', '채팅': '[data-pane-slot]', '설정': '#root > div > div:last-child' };
const SIZES = [[900, 600], [1400, 900], [1920, 1080]];   // 앱 최소 창 · 기본 창(electron/main.cjs) · 큰 화면
// 일부러 자른 자리(이유 필수). rule + 위치(locator) 또는 글(sentence) 에 맞는 정규식.
const open = [], held = [], gone = [];
// gstack 은 펼쳐 볼 길을 <details> · aria-controls 로만 세지만, 우리 앱은 title(올리면 뜨는 글) · 펼치기 단추도 쓴다 — 그 자리만 적는다.
const WAIVE = [
  { name: '채팅', rule: 'text-clipped', at: /> h1\.min-w-0/, why: '채팅 맨 위 프로젝트 이름 — title 로 전체 이름(ChatArea h1)' },
  { name: '채팅', rule: 'text-clipped', at: /div\.flex\.items-start > div\.flex-1\.min-w-0/, why: '카드 프롬프트 한 줄 미리보기 — 옆 ▾ 펼치기 단추로 전체(ChatArea 프롬프트 줄)' },
  { name: '왼쪽 목록', rule: 'text-clipped', at: /span\.tru/, why: '사이드바 프로젝트 · 폴더 이름 말줄임 — title 로 전체 이름(12/20 고침, 아래 2번이 title 을 직접 확인)' },
];
// 알려진 것 — 고칠 것이지만 아직 안 고친 자리(날짜 · 까닭 필수). 실패로 치지 않고 따로 찍는다. 고치면 지운다.
const KNOWN = [
  // 12/20 첫 실행에 사이드바 이름(title 없음)이 여기 있었다 — 같은 날 고쳐 WAIVE 로 옮김
];
const match = (list, f, name) => list.find((w) => w.name === name && w.rule === f.rule && (w.at.test(f.locator) || w.at.test(f.sentence)));
const known = [];
const sort = (f, x) => (match(WAIVE, f, x.name) ? held : match(KNOWN, f, x.name) ? known : open).push(x);
for (const theme of ['light', 'dark']) {
  await S(`S.getState().setTheme(${JSON.stringify(theme)}); return 1;`);
  for (const [w, h] of SIZES) {
    await main.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false }); await sleep(600);
    for (const [name, sel] of Object.entries(REGIONS)) {
      const r = await measure(main, sel);
      if (r.status !== 'measured' || !r.matched) { gone.push({ theme, w, name, code: r.code, detail: r.detail }); continue; }
      for (const f of r.findings) sort(f, { theme, w, name, line: describe(f) });
    }
  }
}
// ── 2. 모델 목록을 펼친 상태(목록 · SOTA 배지 · 회사 묶음 제목) ──
await main.send('Emulation.setDeviceMetricsOverride', { width: 1400, height: 900, deviceScaleFactor: 1, mobile: false }); await sleep(400);
for (const theme of ['light', 'dark']) {
  await S(`S.getState().setTheme(${JSON.stringify(theme)}); return 1;`);
  // 단추는 열기/닫기를 오간다 — 이미 열려 있으면 누르지 않는다(12/20 첫 실행: 어두움 차례에 닫아 버림)
  const opened = await main.ev(`(() => { if (document.querySelector('[role="listbox"]')) return 1; const b = document.querySelector('button[aria-haspopup="listbox"]'); if (!b) return 0; b.click(); return 1; })()`);
  await sleep(500);
  const r = opened ? await measure(main, '[role="listbox"]') : { status: 'incomplete', code: 'NO_BUTTON', matched: 0, findings: [] };
  if (r.status !== 'measured' || !r.matched) gone.push({ theme, w: 1400, name: '모델 목록', code: r.code, detail: r.detail });
  else for (const f of r.findings) sort(f, { theme, w: 1400, name: '모델 목록', line: describe(f) });
  await main.ev(`(() => { if (document.querySelector('[role="listbox"]')) document.querySelector('button[aria-haspopup="listbox"]')?.click(); return 1; })()`); await sleep(400);
}
await main.send('Emulation.clearDeviceMetricsOverride');
await S(`S.getState().setTheme('light'); return 1;`);

// ── 3. 말줄임된 이름은 올리면 전체 이름 — gstack 은 title 을 '펼쳐 볼 길'로 안 세서, 우리가 직접 본다(WAIVE 의 근거) ──
const cut = JSON.parse(await main.ev(`JSON.stringify([...document.querySelectorAll('#root > div > div:first-child .truncate'), ...document.querySelectorAll('h1.truncate')]
  .filter((e) => e.getBoundingClientRect().width && e.scrollWidth > e.clientWidth + 1)
  .map((e) => ({ text: e.textContent.trim().slice(0, 40), title: e.getAttribute('title') === e.textContent })))`));
ok('3 사이드바 · 채팅 제목에서 잘린 이름은 모두 title = 전체 이름(올리면 뜸)', cut.length >= 3 && cut.every((c) => c.title), cut);
ok('1 구역을 다 찾음(왼쪽 목록 · 채팅 · 설정 × 창 3 × 밝음/어두움 · 모델 목록 펼침)', !gone.length, gone);
const uniq = (a) => [...new Map(a.map((x) => [x.name + '|' + x.line, x])).values()];
// 확인 detail 은 600자에서 잘리므로 찾은 것은 한 줄씩 따로 찍는다(같은 자리 · 같은 글은 한 번, 어느 창 · 색에서 났는지 모아서)
const group = (a) => { const m = new Map(); for (const x of a) { const k = x.name + '|' + x.line.replace(/\d+(\.\d+)?px/g, 'Npx'); const g = m.get(k) || { name: x.name, line: x.line, at: new Set() }; g.at.add(x.theme + ' ' + x.w); m.set(k, g); } return [...m.values()]; };
for (const g of group(open)) console.log(`  고칠것 [${g.name}] (${[...g.at].join(', ')}) ${g.line}`);
for (const g of group(known)) console.log(`  알려진것 [${g.name}] (${[...g.at].join(', ')}) ${g.line}`);
for (const g of group(held)) console.log(`  건너뜀 [${g.name}] (${[...g.at].join(', ')}) ${g.line}`);
ok('1 글자 잘림 · 겹침 · 넘침 · 줄 간격 — 고칠 것 없음(일부러 자른 자리는 WAIVE)', !open.length, { 고칠것: uniq(open).slice(0, 40).map((x) => `[${x.theme} ${x.w}px ${x.name}] ${x.line}`), 건너뜀: uniq(held).length });
await done();
