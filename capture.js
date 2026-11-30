// 螢幕擷取:從 MediaStream 取畫格、偵測畫面變化
export const MAX_WIDTH = 1600;
const SIG_W = 96, SIG_H = 54;
const PIXEL_DELTA = 24;      // 灰階差超過這個值才算該像素有變
const STABLE_RATIO = 0.004;  // 和上一次取樣差異低於此比例,視為畫面已靜止

function canvasOf(width, height) {
  const c = document.createElement('canvas');
  c.width = width; c.height = height;
  return c;
}
const toBlob = (canvas) => new Promise((res, rej) => canvas.toBlob((b) => (b ? res(b) : rej(new Error('無法產生圖片'))), 'image/jpeg', 0.9));

export function signature(source) {
  const ctx = canvasOf(SIG_W, SIG_H).getContext('2d', { willReadFrequently: true });
  ctx.drawImage(source, 0, 0, SIG_W, SIG_H);
  const { data } = ctx.getImageData(0, 0, SIG_W, SIG_H);
  const out = new Uint8Array(SIG_W * SIG_H);
  for (let i = 0; i < out.length; i++) out[i] = (data[i * 4] * 3 + data[i * 4 + 1] * 6 + data[i * 4 + 2]) / 10;
  return out;
}
export function diffRatio(a, b) {
  let n = 0;
  for (let i = 0; i < a.length; i++) if (Math.abs(a[i] - b[i]) > PIXEL_DELTA) n++;
  return n / a.length;
}
// 畫面「和上一張截圖夠不同」且「已經停止變動」才擷取,避免抓到轉場動畫
export function createDetector(threshold) {
  let previous = null, captured = null;
  return {
    push(sig) {
      const stable = previous && diffRatio(previous, sig) < STABLE_RATIO;
      previous = sig;
      if (!stable || (captured && diffRatio(captured, sig) < threshold)) return false;
      captured = sig;
      return true;
    },
    mark(sig) { captured = sig; },
  };
}

export async function scaledJpeg(source, width, height, maxWidth = MAX_WIDTH) {
  const k = Math.min(1, maxWidth / width);
  const c = canvasOf(Math.round(width * k), Math.round(height * k));
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff'; // 透明 PNG 轉 JPEG 時底色用白
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.drawImage(source, 0, 0, c.width, c.height);
  return toBlob(c);
}
export async function resizeBlob(blob, maxWidth = MAX_WIDTH) {
  const img = await createImageBitmap(blob);
  try { return await scaledJpeg(img, img.width, img.height, maxWidth); }
  finally { img.close(); }
}
// marks: [{ type: 'hide' | 'box', x, y, w, h }],座標以圖片像素為單位
export function drawMarks(ctx, marks) {
  for (const m of marks) {
    if (m.type === 'hide') { ctx.fillStyle = '#000'; ctx.fillRect(m.x, m.y, m.w, m.h); }
    else { ctx.strokeStyle = '#e5231b'; ctx.lineWidth = Math.max(3, ctx.canvas.width / 300); ctx.strokeRect(m.x, m.y, m.w, m.h); }
  }
}
export async function applyMarks(blob, marks) {
  const img = await createImageBitmap(blob);
  const c = canvasOf(img.width, img.height);
  const ctx = c.getContext('2d');
  ctx.drawImage(img, 0, 0);
  img.close();
  // 遮蔽範圍取整到完整像素,邊緣不留半透明的原始內容
  drawMarks(ctx, marks.map((m) => ({
    type: m.type, x: Math.floor(m.x), y: Math.floor(m.y),
    w: Math.ceil(m.x + m.w) - Math.floor(m.x), h: Math.ceil(m.y + m.h) - Math.floor(m.y),
  })));
  return toBlob(c);
}

export async function startRecorder(stream, { auto = true, threshold = 0.04, intervalMs = 700, onFrame, onEnd, onError }) {
  const video = document.createElement('video');
  video.muted = true; video.playsInline = true; video.srcObject = stream;
  await video.play();
  const detector = createDetector(threshold);
  const ticker = new Worker(new URL('ticker.js', import.meta.url));
  let stopped = false, queue = Promise.resolve();

  const grab = (note) => {
    queue = queue.then(async () => {
      if (stopped || !video.videoWidth) return;
      detector.mark(signature(video));
      await onFrame({ blob: await scaledJpeg(video, video.videoWidth, video.videoHeight), note });
    }).catch((e) => onError?.(e));
    return queue;
  };
  ticker.onmessage = () => { if (!stopped && video.videoWidth && detector.push(signature(video))) grab(''); };
  if (auto) ticker.postMessage(intervalMs);

  const stop = () => {
    if (stopped) return;
    stopped = true;
    ticker.terminate();
    stream.getTracks().forEach((t) => t.stop());
    video.srcObject = null;
    onEnd?.();
  };
  // 使用者按瀏覽器的「停止分享」
  stream.getVideoTracks()[0].addEventListener('ended', stop);
  return { capture: (note = '') => grab(note), stop };
}
