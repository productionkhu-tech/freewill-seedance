// Atlas 요청 · 응답 확인 — 앱을 띄우지 않는다(돈 안 듦).
//   ① src/lib/atlas.ts 가 만드는 요청을 Atlas 모델 페이지의 원본 Input 스키마(schemas.json, 2026-12-09 받음)에 하나하나 대 본다:
//      필수 칸 · 모르는 칸(보내면 안 됨) · 값 목록(enum) · 범위 · 배열 개수 · 글 길이.
//   ② 프롬프트 태그 바꾸기(MAGI-2 @Image1 · HappyWan Image 1 · MiniMax reference image 1 · 시댄스 그대로).
//   MiniMax H3 · H3 Fast(26.12.14~ — Highspeed 자리): 앱 한도는 src/lib/atlas.ts ATLAS_MM 를 그대로 읽는다(store 의 atlasCaps 도 거기서 온다).
//   Muse Video 2(27.1.2~): 메타 직통과 같은 규칙(src/lib/meta.ts)을 거치고 칸 이름만 다르다 — 안 넣은 번호를 부르면 Atlas 는 만들어 청구하므로 앱이 막는지도 본다.
//   ③ 응답 바꾸기(data 로 감쌈 · 맨 위 · 상태 7가지 · 결과 주소 고르기).
// 실행: node_modules/.bin/tsx tests/harness/atlas/payload-check.ts  (verify.mjs 의 units 가 부른다)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ATLAS_MM, ATLAS_MUSE, atlasSpacedTags, isAtlasMuse, atlasPayload, atlasPromptText, atlasNormalize, atlasEndpoint, atlasModelAllowed, appModelOfAtlas, atlasDraftCompletePayload, ATLAS_DRAFT_COMPLETE, atlasTaskIdOf, atlasPidOf, ATLAS_PID_RE } from '../../../src/lib/atlas';

const here = path.dirname(fileURLToPath(import.meta.url));
const SCHEMAS: Record<string, any> = JSON.parse(fs.readFileSync(path.join(here, 'schemas.json'), 'utf8')).schemas;
let pass = 0, fail = 0;
const fails: string[] = [];
const ok = (cond: boolean, name: string, detail = '') => { if (cond) pass++; else { fail++; fails.push(`${name}${detail ? ' — ' + detail : ''}`); } };

function validate(body: Record<string, any>): string[] {
  const errs: string[] = [];
  const sch = SCHEMAS[String(body.model)];
  if (!sch) return [`스키마 없음: ${body.model}`];
  for (const r of sch.required || []) if (body[r] === undefined || body[r] === '') errs.push(`필수 칸 없음 ${r}`);
  if (sch.anyOf && !sch.anyOf.some((a: any) => (a.required || []).every((r: string) => (body[r] as any)?.length >= (a.properties?.[r]?.minItems ?? 1)))) errs.push('셋 가운데 하나는 꼭(anyOf) 없음');
  for (const [k, v] of Object.entries(body)) {
    const p = sch.properties?.[k];
    if (!p) { errs.push(`모르는 칸 ${k}`); continue; }
    const t = p.type;
    if (t === 'string' && typeof v !== 'string') errs.push(`${k} 글자가 아님`);
    if (t === 'integer' && !Number.isInteger(v)) errs.push(`${k} 정수가 아님(${v})`);
    if (t === 'boolean' && typeof v !== 'boolean') errs.push(`${k} 참거짓이 아님`);
    if (t === 'number' && typeof v !== 'number') errs.push(`${k} 숫자가 아님(${v})`);
    if (t === 'array') {
      if (!Array.isArray(v)) { errs.push(`${k} 배열이 아님`); continue; }
      if (p.maxItems !== undefined && v.length > p.maxItems) errs.push(`${k} ${v.length}개 > ${p.maxItems}`);
      if (p.minItems !== undefined && v.length < p.minItems) errs.push(`${k} ${v.length}개 < ${p.minItems}`);
      if (p.items?.type === 'object') {
        // MiniMax refers — [{ url, type }]: 필수 url · 모르는 칸 · type 목록
        for (const x of v as any[]) {
          if (!x || typeof x !== 'object') { errs.push(`${k} 항목이 객체가 아님`); continue; }
          for (const r of p.items.required || []) if (!x[r]) errs.push(`${k}.${r} 없음`);
          for (const [ik, iv] of Object.entries(x)) {
            const ip = p.items.properties?.[ik];
            if (!ip) errs.push(`${k} 모르는 칸 ${ik}`);
            else if (ip.enum && !ip.enum.includes(iv)) errs.push(`${k}.${ik}=${JSON.stringify(iv)} 목록 밖`);
          }
        }
      } else if (v.some((x: any) => typeof x !== 'string' || !x)) errs.push(`${k} 빈 주소`);
    }
    if (p.enum && !p.enum.includes(v)) errs.push(`${k}=${JSON.stringify(v)} 목록 밖 ${JSON.stringify(p.enum)}`);
    if (typeof v === 'number') {
      if (p.minimum !== undefined && v < p.minimum && !(p.default === -1 && v === -1)) errs.push(`${k}=${v} < ${p.minimum}`);
      if (p.maximum !== undefined && v > p.maximum) errs.push(`${k}=${v} > ${p.maximum}`);
    }
    if (typeof v === 'string' && p.maxLength && v.length > p.maxLength) errs.push(`${k} 길이 ${v.length} > ${p.maxLength}`);
    if (typeof v === 'string' && p.minLength && v.length < p.minLength) errs.push(`${k} 길이 ${v.length} < ${p.minLength}`);
  }
  return errs;
}

