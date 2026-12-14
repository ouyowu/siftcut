/**
 * Camera shake: how much the whole picture jumps from frame to frame, beyond the smooth movement of a pan or a walk.
 *
 * Measured as REPORT-CONCAT-COMPARE did with OpenCV (Lucas–Kanade flow + affine estimate), reduced to what a rough cut
 * needs: one global translation per frame pair, found by pyramidal Lucas–Kanade on small grey frames (the method of
 * OpenCV's calcOpticalFlowPyrLK and of libvidstab's motion detection, applied to the frame as a whole). libvidstab is
 * not built into Homebrew's ffmpeg and OpenCV is not a Node dependency, so the few lines are written here.
 *
 * Shake = RMS of the frame-to-frame movement minus its moving average over SMOOTH_SEC, in % of the frame's width per
 * 1/30 s (the report's unit: < 0.1 steady, 0.1–0.2 slight, 0.2–0.35 clear, > 0.35 very shaky).
 *
 * At 30 fps, as the report measured: at 15 fps a hand's tremor (5–10 Hz) aliases and read about half the report's
 * values (REPORT-3 §3). On footage cropped along a known path, 30 fps reads within 3 % of the true movement, 15 fps
 * 43 % low on a 10 Hz tremor; 128 or 192 pixels made no difference.
 */

/** Frames are scaled to this square, grey, for the measurement; each axis is a % of its own side. */
export const MOTION_SIZE = 128;
export const MOTION_FPS = 30;
const SMOOTH_SEC = 0.33;
/** Above this, a shot reads as shaky (the report's "very shaky"). */
export const SHAKY = 0.35;

const round2 = (x: number) => Math.round(x * 100) / 100;

function downsample(img: Float32Array, size: number): Float32Array {
  const half = size / 2;
  const out = new Float32Array(half * half);
  for (let y = 0; y < half; y++)
    for (let x = 0; x < half; x++) {
      const i = 2 * y * size + 2 * x;
      out[y * half + x] = (img[i]! + img[i + 1]! + img[i + size]! + img[i + size + 1]!) / 4;
    }
  return out;
}

/** Bilinear sample with the edge repeated. */
function sample(img: Float32Array, size: number, x: number, y: number): number {
  const cx = Math.min(size - 1.001, Math.max(0, x));
  const cy = Math.min(size - 1.001, Math.max(0, y));
  const [x0, y0] = [Math.floor(cx), Math.floor(cy)];
  const [fx, fy] = [cx - x0, cy - y0];
  const i = y0 * size + x0;
  return (img[i]! * (1 - fx) + img[i + 1]! * fx) * (1 - fy) + (img[i + size]! * (1 - fx) + img[i + size + 1]! * fx) * fy;
}

/** The shift (dx, dy), in pixels of `size`, that moves frame `a` onto frame `b`. */
export function globalShift(a: Float32Array, b: Float32Array, size: number, levels = 3): [number, number] {
  const pyramid: Array<[Float32Array, Float32Array, number]> = [[a, b, size]];
  for (let l = 1; l < levels; l++) {
    const [pa, pb, s] = pyramid[l - 1]!;
    pyramid.push([downsample(pa, s), downsample(pb, s), s / 2]);
  }
  let [dx, dy] = [0, 0];
  for (let l = levels - 1; l >= 0; l--) {
    const [pa, pb, s] = pyramid[l]!;
    if (l < levels - 1) [dx, dy] = [dx * 2, dy * 2];
    for (let iter = 0; iter < 4; iter++) {
      let [gxx, gxy, gyy, bx, by] = [0, 0, 0, 0, 0];
      // A margin so the shifted frame stays inside: what enters at an edge is not in both.
      const m = 2 + Math.ceil(Math.max(Math.abs(dx), Math.abs(dy)));
      for (let y = m; y < s - m; y++)
        for (let x = m; x < s - m; x++) {
          const i = y * s + x;
          const ix = (pa[i + 1]! - pa[i - 1]!) / 2;
          const iy = (pa[i + s]! - pa[i - s]!) / 2;
          const it = sample(pb, s, x + dx, y + dy) - pa[i]!;
          gxx += ix * ix;
          gxy += ix * iy;
          gyy += iy * iy;
          bx += ix * it;
          by += iy * it;
        }
      const det = gxx * gyy - gxy * gxy;
      if (det < 1e-6) break; // a flat frame: nothing to follow
      const [ux, uy] = [-(gyy * bx - gxy * by) / det, -(gxx * by - gxy * bx) / det];
      dx += ux;
      dy += uy;
      if (Math.abs(ux) < 0.01 && Math.abs(uy) < 0.01) break;
    }
  }
  return [dx, dy];
}

/**
 * Shake for each whole second of a clip, from its frames as raw 8-bit grey MOTION_SIZE² images at `fps`
 * (ffmpeg `fps=…,scale=…,format=gray -f rawvideo`). `aspect`: the picture's height / width, as shown, since the square
 * frames squeeze it and the unit is a % of the width.
 */
export function shakePerSecond(raw: Uint8Array, fps = MOTION_FPS, size = MOTION_SIZE, aspect = 1): number[] {
  const n = Math.floor(raw.length / (size * size));
  if (n < 2) return [];
  const frame = (k: number) => Float32Array.from(raw.subarray(k * size * size, (k + 1) * size * size));
  const moves: Array<[number, number]> = [];
  let prev = frame(0);
  for (let k = 1; k < n; k++) {
    const next = frame(k);
    const [dx, dy] = globalShift(prev, next, size);
    moves.push([dx, dy * aspect]);
    prev = next;
  }
  // High-pass: each move minus the average move around it (a pan or a walk is smooth, a hand's tremor is not).
  const half = Math.max(1, Math.round((SMOOTH_SEC * fps) / 2));
  const jitter = moves.map((_, k) => {
    const around = moves.slice(Math.max(0, k - half), k + half + 1);
    const [mx, my] = [around.reduce((a, m) => a + m[0], 0) / around.length, around.reduce((a, m) => a + m[1], 0) / around.length];
    return Math.hypot(moves[k]![0] - mx, moves[k]![1] - my);
  });
  // % of the frame per 1/30 s.
  const unit = (100 / size) * (fps / 30);
  const seconds = Math.max(1, Math.round(n / fps));
  return Array.from({ length: seconds }, (_, s) => {
    const part = jitter.slice(Math.round(s * fps), Math.round((s + 1) * fps));
    return part.length ? round2(Math.sqrt(part.reduce((a, j) => a + j * j, 0) / part.length) * unit) : 0;
  });
}

/** Shake of a stretch of a clip (RMS of its seconds); null when not measured. */
export function shakeOf(perSecond: readonly number[], start: number, end: number): number | null {
  const part = perSecond.slice(Math.floor(start), Math.max(Math.floor(start) + 1, Math.ceil(end)));
  return part.length ? round2(Math.sqrt(part.reduce((a, j) => a + j * j, 0) / part.length)) : null;
}
