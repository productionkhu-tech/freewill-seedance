// 가짜 메타 Muse Video 2(26.12.25~) — fakes/byteplus.mjs 가 부른다. 문서(dev.meta.ai/docs, 12/25 읽음)의 모양 그대로:
//   POST /v1/videos(Authorization: Bearer) → { id, object, model, status:'queued', size, seconds, created_at }. 문서 규칙(fakes/muse-rules.mjs)을 어기면 400 { error{ message, type, param, code } }.
//        넣은 영상은 그 주소로 정말 받아 ffprobe 로 재고(크기 · 24fps · 회전 · 길이 · 용량) 어기면 400 — 앱이 맞춰 보냈는지 여기서 드러난다.
//   GET  /v1/videos/{id} → queued(mtPendMs) → in_progress(mtRunMs) → completed{ seconds(글자), size, completed_at(초) } · failed{ error }.
//   GET  /v1/videos/{id}/content → 영상. ★ 여기도 Bearer 가 필요하다(없으면 401) — 앱이 키를 붙여 받는지 본다.
//   GET  /v1/videos?limit=1 → { object:'list', data } — 개인판 '내 키' 가 키를 확인하는 길(만들지 않음).
//   키는 'mt-test…' 만(아니면 401 invalid_api_key).
//   프롬프트: MTFAIL → failed(generation_failed) · MTMOD → failed(content_policy_violation · block_reasons) · MTDENY → 만들기 400 content_policy_violation · MTPEND → 2분 queued ·
//        MTODD → 문서에 없는 상태를 한동안 · MTGONE → 조회가 늘 404.
//   오류 넣기(남은 수만큼): state.mt429(분당 한도 · Retry-After 는 mtRetryAfter 초) · mt402 · mt401 · mt500(코드는 mt500Code) · mtDrop(작업은 만들고 답 없이 끊음) · mtNoId(200 — 또는 mtNoIdSt — 인데 번호 없음) ·
//        mtPoll429 · mtPoll500 · mtEdge(앞단이 대신 답함 — 작업 번호 없는 503) · mtFile429 · mtFile500(결과 받기) · mtRedirect(글 — 프롬프트에 그 글이 든 작업의 결과만 키 없는 딴 길 /mtv/ 로 302. 횟수로 세면 앞 영상의 늦은 받기가 먼저 써 버린다).
//   state.mtGone: true 면 결과 파일이 404(보관 30일이 지난 흉내).
//   /__mt — 받은 요청(seen — 넣은 영상을 잰 값 videos) · 조회(polls) · 결과 받기(hits — 키가 왔는지 auth) 기록. /mtv/ 에 키가 오면 auth: true 로 남는다(오면 안 된다).
import { execFile } from 'node:child_process';
import os from 'node:os';
import { museInvalid, museVideosInvalid, MUSE_SIZES } from './muse-rules.mjs';

const probe = (file) => new Promise((r) => execFile('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_streams', '-show_format', '-of', 'json', file], { windowsHide: true, timeout: 20000 }, (_e, out) => { try { r(JSON.parse(out)); } catch { r(null); } }));
export async function videoInfo(url, { fs, path, crypto }) {
  const r = await fetch(url).catch(() => null);
  if (!r || !r.ok) return { url, error: `cannot fetch (HTTP ${r ? r.status : 'none'})` };
  const buf = Buffer.from(await r.arrayBuffer()), f = path.join(os.tmpdir(), `fw-muse-${crypto.randomBytes(6).toString('hex')}.mp4`);
  await fs.promises.writeFile(f, buf);
  const j = await probe(f); await fs.promises.unlink(f).catch(() => {});
  const v = j?.streams?.[0]; if (!v) return { url, error: 'cannot decode' };
  const [a, b] = String(v.avg_frame_rate || '0/1').split('/').map(Number);
  const rot = Number(v.side_data_list?.find((s) => s.rotation !== undefined)?.rotation ?? v.tags?.rotate ?? 0) || 0;
  return { url, width: v.width, height: v.height, fps: b ? a / b : 0, sec: Number(j.format?.duration) || 0, rotate: rot, bytes: buf.length, codec: v.codec_name, md5: crypto.createHash('md5').update(buf).digest('hex') };
}

