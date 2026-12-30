// Kling 요청 · 응답 확인(26.12.15~) — 앱을 띄우지 않는다(돈 안 듦 · 몇 초).
//   ① src/lib/kling.ts klPayload 가 만드는 요청을 문서 규칙(fakes/kling-rules.mjs — 앱 코드를 안 읽고 문서표를 옮긴 것)에 대 본다:
//      모델(3.0 · 3.0 Omni — 4.0 계열은 12/16 뺐다) × 모드 × 레퍼런스 × 해상도 × 비율 × 길이 × 소리 × 멀티샷 × 넣은 영상 길이.
//      만든 요청은 문서를 지켜야 하고, 앱이 막은 것은 '사람이 고른 그대로 보낸 요청'(naive)도 문서가 막아야 한다(앱이 괜히 막지 않게).
//   ② 고른 값이 그대로 나갔나(해상도 · 길이 · 소리 · 멀티샷 · 비율) ③ 프롬프트 태그 ④ 응답 바꾸기 · 시트 값 ⑤ 오류 코드 · 과금 문구.
// 실행: node_modules/.bin/tsx tests/harness/kling/payload-check.ts  (verify.mjs 의 units kl-payload 가 부른다)
import { klPayload, klPromptText, klNormalize, klErrorOf, klCreateCharged, klKindOf, klResultHostOk, KL_SPEC, klHasOf, klAudioProblem, klMultiShotProblem, isKlingModel, klOpenFrom, KL_PERSONAL_OPEN, KL_SOON_TEXT, KL_SOON_MODELS, KL_MODELS, klSoonName, klSoonText } from '../../../src/lib/kling';
import { klErrorText } from '../../../src/lib/translate-error';
// @ts-ignore — 문서 규칙(JS)
import { klDocInvalid } from '../fakes/kling-rules.mjs';

let pass = 0, fail = 0;
const fails: string[] = [];
const kinds = new Map<string, number>();
const ok = (cond: boolean, name: string, detail = '') => { if (cond) pass++; else { fail++; const k = name.split(':')[0]; kinds.set(k, (kinds.get(k) || 0) + 1); if ((kinds.get(k) || 0) <= 3) fails.push(`${name}${detail ? ' — ' + detail : ''}`); } };

// 서버가 실제로 넘기는 몸통(server.ts /api/kling/tasks — prompt|contents · settings · options 만).
const wire = (kind: string, b: any) => ({ ...(kind === 'text-to-video' ? { prompt: b.prompt } : { contents: b.contents }), settings: b.settings, options: { external_task_id: 'fw-x', watermark_info: { enabled: false } } });

// 문서에서 옮긴 '어느 주소로 가나'(앱 표를 안 읽는다). 4.0 · 4.0 Flash 는 12/16 앱에서 뺐다(리소스 팩을 따로 사야 함) — 아래 ② 에서 '안 나감' 만 본다.
const PATH: Record<string, Record<string, string>> = {
  'kling-3.0': { text_to_video: 'text-to-video', image_to_video_first: 'image-to-video', image_to_video_first_last: 'image-to-video' },
  'kling-3.0-omni': { image_to_video_first: 'omni-video', image_to_video_first_last: 'omni-video', multimodal_reference: 'omni-video', edit_video: 'omni-video' },
};
const pathOf = (model: string, mode: string) => PATH[model]?.[mode] ? `${PATH[model][mode]}/${model}` : '';

// 앱이 보내기 전에 하는 일(store applyModeConstraints — 모델 표의 adaptiveOnly · ratios · noAdaptive · noAutoDuration) 흉내.
const RATIOS3 = ['16:9', '9:16', '1:1'];
function constrain(model: string, mode: string, ratio: string, dur: number) {
  const frames = mode.startsWith('image_to_video') || mode === 'edit_video';
  let r = ratio;
  if (frames) r = 'adaptive';
  else if (!RATIOS3.includes(r)) r = '16:9';
  let d = dur;
  if (d === -1) d = 5;
  d = Math.max(3, Math.min(15, d));
  return { ratio: r, duration: d };
}