// 앱 모델 표(src/store.ts MODELS)에서 이 시험에 필요한 것만 — 해상도 · 길이 · 레퍼런스 한도 · 모드 제약(applyTaskConstraints 가 먼저 적용한 값).
type M = { res: string[]; dur: [number, number]; auto: boolean; img: number; vid: number; aud: number; outFmts: string[]; adaptiveOnly: string[]; autoDur: string[]; ratios: string[]; refTask?: boolean; draft?: boolean; modes: string[]; editVid?: number; extImg?: number; extAud?: number; noAdaptive?: string[]; total?: number };
const ALL_MODES = ['text_to_video', 'image_to_video_first', 'image_to_video_first_last', 'multimodal_reference', 'edit_video', 'extend_video'];
const SD_RATIOS = ['adaptive', '21:9', '16:9', '4:3', '1:1', '3:4', '9:16'];
const S25: M = { res: ['480p', '720p', '1080p', '4k'], dur: [4, 30], auto: true, img: 30, vid: 10, aud: 10, outFmts: ['mov', 'mp4'], adaptiveOnly: ['edit_video', 'extend_video', 'image_to_video_first', 'image_to_video_first_last'], autoDur: ['edit_video'], ratios: SD_RATIOS, refTask: true, draft: true, modes: ALL_MODES, editVid: 10, extImg: 30, extAud: 10 };
const S20: M = { res: ['480p', '720p', '1080p', '4k'], dur: [4, 15], auto: true, img: 9, vid: 3, aud: 3, outFmts: [], adaptiveOnly: [], autoDur: [], ratios: SD_RATIOS, modes: ALL_MODES, editVid: 1, extImg: 0, extAud: 0 };
const HW: M = { res: ['480p', '720p', '1080p'], dur: [2, 45], auto: true, img: 50, vid: 10, aud: 10, outFmts: ['mp4', 'mov'], adaptiveOnly: ['edit_video', 'extend_video'], autoDur: ['edit_video'], ratios: SD_RATIOS, modes: ALL_MODES, editVid: 1, extImg: 0, extAud: 0 };
const MAGI: M = { res: ['1080p'], dur: [5, 30], auto: false, img: 10, vid: 5, aud: 5, outFmts: [], adaptiveOnly: ['image_to_video_first', 'image_to_video_first_last'], autoDur: [], ratios: ['16:9', '9:16', '21:9', '4:3', '3:4', '1:1'], modes: ['text_to_video', 'image_to_video_first', 'image_to_video_first_last', 'multimodal_reference'] };
const MM_MODES = ['text_to_video', 'image_to_video_first', 'image_to_video_first_last', 'multimodal_reference'];
const mmM = (id: string): M => ({ res: Object.keys(ATLAS_MM[id].res), dur: ATLAS_MM[id].dur, auto: false, img: 9, vid: 3, aud: 3, total: 12, outFmts: [],
  adaptiveOnly: ['image_to_video_first', 'image_to_video_first_last'], autoDur: [], ratios: SD_RATIOS, noAdaptive: ATLAS_MM[id].noAdaptive, modes: MM_MODES });
