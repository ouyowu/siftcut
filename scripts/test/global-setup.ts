import { ensureBeatModel } from "../../packages/core/src/music/beats.ts";
import { generateFixtures } from "../gen-fixtures.ts";

export default async function setup() {
  await generateFixtures();
  // The beat model (10 MB): `music`, `montage` and `go --music` tests run it on generated songs.
  await ensureBeatModel();
}
