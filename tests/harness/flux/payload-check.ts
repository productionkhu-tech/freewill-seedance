// FLUX 요청 · 응답 확인(26.12.25~) — 앱을 띄우지 않는다(돈 안 듦 · 몇 초).
//   ① src/lib/flux.ts flPayload(화면) → flSendBody(서버)가 만드는 몸통을 문서 규칙(fakes/flux-rules.mjs — 앱 코드를 안 읽고 문서를 옮긴 것)과 공식 기계 스키마(openapi-31.json)에 하나하나 대 본다:
//      모델 × 모드 × 해상도 × 비율 × 길이 × 레퍼런스 수. 만들면 규칙을 지켜야 하고, 거절하면 규칙도(또는 앱이 일부러 막는 까닭이) 있어야 한다.
//   ② 프롬프트 태그 · ③ 편집 길이 · ④ 응답 바꾸기 · ⑤ 오류 · 과금 판정 · 조회 주소 검사 · ⑥ 사람 말.
// 실행: node_modules/.bin/tsx tests/harness/flux/payload-check.ts  (verify.mjs 의 units fl-payload 가 부른다)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { flPayload, flSendBody, flPromptText, flEditSec, flNormalize, flErrorMessage, flCreateCharged, flKeyBad, flPollUrlOk, flHostOk, flHasStatus, flNotFound, flLost, flFailTrusted, flModeOf, FL_MODELS, FL_MODEL_RE, FL_TASK_RE } from '../../../src/lib/flux';
import { translateError } from '../../../src/lib/translate-error';
// @ts-ignore — 가짜 서버와 같은 규칙(JS)
import { flxInvalid } from '../fakes/flux-rules.mjs';

let pass = 0, fail = 0;
const fails: string[] = [];
const ok = (cond: boolean, name: string, detail: unknown = '') => { if (cond) pass++; else { fail++; fails.push(`${name}${detail ? ' — ' + (typeof detail === 'string' ? detail : JSON.stringify(detail)) : ''}`); } };

// 공식 스키마(JSON Schema 의 작은 부분만 — 이 두 스키마가 쓰는 것)
const S = JSON.parse(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'openapi-31.json'), 'utf8')).schemas;
function off(schema: any, v: any, at = ''): string {
  if (schema.$ref) return off(S[String(schema.$ref).split('/').pop()!], v, at);
  if (schema.anyOf) { const rs = schema.anyOf.map((s: any) => off(s, v, at)); return rs.some((r: string) => !r) ? '' : rs[0]; }
  if (schema.const !== undefined) return v === schema.const ? '' : `${at}≠${schema.const}`;
  if (schema.enum && !schema.enum.includes(v)) return `${at}=${JSON.stringify(v)} 목록 밖`;
  switch (schema.type) {
    case 'null': return v === null ? '' : `${at} null 아님`;
    case 'string': return typeof v === 'string' ? '' : `${at} 글 아님`;
    case 'integer': return !Number.isInteger(v) ? `${at} 정수 아님` : v < (schema.minimum ?? -Infinity) || v > (schema.maximum ?? Infinity) ? `${at}=${v} 범위 밖` : '';
    case 'array': { if (!Array.isArray(v)) return `${at} 배열 아님`; for (let i = 0; i < v.length; i++) { const w = off(schema.items, v[i], `${at}[${i}]`); if (w) return w; } return ''; }
    case 'object': {
      if (!v || typeof v !== 'object' || Array.isArray(v)) return `${at} 객체 아님`;
      for (const k of schema.required || []) if (v[k] === undefined) return `${at}.${k} 없음`;
      for (const [k, x] of Object.entries(v)) { const p = schema.properties?.[k]; if (!p) { if (schema.additionalProperties === false) return `모르는 칸 ${at}.${k}`; continue; } const w = off(p, x, `${at}.${k}`); if (w) return w; }
      return '';
    }
    default: return '';
  }
}
const official = (b: any) => off(S.Flux31VideoInputs, b);