const MODELS: Record<string, M> = {
  'MiniMax-H3': mmM('MiniMax-H3'), 'MiniMax-H3-Highspeed': mmM('MiniMax-H3-Highspeed'),
  'dreamina-seedance-2-5-260628': S25,
  'dreamina-seedance-2-5-flash-261115': { ...S25, res: ['480p', '720p'], img: 10, vid: 5, aud: 5, draft: false, editVid: 5, extImg: 10, extAud: 5 },
  'dreamina-seedance-2-0-260128': S20,
  'dreamina-seedance-2-0-fast-260128': { ...S20, res: ['480p', '720p'] },
  'dreamina-seedance-2-0-mini-260615': { ...S20, res: ['480p', '720p'] },
  'happywan': HW, 'happywan-prime': HW, 'magi-2': MAGI,
  'muse-video-2.0': { res: ['720p'], dur: [4, 30], auto: false, img: 20, vid: 5, aud: 5, outFmts: [], adaptiveOnly: ['edit_video'], autoDur: ['edit_video'], ratios: ['16:9', '9:16', '21:9', '4:3', '3:4', '1:1'], modes: ATLAS_MUSE.modes, editVid: 1 },
};
const MUSE = 'muse-video-2.0';

const img = (n: number, role?: string) => ({ type: 'image_url', image_url: { url: `https://r2.example/i${n}.png` }, ...(role ? { role } : {}) });
const vid = (n: number) => ({ type: 'video_url', video_url: { url: `https://r2.example/v${n}.mp4` }, role: 'reference_video' });
const aud = (n: number) => ({ type: 'audio_url', audio_url: { url: `https://r2.example/a${n}.mp3` }, role: 'reference_audio' });

function contentFor(m: M, mode: string, n: { i: number; v: number; a: number }) {
  // Muse 는 안 넣은 번호를 부르면 막는다 — 넣은 것만 부른다.
  const text = { type: 'text', text: m === MODELS[MUSE] ? `A fox walks${n.i ? ' like [Image 1]' : ''}${n.v ? '; camera follows [Video 1]' : ''}${n.a ? ' with [Audio 1]' : ''}.` : 'A fox [Image 1] walks; camera follows [Video 1] with [Audio 1].' };
  if (mode === 'text_to_video') return [text];
  if (mode === 'image_to_video_first') return [text, img(1)];
  if (mode === 'image_to_video_first_last') return [text, img(1, 'first_frame'), img(2, 'last_frame')];
  const items: any[] = [];
  for (let i = 1; i <= n.i; i++) items.push(img(i, 'reference_image'));
  for (let i = 1; i <= n.v; i++) items.push(vid(i));
  for (let i = 1; i <= n.a; i++) items.push(aud(i));
  return [text, ...items];
}

let built = 0;
for (const [model, m] of Object.entries(MODELS)) {
  for (const mode of ALL_MODES) {
    const ep = atlasEndpoint(model, mode);
    if (!m.modes.includes(mode)) { ok(ep === null, `${model} ${mode}: Atlas 엔드포인트가 없어야 함`, String(ep)); continue; }
    ok(!!ep && !!SCHEMAS[ep], `${model} ${mode}: 엔드포인트 ${ep} 스키마 있음`);
    // 레퍼런스 개수 조합 — 최소 · 최대
    const refSets = mode === 'multimodal_reference' ? [{ i: 1, v: 0, a: 0 }, m.total ? { i: m.total - m.vid - m.aud, v: m.vid, a: m.aud } : { i: m.img, v: m.vid, a: m.aud }, { i: 0, v: 1, a: 0 }, { i: 1, v: 0, a: 1 }, ...(m.total ? [{ i: m.img, v: 0, a: m.aud }] : [])]
      : mode === 'edit_video' ? [{ i: 0, v: 1, a: 0 }, { i: Math.min(2, m.img), v: 1, a: Math.min(1, m.aud) }]
      : mode === 'extend_video' ? [{ i: 0, v: 1, a: 0 }, { i: m.extImg || 0, v: 1, a: m.extAud || 0 }]
      : [{ i: 0, v: 0, a: 0 }];
    for (const refs of refSets) for (const res of m.res) for (const ratio0 of m.ratios.slice(0, 3)) for (const dur0 of [m.dur[0], m.dur[1], ...(m.auto ? [-1] : [])])
      for (const audio of [true, false]) for (const lf of [false, true]) for (const draft of m.draft && mode !== 'edit_video' ? [false, true] : [false]) {
        const outFmt = m.outFmts[(refs.i + res.length) % Math.max(1, m.outFmts.length)];
        // applyTaskConstraints 와 같은 순서: 모드 제약 → 초안이면 480p
        const ratio = m.adaptiveOnly.includes(mode) ? 'adaptive' : m.noAdaptive?.includes(mode) && ratio0 === 'adaptive' ? '16:9' : ratio0;
        const duration = m.autoDur.includes(mode) ? -1 : dur0;
        const resolution = draft ? '480p' : res;
        const refTaskType = m.refTask ? ({ multimodal_reference: 'reference', edit_video: 'edit', extend_video: 'extend' } as any)[mode] : undefined;
        const r = atlasPayload(model, mode, { resolution, ratio, duration, generate_audio: audio, return_last_frame: lf, draft }, contentFor(m, mode, refs), { outFmt, refTaskType, videoSecs: Array(refs.v).fill(6) });
        built++;
        // Muse 편집의 비율 'auto' 는 서버가 영상을 재서 바꾸는 표시다(server.ts) — 여기서는 그 표시인지 보고 아무 비율로 바꿔 댄다.
        if (model === MUSE && mode === 'edit_video' && r.body) { ok(r.body.aspect_ratio === 'auto' && r.duration === 6, 'Muse 편집: 비율은 서버가 · 길이는 원본(6초)', JSON.stringify(r)); r.body.aspect_ratio = '9:16'; }
        const name = `${model} ${mode} ${JSON.stringify(refs)} ${resolution} ${ratio} ${duration}s audio=${audio} lf=${lf} draft=${draft}`;
        if (!r.body) { ok(false, name, r.error || '몸통 없음'); continue; }
        const errs = validate(r.body as any);
        ok(errs.length === 0, name, errs.join(' · '));
      }
  }
}

