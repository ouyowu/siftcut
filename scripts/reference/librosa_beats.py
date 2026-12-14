"""Reference values for SiftCut's beat tracking (packages/core/src/music/beats.ts).

- logMel: Beat This!'s input for a fixed sweep, computed with librosa (centred, reflect-padded Hann frames, magnitude
  / sqrt(n_fft), Slaney mel filters without area normalisation from 30 Hz to 11 kHz, log1p(1000 x)). The filters equal
  torchaudio's MelScale that Beat This! was trained with (checked against its filterbank, within 1.2e-5).
- track: librosa.beat.beat_track(onset_envelope=..., trim=False) at 50 frames a second, on beat probabilities made
  here: a steady 126 BPM pulse with noise, and one whose off-beats are nearly as strong.

Dev-only, see colour_science_refs.py. Regenerate with:
    .venv-ref/bin/python -I scripts/reference/librosa_beats.py > packages/core/test/data/librosa-beats-reference.json
"""

import json

import librosa
import numpy as np

SR, N_FFT, HOP, FPS = 22050, 1024, 441, 50


def sweep():
    """0.4 s, 200 Hz to 4 kHz and back down at half the level; the TypeScript test makes the same."""
    n = np.arange(int(0.4 * SR))
    t = n / SR
    return (0.5 * np.sin(2 * np.pi * (200 * t + 4750 * t * t)) + 0.2 * np.sin(2 * np.pi * 3000 * t)).astype(np.float32)


def log_mel(y):
    mag = np.abs(librosa.stft(y, n_fft=N_FFT, hop_length=HOP, window="hann", center=True, pad_mode="reflect")) / np.sqrt(N_FFT)
    fb = librosa.filters.mel(sr=SR, n_fft=N_FFT, n_mels=128, fmin=30, fmax=11000, htk=False, norm=None)
    return np.log1p(1000 * (fb @ mag)).T


def pulse(seed, offbeat):
    rng = np.random.default_rng(seed)
    n = 30 * FPS
    act = rng.uniform(0, 0.05, n)
    period = 60 * FPS / 126
    for k in range(int(n / period)):
        i = int(round(0.3 * FPS + k * period))
        if i < n:
            act[i] = 0.9
        j = int(round(0.3 * FPS + (k + 0.5) * period))
        if j < n:
            act[j] = max(act[j], offbeat)
    return np.round(act, 4)


def track(act):
    bpm, beats = librosa.beat.beat_track(onset_envelope=act, sr=SR, hop_length=HOP, trim=False)
    return {"activation": act.tolist(), "bpm": float(np.atleast_1d(bpm)[0]), "frames": [int(b) for b in beats]}


print(
    json.dumps(
        {
            "generator": f"librosa {librosa.__version__}",
            "logMel": np.round(log_mel(sweep()), 5).tolist(),
            "track": {"steady": track(pulse(1, 0.0)), "offbeats": track(pulse(2, 0.6))},
        }
    )
)