const img = (n = 1) => ({ type: 'image_url', image_url: { url: `https://r2.example/i${n}.png?X-Amz-Signature=x` }, role: 'reference_image' });
const vid = (n = 1) => ({ type: 'video_url', video_url: { url: `https://r2.example/v${n}.mp4?sig=x` }, role: 'reference_video' });
const aud = (n = 1) => ({ type: 'audio_url', audio_url: { url: `https://r2.example/a${n}.wav?sig=x` }, role: 'reference_audio' });
const refs = (i: number, v: number, a: number): any[] => [...Array.from({ length: i }, (_, k) => img(k + 1)), ...Array.from({ length: v }, (_, k) => vid(k + 1)), ...Array.from({ length: a }, (_, k) => aud(k + 1))];
const T = (text = '바다') => ({ type: 'text', text });

// ── ① 조합 ──
const MODES: Record<string, any[][]> = {
  text_to_video: [[]],
  image_to_video_first: [[img()]],
  multimodal_reference: [refs(1, 0, 0), refs(8, 0, 0), refs(0, 8, 0), refs(0, 0, 8), refs(3, 3, 2), refs(4, 2, 2), refs(0, 0, 1), refs(0, 1, 0)],
  edit_video: [refs(0, 1, 0), refs(3, 1, 1), refs(7, 1, 0)],
};
const RES = ['720p', '1080p', '2k', '4k', '480p', '768p'], API_RES: Record<string, string> = { '720p': 'hd', '1080p': 'fhd', '2k': 'qhd', '4k': 'uhd' };
const RATIOS = ['adaptive', '21:9', '16:9', '4:3', '1:1', '3:4', '9:16'];
const DURS = [5, 6, 13, 20, 4, 21, -1, 7.5];
let made = 0;
for (const model of FL_MODELS) for (const [mode, sets] of Object.entries(MODES)) for (const media of sets) for (const res of RES) for (const ratio of RATIOS) for (const duration of DURS) {
  const secs = media.filter(m => m.type === 'video_url').map(() => 7.4);
  const r = flPayload({ model, mode, resolution: res, ratio, duration }, [T('[Image 1] 이 걷는다'), ...media], secs);
  const okRes = !!API_RES[res], okDur = mode === 'edit_video' || (Number.isInteger(duration) && duration >= 5 && duration <= 20);
  const name = `${model} ${mode} ${media.length}개 ${res} ${ratio} ${duration}초`;
  if (r.body) {
    made++;
    const why = flxInvalid(r.body), o = official(r.body);
    ok(!why, `화면 몸통이 문서 규칙을 지킴: ${name}`, why || '');
    ok(!o, `화면 몸통이 공식 스키마를 지킴: ${name}`, o);
    ok(okRes && okDur, `해상도 · 길이가 맞을 때만 만듦: ${name}`);
    const b: any = r.body;
    ok(b.mode === (model.endsWith('-fast') ? 'fast' : 'quality') && b.resolution === API_RES[res] && b.aspect_ratio === (ratio === 'adaptive' ? 'auto' : ratio), `모델 · 해상도 · 비율이 맞는 값으로: ${name}`, b);
    ok(b.duration === (mode === 'edit_video' ? 8 : duration) && r.used?.duration === b.duration, `길이(편집은 원본 7.4초 → 8): ${name}`, { d: b.duration, u: r.used });
    // 서버 — 앱 칸(model · project · fl_in_sec 등)과 모르는 칸이 섞여 와도 문서 칸만 남는다
    const sv = flSendBody(model, { ...b, model, project: 'p', project_id: 'q', fl_in_sec: 3, generate_audio: true, watermark: false, webhook_url: 'https://x.example', user: 'me', references: b.references?.map((x: any) => ({ ...x, role: 'reference_image' })) }, r.used?.inSec || 0);
    const w2 = sv.send ? flxInvalid(sv.send) || official(sv.send) : sv.error;
    ok(!w2, `서버가 보내는 몸통이 규칙을 지킴: ${name}`, w2 || '');
    ok(JSON.stringify(sv.send) === JSON.stringify({ ...b, ...(b.references ? { references: b.references } : {}) }) || JSON.stringify(Object.entries(sv.send || {}).sort()) === JSON.stringify(Object.entries(b).sort()), `서버 몸통 = 화면 몸통(앱 칸만 빠짐): ${name}`, sv.send);
    ok(sv.req?.res === res && sv.req?.dur === b.duration && sv.req?.refs === (b.references?.length || 0) && sv.req?.inSec === r.used?.inSec && sv.req?.ratio === ratio, `시트에 남길 값: ${name}`, sv.req);
  } else ok(!okRes || !okDur, `규칙에 맞는데 앱이 막음: ${name}`, r.error || '');
}
ok(made > 1000, `만든 요청 수 ${made}`);

