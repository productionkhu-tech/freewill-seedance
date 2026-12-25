// 가짜 FLUX(BFL, 26.12.25~) — fakes/byteplus.mjs 가 부른다. 문서(docs.bfl.ai · OpenAPI, 12/25 읽음)의 모양 그대로:
//   POST /v1/flux-3.1-video(헤더 x-key) → { id(UUID), polling_url, cost, input_mp, output_mp }. 문서 규칙(fakes/flux-rules.mjs)을 어기면 422 { detail:[{ type, loc, msg }] }.
//   GET  <polling_url> → { id, status, result{ sample }, progress, details, preview, cost } — 상태 Pending(flPendMs) → Generating(flRunMs) → Ready.
//        polling_url 은 기본 조회 주소(/v1/get_result?id=)와 다른 길(/flregion/v1/get_result?id=) — 앱이 준 주소로 묻는지 본다(state.flPolls 의 via).
//   키는 'fl-test…' 만: 모양이 틀리면 422 { detail:'Invalid API key format' }(실측 12/25) · 'fl-wrong…' 은 403 { detail:'Not authenticated' }.
//   프롬프트: FLFAIL → 'Error' 를 HTTP 503 으로(문서 — 실패한 작업은 503 일 수 있음) · FLMODIN → 'Request Moderated' · FLMODOUT → 'Content Moderated'(details 의 Moderation Reasons) ·
//        FLPEND → 2분 Pending · FLODD → 문서에 없는 상태를 한동안 · FLGONE → 늘 'Task not found'(404).
//        FLLOST · state.flLost([작업 번호]) → 결과가 지워진 작업: 200 'Generating' 만(progress 없음) — 진짜가 완성 30분쯤 뒤부터 이렇게 답한다(실측 12/25). 진짜는 만료 뒤 새 주소를 주지 않는다(flExpireFirst 는 앱의 대비 길을 보는 것).
//   오류 넣기(남은 수만큼): state.fl429(동시 한도) · fl402(크레딧 부족) · fl500 · flDrop(작업은 만들고 답 없이 끊음) · flNoId(200 인데 번호 없음) · flBadPoll(polling_url 이 딴 호스트).
//   state.flCap: 끝나지 않은 작업이 이만큼이면 429. state.flExpireFirst: 그 작업의 첫 결과 주소는 이미 죽어 있다. state.flExpireAll: 새로 준 주소도 죽어 있다. state.flEdge: 조회를 앞단(프록시)이 대신 답함 — 503 {"status":"error"}(작업 번호 없음). state.flNoUrl: Ready 인데 주소 없음(남은 조회 수만큼).
//   GET /v1/credits → { credits }(OpenAPI CreditsResponse) — 개인판 '내 키' 가 키를 확인하는 길(만들지 않음).
//   /__fl — 받은 요청(seen) · 조회(polls) · 결과 받기(hits) 기록.
import { flxInvalid } from './flux-rules.mjs';

