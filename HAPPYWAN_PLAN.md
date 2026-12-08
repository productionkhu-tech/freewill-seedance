# HappyWan 도입 설계 (2026-12-08)

알리바바 Model Studio `happywan` · `happywan-prime` 을 시댄스 앱에 세 번째 제공처로 넣는 설계다.
근거는 네 갈래 코드 검수(보내기·중복 막기 / 저장·재생·R2·NCP / 시트·과금 / 모델 배선)와 공식 문서, 실측 한 건이다.
이 문서에는 키 · 계정 번호 · 워크스페이스 ID 를 적지 않는다(공개 저장소).

## 구현 상태 (2026-12-08 저녁) — 이 문서는 설계 원본이고, 지금 동작은 HANDOFF §5-9 가 기준이다

- **바뀐 결정**: 시트 · GAS 는 트래커 세션이 맡았다(GAS v63~v69 · `usage_sec` 8칸 · 금액은 정산 사이트가 셈). 프로젝트별 스위치(allowHappywan)는 빠졌다 — 팀 키만으로 막는다.
- **키**: 17팀 발급 · 게이트웨이 비밀값 18개(키 17 + 주소) · 관리자 기록은 구글 드라이브 `완 키` · 도구 `worker/setup-happywan-keys.mjs`.
- **NCP**: `alibaba/` 폴더 만들고 Lifecycle 걸음(사용자).
- **풀린 "아직 모르는 것"(§9)**: 알리바바는 R2 서명 주소를 받아 간다 · 네 모드(첫+끝 · 레퍼런스 · 편집 · 연장) 모두 요청을 받아 준다 · mov 결과는 2GB 가까이(사용자 실측). `r2_hourly_cleanup.gs` 는 아직 미확인.
- **검수 반영**: 서브에이전트 셋(시댄스 회귀 · 서버 · 화면)의 고칠 것 전부 — 5xx 는 charged unknown, 0초 보고 안 함, 젊은 UNKNOWN 유지, 다른 제공처 id 거절, 재전송 몰림 막기, 첨부 검사 모양(mediaShape) 등.

---

## 0. 실측 (12/8, PO 키, happywan 480P 2초 글→영상, 약 $0.10)

| 항목 | 값 |
|---|---|
| 만들기 응답 | `{ output: { task_id, task_status: "PENDING" }, request_id }`. 성공 응답에는 `code` 칸이 없다 |
| 대기 → 생성 | PENDING 3분 26초 → RUNNING 3분 20초 → SUCCEEDED. 총 6분 45초 |
| 결과 주소 | `dashscope-463f.oss-accelerate.aliyuncs.com/...` 서명 주소. 24시간 뒤 만료 |
| 파일 | H.264 High, 854×480, 24fps, mp4. 소리를 끄면 오디오 트랙이 없다 |
| usage | `duration` · `input_video_duration` · `output_video_duration` · `SR`(480) · `ratio` · `fps` · `video_count` |
| 시각 | `submit_time` 등은 중국 시각(UTC+8) 문자열 `YYYY-MM-DD HH:mm:ss.SSS` |

**문서에서 확인한 것**
- 조회는 같은 계정이면 어느 키로든 된다. 계정 전체에서 초당 20번까지다.
- 취소는 `POST {base}/api/v1/tasks/{id}/cancel` 이고, PENDING 일 때만 된다.
- 프롬프트에서 레퍼런스는 `Image 1` · `Video 1` · `Audio 1` 처럼 부른다. 종류마다 `media` 배열 순서대로 번호를 센다.
- 실패한 태스크는 과금되지 않는다.
- 동시에 돌 수 있는 태스크는 계정 전체에서 5개다(월 사용액 $8,000 이하 기준). 넘치면 PENDING 으로 줄 서고, 거절하지 않는다.

---

## 1. 큰 그림 — "서버가 알리바바를 BytePlus 모양으로 바꿔 준다"

