// 개인판의 '내 키' 화면(26.10.2005~) — 설정 패널 카드 · 위쪽 안내 띠 · 키 넣는 창.
// 값은 서버로만 간다(확인한 뒤 PC 에 암호화 저장). 화면은 저장된 값을 다시 받지 않는다 — 끝 네 글자만 보인다.
import { useEffect, useState } from 'react';
import { KL_PERSONAL_OPEN } from '../lib/kling';
import { KeyRound, Check, ChevronDown, X } from 'lucide-react';
import { usePersonalKeyStatus, refreshPersonalKeyStatus, openPersonalKeys, onOpenPersonalKeys, savePersonalRoute, type PersonalKeyStatus } from '../lib/personal-keys';

type ItemResult = { saved: boolean; ok: boolean; message: string };
type Which = 'byteplus' | 'gemini' | 'r2' | 'happywan' | 'atlas' | 'minimax' | 'kling' | 'bfl' | 'meta';
type Route = 'direct' | 'atlas';

// 생성할 키가 없나 — 보내는 길마다 다르다(26.12.9~). 원천 길은 BytePlus · HappyWan · MiniMax(26.12.12~) · FLUX · Meta(26.12.25~) 중 하나, Atlas 길은 Atlas 키.
// Kling 은 출시 예정(KL_PERSONAL_OPEN=false)인 동안 키가 있어도 만들 수 없다 — '키 있음' 으로 세면 Kling 키만 넣은 사람에게 배너가 사라진다(12/17).
const klCounts = (s: PersonalKeyStatus) => KL_PERSONAL_OPEN && !!s.kling?.set;
const KL_HINT = KL_PERSONAL_OPEN ? ' · Kling' : '';
const keyMissing = (s: PersonalKeyStatus | null): boolean => !!s && !s.pending
  && (s.route === 'atlas' ? !s.atlas?.set : !s.byteplus.set && !s.happywan?.set && !s.minimax?.set && !s.bfl?.set && !s.meta?.set && !klCounts(s));

/** 보내는 길 고르기(26.12.9~) — 원천 API / Atlas Cloud. 누르는 즉시 서버 '내 키' 파일에 저장된다(껐다 켜도 그대로). */
function RouteToggle({ route, onError }: { route: Route; onError?: (m: string) => void }) {
  const [busy, setBusy] = useState(false);
  const [want, setWant] = useState<Route | null>(null);   // 저장하는 동안 누른 쪽을 먼저 보여 준다
  const shown = want ?? route;
  const pick = async (r: Route) => {
    if (busy || r === route) return;
    setBusy(true); setWant(r);
    const err = await savePersonalRoute(r);
    setBusy(false); setWant(null);
    if (err) onError?.(err);
  };
  return (
    <div className="grid grid-cols-2 gap-1 p-1 rounded-lg bg-black/[0.05] dark:bg-white/[0.07]" role="radiogroup" aria-label="보내는 길" data-route-toggle>
      {(['direct', 'atlas'] as const).map(r => (
        <button key={r} type="button" role="radio" aria-checked={shown === r} disabled={busy} onClick={() => void pick(r)} data-route={r}
          className={`text-[12px] py-1.5 rounded-md transition-[transform,background-color,color] duration-150 ease-out active:scale-[0.97] disabled:cursor-wait ${shown === r
            ? 'bg-white dark:bg-[#3a3a3c] shadow-[0_1px_3px_rgba(0,0,0,0.12)] font-semibold text-[#1d1d1f] dark:text-white'
            : 'text-black/55 dark:text-white/55 hover:text-black/80 dark:hover:text-white/80'}`}>
          {r === 'direct' ? '원천 API' : 'Atlas Cloud'}
        </button>
      ))}
    </div>
  );
}
const routeHint = (r: Route) => r === 'atlas'
  ? 'Atlas Cloud 키 하나로 시댄스 · HappyWan · MiniMax · Muse Video 2 · MAGI-2 를 보내요. 회사마다 따로 넣은 본인 키는 쓰지 않아요(옴니 · Kling · FLUX 는 원천 API 에서만).'
  : '본인 BytePlus · 알리바바 · MiniMax · Kling · FLUX · Meta · Google 키로 각 회사에 바로 보내요. Atlas Cloud 키는 쓰지 않아요(MAGI-2 는 Atlas Cloud 에서만).';

