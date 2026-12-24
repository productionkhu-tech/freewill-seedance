import { type ClassValue, clsx } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

// Capture a small JPEG thumbnail from the first frame of a video file.
// Used so video assets show a real preview in the asset list and mention pills
// instead of a generic Video icon. Returns '' on any failure (codec, decode,
// canvas) — callers should fall back to the icon when empty.
export function createVideoThumbnail(file: File, size: number = 240): Promise<string> {
  return new Promise((resolve) => {
    const objectUrl = URL.createObjectURL(file);
    const video = document.createElement('video');
    video.preload = 'auto';   // need real frames for seeking, not just metadata
    video.muted = true;
    (video as any).playsInline = true;
    const canvas = document.createElement('canvas');
    canvas.width = size; canvas.height = size;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });

    let settled = false;
    const finish = (val: string) => {
      if (settled) return;
      settled = true;
      try { URL.revokeObjectURL(objectUrl); } catch {}
      resolve(val);
    };

    // Capture at several points and keep the first non-black frame — recordings
    // and fade-ins are pure black for the opening frames, so t=0.1 alone often
    // yields a black thumbnail. Falls back to the brightest frame seen if every
    // sample is dark.
    let times: number[] = [];
    let idx = 0;
    let best = '';
    let bestLuma = -1;
    const BLACK = 16; // avg luma below this ≈ black

    const next = () => {
      if (idx >= times.length) return finish(best); // all dark → brightest
      const t = times[idx++];
      try { video.currentTime = t; } catch { finish(best); }
    };

    video.onloadedmetadata = () => {
      const d = (video.duration && isFinite(video.duration)) ? video.duration : 0;
      const cand = d ? [Math.min(0.1, d), d * 0.1, d * 0.25, d * 0.5, d * 0.75] : [0.1, 0.5, 1, 2];
      times = [...new Set(cand.map(t => +t.toFixed(3)).filter(t => t >= 0 && (!d || t < d)))];
      next();
    };

    video.onseeked = () => {
      const w = video.videoWidth, h = video.videoHeight;
      if (!w || !h || !ctx) return next();
      const scale = Math.max(size / w, size / h);
      const sw = w * scale, sh = h * scale;
      ctx.drawImage(video, (size - sw) / 2, (size - sh) / 2, sw, sh);
      let luma = 999;
      try {
        const d = ctx.getImageData(0, 0, size, size).data;
        let sum = 0, n = 0;
        for (let i = 0; i < d.length; i += 4 * 16) { sum += 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]; n++; }
        luma = n ? sum / n : 0;
      } catch { /* tainted (shouldn't happen for same-origin blob) → treat as usable */ }
      const dataUrl = canvas.toDataURL('image/jpeg', 0.7);
      if (luma > bestLuma) { bestLuma = luma; best = dataUrl; }
      if (luma >= BLACK) return finish(dataUrl); // good, non-black frame
      next(); // too dark, try a later point
    };

    video.onerror = () => finish(best);
    // Safety net: some codecs never fire seeked; cap total at 8s.
    setTimeout(() => finish(best), 8000);
    video.src = objectUrl;
  });
}

// Shrink image to tiny thumbnail for log storage (saves IndexedDB space)
// Accepts File (preferred for new flow) or data URL (legacy)
export function createThumbnail(source: File | string, size: number = 80): Promise<string> {
  return new Promise((resolve) => {
    const isFile = source instanceof File;
    const objectUrl = isFile ? URL.createObjectURL(source) : null;
    const src = isFile ? objectUrl! : source;
    // For non-image-data-URL strings (e.g. http URLs), return as-is
    if (!isFile && !source.startsWith('data:image')) { resolve(source); return; }
    const img = new Image();
    img.onload = () => {
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      const canvas = document.createElement('canvas');
      canvas.width = size;
      canvas.height = size;
      const ctx = canvas.getContext('2d');
      if (!ctx) { resolve(''); return; }
      const scale = Math.max(size / img.width, size / img.height);
      const w = img.width * scale, h = img.height * scale;
      ctx.drawImage(img, (size - w) / 2, (size - h) / 2, w, h);
      resolve(canvas.toDataURL('image/jpeg', 0.5));
    };
    img.onerror = () => { if (objectUrl) URL.revokeObjectURL(objectUrl); resolve(''); };
    img.src = src;
  });
}

export function showNotification(title: string, options?: NotificationOptions) {
  if (!('Notification' in window)) return;
  if (Notification.permission === 'granted') {
    new Notification(title, options);
  } else if (Notification.permission !== 'denied') {
    Notification.requestPermission().then(permission => {
      if (permission === 'granted') new Notification(title, options);
    });
  }
}