const U = (n: string) => `https://r2.example/${n}?X-Amz-Signature=x`;
const img = (role?: string) => ({ type: 'image_url', image_url: { url: U('a.png') }, ...(role ? { role } : {}) });
const vid = () => ({ type: 'video_url', video_url: { url: U('v.mp4') }, role: 'reference_video' });
const aud = () => ({ type: 'audio_url', audio_url: { url: U('a.wav') }, role: 'reference_audio' });
const refs = (i: number, v: number) => [...Array(i)].map(() => img('reference_image')).concat([...Array(v)].map(vid) as any);
const MEDIA: Record<string, any[][]> = {
  text_to_video: [[]],
  image_to_video_first: [[img()], [img(), img()]],
  image_to_video_first_last: [[img('first_frame'), img('last_frame')], [img('last_frame'), img('first_frame')], [img('first_frame')], [img('last_frame'), img('last_frame')]],
  multimodal_reference: [refs(1, 0), refs(3, 1), refs(4, 1), refs(5, 1), refs(7, 0), refs(8, 0), refs(10, 0), refs(11, 0), refs(10, 5), refs(0, 1), refs(0, 2), refs(2, 6), []],
  edit_video: [refs(0, 1), refs(0, 2), refs(1, 1), []],
};
const SECS = (n: number) => n ? [Array(n).fill(5), Array(n).fill(16), Array(n).fill(21), [31, ...Array(n - 1).fill(5)]] : [[]];
const RES = ['720p', '1080p', '4k', '2k'];
const RATIO_IN = ['adaptive', '16:9', '21:9', '1:1', '4:3'];
const DURS = [3, 5, 10, 15, 20, 30, -1, 2, 31];
const AUDIO: (string | undefined)[] = [undefined, 'native', 'off', 'original'];
const MS: (boolean | undefined)[] = [undefined, true, false];
const PROMPT: Record<string, string> = {
  text_to_video: '바닷가를 걷는 사람',
  image_to_video_first: '[Image 1] 의 사람이 걷는다',
  image_to_video_first_last: '[Start Frame] 에서 [End Frame] 으로',
  multimodal_reference: '[Image 1] 이 [Video 1] 처럼 걷는다',
  edit_video: '[Video 1] 의 하늘을 붉게',
};

