// 슬롯마다 포트 — 0번은 사람이 만져 보는 시험 앱(play.mjs) 몫, 시험은 1번부터.
// 24000 번대인 까닭(12/25): 이 PC 의 윈도우 동적 포트가 1024~15000 이라 Hyper-V(winnat)가 그 안의 덩어리를 멋대로 예약한다 — 4000 번대가 통째로 막혀
// (listen EACCES) 시험 앱이 하나도 안 떴다. 동적 범위(1024~15000 · 49152~) 밖이면 예약되지 않는다. 보기: netsh interface ipv4 show excludedportrange protocol=tcp
export const portsOf = (s) => (s === 0
  ? { fake: 3946, gw: 3947, app: 3958, hook: 3959, cdp: 9612 }
  : { fake: 24000 + 20 * s, gw: 24001 + 20 * s, app: 24002 + 20 * s, hook: 24003 + 20 * s, cdp: 24400 + s });
const s = Number(process.env.HARNESS_SLOT || 0), p = portsOf(s), at = (n) => `http://127.0.0.1:${n}`;
export default { SLOT: s, API: at(p.app), FAKE: at(p.fake), GW: at(p.gw), HOOK: at(p.hook), CDP: p.cdp, APP_HOST: `:${p.app}/` };