// BytePlus API limits
export const API_LIMITS = {
  // Image aspect ratio is intentionally NOT enforced: BytePlus accepts
  // out-of-range ratios and center-crops to the nearest supported ratio
  // (verified via API smoke test 2026-06-12). The 0.4~2.5 in the docs is the
  // nominal range, not a hard reject. px bounds 300~6000 ARE hard limits.
  image: { maxSizeMB: 30, minPx: 300, maxPx: 6000 },
  video: {
    // ★ Real API limit is 15.2s, not 15 — both per-clip and summed across all reference
    // videos. Measured 2026-07-29 and stated verbatim by the API itself:
    //   "video duration (seconds) ... must be less than or equal to 15.2"
    //   "video total duration (seconds) ... must be less than or equal to 15.2"
    // 15.167s (364f) is accepted, 15.208s (365f) is rejected. We were blocking at 15.0
    // and losing that margin — a 15.04s clip (very common: 361 frames at 24fps) got
    // rejected even though BytePlus takes it. Rejections happen at task-create time
    // (HTTP 400, no task made), so there is nothing to lose by allowing the full range.
    maxSizeMB: 200, minDuration: 2, maxDuration: 15.2, maxTotalDuration: 15.2,
    // What we SHOW the user stays "15". Writing "최대 15.2초" in the UI just invites
    // "why 15.2?" — the extra 0.2s is deliberately a silent tolerance, not a feature.
    displayMaxDuration: 15,
    minPx: 300, maxPx: 6000, minRatio: 0.4, maxRatio: 2.5,
    // Total px: 2.0 [614×664=407696, 3326×2494=8295044] · 2.5 계열은 위쪽이 4096×2160=8847360(MODELS.refVideoMaxPx).
    // 문서(2026-11-20 판) + 2026-11-25 무과금 확인: API 가 "must be less than or equal to 8847360 for model dreamina-seedance-2-5
    // (-flash)" · "8295044 for … 2-0-fast" 라고 직접 말함 · 614×664 · 852×480 은 셋 다 통과 · 4096×2160 은 2.5 로 실제 생성까지.
    // 예전 아래쪽 409600(640×640)은 852×480 을 잘못 막았다. Size cap 200MB (was 50).
    minTotalPx: 407696, maxTotalPx: 8295044,
  },
  // ★ Audio behaves EXACTLY like video: the real cap is 15.2s, not 15, both per-clip and
  // summed — and it is per-model. Measured 2026-08-07 by submitting an over-length clip,
  // which BytePlus rejects at task-create time (HTTP 400, no task, no charge) and states
  // the number verbatim:
  //   2.0: "audio duration (seconds) ... must be less than or equal to 15.2"
  //        "audio total duration (seconds) ... must be less than or equal to 15.2"
  //   2.5: the same two messages, with 30.2.
  // We had 15 hardcoded here and NOT model-aware, so 2.5 lost half its allowance and 2.0
  // lost the same 0.2s margin the video path already reclaimed. Per-model cap now comes
  // from modelRefAudioSec(); this stays the default for models that don't override.
  audio: { maxSizeMB: 15, minDuration: 2, maxDuration: 15.2, maxTotalDuration: 15.2, displayMaxDuration: 15 },
  totalRequestMB: 64,
};

// 모델마다 다른 레퍼런스 파일 모양(26.12.08~ HappyWan — 알리바바 문서: 이미지 변 240~8000px · 영상 변 240~4096px · 둘 다 긴 변 ÷ 짧은 변 8 이하,
// 화소 합 한도 없음). 모델 표(store MODELS.mediaShape)에 적고 검사기에 넘긴다. 안 넘기면 위 API_LIMITS(BytePlus) 그대로 — 기존 모델은 그대로다.
// video.maxMB(26.12.12~ MiniMax 50MB) — 적은 모델만 영상 용량 상한이 API_LIMITS(200MB) 대신 그 값이다. image.maxMB(26.12.25~ FLUX 20MB)도 같다(없으면 30MB).
export type MediaShape = {
  image: { minPx: number; maxPx: number; maxRatio: number; maxMB?: number };
  // ratios(26.12.25~ Muse Video 2) — 이 비율들 가운데 하나여야 한다(5% 안 — fitsRatioList). 안 적은 모델은 위 maxRatio 만 본다.
  video: { minPx: number; maxPx: number; maxRatio: number; maxMB?: number; ratios?: string[] };
};
/** 이 화면이 비율 목록 가운데 하나에 (5% 안으로) 맞나. */
export const fitsRatioList = (w: number, h: number, list: string[]): boolean => list.some((r) => {
  const [a, b] = r.split(':').map(Number), want = a / b, is = w / h;
  return Math.max(is / want, want / is) - 1 <= 0.05 + 1e-9;
});
const longOverShort = (w: number, h: number) => Math.max(w, h) / Math.max(1, Math.min(w, h));

// Validate image file before reading
export function validateImageFile(file: File, shape?: MediaShape): string | null {
  const sizeMB = file.size / (1024 * 1024);
  const capMB = shape?.image.maxMB ?? API_LIMITS.image.maxSizeMB;
  if (sizeMB > capMB) {
    return `이미지 크기 초과: ${sizeMB.toFixed(1)}MB (최대 ${capMB}MB)`;
  }
  const validTypes = ['image/jpeg', 'image/png', 'image/webp', 'image/bmp', 'image/gif', 'image/tiff'];
  if (!validTypes.includes(file.type)) {
    return `지원하지 않는 형식: ${file.type} (지원: JPEG, PNG, WebP, BMP, GIF, TIFF)`;
  }
  return null;
}

