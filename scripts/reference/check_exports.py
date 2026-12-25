"""Checks exported timelines with tools that are not SiftCut's: Apple's FCPXML DTD (through xmllint), the
official OpenTimelineIO library, and its FCP 7 XML adapter for the Premiere files (compared with the .otio next to them);
the colour balance's CDL with OTIO's CMX 3600 adapter (.edl, against the .otio's clips and the .ccc) and OpenColorIO
(.ccc). Run it when the golden files in packages/core/test/golden/export change.

Dev-only, see colour_science_refs.py. The DTD is Apple's and not in the repo; Final Cut Pro includes it, and public
copies exist (e.g. CommandPost's src/extensions/cp/apple/fcpxml/dtd/FCPXMLv1_10.dtd). The same DTD check runs in
vitest when SIFTCUT_FCPXML_DTD names the file.
    .venv-ref/bin/pip install opentimelineio==0.17.0 otio-fcp-adapter==1.0.0 otio-cmx3600-adapter opencolorio==2.6.0
    .venv-ref/bin/python -I scripts/reference/check_exports.py <FCPXMLv1_10.dtd> <files or folders...>
"""

import re
import subprocess
import sys
from urllib.parse import unquote
from pathlib import Path

import opentimelineio as otio


def check_fcpxml(path, dtd):
    version = re.search(r'<fcpxml version="1\.(\d+)"', path.read_text()).group(1)
    dtd = re.sub(r"v1_\d+", f"v1_{version}", dtd)  # 1.11 with HDR clips: its DTD is next to 1.10's
    r = subprocess.run(["xmllint", "--noout", "--nonet", "--dtdvalid", dtd, str(path)], capture_output=True, text=True)
    return None if r.returncode == 0 else r.stderr.strip()


def file_offset(clip, t):
    """Seconds into the clip's file of a source time as SiftCut writes it (export/otio.ts sourceTime): OTIO's own real
    time, at the timeline's rate when the file's differs, half a timeline frame late so that Resolve's rounding lands on
    the wanted file frame (REPORT-RESOLVE-3)."""
    return t.to_seconds() - clip.available_range().start_time.to_seconds()


def check_otio(path):
    timeline = otio.adapters.read_from_file(str(path))
    lengths = [t.duration().to_seconds() for t in timeline.tracks]
    if max(lengths) - min(lengths) > 1e-6:
        return f"tracks have different lengths: {lengths}"
    for clip in timeline.find_clips():
        used, available = clip.trimmed_range(), clip.available_range()
        start = file_offset(clip, used.start_time)
        slack = 1 / used.start_time.rate  # the half frame, and the end rounded to whole timeline frames
        if start < -1e-6 or start + used.duration.to_seconds() > available.duration.to_seconds() + slack:
            return f"{clip.name} uses {used}, outside its file {available}"
        for marker in clip.markers:
            at = marker.marked_range.start_time.value - used.start_time.value
            if not -1e-6 <= at < used.duration.value:
                return f"a marker of {clip.name} is outside the clip"
    for track in timeline.tracks:
        for item in track:
            if isinstance(item, otio.schema.Transition):
                track.trimmed_range_of_child(item)  # raises when it does not fit between its neighbours
    clips, markers = list(timeline.find_clips()), sum(len(c.markers) for c in timeline.find_clips())
    transitions = sum(isinstance(i, otio.schema.Transition) for t in timeline.tracks for i in t)
    print(f"      {lengths[0]:.3f}s, {len(clips)} clips, {markers} markers, {transitions} transitions")
    return None


