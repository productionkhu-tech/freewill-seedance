// 메타 Muse Video 2 요청 · 응답 · 영상 맞춤 확인(26.12.25~) — 앱을 띄우지 않는다(돈 안 듦 · 십몇 초).
//   ① src/lib/meta.ts mtPayload(화면) → mtSendBody · mtFinish(서버)가 만드는 몸통을 문서 규칙(fakes/muse-rules.mjs — 앱 코드를 안 읽고 문서를 옮긴 것)에 하나하나 대 본다:
//      모드 × 비율 × 길이 × 해상도 × 레퍼런스 수. 만들면 규칙을 지켜야 하고, 보낼 수 있는 조합을 앱이 막으면 안 된다.
//   ② 프롬프트 태그 · ③ 비율 · 편집 길이 · ④ 응답 바꾸기 · ⑤ 오류 · 과금 판정 · 키를 붙일 주소 · ⑥ 사람 말 · ⑦ 영상 맞춤(transcode.ts — 앱에 든 ffmpeg 로 정말 돌린다).
// 실행: node_modules/.bin/tsx tests/harness/meta/payload-check.ts  (verify.mjs 의 units mt-payload 가 부른다)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { mtPayload, mtSendBody, mtFinish, mtRatioFor, mtPromptText, mtContentUrlOk, mtContentUrl, mtNormalize, mtEditSec, mtErrorMessage, mtErrorCode, mtKeyBad, mtCreateCharged, mtIsJob, MT_SIZE, MT_MODEL_RE, MT_TASK_RE } from '../../../src/lib/meta';
import { mtErrorText, translateError } from '../../../src/lib/translate-error';
import { ffmpegPath, probeFit, fitsAsIs, fitVideo } from '../../../transcode';
// @ts-ignore — 가짜 서버와 같은 규칙(JS)
import { museInvalid, museVideosInvalid, MUSE_SIZES } from '../fakes/muse-rules.mjs';

let pass = 0, fail = 0;
const fails: string[] = [];
const ok = (cond: boolean, name: string, detail: unknown = '') => { if (cond) pass++; else { fail++; fails.push(`${name}${detail ? ' — ' + (typeof detail === 'string' ? detail : JSON.stringify(detail)) : ''}`); } };
const M = 'muse-video-2.0';
const content = (i: number, v: number, a: number, text = '바다'): any[] => [{ type: 'text', text },
  ...Array.from({ length: i }, (_, k) => ({ type: 'image_url', image_url: { url: `https://r2/i${k}.png` } })),
  ...Array.from({ length: v }, (_, k) => ({ type: 'video_url', video_url: { url: `https://r2/v${k}.mp4` } })),
  ...Array.from({ length: a }, (_, k) => ({ type: 'audio_url', audio_url: { url: `https://r2/a${k}.wav` } }))];