// Validate image dimensions (async — needs to load the image)
// Accepts File (preferred) or data URL string
export function validateImageDimensions(source: File | string, shape?: MediaShape): Promise<string | null> {
  return new Promise((resolve) => {
    const isFile = source instanceof File;
    const objectUrl = isFile ? URL.createObjectURL(source) : null;
    const img = new Image();
    img.onload = () => {
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      const { width, height } = img;
      const { minPx, maxPx } = shape?.image ?? API_LIMITS.image;
      // No aspect-ratio check — BytePlus center-crops out-of-range images.
      // Only the px bounds are real hard limits. (모델이 모양을 주면 그 비율 상한은 본다 — HappyWan 8:1.)
      if (width < minPx || height < minPx) {
        resolve(`이미지 해상도 너무 작음: ${width}x${height} (최소 ${minPx}x${minPx})`);
      } else if (width > maxPx || height > maxPx) {
        resolve(`이미지 해상도 초과: ${width}x${height} (최대 ${maxPx}x${maxPx})`);
      } else if (shape && longOverShort(width, height) > shape.image.maxRatio) {
        resolve(`이미지 비율 벗어남: ${width}x${height} (긴 변이 짧은 변의 ${shape.image.maxRatio}배 이하)`);
      } else {
        resolve(null);
      }
    };
    img.onerror = () => { if (objectUrl) URL.revokeObjectURL(objectUrl); resolve(null); };
    img.src = isFile ? objectUrl! : source;
  });
}

// 화소 합 한도를 사람이 아는 크기로 — 3326×2494 같은 값은 아무도 모른다.
export const videoPxLabel = (px: number) => (px >= 8847360 ? '4096x2160' : '3840x2160');

// Validate video file (size + duration + resolution + fps)
// maxSec: per-model reference-video cap. minSec: per-TASK floor — Seedance 2.5 editing
// requires 4s (BytePlus doc 2607688), everything else keeps the API-wide 2s. Both omitted
// (every pre-existing caller) → the original API_LIMITS values, so behaviour for
// 2.0/Fast/Mini/Omni is unchanged.
// maxPx: per-model total-pixel cap (2.5 계열 4096×2160). 안 넘기면 2.0 값.
// shape: 모델의 파일 모양(HappyWan) — 주면 변 · 비율을 그것으로 보고 화소 합(maxPx · minTotalPx)은 보지 않는다.
export function validateVideoFile(file: File, maxSec?: number, minSec?: number, maxPx?: number, shape?: MediaShape): Promise<string | null> {
  return new Promise((resolve) => {
    const sizeMB = file.size / (1024 * 1024);
    const capMB = shape?.video.maxMB ?? API_LIMITS.video.maxSizeMB;
    if (sizeMB > capMB) { resolve(`비디오 크기 초과: ${sizeMB.toFixed(1)}MB (최대 ${capMB}MB)`); return; }
    // Trust the file extension. Browser-reported MIME for .mov is wildly
    // inconsistent across Chromium builds: '', 'video/quicktime', or even the
    // non-standard 'video/mov'. The <video> metadata decode below is the real
    // gatekeeper — if the bytes don't decode, that catches it. So: if the
    // extension is supported, accept; otherwise also accept any recognized
    // video/* MIME (covers stray codecs we didn't list).
    const extOk = /\.(mp4|mov|m4v|webm)$/i.test(file.name);
    const mimeOk = /^video\//i.test(file.type);
    if (!extOk && !mimeOk) {
      resolve(`지원하지 않는 형식: ${file.type || '(알 수 없음)'} (지원: MP4, MOV)`); return;
    }
    const video = document.createElement('video');
    video.preload = 'metadata';
    video.onloadedmetadata = () => {
      URL.revokeObjectURL(video.src);
      const d = video.duration;
      const vMin = minSec ?? API_LIMITS.video.minDuration;
      if (d < vMin) { resolve(`비디오 너무 짧음: ${d.toFixed(1)}초 (최소 ${vMin}초)`); return; }
      // Enforce the real limit (15.2) but quote the round number (15) — see displayMaxDuration.
      const vMax = maxSec ?? API_LIMITS.video.maxDuration;
      // Quote the round number, enforce the real one (15.2 → "15", 30.2 → "30").
      if (d > vMax) { resolve(`비디오 너무 김: ${d.toFixed(1)}초 (최대 ${Math.floor(vMax)}초)`); return; }
      // Check dimensions per API rules: each side 300–6000px, w/h ratio in
      // [0.4, 2.5], total pixels in [640×640, 3326×2494] (up to 4k input allowed)
      const h = video.videoHeight;
      const w = video.videoWidth;
      if (h > 0 && w > 0 && shape) {
        const v = shape.video;
        if (w < v.minPx || h < v.minPx || w > v.maxPx || h > v.maxPx) { resolve(`비디오 해상도 범위 초과: ${w}x${h} (각 변 ${v.minPx}~${v.maxPx}px)`); return; }
        if (longOverShort(w, h) > v.maxRatio) { resolve(`비디오 비율 벗어남: ${w}x${h} (긴 변이 짧은 변의 ${v.maxRatio}배 이하)`); return; }
        if (v.ratios && !fitsRatioList(w, h, v.ratios)) { resolve(`비디오 비율 벗어남: ${w}x${h} (이 모델은 ${v.ratios.join(' · ')} 영상만 받습니다)`); return; }
      } else if (h > 0 && w > 0) {
        const { minPx, maxPx: maxSide, minRatio, maxRatio, minTotalPx } = API_LIMITS.video;
        const maxTotalPx = maxPx ?? API_LIMITS.video.maxTotalPx;
        if (w < minPx || h < minPx || w > maxSide || h > maxSide) {
          resolve(`비디오 해상도 범위 초과: ${w}x${h} (각 변 ${minPx}~${maxSide}px)`); return;
        }
        const ratio = w / h;
        if (ratio < minRatio || ratio > maxRatio) {
          resolve(`비디오 비율 벗어남: ${ratio.toFixed(2)} (가로÷세로가 0.4~2.5 사이여야 합니다)`); return;
        }
        const totalPx = w * h;
        if (totalPx < minTotalPx) { resolve(`비디오 해상도 너무 작음: ${w}x${h} (최소 614x664 상당)`); return; }
        if (totalPx > maxTotalPx) { resolve(`비디오 해상도 초과: ${w}x${h} (이 모델은 ${videoPxLabel(maxTotalPx)} 상당까지${maxTotalPx < 8847360 && totalPx <= 8847360 ? ' · Seedance 2.5 는 4096x2160 까지' : ''})`); return; }
      }
      resolve(null);
    };
    video.onerror = () => { URL.revokeObjectURL(video.src); resolve(null); };
    video.src = URL.createObjectURL(file);
  });
}

