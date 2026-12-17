// 가짜 Kling(26.12.15~) — fakes/byteplus.mjs 가 부른다. 문서(kling.ai/document-api, 12/15 읽음)의 새 API 모양 그대로:
//   POST /{text-to-video|image-to-video|omni-video}/{model} → { code:0, message, request_id, data:{ id(18자리 숫자 글자), status:'submitted', create_time, update_time, external_id } }
//   GET  /tasks?task_ids=a,b | ?external_task_ids=x(둘 다면 400 1201) → { code:0, data:[{ id, status submitted|processing|succeeded|failed, message, create_time, update_time,
//        external_id, outputs[{type:'video', id, url, watermark_url, duration}], usage{input_duration, output_duration}(4.0 계열 · 끝난 뒤), billing[] }] } — 없는 번호는 data 에 안 나온다.
//   키는 'Bearer kl-test…' 만(아니면 401 · 1000). 문서 규칙(fakes/kling-rules.mjs)을 어기면 400 · 1201 + 까닭. external_task_id 가 겹치면 400 · 1201.
//   만들기 → submitted(klPendMs) → processing(klRunMs) → succeeded. 프롬프트 KLFAIL → failed(1301 결과 검수 흉내 · message) · KLPEND → 2분 submitted.
//   결과 주소는 조회할 때마다 새로 — 만료(exp)가 지나면 403. state.klExpireFirst 면 그 작업의 첫 주소는 이미 죽어 있다.
//   오류 넣기(남은 수만큼): state.kl1102(429 리소스 팩 소진) · kl1303(429 동시 한도) · kl5000(500) · klDrop(작업은 만들고 답 없이 연결을 끊음 — 앱이 external_task_ids 로 찾아야 한다).
//   /__kl — 받은 요청(seen: {path, body, at, why}) · 조회 수 · 외부 번호 조회 · 결과 받기(hits) 기록.
//   /__kl/view — 사람이 보는 받은 요청 목록(play.mjs 로 켠 시험 앱에서 '무엇이 나갔나' 를 보려고, 12/15). 3초마다 새로 그린다. why = 문서 규칙 위반(없으면 통과).
import { klDocInvalid } from './kling-rules.mjs';