const card = 'bg-white dark:bg-[#1c1c1e] p-4 rounded-[12px] shadow-[0_3px_15px_rgba(0,0,0,0.03)] space-y-2';
const input = 'w-full px-3 py-2 text-[13px] rounded-lg border border-gray-200 dark:border-white/15 bg-white dark:bg-[#2c2c2e] text-gray-900 dark:text-white placeholder:text-gray-400 focus:outline-none focus:ring-2 focus:ring-[#0071e3]/40 font-mono';

/** 설정 패널 맨 위 — 회사판의 '프로젝트 코드' 자리. */
export function PersonalKeysCard() {
  const s = usePersonalKeyStatus();
  // 생성 키가 없을 때만 — 원천 길은 BytePlus(시댄스)나 HappyWan(알리바바) 하나(26.12.801~), Atlas 길은 Atlas 키(26.12.9~)
  const missing = keyMissing(s);
  const route: Route = s?.route === 'atlas' ? 'atlas' : 'direct';
  const [routeErr, setRouteErr] = useState('');
  return (
    <div className={`${card} ${missing ? 'ring-2 ring-amber-400' : ''}`} data-personal-keys-card>
      <div className="flex items-center justify-between">
        <label className="block text-[12px] font-semibold text-black/80 dark:text-white/85 tracking-[-0.12px]">내 키</label>
        <button onClick={openPersonalKeys} className="text-[11px] text-[#0071e3] dark:text-[#4da3ff] px-2 py-1 rounded-md hover:bg-[#0071e3]/10 active:scale-95 transition-all">
          {missing ? '키 넣기' : '관리'}
        </button>
      </div>
      {!s || s.pending ? (
        <p className="text-[12px] text-gray-500">저장된 키를 불러오는 중…</p>
      ) : (
        <>
          {/* 앞 카드는 스위치만(12/17 사용자 "대문에 내용이 너무 많고 너무 김") — 길 설명 · 키마다 저장 상태 · 없을 때 안내는 '키 넣기' 창에 있다.
              키가 없으면 테두리(amber)와 버튼 글('키 넣기') · 화면 위 띠(PersonalKeyBanner)가 알린다. */}
          <RouteToggle route={route} onError={setRouteErr} />
          {routeErr && <p className="text-[11px] text-red-600">{routeErr}</p>}
        </>
      )}
    </div>
  );
}

/** 화면 위쪽 띠 — 키가 없을 때 · 켤 때 키를 지웠을 때. */
export function PersonalKeyBanner() {
  const s = usePersonalKeyStatus();
  const [hideRefused, setHideRefused] = useState(false);
  if (!s || s.pending) return null;
  if (s.refused && !hideRefused) {
    return (
      <div className="fixed top-4 left-1/2 -translate-x-1/2 z-[85] w-[min(92%,34rem)] flex items-start gap-2.5 bg-red-50 border border-red-300 text-red-900 rounded-xl shadow-lg px-3.5 py-2.5">
        <span className="text-[13px] leading-snug flex-1 whitespace-pre-line">{s.refused}</span>
        <button onClick={openPersonalKeys} className="shrink-0 text-[12px] font-semibold text-red-700 hover:underline">키 넣기</button>
        <button onClick={() => setHideRefused(true)} className="shrink-0 text-red-400 hover:text-red-700 text-sm font-bold leading-none mt-0.5">✕</button>
      </div>
    );
  }
  if (!keyMissing(s)) return null;
  const atlas = s.route === 'atlas';
  return (
    <div className="fixed top-4 left-1/2 -translate-x-1/2 z-[85] w-[min(92%,32rem)] flex items-center gap-2.5 bg-amber-50 border border-amber-300 text-amber-900 rounded-xl shadow-lg px-3.5 py-2.5" data-personal-key-banner>
      <KeyRound size={16} className="shrink-0 text-amber-600" />
      <span className="text-[13px] leading-snug flex-1">{atlas
        ? <>보내는 길이 Atlas Cloud 예요. 생성하려면 <b>본인 Atlas Cloud 키</b>를 넣어 주세요.</>
        : <>개인판이에요. 생성하려면 <b>본인 BytePlus 키</b>(또는 HappyWan · MiniMax · FLUX · Meta{KL_HINT} 키)를 넣어 주세요.</>}</span>
      <button onClick={openPersonalKeys} className="shrink-0 text-[12px] font-semibold px-2.5 py-1 rounded-lg bg-amber-500 text-white hover:bg-amber-600 active:scale-95 transition-all">키 넣기</button>
    </div>
  );
}