화면의 카드 · 폴링 · 자동 다운로드 · 보관 · R2 정리는 이미 BytePlus 응답 모양(`status` 소문자 · `content.video_url` · `error{code,message}`)으로 짜여 있고, 중복 과금을 막는 장치도 대부분 거기에 걸려 있다.
그래서 **알리바바 전용 서버 길**을 만들어 응답을 그 모양으로 바꿔 돌려준다. 화면은 주소만 바꿔 같은 길을 탄다.

```
화면 sendRequest ── POST /api/happywan/tasks ──▶ 서버
                                                 ├─ 과금 코드 · 시트 '진행' · 키 확인 (BytePlus 길과 같은 함수)
                                                 ├─ fetchUnlessSent 로 알리바바 만들기 (보내던 중 끊기면 다시 안 보냄)
                                                 ├─ task-project.json 에 {provider:'happywan', model, project} 바로 기록
                                                 └─ R2 참조 수 등록
화면 pollTask ── GET /api/happywan/tasks/:id ──▶ 서버
                                                 ├─ 알리바바 조회 → BytePlus 모양으로 바꿈
                                                 ├─ 처음 SUCCEEDED 면: NCP 보관 예약 → 시트 보고 → R2 정리 (화면에 알리기 전에)
                                                 └─ 응답
서버 sweep(90초) ── task-project.json 의 provider 를 보고 알맞은 회사에 묻는다
```

**상태 바꾸기**

| 알리바바 | 카드 | 비고 |
|---|---|---|
| PENDING | `queued` | 카드에 '대기열에서 대기 중' (이미 있는 문구). 사람이 멈춘 줄 알고 다시 보내지 않게 |
| RUNNING | `running` | |
| SUCCEEDED | `succeeded` | `content.video_url` ← `output.video_url`, `last_frame_url` 도 같은 칸으로 |
| FAILED | `failed` | `error{code,message}` ← `output.code/message`. 과금 없음(문서) |
| CANCELED | `failed` + `canceled:'task'` + `charged:'none'` | |
| UNKNOWN | `expired` | 24시간이 지났거나 없는 태스크. **과금이 없었다고 단정하지 않는다** |

---

## 2. 키

- **나눠 주기** — 게이트웨이 코드를 고치지 않는다. Cloudflare 비밀값만 넣는다.
  - `PC_SEEDANCE_HAPPYWAN_KEY__<팀>` (팀별 API 키)
  - `PC_SEEDANCE_HAPPYWAN_BASE` (워크스페이스 주소, 모든 팀 공용)
  - PC 는 다음 실행 때 `SEEDANCE_HAPPYWAN_KEY` · `SEEDANCE_HAPPYWAN_BASE` 를 받는다(`bundleFor` 의 `PC_<이름>__<팀>`).
- **키가 없는 팀** — 모델 목록에서 숨긴다. 서버 `/api/team` 에 `happywan: true/false` 를 싣는다. 서버 길도 키가 없으면 생성 전에 거절한다.
- **키가 틀림(401)** — BytePlus 처럼 `refreshKeys` 로 묶음을 한 번 다시 받는다. 그래서 키를 바꿔 끼워도 팀을 찾아가지 않는다.
- **팀별 키 만들기** — Model Studio OpenAPI `CreateApiKey`(2026-02-10). 설명에 팀 코드를 넣고, 모델 범위를 `happywan`·`happywan-prime` 으로 묶는다. 스크립트가 받은 키 값은 화면에 찍지 않고 바로 `wrangler secret put` 으로 넣는다.
  - 가진 AccessKey(RAM 사용자)에 만들기 권한이 있는지는 아직 모른다. 사용자 승인 뒤 시험 키 1개로 확인한다.
- **개인판** — 1차에서는 HappyWan 을 숨긴다. 회사 키 이름을 `COMPANY_ENV`(개인판이 지우는 목록)에 넣는다.

---

## 3. 서빙 · NCP 보관