// 거절해야 하는 것(앱이 먼저 — 과금 없음)
const base = { model: 'flux-3.1-video', resolution: '720p', ratio: '16:9', duration: 5 };
const no = (s: any, c: any[], secs: number[], label: string, re: RegExp) => { const r = flPayload(s, c, secs); ok(!r.body && re.test(r.error || ''), label, r.error || 'body'); };
no({ ...base, mode: 'text_to_video' }, [T('')], [], '빈 프롬프트', /비어/);
no({ ...base, mode: 'text_to_video' }, [T(), img()], [], '글→영상에 레퍼런스', /레퍼런스/);
no({ ...base, mode: 'image_to_video_first' }, [T(), img(), img(2)], [], '첫 프레임에 두 장', /한 장/);
no({ ...base, mode: 'image_to_video_first' }, [T(), vid()], [5], '첫 프레임에 영상', /사진 한 장/);
no({ ...base, mode: 'image_to_video_first' }, [T()], [], '첫 프레임에 없음', /한 장/);
no({ ...base, mode: 'image_to_video_first_last' }, [T(), img(), img(2)], [], '첫+끝 → 없음', /첫\+끝/);
no({ ...base, mode: 'extend_video' }, [T(), vid()], [5], '연장 → 없음', /연장/);
no({ ...base, mode: 'multimodal_reference' }, [T(), ...refs(9, 0, 0)], [], '레퍼런스 9', /8개/);
no({ ...base, mode: 'multimodal_reference' }, [T(), ...refs(4, 3, 2)], [5, 5, 5], '섞어 9', /8개/);
no({ ...base, mode: 'multimodal_reference' }, [T()], [], '레퍼런스 없음', /레퍼런스가 없어요/);
no({ ...base, mode: 'edit_video' }, [T(), ...refs(0, 2, 0)], [5, 5], '편집에 영상 2', /하나/);
no({ ...base, mode: 'edit_video' }, [T(), ...refs(1, 0, 0)], [], '편집에 영상 없음', /하나/);
no({ ...base, mode: 'edit_video' }, [T(), vid()], [0], '편집 원본 길이를 모름', /길이를 읽지 못/);
no({ ...base, mode: 'edit_video' }, [T(), vid()], [], '편집 원본 길이를 모름(빈 목록)', /길이를 읽지 못/);
no({ ...base, mode: 'multimodal_reference' }, [T(), { type: 'image_url', image_url: { url: 'asset://a-1' } }], [], 'asset:// 는 못 보냄', /주소/);
no({ ...base, mode: 'multimodal_reference' }, [T(), { type: 'image_url', image_url: { url: '' } }], [], '빈 주소', /주소/);
no({ ...base, mode: 'text_to_video', model: 'MiniMax-H3' }, [T()], [], '다른 회사 모델', /FLUX 모델이 아니/);
no({ ...base, mode: 'text_to_video', duration: -1 }, [T()], [], '자동 길이', /자동/);
no({ ...base, mode: 'text_to_video', ratio: '2:1' }, [T()], [], '앱에 없는 비율', /비율/);
// 서버도 따로 막는다(화면을 거치지 않은 요청)
const svNo = (b: any, label: string, re: RegExp) => { const r = flSendBody('flux-3.1-video', b, 0); ok(!r.send && re.test(r.error || ''), `서버: ${label}`, r.error || r.send); };
const good = { prompt: 'x', aspect_ratio: '16:9', duration: 5, resolution: 'hd' };
ok(!!flSendBody('flux-3.1-video', good, 0).send, '서버: 맞는 몸통은 통과');
svNo({ ...good, prompt: '' }, '빈 프롬프트', /비어/); svNo({ ...good, duration: 'auto' }, "'auto' 길이(나온 초를 모름)", /길이/); svNo({ ...good, duration: 21 }, '21초', /길이/);
svNo({ ...good, start_frame: 'https://a/b.png', references: [{ type: 'image', url: 'https://a/c.png' }] }, '첫 프레임 + 레퍼런스', /같이/);
svNo({ ...good, references: refs(9, 0, 0).map(() => ({ type: 'image', url: 'https://a/c.png' })) }, '레퍼런스 9', /8개/);
svNo({ ...good, references: [{ type: 'text', url: 'https://a' }] }, '모르는 종류', /모양/); svNo({ ...good, resolution: 'sd' }, '없는 해상도', /해상도/); svNo({ ...good, aspect_ratio: '5:4' }, '없는 비율', /비율/); svNo(null, '몸통 없음', /비어/);
ok(flSendBody('flux-3.1-video', { ...good, mode: 'fast' }, 0).send?.mode === 'quality' && flSendBody('flux-3.1-video-fast', { ...good, mode: 'quality' }, 0).send?.mode === 'fast', '서버: 품질은 모델이 정한다(몸통의 mode 를 믿지 않음 — 단가가 갈린다)');
// 가짜 규칙 자체가 거르는가(헛통과 막기)
ok(!!flxInvalid({ prompt: 'x', generate_audio: true }) && !!official({ prompt: 'x', generate_audio: true }), '규칙: 모르는 칸은 거절');
ok(!!flxInvalid({ prompt: 'x', start_frame: 'https://a/b', references: [{ type: 'image', url: 'https://a/b' }] }), '규칙: start_frame + references 거절');
ok(!!flxInvalid({ prompt: 'x', duration: 4 }) && !!flxInvalid({ prompt: 'x', duration: 21 }) && !!flxInvalid({ prompt: 'x', references: [] }) && !!flxInvalid({}), '규칙: 4초 · 21초 · 빈 목록 · 프롬프트 없음 거절');
ok(!!flxInvalid({ prompt: 'x', references: [{ type: 'image', url: 'https://a', role: 'r' }] }), '규칙: 레퍼런스의 모르는 칸 거절');

