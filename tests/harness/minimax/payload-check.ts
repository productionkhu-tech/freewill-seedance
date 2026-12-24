// MiniMax 요청 · 응답 확인(26.12.12~) — 앱을 띄우지 않는다(돈 안 듦 · 2초).
//   ① src/lib/minimax.ts mmPayload 가 만드는 요청을 가짜 MiniMax 와 같은 규칙(fakes/minimax-rules.mjs — 문서대로)에 하나하나 대 본다:
//      모델 × 모드 × 해상도 × 비율 × 길이 × 소리 × 레퍼런스 수. 만들면 규칙을 지켜야 하고, 거절하면 규칙도 거절해야 한다(앱이 괜히 막지 않게).
//   ② 프롬프트 태그 바꾸기([Image N] → reference image N) · ③ 응답 바꾸기(감쌈 · 맨 위 · 상태 · 취소 · 실패 코드 · 주소 없음 · 시각 · 사용량) · ④ 오류 코드 · 과금 판정.
// 실행: node_modules/.bin/tsx tests/harness/minimax/payload-check.ts  (verify.mjs 의 units mm-payload 가 부른다)
import { mmPayload, mmPromptText, mmNormalize, mmErrorOf, mmCreateCharged, mmNotFound, MM_RES_OF, mmTimeMs } from '../../../src/lib/minimax';
// @ts-ignore — 가짜 서버와 같은 규칙(JS)
import { mmInvalid } from '../fakes/minimax-rules.mjs';

let pass = 0, fail = 0;
const fails: string[] = [];
const ok = (cond: boolean, name: string, detail = '') => { if (cond) pass++; else { fail++; fails.push(`${name}${detail ? ' — ' + detail : ''}`); } };

// ── 공식 기계 스키마(openapi-v2.json — MiniMax 가 내는 OpenAPI JSON, 12/14 받음)에도 대 본다(26.12.14~) ──
// 위 규칙(minimax-rules.mjs)은 사람이 문서를 옮긴 것이라, MiniMax 가 스펙을 바꾸면 JSON 을 다시 받아 이 검사로 바로 잡는다.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const OAS = JSON.parse(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'openapi-v2.json'), 'utf8')).schemas;
function officialInvalid(b: any): string {
  const R = OAS.VideoGenerationV2Req, C = OAS.ContentItem;
  for (const k of R.required) if (b[k] === undefined) return `필수 칸 없음 ${k}`;
  for (const [k, v] of Object.entries(b)) {
    const p = R.properties[k];
    if (!p) return `모르는 칸 ${k}`;
    if (p.enum && !p.enum.includes(v)) return `${k}=${JSON.stringify(v)} 목록 밖`;
    if (p.type === 'integer' && !Number.isInteger(v)) return `${k} 정수 아님`;
    if (p.type === 'boolean' && typeof v !== 'boolean') return `${k} 참거짓 아님`;
    if (p.type === 'array' && !Array.isArray(v)) return `${k} 배열 아님`;
  }
  for (const it of b.content) {
    for (const k of Object.keys(it)) if (!C.properties[k]) return `content 모르는 칸 ${k}`;
    if (!C.properties.type.enum.includes(it.type)) return `content.type ${it.type}`;
    if (it.role !== undefined && !C.properties.role.enum.includes(it.role)) return `content.role ${it.role}`;
    if (it.type !== 'text' && (typeof it[it.type]?.url !== 'string' || Object.keys(it[it.type]).some((k) => k !== 'url'))) return `${it.type}.url 모양`;
  }
  return '';
}