// Validate audio file (size + duration)
// maxSec: per-model reference-audio cap. Omitted → the API_LIMITS default (15.2), so
// callers that don't pass it behave exactly as before.
export function validateAudioFile(file: File, maxSec?: number): Promise<string | null> {
  return new Promise((resolve) => {
    const sizeMB = file.size / (1024 * 1024);
    if (sizeMB > API_LIMITS.audio.maxSizeMB) { resolve(`오디오 크기 초과: ${sizeMB.toFixed(1)}MB (최대 ${API_LIMITS.audio.maxSizeMB}MB)`); return; }
    // Same trust-the-extension logic as video — browsers vary on audio MIME
    // ('audio/wav' vs 'audio/x-wav' vs 'audio/wave', '' on some Windows boxes).
    const extOk = /\.(wav|mp3|mpeg|mpga)$/i.test(file.name);
    const mimeOk = /^audio\//i.test(file.type);
    if (!extOk && !mimeOk) { resolve(`지원하지 않는 형식: ${file.type || '(알 수 없음)'} (지원: WAV, MP3)`); return; }
    const audio = document.createElement('audio');
    audio.preload = 'metadata';
    audio.onloadedmetadata = () => {
      URL.revokeObjectURL(audio.src);
      const d = audio.duration;
      const aMax = maxSec ?? API_LIMITS.audio.maxDuration;
      if (d < API_LIMITS.audio.minDuration) resolve(`오디오 너무 짧음: ${d.toFixed(1)}초 (최소 ${API_LIMITS.audio.minDuration}초)`);
      // Quote the round number, enforce the real one (15.2 → "15", 30.2 → "30") — same
      // silent-tolerance rule as video, so the UI never has to explain the 0.2.
      else if (d > aMax) resolve(`오디오 너무 김: ${d.toFixed(1)}초 (최대 ${Math.floor(aMax)}초)`);
      else resolve(null);
    };
    audio.onerror = () => { URL.revokeObjectURL(audio.src); resolve(null); };
    audio.src = URL.createObjectURL(file);
  });
}

// Read the duration (seconds) of a local video/audio file. Returns null when
// metadata can't be decoded — callers treat unknown as "don't block" and let
// the API be the final validator.
export function getMediaDurationSec(file: File, kind: 'video' | 'audio'): Promise<number | null> {
  return new Promise((resolve) => {
    const el = document.createElement(kind);
    el.preload = 'metadata';
    el.onloadedmetadata = () => {
      URL.revokeObjectURL(el.src);
      resolve(Number.isFinite(el.duration) ? el.duration : null);
    };
    el.onerror = () => { URL.revokeObjectURL(el.src); resolve(null); };
    el.src = URL.createObjectURL(file);
  });
}

// API rule: the combined duration of ALL reference videos in one request must
// not exceed 15s; same cap applies separately to reference audio. durationSec
// is only known for assets attached after this build — unknown ones are
// skipped here (the API still validates server-side).
export function totalDurationError(
  existing: { type: string; durationSec?: number }[],
  type: 'video_url' | 'audio_url',
  addingSec: number | null,
  maxSec?: number,   // per-model cap for THIS type; omitted → original API_LIMITS behaviour
): string | null {
  const isVideo = type === 'video_url';
  // ★ maxSec applies to audio too. It used to be video-only, so a 2.5 project — which the
  // API allows 30.2s of audio — was still summed against 15. Callers must pass the cap
  // for the type they are checking (modelRefVideoSec / modelRefAudioSec), not one for both.
  const limit = maxSec ?? (isVideo ? API_LIMITS.video.maxTotalDuration : API_LIMITS.audio.maxTotalDuration);
  // Enforce the real cap, quote the round one (15.2 enforced / 15 shown; 30.2 / 30).
  const shown = Math.floor(limit);
  const total = existing
    .filter(a => a.type === type && typeof a.durationSec === 'number')
    .reduce((sum, a) => sum + (a.durationSec as number), 0) + (addingSec ?? 0);
  if (total > limit + 0.001) {
    const label = isVideo ? '비디오' : '오디오';
    return `${label} 합산 길이 초과: ${total.toFixed(1)}초 (모든 ${label} 합산 최대 ${shown}초)`;
  }
  return null;
}

