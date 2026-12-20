# gstack 에서 가져온 것(12/20)

출처: https://github.com/garrytan/gstack — 커밋 `5b0a06b3ef9acb793d464f6df17caba79d352f3f`(2026-12-20). MIT(`LICENSE`).
`render-probe-app.ts` 는 gstack 이 hallmark(MIT, `LICENSE-hallmark`)의 측정 규칙을 고쳐 쓴 것이다(gstack NOTICE.md).

사용자 요청: "gstack 에서 우리한테 필요한 부분만 받아서 로컬 검사 파이프라인에 잘 검수할 수 있게" — 로컬 검사 = 이 앱의 시험 하네스.
gstack 의 나머지(리뷰 · 배포 · PR 스킬, 브라우저 데몬, Bun 도구)는 GitHub PR · 웹사이트 흐름이라 가져오지 않았다.

| 파일 | 원래 자리 | 쓰는 곳 |
|---|---|---|
| `render-probe-app.ts` | `lib/design-lint/render-probe-app.ts` | `lib/layout-lint.mjs` 가 JS 로 바꿔 시험 앱 화면에 심는다 → `cases/layout.mjs` |
| `qa/worst-case-values.md` | `qa/references/worst-case-values.md` | `cases/layout.mjs` 가 채우는 값의 출처(우리 앱에 맞는 것만 골라 씀) |
| `qa/issue-taxonomy.md` | `qa/references/issue-taxonomy.md` | 사람 · 에이전트가 QA 결과를 적을 때의 심각도 · 분류 기준 |

**고치지 않는다** — 우리 쪽 조정은 `lib/layout-lint.mjs` · `cases/layout.mjs` 에서. 새 판으로 바꿀 때는 같은 자리 파일을 통째로 바꾸고
`node tests/harness/verify.mjs --only layout` 으로 확인한다(측정 함수 이름 `appInstallScript` · `appProbeScript` · `P.measure` · `P.setup` 이 바뀌면 layout-lint.mjs 를 맞춘다).
