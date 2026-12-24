/**
 * 미리보기용 파생물 만들기 — 포스터(정지 이미지)와 프록시(재생용 영상).
 *
 * ── 왜 필요한가 ──────────────────────────────────────────────────────────────
 * 생성 결과물이 전부 HEVC 다. 측정(2026-09-07, 로컬 사본 77개):
 *     720p  .mp4   h264   5개      ← 이것만 어디서나 재생된다
 *     1080p .mp4   hevc  42개
 *     1080p .mov   hevc  18개
 *     4K    .mp4   hevc  12개
 * HEVC 는 윈도우에서 OS 코덱(HEVC Video Extensions)이 있어야 재생된다. 없는 PC 에서는
 * 4K 뿐 아니라 1080p 도 검은 화면이 된다 — 앱은 4K 만 경고하고 있었으니, 1080p 는
 * 아무 설명 없이 안 나왔다. 팀 PC 들이 OEM 코덱을 갖고 있어 아직 안 터졌을 뿐이다.
 *
 * 그래서 보관할 때 H.264 프록시를 같이 만들어 둔다. 코덱과 무관하게 어디서나 재생된다.
 *   원본 4K 101MB  →  프록시 1080p 18.4MB (2초)
 *   원본 1080p HEVC 5.8MB  →  프록시 1080p H.264 1.4MB (0초)
 * 화질은 CRF 20 에서 SSIM 0.9968 · PSNR 50.8dB — 육안으로 구분되지 않는다.
 * 원본보다 작으면서 어디서나 재생되므로, 코덱이 있는 PC 에서도 프리뷰가 가벼워진다.
 *
 * ★ 원본은 손대지 않는다. 다운로드는 언제나 마스터를 받는다(서버의 /api/media/:taskId).
 *   프록시는 화면에 띄우기 위한 것뿐이다.
 *
 * ★ 사본은 언제나 8비트 4:2:0 High(26.12.18~). 번들 ffmpeg 의 libx264 는 10비트 · 4:4:4 도 만들 수 있어서, 예전처럼
 *   -pix_fmt 없이 돌리면 원본 모양을 따라갔다 — ProRes 4444(yuv444p12le)는 High 4:4:4 Predictive, 4K HEVC Main10 은
 *   High 10 으로 나왔다(실측 2026-12-18). 크롬은 둘 다 못 푼다. 사본이 있어도 화면이 안 나왔던 까닭이다.
 * ★ HDR(PQ · HLG — HappyWan Prime 4K HDR, 26.12.18~)은 SDR bt709 로 톤매핑한다. 그대로 8비트로 자르면 물 빠진 회색이 된다.
 */
import fs from 'fs';
import path from 'path';
import { execFile } from 'child_process';

/**
 * ffmpeg 실행 파일 위치.
 *
 * 패키지된 앱에서 server.cjs 는 resources/ 에 놓이고 ffmpeg.exe 도 그 옆에 간다
 * (electron-builder.yml extraResources). asar 안에서는 실행 파일을 돌릴 수 없으므로
 * 일부러 asar 밖에 둔다. 개발 중에는 node_modules 에서 찾고, 그것도 없으면 PATH 를
 * 마지막으로 본다 — 셋 다 없으면 파생물만 못 만들고 나머지는 그대로 돈다.
 */
let ffmpegPathCache: string | null | undefined;
export function ffmpegPath(): string | null {
  if (ffmpegPathCache !== undefined) return ffmpegPathCache;
  const exe = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';
  // 번들은 esbuild → CJS 라 __dirname 이 정상이지만, ESM 으로 해석되는 경로에서도
  // 터지지 않게 감싼다. 없으면 cwd 로 떨어져 개발 후보에서 찾게 된다.
  const here = (() => { try { return __dirname; } catch { return process.cwd(); } })();
  const candidates = [
    path.join(here, exe),                                                   // 패키지: resources/
    path.join(process.cwd(), 'node_modules', '@ffmpeg-installer', 'win32-x64', exe), // 개발
    path.join(process.cwd(), 'node_modules', '@ffmpeg-installer', 'darwin-x64', 'ffmpeg'),
  ];
  for (const c of candidates) {
    try { if (fs.existsSync(c)) { ffmpegPathCache = c; return c; } } catch { /* 다음 후보 */ }
  }
  ffmpegPathCache = null;
  console.warn('[Transcode] ffmpeg 을 찾지 못했습니다 — 포스터·프록시를 만들 수 없습니다.');
  return null;
}