// Copy an image to the clipboard at the best resolution available.
// Lives here (not in a component) because both the message cards and the Reference
// Assets panel need it — duplicating this fallback chain in two places is how they
// drift. Feedback is emitted as a 'seedance:toast' event so callers don't each need
// their own toast UI; ChatArea owns the toast and renders whatever arrives.
export async function copyImageToClipboard(
  sources: { src?: string | null | false; fromPath?: string; expect?: string; original?: boolean }[],
  label = '이미지',
): Promise<boolean> {
  const toast = (msg: string, ok: boolean) =>
    window.dispatchEvent(new CustomEvent('seedance:toast', { detail: { msg, ok } }));
  let got: Blob | null = null;
  let wasOriginal = false;
  for (const cand of sources) {
    let src = typeof cand.src === 'string' && cand.src ? cand.src : '';
    if (!src && cand.fromPath) {
      // media-cache entry gone (cache cleared) but the source file is still on disk →
      // re-cache it server-side, which hands back a fresh id for the untouched original.
      // 'untouched' 는 expect(첨부 때 cacheId)로 확인한다. 같은 이름의 수정본이면 서버가
      // 409 를 주고 cacheId 가 없으므로 이 후보는 건너뛴다 — 수정본을 '원본' 이라고 복사하지 않는다.
      try {
        const r = await fetch('/api/cache-from-path', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ originalPath: cand.fromPath, expectCacheId: cand.expect }),
        });
        const j = await r.json();
        if (j?.cacheId) src = `/api/cache/${j.cacheId}`;
      } catch { /* try the next source */ }
    }
    if (!src) continue;
    let objUrl: string | null = null;
    try {
      const res = await fetch(src);
      if (!res.ok) continue;
      const blob = await res.blob();
      // Always decode through an <img> instead of trusting the MIME type: the media
      // cache serves originals as application/octet-stream, so a `type` check would
      // reject the very file we want and silently fall back to the 80px thumbnail.
      // A non-image just fails to decode and moves on. This also re-encodes to PNG —
      // the only image type Chromium's clipboard accepts.
      objUrl = URL.createObjectURL(blob);
      const url = objUrl;
      const png = await new Promise<Blob>((resolve, reject) => {
        const img = new Image();
        img.onload = () => {
          const c = document.createElement('canvas');
          c.width = img.naturalWidth; c.height = img.naturalHeight;
          const ctx = c.getContext('2d');
          if (!ctx) { reject(new Error('canvas 컨텍스트 없음')); return; }
          ctx.drawImage(img, 0, 0);
          c.toBlob(b => b ? resolve(b) : reject(new Error('PNG 변환 실패')), 'image/png');
        };
        img.onerror = () => reject(new Error('이미지 디코드 실패'));
        img.src = url;
      });
      got = png;
      wasOriginal = !!cand.original;
      break;
    } catch { got = null; /* fall through to the next source */ }
    finally { if (objUrl) URL.revokeObjectURL(objUrl); }
  }
  if (!got) { toast(`${label} 복사 실패 — 이미지를 불러오지 못했습니다. 캐시가 정리되었거나 원본이 사라졌을 수 있어요.`, false); return false; }
  // Report the actual pixel size, and never pass a thumbnail off as the original —
  // the whole point is a full-res copy, so a fallback must announce itself.
  let dim = '';
  try { const bmp = await createImageBitmap(got); dim = ` · ${bmp.width}×${bmp.height}`; bmp.close?.(); } catch { /* 크기 표시만 생략 */ }
  // The clipboard write stays OUT of the retry loop: if it is refused (window not
  // focused, permission denied) that must report itself, not masquerade as
  // "image not found" and send us re-fetching the other candidates.
  try {
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': got })]);
    if (wasOriginal) toast(`${label} 원본 복사됨${dim}`, true);
    else toast(`${label} — 원본을 찾지 못해 썸네일만 복사했습니다${dim} (저화질)`, false);
    return true;
  } catch (e: any) {
    toast(`${label} 클립보드 쓰기 실패: ${e?.message || e}`, false);
    return false;
  }
}

// Cache file locally on server (for reuse) → returns cacheId
export async function cacheFile(file: File): Promise<string> {
  const buffer = await file.arrayBuffer();
  const res = await fetch('/api/cache', {
    method: 'POST',
    headers: { 'Content-Type': file.type, 'X-Filename': encodeURIComponent(file.name) },
    body: buffer,
  });
  // Express answers a body-size overrun with an HTML 413, so res.json() used to throw a
  // JSON parse error and the user saw nothing they could act on. Check status first and
  // say what actually happened.
  if (!res.ok) {
    const sizeMB = (file.size / (1024 * 1024)).toFixed(1);
    if (res.status === 413) throw new Error(`파일이 너무 큽니다: ${sizeMB}MB — 서버가 받을 수 있는 크기를 넘었습니다.`);
    const detail = await res.text().catch(() => '');
    throw new Error(`파일 캐시 실패 (${res.status}) ${detail.slice(0, 120)}`);
  }
  const data = await res.json();
  return data.cacheId;
}

// Read cached file as base64 data URL (for image reuse)
export async function readCacheAsDataUrl(cacheId: string): Promise<string> {
  const res = await fetch(`/api/cache/${cacheId}`);
  if (!res.ok) throw new Error('Cache file not found');
  const blob = await res.blob();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}

// Re-upload from local cache → new public URL
// hours: 서명 유효 시간. 비우면 서버 기본(12시간). HappyWan 은 24 — 알리바바 대기열(PENDING)이 길 수 있다(26.12.08~).
export async function reuploadFromCache(cacheId: string, hours?: 24): Promise<string> {
  const res = await fetch(`/api/reupload/${cacheId}${hours ? `?hours=${hours}` : ''}`, { method: 'POST' });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }));
    throw new Error(err.error || 'Re-upload failed');
  }
  const data = await res.json();
  return data.url;
}