export function klingRoute({ req, res, u, body, state, send, clips, serveFile, fs, path, DIR, FAKE_PORT }) {
  if (u.pathname === '/__kl/view') {
    const esc = (v) => String(v ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
    const short = (url) => { try { const x = new URL(url); return x.pathname.split('/').pop().slice(0, 48); } catch { return String(url).slice(0, 48); } };
    const rows = (state.klSeen || []).slice().reverse().map((e) => {
      const b = e.body || {}, cs = Array.isArray(b.contents) ? b.contents : [];
      const prompt = b.prompt ?? (cs.find((c) => c.type === 'prompt') || {}).text ?? '';
      const items = cs.filter((c) => c.type !== 'prompt').map((c) => `<tr><td>${esc(c.type)}</td><td>${esc(c.id ?? '(id 칸 없음)')}</td><td>${esc(c.url ? short(c.url) : c.element_id ?? '')}</td></tr>`).join('');
      const verdict = e.why === undefined ? '<b class=g>보냄(주입한 오류로 거절)</b>' : e.why ? `<b class=r>문서 규칙 위반 — ${esc(e.why)}</b>` : '<b class=g>문서 규칙 통과</b>';
      return `<section><h3>${esc(new Date(e.at || 0).toLocaleTimeString('ko-KR'))} · POST /${esc(e.path)} · ${verdict}</h3>
        <div class=p>${esc(prompt)}</div>${items ? `<table><tr><th>종류</th><th>id</th><th>파일</th></tr>${items}</table>` : ''}
        <pre>settings ${esc(JSON.stringify(b.settings || {}, null, 1))}\noptions ${esc(JSON.stringify(b.options || {}))}</pre></section>`;
    }).join('') || '<p>아직 받은 요청이 없어요 — 앱에서 Kling 모델로 보내 보세요.</p>';
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(`<!doctype html><meta charset=utf-8><meta http-equiv=refresh content=3><title>가짜 Kling — 받은 요청</title>
      <style>body{font:14px system-ui,sans-serif;margin:16px;color:#222}section{border:1px solid #ddd;border-radius:8px;padding:10px 14px;margin:10px 0}h3{font-size:14px;margin:0 0 6px}
      .p{background:#f6f6f6;padding:6px 8px;border-radius:6px;white-space:pre-wrap}table{border-collapse:collapse;margin:6px 0}td,th{border:1px solid #e3e3e3;padding:2px 8px;font-size:13px;text-align:left}
      pre{margin:6px 0 0;font-size:12px;white-space:pre-wrap}.g{color:#0a7d32}.r{color:#c62828}</style>
      <h2>가짜 Kling 이 받은 요청 (새것이 위 · 3초마다 새로 그림)</h2>${rows}`);
    return true;
  }
  if (u.pathname === '/__kl') return send(res, 200, { seen: state.klSeen || [], queries: state.klQueries || 0, extQueries: state.klExtQueries || [], hits: state.klHits || [] }), true;
  const km = /^\/(text-to-video|image-to-video|omni-video)\/(kling-[\w.-]+)$/.exec(u.pathname);
  const kv = /^\/klv\/([^/]+)\.mp4$/.exec(u.pathname);
  if (!km && u.pathname !== '/tasks' && !kv) return false;
  const err = (http, code, message) => send(res, http, { code, message, request_id: 'fake-kl' });
  if (kv) {
    const t = state.tasks[decodeURIComponent(kv[1])];
    const dead = Number(u.searchParams.get('exp')) < Date.now();
    (state.klHits ||= []).push({ id: kv[1], st: !t ? 404 : dead ? 403 : 200, at: Date.now() });
    if (!t) return send(res, 404, { error: 'no clip' }), true;
    if (dead) { res.writeHead(403, { 'Content-Type': 'application/xml' }); res.end('<Error><Code>AccessDenied</Code><Message>Request has expired</Message></Error>'); return true; }
    if (fs.existsSync(path.join(DIR, t.clip))) return serveFile(req, res, path.join(DIR, t.clip)), true;
    return send(res, 404, { error: 'no clip' }), true;
  }
  if (!/^Bearer kl-test/.test(req.headers.authorization || '')) return err(401, 1000, 'Authentication failed'), true;
  if (km && req.method === 'POST') {
    let p = null; try { p = JSON.parse(body); } catch { return err(400, 1200, 'Invalid request parameters: body is not json'), true; }
    const route = `${km[1]}/${km[2]}`;
    const seenAt = { path: route, body: p, at: Date.now() };
    (state.klSeen ||= []).push(seenAt);
    if (state.kl1102 > 0) { state.kl1102--; return err(429, 1102, 'Account balance or resource pack exhausted'), true; }
    if (state.kl1303 > 0) { state.kl1303--; return err(429, 1303, 'Parallel task limit exceeded'), true; }
    if (state.kl5000 > 0) { state.kl5000--; return err(500, 5000, 'Server internal error'), true; }
    const why = klDocInvalid(route, p, null);
    seenAt.why = why || '';
    if (why) return err(400, 1201, `Invalid request parameters: ${why}`), true;
    const ext = p.options && p.options.external_task_id;
    if (ext && Object.values(state.tasks).some((x) => x.kl && x.ext === ext)) return err(400, 1201, 'external_task_id already exists'), true;
    const id = `9${String(Date.now()).slice(-11)}${String(++state.n).padStart(6, '0')}`;
    const text = route.startsWith('text-to-video') ? String(p.prompt || '') : String((p.contents.find((c) => c.type === 'prompt') || {}).text || '');
    const list = clips();
    state.tasks[id] = { kl: true, route, model: km[2], p, ext, clip: list[(state.n - 1) % list.length], at: Date.now(), delay: 0,
      pend: text.includes('KLPEND') ? 120000 : (state.klPendMs ?? 1200), run: state.klRunMs ?? 2000, fail: text.includes('KLFAIL'), expireFirst: !!state.klExpireFirst, gaveUrl: false };
    if (state.klDrop > 0) { state.klDrop--; req.socket.destroy(); return true; }
    return send(res, 200, { code: 0, message: 'SUCCEED', request_id: 'fake-kl', data: { id, status: 'submitted', create_time: Date.now(), update_time: Date.now(), external_id: ext || '' } }), true;
  }
  if (u.pathname === '/tasks' && req.method === 'GET') {
    const ids = u.searchParams.get('task_ids'), exts = u.searchParams.get('external_task_ids');
    if (ids && exts) return err(400, 1201, 'task_ids and external_task_ids cannot be used together'), true;
    if (!ids && !exts) return err(400, 1201, 'task_ids or external_task_ids is required'), true;
    state.klQueries = (state.klQueries || 0) + 1;
    if (exts) (state.klExtQueries ||= []).push(exts);
    const want = (ids || exts).split(',').filter(Boolean);
    const found = Object.entries(state.tasks).filter(([id, t]) => t.kl && (ids ? want.includes(id) : want.includes(t.ext)));
    const data = found.map(([id, t]) => {
      const age = Date.now() - t.at, st = age < t.pend ? 'submitted' : age < t.pend + t.run ? 'processing' : t.fail ? 'failed' : 'succeeded';
      const dur = Number((t.p.settings || {}).duration) || 10;
      const o = { id, status: st, message: st === 'failed' ? 'Failure to pass the risk control system' : '', create_time: t.at, update_time: t.at + Math.min(age, t.pend + t.run), external_id: t.ext || '' };
      if (st === 'succeeded') {
        const exp = t.expireFirst && !t.gaveUrl ? Date.now() - 1000 : Date.now() + (state.klUrlTtlMs ?? 60000);
        t.gaveUrl = true;
        o.outputs = [{ type: 'video', id: `v${id}`, url: `http://127.0.0.1:${FAKE_PORT}/klv/${id}.mp4?exp=${exp}&sign=fake`, watermark_url: '', duration: (dur + 0.04).toFixed(2) }];
        o.billing = [{ charge_type: 'unit', amount: String(dur), package_type: 'video' }];
        if (/^kling-4\.0/.test(t.model)) o.usage = { input_duration: t.route.startsWith('omni-video') && (t.p.contents || []).some((c) => /_video$/.test(c.type)) ? '5' : '0', output_duration: dur.toFixed(2) };
      }
      return o;
    });
    return send(res, 200, { code: 0, message: 'SUCCEED', request_id: 'fake-kl', data }), true;
  }
  return err(404, 1202, 'Unsupported method'), true;
}
