# 시험 하네스

진짜 앱(Electron + 서버 + 화면)을 따로 띄우고, 바깥(BytePlus · 시트 · R2 · NCP)은 가짜로, 게이트웨이는 진짜 코드로 시험한다. 과금 없음.
저장소 밖 임시 폴더(`%TEMP%\fw-harness`)에 데이터를 두고, 실제 앱(3000)과 다른 세션의 앱은 건드리지 않는다. 설치 파일에는 들어가지 않는다.

만든 까닭: 11/24~25 에 예전 코드의 통과를 지금 코드 결과처럼 말했고, 재 보지 않은 원인을 사실처럼 말했다. 그래서 **결과마다 코드 도장**을 붙인다.
참고한 글: claude.dev "How the Claude Code team thinks about verification" · runway.com "Building a software factory".

## 쓰는 법 (저장소 폴더에서)

| 하려는 것 | 명령 |
|---|---|
| 바뀐 것만 확인 (보통) | `node tests/harness/verify.mjs` |
| 무엇을 돌릴지만 보기 | `node tests/harness/verify.mjs --plan` |
| 전부 | `node tests/harness/verify.mjs --all` |
| 하나만 | `node tests/harness/verify.mjs --only frames` |
| 지금 코드에 결과가 다 있나 (배포 전) | `node tests/harness/verify.mjs --gate` |
| 옛 코드와 보내는 내용 비교 | `node tests/harness/compare-send.mjs` |
| 시험이 정말 잡나 (일부러 망가뜨리기) | `node tests/harness/break-check.mjs` |
| 어디서 자주 막히나 | `node tests/harness/lib/friction.mjs` |
| 한꺼번에 많이 보내 보기(재기만) | `node tests/harness/bulk.mjs --videos 60 --rate 120 --cap 20 --task 40` |
| 사람이 직접 만져 보기 | `node tests/harness/play.mjs` (끄기 `--stop`) |

## 지킬 것

1. **결과는 코드 도장과 같이 말한다.** 코드가 바뀌면 그 전 결과는 무효다. 안 돌린 것은 "안 함" 이라고 말한다.
2. **흔들리는 시험을 다시 돌려 넘기지 않는다.** 건너뛰기 · 기다리기 늘리기도 안 된다. 원인을 못 찾으면 빼고 아래 '뺀 시험' 에 이유를 적는다.
3. **세 번 고쳐도 안 되면 멈추고 사람에게 말한다.** `friction.mjs` 가 세 번 넘게 막힌 곳을 짚는다.
4. **원인은 기록을 보고 말한다.** 실패하면 `.results/<도장>-evidence` 의 화면 · 상태 · 바로 앞에 맞은 확인부터 본다.
5. **시험이 앱을 이기려면 시험도 시험한다.** 새 기능을 넣으면 `break-check.mjs` 에 망가뜨릴 곳을 하나 넣는다.
6. **보내는 내용을 바꾸면** `compare-send.mjs` 가 말한다. 일부러 바꾼 것만 `approved.json` 에 이유와 함께.
7. 프로세스는 이 하네스가 켠 것만 끈다(켤 때 적은 번호 + 명령줄의 표). 포트를 모르는 것이 쓰면 다른 슬롯을 쓴다.

## 짜임

- `verify.mjs` 고르고 돌리고 적는다 · `lib/select.mjs` 바뀐 파일 → 위험 · 시험(모르는 파일은 전부) · `lib/checklist.mjs` 났던 사고 중 바뀐 줄에 걸리는 것만 묻는다
- `lib/app.mjs` 시험 앱 켜고 끄기 · `lib/cdp.mjs` 화면에 붙기 · `lib/t.mjs` 확인과 증거 · `lib/stamp.mjs` 코드 도장 · `lib/tree.mjs` 코드 사본
- `fakes/` 가짜 BytePlus · 게이트웨이 · 앱 띄우기 · `cases/` 시험 · `lib/fixtures.mjs` 사진 · 영상 만들기(ffmpeg)
- 새 시험: `cases/이름.mjs` 를 쓰고 `lib/select.mjs` 의 CASES · RULES 에 적는다
- `cases/hide-pause.mjs` 창 접기(12/25~) — 최소화 · 트레이로 숨기면 돌던 영상 · 받는 중이던 영상 · 장면 캡처 중이던 영상이 모두 멈추는지, 펴고 커서를 대면 다시 도는지
- `cases/random.mjs` 무작위 조작(12/25~) — 모델 · 모드 · 레퍼런스 · 순서 · 동시 생성 · 재사용 · 재생성 · 프로젝트 이동 · Enter 연타 · 보낸 직후 딴짓을 섞어 누르고, 나간 요청을 하나하나 대 본다. 프롬프트의 알약마다 그 파일의 이름표를 적어 두어
  태그가 가리키는 주소가 정말 그 파일인지 글만 보고 안다. `HARNESS_SEED`(기본 1) · `HARNESS_ROUNDS`(기본 16) — 씨앗을 바꿔 여러 벌 돌리면 다른 조합이 나온다.