let made = 0, refused = 0, strictRefused = 0;
for (const model of Object.keys(PATH)) for (const mode of Object.keys(PATH[model])) for (const media of MEDIA[mode]) {
  const nv = media.filter((c: any) => c.type === 'video_url').length;
  for (const secs of SECS(nv)) for (const res of RES) for (const ratio0 of RATIO_IN) for (const dur0 of DURS) for (const audio_mode of AUDIO) for (const multi_shot of MS) {
    const { ratio, duration } = constrain(model, mode, ratio0, dur0);
    // 프롬프트의 [Image 1] · [Video 1] 은 그 종류가 있을 때만(앱도 없는 칩은 못 넣는다)
    let text = PROMPT[mode];
    if (!media.some((c: any) => c.type === 'image_url')) text = text.replace('[Image 1]', '사람');
    if (!nv) text = text.replace('[Video 1]', '영상');
    if (mode === 'image_to_video_first_last' && !(media.some((c: any) => c.role === 'first_frame') && media.some((c: any) => c.role === 'last_frame'))) text = '걷는다';
    const s = { model, mode, resolution: res, ratio, duration, audio_mode, multi_shot };
    const content = [{ type: 'text', text }, ...media];
    const r = klPayload(s as any, content, secs);
    // 화면(기본)은 안 되는 소리 · 멀티샷을 패널이 잠가 보인 값으로 보낸다 · 에이전트(strict)는 그 조합을 거절한다(12/15~). 둘 다 같은 표에서 본다.
    const rs = klPayload(s as any, content, secs, true);
    const has = klHasOf(mode, nv);
    const audioConflict = !!klAudioProblem(model, mode, has, audio_mode), msConflict = !!klMultiShotProblem(model, mode, has, multi_shot);
    const name = `${model} ${mode} 사진${media.length - nv} 영상${nv}(${secs.join('+') || '-'}초) ${res} ${ratio} ${duration}초 소리${audio_mode ?? '-'} 멀티샷${multi_shot ?? '-'}`;
    // 사람이 고른 그대로 보낸 요청(naive) — 앱 규칙을 거치지 않고 문서 칸으로 옮긴 것.
    const p = pathOf(model, mode);
    const kind = p.split('/')[0];
    const naiveSt: any = { resolution: res };
    naiveSt.duration = duration;
    if (kind !== 'image-to-video' && ratio !== 'adaptive') naiveSt.aspect_ratio = ratio;
    naiveSt.audio = audio_mode ?? 'off';
    naiveSt.multi_shot = multi_shot ?? true;
    const frameIds = kind === 'omni-video';
    const naiveContents: any[] = [{ type: 'prompt', text: 'x' }];
    if (mode.startsWith('image_to_video')) {
      const imgs = media.filter((c: any) => c.type === 'image_url');
      imgs.forEach((c: any, i: number) => {
        const t = mode === 'image_to_video_first' ? 'first_frame' : (c.role || (i ? 'last_frame' : 'first_frame'));
        naiveContents.push(frameIds ? { type: t, url: U('a.png'), id: `f${i}x` } : { type: t, url: U('a.png') });
      });
      if (nv) naiveContents.push({ type: 'feature_video', url: U('v.mp4'), id: 'v1x' });
    } else {
      media.forEach((c: any, i: number) => naiveContents.push({ type: c.type === 'image_url' ? 'refer_image' : mode === 'edit_video' ? 'base_video' : 'feature_video', url: U('x'), id: `r${i}x` }));
    }
    const naive = kind === 'text-to-video' ? { prompt: 'x', settings: naiveSt } : { contents: naiveContents, settings: naiveSt };
    // 앱이 일부러 다르게 보내는 것(패널에 보이는 규칙): 3.0 Omni 편집 · 참고 영상의 멀티샷 고정값 · 고를 수 없는 소리 칸.
    // 앱 모드의 뜻: 첫+끝 모드는 첫 · 끝 프레임 한 장씩(문서는 첫만도 받지만 그건 첫 프레임 모드다).
    const pair = media.some((c: any) => c.role === 'first_frame') && media.some((c: any) => c.role === 'last_frame') && media.length === 2;
    // 레퍼런스 모드는 레퍼런스가 하나는 있어야 · 편집 모드는 고칠 영상이 꼭 하나(문서는 글만 보낸 omni 도 받지만 그건 앱의 글→영상이다).
    const naiveWhy = !p ? '없는 모드' : mode === 'image_to_video_first_last' && !pair ? '첫+끝 모드에 한 쌍이 아님'
      : mode === 'multimodal_reference' && !media.length ? '레퍼런스 모드에 레퍼런스 없음' : mode === 'edit_video' && nv !== 1 ? '편집 모드에 영상이 하나가 아님'
      : klDocInvalid(p, naive, secs);
    if (r.body) {
      made++;
      ok(r.kind === kind, `주소 종류: ${name}`, `${r.kind} ≠ ${kind}`);
      const w = wire(r.kind!, r.body);
      const why = klDocInvalid(p, w, secs);
      ok(!why, `만든 요청이 문서를 지킴: ${name}`, why);
      const st: any = (r.body as any).settings;
      ok(st.resolution === res, `해상도 그대로: ${name}`);
      ok(st.duration === duration, `길이 그대로: ${name}`, String(st.duration));
      ok(st.dynamic_range === undefined, `HDR 칸 없음(4.0 계열만 — 뺐다): ${name}`, String(st.dynamic_range));
      if (kind === 'image-to-video') ok(st.aspect_ratio === undefined, `image-to-video 에 비율 없음: ${name}`);
      else if (ratio !== 'adaptive') ok(st.aspect_ratio === ratio, `비율 그대로: ${name}`, String(st.aspect_ratio));
      if (audio_mode && st.audio !== undefined && st.audio !== audio_mode) {
        // 다르게 나가도 되는 것은 그 자리에서 안 되는 값뿐(3.0 Omni 참고 영상의 native · 편집의 native · 영상 없는 original) — 화면은 패널이 잠가 보인 값으로 보낸다(문서 대조는 위 '만든 요청이 문서를 지킴').
        ok(audioConflict, `소리 그대로(고정 칸 아니면): ${name}`, `${audio_mode} → ${st.audio}`);
      }
      ok(typeof st.audio === 'string' && r.used!.audio === st.audio, `소리 늘 적어 보냄 · 카드 기록 = 나간 소리: ${name}`);
      ok(typeof st.multi_shot === 'boolean' && r.used!.multi_shot === st.multi_shot, `멀티샷 늘 적어 보냄 · 카드 기록 = 나간 값: ${name}`);
      if (multi_shot !== undefined && !msConflict) ok(st.multi_shot === multi_shot, `멀티샷 그대로: ${name}`, `${multi_shot} → ${st.multi_shot}`);
      // 에이전트(strict) — 소리 · 멀티샷이 안 되는 값이면 이유와 함께 거절, 아니면 화면과 똑같은 몸통.
      if (audioConflict || msConflict) { strictRefused++; ok(!rs.body && !!rs.error && (audioConflict ? /소리/ : /멀티샷/).test(rs.error), `에이전트는 안 되는 소리 · 멀티샷을 거절: ${name}`, rs.error || 'body'); }
      else ok(JSON.stringify(rs.body) === JSON.stringify(r.body), `에이전트도 같은 몸통: ${name}`);
    } else {
      refused++;
      ok(!!naiveWhy, `문서는 받는데 앱이 막음: ${name}`, r.error);
      ok(!rs.body, `화면이 막은 건 에이전트도 막음: ${name}`);
      ok(!!r.error && /[가-힣]/.test(r.error), `거절 이유가 한국어: ${name}`, r.error);
    }
  }
}
ok(made > 2000, `만든 요청 수 ${made}`, String(made));
ok(refused > 500, `거절한 조합 수 ${refused}`, String(refused));
ok(strictRefused > 100, `에이전트만 거절한 조합 수 ${strictRefused}`, String(strictRefused));

