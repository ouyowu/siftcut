# Contributing

Thanks for trying SiftCut. The most useful contributions right now:

- **Import reports.** Export a timeline from your own footage and open it in DaVinci Resolve, Premiere Pro or Final Cut
  Pro. What came through, what did not (clips, lengths, music, fades, dissolves, markers)? Use the "Editor import report"
  issue form.
- **Bug reports** with the command you ran, what you expected and what happened, plus `siftcut doctor` output. Please
  do not attach footage; a contact sheet or a `manifest.json` is usually enough.

## Code

```sh
pnpm install
pnpm typecheck
pnpm test      # builds generated test footage on first run (needs ffmpeg)
```

Read [`CLAUDE.md`](CLAUDE.md) first: it is the map of the code and its hard rules (TypeScript / Node only, external
tools spawned with argument arrays, rational time maths, zod schemas at every boundary, `packages/core` never prints).
Every change comes with tests; user docs change in English (`docs/`) and Chinese (`docs/zh/`) together.

By contributing you agree that your contribution is licensed under AGPL-3.0-or-later, and that the maintainer may also
offer it under a commercial licence.
