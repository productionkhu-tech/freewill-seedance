// 앱을 띄우지 않는 확인 — 타입(기준 목록과 같은지 · 개수가 아니라 줄로) · 게이트웨이.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { HARNESS, REPO } from './app.mjs';

const run = (args, cwd = REPO) => new Promise((r) => {
  let out = '';
  const p = spawn(process.execPath, args, { cwd, windowsHide: true });
  p.stdout.on('data', (x) => { out += x; }); p.stderr.on('data', (x) => { out += x; });
  p.on('close', (code) => r({ code, out }));
});
const BASE = path.join(HARNESS, 'types', 'baseline.txt');
/** 타입 오류가 기준 목록과 같은가(새로 생기거나 사라진 줄을 말한다). 줄 번호는 뺀다. --update 면 기준을 다시 쓴다. */
export async function types({ update = false } = {}) {
  const t0 = Date.now();
  const cfg = path.join(HARNESS, 'types', 'tsconfig.json');
  const { out } = await run([path.join(REPO, 'node_modules', 'typescript', 'bin', 'tsc'), '-p', cfg]);
  const now = out.split(/\r?\n/).filter((l) => /error TS\d+/.test(l)).map((l) => l.replace(/^(\.\.\/)+/, '').replace(/\(\d+,\d+\)/, '')).sort();
  if (update) { fs.writeFileSync(BASE, `${now.join('\n')}\n`); return { pass: true, ok: now.length, fail: 0, sec: 0, note: `기준을 다시 씀 ${now.length}줄` }; }
  const was = fs.readFileSync(BASE, 'utf8').split(/\r?\n/).filter(Boolean);
  const left = [...was], fresh = [];
  for (const l of now) { const i = left.indexOf(l); if (i >= 0) left.splice(i, 1); else fresh.push(l); }
  return { pass: !fresh.length, ok: now.length - fresh.length, fail: fresh.length, sec: Math.round((Date.now() - t0) / 1000), note: `${now.length}개(기준 ${was.length})${fresh.length ? ` · 새 오류: ${fresh.slice(0, 3).join(' | ').slice(0, 300)}` : ''}${left.length ? ` · 사라짐 ${left.length}` : ''}` };
}
// Atlas Cloud(개인판 26.12.9~) — 앱이 만드는 요청을 원본 스키마에 대 본다(앱을 띄우지 않음 · 2초).
export async function atlas() {
  const t0 = Date.now();
  const { code, out } = await run([path.join(REPO, 'node_modules', 'tsx', 'dist', 'cli.mjs'), path.join(HARNESS, 'atlas', 'payload-check.ts')]);
  const m = /통과 (\d+) 실패 (\d+)/.exec(out);
  const ok = m ? +m[1] : 0, fail = m ? +m[2] : 1;
  return { pass: code === 0 && ok > 0 && !fail, ok, fail, sec: Math.round((Date.now() - t0) / 1000), note: (out.split(/\r?\n/).find((l) => /원본 스키마/.test(l)) || out.slice(-300)).trim() };
}
// Atlas Cloud 끝까지 — 개인판 앱(개발 실행)을 가짜 Atlas 에 붙여(슬롯 9) 키 · 토글 · 모드별 요청 · 초안 → 본편 · 오류를 본다(약 2분).
export async function atlasE2e() {
  const t0 = Date.now();
  const { code, out } = await run([path.join(HARNESS, 'atlas', 'e2e.mjs')]);
  const ok = (out.match(/^ok {2}/gm) || []).length, fail = (out.match(/^FAIL/gm) || []).length;
  return { pass: code === 0 && ok > 0 && !fail, ok, fail, sec: Math.round((Date.now() - t0) / 1000), note: fail ? out.split(/\r?\n/).filter((l) => /^FAIL|^STOP/.test(l)).slice(0, 3).join(' | ').slice(0, 400) : `확인 ${ok}개` };
}
// MiniMax(26.12.12~) — 앱이 만드는 요청을 가짜 MiniMax 와 같은 규칙(문서)에 대 보고 응답 · 오류 바꾸기를 본다(앱을 띄우지 않음 · 2초).
export async function mmPayload() {
  const t0 = Date.now();
  const { code, out } = await run([path.join(REPO, 'node_modules', 'tsx', 'dist', 'cli.mjs'), path.join(HARNESS, 'minimax', 'payload-check.ts')]);
  const m = /통과 (\d+) 실패 (\d+)/.exec(out);
  const ok = m ? +m[1] : 0, fail = m ? +m[2] : 1;
  return { pass: code === 0 && ok > 0 && !fail, ok, fail, sec: Math.round((Date.now() - t0) / 1000), note: (out.split(/\r?\n/).find((l) => /문서 규칙/.test(l)) || out.slice(-300)).trim() };
}
// Kling(26.12.15~) — 앱이 만드는 요청을 문서 규칙(fakes/kling-rules.mjs — 앱 코드를 안 읽고 문서표를 옮긴 것)에 대 보고, 응답 · 시트 값 · 오류 문구를 본다(앱을 띄우지 않음 · 몇 초).
export async function klPayload() {
  const t0 = Date.now();
  const { code, out } = await run([path.join(REPO, 'node_modules', 'tsx', 'dist', 'cli.mjs'), path.join(HARNESS, 'kling', 'payload-check.ts')]);
  const m = /통과 (\d+) 실패 (\d+)/.exec(out);
  const ok = m ? +m[1] : 0, fail = m ? +m[2] : 1;
  return { pass: code === 0 && ok > 0 && !fail, ok, fail, sec: Math.round((Date.now() - t0) / 1000), note: (out.split(/\r?\n/).find((l) => /문서 규칙/.test(l)) || out.slice(-300)).trim() };
}
// FLUX(BFL, 26.12.25~) — 앱이 만드는 요청을 문서 규칙(fakes/flux-rules.mjs) · 공식 스키마(flux/openapi-31.json)에 대 보고, 응답 · 시트 값 · 과금 판정 · 오류 문구를 본다(앱을 띄우지 않음 · 몇 초).
export async function flPayload() {
  const t0 = Date.now();
  const { code, out } = await run([path.join(REPO, 'node_modules', 'tsx', 'dist', 'cli.mjs'), path.join(HARNESS, 'flux', 'payload-check.ts')]);
  const m = /통과 (\d+) 실패 (\d+)/.exec(out);
  const ok = m ? +m[1] : 0, fail = m ? +m[2] : 1;
  return { pass: code === 0 && ok > 0 && !fail, ok, fail, sec: Math.round((Date.now() - t0) / 1000), note: (out.split(/\r?\n/).find((l) => /문서 규칙/.test(l)) || out.slice(-300)).trim() };
}
// Muse Video 2(메타, 26.12.25~) — 앱이 만드는 요청을 문서 규칙(fakes/muse-rules.mjs)에 대 보고, 응답 · 시트 값 · 과금 판정 · 오류 문구 · 키를 붙일 주소 · 영상 맞춤(ffmpeg 를 정말 돌림)을 본다(앱을 띄우지 않음 · 십몇 초).
export async function mtPayload() {
  const t0 = Date.now();
  const { code, out } = await run([path.join(REPO, 'node_modules', 'tsx', 'dist', 'cli.mjs'), path.join(HARNESS, 'meta', 'payload-check.ts')]);
  const m = /통과 (\d+) 실패 (\d+)/.exec(out);
  const ok = m ? +m[1] : 0, fail = m ? +m[2] : 1;
  return { pass: code === 0 && ok > 0 && !fail, ok, fail, sec: Math.round((Date.now() - t0) / 1000), note: (out.split(/\r?\n/).find((l) => /문서 규칙/.test(l)) || out.slice(-300)).trim() };
}
// MiniMax 개인판 끝까지 — 개인판 앱(슬롯 10)을 가짜 MiniMax 에 붙여 내 키 · 보내기 · 받기 · 두 번 누름 · Atlas 길 막기를 본다(약 2분).
export async function mmPersonal() {
  const t0 = Date.now();
  const { code, out } = await run([path.join(HARNESS, 'minimax', 'e2e-personal.mjs')]);
  const ok = (out.match(/^ok {2}/gm) || []).length, fail = (out.match(/^FAIL/gm) || []).length;
  return { pass: code === 0 && ok > 0 && !fail, ok, fail, sec: Math.round((Date.now() - t0) / 1000), note: fail ? out.split(/\r?\n/).filter((l) => /^FAIL|^STOP/.test(l)).slice(0, 3).join(' | ').slice(0, 400) : `확인 ${ok}개` };
}
// HappyWan(알리바바) 오류 → 사람 말(26.12.12~) — 알리바바 오류 표의 코드를 하나씩 넣어 본다. 회사판 · 개인판 문구 둘 다(앱을 띄우지 않음 · 몇 초).
export async function hwErrors() {
  const t0 = Date.now();
  const one = (edition) => new Promise((r) => {
    let out = '';
    const p = spawn(process.execPath, [path.join(REPO, 'node_modules', 'tsx', 'dist', 'cli.mjs'), path.join(HARNESS, 'errors', 'happywan.ts')], { cwd: REPO, windowsHide: true, env: { ...process.env, EDITION: edition } });
    p.stdout.on('data', (x) => { out += x; }); p.stderr.on('data', (x) => { out += x; });
    p.on('close', (code) => r({ code, out }));
  });
  const rs = [await one('company'), await one('personal')];
  let ok = 0, fail = 0;
  for (const { code, out } of rs) { const m = /통과 (\d+) \/ (\d+)/.exec(out); if (m) { ok += +m[1]; fail += +m[2] - +m[1]; } if (code !== 0 && !fail) fail = 1; }
  return { pass: rs.every((x) => x.code === 0) && ok > 0 && !fail, ok, fail, sec: Math.round((Date.now() - t0) / 1000), note: fail ? rs.map((x) => x.out).join(' ').split(/\r?\n/).filter((l) => /✗/.test(l)).slice(0, 3).join(' | ').slice(0, 400) : `코드 ${ok / 2}개 × 회사 · 개인` };
}
export async function gateway() {
  const t0 = Date.now();
  const { code, out } = await run([path.join(REPO, 'worker', 'gateway.test.mjs')]);
  const ok = (out.match(/^\s*PASS/gm) || []).length, fail = (out.match(/^\s*FAIL/gm) || []).length;
  return { pass: code === 0 && ok > 0 && !fail, ok, fail, sec: Math.round((Date.now() - t0) / 1000), note: `통과 ${ok} 실패 ${fail}` };
}