// ── ② 꼭 맞아야 하는 몇 가지(문서 문장 그대로) ──
const one = (s: any, media: any[], text = '걷는다', secs: number[] = [], strict = false) => klPayload({ resolution: '1080p', ratio: '16:9', duration: 5, ...s }, [{ type: 'text', text }, ...media], secs, strict);
// 4.0 · 4.0 Flash 는 12/16 뺐다(사용자 "패키지 따로 사야되더라") — 옛 프로젝트 · 에이전트가 그 이름을 보내도 Kling 까지 안 나간다(과금 없음).
for (const m of ['kling-4.0', 'kling-4.0-flash']) {
  const r = one({ model: m, mode: 'text_to_video' }, []);
  ok(!r.body && /Kling 모델이 아니에요/.test(r.error || '') && !isKlingModel(m) && klKindOf(m, 'text_to_video') === undefined, `${m} 는 안 나감(뺀 모델)`, r.error);
}
{
  const r = one({ model: 'kling-3.0', mode: 'text_to_video', resolution: '4k', hdr: true } as any, []);
  ok((r.body as any)?.settings?.resolution === '4k' && (r.body as any).settings.dynamic_range === undefined && (r.body as any).settings.audio === 'off', '3.0 4K — 남아 있던 hdr 값은 안 나감 · 소리 기본 off', JSON.stringify((r.body as any)?.settings) + (r.error || ''));
}
{
  const r = one({ model: 'kling-3.0', mode: 'text_to_video', ratio: 'adaptive' }, []);
  ok(!r.body && /비율/.test(r.error || ''), '3.0 글→영상에 adaptive 를 보내지 않음(비율을 고르라고 거절)', r.error);
  const d = one({ model: 'kling-3.0', mode: 'text_to_video', duration: -1 }, []);
  ok(!d.body && /자동/.test(d.error || ''), '3.0 자동 길이(-1) → 거절(자동 없음)', d.error);
}
{
  const r = one({ model: 'kling-3.0-omni', mode: 'multimodal_reference', ratio: '9:16' }, refs(2, 0));
  ok((r.body as any)?.settings?.aspect_ratio === '9:16', '3.0 Omni 레퍼런스(영상 없음) → 비율 꼭 보냄', r.error);
}
{
  const r = one({ model: 'kling-3.0-omni', mode: 'multimodal_reference', ratio: '16:9' }, refs(1, 1), '[Video 1] 처럼', [5]);
  const st = (r.body as any)?.settings;
  ok(st?.multi_shot === true && st?.audio === 'off', '3.0 Omni 참고 영상 → 멀티샷 true · 소리 off(문서)', JSON.stringify(st) + (r.error || ''));
}
{
  const r = one({ model: 'kling-3.0-omni', mode: 'multimodal_reference', audio_mode: 'native' }, refs(1, 1), 'x', [5]);
  ok((r.body as any)?.settings?.audio === 'off' && r.used?.audio === 'off', '3.0 Omni 참고 영상 + 소리 만들기 → 화면: 패널이 잠가 보인 off 로 보냄', JSON.stringify((r.body as any)?.settings) + (r.error || ''));
  const a = one({ model: 'kling-3.0-omni', mode: 'multimodal_reference', audio_mode: 'native' }, refs(1, 1), 'x', [5], true);
  ok(!a.body && /소리/.test(a.error || ''), '3.0 Omni 참고 영상 + 소리 만들기 → 에이전트: 이유와 함께 거절', a.error);
}
{
  const r = one({ model: 'kling-3.0-omni', mode: 'edit_video', multi_shot: true, audio_mode: 'native' }, refs(0, 1), 'x', [5]);
  ok((r.body as any)?.settings?.multi_shot === false && (r.body as any)?.settings?.audio === 'off', '3.0 Omni 편집 + 멀티샷 · 소리 만들기 → 화면: 잠근 값(멀티샷 false · 소리 off)으로 보냄', JSON.stringify((r.body as any)?.settings) + (r.error || ''));
  const a = one({ model: 'kling-3.0-omni', mode: 'edit_video', multi_shot: true }, refs(0, 1), 'x', [5], true);
  ok(!a.body && /멀티샷/.test(a.error || ''), '3.0 Omni 편집 + 멀티샷 → 에이전트: 이유와 함께 거절', a.error);
}
{
  const r = one({ model: 'kling-3.0-omni', mode: 'edit_video' }, refs(0, 1), 'x', [5]);
  const st = (r.body as any)?.settings;
  ok(st?.multi_shot === false && st?.aspect_ratio === undefined && st?.audio === 'off', '3.0 Omni 편집 기본 → 멀티샷 false · 비율 없음 · 소리 off', JSON.stringify(st) + (r.error || ''));
}
{
  const r = one({ model: 'kling-3.0-omni', mode: 'edit_video', audio_mode: 'original' }, refs(0, 1), '[Video 1] 을 밤으로', [12]);
  const b: any = r.body;
  ok(b?.contents?.[1]?.type === 'base_video' && b.contents[1].id === 'video_1' && b.contents[0].text === '@video_1 을 밤으로' && b.settings.audio === 'original' && b.settings.duration === 5, '3.0 Omni 편집 · 원본 소리 · [Video 1] → @video_1', JSON.stringify(b?.contents?.[0]) + JSON.stringify(b?.settings) + (r.error || ''));
}
{
  const r = one({ model: 'kling-3.0-omni', mode: 'image_to_video_first' }, [img()], '[Image 1] 의 사람이 웃는다');
  const b: any = r.body;
  ok(b?.contents?.[0]?.text === '@start_frame 의 사람이 웃는다' && b.contents[1].id === 'start_frame', '3.0 Omni 첫 프레임 — [Image 1] → @start_frame(id 와 같게)', JSON.stringify(b?.contents));
}
{
  const r = one({ model: 'kling-3.0', mode: 'image_to_video_first' }, [img()], '[Image 1] 의 사람이 웃는다');
  const b: any = r.body;
  ok(b?.contents?.[0]?.text === 'the first frame 의 사람이 웃는다' && b.contents[1].id === undefined, '3.0 첫 프레임 — id 칸 없음 · @ 대신 말', JSON.stringify(b?.contents));
}
{
  const r = one({ model: 'kling-3.0', mode: 'image_to_video_first_last' }, [img('last_frame'), img('first_frame')], '[Start Frame] → [End Frame]');
  const b: any = r.body;
  ok(b?.contents?.[1]?.type === 'first_frame' && b.contents[2].type === 'last_frame', '첫 · 끝 프레임 순서(문서: 첫이 먼저)', JSON.stringify(b?.contents?.map((x: any) => x.type)));
}
{
  const r = one({ model: 'kling-3.0', mode: 'text_to_video' }, [], 'a'.repeat(3073));
  ok(!r.body && /3,072/.test(r.error || ''), '3.0 프롬프트 3072자 넘으면 거절', r.error);
  ok(!!one({ model: 'kling-3.0', mode: 'text_to_video' }, [], 'a'.repeat(3072)).body, '3.0 프롬프트 3072자는 됨');
}
{
  const r = one({ model: 'kling-3.0-omni', mode: 'multimodal_reference' }, [img('reference_image'), aud()]);
  ok(!r.body && /오디오/.test(r.error || ''), '오디오 레퍼런스 → 거절', r.error);
}
ok(klKindOf('kling-3.0-omni', 'text_to_video') === undefined, '3.0 Omni 에는 글→영상 없음');
ok(['s15-kling.klingai.com', 'klingai.com', 'h1.inkwai.com', 'v4-kling.kechuangai.com'].every(klResultHostOk) && !['evilklingai.com', 'klingai.com.evil.io', 'inkwai.com.x.io', 'example.com', ''].some(klResultHostOk), '결과 호스트: 세 도메인 아래만(점 경계)');
ok(JSON.stringify(Object.keys(KL_SPEC)) === '["kling-3.0","kling-3.0-omni"]', '모델 둘(3.0 · 3.0 Omni — 4.0 계열은 12/16 뺐다)', Object.keys(KL_SPEC).join(' '));