// 경로에서 다시 읽은 파일이 첨부 때와 다른 내용일 때 던진다 — 같은 이름으로 수정본을
// 덮어쓴 경우다. 부르는 쪽이 "파일이 없다" 같은 일반 실패와 구분해서 따로 알린다.
// expectCacheId 는 첨부 때의 cacheId(= 그때 내용의 md5 앞 12자리)다. 서버가 비교한다.
export class SourceChangedError extends Error {
  readonly changed = true;
}

// Image/audio counterpart to reuploadFromPath — re-reads the original file
// from disk and re-populates media-cache, but skips R2. Caller then uses
// readCacheAsDataUrl(cacheId) to get the base64 data URL.
export async function cacheFromPath(originalPath: string, expectCacheId?: string): Promise<string> {
  const res = await fetch('/api/cache-from-path', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ originalPath, expectCacheId }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }));
    if (err?.changed) throw new SourceChangedError(err.error);
    throw new Error(err.error || 'Cache from path failed');
  }
  const data = await res.json();
  return data.cacheId;
}

// Last-resort recovery: re-read the original source file from disk by its
// absolute path. Used when the server media-cache entry is gone. Re-caches
// server-side, so returns a fresh { url, cacheId } the caller should persist.
// VIDEO-ONLY — image/audio uses cacheFromPath (no R2 round-trip).
export async function reuploadFromPath(originalPath: string, expectCacheId?: string, hours?: 24): Promise<{ url: string; cacheId: string }> {
  const res = await fetch('/api/reupload-from-path', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ originalPath, expectCacheId, ...(hours ? { hours } : {}) }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }));
    if (err?.changed) throw new SourceChangedError(err.error);
    throw new Error(err.error || 'Re-upload from path failed');
  }
  return await res.json();
}

// Resolve a File object's absolute on-disk path via the Electron preload bridge.
// Returns '' in non-Electron contexts or if the bridge is unavailable.
export function getFilePath(file: File): string {
  try {
    return (window as any).electronAPI?.getPathForFile?.(file) || '';
  } catch {
    return '';
  }
}

// Read file as base64 data URL — lossless, no compression, no server upload
export function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

// Reconstruct a File from a base64 data URL. Used to push element-library
// images (stored as durable base64) back through the cacheFile → reuploadFromCache
// path at send time, so they reach the API exactly like manual reference images.
export async function dataUrlToFile(dataUrl: string, name: string): Promise<File> {
  const blob = await (await fetch(dataUrl)).blob();
  return new File([blob], name, { type: blob.type || 'image/png' });
}

// ─── 어셋 라이브러리 원본 · 미리보기 (26.9.3001~) ─────────────────────────────────
// 원본은 서버의 라이브러리 폴더에 파일로 산다(libId = 내용 md5 앞 12자리 + 확장자). 화면(렌더러)
// 메모리에는 작은 썸네일만 두고, 크게 보여 줄 때는 JPG 미리보기를 주소로 불러온다 — 필요할 때만
// 디코딩되고 안 보이면 버려진다. 예전처럼 원본 base64 를 스토어에 들고 있으면 112개에 1.38GB 였고,
// 백업이 그걸 한 벌 더 만들다 렌더러가 죽었다(2026-09-28, 최대 5.5GB).
// ★ 보내기·복사·공유 팩은 언제나 원본 바이트 그대로다. 미리보기는 화면용일 뿐이다.
type LibraryImageRef = { libId?: string; url?: string; file_name?: string };

// 미리보기 크기. 카드(~270px)·마우스 확대에 충분하고, 원본(5504px PNG 한 장 디코딩 65MB)보다
// 훨씬 가볍다. 바꾸면 PREVIEW_VERSION 도 올릴 것 — 주소가 같으면 캐시된 옛 미리보기가 나온다.
export const LIBRARY_PREVIEW_MAX = 2048;
const LIBRARY_PREVIEW_QUALITY = 0.9;
const PREVIEW_VERSION = 1;

export function libraryPreviewSrc(img: LibraryImageRef | undefined | null): string {
  if (!img) return '';
  if (img.libId) return `/api/library/${img.libId}/preview?v=${PREVIEW_VERSION}`;
  return img.url || '';                                 // 아직 옮기기 전인 옛 어셋
}

export function libraryOriginalSrc(img: LibraryImageRef | undefined | null): string {
  if (!img) return '';
  if (img.libId) return `/api/library/${img.libId}`;
  return img.url || '';
}

// 화면용 JPG. 투명한 부분은 검정으로 채운다(JPG 에는 투명이 없다). 원본 픽셀은 건드리지 않는다.
export async function makeJpegPreview(src: Blob, maxSide = LIBRARY_PREVIEW_MAX): Promise<Blob> {
  const probe = await createImageBitmap(src);
  const k = Math.min(1, maxSide / Math.max(probe.width, probe.height));
  const w = Math.max(1, Math.round(probe.width * k));
  const h = Math.max(1, Math.round(probe.height * k));
  probe.close();
  const bmp = await createImageBitmap(src, { resizeWidth: w, resizeHeight: h, resizeQuality: 'high' });
  try {
    const canvas = new OffscreenCanvas(w, h);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('canvas 2d unavailable');
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(bmp, 0, 0);
    return await canvas.convertToBlob({ type: 'image/jpeg', quality: LIBRARY_PREVIEW_QUALITY });
  } finally { bmp.close(); }
}

