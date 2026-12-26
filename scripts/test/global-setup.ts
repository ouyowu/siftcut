import { ensureBeatModel } from "../../packages/core/src/music/beats.ts";
import { VOICE_MODEL } from "../../packages/core/src/transcribe/voice.ts";
import { ensureModel } from "../../packages/core/src/util/model.ts";
import { generateFixtures } from "../gen-fixtures.ts";

export default async function setup() {
  await generateFixtures();
  // The beat model (10 MB): `music`, `montage` and `go --music` tests run it on generated songs.
  await ensureBeatModel();
  // The voice detector (2 MB): `transcribe` and `go`.
  await ensureModel(VOICE_MODEL);
}