// ── ② 프롬프트 ──
ok(flPromptText('[Image 1] 과 [Image 2] 가 [Video 1] 처럼 [Audio 3]') === 'image 1 과 image 2 가 video 1 처럼 audio 3', '태그 → image N', flPromptText('[Image 1] 과 [Image 2] 가 [Video 1] 처럼 [Audio 3]'));
ok(flPromptText('[Image 1]2명이 [Image 2][Image 3]a와 [Video 1]처럼 the[Audio 1]') === 'image 1 2명이 image 2 image 3 a와 video 1처럼 the audio 1', '붙여 쓴 숫자 · 영문 · 태그가 번호에 섞이지 않음', flPromptText('[Image 1]2명이 [Image 2][Image 3]a와 [Video 1]처럼 the[Audio 1]'));
ok(flPromptText('[Start Frame] 에서') === 'the first frame 에서' && flPromptText('[Imagine 1]') === '[Imagine 1]', '프레임 칸 · 태그 아닌 대괄호');
// ── ③ 편집 길이 ──
for (const [src, want] of [[4.5, 5], [4.9, 5], [5, 5], [5.04, 5], [5.25, 5], [5.3, 6], [7.4, 8], [8, 8], [19.9, 20], [20, 20], [20.1, 20], [31, 20]]) ok(flEditSec(src) === want, `편집 길이 ${src} → ${want}`, String(flEditSec(src)));
{ const r = flPayload({ ...base, mode: 'multimodal_reference' }, [T(), ...refs(1, 2, 0)], [4.26, 3.337]); ok(r.used?.inSec === 7.6, '넣은 영상 초 = 영상들의 합(둘째 자리)', r.used); }

