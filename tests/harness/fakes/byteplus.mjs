// 가짜 BytePlus + 시트(홍보 영상 녹화용). 돈이 나가는 곳 없음. 생성 작업마다 클립 하나를 돌려준다.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
const DIR = process.env.FAKE_CLIPS;   // 결과 영상(fixtures 가 만든다)
const FAKE_PORT = Number(process.env.FAKE_PORT || 3946);   // 슬롯(병렬 시험, 11/24)
const state = { delayMs: 3500, queue: [], tasks: {}, n: 0, seen: [] };
// 켤 때마다 다른 번호 — 다시 켜도 앞 회차의 task id 와 겹치지 않게(겹치면 옛 카드의 본편 · 짝이 새 카드에 붙는다, 11/18)
const BOOT = Date.now() % 1000000;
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
  if (par.resolution !== undefined && !['480P', '720P', '1080P'].includes(par.resolution)) return 'resolution';
  if (par.ratio !== undefined && !['adaptive', '21:9', '16:9', '4:3', '1:1', '3:4', '9:16'].includes(par.ratio)) return 'ratio';
  if (par.duration !== undefined && par.duration !== -1 && !(Number.isInteger(par.duration) && par.duration >= 2 && par.duration <= 45)) return 'duration';
  if (par.output_format !== undefined && !['mp4', 'mov'].includes(par.output_format)) return 'output_format';
  if (par.audio !== undefined && typeof par.audio !== 'boolean') return 'audio';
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
  if (u.pathname === '/__hw') return send(res, 200, { seen: state.hwSeen || [], usage: state.usageSec || [], usagePosts: state.usageSecPosts || 0, cancels: state.hwCancels || [] });
  // HappyWan — 만들기 · 조회 · 취소(/api/v1/*). 만들기: PENDING(hwPendMs) → RUNNING(hwRunMs) → SUCCEEDED. 프롬프트 HWFAIL → FAILED ·
  //   HWUNK → 늘 UNKNOWN · HWPEND → 2분 PENDING. state.hwRefuse → 429 · state.hw5xx → 500(남은 수만큼).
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
      state.tasks[id] = { clip: list[(++state.n - 1) % list.length], at: Date.now(), delay: 0, hw: true, p,
        pend: prompt.includes('HWPEND') ? 120000 : (state.hwPendMs ?? 1500), run: state.hwRunMs ?? 2500,
        fail: prompt.includes('HWFAIL'), unk: prompt.includes('HWUNK'), canceled: false };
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
        usage = { duration: inSec + outSec, input_video_duration: inSec, output_video_duration: outSec, SR: { '480P': 480, '720P': 720, '1080P': 1080 }[par.resolution] || 1080, ratio: par.ratio || 'adaptive', fps: 24, video_count: 1 };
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
    state.tasks[id] = { queued: body.includes('QUEUEDTEST'), clip, at: Date.now(), delay: dly ? +dly[1] * 1000 : state.delayMs, fail: body.includes('FAILTEST') ? 'test' : body.includes('FACEFAIL') ? 'face' : false };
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
    return send(res, 200, { id: m[1], status: done ? 'succeeded' : t?.queued ? 'queued' : 'running',   // QUEUEDTEST — BytePlus 대기열에 있는 작업(취소 시험)
      ...(done ? { content: { video_url: `http://127.0.0.1:${FAKE_PORT}/v/${m[1]}.mp4?sig=x` }, usage: { total_tokens: 1 } } : {}) });
  }
  let vm = /^\/v\/(.+)\.mp4$/.exec(u.pathname);
  if (vm) {
    const name = decodeURIComponent(vm[1]);
    const clip = state.tasks[name]?.clip || (name.startsWith('file/') ? name.slice(5) + '.mp4' : null);
    if (clip && fs.existsSync(path.join(DIR, clip))) return serveFile(req, res, path.join(DIR, clip));
    return send(res, 404, { error: 'no clip' });
  }
  if (req.method === 'POST') return send(res, 200, { ok: true });
  if (req.method === 'PUT') {   // 시험용 보관함(NCP · R2) 올리기 — 받은 바이트 크기 · 끝 상자를 적어 둔다(11/23)
    (state.puts ||= []).push({ path: u.pathname, size: raw.length, fwsd: raw.subarray(Math.max(0, raw.length - 400)).includes('FWSD'), md5: (await import('node:crypto')).createHash('md5').update(raw).digest('hex'), at: Date.now() });
    res.writeHead(200, { ETag: '"fake"' }); return res.end();
  }   // 시험용 보관함(NCP · R2) 올리기
  if (req.method === 'HEAD') { res.writeHead(404); return res.end(); }
  return send(res, 503, { error: 'fake' });
});
server.listen(FAKE_PORT, '127.0.0.1', () => console.log('fake', FAKE_PORT, DIR));