// ── ① 조합 ── 보내야 하는 조합인지는 문서 값으로 여기서 따로 정한다(앱 코드를 안 본다).
let made = 0, refused = 0;
const COUNTS: [number, number, number][] = [[0, 0, 0], [1, 0, 0], [20, 0, 0], [21, 0, 0], [0, 1, 0], [2, 1, 1], [0, 5, 0], [0, 6, 0], [3, 0, 5], [0, 0, 1], [0, 0, 6], [4, 2, 0]];
for (const mode of ['text_to_video', 'image_to_video_first', 'image_to_video_first_last', 'multimodal_reference', 'edit_video', 'extend_video'])
  for (const ratio of ['adaptive', '16:9', '9:16', '4:3', '3:4', '1:1', '21:9', 'DCI'])
    for (const duration of [-1, 3, 4, 4.5, 10, 30, 31]) for (const resolution of ['480p', '720p', '1080p'])
      for (const [i, v, a] of COUNTS) {
        const follow = mode === 'edit_video' || mode === 'extend_video', tag = `${mode} ${ratio} ${duration} ${resolution} ${i}/${v}/${a}`;
        const want = resolution === '720p' && i <= 20 && v <= 5 && a <= 5
          && (mode === 'text_to_video' ? i + v + a === 0 : mode === 'multimodal_reference' ? i + v + a > 0 : follow ? v === 1 : false)
          && (follow || ratio in MUSE_SIZES) && (mode === 'edit_video' || (Number.isInteger(duration) && duration >= 4 && duration <= 30));
        const p = mtPayload({ model: M, mode, ratio, duration, resolution }, content(i, v, a), Array(v).fill(5));
        ok(!!p.body === want, want ? '보낼 수 있는데 막음' : '못 보내는데 만듦', `${tag}: ${p.error || ''}`);
        if (!p.body) { refused++; ok(!!p.error && /[가-힣]/.test(p.error), '막은 까닭이 한국어', tag); continue; }
        const s = mtSendBody(M, { ...p.body, project: '시험', project_id: 'EVK', junk: 1 });
        ok(!!s.send && !('junk' in s.send) && !('project' in s.send), '서버가 앱 칸을 뗀다', `${tag}: ${s.error || ''}`); if (!s.send) continue;
        const f = mtFinish(s.send, !!s.follow, (s.videos || []).map((u) => ({ url: u + '-fit', ratio: '9:16', sec: 5 })));
        ok(!!f.send, '서버 마무리', `${tag}: ${f.error || ''}`); if (!f.send) continue;
        made++;
        const e = museInvalid(f.send); ok(!e, '문서 규칙', `${tag}: ${e?.error.message}`);
        ok(!follow || f.send.ratio === '9:16', '편집 · 이어 만들기의 비율은 넣은 영상', tag);
        ok(mode !== 'edit_video' || f.send.duration === 5, '편집 길이는 원본', tag);
        ok(f.req!.refs === i + v + a && f.req!.inSec === v * 5 && f.req!.dur === f.send.duration, '시트 값', { tag, r: f.req });
        ok(JSON.stringify([...(f.send.reference_videos || []), ...(f.send.previous_video ? [f.send.previous_video] : [])].map((x: any) => x.video_url)) === JSON.stringify(Array.from({ length: v }, (_, k) => `https://r2/v${k}.mp4-fit`)), '맞춘 주소로 바뀜 · 순서 그대로', tag);
      }