// 앱이 보내기 전에 하는 일(store applyModeConstraints) — 프레임 모드는 adaptive 로, 글→영상의 adaptive 는 기본 16:9 로.
const constrain = (mode: string, ratio: string) => (mode.startsWith('image_to_video') ? 'adaptive' : mode === 'text_to_video' && ratio === 'adaptive' ? '16:9' : ratio);
const img = (role?: string) => ({ type: 'image_url', image_url: { url: 'https://r2.example/a.png?X-Amz-Signature=x' }, ...(role ? { role } : {}) });
const vid = () => ({ type: 'video_url', video_url: { url: 'https://r2.example/v.mp4?sig=x' }, role: 'reference_video' });
const aud = () => ({ type: 'audio_url', audio_url: { url: 'https://r2.example/a.wav?sig=x' }, role: 'reference_audio' });
const refs = (i: number, v: number, a: number) => [...Array(i)].map(() => img('reference_image')).concat([...Array(v)].map(vid) as any, [...Array(a)].map(aud) as any);
const MODES: Record<string, any[][]> = {
  text_to_video: [[]],
  image_to_video_first: [[img()]],   // 첫 프레임 모드는 앱이 role 을 싣지 않는다
  image_to_video_first_last: [[img('first_frame'), img('last_frame')]],
  multimodal_reference: [refs(1, 0, 0), refs(2, 1, 1), refs(9, 3, 0), refs(6, 3, 3), refs(9, 0, 3), refs(0, 1, 0), refs(0, 0, 1)],
};
const RES = ['480p', '768p', '2k', '720p', '1080p'];
const RATIOS = ['adaptive', '21:9', '16:9', '4:3', '1:1', '3:4', '9:16'];
const DURS = [4, 5, 10, 15, 3, 16, -1];
let made = 0;
for (const model of Object.keys(MM_RES_OF)) for (const [mode, sets] of Object.entries(MODES)) for (const media of sets) for (const res of RES) for (const ratio0 of RATIOS) for (const duration of DURS) for (const audio of [true, false]) {
  const ratio = constrain(mode, ratio0);
  const content = [{ type: 'text', text: '[Image 1] 이 걷는다' }, ...media];
  const r = mmPayload({ model, mode, resolution: res, ratio, duration, generate_audio: audio }, content);
  const okRes = (MM_RES_OF as any)[model].includes(res.toUpperCase()), okDur = Number.isInteger(duration) && duration >= 4 && duration <= 15;
  const name = `${model} ${mode} ${media.length}개 ${res} ${ratio} ${duration}초`;
  if (r.body) {
    made++;
    const why = mmInvalid(r.body, JSON.stringify(r.body).length);
    ok(!why, `만든 요청이 규칙을 지킴: ${name}`, why);
    const off = officialInvalid(r.body);
    ok(!off, `만든 요청이 공식 스키마(OpenAPI)를 지킴: ${name}`, off);
    ok(okRes && okDur, `해상도 · 길이가 맞을 때만 만듦: ${name}`);
    ok((r.body as any).generate_audio === audio, `소리 값 그대로: ${name}`);
  } else {
    ok(!okRes || !okDur, `규칙에 맞는데 앱이 막음: ${name}`, r.error);
  }
}
ok(made > 300, `만든 요청 수 ${made}`);
// 거절해야 하는 것(앱이 먼저 — 과금 없음)
const no = (s: any, c: any[], label: string, re: RegExp) => { const r = mmPayload(s, [{ type: 'text', text: 'x' }, ...c]); ok(!r.body && re.test(r.error || ''), label, r.error || 'body'); };
const base = { model: 'MiniMax-H3', resolution: '768p', ratio: '16:9', duration: 5 };
no({ ...base, mode: 'edit_video' }, [vid()], '편집 모드 → 없음', /편집/);
no({ ...base, mode: 'extend_video' }, [vid()], '연장 모드 → 없음', /연장/);
no({ ...base, mode: 'text_to_video' }, [img()], '글→영상에 레퍼런스 → 거절', /레퍼런스/);
no({ ...base, mode: 'text_to_video', ratio: 'adaptive' }, [], '글→영상 adaptive → 거절', /adaptive/);
no({ ...base, mode: 'multimodal_reference' }, refs(10, 0, 0), '이미지 10 → 거절', /9/);
no({ ...base, mode: 'multimodal_reference' }, refs(9, 3, 1), '합계 13 → 거절', /12/);
no({ ...base, mode: 'multimodal_reference' }, refs(0, 4, 0), '영상 4 → 거절', /영상 3/);
no({ ...base, mode: 'multimodal_reference' }, [], '레퍼런스 모드에 레퍼런스 없음 → 거절', /레퍼런스가 없어요/);
no({ ...base, mode: 'image_to_video_first_last' }, [img('first_frame')], '첫+끝에 한 장 → 거절', /두 장/);
no({ ...base, mode: 'image_to_video_first_last' }, [img('first_frame'), img('first_frame')], '첫+끝 역할이 같음 → 거절', /하나씩/);
no({ ...base, mode: 'image_to_video_first' }, [vid()], '프레임 모드에 영상 → 거절', /사진만/);
no({ ...base, model: 'MiniMax-H3-Highspeed', mode: 'text_to_video', resolution: '2k' }, [], 'Highspeed 2k → 거절', /해상도/);
no({ ...base, mode: 'text_to_video', duration: -1 }, [], '길이 -1 → 거절', /자동/);
no({ ...base, model: 'happywan', mode: 'text_to_video' }, [], '다른 회사 모델 → 거절', /MiniMax 모델이 아니에요/);
{ const r = mmPayload({ ...base, mode: 'text_to_video' } as any, [{ type: 'text', text: 'x'.repeat(7001) }]); ok(!r.body && /7,000자/.test(r.error || ''), '7000자 넘음 → 거절', r.error); }
{ const r = mmPayload({ ...base, mode: 'multimodal_reference' } as any, [{ type: 'text', text: 'x' }, { type: 'image_url', image_url: { url: '' }, role: 'reference_image' }]); ok(!r.body, '빈 주소 → 거절', r.error); }
// 첫 프레임 · 첫+끝 역할
{ const r: any = mmPayload({ ...base, mode: 'image_to_video_first', ratio: 'adaptive' }, [{ type: 'text', text: 'x' }, img()]); ok(r.body?.content?.[1]?.role === 'first_frame', '첫 프레임 role 을 붙임'); }
{ const r: any = mmPayload({ ...base, mode: 'image_to_video_first_last', ratio: 'adaptive' }, [{ type: 'text', text: 'x' }, img('first_frame'), img('last_frame')]); ok(JSON.stringify(r.body?.content?.slice(1).map((c: any) => c.role)) === '["first_frame","last_frame"]', '첫+끝 role 순서'); }
// 앱 칸(project 등)은 몸통에 없다 — 앱이 붙이고 서버가 뗀다
{ const r: any = mmPayload({ ...base, mode: 'text_to_video' }, [{ type: 'text', text: 'x' }]); ok(Object.keys(r.body || {}).sort().join() === 'content,duration,generate_audio,model,ratio,resolution', '칸은 여섯뿐', Object.keys(r.body || {}).join()); }
ok(!!mmInvalid({ ...(mmPayload({ ...base, mode: 'text_to_video' }, [{ type: 'text', text: 'x' }]).body as any), project: 'p' }), '가짜 규칙: 모르는 칸(project)은 거절 — 서버가 떼는지 e2e 가 본다');
ok(/64MB/.test(mmInvalid({ model: 'MiniMax-H3' }, 65 * 1024 * 1024)), '가짜 규칙: 64MB 넘는 몸통 거절');