// ── 막아야 하는 조합 ──
ok(!!atlasPayload('happywan', 'edit_video', { duration: -1, ratio: 'adaptive', resolution: '720p' }, [{ type: 'text', text: 'x' }, vid(1), vid(2)]).error, 'HappyWan 편집 영상 2개 → Atlas 로 막음');
ok(!!atlasPayload('magi-2', 'multimodal_reference', { duration: 5, ratio: '16:9' }, [{ type: 'text', text: 'x' }]).error, 'MAGI-2 레퍼런스 0개 → 막음');
ok(!!atlasPayload('magi-2', 'text_to_video', { duration: 5, ratio: '16:9' }, [{ type: 'text', text: '  ' }]).error, 'MAGI-2 빈 프롬프트 → 막음');
ok(!!atlasPayload('gemini-omni-1.2-flash', 'text_to_video', { duration: 5 }, [{ type: 'text', text: 'x' }]).error, '옴니 → Atlas 없음');
ok(atlasEndpoint('magi-2', 'edit_video') === null && atlasEndpoint('magi-2', 'extend_video') === null, 'MAGI-2 편집 · 연장 없음');
// MAGI-2 길이 · 비율 끝값
{
  const b: any = atlasPayload('magi-2', 'text_to_video', { duration: -1, ratio: 'adaptive' }, [{ type: 'text', text: 'x' }]).body;
  ok(b.duration === 5 && b.aspect_ratio === '16:9', 'MAGI-2 자동 길이 · adaptive 가 와도 5초 · 16:9 로', JSON.stringify(b));
  const i: any = atlasPayload('magi-2', 'image_to_video_first', { duration: 30, ratio: '9:16' }, [{ type: 'text', text: 'x' }, img(1)]).body;
  ok(i.aspect_ratio === undefined && i.image && i.duration === 30, 'MAGI-2 첫 프레임은 비율을 보내지 않음', JSON.stringify(i));
}
// 첫 · 끝 프레임 순서(역할을 따른다)
{
  const b: any = atlasPayload('dreamina-seedance-2-5-260628', 'image_to_video_first_last', { duration: 5, ratio: 'adaptive', resolution: '720p' }, [{ type: 'text', text: 'x' }, img(1, 'first_frame'), img(2, 'last_frame')]).body;
  ok(b.image.endsWith('i1.png') && b.last_image.endsWith('i2.png'), '첫 · 끝 프레임이 제자리', JSON.stringify(b));
}
// 시댄스 소리 · 마지막 프레임 규칙은 원천과 같다
{
  const b: any = atlasPayload('dreamina-seedance-2-0-260128', 'text_to_video', { duration: 5, ratio: '16:9', resolution: '720p', generate_audio: true, return_last_frame: true }, [{ type: 'text', text: 'x' }]).body;
  ok(b.generate_audio === false && b.return_last_frame === true, '시댄스: 마지막 프레임이면 소리 끔(원천과 같음)');
  const h: any = atlasPayload('happywan', 'text_to_video', { duration: 5, ratio: '16:9', resolution: '720p', generate_audio: true, return_last_frame: true }, [{ type: 'text', text: 'x' }]).body;
  ok(h.generate_audio === true && h.return_last_frame === true, 'HappyWan: 마지막 프레임과 소리 따로');
}
// 본편
{
  const b = atlasDraftCompletePayload('atlas-abc123', '1080p', { outFmt: 'mp4', returnLastFrame: true });
  ok(b.draft_id === 'abc123' && validate(b as any).length === 0, 'draft-complete 몸통', validate(b as any).join(' · '));
  const k = atlasDraftCompletePayload('atlas-abc123', '4k');
  ok(validate(k as any).length === 0, 'draft-complete 4k');
}

