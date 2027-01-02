// 가짜 BytePlus + 시트(홍보 영상 녹화용). 돈이 나가는 곳 없음. 생성 작업마다 클립 하나를 돌려준다.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { mmInvalid } from './minimax-rules.mjs';
import { klingRoute } from './kling-fake.mjs';
import { fluxRoute } from './flux-fake.mjs';
import { museRoute, videoInfo } from './muse-fake.mjs';
import { museVideosInvalid } from './muse-rules.mjs';
const DIR = process.env.FAKE_CLIPS;   // 결과 영상(fixtures 가 만든다)
const FAKE_PORT = Number(process.env.FAKE_PORT || 3946);   // 슬롯(병렬 시험, 11/24)
const state = { delayMs: 3500, queue: [], tasks: {}, n: 0, seen: [] };
// 켤 때마다 다른 번호 — 다시 켜도 앞 회차의 task id 와 겹치지 않게(겹치면 옛 카드의 본편 · 짝이 새 카드에 붙는다, 11/18)
const BOOT = Date.now() % 1000000;
const refVids = new Map();   // R2 에 올린 레퍼런스 영상(26.12.25 — fakes/muse-fake)
const ROSTER = [
  { project: 'EVIKIA 런칭 필름', id: 'EVK', status: '진행', allow4k: true, allow25: true },
  { project: '시험용 두 번째 프로젝트 — 이름이 아주 길어서 한 줄에 다 안 들어가는 경우', id: 'TST', status: '진행', allow4k: true, allow25: true },
];
const send = (res, code, body) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(typeof body === 'string' ? body : JSON.stringify(body)); };
const read = (req) => new Promise((r) => { const c = []; req.on('data', (d) => c.push(d)); req.on('end', () => r(Buffer.concat(c))); });
const clips = () => fs.readdirSync(DIR).filter((f) => f.endsWith('.mp4')).sort();
// ── 가짜 알리바바 Model Studio(HappyWan, 26.12.08~) — 문서(happywan-video-generation-api-reference, 12/8)의 규칙을 어기면 400 InvalidParameter.
//   시험은 앱이 모드마다 규칙대로 보내는지를 이것으로 본다. 키는 'hw-test'(fakes/app.cjs 가 앱에 준다).
const HW_MEDIA = ['first_frame', 'last_frame', 'reference_image', 'reference_video', 'reference_audio'];
function hwInvalid(p) {
  if (!p || !/^happywan(-prime)?$/.test(String(p.model))) return 'model';
  const media = (p.input && p.input.media) || [], par = p.parameters || {};
  const types = media.map((m) => m.type);
  if (types.some((t) => !HW_MEDIA.includes(t))) return `media.type ${types.join(',')}`;
  if (media.some((m) => !/^https?:\/\//.test(String(m.url || '')))) return 'media.url must be http(s)';
  const frames = types.filter((t) => t.endsWith('_frame')), refs = types.filter((t) => t.startsWith('reference_'));
  if (frames.length && refs.length) return 'The two modes are mutually exclusive. Do not pass reference_xx and first_frame/last_frame at the same time.';
  if (types.filter((t) => t === 'first_frame').length > 1 || types.filter((t) => t === 'last_frame').length > 1) return 'at most one first_frame / last_frame';
  const task = par.reference_task_type || 'auto';
  if (!['auto', 'reference', 'edit', 'extend'].includes(task)) return 'reference_task_type';
  if ((frames.length || !media.length) && task !== 'auto') return 'For text-to-video and image-to-video tasks, reference_task_type must be auto';
  if ((task === 'edit' || task === 'extend') && !types.includes('reference_video')) return `${task} needs reference_video`;
  if (task === 'extend' && types.some((t) => t !== 'reference_video')) return 'extend: media.type must be reference_video';
  if ((task === 'edit' || task === 'extend') && par.ratio !== 'adaptive') return `${task}: ratio must be adaptive`;
  if (task === 'edit' && par.duration !== -1) return 'edit: duration must be -1';
  if (par.resolution !== undefined && !['480P', '720P', '1080P', '4K'].includes(par.resolution)) return 'resolution';
  // 4K(문서 12/17): happywan-prime 만 · mp4 만(mov 아직 안 됨) · dynamic_range 는 sdr/hdr, hdr 은 4K 에서만
  if (par.resolution === '4K' && p.model !== 'happywan-prime') return '4K is supported only by happywan-prime';
  if (par.resolution === '4K' && par.output_format !== undefined && par.output_format !== 'mp4') return 'When resolution is set to 4K, output_format must be set to mp4';
  if (par.dynamic_range !== undefined && !['sdr', 'hdr'].includes(par.dynamic_range)) return 'dynamic_range';
  if (par.dynamic_range === 'hdr' && par.resolution !== '4K') return 'You can select hdr only when resolution is set to 4K';
  // 4K 전용 비율 UHD · DCI(문서 12/18): 4K 에서만 · 이미지→영상(프레임)은 안 됨(편집 · 연장은 위에서 adaptive 만)
  if (['UHD', 'DCI'].includes(par.ratio) && par.resolution !== '4K') return 'UHD/DCI: For 4K resolution only';
  if (['UHD', 'DCI'].includes(par.ratio) && frames.length) return 'Image-to-video tasks do not support UHD 4K or DCI 4K output.';
  if (par.ratio !== undefined && !['adaptive', '21:9', '16:9', '4:3', '1:1', '3:4', '9:16', 'UHD', 'DCI'].includes(par.ratio)) return 'ratio';
  if (par.duration !== undefined && par.duration !== -1 && !(Number.isInteger(par.duration) && par.duration >= 2 && par.duration <= 45)) return 'duration';
  if (par.output_format !== undefined && !['mp4', 'mov'].includes(par.output_format)) return 'output_format';
  if (par.audio !== undefined && typeof par.audio !== 'boolean') return 'audio';
  return '';
}
// ── 가짜 Atlas Cloud 검사(개인판 26.12.9~) — 원본 Input 스키마(필수 · 모르는 칸 · 목록 · 범위 · 개수) + 문서에 적힌 조합 규칙.
const ATLAS_SCHEMAS = (() => { try { return JSON.parse(fs.readFileSync(new URL('../atlas/schemas.json', import.meta.url), 'utf8')).schemas; } catch { return {}; } })();
function atlasInvalid(p) {
  const sch = ATLAS_SCHEMAS[String(p && p.model)];
  if (!sch) return `model ${p && p.model} not found`;
  for (const r of sch.required || []) if (p[r] === undefined || p[r] === '') return `${r} is required`;
  if (sch.anyOf && !sch.anyOf.some((a) => (a.required || []).every((r) => p[r]?.length > 0))) return 'at least one reference is required';
  for (const [k, v] of Object.entries(p)) {
    const s = sch.properties[k];
    if (!s) return `unknown field ${k}`;
    if (s.type === 'string' && typeof v !== 'string') return `${k} must be string`;
    if (s.type === 'integer' && !Number.isInteger(v)) return `${k} must be integer`;
    if (s.type === 'boolean' && typeof v !== 'boolean') return `${k} must be boolean`;
    // 배열 — 주소 목록(시댄스 · HappyWan · MAGI-2) 또는 { url, type } 목록(MiniMax refers, 26.12.14~)
    if (s.type === 'array' && s.items?.type === 'object') {
      if (!Array.isArray(v)) return `${k} must be array`;
      for (const x of v) {
        if (!x || typeof x !== 'object' || Array.isArray(x)) return `${k} item must be object`;
        for (const r of s.items.required || []) if (x[r] === undefined || x[r] === '') return `${k}.${r} is required`;
        for (const [ik, iv] of Object.entries(x)) {
          const is = s.items.properties?.[ik];
          if (!is) return `unknown field ${k}.${ik}`;
          if (is.type === 'string' && typeof iv !== 'string') return `${k}.${ik} must be string`;
          if (is.enum && !is.enum.includes(iv)) return `${k}.${ik}=${JSON.stringify(iv)} not in ${JSON.stringify(is.enum)}`;
        }
        if (!/^https?:\/\//.test(String(x.url))) return `${k}.url must be url`;
      }
    } else if (s.type === 'array' && (!Array.isArray(v) || v.some((x) => typeof x !== 'string' || !/^https?:\/\//.test(x)))) return `${k} must be url list`;
    if (s.type === 'number' && typeof v !== 'number') return `${k} must be number`;
    if (s.enum && !s.enum.includes(v)) return `${k}=${JSON.stringify(v)} not in ${JSON.stringify(s.enum)}`;
    if (typeof v === 'number' && s.minimum !== undefined && v < s.minimum && !(s.default === -1 && v === -1)) return `${k} < ${s.minimum}`;
    if (typeof v === 'number' && s.maximum !== undefined && v > s.maximum) return `${k} > ${s.maximum}`;
    if (Array.isArray(v) && s.maxItems !== undefined && v.length > s.maxItems) return `${k} too many`;
    if (Array.isArray(v) && s.minItems !== undefined && v.length < s.minItems) return `${k} too few`;
    if (typeof v === 'string' && s.maxLength && v.length > s.maxLength) return `${k} too long`;
    if (typeof v === 'string' && s.minLength && v.length < s.minLength) return `${k} too short`;
    if (['image', 'last_image', 'end_image', 'video'].includes(k) && !/^https?:\/\//.test(v)) return `${k} must be url`;
  }
  const m = String(p.model);
  if (m === 'sand-ai/magi-2/reference-to-video' && !p.reference_images && !p.reference_videos && !p.reference_audios) return 'Provide at least one reference asset';
  if (/seedance-2\.5/.test(m) && p.omni_reference_task_type === 'edit' && p.duration !== -1) return 'edit: duration must be -1';
  if (/seedance-2\.5/.test(m) && ['edit', 'extend'].includes(p.omni_reference_task_type) && (p.reference_videos || []).length < 1) return `${p.omni_reference_task_type} needs reference_videos`;
  if (/seedance-2\.0/.test(m) && p.reference_audios && !p.reference_images && !p.reference_videos) return 'audio needs image or video';
  // MiniMax(26.12.14~ 모델 페이지): 레퍼런스는 이미지나 영상이 하나는 있어야 하고 이미지 9 · 영상 3 · 오디오 3(모두 12 — maxItems 가 본다)
  if (/^minimax\//.test(m) && Array.isArray(p.refers)) {
    const n = { image: 0, video: 0, audio: 0 };
    for (const x of p.refers) n[x.type || (/\.(mp4|mov)(\?|$)/i.test(x.url) ? 'video' : /\.(mp3|wav)(\?|$)/i.test(x.url) ? 'audio' : 'image')]++;
    if (!n.image && !n.video) return 'At least one image or video is required (audio alone is not allowed)';
    if (n.image > 9 || n.video > 3 || n.audio > 3) return 'Up to 9 images, 3 videos and 3 audio clips';
  }
  return '';
}
const hwTime = (ms) => new Date(ms + 8 * 3600000).toISOString().replace('T', ' ').replace('Z', '');   // 알리바바 시각 = UTC+8 문자열
const serveFile = (req, res, file) => {
  const size = fs.statSync(file).size;
  const m = /bytes=(\d*)-(\d*)/.exec(req.headers.range || '');
  if (m) {
    const s = m[1] ? +m[1] : 0, e = m[2] ? Math.min(+m[2], size - 1) : size - 1;
    res.writeHead(206, { 'Content-Type': 'video/mp4', 'Accept-Ranges': 'bytes', 'Content-Length': e - s + 1, 'Content-Range': `bytes ${s}-${e}/${size}`, 'Access-Control-Allow-Origin': '*' });
    return fs.createReadStream(file, { start: s, end: e }).pipe(res);
  }
  res.writeHead(200, { 'Content-Type': 'video/mp4', 'Accept-Ranges': 'bytes', 'Content-Length': size, 'Access-Control-Allow-Origin': '*' });
  fs.createReadStream(file).pipe(res);
};
// state.slowCut(26.12.18~) — 큰 결과를 느리게 주다 도중에 끊는다(보관 이어받기 · 서버 펌프의 끊김 처리 · 화면 멈춤 감시 시험).
//   걸리는 작업: 프롬프트에 SLOWCUT 이 든 작업(BytePlus · HappyWan) 또는 작업 번호에 match 가 든 작업.
//   { padMB: 뒤에 붙일 free 상자(MB — 재생 가능한 mp4 그대로 커진다), bps: 초당 바이트(0 = 제한 없음),
//     cutAt: 한 응답에서 이만큼(바이트) 보낸 뒤 소켓을 끊음, cuts: 끊을 응답 수(기본 1 — 다 쓰면 끝까지 준다),
//     noRange: true 면 Range 를 무시하고 처음부터 200(이어받기를 안 받는 원본 서버), match: 작업 번호 일부,
//     status: 이 HTTP(예: 503)로만 답한다 — 원본 서버 오류(보관 포기 시험, cases/big-video) }
//   요청마다 state.slowCutLog 에 { path, range, status, sent, cut, at } — 시험이 이어받기(Range 시작 = 앞에서 받은 크기)를 본다. 읽기: /__slowcut
const serveSlow = (req, res, file, sc) => {
  if (Number(sc.status) >= 400) { (state.slowCutLog ||= []).push({ path: req.url.split('?')[0], range: req.headers.range || '', status: Number(sc.status), sent: 0, cut: false, at: Date.now() }); return send(res, Number(sc.status), { error: 'fake source error' }); }
  const body = fs.readFileSync(file);
  const pad = Math.max(0, Math.round((Number(sc.padMB) || 0) * 1048576));
  const padHead = Buffer.alloc(8);
  if (pad >= 8) { padHead.writeUInt32BE(pad, 0); padHead.write('free', 4, 'latin1'); }
  const size = body.length + (pad >= 8 ? pad : 0);
  const slice = (a, b) => {   // [a, b) — 원본 바이트 + free 상자(머리 8바이트 + 0)
    const parts = [];
    if (a < body.length) parts.push(body.subarray(a, Math.min(b, body.length)));
    for (let p = Math.max(a, body.length); p < b;) {
      const o = p - body.length;
      if (o < 8) { const n = Math.min(8 - o, b - p); parts.push(padHead.subarray(o, o + n)); p += n; }
      else { parts.push(Buffer.alloc(b - p)); p = b; }
    }
    return Buffer.concat(parts);
  };
  const m = !sc.noRange && /bytes=(\d*)-(\d*)/.exec(req.headers.range || '');
  let s = 0, e = size - 1, status = 200;
  if (m) {
    s = m[1] ? +m[1] : 0; e = m[2] ? Math.min(+m[2], size - 1) : size - 1; status = 206;
    if (s >= size) { res.writeHead(416, { 'Content-Range': `bytes */${size}` }); return res.end(); }
  }
  res.writeHead(status, { 'Content-Type': 'video/mp4', 'Accept-Ranges': 'bytes', 'Content-Length': e - s + 1, 'Access-Control-Allow-Origin': '*',
    ...(status === 206 ? { 'Content-Range': `bytes ${s}-${e}/${size}` } : {}) });
  const left = sc.cuts === undefined ? 1 : Number(sc.cuts) || 0;
  // 끊을 차례(cuts)는 정말 끊을 때 쓴다 — cutAt 보다 짧은 응답(bytes=0-0 같은 확인)이 차례를 먹지 않게.
  let cut = Number(sc.cutAt) > 0 && left > 0;
  const log = { path: req.url.split('?')[0], range: req.headers.range || '', status, sent: 0, cut: false, at: Date.now() };
  (state.slowCutLog ||= []).push(log);
  let pos = s;
  const tick = () => {
    if (res.destroyed) return;
    if (pos > e) return res.end();
    if (cut && log.sent >= sc.cutAt) {
      const l = sc.cuts === undefined ? 1 : Number(sc.cuts) || 0;
      if (l > 0) { sc.cuts = l - 1; log.cut = true; return res.destroy(); }
      cut = false;   // 그사이 다른 응답이 차례를 다 썼다 — 끝까지 준다
    }
    let n = Math.min(64 * 1024, e - pos + 1);
    if (cut) n = Math.min(n, sc.cutAt - log.sent);
    const chunk = slice(pos, pos + n);
    pos += n; log.sent += n;
    const wait = Number(sc.bps) > 0 ? Math.round((n / Number(sc.bps)) * 1000) : 0;
    if (res.write(chunk)) setTimeout(tick, wait); else res.once('drain', () => setTimeout(tick, wait));
  };
  tick();
};
const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x');
  const raw = await read(req);
  const body = raw.toString('utf8');
  if (u.pathname === '/__set') { Object.assign(state, JSON.parse(body)); return send(res, 200, { ok: true }); }
  if (u.pathname === '/__seen') return send(res, 200, state.seen);
  // 시험용: 시트 권한 바꾸기 — { "EVK": { "allow4k25": true, "allow4k": false } } (26.11.1801 2.5 4K 시험)
  if (u.pathname === '/__roster_add') { const p = JSON.parse(body || '{}'); if (p.id && !ROSTER.some((r) => r.id === p.id)) ROSTER.push(p); return send(res, 200, ROSTER); }
  if (u.pathname === '/__roster') { const p = JSON.parse(body || '{}'); for (const r of ROSTER) if (p[r.id]) Object.assign(r, p[r.id]); return send(res, 200, ROSTER); }
  // 시험용(11/25 대기열): /__down?ms=4000 — 그동안 아예 안 받는다(연결 거절) · /__marks — 만들기 요청이 온 때(몇 번째에 무엇으로 답했나)
  if (u.pathname === '/__down') { send(res, 200, { ok: true }); setTimeout(() => { server.close(); server.closeAllConnections(); setTimeout(() => server.listen(FAKE_PORT, '127.0.0.1'), Number(u.searchParams.get('ms')) || 3000); }, 50); return; }
  if (u.pathname === '/__marks') return send(res, 200, state.marks || []);
  if (u.pathname === '/__tasks') return send(res, 200, state.tasks);
  if (u.pathname === '/__slowcut') return send(res, 200, { log: state.slowCutLog || [], cuts: state.slowCut ? state.slowCut.cuts ?? null : null });   // state.slowCut 기록(cases/big-video)
  if (u.pathname === '/__hw') return send(res, 200, { seen: state.hwSeen || [], usage: state.usageSec || [], usagePosts: state.usageSecPosts || 0, cancels: state.hwCancels || [] });
  // 동시 생성(26.12.18~, cases/dual) — 시트 시댄스 줄(usage_log · total_tokens)과 x-seedance-pair 헤더가 온 요청(가짜까지 오면 안 된다 — 앱 서버에서 멈춰야)
  if (req.headers['x-seedance-pair']) (state.pairHdrs ||= []).push({ path: u.pathname, v: String(req.headers['x-seedance-pair']) });
  if (u.pathname === '/__usage') return send(res, 200, { rows: state.usageLog || [], pairHdrs: state.pairHdrs || [] });
  // HappyWan — 만들기 · 조회 · 취소(/api/v1/*). 만들기: PENDING(hwPendMs) → RUNNING(hwRunMs) → SUCCEEDED. 프롬프트 HWFAIL → FAILED ·
  //   HWUNK → 늘 UNKNOWN · HWPEND → 2분 PENDING. state.hwRefuse → 429 · state.hw5xx → 500(남은 수만큼).
  // ── 가짜 Atlas Cloud(개인판 26.12.9~) — 모델 페이지의 원본 Input 스키마(tests/harness/atlas/schemas.json)를 어기면 400.
  //   키: 'apikey-atlas-test…' 만 받는다 · 'apikey-atlas-mgmt' 는 403(관리 키 흉내). 만들기 → created(atlasPendMs) → processing(atlasRunMs) → completed.
  //   프롬프트 ATLASFAIL → failed(1039 콘텐츠 검수) · ATLASTIMEOUT → timeout · ATLASCDN → 결과 주소가 다른 https CDN. state.atlasWrap = 'top' 이면 예측을 맨 위로(모델 페이지 모양), 아니면 data 로 감쌈(문서 모양).
  //   state.atlas402 · atlas429 · atlas5xx → 남은 수만큼 그 HTTP 로 거절. draft:true 면 완료 때 draft_id 를 싣는다 — draft-complete 는 그 값만 받는다.
  if (u.pathname.startsWith('/api/v1/model/') || u.pathname === '/public/v1/tasks') {
    const auth = req.headers.authorization || '';
    if (u.pathname === '/public/v1/tasks') {
      if (/^Bearer apikey-atlas-mgmt/.test(auth)) return send(res, 403, { error: { type: 'permission_error', code: 'forbidden', message: 'management keys cannot call this endpoint' }, request_id: 'fake' });
      if (!/^Bearer apikey-atlas-test/.test(auth)) return send(res, 401, { error: { type: 'authentication_error', code: 'invalid_api_key', message: 'invalid api key' }, request_id: 'fake' });
      // state.atlasVerifyDelayMs — 키 확인을 늦게 답한다(그 사이 토글을 누르면 기다렸다 바뀌나 — e2e 3-20)
      const ans = () => send(res, 200, { object: 'list', total: 0, page_num: 1, page_size: 1, items: [], not_found: [], request_id: 'fake' });
      if (state.atlasVerifyDelayMs > 0) { setTimeout(ans, state.atlasVerifyDelayMs); return; }
      return ans();
    }
    if (!/^Bearer apikey-atlas-test/.test(auth)) return send(res, 401, { code: 401, msg: 'unauthorized' });
    if (req.method === 'POST' && u.pathname === '/api/v1/model/generateVideo') {
      let p = null; try { p = JSON.parse(body); } catch { return send(res, 400, { code: 400, msg: 'body is not json' }); }
      (state.atlasSeen ||= []).push(p);
      if (state.atlas402 > 0) { state.atlas402--; return send(res, 402, { code: 402, msg: 'insufficient balance', request_id: 'fake' }); }
      if (state.atlas429 > 0) { state.atlas429--; return send(res, 429, { code: 429, msg: 'rate limit', request_id: 'fake' }); }
      if (state.atlas5xx > 0) { state.atlas5xx--; return send(res, 500, { code: 500, msg: 'internal error', request_id: 'fake' }); }
      let why = atlasInvalid(p);
      // Muse Video 2(27.1.2~) — 넣은 영상을 정말 받아 재고 메타와 같은 규칙(24fps · 여섯 크기 · 4초 · 30초)에 댄다. 안 넣은 번호(@Image3)는 진짜처럼 거절하지 않는다(문서: 만들어 청구한다).
      if (!why && /^meta\/muse-video-2\//.test(p.model)) {
        const videos = await Promise.all((p.reference_videos || []).map((x) => videoInfo(x, { fs, path, crypto })));
        (state.atlasMuse ||= []).push({ prompt: p.prompt, videos });
        const dead = videos.find((v) => v.error);
        why = dead ? `reference_videos: ${dead.error}` : museVideosInvalid(videos, { ratio: p.aspect_ratio })?.error.message || '';
      }
      if (why) return send(res, 400, { code: 400, msg: why, request_id: 'fake' });
      // state.atlasBodyCode — HTTP 200 인데 몸통 code 가 플랫폼 오류(예: 1039)이고 작업 번호가 없다(한 번)
      if (state.atlasBodyCode) { const c = state.atlasBodyCode; state.atlasBodyCode = 0; return send(res, 200, { code: c, msg: 'Input rejected by content moderation', request_id: 'fake' }); }
      if (p.model === 'bytedance/seedance-2.5/draft-complete') {
        const d = Object.values(state.tasks).find((t) => t.atlas && t.draftId === p.draft_id);
        if (!d) return send(res, 400, { code: 400, msg: `draft ${p.draft_id} not found`, request_id: 'fake' });
      }
      // state.atlasColonIds — 문서가 허용하는 콜론 섞인 번호(앱은 '~' 로 바꿔 싣고 조회할 때 되돌린다)
      const id = (state.atlasColonIds ? 'pred:' : '') + crypto.randomBytes(16).toString('hex');
      const prompt = String(p.prompt || '');
      const list = clips();
      state.tasks[id] = { atlas: true, clip: list[(++state.n - 1) % list.length], at: Date.now(), delay: 0, p,
        pend: state.atlasPendMs ?? 1200, run: state.atlasRunMs ?? 2000, fail: prompt.includes('ATLASFAIL'), timeout: prompt.includes('ATLASTIMEOUT'),
        draftId: p.draft ? 'dr-' + id.slice(0, 12) : '' };
      const pred = { id, model: p.model, status: 'created', outputs: [], urls: { get: `http://127.0.0.1:${FAKE_PORT}/api/v1/model/prediction/${id}` }, created_at: new Date().toISOString() };
      return send(res, 200, state.atlasWrap === 'top' ? pred : { code: 200, message: '', data: { ...pred, outputs: null, error: '', error_code: 0 } });
    }
    const pm0 = /^\/api\/v1\/model\/prediction\/([^/]+)$/.exec(u.pathname);
    const pm = pm0 && [pm0[0], decodeURIComponent(pm0[1])];
    if (pm && req.method === 'GET') {
      const t = state.tasks[pm[1]];
      if (!t || !t.atlas) return send(res, 404, { code: 404, msg: 'prediction not found' });
      const age = Date.now() - t.at;
      const status = age < t.pend ? (age < t.pend / 2 ? 'created' : 'queued') : age < t.pend + t.run ? 'processing' : t.fail ? 'failed' : t.timeout ? 'timeout' : 'completed';
      // 프롬프트 ATLASCDN → 결과를 atlascloud.ai 가 아닌 https CDN 에 둔 것처럼(이름은 .invalid — 어디에도 닿지 않는다). 앱이 그 호스트를 배워 받기를 허용하나.
      const host = String(t.p.prompt || '').includes('ATLASCDN') ? 'https://cdn-fw-atlas.invalid' : `http://127.0.0.1:${FAKE_PORT}`;
      const outputs = status === 'completed' ? [`${host}/v/${encodeURIComponent(pm[1])}.mp4`, ...(t.p.return_last_frame ? [`${host}/v/${encodeURIComponent(pm[1])}-last.jpg`] : [])] : [];
      const pred = { id: pm[1], model: t.p.model, status, outputs, urls: {}, created_at: new Date(t.at).toISOString(),
        ...(status === 'failed' ? { error: 'Input rejected by content moderation', error_code: 1039 } : status === 'timeout' ? { error: 'Task timed out', error_code: 0 } : { error: '' }),
        ...(status === 'completed' && t.draftId ? { draft_id: t.draftId } : {}) };
      return send(res, 200, state.atlasWrap === 'top' ? pred : { code: 200, message: '', data: pred });
    }
    return send(res, 404, { code: 404, msg: 'not found' });
  }
  if (u.pathname === '/__atlas') return send(res, 200, { seen: state.atlasSeen || [], muse: state.atlasMuse || [] });
  // ── 가짜 MiniMax(26.12.12~) — 문서 규칙(fakes/minimax-rules.mjs)을 어기면 400 + 코드 2013. 키는 'Bearer mm-test…' 만(아니면 401 · 1004).
  //   만들기 → queued(mmPendMs) → running(mmRunMs) → succeeded. 프롬프트 MMFAIL → failed(1027 결과 검수) · MMPEND → 2분 queued.
  //   결과 주소는 조회할 때마다 새로 — 만료 시각(exp)이 지나면 403(서명 만료 흉내). state.mmUrlTtlMs(기본 60초) · state.mmExpireFirst 면 그 작업의 첫 주소는 이미 죽어 있다.
  //   취소: queued → cancelled · running → 400 오류 · succeeded/failed → 기록을 지운다(문서 그대로 — 앱이 부르면 안 된다). state.mm400 · mm429 · mm5xx → 남은 수만큼 그 답.
  //   /__mm — 받은 요청(seen) · 취소(cancels) · 결과 받기(hits: 403/200) 기록.
  // 가짜 Kling(26.12.15~) — fakes/kling-fake.mjs(새 API 모양 · 문서 규칙 fakes/kling-rules.mjs)
  if (klingRoute({ req, res, u, body, state, send, clips, serveFile, fs, path, DIR, FAKE_PORT })) return;
  // 가짜 FLUX(BFL, 26.12.25~) — fakes/flux-fake.mjs(문서 규칙 fakes/flux-rules.mjs)
  if (fluxRoute({ req, res, u, body, state, send, clips, serveFile, fs, path, crypto, DIR, FAKE_PORT })) return;
  // 가짜 메타(26.12.25~) — fakes/muse-fake.mjs(문서 규칙 fakes/muse-rules.mjs). 넣은 영상을 정말 받아 재 본다(아래 refVids).
  if (/^\/(v1\/videos|mtv\/|__mt$)/.test(u.pathname) && await museRoute({ req, res, u, body, state, send, clips, serveFile, fs, path, crypto, DIR, FAKE_PORT })) return;
  if (u.pathname === '/__mm') return send(res, 200, { seen: state.mmSeen || [], cancels: state.mmCancels || [], hits: state.mmHits || [], queries: state.mmQueries || 0 });
  const mmErr = (code, http, msg) => send(res, http, { type: 'error', error: { type: http === 401 ? 'authentication_error' : 'invalid_request_error', message: `${msg} (${code})`, http_code: http }, request_id: 'fake' });
  if (u.pathname.startsWith('/v2/') || u.pathname.startsWith('/v1/files')) {
    if (!/^Bearer mm-test/.test(req.headers.authorization || '')) return mmErr(1004, 401, 'invalid api key');
    if (req.method === 'POST' && u.pathname === '/v2/video_generation') {
      let p = null; try { p = JSON.parse(body); } catch { return mmErr(2013, 400, 'body is not json'); }
      (state.mmSeen ||= []).push(p);
      if (state.mm400 > 0) { state.mm400--; return mmErr(2013, 400, 'invalid params: forced by test'); }
      if (state.mm429 > 0) { state.mm429--; return mmErr(1002, 429, 'rate limit exceeded'); }
      if (state.mm5xx > 0) { state.mm5xx--; return mmErr(1000, 500, 'internal error'); }
      const why = mmInvalid(p, raw.length);
      if (why) return mmErr(2013, why.includes('64MB') ? 413 : 400, `invalid params: ${why}`);
      const id = `${Date.now()}${String(++state.n).padStart(4, '0')}`;
      const prompt = String((p.content.find((c) => c.type === 'text') || {}).text || '');
      const list = clips();
      state.tasks[id] = { mm: true, clip: list[(state.n - 1) % list.length], at: Date.now(), delay: 0, p,
        pend: prompt.includes('MMPEND') ? 120000 : (state.mmPendMs ?? 1200), run: state.mmRunMs ?? 2000,
        fail: prompt.includes('MMFAIL'), canceled: false, expireFirst: !!state.mmExpireFirst, gaveUrl: false };
      return send(res, 200, { task_id: id });
    }
    const qm = /^\/v2\/query\/video_generation\/([^/]+)$/.exec(u.pathname);
    const dm = /^\/v2\/video_generation\/([^/]+)$/.exec(u.pathname);
    const id = decodeURIComponent((qm || dm || [])[1] || '');
    const t = state.tasks[id];
    const stOf = () => { if (t.canceled) return 'cancelled'; const age = Date.now() - t.at; if (age < t.pend) return 'queued'; if (age < t.pend + t.run) return 'running'; return t.fail ? 'failed' : 'succeeded'; };
    if (qm && req.method === 'GET') {
      state.mmQueries = (state.mmQueries || 0) + 1;
      if (!t || !t.mm || t.deleted) return mmErr(2013, 400, 'invalid params, This task_id does not exist');
      const st = stOf(), dur = t.p.duration || 5;
      const task = { id, model: t.p.model, status: st, created_at: Math.floor(t.at / 1000), updated_at: Math.floor((t.at + Math.min(Date.now() - t.at, t.pend + t.run)) / 1000),
        resolution: t.p.resolution, duration: dur, ratio: t.p.ratio || 'adaptive' };
      if (st === 'succeeded') {
        const exp = t.expireFirst && !t.gaveUrl ? Date.now() - 1000 : Date.now() + (state.mmUrlTtlMs ?? 60000);
        t.gaveUrl = true;
        task.content = { url: `http://127.0.0.1:${FAKE_PORT}/mmv/${id}.mp4?exp=${exp}&sig=fake` };
        task.usage = { total_seconds: dur, output_seconds: dur, input_image_count: t.p.content.filter((c) => c.type === 'image_url').length };
      }
      if (st === 'failed') task.error = { code: 1027, message: 'output video may contain sensitive content (1027)' };
      return send(res, 200, state.mmFlat ? task : { task });
    }
    if (dm && req.method === 'DELETE') {
      if (!t || !t.mm || t.deleted) return mmErr(2013, 400, 'invalid params, This task_id does not exist');
      const st = stOf();
      (state.mmCancels ||= []).push({ id, st });
      if (st === 'queued') { t.canceled = true; res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{}'); }
      if (st === 'running') return mmErr(2013, 400, 'task is running and cannot be cancelled');
      t.deleted = true;   // 끝난 작업에 부르면 기록을 지운다(문서) — 앱은 부르면 안 된다
      res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{}');
    }
    return mmErr(2013, 404, 'not found');
  }
  const mv = /^\/mmv\/([^/]+)\.mp4$/.exec(u.pathname);
  if (mv) {
    const t = state.tasks[decodeURIComponent(mv[1])];
    const dead = Number(u.searchParams.get('exp')) < Date.now();
    (state.mmHits ||= []).push({ id: mv[1], st: !t ? 404 : dead ? 403 : 200, at: Date.now() });
    if (!t) return send(res, 404, { error: 'no clip' });
    if (dead) { res.writeHead(403, { 'Content-Type': 'application/xml' }); return res.end('<Error><Code>AccessDenied</Code><Message>Request has expired</Message></Error>'); }
    if (fs.existsSync(path.join(DIR, t.clip))) return serveFile(req, res, path.join(DIR, t.clip));
    return send(res, 404, { error: 'no clip' });
  }
  if (u.pathname.startsWith('/api/v1/')) {
    if (!/^Bearer hw-test/.test(req.headers.authorization || '')) return send(res, 401, { code: 'InvalidApiKey', message: 'Invalid API-key provided.', request_id: 'fake' });
    if (req.method === 'POST' && u.pathname === '/api/v1/services/aigc/video-generation/video-synthesis') {
      let p = null; try { p = JSON.parse(body); } catch { /* 아래 */ }
      (state.hwSeen ||= []).push(p);
      if (req.headers['x-dashscope-async'] !== 'enable') return send(res, 400, { code: 'InvalidParameter', message: 'current user api does not support synchronous calls', request_id: 'fake' });
      if (state.hwRefuse > 0) { state.hwRefuse--; return send(res, 429, { code: 'Throttling.RateQuota', message: 'Requests rate limit exceeded, please try again later.', request_id: 'fake' }); }
      if (state.hw5xx > 0) { state.hw5xx--; return send(res, 500, { code: 'InternalError', message: 'An internal error has occured, please try again later.', request_id: 'fake' }); }
      const why = hwInvalid(p);
      if (why) return send(res, 400, { code: 'InvalidParameter', message: why, request_id: 'fake' });
      const id = crypto.randomUUID();
      const prompt = String((p.input && p.input.prompt) || '');
      const list = clips();
      // HWPRORES — 편집용 원본(ProRes 4444, HappyWan mov 와 같은 코덱)으로 끝난다(12/12 — 앱 플레이어가 화면을 못 푸는 경우).
      state.tasks[id] = { clip: prompt.includes('HWPRORES') ? '../prores.mov' : list[(++state.n - 1) % list.length], at: Date.now(), delay: 0, hw: true, p,
        pend: prompt.includes('HWPEND') ? 120000 : (state.hwPendMs ?? 1500), run: state.hwRunMs ?? 2500,
        fail: prompt.includes('HWFAIL'), unk: prompt.includes('HWUNK'), canceled: false, slow: prompt.includes('SLOWCUT') };
      return send(res, 200, { output: { task_id: id, task_status: 'PENDING' }, request_id: 'fake' });
    }
    const tm = /^\/api\/v1\/tasks\/([^/]+)(\/cancel)?$/.exec(u.pathname);
    if (tm) {
      const t = state.tasks[tm[1]];
      const stOf = () => { if (!t || t.unk) return 'UNKNOWN'; if (t.canceled) return 'CANCELED'; const age = Date.now() - t.at; if (age < t.pend) return 'PENDING'; if (age < t.pend + t.run) return 'RUNNING'; return t.fail ? 'FAILED' : 'SUCCEEDED'; };
      if (tm[2] && req.method === 'POST') {
        (state.hwCancels ||= []).push({ id: tm[1], st: stOf() });
        if (stOf() !== 'PENDING') return send(res, 400, { code: 'UnsupportedOperation', message: 'Failed to cancel the task, please confirm if the task is in PENDING status.', request_id: 'fake' });
        t.canceled = true; return send(res, 200, { request_id: 'fake' });
      }
      const st = stOf(), par = (t && t.p && t.p.parameters) || {};
      const out = { task_id: tm[1], task_status: st, ...(t ? { submit_time: hwTime(t.at) } : {}) };
      let usage;
      if (st === 'SUCCEEDED') {
        out.end_time = hwTime(t.at + t.pend + t.run);
        out.video_url = `http://127.0.0.1:${FAKE_PORT}/v/${tm[1]}.mp4?Expires=1&Signature=x`;
        const inSec = ((t.p.input && t.p.input.media) || []).some((m) => m.type === 'reference_video') ? 3 : 0;
        const outSec = par.duration > 0 ? par.duration : 5;
        usage = { duration: inSec + outSec, input_video_duration: inSec, output_video_duration: outSec, SR: { '480P': 480, '720P': 720, '1080P': 1080, '4K': 2160 }[par.resolution] || 1080, dynamic_range: par.resolution === '4K' ? (par.dynamic_range || 'sdr') : 'sdr', ratio: par.ratio || 'adaptive', fps: 24, video_count: 1 };
      }
      if (st === 'FAILED') { out.code = 'DataInspectionFailed'; out.message = 'Output data may contain inappropriate content.'; }
      return send(res, 200, { request_id: 'fake', output: out, ...(usage ? { usage } : {}) });
    }
    return send(res, 404, { code: 'NotFound', request_id: 'fake' });
  }
  // 시트 HappyWan 줄(action usage_sec) — task_id 로 겹침을 거른다(GAS v63~ 와 같은 답)
  if (req.method === 'POST' && body.includes('"usage_sec"')) {
    const q = JSON.parse(body);
    state.usageSecPosts = (state.usageSecPosts || 0) + 1;
    const dup = (state.usageSec ||= []).some((x) => x.task_id === q.task_id);
    if (!dup) state.usageSec.push(q);
    return send(res, 200, dup ? { ok: true, duplicate: true } : { ok: true });
  }
  if (u.searchParams.get('action') === 'projects') return send(res, 200, { ok: true, projects: ROSTER });
  if (u.pathname === '/__puts') return send(res, 200, state.puts || []);
  if (req.method === 'POST' && u.pathname.endsWith('/contents/generations/tasks')) {
    const p = JSON.parse(body); state.seen.push(p);
    const mark = (what) => (state.marks ||= []).push({ at: Date.now(), what, text: String((p.content || []).find((c) => c.type === 'text')?.text || (p.content || [])[0]?.draft_task?.id || '').slice(0, 24) });
    // state.createHoldMs: 만들기 답을 이만큼 늦춘다 — 답을 기다리는 사이에 취소하는 경우를 본다(12/25)
    if (state.createHoldMs > 0) { mark('hold'); await new Promise((r) => setTimeout(r, state.createHoldMs)); }
    // state.cut: 남은 수만큼 — 몸통을 다 받고 답 없이 끊는다(BytePlus 가 받았는지 알 수 없는 경우)
    if (state.cut > 0) { state.cut--; mark('cut'); return req.socket.destroy(); }
    // state.refuse: 남은 수만큼 429(대기열이 꽉 참) — state.refuseCode 로 다른 429(쓰기 한도 등)
    if (state.refuse > 0) { state.refuse--; mark('429'); return send(res, 429, { error: { code: state.refuseCode || 'QuotaExceeded', message: state.refuseText || 'The number of queued tasks exceeds the limit. Request id: fake', type: 'TooManyRequests' } }); }
    // state.cap: 끝나지 않은 작업이 이만큼이면 429(동시 + 대기열 한도 흉내 — bulk.mjs --cap)
    if (state.cap > 0 && Object.values(state.tasks).filter((t) => Date.now() - t.at < t.delay).length >= state.cap) { mark('429'); return send(res, 429, { error: { code: 'QuotaExceeded', message: 'The number of queued tasks exceeds the limit. Request id: fake', type: 'TooManyRequests' } }); }
    // 시험용(11/24 자동 인증): 실제 BytePlus 와 같은 문구 · 칸 번호로 거절 — 앞에서부터 처음 걸린 칸 하나만(실측과 같다)
    //   state.goneAssets: [에셋 id]  → asset://그 id 칸: "The specified asset … is not found"(11/24 실측 문구)
    //   state.faceKeys:  [글자]      → 주소(asset:// 아님)에 그 글자가 든 이미지 · 영상 칸: PrivacyInformation + 'content[N]'
    for (const [i, c] of (p.content || []).entries()) {
      const t = c?.type, url = c?.[t]?.url || '';
      if (url.startsWith('asset://') && (state.goneAssets || []).includes(url.slice(8)))
        return send(res, 400, { error: { code: 'InvalidParameter', message: `The parameter \`content[${i}].${t}.url\` specified in the request is not valid: The specified asset ${url.slice(8)} is not found. Request id: fake`, type: 'BadRequest' } });
      if ((t === 'image_url' || t === 'video_url') && (state.copyrightKeys || []).some((k) => url.includes(k))) {   // 저작권(유명인 · 캐릭터) — 문서 문구
        const kind = t === 'image_url' ? 'Image' : 'Video';
        return send(res, 400, { error: { code: `Input${kind}SensitiveContentDetected.PolicyViolation`, message: `The request failed because the input ${kind.toLowerCase()} may be related to copyright restrictions. Request ID: fake`, type: 'BadRequest' } });
      }
      if (!url.startsWith('asset://') && (t === 'image_url' || t === 'video_url') && (state.faceKeys || []).some((k) => url.includes(k))) {
        const kind = t === 'image_url' ? 'Image' : 'Video';
        return send(res, 400, { error: { code: `Input${kind}SensitiveContentDetected.PrivacyInformation`, message: `The request failed because the input ${kind.toLowerCase()} 'content[${i}]' may contain real person. Request id: fake`, type: 'BadRequest' } });
      }
    }
    // 시험용(11/23): 프롬프트에 FACEIMG · FACEVID → 동기 400(실존 인물 얼굴), FACEFAIL → 태스크가 실패로 끝남
    if (body.includes('FACEIMG')) return send(res, 400, { error: { code: 'InputImageSensitiveContentDetected.PrivacyInformation', message: 'The request failed because the input image may contain real person.Request ID: fake', type: 'BadRequest' } });
    if (body.includes('FACEVID')) return send(res, 400, { error: { code: 'InputVideoSensitiveContentDetected.PrivacyInformation', message: 'The request failed because the input video may contain real person.Request ID: fake', type: 'BadRequest' } });
    const id = `cgt-20261111${String((BOOT + (++state.n) * 7919) % 1000000).padStart(6, '0')}-ev${((state.n + BOOT) * 2654435761 >>> 0).toString(16).slice(0, 5)}`;
    const list = clips();
    const clip = state.queue.length ? state.queue.shift() : list[(state.n - 1) % list.length];
    const dly = /DLY(\d+)/.exec(body);   // 시험용: 프롬프트에 DLY12 → 12초 · FAILTEST → 실패
    state.tasks[id] = { queued: body.includes('QUEUEDTEST'), clip, at: Date.now(), delay: dly ? +dly[1] * 1000 : state.delayMs, fail: body.includes('FAILTEST') ? 'test' : body.includes('FACEFAIL') ? 'face' : false, slow: body.includes('SLOWCUT'), model: p.model };
    mark('in');   // 작업이 정말 만들어진 것만
    return send(res, 200, { id });
  }
  const m = /\/contents\/generations\/tasks\/([^/]+)$/.exec(u.pathname);
  if (req.method === 'DELETE' && u.pathname.startsWith('/fake/')) { (state.dels ||= []).push(decodeURIComponent(u.pathname)); res.writeHead(204); return res.end(); }   // R2 지우기
  if (u.pathname === '/__dels') return send(res, 200, state.dels || []);
  if (m && req.method === 'DELETE') {   // 시험용 취소 — 있으면 지우고 200
    const had = !!state.tasks[m[1]]; delete state.tasks[m[1]];
    return send(res, had ? 200 : 404, had ? {} : { error: { code: 'NotFound' } });
  }
  if (m) {
    const t = state.tasks[m[1]];
    const done = t && Date.now() - t.at >= t.delay;
    if (done && t.fail === 'face') return send(res, 200, { id: m[1], status: 'failed', error: { code: 'InputVideoSensitiveContentDetected.PrivacyInformation', message: 'The request failed because the input video may contain real person.Request ID: fake' } });
    if (done && t.fail) return send(res, 200, { id: m[1], status: 'failed', error: { code: 'OutputVideoSensitiveContentDetected', message: 'fake failure for test' } });
    // model — 진짜 조회 답에 늘 있다(앱이 이것으로 NCP 회사 폴더를 정한다). 26.12.25 까지 빠져 있어 시험에서만 unknown/ 으로 갔다
    return send(res, 200, { id: m[1], ...(t?.model ? { model: t.model } : {}), status: done ? 'succeeded' : t?.queued ? 'queued' : 'running',   // QUEUEDTEST — BytePlus 대기열에 있는 작업(취소 시험)
      ...(done ? { content: { video_url: `http://127.0.0.1:${FAKE_PORT}/v/${m[1]}.mp4?sig=x` }, usage: { total_tokens: 1 } } : {}) });
  }
  let vm = /^\/v\/(.+)\.mp4$/.exec(u.pathname);
  if (vm) {
    const name = decodeURIComponent(vm[1]);
    const clip = state.tasks[name]?.clip || (name.startsWith('file/') ? name.slice(5) + '.mp4' : null);
    const sc = state.slowCut;
    if (clip && sc && (state.tasks[name]?.slow || (sc.match && name.includes(sc.match))) && fs.existsSync(path.join(DIR, clip))) return serveSlow(req, res, path.join(DIR, clip), sc);
    if (clip && fs.existsSync(path.join(DIR, clip))) return serveFile(req, res, path.join(DIR, clip));
    return send(res, 404, { error: 'no clip' });
  }
  if (req.method === 'POST' && body.includes('"total_tokens"') && body.includes('"task_id"')) { try { (state.usageLog ||= []).push(JSON.parse(body)); } catch { /* 모양이 달라도 받음 */ } return send(res, 200, { ok: true }); }
  if (req.method === 'POST') return send(res, 200, { ok: true });
  // 보관함이 담아 둔 재생용 사본(.preview.mp4)을 내준다(12/12 — 플레이어가 사본으로 바꾸는지 보려고). 사본만 담는다(메모리).
  if (req.method === 'GET' && state.store && state.store[u.pathname]) {
    const buf = state.store[u.pathname], size = buf.length, m = /bytes=(\d*)-(\d*)/.exec(req.headers.range || '');
    if (m) { const s = m[1] ? +m[1] : 0, e = m[2] ? Math.min(+m[2], size - 1) : size - 1; res.writeHead(206, { 'Content-Type': 'video/mp4', 'Accept-Ranges': 'bytes', 'Content-Length': e - s + 1, 'Content-Range': `bytes ${s}-${e}/${size}` }); return res.end(buf.subarray(s, e + 1)); }
    res.writeHead(200, { 'Content-Type': 'video/mp4', 'Accept-Ranges': 'bytes', 'Content-Length': size }); return res.end(buf);
  }
  // ProRes 시험 작업(HWPRORES)의 보관만 끝까지 되게 한다 — 이 가짜 보관함은 HEAD 에 늘 404 라 앱의 보관(올린 뒤 HEAD 로 크기 확인)이
  // 늘 실패하고 재생용 사본도 안 생긴다(다른 시험은 그 상태로 짜여 있어 그대로 둔다). 그 작업 번호가 든 경로만 크기를 기억해 HEAD 에 답한다.
  const proresKey = (p) => Object.entries(state.tasks || {}).some(([id, t]) => t && t.clip === '../prores.mov' && p.includes(id));
  // R2 에 올린 레퍼런스 영상을 내준다(26.12.25 — 메타가 주소로 받아 간다 · 앱이 다시 받아 맞춘다). 마지막 40개만 메모리에.
  if (req.method === 'GET' && refVids.has(u.pathname)) { const b = refVids.get(u.pathname); res.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': b.length }); return res.end(b); }
  if (req.method === 'HEAD' && state.sizes && state.sizes[u.pathname] !== undefined) { res.writeHead(200, { 'Content-Length': state.sizes[u.pathname], ETag: '"fake"', 'Content-Type': 'application/octet-stream' }); return res.end(); }
  if (req.method === 'PUT') {   // 시험용 보관함(NCP · R2) 올리기 — 받은 바이트 크기 · 끝 상자를 적어 둔다(11/23)
    if (proresKey(u.pathname)) (state.sizes ||= {})[u.pathname] = raw.length;
    if (/^\/fake\/.*\.(mp4|mov)$/i.test(u.pathname) && raw.length <= 60 * 1048576) { refVids.set(u.pathname, raw); if (refVids.size > 40) refVids.delete(refVids.keys().next().value); }
    if (u.pathname.endsWith('.preview.mp4')) {
      // state.previewPutDelayMs — 사본 올리기를 늦춘다(그동안 화면은 '사본 만드는 중' 이어야 한다)
      if (state.previewPutDelayMs) await new Promise((r) => setTimeout(r, state.previewPutDelayMs));
      (state.store ||= {})[u.pathname] = raw;
    }
    (state.puts ||= []).push({ path: u.pathname, size: raw.length, fwsd: raw.subarray(Math.max(0, raw.length - 400)).includes('FWSD'), md5: (await import('node:crypto')).createHash('md5').update(raw).digest('hex'), at: Date.now() });
    res.writeHead(200, { ETag: '"fake"' }); return res.end();
  }   // 시험용 보관함(NCP · R2) 올리기
  if (req.method === 'HEAD') { res.writeHead(404); return res.end(); }
  return send(res, 503, { error: 'fake' });
});
server.listen(FAKE_PORT, '127.0.0.1', () => console.log('fake', FAKE_PORT, DIR));
