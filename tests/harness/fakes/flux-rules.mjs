// 가짜 FLUX 의 요청 검사(26.12.25~) — BFL 문서 · OpenAPI(docs.bfl.ai, 12/25 읽음)의 규칙을 옮긴 것. 앱 코드(src/lib/flux.ts)를 보고 쓰지 않는다 — 같은 착각을 같이 하지 않게.
// 가짜 서버(fakes/flux-fake.mjs)와 요청 모양 시험(flux/payload-check.ts)이 같이 쓴다. 어기면 422 몸통의 detail([{ type, loc, msg }]), 맞으면 null.
// 진짜 BFL 로 확인한 규칙이 아니다 — 문서대로다(HANDOFF §5-14 미확인).
export const FLX_RATIOS = ['auto', '21:9', '2:1', '16:9', '4:3', '1:1', '3:4', '9:16', '9:21'];
export const FLX_RES = ['hd', 'fhd', 'qhd', 'uhd'];
const KEYS = new Set(['prompt', 'mode', 'start_frame', 'references', 'aspect_ratio', 'duration', 'resolution', 'version', 'safety_tolerance', 'user', 'webhook_url', 'webhook_secret']);
const REF_KEYS = new Set(['type', 'url', 'base64']);
const isUrlOrB64 = (v) => typeof v === 'string' && (/^https?:\/\/[^\s]+$/.test(v) || /^data:/.test(v) || (/^[A-Za-z0-9+/=]{40,}$/.test(v)));
export function flxInvalid(p) {
  const out = [];
  const bad = (loc, msg, type = 'value_error') => out.push({ type, loc: ['body', ...loc], msg });
  if (!p || typeof p !== 'object' || Array.isArray(p)) return [{ type: 'model_attributes_type', loc: ['body'], msg: 'Input should be a valid dictionary' }];
  for (const k of Object.keys(p)) if (!KEYS.has(k)) bad([k], 'Extra inputs are not permitted', 'extra_forbidden');
  if (typeof p.prompt !== 'string') bad(['prompt'], 'Field required', 'missing');
  if (p.mode !== undefined && !['fast', 'quality'].includes(p.mode)) bad(['mode'], "Input should be 'fast' or 'quality'", 'literal_error');
  if (p.resolution !== undefined && !FLX_RES.includes(p.resolution)) bad(['resolution'], "Input should be 'hd', 'fhd', 'qhd' or 'uhd'", 'literal_error');
  if (p.aspect_ratio !== undefined && !FLX_RATIOS.includes(p.aspect_ratio)) bad(['aspect_ratio'], `aspect_ratio ${p.aspect_ratio} is not supported`, 'literal_error');
  if (p.duration !== undefined && p.duration !== 'auto') {
    if (!Number.isInteger(p.duration)) bad(['duration'], 'Input should be a valid integer', 'int_type');
    else if (p.duration < 5) bad(['duration'], 'Input should be greater than or equal to 5', 'greater_than_equal');
    else if (p.duration > 20) bad(['duration'], 'Input should be less than or equal to 20', 'less_than_equal');
  }
  if (p.version !== undefined && p.version !== 'latest') bad(['version'], "Input should be 'latest'", 'literal_error');
  if (p.safety_tolerance !== undefined && (!Number.isInteger(p.safety_tolerance) || p.safety_tolerance < 0 || p.safety_tolerance > 4)) bad(['safety_tolerance'], 'Input should be 0 to 4', 'less_than_equal');
  const start = p.start_frame !== undefined && p.start_frame !== null, refs = p.references !== undefined && p.references !== null;
  if (start && !isUrlOrB64(p.start_frame)) bad(['start_frame'], 'start_frame must be an http(s) URL or base64');
  if (start && refs) bad([], 'start_frame cannot be sent together with references');
  if (refs) {
    if (!Array.isArray(p.references)) bad(['references'], 'Input should be a valid list', 'list_type');
    else {
      if (p.references.length < 1) bad(['references'], 'List should have at least 1 item', 'too_short');
      if (p.references.length > 8) bad(['references'], `List should have at most 8 items after validation, not ${p.references.length}`, 'too_long');
      p.references.forEach((r, i) => {
        if (!r || typeof r !== 'object') return bad(['references', i], 'Input should be a valid dictionary', 'model_attributes_type');
        for (const k of Object.keys(r)) if (!REF_KEYS.has(k)) bad(['references', i, k], 'Extra inputs are not permitted', 'extra_forbidden');
        if (!['image', 'video', 'audio'].includes(r.type)) bad(['references', i, 'type'], "Input should be 'image', 'video' or 'audio'", 'literal_error');
        const u = r.url !== undefined && r.url !== null, b = r.base64 !== undefined && r.base64 !== null;
        if (u === b) bad(['references', i], 'set exactly one of url or base64');
        else if (u && !/^https?:\/\/[^\s]+$/.test(String(r.url))) bad(['references', i, 'url'], 'url must be a public http(s) URL');
      });
    }
  }
  return out.length ? out : null;
}