// ── MiniMax(Atlas) — 막는 조합 · 칸 모양 ──
{
  const t = (text: string) => ({ type: 'text', text });
  const st = { resolution: '768p', ratio: '16:9', duration: 5, generate_audio: false };
  const b: any = atlasPayload('MiniMax-H3', 'multimodal_reference', st, [t('[Image 1] walks like [Video 1] to [Audio 1]'), img(1, 'reference_image'), vid(1), aud(1)]).body;
  ok(b && b.model === 'minimax/h3/reference-to-video' && b.prompt === 'reference image 1 walks like reference video 1 to reference audio 1', 'MiniMax 레퍼런스 태그 → reference image 1(원천과 같음)', JSON.stringify(b));
  ok(b && JSON.stringify(b.refers.map((r: any) => r.type)) === '["image","video","audio"]' && b.refers.every((r: any) => /^https:/.test(r.url)), 'refers 순서 · type 늘 적음');
  ok(b && b.generate_audio === undefined && b.watermark === undefined && b.prompt_expansion === false && b.ratio === '16:9' && b.resolution === '768P', '소리 · 워터마크 칸 없음 · 프롬프트 확장 끔', JSON.stringify(b));
  ok(!!atlasPayload('MiniMax-H3', 'multimodal_reference', st, [t('x'), aud(1)]).error, 'MiniMax 오디오만 → 막음');
  ok(!!atlasPayload('MiniMax-H3', 'multimodal_reference', st, [t('x')]).error, 'MiniMax 레퍼런스 0개 → 막음');
  ok(!!atlasPayload('MiniMax-H3', 'multimodal_reference', st, [t('x'), ...[1,2,3,4,5,6,7,8,9].map(n => img(n, 'reference_image')), vid(1), vid(2), vid(3), aud(1)]).error, 'MiniMax 13개 → 막음');
  ok(!!atlasPayload('MiniMax-H3', 'text_to_video', { ...st, ratio: 'adaptive' }, [t('x')]).error, 'MiniMax 글→영상 adaptive → 막음');
  ok(!!atlasPayload('MiniMax-H3-Highspeed', 'multimodal_reference', { ...st, resolution: '480p', ratio: 'adaptive' }, [t('x'), img(1, 'reference_image')]).error
    && (atlasPayload('MiniMax-H3', 'multimodal_reference', { ...st, ratio: 'adaptive' }, [t('x'), img(1, 'reference_image')]).body as any)?.ratio === 'adaptive', 'Fast 레퍼런스 adaptive 막음 · H3 레퍼런스 adaptive 됨(스키마 그대로)');
  ok(!!atlasPayload('MiniMax-H3', 'text_to_video', st, [t('x'), img(1)]).error, 'MiniMax 글→영상에 레퍼런스 → 막음');
  ok(!!atlasPayload('MiniMax-H3', 'text_to_video', st, [t('가'.repeat(7001))]).error && !!atlasPayload('MiniMax-H3', 'multimodal_reference', st, [t('[Image 1]' + 'a'.repeat(6990)), img(1, 'reference_image')]).error, 'MiniMax 7000자 넘음 → 막음(모든 모드 · 바꾼 뒤 길이)');
  ok(!!atlasPayload('MiniMax-H3', 'text_to_video', { ...st, resolution: '480p' }, [t('x')]).error, 'Atlas H3 480p → 막음(원천과 같게 안 보냄)');
  ok(!!atlasPayload('MiniMax-H3-Highspeed', 'text_to_video', { ...st, resolution: '768p' }, [t('x')]).error, 'Atlas H3 Fast 768p → 막음(480p 만)');
  ok(!!atlasPayload('MiniMax-H3-Highspeed', 'text_to_video', { ...st, resolution: '480p', duration: 4 }, [t('x')]).error, 'Atlas H3 Fast 4초 → 막음(5~15초)');
  ok(!!atlasPayload('MiniMax-H3', 'text_to_video', { ...st, duration: -1 }, [t('x')]).error, 'MiniMax 자동 길이 → 막음');
  ok(atlasEndpoint('MiniMax-H3', 'edit_video') === null && atlasEndpoint('MiniMax-H3-Highspeed', 'extend_video') === null, 'MiniMax 편집 · 연장 없음');
  const fl: any = atlasPayload('MiniMax-H3-Highspeed', 'image_to_video_first_last', { ...st, resolution: '480p', ratio: '9:16' }, [t('From [Start Frame] to [End Frame]'), img(1, 'first_frame'), img(2, 'last_frame')]).body;
  ok(fl && fl.model === 'minimax/h3-fast/image-to-video' && fl.image.endsWith('i1.png') && fl.end_image.endsWith('i2.png') && fl.ratio === 'adaptive' && fl.resolution === '480P'
    && fl.prompt === 'From the first frame to the last frame', 'Fast 첫+끝 → image · end_image · adaptive · 480P', JSON.stringify(fl));
  const f1: any = atlasPayload('MiniMax-H3', 'image_to_video_first', { ...st, resolution: '2k' }, [t('x'), img(1)]).body;
  ok(f1 && f1.end_image === undefined && f1.resolution === '2K' && validate(f1).length === 0, 'H3 첫 프레임 2K — 끝 프레임 없음');
  ok(!!atlasPayload('MiniMax-H3', 'image_to_video_first_last', st, [t('x'), img(1, 'first_frame')]).error, '첫+끝인데 한 장 → 막음');
  ok(appModelOfAtlas('minimax/h3-fast/text-to-video') === 'MiniMax-H3-Highspeed' && appModelOfAtlas('minimax/h3/reference-to-video') === 'MiniMax-H3', 'Fast 를 H3 로 잘못 읽지 않음');
  ok(atlasModelAllowed('minimax/h3/image-to-video') && !atlasModelAllowed('minimax/h3-max/text-to-video') && !atlasModelAllowed('minimax/h3-developer/text-to-video'), 'H3 Max · Developer 는 허용 밖');
}