def check_xml(path):
    """Premiere XML read by another implementation must play the same ranges as the .otio of the same timeline."""
    xml = otio.adapters.read_from_file(str(path), adapter_name="fcp_xml")
    reference = path.with_suffix(".otio")
    if not reference.exists():
        return f"no {reference.name} to compare with"
    ref = otio.adapters.read_from_file(str(reference))
    frame = 1 / ref.global_start_time.rate
    clips = lambda track: [c for c in track if isinstance(c, otio.schema.Clip)]
    dissolves = lambda track: [(round(c.in_offset.to_seconds(), 6), round(c.out_offset.to_seconds(), 6)) for c in track if isinstance(c, otio.schema.Transition)]
    got, want = clips(xml.video_tracks()[0]), clips(ref.video_tracks()[0])
    if dissolves(xml.video_tracks()[0]) != dissolves(ref.video_tracks()[0]):
        return f"dissolves {dissolves(xml.video_tracks()[0])}, not {dissolves(ref.video_tracks()[0])}"
    if [c.name for c in got] != [c.name for c in want]:
        return "the video clips differ from the .otio"
    for a, b in zip(got, want):
        start = lambda c: c.trimmed_range().start_time.to_seconds() - c.available_range().start_time.to_seconds()
        start_ref = lambda c: file_offset(c, c.trimmed_range().start_time)
        if abs(a.trimmed_range().duration.to_seconds() - b.trimmed_range().duration.to_seconds()) > 1e-6:
            return f"{a.name} is {a.trimmed_range().duration.to_seconds()}s, not {b.trimmed_range().duration.to_seconds()}s"
        if abs(start(a) - start_ref(b)) > frame:
            return f"{a.name} starts at {start(a)}s of its file, not {start_ref(b)}s"
        if unquote(a.media_reference.target_url.split("/")[-1]) != unquote(b.media_reference.target_url.split("/")[-1]):
            return f"{a.name} points at another file"
    if len(xml.tracks.markers) != sum(len(c.markers) for c in want):
        return f"{len(xml.tracks.markers)} markers, not {sum(len(c.markers) for c in want)}"
    longest = max(t.duration().to_seconds() for t in xml.tracks)
    print(f"      {longest:.3f}s, {len(got)} clips, {len(xml.audio_tracks())} audio tracks, {len(xml.tracks.markers)} markers")
    return None


def ccc_slopes(path):
    """Slope per id, as OpenColorIO reads the collection (it refuses a malformed one)."""
    import PyOpenColorIO as ocio

    group = ocio.CDLTransform.CreateGroupFromFile(str(path))
    out = {}
    for t in group:
        if t.getOffset() != [0, 0, 0] or t.getPower() != [1, 1, 1] or t.getSat() != 1:
            raise ValueError(f"{t.getID()}: only a slope is expected")
        out[t.getID()] = t.getSlope()
    return out


def check_ccc(path):
    slopes = ccc_slopes(path)
    print(f"      {len(slopes)} corrections")
    return None


def check_edl(path):
    """Every event's CDL must be its clip's in the .ccc, at the record times of that clip in the .otio."""
    edl = otio.adapters.read_from_file(str(path), adapter_name="cmx_3600", rate=float(otio.adapters.read_from_file(str(path.with_name("timeline.otio"))).global_start_time.rate))
    ref = otio.adapters.read_from_file(str(path.with_name("timeline.otio")))
    slopes = ccc_slopes(path.with_suffix(".ccc"))
    placed = {}
    for track in ref.video_tracks():
        for clip in track.find_clips():
            placed.setdefault(clip.media_reference.target_url.split("/")[-1], []).append(round(track.range_of_child(clip).start_time.to_seconds(), 3))
    events = list(edl.find_clips())
    for clip in events:
        cdl = clip.metadata.get("cdl")
        if not cdl:
            return f"{clip.name} has no ASC_SOP"
        if max(abs(a - b) for a, b in zip(cdl["asc_sop"]["slope"], slopes[clip.name])) > 1e-5:
            return f"{clip.name}: slope {cdl['asc_sop']['slope']}, not the .ccc's {slopes[clip.name]}"
        at = round(edl.tracks[0].range_of_child(clip).start_time.to_seconds(), 3)
        if not any(abs(at - p) < 0.05 for p in placed.get(clip.name, [])):
            return f"{clip.name} at {at}s, but the timeline plays it at {placed.get(clip.name)}"
    print(f"      {len(events)} events, every one with its clip's CDL, at its place in the timeline")
    return None


dtd, *targets = sys.argv[1:]
files = sorted(f for t in map(Path, targets) for f in (t.iterdir() if t.is_dir() else [t]) if f.suffix in (".fcpxml", ".otio", ".xml", ".edl", ".ccc"))
failed = 0
for f in files:
    print(f"{f.name}")
    error = {".fcpxml": lambda: check_fcpxml(f, dtd), ".otio": lambda: check_otio(f), ".xml": lambda: check_xml(f), ".edl": lambda: check_edl(f), ".ccc": lambda: check_ccc(f)}[f.suffix]()
    print(f"  {'ok' if error is None else 'FAILED: ' + error}")
    failed += error is not None
print(f"\n{len(files) - failed} of {len(files)} files are valid")
sys.exit(1 if failed or not files else 0)
