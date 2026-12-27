import { basename, resolve } from "node:path";
import { downloadPrinter } from "./progress.ts";
import { clock, readManifest, setMusic } from "@siftcut/core";

export async function musicCommand(manifest: string, songs: string[], opts: { lang?: string }) {
  const zh = opts.lang === "zh";
  // Read, not only looked for: a manifest that is there but cannot be read (empty, cut short) is no scan to add music to,
  // and the music.json beside it stays as it is.
  await readManifest(manifest);
  const download = downloadPrinter(zh ? "zh" : "en");
  const { songs: analysed, path } = await setMusic(manifest, songs.map((s) => resolve(s)), {
    log: (s) => console.error(s),
    onDownload: download,
    // One line per song as its analysis begins: several long songs take a while, and said nothing.
    onSong: (done, total, file) => { if (done < total) process.stderr.write(zh ? `  分析歌曲节拍 ${done + 1}/${total}：${basename(file)}\n` : `  finding the beats of song ${done + 1} of ${total}: ${basename(file)}\n`); },
  });
  for (const [i, music] of analysed.entries()) {
    const loud = music.beats.filter((b) => b.energy >= 0.8);
    console.log(
      zh
        ? `${i + 1}. ${basename(music.file)}：${clock(music.durationSec)}，${music.bpm} BPM，共 ${music.beats.length} 拍；最响的一段节拍从 ${loud.length ? clock(loud[0]!.time) : "—"} 开始。`
        : `${i + 1}. ${basename(music.file)}: ${clock(music.durationSec)}, ${music.bpm} BPM, ${music.beats.length} beats. The loudest beats start at ${loud.length ? clock(loud[0]!.time) : "—"}.`,
    );
  }
  const total = analysed.reduce((s, m) => s + m.durationSec, 0);
  console.log(
    zh
      ? `共 ${clock(total)}，已按顺序分析节拍，未改动剪辑表。请把原音乐文件留在原来的位置，不要移动或删除。\n${path}`
      : `${clock(total)} analysed in order. Beat data saved. Cut plan unchanged. Keep the original audio files in place.\n${path}`,
  );
}
