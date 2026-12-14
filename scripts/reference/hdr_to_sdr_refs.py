"""Reference values for SiftCut's HLG / PQ -> Rec.709 conversions.

HLG EOTF (with the OOTF), PQ EOTF and the gamut matrix come from colour-science. Method A is written here
directly from Report ITU-R BT.2446-1, tables 2 and 3 (colour-science does not implement it), separately from
SiftCut's TypeScript. The scene-light conversion uses colour-science's HLG and BT.709 OETFs, with the gain of
Report ITU-R BT.2408-9 section 5.1.4.1 and the spline of its Annex 5 (on the SDR signal of the largest channel).

Dev-only, see colour_science_refs.py. Regenerate with:
    .venv-ref/bin/python -I scripts/reference/hdr_to_sdr_refs.py > packages/core/test/data/hdr-to-sdr-reference.json
"""

import json
import warnings

import colour
import numpy as np

warnings.filterwarnings("ignore")

L_HDR, L_SDR = 1000.0, 100.0
M_2020_TO_709 = colour.matrix_RGB_to_RGB(
    colour.RGB_COLOURSPACES["ITU-R BT.2020"], colour.RGB_COLOURSPACES["ITU-R BT.709"], chromatic_adaptation_transform=None
)

# Signal RGB: greys, then skin, orange wall, red cloth, yellow, green, blue, bright warm white.
SIGNALS = [[v, v, v] for v in (0.05, 0.2, 0.38, 0.5, 0.65, 0.75, 0.85, 0.95, 1.0)] + [
    [0.62, 0.52, 0.46],
    [0.66, 0.5, 0.4],
    [0.6, 0.3, 0.28],
    [0.75, 0.7, 0.4],
    [0.4, 0.55, 0.38],
    [0.3, 0.35, 0.6],
    [0.88, 0.85, 0.8],
]


def rho(peak):
    return 1 + 32 * (peak / 10000) ** (1 / 2.4)


def method_a(nits):
    """Display light (cd/m2, BT.2020) -> SDR R'G'B' (BT.2020, gamma 2.4)."""
    r, g, b = (np.clip(nits, 0, L_HDR) / L_HDR) ** (1 / 2.4)
    y = 0.2627 * r + 0.6780 * g + 0.0593 * b
    yp = np.log(1 + (rho(L_HDR) - 1) * y) / np.log(rho(L_HDR))
    if yp <= 0.7399:
        yc = 1.0770 * yp
    elif yp < 0.9909:
        yc = -1.1510 * yp**2 + 2.7811 * yp - 0.6302
    else:
        yc = 0.5 * yp + 0.5
    y_sdr = (rho(L_SDR) ** yc - 1) / (rho(L_SDR) - 1)
    f = y_sdr / (1.1 * y)
    cb = f * (b - y) / 1.8814
    cr = f * (r - y) / 1.4746
    y_tmo = y_sdr - max(0.1 * cr, 0)
    return np.array([y_tmo + 1.4746 * cr, y_tmo - 0.16455 * cb - 0.57135 * cr, y_tmo + 1.8814 * cb])


def to_rec709(rgb2020):
    linear = M_2020_TO_709 @ np.clip(rgb2020, 0, 1) ** 2.4
    return np.clip(linear, 0, 1) ** (1 / 2.4)


GAIN = float(colour.models.oetf_inverse_BT2100_HLG(0.75) / colour.models.oetf_inverse_BT709(1.0))
PEAK = float(colour.models.oetf_BT709(1 / GAIN))


def annex5_knee(v):
    max_lum = 1 / PEAK
    ks = 1.5 * max_lum - 0.5
    e1 = min(v / PEAK, 1)
    if e1 < ks:
        return v
    t = (e1 - ks) / (1 - ks)
    p = (2 * t**3 - 3 * t**2 + 1) * ks + (t**3 - 2 * t**2 + t) * (1 - ks) + (-2 * t**3 + 3 * t**2) * max_lum
    return p * PEAK


def scene_light(signal):
    scene = np.asarray(colour.models.oetf_inverse_BT2100_HLG(np.array(signal)))
    light = np.maximum(M_2020_TO_709 @ scene, 0) / GAIN
    m = light.max()
    scaled = light * (colour.models.oetf_inverse_BT709(annex5_knee(float(colour.models.oetf_BT709(m)))) / m)
    return np.clip(colour.models.oetf_BT709(scaled), 0, 1).tolist()


def case(signal, eotf):
    nits = np.asarray(eotf(np.array(signal)), dtype=float)
    return {"signal": signal, "nits": nits.tolist(), "rec709": to_rec709(method_a(nits)).tolist()}


print(
    json.dumps(
        {
            "generator": f"colour-science {colour.__version__} + BT.2446-1 Method A (tables 2-3) + BT.2408-9 scene light",
            "notes": "signal = non-linear RGB 0-1 (BT.2020); nits = display light on a 1000 cd/m2 display; rec709 = gamma 2.4 signal, clipped to 0-1.",
            "sceneGain": GAIN,
            "hlgScene": [{"signal": s, "rec709": scene_light(s)} for s in SIGNALS],
            "hlg": [case(s, lambda x: colour.models.eotf_BT2100_HLG(x, L_B=0, L_W=1000)) for s in SIGNALS],
            "pq": [case([v * 0.75 for v in s], colour.models.eotf_ST2084) for s in SIGNALS],
        },
        indent=1,
    )
)