- `cases/layout.mjs` 화면 배치(12/20~) — 최악의 값(긴 이름 · 이모지 · 끊을 곳 없는 주소 · 카드 여러 장 · 두 모델 칸)을 채우고 창 900 · 1400 · 1920 × 밝음/어두움으로
  글자 잘림 · 겹침 · 넘침 · 목록 줄 간격을 잰다. 재는 코드는 gstack design-lint 의 앱 측정(`vendor/gstack`, MIT — 고치지 않고 `lib/layout-lint.mjs` 가 감싼다).
  일부러 말줄임한 자리는 layout.mjs 의 WAIVE 에 이유와 함께. QA 결과를 적을 때의 심각도 · 분류는 `vendor/gstack/qa/issue-taxonomy.md`.
- `atlas/`(개인판 Atlas Cloud 길, 26.12.9~) — `schemas.json` 모델 페이지의 원본 Input 스키마 · `payload-check.ts` 앱이 만드는 요청을 스키마에 대 봄(앱 안 띄움) · `e2e.mjs` 개인판 앱(`fakes/app-personal.cjs`, 슬롯 9)을 가짜 Atlas 에 붙여 끝까지. verify 가 늘 돌린다(`atlas` · `atlas-e2e`). 가짜 Atlas 는 `fakes/byteplus.mjs` 안 — 스키마를 어기면 400.

- `minimax/`(MiniMax H3, 26.12.12~) — `payload-check.ts` 앱이 만드는 요청을 가짜 MiniMax 와 같은 규칙(`fakes/minimax-rules.mjs` — 문서대로)에 대 봄 · 응답 · 오류 · 과금 판정(앱 안 띄움, units `mm-payload`) ·
  `e2e-personal.mjs` 개인판 앱(슬롯 10)을 가짜 MiniMax 에 붙여 끝까지(units `mm-personal`) · `real-smoke.mjs` 진짜 MiniMax 한 편(**돈이 나간다** — `MINIMAX_API_KEY` 가 있을 때만, verify 는 안 부른다).
  회사판은 `cases/minimax.mjs`. 가짜 MiniMax 는 `fakes/byteplus.mjs` 안(`/v2/*` · 결과 `/mmv/` — 주소에 만료 시각, 지나면 403).

- `flux/`(FLUX 3.1 Video, 26.12.25~) — `payload-check.ts` 앱이 만드는 요청을 문서 규칙(`fakes/flux-rules.mjs` — 앱 코드를 안 보고 적음)과 공식 스키마(`openapi-31.json`)에 대 봄 · 응답 · 오류 · 과금 판정(units `fl-payload`) ·
  `cases/flux.mjs` 앱을 띄워 끝까지. 가짜 BFL 은 `fakes/flux-fake.mjs`(결과 `/flv/` — 주소에 만료 시각, 지나면 403). 진짜 BFL 시험은 없다. 개인판은 `minimax/e2e-personal.mjs` 8 절.

- `meta/`(Muse Video 2, 26.12.25~) — `payload-check.ts` 앱이 만드는 요청을 문서 규칙(`fakes/muse-rules.mjs` — 앱 코드를 안 보고 적음)에 대 봄 · 응답 · 오류 · 과금 판정 · 영상 맞춤(ffmpeg 를 정말 돌림, units `mt-payload`) ·
  `cases/meta.mjs` 앱을 띄워 끝까지. 가짜 메타는 `fakes/muse-fake.mjs` — 넣은 영상을 주소로 받아 `ffprobe` 로 재고 규격이 아니면 거절한다 · 결과(`/v1/videos/<번호>/content`)도 키가 있어야 준다. 진짜 메타 시험은 없다. 개인판은 `minimax/e2e-personal.mjs` 9 절.

## 알아낸 것

- **시험 창은 화면에 보인다 — 도는 동안 누르지 말 것.** 사람이 누르거나 치면 시험 상태가 바뀌어 엉뚱한 FAIL 이 난다. 12/25~ 틀린 시험은 끝에 `사람 입력 N건`(때 · 누른 자리, 글자는 안 적음)을 찍는다(`lib/cdp.mjs hands`) — 찍혔으면 먼저 다시 돌려 본다.

