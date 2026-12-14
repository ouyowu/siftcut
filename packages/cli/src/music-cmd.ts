import { basename, resolve } from "node:path";
import { setMusic } from "@siftcut/core";

const clock = (s: number) => `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, "0")}`;

export async function musicCommand(manifest: string, songs: string[], opts: { lang?: string }) {
  const zh = opts.lang === "zh";
  const { songs: analysed, path } = await setMusic(manifest, songs.map((s) => resolve(s)));
  for (const [i, music] of analysed.entries()) {
    const loud = music.beats.filter((b) => b.energy >= 0.8);
    console.log(
      zh
        ? `${i + 1}. ${basename(music.file)}：${clock(music.durationSec)}，${music.bpm} BPM，${music.beats.length} 拍。最响的拍从 ${loud.length ? clock(loud[0]!.time) : "—"} 开始。`
        : `${i + 1}. ${basename(music.file)}: ${clock(music.durationSec)}, ${music.bpm} BPM, ${music.beats.length} beats. The loudest beats start at ${loud.length ? clock(loud[0]!.time) : "—"}.`,
    );
  }
  const total = analysed.reduce((s, m) => s + m.durationSec, 0);
  console.log(
    zh
      ? `共 ${clock(total)}，按这个顺序播放。只保存了节拍数据，音乐文件没有复制：${path}`
      : `${clock(total)} in all, played in this order. Only the beat data is saved; the songs are not copied: ${path}`,
  );
}
