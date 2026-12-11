// 시험 앱 기록 창 — 시험 앱(회사판 play.mjs · 개인판 play-personal.mjs)이 가짜 바깥으로 보낸 것을 브라우저로 본다. node tests/harness/play-log.mjs → http://127.0.0.1:3970
//   만들기 요청(MiniMax · BytePlus · HappyWan)마다 모델 · 해상도 · 길이 · 비율 · 소리 · 보낸 프롬프트 · 첨부(종류 · 역할) ·
//   같은 몸통이 10초 안에 두 번 오면 '중복 의심' · 시트(usage_sec — 회사판만) 줄과 보낸 횟수. 2초마다 새로 읽는다. 아무것도 바꾸지 않는다(읽기만).
import http from 'node:http';
import { portsOf } from './lib/ports.mjs';

const PORT = Number(process.env.PLAY_LOG_PORT || 3970);
const SRC = [{ name: '회사판 시험 앱', fake: portsOf(0).fake }, { name: '개인판 시험 앱', fake: portsOf(11).fake }];
const get = async (port, p) => { try { const r = await fetch(`http://127.0.0.1:${port}${p}`, { signal: AbortSignal.timeout(1500) }); return r.ok ? await r.json() : null; } catch { return null; } };

async function data() {
  const out = [];
  for (const s of SRC) {
    const [mm, hw, bp] = await Promise.all([get(s.fake, '/__mm'), get(s.fake, '/__hw'), get(s.fake, '/__seen')]);
    out.push({ name: s.name, up: !!(mm || hw || bp), mm: mm?.seen || [], cancels: mm?.cancels || [], hw: hw?.seen || [], sheet: hw?.usage || [], sheetPosts: hw?.usagePosts || 0, bp: Array.isArray(bp) ? bp : [] });
  }
  return out;
}