- **회사 폴더** — `BRAND_RULES` 에 `[/^(happywan|happyhorse|wan\d)/i, 'alibaba']` 를 추가한다.
  - NCP 키는 `alibaba/{과금 프로젝트}/{taskId}.mp4`, 받은 파일 이름은 `alibaba-{날짜}-{taskId}.mp4` 가 된다.
  - UUID 와 `cgt-` 는 모양이 겹칠 수 없어 충돌하지 않는다(검수 확인).
- **보관 시작** — 서버가 처음 SUCCEEDED 를 본 그 응답 안에서, 화면에 알리기 **전에** `enqueueArchive({taskId, provider:'alibaba', project, projectId, ext, model, sourceUrl})` 를 부른다.
  - 화면이 썸네일을 먼저 올리면 빈 자리 행이 생겨 보관이 무시된다(검수에서 찾은 순서 함정).
- **24시간** — 앱이 켜져 있으면 서버 sweep(90초)이 화면 대신 알리바바에 물어 끝나는 즉시 보관한다.
  - 생성 중에 앱을 끄고 24시간 넘게 안 켜면 영상과 사용량 보고를 잃는다. 알리바바는 태스크 기록도 24시간만 둔다.
  - 이 한계는 HANDOFF 에 적는다. 1차에서는 알리바바 콜백(게이트웨이가 받아 보관)까지는 하지 않는다.
- **다운로드** — 자동 다운로드와 수동 다운로드 모두 원본 주소가 아니라 **마스터(`/api/media/:taskId`)** 로 받는다.
  - `/api/download` 허용 목록에는 알리바바 결과 호스트만 좁게 더한다: `/^dashscope-[a-z0-9-]+\.oss[a-z0-9-]*\.aliyuncs\.com$/`.
  - 기존의 점 경계 없는 `endsWith` 검사는 이참에 `=== d || endsWith('.'+d)` 로 고친다.
- **재생용 사본** — 결과가 H.264 이고 1080p 이하라 저절로 `skipped` 가 된다. 할 일이 없다.

---

## 4. R2 (레퍼런스) — 충돌 없게

- HappyWan 만들기에서도 `taskToR2Keys` 참조 수를 등록한다(BytePlus 길 `server.ts` 3143-3162 와 같은 일). 끝(SUCCEEDED · FAILED · CANCELED · UNKNOWN)과 취소에서 `scheduleR2Delete` 를 부른다.
  - 같은 파일을 시댄스 카드와 같이 써도, 먼저 끝난 쪽이 지우지 못한다.
- **서명 유효 시간** — 지금 12시간이다. 알리바바 PENDING 대기가 길 수 있어 HappyWan 레퍼런스는 24시간으로 늘린다. R2 버킷 수명 규칙(1일)과 맞는다.
- **확인할 것 둘**
  1. `scripts/r2_hourly_cleanup.gs`(1시간 지난 객체를 다 지움)가 켜져 있는지. 켜져 있으면 대기가 1시간을 넘은 HappyWan 이 깨진다.
  2. 알리바바가 R2 서명 주소를 받아 가는지. 앱에 붙인 뒤 첫 프레임 480P 2초 한 건으로 실측한다. 안 되면 작은 이미지만 base64 로 보낸다.

---

## 5. 시트 — 같은 스프레드시트, 새 탭

**지금 `usage_log` 탭에 섞으면 안 된다.**
- GAS · 대시보드 · 주간 리포트가 그 탭의 줄을 모두 '시댄스 영상 한 편, 토큰 단위'로 읽는다.
- 섞으면 편수와 남은 영상 수가 부풀고, 시댄스 청구액을 토큰 비율로 나누는 계산이 깨진다. 그날 그 팀 줄이 HappyWan 하나뿐이면 청구액이 표에서 사라진다.

