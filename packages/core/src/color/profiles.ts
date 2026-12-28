import type { Localized } from "../presets/schema.ts";
import type { CurveId } from "./curves.ts";
import type { GamutId } from "./gamuts.ts";
import type { HdrMethod } from "./hdr.ts";

/**
 * How footage was recorded. `formula` profiles are converted from the manufacturer's published math;
 * `official-lut` profiles have no published formula, so the user points SiftCut at the manufacturer's
 * own .cube file (downloaded from their site) and SiftCut applies it, then the look.
 */
export interface InputProfile {
  id: string;
  brand: string;
  name: Localized;
  support: "formula" | "official-lut" | "none";
  curve?: CurveId;
  gamut?: GamutId;
  /** HLG / PQ only: how the profile is converted (hdr.ts) instead of the log path. */
  hdr?: HdrMethod;
  /** Where to get the official LUT, for `official-lut` profiles. */
  officialLutHint?: Localized;
}

const p = (id: string, brand: string, en: string, zh: string, curve: CurveId, gamut: GamutId): InputProfile => ({
  id,
  brand,
  name: { en, zh },
  support: "formula",
  curve,
  gamut,
});

const official = (id: string, brand: string, en: string, zh: string, hintEn: string, hintZh: string): InputProfile => ({
  id,
  brand,
  name: { en, zh },
  support: "official-lut",
  officialLutHint: { en: hintEn, zh: hintZh },
});

export const INPUT_PROFILES: readonly InputProfile[] = [
  { id: "rec709", brand: "Any", name: { en: "Standard (Rec.709, not log)", zh: "普通画面（Rec.709，非 Log）" }, support: "none" },
  p("sony-slog3-sgamut3cine", "Sony", "Sony S-Log3 / S-Gamut3.Cine", "索尼 S-Log3 / S-Gamut3.Cine", "slog3", "sgamut3cine"),
  p("sony-slog3-sgamut3", "Sony", "Sony S-Log3 / S-Gamut3", "索尼 S-Log3 / S-Gamut3", "slog3", "sgamut3"),
  official("sony-slog2", "Sony", "Sony S-Log2", "索尼 S-Log2", "Sony's S-Log2 to 709 LUT from the Sony support site", "索尼官网下载 S-Log2 转 709 的 LUT"),
  p("panasonic-vlog", "Panasonic", "Panasonic V-Log / V-Gamut", "松下 V-Log / V-Gamut", "vlog", "vgamut"),
  p("canon-clog3", "Canon", "Canon Log 3 / Cinema Gamut", "佳能 Canon Log 3 / Cinema Gamut", "clog3", "cinemagamut"),
  official("canon-clog2", "Canon", "Canon Log 2", "佳能 Canon Log 2", "Canon's lookup tables from the Canon support site", "佳能官网下载对应的 LUT"),
  p("fujifilm-flog", "Fujifilm", "Fujifilm F-Log / F-Gamut", "富士 F-Log / F-Gamut", "flog", "rec2020"),
  p("fujifilm-flog2", "Fujifilm", "Fujifilm F-Log2 / F-Gamut", "富士 F-Log2 / F-Gamut", "flog2", "rec2020"),
  p("nikon-nlog", "Nikon", "Nikon N-Log", "尼康 N-Log", "nlog", "rec2020"),
  p("apple-log", "Apple", "Apple Log (iPhone)", "苹果 Apple Log（iPhone）", "applelog", "rec2020"),
  p("dji-dlog", "DJI", "DJI D-Log / D-Gamut", "大疆 D-Log / D-Gamut", "dlog", "dgamut"),
  p("dji-dlog2", "DJI", "DJI D-Log 2 / D-Gamut 2", "大疆 D-Log 2 / D-Gamut 2", "dlog2", "dgamut2"),
  official("dji-dlog-m", "DJI", "DJI D-Log M", "大疆 D-Log M", "DJI's D-Log M to Rec.709 LUT from the product's download page", "大疆官网对应机型的下载页里有 D-Log M 转 Rec.709 的 LUT"),
  p("arri-logc3", "ARRI", "ARRI LogC3 / AWG3 (EI 800)", "ARRI LogC3 / AWG3（EI 800）", "logc3", "awg3"),
  p("arri-logc4", "ARRI", "ARRI LogC4 / AWG4", "ARRI LogC4 / AWG4", "logc4", "awg4"),
  p("red-log3g10", "RED", "RED Log3G10 / REDWideGamutRGB", "RED Log3G10 / REDWideGamutRGB", "log3g10", "rwg"),
  p("bmd-film-gen5", "Blackmagic", "Blackmagic Film Gen 5", "Blackmagic Film 第 5 代", "bmdfilm5", "bmdwg5"),
  official("gopro-protune-flat", "GoPro", "GoPro Protune Flat / Log", "GoPro Protune 平淡 / Log", "GoPro's official LUT for your model", "GoPro 官网对应机型的 LUT"),
  official("insta360-ilog", "Insta360", "Insta360 I-Log", "影石 Insta360 I-Log", "Insta360's official LUT for your model", "Insta360 官网对应机型的 LUT"),
  { ...p("hlg", "Any", "HLG straight from the camera (phones, DJI, Sony)", "HLG 相机原片（手机、大疆、索尼）", "hlg", "rec2020"), hdr: "scene-light" },
  { ...p("hlg-graded", "Any", "HLG that has already been graded", "调过色的 HLG", "hlg", "rec2020"), hdr: "bt2446a" },
  { ...p("pq", "Any", "HDR10 / PQ", "HDR10 / PQ", "pq", "rec2020"), hdr: "bt2446a" },
];

export function getProfile(id: string): InputProfile {
  const p = INPUT_PROFILES.find((x) => x.id === id);
  if (!p) throw new Error(`unknown color profile "${id}" (known: ${INPUT_PROFILES.map((x) => x.id).join(", ")})`);
  return p;
}
