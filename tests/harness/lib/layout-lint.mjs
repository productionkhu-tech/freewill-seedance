// 화면 배치 검사(12/20) — gstack design-lint 의 '앱 구역' 측정(vendor/gstack/render-probe-app.ts, MIT)을 우리 CDP 화면에서 돌린다.
// 가져온 파일은 손대지 않는다(고칠 것은 이 파일에서). 그 파일은 다른 파일에 기대지 않는 화면 쪽 함수 모음이라
// TypeScript → JS 로 바꿔(저장소의 typescript) window.__gstackLintApp 에 심고, 구역(within)마다 P.measure 를 부른다.
// 재는 것(규칙 이름은 gstack 그대로):
//   section-overflow  구역 안 요소가 창 오른쪽을 넘거나(스크롤 칸 밖) 내용이 제 칸보다 넓음
//   text-clipped      (fullHouse) 넘침을 숨기는 칸(말줄임 포함)에 글자가 1px 넘게 잘림 — 펼쳐 볼 길(title 등)이 없을 때
//   text-overlap      (fullHouse) 다른 요소의 글자 줄끼리 2px 넘게 겹침
//   row-crowding · copy-flush-under-list · note-in-row-weight · small-hit-area  목록 줄 간격 · 작은 누를 곳(480px 이하)
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import crypto from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.join(HERE, '..', 'vendor', 'gstack', 'render-probe-app.ts');

let probe = null;
async function load() {
  if (probe) return probe;
  const src = fs.readFileSync(SRC, 'utf8');
  const js = ts.transpileModule(src, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText;
  const f = path.join(os.tmpdir(), `fw-layout-probe-${crypto.createHash('sha1').update(js).digest('hex').slice(0, 10)}.mjs`);
  if (!fs.existsSync(f)) fs.writeFileSync(f, js);
  probe = await import(pathToFileURL(f).href);
  return probe;
}

/** 화면에 측정 함수를 심는다(화면을 새로 고치면 다시). quiet=true 면 gstack 의 준비 단계(전환 효과 끄기 · 애니메이션 끝내기 · 글꼴 기다림)도 한다. */
export async function install(main, { quiet = true } = {}) {
  const p = await load();
  await main.ev(p.appInstallScript());
  if (!quiet) return { lostSheets: [], lostFonts: [] };
  return JSON.parse(await main.ev(p.appProbeScript('P.setup(P)')));
}

/**
 * 한 구역을 잰다. within = CSS 선택자(그 구역). fullHouse = 잘림 · 겹침까지(긴 이름 · 많은 카드를 채운 상태에서 쓴다).
 * 돌려줌: { status: 'measured'|'incomplete', code?, detail?, matched, lists, findings: [{ rule, sentence, locator, measured, threshold }] }
 */
export async function measure(main, within, { fullHouse = true, waitFor = null, readyMs = 3000 } = {}) {
  const p = await load();
  const args = { within, expect: null, explicitWait: true, readyMs, fullHouse, waitFor };
  const r = JSON.parse(await main.ev(p.appProbeScript(`P.measure(P, ${JSON.stringify(args)})`)));
  if (r && r.error) throw new Error(`배치 측정 오류(${within}): ${r.error}\n${r.stack || ''}`);
  return r;
}

/** 찾은 것을 한 줄씩(사람이 읽는 글). */
export const describe = (f) => `${f.rule} — ${f.sentence} @ ${f.locator}`;