// ② 프롬프트
ok(mmPromptText('[Image 1] 과 [Image 2] 가 [Video 1] 처럼 [Audio 3]') === 'reference image 1 과 reference image 2 가 reference video 1 처럼 reference audio 3', '태그 → reference … N', mmPromptText('[Image 1] 과 [Image 2] 가 [Video 1] 처럼 [Audio 3]'));
ok(mmPromptText('[Image 1]2명이 [Image 2][Image 3]와 [Video 1]처럼') === 'reference image 1 2명이 reference image 2 reference image 3와 reference video 1처럼', '붙여 쓴 숫자 · 태그가 번호에 섞이지 않음', mmPromptText('[Image 1]2명이 [Image 2][Image 3]와 [Video 1]처럼'));
ok(mmPromptText('[Start Frame] → [End Frame]') === 'the first frame → the last frame', '프레임 칸 이름 → 말로');
ok(mmPromptText('보통 글 [Imagine 1]') === '보통 글 [Imagine 1]', '태그가 아닌 대괄호는 그대로');

// ③ 응답 바꾸기
const T = (task: any, wrap = true) => mmNormalize(wrap ? { task } : task, 'MiniMax-H3');
ok(T({ id: '1', status: 'queued' }).status === 'queued' && T({ id: '1', status: 'running' }).status === 'running', 'queued · running');
ok(T({ id: '1', status: 'weird' }).status === 'running', '모르는 상태 → running(닫지 않음)');
const s1 = T({ id: '9', model: 'MiniMax-H3', status: 'succeeded', content: { url: 'https://cdn.hailuoai.com/x.mp4?e=1' }, resolution: '768P', ratio: '16:9', duration: 6, updated_at: 1765500000, created_at: 1765499000, usage: { total_seconds: 6, output_seconds: 6, input_image_count: 2 } });
ok(s1.status === 'succeeded' && s1.content?.video_url === 'https://cdn.hailuoai.com/x.mp4?e=1' && s1.resolution === '768p' && s1.hw?.outSec === 6 && s1.hw?.images === 2 && s1.hw?.resolution === '768p' && s1.provider === 'minimax' && s1.updated_at === 1765500000, '성공(감쌈) → video_url · 해상도 소문자 · hw', JSON.stringify(s1));
const s2 = T({ id: '9', status: 'succeeded', content: { url: 'https://video-product.cdn.minimax.io/y.mp4' }, duration: 4 }, false);
ok(s2.status === 'succeeded' && s2.content?.video_url && s2.hw?.outSec === 4, '성공(맨 위) · 사용량이 없으면 duration');
const s3 = T({ id: '9', status: 'succeeded', usage: { output_seconds: 5 } });
ok(s3.status === 'running' && s3.no_url === true && !s3.content && !s3.hw, '성공인데 주소 없음 → running · no_url · hw 없음');
// 넣은 영상 초 — 문서 칸 input_seconds(12/14). 예전 이름 input_video_seconds 도 받는다. 시트의 in_sec 로 간다(출력 값으로 과금되는 초).
{
  const r1 = mmNormalize({ task: { id: '9', status: 'succeeded', content: { url: 'https://cdn.hailuoai.com/r.mp4' }, resolution: '2K', usage: { total_seconds: 9, input_seconds: 4, output_seconds: 5, input_image_count: 1 } } }, 'MiniMax-H3');
  ok(r1.hw?.inSec === 4 && r1.hw?.outSec === 5 && r1.hw?.resolution === '2k', '넣은 영상 초 = usage.input_seconds · 2K → 2k', JSON.stringify(r1.hw));
  const r2 = mmNormalize({ task: { id: '9', status: 'succeeded', content: { url: 'https://cdn.hailuoai.com/r.mp4' }, usage: { input_video_seconds: 3, output_seconds: 5 } } }, 'MiniMax-H3');
  ok(r2.hw?.inSec === 3, '옛 이름 input_video_seconds 도 받음');
}
// H3 480P 는 앱이 보내지 않는다(사용자 12/14 — RunningHub 가 돌림). Highspeed 480P 는 보낸다.
{
  const a = mmPayload({ model: 'MiniMax-H3', mode: 'text_to_video', resolution: '480p', ratio: '16:9', duration: 4 }, [{ type: 'text', text: 'x' }]);
  const b = mmPayload({ model: 'MiniMax-H3-Highspeed', mode: 'text_to_video', resolution: '480p', ratio: '16:9', duration: 4 }, [{ type: 'text', text: 'x' }]);
  ok(!a.body && /해상도/.test(a.error || '') && (b.body as any)?.resolution === '480P', 'H3 480P 막음 · Highspeed 480P 보냄', `${a.error} / ${JSON.stringify(b.body)}`);
}
const s4 = T({ id: '9', status: 'succeeded', content: { url: 'https://cdn.hailuoai.com/z.mp4' }, usage: {} });
ok(s4.status === 'succeeded' && !s4.hw, '성공인데 나온 초 없음 → hw 없음(0초 줄을 시트에 안 남김)');
const c1 = T({ id: '9', status: 'cancelled' });
ok(c1.status === 'failed' && c1.canceled === 'task' && c1.charged === 'none' && c1.error?.code === 'Canceled', '취소 → failed · canceled · charged none');
const f1 = T({ id: '9', status: 'failed', error: { code: 1027, message: 'output sensitive (1027)' } });
ok(f1.status === 'failed' && f1.error?.code === 'mmtask_1027' && f1.charged === undefined, '실패 → mmtask_1027 · charged 없음(모름)', JSON.stringify(f1));
const f2 = T({ id: '9', status: 'failed', error: { message: 'input sensitive (1026)' } });
ok(f2.error?.code === 'mmtask_1026', '코드가 글 끝 괄호에만 있어도');
ok(T({ id: '9', status: 'failed' }).error?.code === 'mmtask_failed', '코드 없는 실패 → mmtask_failed');
ok(mmTimeMs(1765500000) === 1765500000000 && mmTimeMs(1765500000000) === 1765500000000 && mmTimeMs('2026-12-12T00:00:00Z') === Date.parse('2026-12-12T00:00:00Z') && mmTimeMs('') === 0, '시각: 초 · 밀리초 · ISO');