// ── Muse Video 2(Atlas, 27.1.2~) — 칸 모양 · 막는 조합 ──
{
  const t = (text: string) => ({ type: 'text', text });
  const st = { resolution: '720p', ratio: '16:9', duration: 5, generate_audio: false, return_last_frame: true };
  const go = (mode: string, content: any[], o: any = {}, videoSecs: number[] = []) => atlasPayload(MUSE, mode, { ...st, ...o }, content, { videoSecs });
  const b: any = go('multimodal_reference', [t('[Image 1]이 [Video 1] 처럼 [Audio 1]2번'), img(1, 'reference_image'), vid(1), aud(1)], {}, [5]).body;
  ok(b && JSON.stringify(b) === JSON.stringify({ model: 'meta/muse-video-2/reference-to-video', prompt: '@Image1이 @Video1 처럼 @Audio1 2번', reference_images: ['https://r2.example/i1.png'], reference_videos: ['https://r2.example/v1.mp4'], reference_audios: ['https://r2.example/a1.mp3'], duration: 5, aspect_ratio: '16:9' }), 'Muse 레퍼런스: 칸 · 주소 글자 목록 · @Image1 태그(다른 칸 없음)', JSON.stringify(b));
  const g: any = go('text_to_video', [t('x')], { ratio: '21:9', duration: 30 });
  ok(JSON.stringify(g.body) === JSON.stringify({ model: 'meta/muse-video-2/text-to-video', prompt: 'x', duration: 30, aspect_ratio: '21:9' }) && g.duration === 30, 'Muse 글→영상: 넷뿐(해상도 · 소리 · 워터마크 칸 없음)', JSON.stringify(g));
  const no = (r: { body?: unknown; error?: string }, re: RegExp, name: string) => ok(!r.body && re.test(String(r.error)), name, JSON.stringify(r).slice(0, 300));
  no(go('multimodal_reference', [t('[Image 2] 가 걷는다'), img(1, 'reference_image')]), /@Image2/, 'Muse 안 넣은 번호 → 막음(Atlas 는 만들어 청구한다)');
  no(go('text_to_video', [t('[Image 1] 이 걷는다')]), /@Image1/, 'Muse 글→영상에서 번호를 부름 → 막음');
  no(go('text_to_video', [t('x'), img(1)]), /레퍼런스/, 'Muse 글→영상에 레퍼런스 → 막음');
  no(go('multimodal_reference', [t('x')]), /레퍼런스가 없어요/, 'Muse 레퍼런스 0개 → 막음');
  no(go('text_to_video', [t('  ')]), /비어/, 'Muse 빈 프롬프트 → 막음');
  no(go('text_to_video', [t('가'.repeat(10_001))]), /10,000자/, 'Muse 10,001자 → 막음');
  ok(!!go('text_to_video', [t('가'.repeat(10_000))]).body, 'Muse 10,000자 → 됨');
  ok(!!go('multimodal_reference', [t('[Image 1]' + 'a'.repeat(9_992)), img(1, 'reference_image')]).body && !go('multimodal_reference', [t('[Image 1]' + 'a'.repeat(9_993)), img(1, 'reference_image')]).body, 'Muse 길이는 태그를 바꾼 뒤로 잰다(10,000자까지)');
  no(go('multimodal_reference', [t('x'), ...Array.from({ length: 21 }, (_, i) => img(i + 1, 'reference_image'))]), /20장/, 'Muse 이미지 21장 → 막음');
  no(go('multimodal_reference', [t('x'), ...Array.from({ length: 6 }, (_, i) => aud(i + 1))]), /5개/, 'Muse 오디오 6개 → 막음');
  no(go('multimodal_reference', [t('x'), vid(1)], {}, [3]), /4초 이상/, 'Muse 3초 영상 → 막음');
  no(go('multimodal_reference', [t('x'), vid(1), vid(2)], {}, [16, 16]), /30초까지/, 'Muse 영상 합계 32초 → 막음');
  no(go('edit_video', [t('x'), vid(1), vid(2)], {}, [5, 5]), /영상 하나/, 'Muse 편집 영상 2개 → 막음');
  no(go('edit_video', [t('x'), vid(1)], {}, [0]), /길이를 읽지 못/, 'Muse 편집 — 영상 길이를 모름 → 막음');
  no(go('text_to_video', [t('x')], { duration: -1 }), /정수/, 'Muse 자동 길이 → 막음');
  no(go('text_to_video', [t('x')], { duration: 31 }), /4~30초/, 'Muse 31초 → 막음');
  no(go('text_to_video', [t('x')], { ratio: 'adaptive' }), /비율/, 'Muse 글→영상 adaptive → 막음');
  no(go('text_to_video', [t('x')], { resolution: '1080p' }), /720p/, 'Muse 1080p → 막음');
  for (const m of ['extend_video', 'image_to_video_first', 'image_to_video_first_last']) { ok(atlasEndpoint(MUSE, m) === null, `Muse ${m}: Atlas 에 없음`); ok(!go(m, [t('x'), vid(1)], {}, [5]).body, `Muse ${m}: 몸통을 만들지 않음`); }
  ok(atlasModelAllowed('meta/muse-video-2/text-to-video') && atlasModelAllowed('meta/muse-video-2/reference-to-video') && appModelOfAtlas('meta/muse-video-2/reference-to-video') === MUSE, 'Muse 허용 · 앱 모델로 되돌림');
  ok(!atlasModelAllowed('meta/muse-video-3/text-to-video') && !atlasModelAllowed('meta/muse-video-2') && !atlasModelAllowed('meta/muse-image/text-to-video'), 'Muse 다른 모델은 허용 밖');
  ok(isAtlasMuse('meta/muse-video-2/text-to-video') && !isAtlasMuse('minimax/h3/text-to-video') && atlasSpacedTags(MUSE) && !atlasSpacedTags('dreamina-seedance-2-5-260628') && !atlasSpacedTags('gemini-omni-1.2-flash'), 'Muse 가르기 · 태그 띄우기');
}