// ── ③ 프롬프트 태그 ──
ok(klPromptText('[Image 1] [Image 10] [Video 2] [Start Frame] [End Frame]') === '@image_01 @image_10 @video_2 @start_frame @end_frame', '태그 바꾸기', klPromptText('[Image 1] [Image 10] [Video 2] [Start Frame] [End Frame]'));

// ── ④ 응답 바꾸기 · 시트 값(트래커_보고_규격.md 3-2-1) ──
{
  const t = { id: '943539593730219878', status: 'succeeded', update_time: 1765800000000, outputs: [{ type: 'video', url: 'https://v1-kling.klingai.com/x.mp4', duration: '10.2' }], usage: { input_duration: '6.5', output_duration: '10.04' } };
  const n = klNormalize(t, 'kling-3.0-omni', { res: '4k', dur: 10, audio: 'off', inSec: 6.5, ratio: '9:16' });
  ok(n.status === 'succeeded' && n.content?.video_url === t.outputs[0].url, '성공 → BytePlus 모양');
  ok(n.hw?.outSec === 10 && n.hw?.inSec === 6.5 && n.hw?.resolution === '4k' && n.hw?.ratio === '9:16' && n.hw?.sound === 'off' && !('dr' in (n.hw || {})), '시트 값 = 요청 값(길이 · 소리 · 넣은 영상 초) · HDR 칸 없음', JSON.stringify(n.hw));
  ok(typeof n.id === 'string' && n.id === '943539593730219878', '작업 번호는 글자 그대로(18자리 숫자로 바꾸지 않음)');
  const n2 = klNormalize({ ...t, usage: undefined }, 'kling-3.0');
  ok(n2.hw?.outSec === 10.2 && n2.hw?.sound === 'off', '요청 값이 없는 옛 기록 → 실제 파일 초(outputs.duration) · 소리 off', JSON.stringify(n2.hw));
  const n3 = klNormalize({ ...t, usage: undefined }, 'kling-3.0', { res: '1080p', dur: 7, audio: 'native', inSec: 0 });
  ok(n3.hw?.outSec === 7 && n3.hw?.sound === 'native', '3.0 시트 값 = 요청한 길이 · 소리', JSON.stringify(n3.hw));
  const f = klNormalize({ id: '1', status: 'failed', message: 'risk' }, 'kling-3.0');
  ok(f.status === 'failed' && f.error?.code === 'kltask_failed' && /risk/.test(f.error?.message || ''), '실패 → kltask_failed + 원문');
  ok(klNormalize({ id: '1', status: 'processing' }, 'kling-3.0').status === 'running', 'processing → running');
  ok(klNormalize({ id: '1', status: 'submitted' }, 'kling-3.0').status === 'queued', 'submitted → queued');
}