// ④ 오류 · 과금
const e1 = mmErrorOf({ type: 'error', error: { type: 'x', message: 'rate limit exceeded (1002)', http_code: 429 }, request_id: 'r' }, 429);
ok(e1?.code === '1002' && e1.http === 429, '새 오류 모양 → 1002', JSON.stringify(e1));
ok(mmErrorOf({ task_id: '', base_resp: { status_code: 1008, status_msg: 'insufficient balance' } }, 200)?.code === '1008', '옛 모양(base_resp) → 1008');
ok(mmErrorOf({ task_id: '1', base_resp: { status_code: 0, status_msg: 'success' } }, 200) === null, 'base_resp 0 은 성공');
ok(mmErrorOf({ task_id: '1' }, 200) === null, '오류 없음');
ok(mmCreateCharged(429, '1002') === 'none' && mmCreateCharged(400, '2013') === 'none' && mmCreateCharged(200, '1026') === 'none' && mmCreateCharged(402, '1008') === 'none', '만들기 전 거절 코드 → none');
ok(mmCreateCharged(500, '1000') === 'unknown' && mmCreateCharged(200, '2064') === 'unknown' && mmCreateCharged(500, '') === 'unknown' && mmCreateCharged(408, '') === 'unknown' && mmCreateCharged(200, '') === 'unknown', '서버 오류 · 5xx · 408 · 200 번호 없음 → unknown');
ok(mmCreateCharged(404, '') === 'none' && mmCreateCharged(401, '1004') === 'none', '4xx → none');
ok(mmNotFound(mmErrorOf({ type: 'error', error: { message: 'invalid task_id (2013)' } }, 400)) && !mmNotFound(mmErrorOf({ type: 'error', error: { message: 'invalid params (2013)' } }, 400)), "'invalid task_id' 만 '없는 작업'");
// 실측(12/12, 진짜 키로 없는 번호 조회) — 진짜 MiniMax 의 '없는 작업' 글
ok(mmNotFound(mmErrorOf({ type: 'error', error: { type: 'bad_request_error', message: 'invalid params, This task_id does not exist (2013)', http_code: '400' }, request_id: 'x' }, 400)), "실측 'This task_id does not exist (2013)' → '없는 작업'");