**새 탭 `usage_sec` + GAS `doPost` 에 `action:'usage_sec'` 가지**
- 서명과 프로젝트 이름 풀기는 기존 것을 다시 쓴다.
- 이 탭은 `task_id` 로 겹친 줄을 거른다(TextFinder). 그래서 앱이 시간 초과 때도 안전하게 다시 보낼 수 있다.

**칸**

| 칸 | 내용 |
|---|---|
| `timestamp` | |
| `team` | |
| `task_id` | |
| `provider` | `alibaba` |
| `model` | |
| `project` | 지금 이름 |
| `project_id` | 이름이 바뀌어도 안전하도록 |
| `source` | |
| `resolution` | `SR` → 480p/720p/1080p |
| `ratio` | |
| `input_video_sec` | |
| `output_video_sec` | |
| `price_in` · `price_out` | 단가 탭에서 GAS 가 채움 |
| `est_usd` | 추정값 |

- 단가는 앱 · 공개 저장소에 두지 않는다. 시트 단가 탭(모델 × 해상도 → 입력/출력 USD/초)에서 GAS 가 읽는다.
- 모르는 해상도면 빈칸으로 두고 표시를 남긴다. 0 을 넣지 않는다.
- **보내는 때** — 성공 때 한 번이다. 앱 디스크의 `reported` 표시로 다시 켜도 두 번 보내지 않는다. 다시 보내기 규칙은 시댄스(`server.ts` 3201-3252)와 같다.
- **배포 순서** — GAS(새 가지)를 앱보다 **먼저** 낸다.
  - 낡은 GAS 는 모르는 action 을 거절하므로 `usage_log` 를 더럽히지는 않는다. 다만 앱이 30번 다시 보내는 약 45분 안에 GAS 가 안 나가면 그 줄은 잃는다.
- **주간 리포트** — 새 탭을 읽지 않으니 영향이 없다. HappyWan 실청구는 알리바바 청구 수집기를 따로 만들어야 잡힌다(별도 작업). 새 탭은 캠페인에 나누는 비율로만 쓴다.

---

## 6. 중복 과금 · 실패 · 다시 보내기

**시댄스 장치를 그대로 탄다**
- 프로젝트 보내기 잠금, ✦ 잠금
- 보내기 직전 확인(`recheckBeforePost`)
- 카드를 먼저 만들고 카드마다 POST 한 번
- 보내던 중 끊긴 것은 다시 안 보냄(`fetchUnlessSent`), `charged:'unknown'`
- 재시작 때 taskId 없는 카드는 실패(`closeOrphanCards`)
- 폴링 겹침 막기(`_pollingSet`), 자동 다운로드는 한 번만
- NCP 보관은 taskId 로 한 번
- 시트 보고는 `reported` 로 한 번