function Result({ r }: { r?: ItemResult }) {
  if (!r) return null;
  return <p className={`text-[11px] whitespace-pre-line ${r.ok ? 'text-emerald-600' : 'text-red-600'}`}>{r.message}</p>;
}

/** 키 넣는 창 — 앱에 하나(App.tsx). openPersonalKeys() 로 연다. */
export function PersonalKeysDialog() {
  const [open, setOpen] = useState(false);
  const s = usePersonalKeyStatus();
  const [bp, setBp] = useState('');
  const [gm, setGm] = useState('');
  const [r2, setR2] = useState({ endpoint: '', bucket: '', keyId: '', secret: '' });
  const [hw, setHw] = useState({ key: '', base: '' });
  const [mm, setMm] = useState('');
  const [kl, setKl] = useState('');
  const [fl, setFl] = useState('');
  const [mt, setMt] = useState('');
  const [at, setAt] = useState('');
  const [guide, setGuide] = useState(false);
  const [routeErr, setRouteErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [results, setResults] = useState<Partial<Record<Which | 'route' | '_', ItemResult>>>({});

  useEffect(() => onOpenPersonalKeys(() => { setOpen(true); setResults({}); void refreshPersonalKeyStatus(); }), []);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !busy) setOpen(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, busy]);
  if (!open) return null;

  const post = async (body: unknown) => {
    setBusy(true);
    try {
      const r = await fetch('/api/personal/keys', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const j = await r.json().catch(() => ({}));
      const res = (j && j.results) || {};
      setResults(r.ok ? res : { _: { saved: false, ok: false, message: j?.error || `저장하지 못했어요 (HTTP ${r.status}).` } });
      if (res.byteplus?.saved) setBp('');
      if (res.gemini?.saved) setGm('');
      if (res.r2?.saved) setR2({ endpoint: '', bucket: '', keyId: '', secret: '' });
      if (res.happywan?.saved) setHw({ key: '', base: '' });
      if (res.minimax?.saved) setMm('');
      if (res.kling?.saved) setKl('');
      if (res.bfl?.saved) setFl('');
      if (res.meta?.saved) setMt('');
      if (res.atlas?.saved) setAt('');
    } catch {
      setResults({ _: { saved: false, ok: false, message: '앱 서버에 닿지 않았어요. 잠시 뒤 다시 해 주세요.' } });
    } finally {
      setBusy(false);
      void refreshPersonalKeyStatus();
    }
  };

  // 보내는 길(26.12.9~) — 창에는 그 길에서 쓰는 키 칸만 보인다(사용자: "선택한 키만 쓰여야"). 다른 길의 저장된 키는 지우지 않고 쉬게 둔다(길을 바꾸면 다시 쓴다).
  const route: Route = s?.route === 'atlas' ? 'atlas' : 'direct';
  const save = () => {
    const body: Record<string, unknown> = {};
    // 보이는 칸만 저장한다 — 길을 바꾸기 전에 다른 길 칸에 쳐 둔 글이 안 보이는 채로 저장되지 않게.
    if (route === 'direct' && bp.trim()) body.byteplus = bp.trim();
    if (route === 'direct' && gm.trim()) body.gemini = gm.trim();
    if ((Object.values(r2) as string[]).some(v => v.trim())) body.r2 = { endpoint: r2.endpoint.trim(), bucket: r2.bucket.trim(), keyId: r2.keyId.trim(), secret: r2.secret.trim() };
    if (route === 'direct' && (hw.key.trim() || hw.base.trim())) body.happywan = { key: hw.key.trim(), base: hw.base.trim() };
    if (route === 'direct' && mm.trim()) body.minimax = mm.trim();
    if (route === 'direct' && kl.trim()) body.kling = kl.trim();
    if (route === 'direct' && fl.trim()) body.bfl = fl.trim();
    if (route === 'direct' && mt.trim()) body.meta = mt.trim();
    if (route === 'atlas' && at.trim()) body.atlas = at.trim();
    if (!Object.keys(body).length) { setResults({ _: { saved: false, ok: false, message: '새로 넣은 키가 없어요.' } }); return; }
    void post(body);
  };
  const clear = (w: Which) => { void post({ clear: [w] }); };

  const savedLine = (on: boolean, text: string, w: Which) => on ? (
    <div className="flex items-center justify-between text-[11px] text-emerald-700 dark:text-emerald-300">
      <span className="inline-flex items-center gap-1"><Check size={11} />저장됨{text}</span>
      <button onClick={() => clear(w)} disabled={busy} className="text-gray-400 hover:text-red-500 disabled:opacity-40">지우기</button>
    </div>
  ) : null;

  return (
    <div className="fixed inset-0 z-[120] bg-black/40 flex items-center justify-center p-4" onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) setOpen(false); }}>
      <div className="w-[min(100%,34rem)] max-h-[88vh] overflow-y-auto bg-[#f5f5f7] dark:bg-[#111113] rounded-2xl shadow-2xl p-5 space-y-4" data-personal-keys-dialog>
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-[17px] font-semibold text-[#1d1d1f] dark:text-white flex items-center gap-2"><KeyRound size={17} />내 키</h2>
            <p className="text-[12px] text-black/55 dark:text-white/55 mt-1 leading-relaxed">
              개인판은 본인 키로 생성해요. 요금은 각 서비스의 본인 계정으로 청구되고, 키는 이 PC 에만
              {s?.storage === 'encrypted' ? ' Windows 계정으로 암호화해' : s?.storage === 'dev-plain' ? ' (개발 실행 — 평문 파일로)' : ''} 저장돼요.
            </p>
          </div>
          <button onClick={() => !busy && setOpen(false)} className="shrink-0 text-gray-400 hover:text-gray-700 dark:hover:text-white"><X size={18} /></button>
        </div>

        <div className={card} data-route-card>
          <label className="block text-[12px] font-semibold text-black/80 dark:text-white/85">보내는 길</label>
          <RouteToggle route={route} onError={setRouteErr} />
          <p className="text-[11px] text-black/45 dark:text-white/45 leading-relaxed">{routeHint(route)} 바꿔도 이미 만든 카드는 보낸 길에서 그대로 받아요.</p>
          {routeErr && <p className="text-[11px] text-red-600">{routeErr}</p>}
          {keyMissing(s) && <p className="text-[11px] text-amber-600" data-key-missing>{route === 'atlas' ? '본인 Atlas Cloud 키를 넣어야 생성할 수 있어요.' : `본인 BytePlus(시댄스) · HappyWan(알리바바) · MiniMax · FLUX · Meta${KL_HINT} 키 중 하나를 넣어야 생성할 수 있어요.`}</p>}
          {/* 다른 길의 저장된 키 — 지우지 않고 쉬게 둔다. 이 길에서는 그 키로 아무것도 보내지 않는다(서버도 막는다). */}
          {(() => {
            const resting = route === 'atlas'
              ? [s?.byteplus.set && `BytePlus ••••${s.byteplus.tail}`, s?.happywan?.set && `HappyWan ••••${s.happywan.tail}`, s?.minimax?.set && `MiniMax ••••${s.minimax.tail}`, s?.kling?.set && `Kling ••••${s.kling.tail}`, s?.bfl?.set && `FLUX ••••${s.bfl.tail}`, s?.meta?.set && `Meta ••••${s.meta.tail}`, s?.gemini.set && `Gemini ••••${s.gemini.tail}`].filter(Boolean)
              : [s?.atlas?.set && `Atlas Cloud ••••${s.atlas.tail}`].filter(Boolean);
            return resting.length ? <p className="text-[11px] text-black/40 dark:text-white/40" data-resting-keys>쉬는 키(이 길에서는 안 써요): {resting.join(' · ')}</p> : null;
          })()}
        </div>

        {route === 'atlas' && (
        <div className={card} data-atlas-card>
          <label className="block text-[12px] font-semibold text-black/80 dark:text-white/85">Atlas Cloud <span className="text-black/40 dark:text-white/40 font-normal">시댄스 · HappyWan · MiniMax · Muse Video 2 · MAGI-2</span></label>
          {savedLine(!!s?.atlas?.set, ` ••••${s?.atlas?.tail || ''}`, 'atlas')}
          <input type="password" autoComplete="off" spellCheck={false} value={at} onChange={(e) => setAt(e.target.value)} placeholder={s?.atlas?.set ? '바꾸려면 새 키를 넣으세요' : 'Atlas Cloud API Key (apikey-…)'} className={input} data-key-input="atlas" />
          <p className="text-[11px] text-black/45 dark:text-white/45">atlascloud.ai › Console › API Keys 에서 만들어요(관리 키 mgmt-… 말고 apikey-…). 선불 잔액에서 빠져요. 레퍼런스를 보내려면 아래 R2 도 필요해요.</p>
          <Result r={results.atlas} />
        </div>
        )}

        {route === 'direct' && (
        <div className={card}>
          <label className="block text-[12px] font-semibold text-black/80 dark:text-white/85">BytePlus (시댄스) <span className="text-black/40 dark:text-white/40 font-normal">시댄스 모델용</span></label>
          {savedLine(!!s?.byteplus.set, ` ••••${s?.byteplus.tail || ''}`, 'byteplus')}
          <input type="password" autoComplete="off" spellCheck={false} value={bp} onChange={(e) => setBp(e.target.value)} placeholder={s?.byteplus.set ? '바꾸려면 새 키를 넣으세요' : 'BytePlus ModelArk API Key'} className={input} data-key-input="byteplus" />
          <p className="text-[11px] text-black/45 dark:text-white/45">BytePlus 콘솔 › ModelArk › API Key 에서 만들어요. Seedance 모델을 먼저 켜 두세요(Activate). 회사 팀 키는 넣을 수 없어요.</p>
          <Result r={results.byteplus} />
        </div>
        )}

        <div className={card}>
          <label className="block text-[12px] font-semibold text-black/80 dark:text-white/85">Cloudflare R2 <span className="text-black/40 dark:text-white/40 font-normal">선택 · 레퍼런스용</span></label>
          {savedLine(!!s?.r2.set, ` · ${s?.r2.bucket || ''} (${s?.r2.host || ''})`, 'r2')}
          <p className="text-[11px] text-black/45 dark:text-white/45">이미지 · 영상 · 오디오 레퍼런스를 각 생성 회사(BytePlus · 알리바바 · MiniMax · FLUX · Meta · Atlas Cloud 등)가 가져갈 수 있게 잠깐 올려 두는 곳이에요. 없으면 텍스트 → 영상만 돼요.</p>
          <input autoComplete="off" spellCheck={false} value={r2.endpoint} onChange={(e) => setR2({ ...r2, endpoint: e.target.value })} placeholder="엔드포인트 (https://〈계정 ID〉.r2.cloudflarestorage.com)" className={input} data-key-input="r2-endpoint" />
          <input autoComplete="off" spellCheck={false} value={r2.bucket} onChange={(e) => setR2({ ...r2, bucket: e.target.value })} placeholder="버킷 이름" className={input} data-key-input="r2-bucket" />
          <input autoComplete="off" spellCheck={false} value={r2.keyId} onChange={(e) => setR2({ ...r2, keyId: e.target.value })} placeholder="액세스 키 ID" className={input} data-key-input="r2-keyid" />
          <input type="password" autoComplete="off" spellCheck={false} value={r2.secret} onChange={(e) => setR2({ ...r2, secret: e.target.value })} placeholder="비밀 액세스 키" className={input} data-key-input="r2-secret" />
          <button onClick={() => setGuide(!guide)} className="flex items-center gap-1 text-[11px] text-[#0071e3] dark:text-[#4da3ff]">
            <ChevronDown size={12} className={`transition-transform ${guide ? 'rotate-180' : ''}`} />R2 만드는 법
          </button>
          {guide && (
            <ol className="list-decimal pl-5 space-y-1 text-[11px] text-black/60 dark:text-white/60 leading-relaxed">
              <li>Cloudflare 에 가입하고 대시보드에서 <b>R2 Object Storage</b> 를 켜요. 결제 수단 등록이 필요하지만, 이 앱 사용량은 무료 구간(저장 10GB · 내려받기 무료) 안이에요.</li>
              <li><b>버킷 만들기</b> → 그 버킷의 설정 › 객체 수명 주기 규칙에 <b>'1일 뒤 삭제'</b> 를 추가해요. 앱도 생성이 끝나면 지우지만, 남는 것을 치워 줘요.</li>
              <li>R2 › <b>API 토큰 관리</b> › 토큰 만들기 — 권한은 <b>객체 읽기 및 쓰기</b>, 범위는 <b>그 버킷만</b>.</li>
              <li>만든 뒤 나오는 <b>액세스 키 ID · 비밀 액세스 키 · S3 엔드포인트</b>와 버킷 이름을 위 네 칸에 붙여 넣고 아래 '확인하고 저장' 을 눌러요. 앱이 작은 파일을 올렸다 지워 보며 확인해요.</li>
            </ol>
          )}
          <Result r={results.r2} />
        </div>

        {route === 'direct' && (<>
        <div className={card}>
          <label className="block text-[12px] font-semibold text-black/80 dark:text-white/85">HappyWan (알리바바) <span className="text-black/40 dark:text-white/40 font-normal">선택 · HappyWan 모델용</span></label>
          {savedLine(!!s?.happywan?.set, ` ••••${s?.happywan?.tail || ''} (${s?.happywan?.host || ''})`, 'happywan')}
          <input type="password" autoComplete="off" spellCheck={false} value={hw.key} onChange={(e) => setHw({ ...hw, key: e.target.value })} placeholder={s?.happywan?.set ? '바꾸려면 새 키를 넣으세요' : 'Model Studio API Key (sk-…)'} className={input} data-key-input="happywan-key" />
          <input autoComplete="off" spellCheck={false} value={hw.base} onChange={(e) => setHw({ ...hw, base: e.target.value })} placeholder="워크스페이스 주소 (https://ws-….ap-southeast-1.maas.aliyuncs.com)" className={input} data-key-input="happywan-base" />
          <p className="text-[11px] text-black/45 dark:text-white/45">알리바바 클라우드(국제) Model Studio › API Key 에서 키를 만들고, 같은 화면의 워크스페이스 주소(Base URL)도 같이 넣어요. 둘이 같은 워크스페이스여야 해요. 레퍼런스를 보내려면 위 R2 도 필요해요.</p>
          <Result r={results.happywan} />
        </div>

        <div className={card} data-minimax-card>
          <label className="block text-[12px] font-semibold text-black/80 dark:text-white/85">MiniMax <span className="text-black/40 dark:text-white/40 font-normal">선택 · MiniMax H3 모델용</span></label>
          {savedLine(!!s?.minimax?.set, ` ••••${s?.minimax?.tail || ''}`, 'minimax')}
          <input type="password" autoComplete="off" spellCheck={false} value={mm} onChange={(e) => setMm(e.target.value)} placeholder={s?.minimax?.set ? '바꾸려면 새 키를 넣으세요' : 'MiniMax API Key'} className={input} data-key-input="minimax" />
          <p className="text-[11px] text-black/45 dark:text-white/45">platform.minimax.io › API Keys 에서 만들어요(쓴 만큼 내는 키 · GroupId 는 필요 없어요). 레퍼런스를 보내려면 위 R2 도 필요해요.</p>
          <Result r={results.minimax} />
        </div>

        <div className={card} data-kling-card>
          <label className="block text-[12px] font-semibold text-black/80 dark:text-white/85">Kling <span className="text-black/40 dark:text-white/40 font-normal">선택 · Kling 3.0 · 3.0 Omni 모델용{KL_PERSONAL_OPEN ? '' : ' · 출시 예정(키를 넣어 두어도 아직 생성은 안 돼요)'}</span></label>
          {savedLine(!!s?.kling?.set, ` ••••${s?.kling?.tail || ''}`, 'kling')}
          <input type="password" autoComplete="off" spellCheck={false} value={kl} onChange={(e) => setKl(e.target.value)} placeholder={s?.kling?.set ? '바꾸려면 새 키를 넣으세요' : 'Kling API Key'} className={input} data-key-input="kling" />
          <p className="text-[11px] text-black/45 dark:text-white/45">Kling 개발자 콘솔(싱가포르) › API Key 에서 만든 새 키 하나예요 — 옛 Access Key · Secret Key 짝은 안 돼요. 리소스 팩이 있어야 생성돼요. Atlas Cloud 길에는 Kling 이 없어요. 레퍼런스를 보내려면 위 R2 도 필요해요.</p>
          <Result r={results.kling} />
        </div>

        <div className={card} data-bfl-card>
          <label className="block text-[12px] font-semibold text-black/80 dark:text-white/85">FLUX (Black Forest Labs) <span className="text-black/40 dark:text-white/40 font-normal">선택 · FLUX 3.1 Video 모델용</span></label>
          {savedLine(!!s?.bfl?.set, ` ••••${s?.bfl?.tail || ''}`, 'bfl')}
          <input type="password" autoComplete="off" spellCheck={false} value={fl} onChange={(e) => setFl(e.target.value)} placeholder={s?.bfl?.set ? '바꾸려면 새 키를 넣으세요' : 'BFL API Key'} className={input} data-key-input="bfl" />
          <p className="text-[11px] text-black/45 dark:text-white/45">dashboard.bfl.ai › API Keys 에서 만들어요. 미리 충전한 크레딧에서 빠져요. Atlas Cloud 길에는 FLUX 가 없어요. 레퍼런스를 보내려면 위 R2 도 필요해요.</p>
          <Result r={results.bfl} />
        </div>

        <div className={card} data-meta-card>
          <label className="block text-[12px] font-semibold text-black/80 dark:text-white/85">Meta <span className="text-black/40 dark:text-white/40 font-normal">선택 · Muse Video 2 모델용</span></label>
          {savedLine(!!s?.meta?.set, ` ••••${s?.meta?.tail || ''}`, 'meta')}
          <input type="password" autoComplete="off" spellCheck={false} value={mt} onChange={(e) => setMt(e.target.value)} placeholder={s?.meta?.set ? '바꾸려면 새 키를 넣으세요' : 'Meta API Key (LLM_…)'} className={input} data-key-input="meta" />
          <p className="text-[11px] text-black/45 dark:text-white/45">dev.meta.ai › API keys 에서 만들고 결제 수단을 등록해요. Atlas Cloud 길에서는 이 키 대신 Atlas 키로 보내요(이어 만들기만 이 키로). 레퍼런스를 보내려면 위 R2 도 필요해요.</p>
          <Result r={results.meta} />
        </div>

        <div className={card}>
          <label className="block text-[12px] font-semibold text-black/80 dark:text-white/85">Google Gemini <span className="text-black/40 dark:text-white/40 font-normal">선택 · 옴니용</span></label>
          {savedLine(!!s?.gemini.set, ` ••••${s?.gemini.tail || ''}`, 'gemini')}
          <input type="password" autoComplete="off" spellCheck={false} value={gm} onChange={(e) => setGm(e.target.value)} placeholder="Google AI Studio API Key" className={input} data-key-input="gemini" />
          <Result r={results.gemini} />
        </div>
        </>)}

        <Result r={results._} />
        <div className="flex justify-end gap-2">
          <button onClick={() => !busy && setOpen(false)} disabled={busy} className="px-3.5 py-2 text-[13px] rounded-lg text-gray-600 dark:text-white/70 hover:bg-black/5 dark:hover:bg-white/10 disabled:opacity-40">닫기</button>
          <button onClick={save} disabled={busy} className="px-3.5 py-2 text-[13px] rounded-lg bg-[#0071e3] text-white font-semibold hover:bg-[#0062c4] active:scale-95 transition-all disabled:opacity-50" data-key-save>
            {busy ? '확인하는 중…' : '확인하고 저장'}
          </button>
        </div>
      </div>
    </div>
  );
}