- **포트는 24000 번대**(12/25). 이 PC 의 윈도우 동적 포트가 1024~15000 이라 Hyper-V 가 그 안의 포트를 100개씩 예약한다 — 4000 번대가 통째로 막혀 `listen EACCES` 로 시험 앱이 하나도 안 떴다
  (겉으로는 '빈 슬롯이 없음' · 'fetch failed'). 보기: `netsh interface ipv4 show excludedportrange protocol=tcp`.

- 시험용 `npx.cmd` 에 **한글 경로를 적지 말 것** — cmd 가 .cmd 를 OEM 코드 페이지로 읽어 경로가 깨지고 서버가 안 뜬다(12/9). 환경변수(`%REPO%`)로 넘긴다.

- `Promise was collected`: 화면이 새로 고쳐진 게 아니다(그건 `Inspected target navigated`). 기다리던 약속을 아무도 안 붙들면 메모리 정리 때 끊긴다(11/25 실험). `lib/cdp.mjs` 가 붙들어 둔다. 처음 겪은 병렬 실행에서 **왜** 붙든 것이 없어졌는지는 아직 모른다 — 다시 나면 무엇을 기다렸는지 적힌다.
- 앱이 안 뜨던 것: Node 의 `npx.cmd` 가 가끔 실패한다(네 번 중 두 번). 시험에서는 npx 를 거치지 않는다(10번 중 10번 뜸).
- 화소가 같은 사진은 이제 같은 사진이다 — 파일 끝에 글자를 붙여 '다른 사진' 을 만들지 말 것(`paintCorner`).

- 끄기: 앱 본체가 먼저 죽으면 `taskkill /T` 로는 서버가 남았다(11/25). 자손을 먼저 적고 하나씩 끈다 — 본체만 죽이는 상황을 세 번 만들어 확인.
- 망가뜨리기는 **정말 해로운 것**으로. 첫 실행에서 '못 잡음' 2건은 시험이 약한 게 아니라 망가뜨린 자리가 무해했다(바꿔도 결과가 같음). 못 잡았다고 시험부터 고치지 말고 자리부터 볼 것.
- 화면 시계를 빠르게 돌리면(`busy-line`) 저장(마지막 변화 1.5초 뒤)이 계속 밀린다 — 다시 띄우기 전에 `flushPersist`. 실패 때 시각을 찍어 확인했다(11/25).
- 앞 시험에서 **인증한 사진을 다시 쓰면 R2 주소가 안 실린다**(에셋으로 나감) — 'R2 를 안 지움' 같은 확인이 헛통과한다. 실렸는지부터 확인한다(11/25).
- 화면 밖 카드는 앱이 배치를 건너뛴다(`content-visibility`) — 넘침 · 글자를 그대로 재면 **안 그린 것을 통과로 센다**. 시험에서는 모두 그리게 하고 높이도 확인한다(11/25 헛통과).
- 한 번 잡았다고 늘 잡는 것이 아니다 — '저마다 물어봄' 은 우연히 같은 순서가 나와 못 잡은 적이 있다. 순서가 아니라 원인(묻는 간격)을 본다(11/25).

## 뺀 시험

없음.

## 원인을 못 찾은 실패(지켜볼 것)

- **2026-12-12 `minimax` 6-2~6-5 (도장 36ee3a910f, `--all` 한 번)** — 6-1 다음 보내기 4번이 카드도 요청도 없이 끝났다(가짜 MiniMax 에 안 감 · 중복 과금 쪽이 아니라 '안 보냄' 쪽).
  그 판만 이 시험이 442초(보통 70~80초). 같은 코드에서 `--only minimax`(70초) · 시험 앱 둘을 켠 채 `--all`(80초, 도장 83aee1c1ac) 은 모두 통과 — 다시 나오지 않았다.
  5분마다의 `/api/team` 확인이 minimaxOn 을 끈다는 추측은 시험 앱에서 8분 지켜봐 아님을 확인. 보내기가 멈춘 까닭(경고 글)을 그때는 남기지 않았다 →
  `cases/minimax.mjs` 의 send() 가 이제 경고를 출력하고 6-2~6-5 실패 detail 에 싣는다. 다시 나오면 그 글부터 본다.

## 아직 못 하는 것

- 설치본(설치 파일)으로 끝에서 끝까지 · 진짜 BytePlus 에서 지워진 에셋 · 옴니(진짜 구글로 나간다)