// ── ⑤ 오류 코드 · 과금 문구 ──
ok(klErrorOf({ code: 1201, message: 'bad', request_id: 'r' }, 400)?.code === '1201', '오류 모양 읽기');
ok(klErrorOf({ code: 0, data: {} }, 200) === null, '성공은 오류 아님');
ok(klCreateCharged(400, '1201') === 'none' && klCreateCharged(429, '1303') === 'none', '만들기 전 거절 → 과금 없음');
ok(klCreateCharged(500, '5000') === 'unknown' && klCreateCharged(504, '') === 'unknown', '서버 오류 → 모름');
for (const [e, re] of [
  ['kl_1102: pack empty', /리소스 팩.*과금 없음/s], ['kl_1301: risk', /검수.*과금 없음/s], ['kl_1303: busy', /동시 작업.*과금 없음/s],
  ['kl_5001: maint', /점검.*차감 내역/s], ['kltask_failed: risk control', /생성에 실패.*차감 내역.*risk control/s], ['kl_1002: aksk', /옛 AK\/SK/],
  ['http_502: <html>', /HTTP 502.*차감 내역/s], ['TaskNotFound: x', /30일/], ['KlingNoCancel: 취소 없음', /^취소 없음$/],
] as [string, RegExp][]) ok(re.test(klErrorText(e, false)), `오류 문구: ${e}`, klErrorText(e, false));
ok(!/과금 없음/.test(klErrorText('kltask_failed: x', false)), '생성 실패는 과금 없음이라 하지 않음');
// 출시 예정 잠금(26.12.17~) — 회사판은 게이트웨이 값 SEEDANCE_KLING_OPEN 이 딱 '1' 일 때만 열린다 · 개인판은 앱 판(KL_PERSONAL_OPEN) · 개인판은 그 값을 안 본다.
for (const [env, personal, want] of [[{}, false, false], [{ SEEDANCE_KLING_OPEN: '1' }, false, true], [{ SEEDANCE_KLING_OPEN: ' 1 ' }, false, true], [{ SEEDANCE_KLING_OPEN: '0' }, false, false],
  [{ SEEDANCE_KLING_OPEN: 'true' }, false, false], [{ SEEDANCE_KLING_OPEN: '' }, false, false], [{ SEEDANCE_KLING_OPEN: '1' }, true, KL_PERSONAL_OPEN], [{}, true, KL_PERSONAL_OPEN]] as [Record<string, string>, boolean, boolean][])
  ok(klOpenFrom(env, personal) === want, `잠금: ${JSON.stringify(env)} ${personal ? '개인판' : '회사판'} → ${want ? '열림' : '닫힘'}`);