// ── ④ 응답 ──
const req = { res: '1080p', dur: 8, ratio: '16:9', refs: 3, inSec: 4.5 };
const N = (j: any, q: any = req) => flNormalize(j, 'flux-3.1-video', q);
ok(N({ id: 'a', status: 'Pending' }).status === 'queued' && N({ id: 'a', status: 'Reasoning' }).status === 'running' && N({ id: 'a', status: 'Generating' }).status === 'running', 'Pending → 대기 · Reasoning/Generating → 진행');
ok(S.StatusResponse.enum.every((s: string) => flHasStatus({ status: s })), '공식 스키마의 상태를 모두 안다', S.StatusResponse.enum.filter((s: string) => !flHasStatus({ status: s })));
const r1 = N({ id: 'a', status: 'Ready', cost: 12.5, result: { sample: 'https://delivery.eu.bfl.ai/x.mp4?sig=1' } });
ok(r1.status === 'succeeded' && r1.content?.video_url === 'https://delivery.eu.bfl.ai/x.mp4?sig=1' && r1.resolution === '1080p', 'Ready → 성공 · 주소', r1);
ok(r1.hw?.outSec === 8 && r1.hw?.inSec === 4.5 && r1.hw?.refs === 3 && r1.hw?.credits === 12.5 && r1.hw?.resolution === '1080p' && r1.hw?.endAt === 0, '시트 값(끝난 시각은 서버가 채움)', r1.hw);
ok(!('credits' in (N({ id: 'a', status: 'Ready', result: { sample: 'https://delivery.eu.bfl.ai/x.mp4' } }).hw || {})) && N({ id: 'a', status: 'Ready', cost: 0, result: { sample: 'https://delivery.eu.bfl.ai/x.mp4' } }).hw?.credits === 0, 'cost 없음 → 칸 없음 · 0 은 0');
ok(N({ id: 'a', status: 'Ready', result: { sample: 'https://delivery.isr.bfl.ai/x.mp4' } }, { ...req, cost: 37.5 }).hw?.credits === 37.5 && N({ id: 'a', status: 'Ready', cost: 12.5, result: { sample: 'https://delivery.isr.bfl.ai/x.mp4' } }, { ...req, cost: 37.5 }).hw?.credits === 12.5,
  '끝난 답에 cost 가 없으면 접수 값, 있으면 그 값');
ok(!('credits' in (N({ id: 'a', status: 'Ready', cost: 'x', result: { sample: 'https://d.bfl.ai/x.mp4' } }).hw || {})), 'cost 가 숫자가 아니면 안 적음');
ok(!N({ id: 'a', status: 'Ready', result: { sample: 'https://delivery.eu.bfl.ai/x.mp4' } }, null).hw, '보낸 값을 모르면 시트 줄을 안 만듦');
{ const r = N({ id: 'a', status: 'Ready', result: {} }); ok(r.status === 'running' && r.no_url === true && r.hw?.outSec === 8 && r.hw?.refs === 3, 'Ready 인데 주소 없음 → 카드는 진행 중 · 시트 값은 있음(청구됨)', r); }
ok(!N({ id: 'a', status: 'Pending', cost: 9 }).hw && !N({ id: 'a', status: 'Error', cost: 9 }).hw, '끝나지 않은 것 · 실패는 시트 값 없음');
ok(!flFailTrusted({ status: 'error', message: 'upstream unavailable' }, 't1') && !flFailTrusted({ id: 't2', status: 'Error' }, 't1') && flFailTrusted({ id: 't1', status: 'Error' }, 't1') && flFailTrusted({ status: 'Request Moderated' }, 't1') && flFailTrusted({ id: 't1', status: 'Failed' }, 't1'), "'error' 는 작업 번호가 같을 때만 실패로 믿음");
for (const s of ['Error', 'Failed', 'Request Moderated', 'Content Moderated', 'No Card Generated']) { const r = N({ id: 'a', status: s }); ok(r.status === 'failed' && r.charged === 'none' && /^fltask_/.test(r.error?.code) && !r.hw, `${s} → 실패 · 과금 없음`, r); }
{ const r = N({ id: 'a', status: 'Content Moderated', details: { 'Moderation Reasons': ['Derivative Works Filter'] } }); ok(r.error.code === 'fltask_output_moderated' && /Derivative Works/.test(r.error.message), '검수 까닭을 싣는다', r.error); }
ok(N({ id: 'a', status: 'Request Moderated' }).error.code === 'fltask_input_moderated', '입력 검수 구분');
ok(N({ id: 'a', status: '처음 보는 상태' }).status === 'running' && !flHasStatus({ status: '처음 보는 상태' }), '모르는 상태 → 진행 중');
ok(flNotFound({ status: 'Task not found' }) && N({ id: 'a', status: 'Task not found' }).status === 'running' && !flHasStatus(null) && !flHasStatus({ detail: 'x' }), '없는 작업은 서버가 나이로 정함');
{ const H = 3600_000, L = (s: string, h: number) => flLost({ id: 'a', status: s }, h * H);
  ok(!L('Generating', 1.9) && L('Generating', 2.1) && !L('Pending', 23) && L('Pending', 25) && !L('처음 보는 상태', 23) && L('처음 보는 상태', 25), "결과가 지워진 작업은 'Generating' 이라고 답한다 — 2시간 뒤 닫음 · 대기 · 모르는 상태는 하루");
  ok(['Ready', 'Error', 'Request Moderated', 'Content Moderated', 'No Card Generated', 'Task not found', ''].every((s) => !L(s, 999)) && !flLost(null, 999 * H), '끝난 상태 · 빈 답은 나이로 닫지 않음'); }