// 원본을 라이브러리에 넣고 libId 를 돌려준다. 서버가 쓴 크기가 보낸 크기와 같아야 성공이다 —
// 부르는 쪽(옮기기)은 이게 성공한 뒤에만 메모리의 원본을 놓는다. 미리보기는 실패해도 괜찮다
// (서버가 원본을 대신 보여 준다).
export async function storeLibraryImage(blob: Blob, name: string): Promise<string> {
  const res = await fetch('/api/library', {
    method: 'POST',
    headers: { 'Content-Type': blob.type || 'application/octet-stream', 'X-Filename': encodeURIComponent(name || 'image') },
    body: blob,
  });
  const j = await res.json().catch(() => null);
  if (!res.ok || !j?.ok || !j.libId) throw new Error(j?.error || `원본 저장 실패 (${res.status})`);
  if (j.bytes !== blob.size) throw new Error(`원본 저장 확인 실패 (보낸 ${blob.size}B, 저장 ${j.bytes}B)`);
  try {
    const pv = await makeJpegPreview(blob);
    await fetch(`/api/library/${j.libId}/preview`, { method: 'PUT', headers: { 'Content-Type': 'image/jpeg' }, body: pv });
  } catch (e) { console.warn('[Library] preview failed (원본은 저장됨):', e); }
  return j.libId as string;
}

// 공유 팩용: 원본을 data URL 로. 팩 형식은 예전 그대로라 업데이트 안 한 앱과도 주고받는다.
export async function libraryImageDataUrl(img: LibraryImageRef): Promise<string> {
  if (!img.libId) return img.url || '';
  const res = await fetch(`/api/library/${img.libId}`);
  if (!res.ok) throw new Error(`원본을 읽지 못했습니다 (${res.status})`);
  const blob = await res.blob();
  return await new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result as string);
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });
}

// 백업 폴더에 원본을 채운다(서버가 이미 있는 건 건너뛴다). 라이브러리 목록 백업보다 먼저.
export async function syncLibraryBackup(ids: string[]): Promise<{ ok: boolean; copied?: number; missing?: string[]; error?: string }> {
  try {
    const r = await fetch('/api/library/backup-sync', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids }),
    });
    return await r.json();
  } catch (e) { return { ok: false, error: String(e) }; }
}

// Upload an element asset-pack JSON bundle to R2 (via the server) and get back a
// time-limited (7-day) download link to share. Content-Type octet-stream so the
// server's route-level raw parser handles it (not the json parser).
export async function createElementPackLink(bundleJson: string, onSize?: (mb: number) => void): Promise<string> {
  // Say the size before the server does. A pack holds every image at full resolution as
  // base64, so a large collection runs to hundreds of MB and used to come back as a bare
  // "Payload Too Large" — no size, no count, nothing to act on.
  const mb = new Blob([bundleJson]).size / (1024 * 1024);
  onSize?.(mb);
  if (mb > 480) {
    throw new Error(`묶음이 ${mb.toFixed(0)}MB로 너무 큽니다 (최대 480MB).
어셋을 나눠서 공유하거나, 컬렉션 대신 어셋 단위로 공유해주세요.`);
  }
  // No byte-level progress here, deliberately. Two attempts measured the wrong leg:
  //   - XMLHttpRequest.upload watches browser → localhost, which finishes at once (60MB
  //     reported a single 100% event, then 7.6s of silence while the real work happened).
  //   - Counting the stream the S3 client consumes fails too — SigV4 hashes the whole body
  //     before sending, so the counter reaches 100% before a byte hits the network.
  // Real progress needs the browser to PUT straight to R2 with a presigned URL (which would
  // also stop the server buffering half a gigabyte), and that needs bucket CORS. Until then
  // the caller shows size and elapsed time, which is true, rather than a percentage that is not.
  const res = await fetch('/api/element-pack', {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream' },
    body: bundleJson,
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }));
    const detail = res.status === 413 ? ` (묶음 ${mb.toFixed(0)}MB — 서버 한도 초과)` : '';
    throw new Error((err.error || '공유 링크 생성 실패') + detail);
  }
  const data = await res.json();
  return data.url as string;
}

// Fetch a shared pack by its link (server proxies → avoids CORS). Returns the
// raw bundle JSON text for parseBundle().
export async function fetchElementPackByLink(url: string): Promise<string> {
  const res = await fetch('/api/element-pack/fetch', {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain' },
    body: url,
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }));
    throw new Error(err.error || '링크에서 불러오기 실패');
  }
  return await res.text();
}

// In-memory blob cache — pre-fetched on generation success, used by both preview and download.
// LRU with 200MB cap so memory never balloons indefinitely.
const blobCache = new Map<string, Blob>(); // insertion order = LRU recency
export const MAX_CACHE_BYTES = 200 * 1024 * 1024;   // store 의 미리 받기도 이 값으로 큰 것을 건너뛴다

function totalCacheBytes(): number {
  let s = 0;
  for (const b of blobCache.values()) s += b.size;
  return s;
}

function evictUntilFits(needed: number) {
  while (blobCache.size > 0 && totalCacheBytes() + needed > MAX_CACHE_BYTES) {
    const oldestKey = blobCache.keys().next().value;
    if (oldestKey === undefined) break;
    blobCache.delete(oldestKey);
  }
}

export function setCachedBlob(url: string, blob: Blob) {
  blobCache.delete(url); // remove if exists, so re-insert moves to end (most-recent)
  if (blob.size <= MAX_CACHE_BYTES) {
    evictUntilFits(blob.size);
    blobCache.set(url, blob);
  }
  // Auto-cleanup after 24h (BytePlus signed URLs expire then anyway)
  setTimeout(() => blobCache.delete(url), 24 * 60 * 60 * 1000);
}