const PAGE = `<!doctype html><meta charset="utf-8"><title>시험 앱 기록</title>
<style>
body{font:13px/1.45 -apple-system,'Segoe UI','Malgun Gothic',sans-serif;margin:20px;color:#1d1d1f;background:#fafafa}
h1{font-size:18px;margin:0 0 4px} h2{font-size:15px;margin:22px 0 6px} h3{font-size:13px;margin:14px 0 4px;color:#555}
.muted{color:#888} .ok{color:#1a7f37} .bad{color:#c62828;font-weight:600}
table{border-collapse:collapse;width:100%;background:#fff;margin:4px 0 8px} th,td{border:1px solid #e3e3e3;padding:4px 6px;text-align:left;vertical-align:top}
th{background:#f2f2f4;font-weight:600;white-space:nowrap} td.p{max-width:520px;white-space:pre-wrap;word-break:break-word}
.pill{display:inline-block;padding:0 6px;border-radius:9px;background:#eef3fb;color:#0b57d0;margin:1px 2px;font-size:12px}
.dup{background:#fdecea}
</style>
<h1>시험 앱 기록 <span class="muted" id="t"></span></h1>
<div class="muted">가짜 서버가 받은 것만 보여요(과금 없음). 2초마다 새로 읽어요. 중복 의심 = 같은 몸통이 10초 안에 두 번 온 것.</div>
<div id="root"></div>
<script>
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
const short = (u) => { try { const x = new URL(u); return x.pathname.split('/').pop().slice(0, 40); } catch { return String(u).slice(0, 40); } };
function dupFlags(list) { const seen = new Map(); return list.map((b, i) => { const k = JSON.stringify(b.body ?? b); const at = b.at || 0; const prev = seen.get(k); seen.set(k, at || i); return prev !== undefined && (!at || at - prev < 10000); }); }
function mmTable(list) {
  if (!list.length) return '<div class="muted">아직 없음</div>';
  const d = dupFlags(list.map((b) => ({ body: b })));
  return '<table><tr><th>#</th><th>모델</th><th>해상도</th><th>길이</th><th>비율</th><th>소리</th><th>보낸 프롬프트</th><th>첨부(종류 · 역할)</th></tr>' + list.map((b, i) => {
    const text = (b.content || []).find((c) => c.type === 'text')?.text || '';
    const media = (b.content || []).filter((c) => c.type !== 'text');
    const cnt = { image_url: 0, video_url: 0, audio_url: 0 }; media.forEach((c) => cnt[c.type]++);
    return '<tr class="' + (d[i] ? 'dup' : '') + '"><td>' + (i + 1) + (d[i] ? ' <span class="bad">중복 의심</span>' : '') + '</td><td>' + esc(b.model) + '</td><td>' + esc(b.resolution) + '</td><td>' + esc(b.duration) + '초</td><td>' + esc(b.ratio) + '</td><td>' + (b.generate_audio === false ? '끔' : '켬') + '</td><td class="p">' + esc(text) + '</td><td>' +
      (media.length ? '이미지 ' + cnt.image_url + ' · 영상 ' + cnt.video_url + ' · 오디오 ' + cnt.audio_url + ' (모두 ' + media.length + ')<br>' + media.map((c) => '<span class="pill">' + esc(c.type.replace('_url', '')) + (c.role ? ' · ' + esc(c.role) : '') + ' · ' + esc(short(c[c.type]?.url)) + '</span>').join('') : '<span class="muted">없음</span>') + '</td></tr>';
  }).join('') + '</table>';
}
function bpTable(list) {
  if (!list.length) return '<div class="muted">아직 없음</div>';
  const d = dupFlags(list.map((b) => ({ body: b })));
  return '<table><tr><th>#</th><th>모델</th><th>해상도</th><th>길이</th><th>비율</th><th>프롬프트</th><th>첨부</th></tr>' + list.map((b, i) => {
    const text = (b.content || []).find((c) => c.type === 'text')?.text || '';
    const media = (b.content || []).filter((c) => c.type !== 'text');
    return '<tr class="' + (d[i] ? 'dup' : '') + '"><td>' + (i + 1) + (d[i] ? ' <span class="bad">중복 의심</span>' : '') + '</td><td>' + esc(b.model) + '</td><td>' + esc(b.resolution ?? '') + '</td><td>' + esc(b.duration ?? '') + '</td><td>' + esc(b.ratio ?? '') + '</td><td class="p">' + esc(text) + '</td><td>' + media.length + '개</td></tr>';
  }).join('') + '</table>';
}
function sheetTable(rows, posts) {
  if (!rows.length) return '<div class="muted">아직 없음' + (posts ? ' (보낸 횟수 ' + posts + ')' : '') + '</div>';
  return '<div class="muted">시트에 남은 줄 ' + rows.length + ' · 앱이 보낸 횟수 ' + posts + ' (시트가 task_id 로 겹침을 걸러 한 줄만 남겨요)</div><table><tr><th>제공처</th><th>모델</th><th>해상도</th><th>비율</th><th>나온 초</th><th>넣은 영상 초</th><th>넣은 사진 수</th><th>팀</th><th>프로젝트</th><th>task_id</th><th>시각</th></tr>' + rows.map((r) =>
    '<tr><td>' + esc(r.provider) + '</td><td>' + esc(r.model) + '</td><td>' + esc(r.resolution) + '</td><td>' + esc(r.ratio) + '</td><td>' + esc(r.output_video_sec) + '</td><td>' + esc(r.input_video_sec) + '</td><td>' + esc(r.input_image_count ?? '—') + '</td><td>' + esc(r.team) + '</td><td>' + esc(r.project) + '</td><td>' + esc(r.task_id) + '</td><td>' + esc(new Date(Number(r.timestamp)).toLocaleString()) + '</td></tr>').join('') + '</table>';
}
async function tick() {
  let d; try { d = await (await fetch('/data')).json(); } catch { return; }
  document.getElementById('t').textContent = '· ' + new Date().toLocaleTimeString();
  document.getElementById('root').innerHTML = d.map((s) => '<h2>' + esc(s.name) + ' ' + (s.up ? '<span class="ok">켜짐</span>' : '<span class="muted">꺼짐</span>') + '</h2>' + (!s.up ? '' :
    '<h3>MiniMax 만들기 요청 ' + s.mm.length + '건' + (s.cancels.length ? ' · 취소 ' + s.cancels.length + '건' : '') + '</h3>' + mmTable(s.mm) +
    '<h3>BytePlus(시댄스) 만들기 요청 ' + s.bp.length + '건</h3>' + bpTable(s.bp) +
    '<h3>HappyWan 만들기 요청 ' + s.hw.length + '건</h3>' + (s.hw.length ? '<div class="muted">' + s.hw.length + '건</div>' : '<div class="muted">아직 없음</div>') +
    (s.name.startsWith('회사') ? '<h3>시트 · usage_sec 탭(HappyWan · MiniMax — 초 단위)</h3>' + sheetTable(s.sheet, s.sheetPosts) : '<h3>시트</h3><div class="muted">개인판은 시트에 보내지 않아요</div>'))).join('');
}
tick(); setInterval(tick, 2000);
</script>`;

http.createServer(async (req, res) => {
  if (req.url === '/data') { res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(await data())); return; }
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(PAGE);
}).listen(PORT, '127.0.0.1', () => console.log(`기록 창: http://127.0.0.1:${PORT}`));