export async function museRoute({ req, res, u, body, state, send, clips, serveFile, fs, path, crypto, DIR, FAKE_PORT }) {
  if (u.pathname === '/__mt') return send(res, 200, { seen: state.mtSeen || [], polls: state.mtPolls || [], hits: state.mtHits || [], lists: state.mtLists || 0, marks: state.mtMarks || [] }), true;
  const auth = String(req.headers.authorization || ''), clipOf = (id) => { const t = state.tasks[id]; return t && t.mt ? path.join(DIR, t.clip) : ''; };
  const open = /^\/mtv\/([^/]+)\.mp4$/.exec(u.pathname);
  if (open) {
    (state.mtHits ||= []).push({ id: open[1], via: 'open', auth: !!auth, st: 200, at: Date.now() });
    return clipOf(open[1]) ? serveFile(req, res, clipOf(open[1])) : send(res, 404, { error: 'no clip' }), true;
  }
  const m = /^\/v1\/videos(?:\/([^/]+)(\/content)?)?$/.exec(u.pathname);
  if (!m) return false;
  const err = (status, message, extra = {}, headers = {}) => { res.writeHead(status, { 'Content-Type': 'application/json', ...headers }); res.end(JSON.stringify({ error: { message, type: status === 401 ? 'authentication_error' : status === 429 ? 'rate_limit_error' : status >= 500 ? 'server_error' : 'invalid_request_error', param: null, code: null, ...extra } })); return true; };
  const limited = () => err(429, 'Rate limit exceeded. Please retry later.', { code: 'rate_limit_exceeded' }, { 'Retry-After': String(state.mtRetryAfter ?? 2) });
  const id = m[1] ? decodeURIComponent(m[1]) : '', isFile = !!m[2];
  if (isFile && !/^Bearer mt-test/.test(auth)) (state.mtHits ||= []).push({ id, via: 'content', auth: !!auth, st: 401, at: Date.now() });
  if (!/^Bearer mt-test/.test(auth)) return err(401, 'Incorrect API key provided.', { code: 'invalid_api_key' });

  if (!id && req.method === 'GET') { state.mtLists = (state.mtLists || 0) + 1; return send(res, 200, { object: 'list', data: [], has_more: false }), true; }
  if (!id && req.method === 'POST') {
    let p = null; try { p = JSON.parse(body); } catch { return err(400, 'Invalid JSON body.'); }
    const seen = { body: p, at: Date.now(), headers: Object.keys(req.headers).filter((h) => /^x-|authorization/.test(h)).sort(), why: '' };
    (state.mtSeen ||= []).push(seen);
    const text = String(p?.prompt || ''), mark = (what) => { seen.why = what; (state.mtMarks ||= []).push({ at: Date.now(), what, text: text.slice(0, 40) }); };
    if (state.mt429 > 0) { state.mt429--; mark('429'); return limited(); }
    if (state.mt401 > 0) { state.mt401--; mark('401'); return err(401, 'Incorrect API key provided.', { code: 'invalid_api_key' }); }
    if (state.mt402 > 0) { state.mt402--; mark('402'); return err(402, 'Billing is not configured for this team.', { code: 'billing_not_configured' }); }
    if (state.mt500 > 0) { state.mt500--; mark('500'); return err(500, 'The server had an error while processing your request.', state.mt500Code ? { code: state.mt500Code } : {}); }
    let why = museInvalid(p);
    if (!why) {
      const urls = [...(p.reference_videos || []), ...(p.previous_video ? [p.previous_video] : [])].map((x) => x.video_url);
      seen.videos = await Promise.all(urls.map((x) => videoInfo(x, { fs, path, crypto })));
      const dead = seen.videos.find((v) => v.error);
      why = dead ? { status: 400, error: { message: `Could not download video: ${dead.error}`, type: 'invalid_request_error', param: 'reference_videos', code: null } } : museVideosInvalid(seen.videos, p);
    }
    if (why) { mark('400'); seen.why = `[400] ${why.error.message}`; return send(res, why.status, { error: why.error }), true; }
    if (text.includes('MTDENY')) { mark('deny'); return err(400, 'The request was denied by the content policy.', { code: 'content_policy_violation' }); }
    if (state.mtNoId > 0) { state.mtNoId--; mark('noid'); return send(res, state.mtNoIdSt || 200, { object: 'video', status: 'queued' }), true; }
    const vid = `video_${crypto.randomBytes(12).toString('hex')}`, list = clips(), size = MUSE_SIZES[p.ratio || '16:9'];
    state.tasks[vid] = { mt: true, p, size, clip: list[(++state.n - 1) % list.length], at: Date.now(), delay: 0, pend: text.includes('MTPEND') ? 120000 : (state.mtPendMs ?? 1200), run: state.mtRunMs ?? 2000,
      end: text.includes('MTFAIL') ? 'fail' : text.includes('MTMOD') ? 'mod' : 'ok', odd: text.includes('MTODD'), gone: text.includes('MTGONE') };
    mark('in'); seen.why = '';
    if (state.mtDrop > 0) { state.mtDrop--; req.socket.destroy(); return true; }
    return send(res, 200, { id: vid, object: 'video', model: p.model, status: 'queued', size, seconds: String(p.duration ?? 10), created_at: Math.floor(Date.now() / 1000) }), true;
  }
  if (req.method !== 'GET') return err(405, 'Method not allowed.');
  const t = state.tasks[id], known = t && t.mt;
  if (isFile) {
    const hit = { id, via: 'content', auth: true, range: req.headers.range || '', st: 200, at: Date.now() }; (state.mtHits ||= []).push(hit);
    if (state.mtFile429 > 0) { state.mtFile429--; hit.st = 429; return limited(); }
    if (state.mtFile500 > 0) { state.mtFile500--; hit.st = 500; return err(500, 'The server had an error while processing your request.'); }
    if (!known || t.gone || state.mtGone || t.end !== 'ok' || Date.now() - t.at < t.pend + t.run) { hit.st = 404; return err(404, 'Video not found.'); }
    if (state.mtRedirect && String(t.p?.prompt || '').includes(state.mtRedirect)) { hit.st = 302; res.writeHead(302, { Location: `http://127.0.0.1:${FAKE_PORT}/mtv/${id}.mp4?sig=fake` }); res.end(); return true; }
    return serveFile(req, res, clipOf(id)), true;
  }
  (state.mtPolls ||= []).push({ id, at: Date.now() });
  if (state.mtPoll429 > 0) { state.mtPoll429--; return limited(); }
  if (state.mtPoll500 > 0) { state.mtPoll500--; return err(500, 'The server had an error while processing your request.'); }
  if (state.mtEdge > 0) { state.mtEdge--; return send(res, 503, { status: 'failed', message: 'upstream unavailable' }), true; }
  if (!known || t.gone) return err(404, 'Video not found.');
  const age = Date.now() - t.at, base = { id, object: 'video', model: t.p.model, size: t.size, seconds: String(t.p.duration ?? 10), created_at: Math.floor(t.at / 1000), completed_at: null, error: null };
  if (age < t.pend) return send(res, 200, { ...base, status: 'queued' }), true;
  if (age < t.pend + t.run) return send(res, 200, { ...base, status: t.odd ? 'post_processing' : 'in_progress' }), true;
  if (t.end === 'fail') return send(res, 200, { ...base, status: 'failed', error: { code: 'generation_failed', message: 'Video generation failed. Please try again.', retryable: true } }), true;
  if (t.end === 'mod') return send(res, 200, { ...base, status: 'failed', error: { code: 'content_policy_violation', message: 'The generated video was blocked.', retryable: false, block_reasons: [{ content_type: 'video', rule: 'output_policy' }] } }), true;
  return send(res, 200, { ...base, status: 'completed', completed_at: Math.floor((t.at + t.pend + t.run) / 1000) }), true;
}