// ── ⑤ 오류 · 과금 · 주소 ──
ok(flErrorMessage({ detail: 'Insufficient credits' }) === 'Insufficient credits' && /references: List should/.test(flErrorMessage({ detail: [{ loc: ['body', 'references'], msg: 'List should have at most 8 items' }] })), '오류 글 읽기');
ok([400, 402, 403, 404, 422, 429].every(s => flCreateCharged(s) === 'none') && [408, 500, 502, 503, 200].every(s => flCreateCharged(s) === 'unknown'), '4xx(408 빼고) = 과금 없음 · 5xx · 408 · 번호 없는 200 = 모름');
ok(flKeyBad(401, '') && flKeyBad(403, '') && flKeyBad(422, 'Invalid API key format') && !flKeyBad(422, 'references: too long') && !flKeyBad(402, ''), '키가 틀렸다는 답 가리기');
ok(flHostOk('api.bfl.ai') && flHostOk('delivery.us2.bfl.ai') && !flHostOk('bfl.ai.evil.com') && !flHostOk('evilbfl.ai') && !flHostOk(''), '호스트 — bfl.ai 아래만(점 경계)');
ok(flPollUrlOk('https://api.eu1.bfl.ai/v1/get_result?id=a') && !flPollUrlOk('http://api.bfl.ai/v1/get_result?id=a') && !flPollUrlOk('https://api.bfl.ai.fw-evil.invalid/x') && !flPollUrlOk('https://u:p@api.bfl.ai/x') && !flPollUrlOk('https://api.bfl.ai:8443/x') && !flPollUrlOk(null) && !flPollUrlOk('javascript:1'), '조회 주소 — https · bfl.ai 만(키가 나가는 곳)');
ok(!flPollUrlOk('http://127.0.0.1:3946/x') && flPollUrlOk('http://127.0.0.1:3946/x', 'http://127.0.0.1:3946') && !flPollUrlOk('http://127.0.0.1:9999/x', 'http://127.0.0.1:3946'), '가짜 서버는 그 주소를 켰을 때만');
ok(FL_TASK_RE.test('3f1c9a52-8d0e-4b7a-9c55-1f2e3d4c5b6a') && !FL_TASK_RE.test('../x') && !FL_TASK_RE.test('a?b=c&d'), '작업 번호 모양');
ok(FL_MODEL_RE.test('flux-3.1-video') && FL_MODEL_RE.test('flux-3.1-video-fast') && !FL_MODEL_RE.test('flux-3-video') && flModeOf('flux-3.1-video-fast') === 'fast', '모델 이름');

// ── ⑥ 사람 말 ──
const say = (code: string, message: string, charged?: string) => translateError(`${code}: ${message}`, { model: 'flux-3.1-video', ...(charged ? { charged } : {}) } as any);
const korean = (s: string) => /[가-힣]/.test(s) && !/undefined|\[object/.test(s);
for (const [code, msg, re] of [['fl_402', 'Insufficient credits.', /크레딧/], ['fl_429', 'too many', /동시|한도/], ['fl_403', 'Not authenticated', /키/], ['fl_422', 'references: List should have at most 8 items', /FLUX/], ['fl_500', 'Internal Server Error', /FLUX|서버/],
  ['fltask_input_moderated', 'Request Moderated', /검수/], ['fltask_output_moderated', 'Derivative Works Filter', /검수/], ['fltask_failed', 'Error', /실패|다시/]] as [string, string, RegExp][]) {
  const t = say(code, msg); ok(korean(t) && re.test(t), `사람 말: ${code}`, t);
}

if (fails.length) { const by = new Map<string, number>(); for (const f of fails) { const k = f.split(':')[0]; by.set(k, (by.get(k) || 0) + 1); } console.log([...by].map(([k, n]) => `  ✗ ${n}× ${k}`).join('\n')); console.log(fails.slice(0, 20).map(f => `  ✗ ${f.slice(0, 400)}`).join('\n')); }
console.log(`FLUX 문서 규칙 · 공식 스키마에 대 본 요청 ${made}개`);
console.log(`통과 ${pass} 실패 ${fail}`);
process.exit(fail ? 1 : 0);