// ⑤ 오류 글 — 표로(26.12.12 코디네이터 요구): 코드마다 '어느 갈래 글이 나와야 하나' 를 시험이 따로 적는다(구현의 표를 읽지 않는다 — 구현에서 코드가 빠지면 '모르는 코드' 글이 나와 여기서 걸린다).
//   두 길: 만들기 거절(새 오류 모양 · 옛 base_resp → 서버 mm_<코드> → 화면 byteplusErrorText) · 생성 실패(조회 task.error → mmNormalize mmtask_<코드> → 화면 pollTask 글).
//   과금 문구: 만들기 전 거절 코드만 '과금 없음', 서버 일시 오류(만들기)와 생성 실패(모든 코드)는 '청구 내역으로 확인' — '과금 없음' 이 나오면 안 된다.
const { translateError, byteplusErrorText, mmErrorText } = await import('../../../src/lib/translate-error');
const FAMILY: Record<string, RegExp> = {   // 다음에 할 일(갈래마다 다른 글)
  server: /\n잠시 뒤 다시 보내 주세요\.\n/, rate: /한꺼번에 많이 보내지 말 것/, busy: /돌던 작업이 끝난 뒤/, key: /새 키를 받아 오고/, money: /충전 · 요금제/,
  in: /레퍼런스\(이미지 · 영상 · 오디오\)를 바꿔/, out: /다시 만들면 달라질 수/, identity: /특정인이라고 밝히는/, param: /해상도 · 길이 · 비율/, model: /다른 모델을 골라 주세요 — 계속되면/, plan: /MiniMax 요금제\)/,
};
// 코드 → [갈래, 그 코드의 뜻 한 조각(문서 표의 글을 옮긴 것), 만들기 전 거절인가]
const CODES: Record<string, [string, RegExp, boolean]> = {
  '1000': ['server', /알 수 없는 오류/, false], '1001': ['server', /요청 시간 초과/, false], '1024': ['server', /내부 오류/, false], '2064': ['server', /붐벼/, false], '2066': ['server', /처리하다 시간/, false],
  '1002': ['rate', /분당 요청/, true], '1039': ['rate', /토큰 한도/, true], '2062': ['rate', /M Plan/, true], '1045': ['busy', /동시 작업 한도/, true],
  '1004': ['key', /인증 실패/, true], '2049': ['key', /잘못된 API 키/, true], '1008': ['money', /잔액/, true], '2053': ['money', /크레딧이 부족/, true], '2067': ['money', /자동 사용/, true],
  // 1027(결과 검수)은 결과가 있어야 나오는 코드 — 만들기에서 오면 무엇이 돌았는지 모르므로 '과금 없음' 이라 하지 않는다(결정 26.12.12).
  '1026': ['in', /넣은 내용/, true], '1027': ['out', /만들어진 영상/, false], '1046': ['identity', /신원 정책/, true], '2013': ['param', /값이 맞지 않는다/, true],
  '2022': ['model', /계정에 없는/, true], '2069': ['model', /더는 제공되지 않는/, true], '2061': ['plan', /토큰 플랜/, true], '2068': ['plan', /요금제 등급/, true],
};
const asCard = (model: string, s: string) => translateError(s, { model });
const pollText = (d: any) => (typeof d?.error?.code === 'string' && typeof d?.error?.message === 'string' && d.error.code && !d.error.message.includes(d.error.code)) ? `${d.error.code}: ${d.error.message}` : String(d?.error?.message || d?.error || '');
for (const [code, [fam, what, refused]] of Object.entries(CODES)) {
  const raw = `fake raw text for ${code} (${code})`;
  // 만들기 — 새 오류 모양
  const e1 = mmErrorOf({ type: 'error', error: { type: 'x', message: raw, http_code: 400 }, request_id: 'r' }, 400);
  const c1 = asCard('MiniMax-H3', byteplusErrorText({ error: { code: `mm_${e1?.code}`, message: e1?.message } }));
  ok(e1?.code === code, `만들기 ${code}: 코드를 읽음`, JSON.stringify(e1));
  ok(FAMILY[fam].test(c1) && what.test(c1), `만들기 ${code}: '${fam}' 갈래 글 · 뜻`, c1);
  ok(refused ? /과금 없음/.test(c1) && !/청구 내역/.test(c1) : /청구 내역으로 확인/.test(c1) && !/과금 없음/.test(c1), `만들기 ${code}: 과금 문구(${refused ? '없음' : '모름'})`, c1);
  ok(c1.includes(`MiniMax 코드 ${code}: ${raw}`), `만들기 ${code}: 원문 코드 · 글을 보임`, c1);
  ok(mmCreateCharged(400, code) === (refused ? 'none' : 'unknown'), `만들기 ${code}: 서버 과금 판정이 글과 같음`);
  // 만들기 — 옛 모양(base_resp)
  const e2 = mmErrorOf({ task_id: '', base_resp: { status_code: Number(code), status_msg: 'old shape' } }, 200);
  const c2 = asCard('MiniMax-H3-Highspeed', byteplusErrorText({ error: { code: `mm_${e2?.code}`, message: e2?.message } }));
  ok(e2?.code === code && FAMILY[fam].test(c2) && what.test(c2), `만들기(base_resp) ${code}: 같은 글`, c2);
  // 생성 실패 — 조회의 task.error
  const d3 = mmNormalize({ task: { id: '1', status: 'failed', error: { code: Number(code), message: raw } } }, 'MiniMax-H3');
  const c3 = asCard('MiniMax-H3', pollText(d3));
  ok(d3.error?.code === `mmtask_${code}` && FAMILY[fam].test(c3) && what.test(c3), `생성 실패 ${code}: '${fam}' 갈래 글 · 뜻`, c3);
  ok(/청구 내역으로 확인/.test(c3) && !/과금 없음/.test(c3) && d3.charged === undefined, `생성 실패 ${code}: '과금 없음' 이라 하지 않음(문서에 없다)`, c3);
  ok(c3.includes(`MiniMax 코드 ${code}: ${raw}`), `생성 실패 ${code}: 원문 코드 · 글을 보임`, c3);
}
// 개인판 글(키 · 잔액 · 요금제는 '내 키' · 본인 콘솔)
ok(/설정 › 내 키/.test(mmErrorText('mm_1004: x (1004)', true)) && /MiniMax 콘솔/.test(mmErrorText('mm_1008: x (1008)', true)) && /요금제를 올리거나/.test(mmErrorText('mm_2061: x (2061)', true)), '개인판: 키 · 잔액 · 요금제 글은 본인이 할 일');
// 모르는 코드 — 원문 코드 · 글을 감추지 않는다
const u1 = asCard('MiniMax-H3', 'mm_9999: brand new error (9999)'), u2 = asCard('MiniMax-H3', 'mmtask_9999: brand new failure (9999)'), u3 = asCard('MiniMax-H3', 'Weird.Code: something');
ok(/9999/.test(u1) && /brand new error/.test(u1) && /청구 내역/.test(u1) && !/알 수 없는 오류가/.test(u1), '모르는 코드(만들기) → 코드 · 원문 그대로', u1);
ok(/9999/.test(u2) && /brand new failure/.test(u2) && /청구 내역/.test(u2) && !/과금 없음/.test(u2), '모르는 코드(생성 실패) → 코드 · 원문 · 과금은 확인', u2);
ok(u3.includes('Weird.Code: something'), '모르는 모양 → 원문 그대로', u3);
ok(/생성은 시작됐다가 실패/.test(asCard('MiniMax-H3', pollText(T({ id: '1', status: 'failed' })))), '코드 없는 생성 실패 → 한국어 · 과금 확인');
// JSON 이 아닌 답(가운데 서버 HTML) · 끊김 · 시간 초과
const h502 = asCard('MiniMax-H3', 'http_502: HTTP 502 — 502 Bad Gateway nginx'), h504 = asCard('MiniMax-H3', 'http_504: HTTP 504 — Gateway Time-out'), h404 = asCard('MiniMax-H3', 'http_404: HTTP 404 — Not Found');
ok(/HTTP 502/.test(h502) && /청구 내역/.test(h502) && !/과금 없음/.test(h502) && /Bad Gateway/.test(h502), '502 HTML → 모름 · 원문', h502);
ok(/HTTP 504/.test(h504) && /청구 내역/.test(h504) && /Time-out/.test(h504), '504 HTML → 모름 · 원문', h504);
ok(/HTTP 404/.test(h404) && /과금 없음/.test(h404), '404 HTML → 만들기 전 거절 · 과금 없음', h404);
ok(/작업 번호 없이/.test(asCard('MiniMax-H3', 'http_200: 작업 번호를 읽지 못했어요 — 만들어졌는지 몰라요.')), '200 인데 번호 없음 → 모름');
ok(/네트워크 오류/.test(asCard('MiniMax-H3', 'Failed to fetch')), '화면 → 앱 서버 끊김 → 네트워크 오류');
const netKo = 'MiniMax 에 보내는 중 연결이 끊겨 답을 받지 못했어요(UND_ERR_HEADERS_TIMEOUT) — 요청이 들어갔다면 과금됐을 수 있어요. 다시 만들기 전에 필요한지 확인해 주세요.';
ok(asCard('MiniMax-H3', netKo) === netKo, '서버가 만든 끊김 · 시간 초과 글(한국어)은 그대로');
ok(asCard('MiniMax-H3', byteplusErrorText({ error: netKo })) === netKo, '서버가 글자로 준 오류(error: 글) → 그대로');
// 앱 코드
const ap = (s: string) => asCard('MiniMax-H3', s);
ok(/MiniMax 키가 아직 없어요/.test(ap('no_minimax_key: 이 팀에는 MiniMax 키가 아직 없어요 — 관리자에게 알려 주세요.')) && /내 키/.test(mmErrorText('no_minimax_key: x', true)), '키 없음(회사 · 개인)');
ok(/7일/.test(ap('TaskNotFound: MiniMax 에서 이 작업을 더는 찾을 수 없어요(작업 기록 7일 · 다른 계정 키).')) && /청구 내역/.test(ap('TaskNotFound: x')) && /task_id does not exist/.test(ap('TaskNotFound: x')), "7일 지남('This task_id does not exist') → 한국어 · 과금 확인 · 원문");
ok(/결과 주소를 주지 않아요/.test(ap('MediaExpired: MiniMax 가 성공이라고 했지만 결과 주소를 주지 않아요(작업 기록 7일이 지남).')) && /청구 내역/.test(ap('MediaExpired: x')), '결과 주소 없음(7일) → 한국어 · 과금 확인');
ok(/새 주소도 받지 못했어요/.test(ap('mm_url_expired: MiniMax 결과 주소가 만료됐고 새 주소도 받지 못했어요.')), '주소 만료 · 새로 받기 실패 → 한국어');
ok(/과금 없음/.test(ap('Canceled: 작업이 취소됐어요(대기 중 취소 — 과금 없음).')), '대기 중 취소 → 과금 없음(확실)');
ok(/원천 API 로 바꾼 뒤/.test(ap('route_mismatch: 지금 보내는 길이 Atlas Cloud 라서 원천 API(BytePlus · 알리바바 · MiniMax · Google)로는 보내지 않았어요(청구 없음).\n설정 › 내 키 에서 보내는 길을 원천 API 로 바꾼 뒤 다시 보내 주세요.')) && !/route_mismatch/.test(ap('route_mismatch: 한국어 글')), 'route_mismatch → 서버 글 그대로(코드 뗌)');
ok(ap('keys_pending: 저장된 키 · 보내는 길을 아직 읽는 중이에요.') === '저장된 키 · 보내는 길을 아직 읽는 중이에요.', 'keys_pending → 글');
ok(ap('bad_model: MiniMax 모델이 아니에요(x)') === 'MiniMax 모델이 아니에요(x)' && ap('too_large: 요청이 64MB 를 넘어요.') === '요청이 64MB 를 넘어요.', 'bad_model · too_large → 글');
ok(/7,000자/.test(ap('MiniMax 프롬프트는 7,000자까지예요(지금 7,108자).')), '화면이 만든 거절(한국어) → 그대로');
ok(!/^(mm_|mmtask_|http_)/.test(ap('mm_1002: rate limit (1002)')), '코드 앞말이 글 맨 앞에 남지 않음');

console.log(`MiniMax 요청 · 응답(문서 규칙) — 통과 ${pass} 실패 ${fail}`);
for (const f of fails.slice(0, 20)) console.log(`FAIL ${f}`);
process.exit(fail ? 1 : 0);