export function fluxRoute({ req, res, u, body, state, send, clips, serveFile, fs, path, crypto, DIR, FAKE_PORT }) {
  if (u.pathname === '/__fl') return send(res, 200, { seen: state.flSeen || [], polls: state.flPolls || [], hits: state.flHits || [], marks: state.flMarks || [], noUrl: state.flNoUrlTo || [] }), true;
  const fv = /^\/flv\/([^/]+)\.mp4$/.exec(u.pathname);
  if (fv) {
    const t = state.tasks[decodeURIComponent(fv[1])];
    const dead = Number(u.searchParams.get('exp')) < Date.now();
    (state.flHits ||= []).push({ id: fv[1], st: !t ? 404 : dead ? 403 : 200, at: Date.now() });
    if (!t) return send(res, 404, { error: 'no clip' }), true;
    if (dead) { res.writeHead(403, { 'Content-Type': 'application/xml' }); res.end('<Error><Code>AuthenticationFailed</Code><Message>Signature not valid in the specified time frame</Message></Error>'); return true; }
    if (fs.existsSync(path.join(DIR, t.clip))) return serveFile(req, res, path.join(DIR, t.clip)), true;
    return send(res, 404, { error: 'no clip' }), true;
  }
  const isCreate = u.pathname === '/v1/flux-3.1-video', isPoll = u.pathname === '/v1/get_result' || u.pathname === '/flregion/v1/get_result';
  const isCredits = u.pathname === '/v1/credits';
  if (!isCreate && !isPoll && !isCredits) return false;
  const key = String(req.headers['x-key'] || '');
  if (/^fl-wrong/.test(key)) return send(res, 403, { detail: 'Not authenticated - Invalid Authentication' }), true;
  if (!/^fl-test/.test(key)) return send(res, 422, { detail: 'Invalid API key format' }), true;
  if (isCredits) return req.method === 'GET' ? send(res, 200, { credits: 1234.5 }) : send(res, 405, { detail: 'Method Not Allowed' }), true;
  const mark = (what, text) => (state.flMarks ||= []).push({ at: Date.now(), what, text: String(text || '').slice(0, 40) });
  if (isCreate && req.method === 'POST') {
    let p = null; try { p = JSON.parse(body); } catch { return send(res, 422, { detail: [{ type: 'json_invalid', loc: ['body', 0], msg: 'JSON decode error' }] }), true; }
    const seen = { body: p, at: Date.now(), headers: Object.keys(req.headers).filter((h) => /^x-|authorization/.test(h)).sort() };
    (state.flSeen ||= []).push(seen);
    const live = () => Object.values(state.tasks).filter((t) => t.fl && Date.now() - t.at < t.pend + t.run).length;
    if (state.fl429 > 0 || (state.flCap > 0 && live() >= state.flCap)) { if (state.fl429 > 0) state.fl429--; seen.why = '429'; mark('429', p.prompt); return send(res, 429, { detail: 'You have exceeded the maximum number of concurrent requests.' }), true; }
    if (state.fl402 > 0) { state.fl402--; seen.why = '402'; mark('402', p.prompt); return send(res, 402, { detail: 'Insufficient credits. Add credits to continue.' }), true; }
    if (state.fl500 > 0) { state.fl500--; seen.why = '500'; mark('500', p.prompt); return send(res, 500, { detail: 'Internal Server Error' }), true; }
    const why = flxInvalid(p);
    seen.why = why ? JSON.stringify(why) : '';
    if (why) { mark('422', p.prompt); return send(res, 422, { detail: why }), true; }
    if (state.flNoId > 0) { state.flNoId--; mark('noid', p.prompt); return send(res, 200, { polling_url: '' }), true; }
    const id = crypto.randomUUID(), text = String(p.prompt), list = clips();
    state.tasks[id] = { fl: true, p, clip: list[(++state.n - 1) % list.length], at: Date.now(), delay: 0, pend: text.includes('FLPEND') ? 120000 : (state.flPendMs ?? 1200), run: state.flRunMs ?? 2000,
      end: text.includes('FLFAIL') ? 'Error' : text.includes('FLMODIN') ? 'Request Moderated' : text.includes('FLMODOUT') ? 'Content Moderated' : 'Ready', odd: text.includes('FLODD'), gone: text.includes('FLGONE'), lost: text.includes('FLLOST'),
      expireFirst: !!state.flExpireFirst, gaveUrl: false };
    mark('in', text);
    if (state.flDrop > 0) { state.flDrop--; req.socket.destroy(); return true; }
    let poll = `http://127.0.0.1:${FAKE_PORT}/flregion/v1/get_result?id=${id}`;
    if (state.flBadPoll > 0) { state.flBadPoll--; poll = `https://api.bfl.ai.fw-evil.invalid/v1/get_result?id=${id}`; }
    // 진짜(26.12.25)처럼 cost 는 접수 때만 준다 — 끝난 뒤 답에는 없다. 시험용 숫자(진짜 단가 아님): 길이로만 정해 시트 줄과 대 본다.
    return send(res, 200, { id, polling_url: poll, cost: Number(p.duration) + 0.5, input_mp: 0, output_mp: 0 }), true;
  }
  if (isPoll && req.method === 'GET') {
    const id = u.searchParams.get('id') || '', t = state.tasks[id];
    (state.flPolls ||= []).push({ id, via: u.pathname.startsWith('/flregion') ? 'region' : 'default', at: Date.now() });
    if (state.flEdge > 0) { state.flEdge--; return send(res, 503, { status: 'error', message: 'upstream unavailable' }), true; }
    const empty = { id, result: null, progress: null, details: null, preview: null };
    if (!t || !t.fl || t.gone) return send(res, 404, { ...empty, status: 'Task not found' }), true;
    if (t.lost || (state.flLost || []).includes(id)) return send(res, 200, { ...empty, status: 'Generating' }), true;
    const age = Date.now() - t.at;
    if (age < t.pend) return send(res, 200, { ...empty, status: 'Pending' }), true;
    if (age < t.pend + t.run) return send(res, 200, { ...empty, status: t.odd ? 'Upsampling' : 'Generating', progress: Math.min(0.99, (age - t.pend) / t.run) }), true;
    if (t.end === 'Error') return send(res, 503, { ...empty, status: 'Error', details: { error: 'generation failed' } }), true;
    if (t.end !== 'Ready') return send(res, 200, { ...empty, status: t.end, details: { 'Moderation Reasons': ['Derivative Works Filter'] } }), true;
    if (state.flNoUrl > 0) { state.flNoUrl--; (state.flNoUrlTo ||= []).push(id); return send(res, 200, { ...empty, status: 'Ready', result: {} }), true; }
    const exp = state.flExpireAll || (t.expireFirst && !t.gaveUrl) ? Date.now() - 1000 : Date.now() + (state.flUrlTtlMs ?? 60000);
    t.gaveUrl = true;
    return send(res, 200, { ...empty, status: 'Ready', result: { sample: `http://127.0.0.1:${FAKE_PORT}/flv/${id}.mp4?exp=${exp}&sig=fake`, prompt: t.p.prompt, upsampled_prompt: null } }), true;
  }
  return send(res, 405, { detail: 'Method Not Allowed' }), true;
}
