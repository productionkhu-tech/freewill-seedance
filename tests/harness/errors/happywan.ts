// HappyWan(알리바바) 오류 → 사람 말 — 알리바바 오류 표(alibabacloud.com/help/en/model-studio/error-code, 2026-12-11 판)의 코드를
// 하나씩 넣어 본다. 앱을 띄우지 않는다(돈 안 듦). 표에 코드가 늘면 여기 한 줄 · translate-error.ts hwErrorText 한 줄.
// 실행: node_modules/.bin/tsx tests/harness/errors/happywan.ts            (회사판 문구)
//       EDITION=personal node_modules/.bin/tsx tests/harness/errors/happywan.ts   (개인판 문구)
// 글 모양은 '코드: 메시지' — 만들기 거절(서버가 알리바바 code · message 를 싣는다)과 생성 실패(조회의 output.code · message)가 같은 모양이다.
if (process.env.EDITION === 'personal') (globalThis as any).electronAPI = { edition: 'personal' };
const { hwErrorText } = await import('../../../src/lib/translate-error');
const personal = process.env.EDITION === 'personal';

// [넣는 글, 나와야 하는 말(일부), 원래 글이 붙어야 하나]
const KEY = personal ? '설정 › 내 키' : '키가 거부됐어요';
const CASES: [string, string, boolean?][] = [
  // 앱이 붙인 것
  ['no_happywan_key: x', personal ? '본인 알리바바 키' : '키가 아직 없어요'],
  ['TaskNotFound: 알리바바에서 이 작업을 더는 찾을 수 없어요', '24시간만'],
  ['Canceled: 작업이 취소됐어요(과금 없음).', '취소됐어요'],
  // 401 키 · 워크스페이스
  ['InvalidApiKey: Invalid API-key provided.', KEY],
  ['invalid_api_key: Incorrect API key provided.', KEY],
  ['http_401: HTTP 401', KEY],
  ['AccessDenied: NOT AUTHORIZED', '워크스페이스', true],
  ['WorkSpaceNotFound: WorkSpace can not be found.', '워크스페이스', true],
  ['Workspace.AccessDenied: Workspace access denied.', '워크스페이스', true],
  // 돈 · 구매 · 예산
  ['Arrearage: Access denied, please make sure your account is in good standing.', '잔액 · 결제'],
  ['PrepaidBillOverdue: The prepaid bill is overdue.', '잔액 · 결제'],
  ['PostpaidBillOverdue: The postpaid bill is overdue.', '잔액 · 결제'],
  ['isv.OUT_OF_SERVICE: Balance insufficient, service suspended.', '잔액 · 결제'],
  ['BudgetLimitExceeded: The budget limit has been reached.', '예산'],
  ['AllocationQuota.FreeTierOnly: The free tier of the model has been exhausted.', '유료로 쓰게', true],
  ['CommodityNotPurchased: Commodity has not been purchased.', '유료로 쓰게', true],
  ['AccessDenied.Unpurchased: Access to model denied. Please make sure you are eligible for using the model.', '유료로 쓰게', true],
  ['Endpoint.AccessDenied: The model has been deprecated.', '종료된 모델'],
  ['Model.AccessDenied: Model access denied.', '쓸 수 없어요', true],
  ['App.AccessDenied: App access denied.', '쓸 수 없어요', true],
  ['AccessDenied: Access denied.', '쓸 수 없어요', true],
  ['ModelNotFound: Model not exist.', '쓸 수 없어요', true],
  ['model_not_found: The model does not exist.', '쓸 수 없어요', true],
  // 저작권 · 검열 — data_inspection 이 붙은 한도 · 시간 초과 · 검사 서버 오류는 검열이 아니다
  ['IPInfringementSuspect: Input data is suspected of being involved in IP infringement.', '지식재산권'],
  ['DataInspectionFailed: Input data may contain inappropriate content.', '콘텐츠 검사에 걸렸어요'],
  ['data_inspection_failed: Output data may contain inappropriate content.', '콘텐츠 검사에 걸렸어요'],
  ['throttling.data_inspection: Too many requests for data inspection.', '요청 한도'],
  ['timeout.data_inspection: Data inspection timed out.', '검사에 걸린 건 아니에요', true],
  ['internal_error.data_inspection: Data inspection internal error.', '검사에 걸린 건 아니에요', true],
  // 429 한도
  ['Throttling: Requests throttling triggered.', '요청 한도'],
  ['Throttling.RateQuota: Requests rate limit exceeded, please try again later.', '요청 한도'],
  ['Throttling.BurstRate: Request rate increased too quickly.', '요청 한도'],
  ['Throttling.AllocationQuota: Allocated quota exceeded.', '요청 한도'],
  ['Throttling.Concurrency: Too many concurrent requests.', '요청 한도'],
  ['Throttling.ServiceOverloaded: InternalError.Algo: [Too many requests.]', '요청 한도'],
  ['rate_limit_exceeded: Running requests reach the limit 112', '요청 한도'],
  ['insufficient_quota: You exceeded your current quota.', '요청 한도'],
  ['http_429: HTTP 429', '요청 한도'],
  // 프레임 · 레퍼런스 섞음
  ['InvalidParameter: first_frame and reference are mutually exclusive', '같이 보낼 수 없어요'],
  // 파일 — 사람 조건
  ['InvalidFile.NoHuman: No human body or face detected.', '사람(얼굴 · 몸)', true],
  ['InvalidFile.FaceNotMatch: The face does not match the reference.', '사람(얼굴 · 몸)', true],
  ['InvalidFile.MultiHuman: Multiple people detected.', '사람(얼굴 · 몸)', true],
  ['InvalidFile.Content: The first frame has no clear full-body person.', '사람(얼굴 · 몸)', true],
  ['InvalidPerson: The input image has no human or multiple humans.', '사람(얼굴 · 몸)', true],
  ['InvalidImage.NoHumanFace: No human face detected.', '사람(얼굴 · 몸)', true],
  // 파일 — 규격 · 받기 실패(원래 글이 어느 규격인지 말한다)
  ['InvalidFile.Resolution: Invalid video resolution, must be 240 ~ 4096.', '규격이 맞지 않아요', true],
  ['InvalidFile.FPS: The video FPS must be 15-60.', '규격이 맞지 않아요', true],
  ['InvalidFile.Size: The file is too large.', '규격이 맞지 않아요', true],
  ['InvalidFile.Duration: The file duration must be 2s ~ 45s.', '규격이 맞지 않아요', true],
  ['InvalidFile.ImageSize: The image size is beyond limit.', '규격이 맞지 않아요', true],
  ['InvalidFile.AspectRatio: Invalid aspect ratio.', '규격이 맞지 않아요', true],
  ['InvalidFile.Openerror: Cannot open the file.', '규격이 맞지 않아요', true],
  ['InvalidFile.Format: Invalid file format.', '규격이 맞지 않아요', true],
  ['InvalidFile.DownloadFailed: The file download failed.', '규격이 맞지 않아요', true],
  ['InvalidURL: Invalid URL provided in your request.', '규격이 맞지 않아요', true],
  ['InvalidURL.ConnectionRefused: Connection refused.', '규격이 맞지 않아요', true],
  ['InvalidURL.Timeout: Download timed out.', '규격이 맞지 않아요', true],
  ['InvalidImage.ImageSize: The size of image is beyond limit.', '규격이 맞지 않아요', true],
  ['InvalidImage.FileFormat: Invalid image type.', '규격이 맞지 않아요', true],
  ['InvalidImageResolution: The input image resolution is too large or too small.', '규격이 맞지 않아요', true],
  ['InvalidImageFormat: The input image is in invalid format.', '규격이 맞지 않아요', true],
  ['BadRequest.InputDownloadFailed: Failed to download the input file.', '규격이 맞지 않아요', true],
  ['BadRequest.TooLarge: Payload Too Large.', '규격이 맞지 않아요', true],
  ['InvalidParameter.DataInspection: Unable to download the media resource during the data inspection process.', '규격이 맞지 않아요', true],
  // 값
  ['InvalidParameter: Required parameter(duration) missing or invalid', '값이 맞지 않는다고'],
  ['BadRequest.IllegalInput: The input is not valid JSON.', '값이 맞지 않는다고'],
  ['BadRequest.EmptyInput: Required input parameter missing from request.', '값이 맞지 않는다고'],
  ['InvalidSchema: Database schema is invalid.', '값이 맞지 않는다고'],
  // 서버 · 시간 초과
  ['InternalError.Timeout: An internal timeout error has occured during execution.', '3시간'],
  ['InternalError: An internal error has occured, please try again later.', '알리바바 쪽 오류', true],
  ['InternalError.Algo: An internal error has occured during algorithm execution.', '알리바바 쪽 오류', true],
  ['InternalError.Upload: Failed to upload the result.', '알리바바 쪽 오류', true],
  ['InternalError.FileUpload: OSS upload error.', '알리바바 쪽 오류', true],
  ['SystemError: An system error has occured.', '알리바바 쪽 오류', true],
  ['ModelServiceFailed: Failed to request model service.', '알리바바 쪽 오류', true],
  ['ResponseTimeout: Response timeout.', '알리바바 쪽 오류', true],
  ['RequestTimeOut: Request timed out, please try again later.', '알리바바 쪽 오류', true],
  ['ServiceUnavailable: Service temporarily unavailable.', '알리바바 쪽 오류', true],
  ['ModelUnavailable: Model is unavailable, please try again later.', '알리바바 쪽 오류', true],
  ['cuda_error: CUDA error.', '알리바바 쪽 오류', true],
  ['Embedding_pipeline_Error: video preprocessing error', '알리바바 쪽 오류', true],
  ['http_502: HTTP 502', '알리바바 쪽 오류', true],
  ['http_504: HTTP 504', '알리바바 쪽 오류', true],
  // 네트워크 · 그 밖
  ['TypeError: Failed to fetch', '네트워크 오류'],
  ['http_400: HTTP 400', '요청을 거절했어요', true],
  ['SomethingNew: brand new failure', 'SomethingNew: brand new failure'],
];

let pass = 0;
const fails: string[] = [];
for (const [input, want, needRaw] of CASES) {
  const out = hwErrorText(input);
  const code = input.split(':')[0];
  const problems: string[] = [];
  if (!out.includes(want)) problems.push(`'${want}' 없음`);
  if (needRaw && !out.includes(code)) problems.push('원래 코드 빠짐');
  if (/과금 없음/.test(out) && /TaskNotFound|BudgetLimitExceeded/.test(code)) problems.push('과금 없음이라고 단정');
  if (problems.length) fails.push(`${code} → ${problems.join(' · ')}\n    받은 글: ${out.replace(/\n/g, ' ⏎ ')}`);
  else pass++;
}
console.log(`HappyWan 오류 문구(${personal ? '개인판' : '회사판'}) — 통과 ${pass} / ${CASES.length}`);
for (const f of fails) console.log('  ✗ ' + f);
process.exit(fails.length ? 1 : 0);