export function getCachedBlob(url: string): Blob | null {
  const blob = blobCache.get(url);
  if (blob) {
    // LRU touch: re-insert to move to most-recent
    blobCache.delete(url);
    blobCache.set(url, blob);
  }
  return blob || null;
}

export function getBlobCacheStats() {
  return { count: blobCache.size, bytes: totalCacheBytes(), capBytes: MAX_CACHE_BYTES };
}

export function clearBlobCache() {
  blobCache.clear();
}

// Returns the absolute saved path when it's known synchronously (the blob fast path,
// where main writes the file itself). The Electron download path can't know it here —
// the file isn't written yet — so it returns '' and the caller picks the path up from
// the 'download-done' event instead.
// meta(26.10.801~): 받은 영상 끝에 넣을 생성 설정(src/lib/settings-box.ts). 앱(Electron)에서만 넣는다 — main 이 파일을
// 다 쓴 뒤 붙인다. 브라우저 실행은 브라우저가 파일을 쓰므로 넣을 수 없다.
export async function downloadViaProxy(remoteUrl: string, filename: string, meta?: unknown): Promise<string> {
  // Fast path: serve from in-memory blob (instant, no CDN round-trip)
  const cached = blobCache.get(remoteUrl);
  if (cached) {
    const api = (window as any).electronAPI;
    // Electron: write the blob straight into the session download folder via
    // main process. <a download> would otherwise land in the browser's default
    // folder, ignoring the user's chosen folder.
    if (api?.saveBlob) {
      try {
        const buffer = await cached.arrayBuffer();
        const r = await api.saveBlob({ filename, buffer, meta });
        if (r?.ok) {
          window.dispatchEvent(new CustomEvent('seedance:download-instant', { detail: { filename, size: cached.size } }));
          return r.path || '';
        }
        // saveBlob failed → fall through to anchor download
      } catch { /* fall through to anchor download */ }
    }
    // Browser/dev fallback: anchor download (browser's default folder)
    const blobUrl = URL.createObjectURL(cached);
    const a = document.createElement('a');
    a.href = blobUrl;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    // Revoke window must outlive the browser writing the blob to disk. 5s broke 50MB downloads
    // on slower disks (file vanished mid-write). 5min covers any realistic case while still
    // freeing the memory eventually.
    setTimeout(() => URL.revokeObjectURL(blobUrl), 5 * 60 * 1000);
    // Notify ChatArea for instant-completion toast
    window.dispatchEvent(new CustomEvent('seedance:download-instant', { detail: { filename, size: cached.size } }));
    return ''; // anchor download → browser chose the folder, we never learn the path
  }

  // Cold cache: download THROUGH the local proxy, not straight from the CDN. Chromium's
  // downloadURL() direct from the BytePlus signed URL throttled to ~70KB/s here (14MB → 5min),
  // while the server proxy fetches the same URL at full speed (~4MB/s) and serves it from
  // localhost. So route the Electron download at the proxy endpoint.
  // Our OWN media-cache clips (Gemini Omni) are stored as a relative "/api/cache/<id>.mp4",
  // and those must NOT go through the CDN proxy: it runs `new URL(url)` on the value, which
  // throws for a relative path and answers 400 "Invalid URL". That made every Omni download
  // fail whenever the clip wasn't already in the in-memory blobCache above — i.e. after any
  // restart, or for a clip the user never played. They also gain nothing from the proxy,
  // which exists only to dodge BytePlus CDN throttling; this file is already on localhost.
  const localUrl = remoteUrl.startsWith('/') ? location.origin + remoteUrl
    : remoteUrl.startsWith(location.origin) ? remoteUrl
    : null;

  const api = (window as any).electronAPI;
  if (api?.download) {
    // downloadURL() saves regardless of Content-Type, and the filename travels in the main
    // process's pendingDownloads map, so the local URL needs no Content-Disposition.
    const target = localUrl
      || `${location.origin}/api/download?url=${encodeURIComponent(remoteUrl)}&filename=${encodeURIComponent(filename)}`;
    await api.download({ url: target, filename, meta });
    return ''; // path arrives later via 'download-done'
  }
  // Browser/dev fallback
  const params = new URLSearchParams({ url: remoteUrl, filename });
  const a = document.createElement('a');
  a.href = localUrl || `/api/download?${params.toString()}`;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  return '';
}

// Clip timestamps. Two forms on purpose:
//   formatStamp     → "26.07.30 22:08"      — the badge on a clip
//   formatStampFull → "2026-07-30 22:08:41" — tooltips / detail, where seconds matter
// The year is in the short form too: a project can span months, and "07/30" alone is
// ambiguous the moment last year's footage is in the same gallery. Two digits keeps the
// badge narrow. Both are local time and zero-padded so they line up (tabular-nums).
const pad2 = (n: number) => String(n).padStart(2, '0');
export function formatStamp(ms: number): string {
  const d = new Date(ms);
  return `${pad2(d.getFullYear() % 100)}.${pad2(d.getMonth() + 1)}.${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}
export function formatStampFull(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

export function buildDownloadFilename(taskId: string, ext: string = '.mp4', prefix: string = 'dreamina'): string {
  const now = new Date();
  const date = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  return `${prefix}-${date}-${taskId}${ext}`;
}