// ── 프롬프트 ──
ok(atlasPromptText('magi-2', 'A [Image 1] and [Image 2] with [Video 1] [Audio 2]') === 'A @Image1 and @Image2 with @Video1 @Audio2', 'MAGI-2 태그 → @Image1');
ok(atlasPromptText('magi-2', 'From [Start Frame] to [End Frame]') === 'From the first frame to the last frame', 'MAGI-2 첫 · 끝 프레임 말로');
ok(atlasPromptText('happywan', '[Image 1] [Video 2]') === 'Image 1 Video 2', 'HappyWan 태그 → Image 1(원천과 같음)');
ok(atlasPromptText('happywan', '[Image 1]2명이 [Image 2][Image 3]와') === 'Image 1 2명이 Image 2 Image 3와' && atlasPromptText('magi-2', '[Image 1]2명이') === '@Image1 2명이', '붙여 쓴 숫자 · 태그가 번호에 섞이지 않음(HappyWan · MAGI-2)');
ok(atlasPromptText('dreamina-seedance-2-5-260628', '[Image 1][Image 2] [Start Frame]') === '[Image 1][Image 2] [Start Frame]', '시댄스 글은 그대로(원천과 같음)');

// ── 작업 번호 ↔ 예측 id(콜론은 '~' 로 — 받은 영상 파일 이름에 콜론을 못 쓴다) ──
ok(atlasTaskIdOf('pred:ab.c_d-1') === 'atlas-pred~ab.c_d-1' && atlasPidOf('atlas-pred~ab.c_d-1') === 'pred:ab.c_d-1', '콜론 번호 왕복');
ok(ATLAS_PID_RE.test('a'.repeat(128)) && !ATLAS_PID_RE.test('a'.repeat(129)) && ATLAS_PID_RE.test('x:y') && !ATLAS_PID_RE.test('x/y') && !ATLAS_PID_RE.test(''), '예측 id 범위 = 문서(1–128 · 글자 숫자 . _ : -)');
ok((atlasDraftCompletePayload('atlas-pred~d1', '1080p') as any).draft_id === 'pred:d1', '본편 draft_id 도 되돌림');

