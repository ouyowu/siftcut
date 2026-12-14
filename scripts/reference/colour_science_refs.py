"""Reference values for SiftCut's colour module, computed with colour-science.

Dev-only: not part of SiftCut (which stays TypeScript). Regenerate with:
    python3 -m venv .venv-ref && .venv-ref/bin/pip install colour-science==0.4.7
    .venv-ref/bin/python -I scripts/reference/colour_science_refs.py > packages/core/test/data/colour-science-reference.json
"""

import json
import warnings

import colour
import numpy as np

warnings.filterwarnings("ignore")

SIGNALS = [round(x, 4) for x in np.linspace(0.02, 0.98, 25)]


def series(f):
    return [[s, float(f(s))] for s in SIGNALS]


# Curves whose colour-science decoder takes `in_normalised_code_value`:
#   codeValue = input is 10-bit code value / 1023; ire = input is legal-range normalised (64 -> 0, 940 -> 1).
FLAGGED = {
    "slog3": colour.models.log_decoding_SLog3,
    "vlog": colour.models.log_decoding_VLog,
    "clog3": colour.models.log_decoding_CanonLog3,
    "flog": colour.models.log_decoding_FLog,
    "flog2": colour.models.log_decoding_FLog2,
    "nlog": colour.models.log_decoding_NLog,
}

# Curves that colour-science defines only as the raw formula (no statement about levels).
RAW = {
    "logc3": colour.models.log_decoding_ARRILogC3,
    "logc4": colour.models.log_decoding_ARRILogC4,
    "applelog": colour.models.log_decoding_AppleLogProfile,
    "dlog": colour.models.log_decoding_DJIDLog,
    "log3g10": colour.models.log_decoding_Log3G10,
    "bmdfilm5": colour.models.oetf_inverse_BlackmagicFilmGeneration5,
}

GAMUTS = {
    "rec709": "ITU-R BT.709",
    "rec2020": "ITU-R BT.2020",
    "sgamut3": "S-Gamut3",
    "sgamut3cine": "S-Gamut3.Cine",
    "vgamut": "V-Gamut",
    "awg3": "ARRI Wide Gamut 3",
    "awg4": "ARRI Wide Gamut 4",
    "cinemagamut": "Cinema Gamut",
    "dgamut": "DJI D-Gamut",
    "rwg": "REDWideGamutRGB",
    "bmdwg5": "Blackmagic Wide Gamut",
}

out = {
    "generator": f"colour-science {colour.__version__}",
    "notes": "Decoded values are scene linear with 18% grey = 0.18 (out_reflection=True). hlg is BT.2100 inverse OETF (0-1); pq is ST 2084 EOTF in nits.",
    "codeValue": {k: series(lambda s, f=f: f(s, in_normalised_code_value=True)) for k, f in FLAGGED.items()},
    "ire": {k: series(lambda s, f=f: f(s, in_normalised_code_value=False)) for k, f in FLAGGED.items()},
    "raw": {k: series(f) for k, f in RAW.items()},
    "hlg": series(colour.models.oetf_inverse_BT2100_HLG),
    "pq": series(colour.models.eotf_ST2084),
    "gamuts": {k: np.asarray(colour.RGB_COLOURSPACES[v].matrix_RGB_to_XYZ).round(10).flatten().tolist() for k, v in GAMUTS.items()},
    "gamutWhites": {k: list(colour.RGB_COLOURSPACES[v].whitepoint) for k, v in GAMUTS.items()},
}
print(json.dumps(out, indent=1))