ok(made > 100 && refused > 1000, '조합 수', { made, refused });
const base = { model: M, mode: 'multimodal_reference', ratio: '16:9', duration: 10, resolution: '720p' };
const no = (p: any, name: string, re: RegExp) => ok(!p.body && re.test(p.error || ''), name, p.error);
no(mtPayload(base, content(0, 2, 0), [3, 10]), '3초 영상 → 막음', /4초 이상/);
no(mtPayload(base, content(0, 3, 0), [11, 11, 11]), '합계 33초 → 막음', /30초까지/);
ok(!!mtPayload(base, content(0, 2, 0), [15.04, 15.04]).body, '합계 30.08초 → 보냄(서버가 끝을 깎는다)');
no(mtPayload({ ...base, mode: 'edit_video' }, content(0, 1, 0), [0]), '편집할 영상 길이를 모름 → 막음', /길이를 읽지/);
no(mtPayload(base, content(1, 0, 0, '[Image 2] 가 걷는다'), []), '없는 번호를 부름 → 막음', /@Image2/);
no(mtPayload(base, [{ type: 'text', text: 'x' }, { type: 'image_url', image_url: { url: 'asset://asset-1' } }], []), 'asset:// → 막음', /주소/);
no(mtPayload({ ...base, mode: 'text_to_video' }, content(0, 0, 0, 'x'.repeat(32001)), []), '32,001자 → 막음', /32,000자/);
no(mtPayload({ ...base, model: 'muse-video-1.1' }, content(1, 0, 0), []), '모르는 모델 → 막음', /모델/);
// 화면을 거치지 않은 요청 — 서버가 막는다
const good = { prompt: 'x', duration: 5, ratio: '16:9', resolution: '720p' };
const svNo = (b: any, name: string, re: RegExp) => { const r = mtSendBody(M, b); ok(!r.send && re.test(r.error || ''), `서버: ${name}`, r.error); };
svNo({ ...good, prompt: ' ' }, '빈 프롬프트', /비어/); svNo({ ...good, duration: 'auto' }, "'auto' 길이", /길이/); svNo({ ...good, duration: 31 }, '31초', /길이/); svNo({ ...good, ratio: '5:4' }, '없는 비율', /비율/);
svNo({ ...good, resolution: '1080p' }, '1080p', /720p/); svNo({ ...good, ratio: 'auto' }, '따를 영상 없는 auto', /비율을 따를/); svNo({ ...good, reference_images: [{ image_url: 'asset://a' }] }, 'asset://', /모양/); svNo(null, '몸통 없음', /비어/);
svNo({ ...good, reference_videos: [{ video_url: 'https://a/1' }], previous_video: { video_url: 'https://a/2' } }, '앞 영상 + 레퍼런스 영상', /앞 영상 하나/); svNo({ ...good, reference_images: 'x' }, '배열 아님', /모양/);
{ const s = mtSendBody(M, { ...good, previous_video: { video_url: 'https://a/2' }, ratio: '16:9' }); ok(!!mtFinish(s.send, !!s.follow, [{ url: 'u', ratio: '9:16', sec: 5 }]).error, '이어 만들기인데 앞 영상과 비율이 다름 → 막음'); }
// 가짜 규칙 자체가 거르는가(헛통과 막기)
const okBody = { model: M, prompt: 'x', duration: 5, ratio: '16:9', resolution: '720p' };
ok(!museInvalid(okBody), '규칙: 맞는 몸통은 받음');
for (const [n, b] of [['모르는 칸', { ...okBody, seconds: 5 }], ['auto 비율', { ...okBody, ratio: 'auto' }], ['3초', { ...okBody, duration: 3 }], ['1080p', { ...okBody, resolution: '1080p' }], ['없는 태그', { ...okBody, prompt: '@Image1' }], ['소문자 태그', { ...okBody, prompt: '@image1' }], ['사진 21', { ...okBody, reference_images: Array(21).fill({ image_url: 'https://a' }) }], ['딴 모델', { ...okBody, model: 'muse-video-9' }]] as [string, any][]) ok(!!museInvalid(b), `규칙: ${n} 거절`);
const vi = { width: 1280, height: 720, fps: 24, sec: 5, rotate: 0, bytes: 1000 };
ok(!museVideosInvalid([vi], okBody), '규칙: 맞는 영상은 받음');
for (const [n, v] of [['1080p', { ...vi, width: 1920, height: 1080 }], ['23.976fps', { ...vi, fps: 24000 / 1001 }], ['회전', { ...vi, rotate: 90 }], ['3.9초', { ...vi, sec: 3.9 }], ['30.1초', { ...vi, sec: 30.1 }], ['51MiB', { ...vi, bytes: 51 * 1048576 }]] as [string, any][]) ok(!!museVideosInvalid([v], okBody), `규칙: ${n} 영상 거절`);

// ── ② 프롬프트 · ③ 비율 · 길이 ──
ok(mtPromptText('[Image 1] 과 [Image 12] 가 [Video 1] 처럼 [Audio 3]') === '@Image1 과 @Image12 가 @Video1 처럼 @Audio3', '태그 → @ImageN');
ok(mtPromptText('[Image 1]2명이 [Image 2]a [Image 3][Video 1]과 [Image 4]') === '@Image1 2명이 @Image2 a @Image3@Video1과 @Image4', '태그 바로 뒤의 숫자 · 영문은 번호에 붙지 않는다', mtPromptText('[Image 1]2명이 [Image 2]a [Image 3][Video 1]과 [Image 4]'));
ok(mtPromptText('[Image 1] and [Video 1]', 'extend_video') === '@Image1 and the previous video' && mtPromptText('[Imagine 1]') === '[Imagine 1]', '이어 만들기의 앞 영상 · 태그 아닌 대괄호');
for (const [w, h, want] of [[1920, 1080, '16:9'], [1280, 704, '16:9'], [1470, 630, '21:9'], [2560, 1080, '21:9'], [4096, 2160, ''], [608, 1080, '9:16'], [1080, 1350, ''], [640, 640, '1:1'], [1440, 1080, '4:3'], [864, 1152, '3:4'], [0, 1, '']] as [number, number, string][]) ok(mtRatioFor(w, h) === want, `비율 ${w}x${h} → ${want || '없음'}`, mtRatioFor(w, h));
for (const k of Object.keys(MUSE_SIZES)) ok(MT_SIZE[k]?.join('x') === (MUSE_SIZES as any)[k] && mtRatioFor(...MT_SIZE[k]) === k, `크기표 ${k}`);
for (const [src, want] of [[3.98, 4], [4, 4], [4.25, 4], [4.3, 5], [7.375, 8], [10.04, 10], [29.9, 30], [30.1, 30]]) ok(mtEditSec(src) === want, `편집 길이 ${src} → ${want}`, String(mtEditSec(src)));

