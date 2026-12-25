/**
 * Cameras whose rotation mark (the file's display matrix) cannot be trusted: applied, as every player and editor does,
 * it laid upright pictures on their side.
 *
 * DJI Osmo Nano: on one five-day shoot (238 clips, 151 from this camera) 8 of its clips carried a mark (±90° or 180°).
 * The picture as stored was upright in 6 of them, people and price tags the right way up, and turned over by the
 * mark; the other 2 look straight down, where no way is up. Most of the 8 were shot pointing down, where a camera's
 * sense of which way it is held fails. The same shoot's 3 marked iPhone clips were right. So the mark is doubted for
 * this camera only, and nothing is turned back by itself: one shoot is not enough to know it is always wrong.
 */
const UNSURE = [/\bDJI Osmo Nano\b/i];

/** Is this camera's rotation mark one that has laid upright pictures on their side? */
export const rotationMarkUnsure = (camera: string | null): boolean => !!camera && UNSURE.some((re) => re.test(camera));
