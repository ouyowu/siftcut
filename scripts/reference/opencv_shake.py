"""Camera shake measured with OpenCV, as in REPORT-CONCAT-COMPARE, to check SiftCut's shake.ts on real footage.

REPORT-CONCAT-COMPARE: 480 px wide, 30 fps, Lucas-Kanade flow + affine estimate; shake = RMS of the high-frequency
part left after a 9-frame smoothing, in % of the frame's width per frame. The script it used is lost, and "smoothing"
can be read two ways, so both are given:
- velocity: each frame-to-frame move minus the mean move of the 9 frames around it (what shake.ts does);
- trajectory: the summed path minus its 9-frame moving average (OpenCV's usual stabilisation recipe).
Whichever reproduces the report's numbers is the method it used.

Corners: goodFeaturesToTrack(200, 0.01, 30), tracked with calcOpticalFlowPyrLK, then estimateAffinePartial2D (RANSAC)
for the move of the whole picture. Sources above 45 fps are read at every second frame.

Dev-only, see colour_science_refs.py. Writes JSON to stdout:
    python -I scripts/reference/opencv_shake.py <video> <start s> <end s> > out.json
"""

import json
import sys

import cv2
import numpy as np

WIDTH, SMOOTH = 480, 9


def moves(path, start, end):
    cap = cv2.VideoCapture(path)
    fps = cap.get(cv2.CAP_PROP_FPS)
    step = 2 if fps > 45 else 1
    cap.set(cv2.CAP_PROP_POS_MSEC, start * 1000)
    out, prev, k = [], None, 0
    while True:
        ok, frame = cap.read()
        if not ok or cap.get(cv2.CAP_PROP_POS_MSEC) / 1000 > end + 1e-3:
            break
        k += 1
        if (k - 1) % step:
            continue
        h, w = frame.shape[:2]
        grey = cv2.cvtColor(cv2.resize(frame, (WIDTH, round(h * WIDTH / w)), interpolation=cv2.INTER_AREA), cv2.COLOR_BGR2GRAY)
        if prev is not None:
            dx = dy = 0.0
            pts = cv2.goodFeaturesToTrack(prev, maxCorners=200, qualityLevel=0.01, minDistance=30, blockSize=3)
            if pts is not None and len(pts) >= 3:
                nxt, status, _ = cv2.calcOpticalFlowPyrLK(prev, grey, pts, None)
                good = status.ravel() == 1
                if good.sum() >= 3:
                    m, _ = cv2.estimateAffinePartial2D(pts[good], nxt[good])
                    if m is not None:
                        dx, dy = float(m[0, 2]), float(m[1, 2])
            out.append([dx * 100 / WIDTH, dy * 100 / WIDTH])
        prev = grey
    return out, fps / step


def smooth(x):
    """Centred moving average over SMOOTH frames, shorter at the ends."""
    half = SMOOTH // 2
    return np.array([x[max(0, i - half) : i + half + 1].mean(axis=0) for i in range(len(x))])


def rms(x):
    return float(np.sqrt((np.linalg.norm(x, axis=1) ** 2).mean())) if len(x) else 0.0


path, start, end = sys.argv[1], float(sys.argv[2]), float(sys.argv[3])
m, fps = moves(path, start, end)
v = np.array(m).reshape(-1, 2)
path_ = np.cumsum(v, axis=0)
print(
    json.dumps(
        {
            "file": path,
            "start": start,
            "end": end,
            "fps": fps,
            "opencv": cv2.__version__,
            "velocity": round(rms(v - smooth(v)), 4),
            "trajectory": round(rms(path_ - smooth(path_)), 4),
            "moves": np.round(v, 4).tolist(),
        }
    )
)