// ── ④ 응답 ──
const U = 'https://api.meta.ai/v1/videos/video_abc123/content', req = { dur: 10, ratio: '16:9', refs: 2, inSec: 5 };
const N = (j: any, r: any = req) => mtNormalize({ id: 'video_abc123', ...j }, M, U, r);
{ const n = N({ status: 'completed', size: '1280x720', seconds: '12', completed_at: 1797465655 }); ok(n.status === 'succeeded' && n.content.video_url === U && n.hw.outSec === 12 && n.hw.inSec === 5 && n.hw.refs === 2 && n.hw.endAt === 1797465655000 && n.ratio === '16:9' && n.resolution === '720p', '성공 → 주소 · 시트 값(만든 초 = 답의 seconds)', n); }
ok(N({ status: 'completed' }).hw.outSec === 10 && !N({ status: 'completed' }, null).hw, 'seconds 없음 → 보낸 값 · 보낸 값도 모르면 시트 줄을 안 만듦');
ok(N({ status: 'queued' }).status === 'queued' && N({ status: 'in_progress' }).status === 'running' && N({ status: '처음 보는 상태' }).status === 'running' && !N({ status: 'in_progress' }).hw, '진행 상태 · 모르는 상태는 진행 중');
{ const n = N({ status: 'failed', error: { code: 'content_policy_violation', message: 'blocked', block_reasons: [{ content_type: 'video', rule: 'x' }] } }); ok(n.status === 'failed' && n.error.code === 'mttask_content_policy_violation' && /blocked \[video\]/.test(n.error.message) && !('charged' in n) && !n.hw, '실패 → 까닭 · 과금 없음이라고 말하지 않음(문서에 없음)', n); }
ok(mtIsJob({ id: 'video_abc123', status: 'failed' }, 'video_abc123') && !mtIsJob({ status: 'failed' }, 'video_abc123') && !mtIsJob({ id: 'other', status: 'completed' }, 'video_abc123') && !mtIsJob({ id: 'video_abc123', status: 'odd' }, 'video_abc123') && !mtIsJob(null, 'x'), '그 작업의 답인지 가리기');

// ── ⑤ 오류 · 과금 · 주소 ──
ok(mtErrorMessage({ error: { message: 'must be 4 to 30', param: 'duration' } }) === 'duration: must be 4 to 30' && mtErrorMessage({ error: 'x' }) === 'x' && mtErrorMessage(null) === '' && mtErrorCode({ error: { code: 'rate_limit_exceeded' } }) === 'rate_limit_exceeded' && mtErrorCode({ error: { code: null } }) === '', '오류 글 · 코드 읽기');
ok([400, 401, 402, 403, 404, 422, 429].every((s) => mtCreateCharged(s) === 'none') && [200, 408, 500, 502, 503].every((s) => mtCreateCharged(s) === 'unknown'), '4xx(408 빼고) = 과금 없음 · 5xx · 408 · 번호 없는 200 = 모름');
ok(mtKeyBad(401) && !mtKeyBad(403) && !mtKeyBad(402), '키가 틀렸다는 답은 401 만');
ok(mtContentUrlOk(U) && mtContentUrl('https://api.meta.ai', 'video_abc123') === U, '결과 주소');
for (const bad of ['https://api.meta.ai.evil.com/v1/videos/video_abc123/content', 'https://evil.com/v1/videos/video_abc123/content', 'http://api.meta.ai/v1/videos/video_abc123/content', `${U}?x=1`, `${U}#a`, 'https://u:p@api.meta.ai/v1/videos/video_abc123/content', 'https://api.meta.ai:8443/v1/videos/video_abc123/content', 'https://api.meta.ai/v1/files/video_abc123/content', 'https://api.meta.ai/v1/videos/../files/x/content', 'https://api.meta.ai/v1/videos/video_abc123', '', null]) ok(!mtContentUrlOk(bad), '키가 나가면 안 되는 주소', String(bad));
ok(!mtContentUrlOk('http://127.0.0.1:3946/v1/videos/video_abc123/content') && mtContentUrlOk('http://127.0.0.1:3946/v1/videos/video_abc123/content', 'http://127.0.0.1:3946') && !mtContentUrlOk(U, 'http://127.0.0.1:3946'), '가짜 서버는 그 주소를 켰을 때만');
ok(MT_TASK_RE.test('video_abc123') && !MT_TASK_RE.test('../x') && !MT_TASK_RE.test('a?b=c&d') && MT_MODEL_RE.test(M) && !MT_MODEL_RE.test('muse-video-2.0x'), '작업 번호 · 모델 이름');