// execFile 오류 글(err.message)에는 인자가 통째로 들어간다 — 서명된 NCP 주소까지(26.12.18 검수). 로그에는 stderr 끝 몇 줄만,
// 주소는 <url> 로 지워서 남긴다.
export const scrubUrls = (s: string) => String(s || '').replace(/https?:\/\/\S+/g, '<url>');
function ffError(err: any, stderr: unknown): Error {
  const tail = String(stderr || '').trim().split(/\r?\n/).filter(Boolean).slice(-3).join(' | ');
  const why = err?.killed ? '시간 초과' : `exit ${err?.code ?? '?'}`;
  return new Error(scrubUrls(`ffmpeg ${why}${tail ? `: ${tail}` : ''}`).slice(0, 500));
}

function run(args: string[], timeoutMs: number): Promise<void> {
  const bin = ffmpegPath();
  if (!bin) return Promise.reject(new Error('ffmpeg 없음'));
  return new Promise((resolve, reject) => {
    execFile(bin, args, { timeout: timeoutMs, windowsHide: true, maxBuffer: 8 * 1024 * 1024 }, (err, _out, stderr) => {
      if (err) reject(ffError(err, stderr)); else resolve();
    });
  });
}

// 무거운 ffmpeg(포스터 · 재생용 사본)은 앱 전체에서 한 번에 하나(26.12.18~) — 보관 · 파생물 · 썸네일 구하기가 따로 줄을 서도
// PC 가 인코딩 둘을 같이 돌리지 않게. 장면 캡처(한 장) · 정보 읽기는 가벼워서 줄 세우지 않는다.
let heavyTail: Promise<unknown> = Promise.resolve();
function runHeavy(args: string[], timeoutMs: number): Promise<void> {
  const p = heavyTail.then(() => run(args, timeoutMs));
  heavyTail = p.catch(() => { /* 다음 차례는 앞의 실패와 무관 */ });
  return p;
}

/** 영상 스트림 정보. transfer 는 smpte2084(PQ) · arib-std-b67(HLG) · bt709 … 모르면 ''. */
export type VideoInfo = {
  codec: string; width: number; height: number; pixFmt: string;
  matrix: string; primaries: string; transfer: string; fps: number;
};