**HappyWan 에서 다르게 하는 것**
1. **429 는 대기열 줄 서기(busy-line)를 타지 않는다.** 알리바바는 동시 한도를 넘어도 거절하지 않고 PENDING 으로 받는다. 그래서 429 는 초당 한도나 예산이다. `charged:'none'` 실패로 보이고, 예산이면 '담당자에게 알리기' 문구를 띄운다.
2. **taskId 를 받자마자 디스크에 바로 쓴다.** 지금은 1.5초 늦게 쓰는데, 그 틈에 앱이 죽으면 과금된 카드가 '모름' 고아가 된다. 시댄스도 같이 고친다.
3. **✦ 다시 만들기 때 같은 카드가 아직 queued/running 이면** '아직 만드는 중(대기열)'을 알리고 한 번 더 누를 때만 보낸다.
4. **취소는 queued(PENDING) 일 때만** 알리바바 취소를 부른다. RUNNING 이면 '이미 생성 중'으로 안내한다(시댄스 409 와 같은 모양).
5. **자동 인증 · 지워진 에셋 다시 등록 · `fixPlan` · BytePlus 에셋(asset://) 바꾸기는 모두 건너뛴다.** 라이브러리 사진 · 영상은 늘 R2 원본으로 보낸다.
6. **에이전트 작업함은 멱등 키가 없다.** 같은 요청을 두 번 넣으면 두 번 만든다(시댄스와 같음, 커넥터 몫). 설명서에 그대로 적는다.

---

## 7. 화면 · 모드 · 한계

`MODELS` 에 시댄스형 줄 둘(`happywan`, `happywan-prime`)을 넣는다. `provider: 'alibaba'`.
패널 · 첨부 검사 · 에이전트 설명서는 데이터를 따라온다. Omni 의 `isOmni` 화면 분기는 따라 만들지 않는다.

| 모드 | 앱 모드 | 한계 |
|---|---|---|
| 글→영상 | text_to_video | 2~45초 · 자동(-1) |
| 첫 프레임 / 첫+끝 | image_to_video_first / _first_last | 각 1장. 레퍼런스와 못 섞음. `reference_task_type:auto` |
| 레퍼런스 | multimodal_reference | 이미지 50 · 영상 10(합계 45초) · 오디오 10(합계 45초). `reference` |
| 편집 | edit_video | 비율 adaptive · 길이 자동. `edit` |
| 연장 | extend_video | 영상만 · 비율 adaptive. `extend` |

- **공통** — 해상도 480p/720p/1080p(앱 기본 720p — 값 때문), 비율 adaptive/21:9/16:9/4:3/1:1/3:4/9:16, 소리 켬/끔(값 같음), 마지막 프레임 받기, mp4/mov, 워터마크 끔 고정.
- **파일 규격**
  - 이미지: 240~8000px · 8:1 이하 · 30MB
  - 영상: mp4/mov · 2~45초 · 24~60fps · 240~4096px · 200MB
  - 오디오: wav/mp3 · 2~45초 · 15MB
  - 프롬프트: 25,000자
- **프롬프트 표기** — 앱의 `[Image N]` 를 `Image N` 으로 바꿔 보낸다.
- **모델별 규격으로 바꿔야 하는 곳** — 지금 BytePlus 상수로 박힌 첨부 검사기(`utils.ts` 119-285)와 설정 패널 안내 숫자.
- **HappyWan 에서 숨길 것** — 방패 · 인증 배지, 'URL / Asset ID 로 추가' 칸, 초안, 4K, '편집/연장 뜻이 프롬프트에 드러나야' 안내(명시 파라미터가 있다), '마지막 프레임이면 소리 끔' 묶음.
- **오류 문구** — 알리바바 코드를 앞에서 먼저 잡는다(`InvalidApiKey` · `DataInspectionFailed` · `Throttling` · `Arrearage` · `InvalidParameter` · 예산 초과 429).
  - BytePlus 문구('BytePlus 가 막았어요')가 HappyWan 카드에 나가지 않게 한다.
- **보관 폴더 · 이름** — `alibaba`.

---

## 8. 내는 순서

1. **시트** — `usage_sec` 탭 · 단가 탭을 만든다.
2. **GAS** — v62 원본을 서비스 계정으로 받아 `usage_sec` 가지를 넣는다 → `clasp push` → 버전 → 기존 배포 갱신. **사용자 승인 필요.**
3. **팀별 키** — `CreateApiKey` 로 만들어 게이트웨이 비밀값에 넣는다. **사용자 승인 필요.**
4. **앱** — 버전 → 빌드 → 푸시 → publish(늘 하던 순서). 키가 없는 팀은 모델이 안 보이니, 3보다 먼저 나가도 안전하다.

---

## 9. 아직 모르는 것 (실측으로 확인)

- 알리바바가 R2 서명 주소를 받아 가는지
- 실사 얼굴 레퍼런스를 막는지, 막는다면 오류 코드
- 한국어 프롬프트(문서엔 영어 · 중국어만)
- prime 이 실제로 얼마나 빠른지
- 예산 초과 · 초당 한도 오류 코드의 정확한 모양
- `r2_hourly_cleanup.gs` 트리거가 켜져 있는지