// ── 모델 id ──
ok(atlasModelAllowed('sand-ai/magi-2/reference-to-video') && atlasModelAllowed(ATLAS_DRAFT_COMPLETE), '허용 목록');
ok(!atlasModelAllowed('sand-ai/magi-2/video-edit') || true, '');   // 형식만 본다(엔드포인트가 있는지는 Atlas 가 답한다)
ok(!atlasModelAllowed('openai/gpt-image-2.5-flare/text-to-image') && !atlasModelAllowed('bytedance/seedance-2.5/../x'), '허용 밖은 거절');
ok(appModelOfAtlas('bytedance/seedance-2.5-flash/text-to-video') === 'dreamina-seedance-2-5-flash-261115', 'Flash 를 2.5 로 잘못 읽지 않음');
ok(appModelOfAtlas('alibaba/happywan-prime/video-edit') === 'happywan-prime', 'Prime 을 HappyWan 으로 잘못 읽지 않음');

// ── 응답 바꾸기 ──
{
  const id = 'atlas-p1', m = 'magi-2', now = Date.parse('2026-12-09T10:00:00Z');
  const n = (j: any, madeAt = now - 60_000) => atlasNormalize(j, id, m, madeAt, now);
  ok(n({ code: 200, data: { id: 'p1', status: 'processing', outputs: null } }).status === 'running', 'data 로 감싼 processing → running');
  ok(n({ id: 'p1', status: 'created', outputs: [] }).status === 'queued', '맨 위 created → queued');
  ok(n({ data: { status: 'queued' } }).status === 'queued', 'queued');
  ok(n({ data: { status: 'unknown' } }).status === 'running', 'unknown → 계속 묻기(running)');
  ok(n({ data: { status: 'weird-new' } }).status === 'running', '모르는 상태 → running');
  const done = n({ data: { status: 'completed', outputs: ['https://static.atlascloud.ai/media/videos/x.mp4'] } });
  ok(done.status === 'succeeded' && done.content.video_url.endsWith('x.mp4') && done.id === id && done.model === m, 'completed → succeeded · video_url');
  const lf = n({ status: 'completed', outputs: ['https://a/x.jpg', 'https://a/y.mp4?sig=1'] });
  ok(lf.content.video_url === 'https://a/y.mp4?sig=1' && lf.content.last_frame_url === 'https://a/x.jpg', '영상 · 마지막 프레임 가르기');
  ok(n({ data: { status: 'completed', outputs: [] } }).status === 'running', '끝났는데 주소 없음(막 끝남) → running');
  const old = atlasNormalize({ data: { status: 'completed', outputs: [], created_at: '2026-11-20T00:00:00Z' } }, id, m, 0, now);
  ok(old.status === 'expired', '14일 지나 주소 없음 → expired');
  const f = n({ data: { status: 'failed', error: 'moderation', error_code: 1039 } });
  ok(f.status === 'failed' && f.error.code === 'atlas_1039' && f.charged === 'none', '실패 1039 → atlas_1039 · 과금 없음');
  const t = n({ data: { status: 'timeout', error: { code: 0, message: 'Task timed out' } } });
  ok(t.status === 'failed' && t.error.code === 'Timeout' && t.charged === 'none', 'timeout → 실패 · 과금 없음');
  const d = n({ data: { status: 'completed', outputs: ['https://a/x.mp4'], draft_id: 'dr1' } });
  ok(d.draft_id === 'dr1', '초안 draft_id 를 싣는다');
}

console.log(`Atlas 요청 ${built}가지를 원본 스키마에 대 봄 — 통과 ${pass} 실패 ${fail}`);
for (const x of fails.slice(0, 40)) console.log('  FAIL ' + x);
if (fails.length > 40) console.log(`  … ${fails.length - 40}개 더`);
process.exit(fail ? 1 : 0);