// 괄호 밖 쉼표로만 나눈다 — 'yuv420p10le(tv, bt2020nc/bt2020/smpte2084, progressive)' 는 한 칸.
function splitTop(s: string): string[] {
  const out: string[] = [];
  let depth = 0, cur = '';
  for (const ch of s) {
    if (ch === '(' || ch === '[') depth++;
    else if ((ch === ')' || ch === ']') && depth > 0) depth--;
    if (ch === ',' && depth === 0) { out.push(cur.trim()); cur = ''; continue; }
    cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}
// 괄호 안에서 색이 아닌 낱말(범위 · 필드 순서 · 크로마 위치)
const NOT_COLOR = /^(tv|pc|progressive|top first|bottom first|top coded first.*|bottom coded first.*|left|center|topleft|top|bottomleft|bottom|unknown)$/;

/**
 * ffmpeg 이 찍는 첫 영상 스트림 줄을 읽는다. 예:
 *   Video: hevc (Main 10) (hvc1 / 0x31637668), yuv420p10le(tv, bt2020nc/bt2020/smpte2084, progressive), 3840x2160 [SAR 1:1 DAR 16:9], … 24 fps
 *   Video: prores (4444) (ap4h / 0x68347061), yuv444p12le(tv, progressive), 1920x1080, …
 * 세 값(행렬/원색/전달)이 같으면 ffmpeg 은 하나만 찍는다('bt709').
 */
export function parseVideoInfo(stderr: string): VideoInfo | null {
  const line = String(stderr || '').split(/\r?\n/).find(l => /Stream #.*Video:/.test(l) && !/attached pic/.test(l));
  if (!line) return null;
  const parts = splitTop(line.slice(line.indexOf('Video:') + 6).trim());
  const codec = (/^([a-z0-9_]+)/i.exec(parts[0] || '')?.[1] || '').toLowerCase();
  let pixFmt = '', matrix = '', primaries = '', transfer = '';
  const pm = /^([a-z0-9_]+)(?:\((.*)\))?$/i.exec(parts[1] || '');
  if (pm && !/^\d+x\d+/.test(parts[1])) {
    pixFmt = pm[1].toLowerCase();
    for (const x of (pm[2] || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean)) {
      if (x.includes('/')) { [matrix = '', primaries = '', transfer = ''] = x.split('/'); }
      else if (!NOT_COLOR.test(x)) { matrix = primaries = transfer = x; }
    }
  }
  const dim = parts.map(p => /^(\d{2,5})x(\d{2,5})/.exec(p)).find(Boolean);
  if (!codec || !dim) return null;
  const fps = Number(/([\d.]+) fps/.exec(line)?.[1]) || 0;
  return { codec, width: Number(dim[1]), height: Number(dim[2]), pixFmt, matrix, primaries, transfer, fps };
}

/** 영상의 코덱 · 크기 · 픽셀 형식 · 색 전달. 못 읽으면 null — 그때는 프록시를 만드는 쪽으로 간다. */
export async function probe(file: string): Promise<VideoInfo | null> {
  const bin = ffmpegPath();
  if (!bin) return null;
  return new Promise((resolve) => {
    // ffprobe 를 따로 번들하지 않는다. ffmpeg 은 입력만 주면 stderr 에 스트림 정보를 찍고
    // 종료하므로(출력이 없어 에러로 끝나지만) 그걸 읽으면 된다 — 바이너리 하나로 충분하다.
    execFile(bin, ['-hide_banner', '-i', file], { timeout: 20000, windowsHide: true }, (_e, _o, stderr) => {
      resolve(parseVideoInfo(String(stderr || '')));
    });
  });
}

/** HDR(PQ · HLG)인가 — 스트림 줄의 전달 특성으로 가른다. */
export const isHdr = (v: VideoInfo | null | undefined) => !!v && (v.transfer === 'smpte2084' || v.transfer === 'arib-std-b67');

/**
 * HDR → SDR bt709 톤매핑(zscale + tonemap mobius — hable 은 100nit 흰색이 약 30% 어두워짐, 실측 12/18). 번들 ffmpeg(2018)의 zscale 은 출력 값을 안 주면 '입력 그대로' 가 아니라
 * 비어 있는 값으로 가서 'no path between colorspaces' 로 멈춘다(실측) — 단마다 입력 · 출력을 다 적는다.
 * HLG 도 같은 길(tin 만 다름) — npl 100 으로 SDR → HLG → SDR 을 돌려 평균 밝기가 맞는 것을 봤다.
 * out 'yuv' = 영상 · 포스터(8비트 4:2:0 bt709 limited), 'rgb' = 장면 캡처 PNG.
 */
export function toneMapFilter(v: VideoInfo, out: 'yuv' | 'rgb'): string {
  const tin = v.transfer === 'arib-std-b67' ? 'arib-std-b67' : 'smpte2084';
  const min = /^(bt709|bt2020nc|bt2020c|bt470bg|smpte170m)$/.test(v.matrix) ? v.matrix : 'bt2020nc';
  const pin = /^(bt709|bt2020|smpte432|smpte431)$/.test(v.primaries) ? v.primaries : 'bt2020';
  const head = `zscale=tin=${tin}:min=${min}:pin=${pin}:rin=tv:t=linear:npl=100:p=${pin},format=gbrpf32le,`
    + `zscale=tin=linear:pin=${pin}:t=linear:p=bt709,tonemap=mobius:desat=0,`;
  return out === 'yuv'
    ? head + 'zscale=tin=linear:pin=bt709:t=bt709:p=bt709:m=bt709:r=tv,format=yuv420p'
    : head + 'zscale=tin=linear:pin=bt709:t=bt709:p=bt709,format=gbrp';
}
// 톤매핑 결과의 색 표시 — 브라우저가 bt709 로 그리게.
const BT709_TAGS = ['-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709'];

/** 목록 썸네일. 1280 폭이면 카드(350~400px)의 2배 밀도에도 해상도가 남는다. */
export async function makePoster(src: string, out: string): Promise<boolean> {
  try {
    const info = await probe(src);
    // 크기를 먼저 줄이고(4K 를 그대로 톤매핑하면 4배 느리다) HDR 이면 SDR 로.
    const vf = isHdr(info) ? `scale=1280:-2,${toneMapFilter(info!, 'yuv')}` : 'scale=1280:-2';
    // 1초 지점을 쓴다 — 첫 프레임은 검거나 페이드인인 경우가 많다. 영상이 그보다 짧으면
    // ffmpeg 이 알아서 마지막 프레임을 잡는다.
    const grab = (ss: string) => runHeavy(['-y', '-loglevel', 'error', '-ss', ss, '-i', src,
      '-vframes', '1', '-vf', vf, '-c:v', 'libwebp', '-quality', '80', out], 60000);
    const made = () => fs.existsSync(out) && fs.statSync(out).size > 256;
    await grab('1');
    // 꼭 1초짜리 영상은 1초 지점에 프레임이 없어 빈 파일(8B)이 나온다(실측) — 그때는 첫 프레임으로.
    if (!made()) await grab('0');
    return made();
  } catch (e: any) {
    console.warn('[Transcode] 포스터 실패:', e?.message || e);
    return false;
  }
}

/**
 * 사본이 필요 없는 원본인가 — H.264 8비트 4:2:0 · 짧은 변 1080 이하 · SDR. 그건 그대로 어디서나 재생된다.
 * (예전엔 H.264 면 무엇이든 건너뛰어 10비트 H.264 도 사본 없이 남았다.)
 */
export function playableAsIs(v: VideoInfo | null): boolean {
  return !!v && v.codec === 'h264' && /^yuvj?420p$/.test(v.pixFmt) && Math.min(v.width, v.height) <= 1080 && !isHdr(v);
}

/** 사본의 크기 · 형식 인자. 짧은 변 1080 을 넘으면 줄인다(세로 영상도 1080 폭으로 — 예전엔 세로 1080 에 맞춰 608 폭이 됐다). */
export function previewArgs(src: string, out: string, info: VideoInfo | null): string[] {
  const vf: string[] = [];
  if (!info) vf.push("scale='if(gte(iw,ih),-2,min(1080,trunc(iw/2)*2))':'if(gte(iw,ih),min(1080,trunc(ih/2)*2),-2)'");
  else if (Math.min(info.width, info.height) > 1080) vf.push(info.width >= info.height ? 'scale=-2:1080' : 'scale=1080:-2');
  const hdr = isHdr(info);
  vf.push(hdr ? toneMapFilter(info!, 'yuv') : 'format=yuv420p');
  return ['-y', '-loglevel', 'error', '-i', src, '-vf', vf.join(','),
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20',
    // 8비트 4:2:0 High — 크롬 · 어느 하드웨어 디코더든 푼다. 레벨은 x264 가 크기 · fps 로 고른다(못 박으면 2520x1080 같은 넓은 영상에 모자람).
    '-pix_fmt', 'yuv420p', '-profile:v', 'high',
    ...(hdr ? BT709_TAGS : []),
    '-c:a', 'aac', '-b:a', '128k',
    // moov 를 앞으로 — 브라우저가 꼬리부터 찾지 않아도 첫 프레임이 바로 나온다. 이름이 .part 여도 mp4 로.
    '-movflags', '+faststart', '-f', 'mp4', out];
}

/**
 * 재생용 프록시. 짧은 변 1080 을 넘지 않게 줄이고 8비트 H.264 High 로 바꾼다(HDR 은 SDR 로 톤매핑).
 * 원본이 이미 그 모양이면 만들지 않는다 — 그건 그대로 어디서나 재생된다(playableAsIs).
 * out 은 부르는 쪽이 정한다(.part 로 만들고 다 된 뒤에 이름을 바꾼다 — 반쯤 쓴 파일이 사본으로 나가지 않게).
 */
export async function makePreview(src: string, out: string): Promise<'made' | 'skipped' | 'failed'> {
  const info = await probe(src);
  if (playableAsIs(info)) return 'skipped';
  try {
    await runHeavy(previewArgs(src, out, info), 10 * 60 * 1000);
    return fs.existsSync(out) && fs.statSync(out).size > 1024 ? 'made' : 'failed';
  } catch (e: any) {
    console.warn('[Transcode] 프록시 실패:', e?.message || e);
    return 'failed';
  }
}

/** 이미 있는 사본이 어디서나 풀리는 모양인가(8비트 4:2:0 H.264 · SDR). 26.12.18 전 사본은 High 10 · 4:4:4 일 수 있다. 못 읽으면 null. */
// 옛 사본 검사는 NCP 주소를 ffmpeg 으로 연다 — 갤러리를 훑으면 한꺼번에 몰리므로 둘까지만 같이.
let lightBusy = 0;
const lightWait: (() => void)[] = [];
async function withLightSlot<T>(fn: () => Promise<T>): Promise<T> {
  if (lightBusy >= 2) await new Promise<void>(r => lightWait.push(r));
  lightBusy++;
  try { return await fn(); } finally { lightBusy--; lightWait.shift()?.(); }
}
export async function previewLooksPlayable(file: string): Promise<boolean | null> {
  const info = await withLightSlot(() => probe(file));
  if (!info) return null;
  return info.codec === 'h264' && /^yuvj?420p$/.test(info.pixFmt) && !isHdr(info);
}

/**
 * 장면 캡처(26.10.2902~) — 영상의 t 초 장면 한 장을 PNG 로. 화면에 도는 건 재생용 사본(H.264 · 4K 는 1080p)이라,
 * 캡처는 원본에서 뜬다(사용자 결정 2026-10-29 '원본에서 뜨기').
 *
 * t 는 화면에 떠 있던 프레임의 시각(requestVideoFrameCallback 의 mediaTime)이다. 사본은 원본을 다시 인코딩한 것이라
 * 프레임 시각이 같다. -ss 를 입력 앞에 두면 그 시각 이상인 첫 프레임이 나오는데(정확 탐색), 시각을 반올림한 오차로
 * 다음 프레임으로 넘어가지 않게 8ms(60fps 의 반 프레임)를 당긴다.
 * 10비트 원본은 -pix_fmt 를 안 주면 16비트 PNG(4K 50MB)가 된다 — 8비트로. 색 변환은 원본 태그(bt709)를 따른다.
 * HDR 원본(26.12.18~)은 화면의 사본과 같게 SDR 로 톤매핑해서 뜬다 — 그대로 뜨면 물 빠진 회색 PNG 가 된다.
 * src 는 파일 경로나 이 서버의 /api/media 주소(로컬 사본이 없으면 거기서 NCP 를 흘려준다).
 * ★ ffmpeg 은 bt709 원본이면 PNG 에 gAMA(0.51) · cHRM 을 적는다. 픽셀은 화면과 같은데 브라우저 · 포토샵이 그 표시를 보고
 *   더 밝게 그린다(실측 2026-10-29: 화면보다 RGB 평균 +6, 표시를 빼면 사본 캡처와 차이 1.4). 화면에서 본 색 그대로 보이게 뺀다.
 */
const PNG_DROP = new Set(['gAMA', 'cHRM']);
function stripPngColorTags(png: Buffer): Buffer {
  const parts: Buffer[] = [png.subarray(0, 8)];
  for (let p = 8; p + 12 <= png.length;) {
    const len = png.readUInt32BE(p);
    const end = p + 12 + len;
    if (end > png.length) return png;   // 모양이 이상하면 손대지 않는다
    if (!PNG_DROP.has(png.toString('latin1', p + 4, p + 8))) parts.push(png.subarray(p, end));
    p = end;
  }
  return Buffer.concat(parts);
}
// 같은 원본을 여러 장 뜰 때 정보를 다시 읽지 않는다(주소마다 · 최근 100개).
const frameInfo = new Map<string, VideoInfo | null>();
export async function extractFrame(src: string, t: number): Promise<Buffer | null> {
  const bin = ffmpegPath();
  if (!bin) return null;
  let info = frameInfo.get(src);
  if (info === undefined) {
    info = await probe(src);
    if (info) { frameInfo.set(src, info); if (frameInfo.size > 100) frameInfo.delete(frameInfo.keys().next().value as string); }
  }
  const ss = Math.max(0, t - 0.008).toFixed(4);
  const vf = isHdr(info) ? ['-vf', toneMapFilter(info!, 'rgb')] : [];
  return new Promise((resolve) => {
    execFile(bin, ['-hide_banner', '-loglevel', 'error', '-ss', ss, '-i', src,
      '-frames:v', '1', ...vf, '-pix_fmt', 'rgb24', '-f', 'image2pipe', '-c:v', 'png', 'pipe:1'],
    { timeout: 60000, windowsHide: true, encoding: 'buffer', maxBuffer: 96 * 1024 * 1024 }, (err, stdout, stderr) => {
      const out = stdout as unknown as Buffer;
      if (err || !out || out.length < 1024) {
        if (err) console.warn('[Transcode] 장면 캡처 실패:', ffError(err, stderr).message);
        return resolve(null);
      }
      resolve(stripPngColorTags(out));
    });
  });
}


// ── 정해진 크기 · fps 로 맞추기 (26.12.25~ — Muse Video 2 가 넣는 영상을 정확한 크기 · 24fps 로만 받는다) ──
/** 화면에 보이는 모양(회전 · 픽셀 비를 먹인 크기) · 길이 · 소리 채널까지. */
export type FitInfo = { v: VideoInfo; sec: number; rotated: boolean; sar: number; seenW: number; seenH: number; audio: 'none' | 'mono' | 'stereo' | 'other'; mp4: boolean };
/** ffmpeg 이 찍는 글에서 읽는다. 회전은 옛 ffmpeg 의 'rotate : 90' 과 새 ffmpeg 의 'rotation of -90.00 degrees' 둘 다 본다. */
export function parseFitInfo(stderr: string): FitInfo | null {
  const t = String(stderr || ''), v = parseVideoInfo(t);
  if (!v) return null;
  const d = /Duration: (\d+):(\d{2}):(\d{2}(?:\.\d+)?)/.exec(t);
  const sec = d ? Number(d[1]) * 3600 + Number(d[2]) * 60 + Number(d[3]) : 0;
  const line = t.split(/\r?\n/).find(l => /Stream #.*Video:/.test(l) && !/attached pic/.test(l)) || '';
  const s = /\bSAR (\d+):(\d+)/.exec(line), sar = s && Number(s[1]) > 0 && Number(s[2]) > 0 ? Number(s[1]) / Number(s[2]) : 1;
  const r = Math.round(Number(/rotation of (-?[\d.]+) degrees/.exec(t)?.[1] ?? /^\s*rotate\s*:\s*(-?\d+)/m.exec(t)?.[1] ?? 0)) || 0;
  const turn = ((r % 360) + 360) % 360, side = turn === 90 || turn === 270;
  const w = v.width * sar, h = v.height;
  const a = t.split(/\r?\n/).find(l => /Stream #.*Audio:/.test(l));
  const audio = !a ? 'none' : /\bmono\b/.test(a) ? 'mono' : /\bstereo\b/.test(a) ? 'stereo' : 'other';
  // 형식은 ffmpeg 이 읽은 것만 본다 — 같은 줄에 파일 이름도 있어, 이름만 .mp4 인 mkv 를 mp4 로 읽지 않게.
  return { v, sec, rotated: turn !== 0, sar, seenW: side ? h : w, seenH: side ? w : h, audio, mp4: (/^Input #0, (\S+), from /m.exec(t)?.[1] || '').split(',').includes('mp4') };
}
export async function probeFit(file: string): Promise<FitInfo | null> {
  const bin = ffmpegPath();
  if (!bin) return null;
  return new Promise((resolve) => {
    execFile(bin, ['-hide_banner', '-i', file], { timeout: 20000, windowsHide: true }, (_e, _o, stderr) => resolve(parseFitInfo(String(stderr || ''))));
  });
}
/** 손댈 것이 없는 영상인가 — 그대로 보낸다(다시 인코딩하면 화질만 잃는다). maxSec 은 이 영상이 쓸 수 있는 가장 긴 길이. */
export function fitsAsIs(i: FitInfo, w: number, h: number, fps: number, maxSec: number): boolean {
  return i.v.codec === 'h264' && /^yuvj?420p$/.test(i.v.pixFmt) && !isHdr(i.v) && i.v.width === w && i.v.height === h && Math.abs(i.v.fps - fps) < 0.001
    && !i.rotated && Math.abs(i.sar - 1) < 0.001 && (i.audio === 'none' || i.audio === 'stereo') && i.sec <= maxSec + 0.02;
}
/** 화면을 꽉 채우게 키우거나 줄이고 넘치는 가장자리를 가운데 기준으로 자른다. 회전은 ffmpeg 이 그림에 먹인다(기본 동작). 모노 소리는 두 쪽에 같은 크기로. skip 은 앞에서 버릴 초(이어 만들기 — 끝 장면이 남아야 한다). */
export function fitArgs(src: string, out: string, i: FitInfo, w: number, h: number, fps: number, maxSec: number, skip = 0): string[] {
  const vf: string[] = [];
  if (Math.abs(i.sar - 1) >= 0.001) vf.push("scale='trunc(iw*sar/2)*2':ih", 'setsar=1');
  vf.push(`scale=${w}:${h}:force_original_aspect_ratio=increase:flags=lanczos`, `crop=${w}:${h}`, 'setsar=1', `fps=${fps}`, isHdr(i.v) ? toneMapFilter(i.v, 'yuv') : 'format=yuv420p');
  const af = [...(i.audio === 'mono' ? ['pan=stereo|c0=c0|c1=c0'] : []), 'aresample=async=1:first_pts=0'];
  return ['-y', '-loglevel', 'error', ...(skip > 0 ? ['-ss', skip.toFixed(3)] : []), '-i', src, '-map', '0:v:0', '-map', '0:a:0?', '-t', String(maxSec), '-vf', vf.join(','),
    // 상한 12Mbps — 30초가 45MB 를 넘지 않는다(주소로 넘기는 영상의 한도 50MiB).
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '16', '-maxrate', '12M', '-bufsize', '24M', '-pix_fmt', 'yuv420p', '-profile:v', 'high', ...(isHdr(i.v) ? BT709_TAGS : []),
    ...(i.audio === 'none' ? ['-an'] : ['-af', af.join(','), '-ac', '2', '-ar', '48000', '-c:a', 'aac', '-b:a', '192k']),
    '-map_metadata', '-1', '-movflags', '+faststart', '-f', 'mp4', out];
}
// 보내기 직전에 사람이 기다리는 일이라 보관 · 사본의 긴 줄(runHeavy — 4K 사본은 몇 분)에 세우지 않는다. 대신 이것끼리는 하나씩.
let fitTail: Promise<unknown> = Promise.resolve();
export async function fitVideo(src: string, out: string, i: FitInfo, w: number, h: number, fps: number, maxSec: number, skip = 0): Promise<FitInfo | null> {
  const p = fitTail.then(() => run(fitArgs(src, out, i, w, h, fps, maxSec, skip), 3 * 60_000));
  fitTail = p.catch(() => { /* 다음 차례는 앞의 실패와 무관 */ });
  await p;
  return probeFit(out);
}