ok(KL_PERSONAL_OPEN === true, '잠금: 개인판도 열림(26.12.30 — 닫을 때 이 줄도 고친다)');
// 4.0 계열은 3.0 이 열려도 늘 출시 예정(26.12.30~) — 보낼 수 있는 모델과 겹치지 않고, 거절 글이 그 모델 이름을 말한다.
ok(KL_SOON_MODELS.map((m) => m.id).join() === 'kling-4.0,kling-4.0-flash', '출시 예정 줄은 4.0 · 4.0 Flash 둘');
ok(KL_SOON_MODELS.every((m) => !isKlingModel(m.id) && !(m.id in KL_SPEC)) && KL_MODELS.every((m) => !klSoonName(m)), '출시 예정 모델은 규칙표에 없고 · 3.0 둘은 출시 예정이 아님');
ok(/^Kling 4\.0 은\(는\) 출시 예정.*과금 없음/.test(klSoonText('kling-4.0')) && /^Kling 4\.0 Flash 은\(는\) 출시 예정/.test(klSoonText('kling-4.0-flash')) && klSoonText('kling-3.0') === KL_SOON_TEXT, '출시 예정 거절 글에 모델 이름', klSoonText('kling-4.0'));
ok(/출시 예정/.test(KL_SOON_TEXT) && /과금 없음/.test(KL_SOON_TEXT), '잠금: 거절 글에 출시 예정 · 과금 없음');

console.log(`Kling 문서 규칙 대조 — 만든 요청 ${made} · 거절 ${refused} · 에이전트만 거절 ${strictRefused} · 통과 ${pass} 실패 ${fail}`);
for (const f of fails) console.log('✗ ' + f);
for (const [k, n] of kinds) if (n > 3) console.log(`  (… ${k} 모두 ${n}건)`);
process.exit(fail ? 1 : 0);