// ── ⑥ 사람 말 ──
const korean = (s: string) => /[가-힣]/.test(s) && !/undefined|\[object/.test(s);
for (const [e, re] of [['mt_billing_not_configured: Billing is not configured', /결제/], ['mt_402: x', /결제/], ['mt_invalid_api_key: Incorrect API key', /키/], ['mt_rate_limit_exceeded: slow', /분당 요청 한도/], ['mt_content_policy_violation: denied', /검수/], ['mt_400: duration: must be', /받지 않았어요/], ['mt_500: err', /작업이 생겼는지 몰라요/], ['mt_200: 번호 없음', /작업 번호 없이/],
  ['mttask_content_policy_violation: blocked', /검수/], ['mttask_generation_failed: x', /실패했어요/], ['mttask_invalid_request: x', /넣은 값/], ['TaskNotFound: x', /30일/], ['bad_video: 영상 1: 하나에 4초 이상이어야 해요', /^영상 1: 하나에/], ['', /내용 없음/]] as [string, RegExp][]) {
  for (const personal of [false, true]) { const t = mtErrorText(e, personal); ok(korean(t) && re.test(t), `사람 말(${personal ? '개인판' : '회사판'}): ${e.slice(0, 40)}`, t); }
}
ok(/내 키/.test(mtErrorText('no_meta_key: x', true)) && /관리자/.test(mtErrorText('no_meta_key: x', false)) && /관리자/.test(mtErrorText('mt_401: x', false)) && !/관리자/.test(mtErrorText('mt_402: x', true)), '개인판에는 관리자 이야기가 없다');
ok([/^mttask_content/, /^mttask_generation/].every((_r, i) => !/과금 없음|과금되지/.test(mtErrorText(['mttask_content_policy_violation: x', 'mttask_generation_failed: x'][i]))), '실패한 작업에 "과금 없음" 이라고 말하지 않음');
ok(/검수/.test(translateError('mttask_content_policy_violation: blocked', { model: M } as any)) && !/자동 인증|BytePlus/.test(translateError('mt_content_policy_violation: x', { model: M } as any)), 'translateError 가 메타 길로');

// ── ⑦ 영상 맞춤 ──
const D = fs.mkdtempSync(path.join(os.tmpdir(), 'fw-fit-')), ff = ffmpegPath()!;
try {
  const mk = (n: string, a: string[]) => { const o = path.join(D, n); execFileSync(ff, ['-y', '-loglevel', 'error', ...a, o]); return o; };
  const V = (s: string, r: number, d: number) => ['-f', 'lavfi', '-i', `testsrc2=s=${s}:r=${r}:d=${d}`], A = (d: number, ch: number) => ['-f', 'lavfi', '-i', `sine=frequency=440:duration=${d}`, '-ac', String(ch)];
  const H = ['-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'ultrafast'];
  const files: [string, string, string, boolean][] = [
    [mk('ok.mp4', [...V('1280x720', 24, 4), ...A(4, 2), ...H, '-c:a', 'aac']), '딱 맞음(스테레오)', '16:9', true],
    [mk('mute.mp4', [...V('1280x720', 24, 4), ...H]), '딱 맞음(소리 없음)', '16:9', true],
    [mk('mono.mp4', [...V('1280x720', 24, 4), ...A(4, 1), ...H, '-c:a', 'aac', '-ac', '1']), '모노 소리', '16:9', false],
    [mk('hd30.mp4', [...V('1920x1080', 30, 4), ...A(4, 2), ...H, '-c:a', 'aac']), '1080p 30fps', '16:9', false],
    [mk('ntsc.mp4', [...V('1280x720', 24, 4), '-r', '24000/1001', ...H]), '23.976fps', '16:9', false],
    [mk('vert.mov', [...V('1080x1920', 60, 4), ...H]), '세로 60fps mov', '9:16', false],
    [mk('hevc10.mp4', [...V('1920x1088', 24, 4), '-c:v', 'libx265', '-pix_fmt', 'yuv420p10le', '-preset', 'ultrafast', '-x265-params', 'log-level=error']), 'HEVC 10비트 1088', '16:9', false],
    [mk('pro.mov', [...V('1920x1080', 24, 4), '-c:v', 'prores_ks', '-pix_fmt', 'yuv422p10le']), 'ProRes', '16:9', false],
    [mk('long.mp4', [...V('640x640', 24, 30.15), ...H]), '30.15초', '1:1', false],
    [mk('mkv.mp4', [...V('1280x720', 24, 4), ...H, '-f', 'matroska']), '이름만 mp4 인 mkv', '16:9', false],
    [mk('sar.mp4', [...V('960x720', 24, 4), '-vf', 'setsar=4/3', ...H]), '픽셀 비 4:3', '16:9', false],
  ];
  { const o = path.join(D, 'rot.mp4'); execFileSync(ff, ['-y', '-loglevel', 'error', '-i', path.join(D, 'ok.mp4'), '-c', 'copy', '-metadata:s:v:0', 'rotate=90', o]); files.push([o, '회전 90도', '9:16', false]); }
  for (const [f, name, ratio, as] of files) {
    const i = await probeFit(f); ok(!!i, `맞춤 ${name}: 읽힘`); if (!i) continue;
    const r = mtRatioFor(i.seenW, i.seenH); ok(r === ratio, `맞춤 ${name}: 보이는 비율 ${ratio}`, `${i.seenW}x${i.seenH} → ${r}`); if (!r) continue;
    const [w, h] = MT_SIZE[r], same = i.mp4 && fitsAsIs(i, w, h, 24, 30); ok(same === as, `맞춤 ${name}: ${as ? '그대로 보냄' : '맞춰야 함'}`, i);
    if (same) continue;
    const out = f + '.fit.mp4', o = await fitVideo(f, out, i, w, h, 24, 30);
    ok(!!o && fitsAsIs(o, w, h, 24, 30) && Math.abs(o.sec - Math.min(i.sec, 30)) < 0.12 && (i.audio === 'none') === (o.audio === 'none') && fs.statSync(out).size < 50 * 1048576, `맞춤 ${name}: 규격에 맞는 mp4`, o);
    if (o) ok(!museVideosInvalid([{ width: o.v.width, height: o.v.height, fps: o.v.fps, sec: o.sec, rotate: o.rotated ? 90 : 0, bytes: fs.statSync(out).size }], okBody), `맞춤 ${name}: 문서 규칙`);
  }
  // 이어 만들기는 앞을 깎는다 — 첫 1초만 빨간 영상을 1초 버리면 첫 장면이 빨강이 아니고, 끝을 깎으면(다른 모드) 빨강 그대로다.
  {
    const f = mk('head.mp4', [...V('1280x720', 24, 6), '-vf', "drawbox=c=red:t=fill:enable='lt(t,1)'", ...H]), i = (await probeFit(f))!;
    const first = (x: string) => { const b = execFileSync(ff, ['-loglevel', 'error', '-i', x, '-frames:v', '1', '-vf', 'scale=1:1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-']); return b[0] > 200 && b[1] < 60; };
    const h = await fitVideo(f, f + '.h.mp4', i, 1280, 720, 24, 5, 1), t = await fitVideo(f, f + '.t.mp4', i, 1280, 720, 24, 5);
    ok(!!h && !!t && Math.abs(h.sec - 5) < 0.1 && Math.abs(t.sec - 5) < 0.1 && !first(f + '.h.mp4') && first(f + '.t.mp4'), '앞을 깎기 · 끝을 깎기', { h: h?.sec, t: t?.sec });
  }
} finally { fs.rmSync(D, { recursive: true, force: true }); }

if (fails.length) { const by = new Map<string, number>(); for (const f of fails) { const k = f.split(' — ')[0]; by.set(k, (by.get(k) || 0) + 1); } console.log([...by].map(([k, n]) => `  ✗ ${n}× ${k}`).join('\n')); console.log(fails.slice(0, 20).map((f) => `  · ${f.slice(0, 400)}`).join('\n')); }
console.log(`메타 문서 규칙에 대 본 요청 ${made}개`);
console.log(`통과 ${pass} 실패 ${fail}`);
process.exit(fail ? 1 : 0);
