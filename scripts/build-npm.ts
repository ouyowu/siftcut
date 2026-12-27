/**
 * Builds the installable package into dist/npm/: one bundled file (CLI + core + their dependencies) plus the review
 * page, so `npm install -g siftcut` needs nothing from this repo. ffmpeg, ffprobe and whisper.cpp stay separate
 * installs (`siftcut doctor` checks them). Does not publish: `cd dist/npm && npm pack` makes a file to install from.
 *
 *   pnpm build:npm
 */
import { build } from "esbuild";
import { chmod, copyFile, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { VERSION } from "../packages/core/src/index.ts";

const ROOT = join(import.meta.dirname, "..");
const OUT = join(ROOT, "dist", "npm");
const BIN = join(OUT, "siftcut.mjs");
const core = JSON.parse(await readFile(join(ROOT, "packages/core/package.json"), "utf8")) as { dependencies: Record<string, string> };
const RUNTIME_DEPENDENCIES = { "@huggingface/transformers": core.dependencies["@huggingface/transformers"]!, "onnxruntime-node": core.dependencies["onnxruntime-node"]!, "opencc-js": core.dependencies["opencc-js"]! };

await rm(OUT, { recursive: true, force: true });
await mkdir(OUT, { recursive: true });
const result = await build({
  metafile: true,
  entryPoints: [join(ROOT, "packages/cli/src/index.ts")],
  outfile: BIN,
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node20",
  legalComments: "external",
  // Native code (ONNX Runtime, sharp), loaded only by `siftcut tag` and `siftcut music`, and OpenCC's 6 MB of
  // dictionaries (`export --taiwan`): installed by npm as dependencies.
  external: Object.keys(RUNTIME_DEPENDENCIES),
  logLevel: "warning",
});

// The entry's own hashbang runs tsx from source; the bundle is plain JavaScript. CommonJS dependencies bundled into
// an ES module still call require() for Node's built-ins, so it is provided.
const code = (await readFile(BIN, "utf8")).replace(/^#!.*\n/, "");
await writeFile(BIN, `#!/usr/bin/env node\nimport { createRequire as __siftcutRequire } from "node:module";\nconst require = __siftcutRequire(import.meta.url);\n${code}`);
await chmod(BIN, 0o755);

// The licences of the packages bundled into siftcut.mjs (commander, zod, the MCP SDK and theirs): most MIT packages
// carry no /*! comment, so esbuild's LEGAL.txt misses them.
const packages = new Set<string>();
for (const input of Object.keys(result.metafile.inputs)) {
  const m = /^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//.exec(input);
  if (m) packages.add(join(ROOT, m[1]!));
}
const notices: string[] = [];
for (const dir of [...packages].sort()) {
  const pkg = JSON.parse(await readFile(join(dir, "package.json"), "utf8")) as { name: string; version: string; license?: string };
  const file = (await readdir(dir)).find((f) => /^(licen[cs]e|copying)/i.test(f));
  notices.push(`${pkg.name} ${pkg.version} (${pkg.license ?? "see below"})\n\n${file ? (await readFile(join(dir, file), "utf8")).trim() : "No licence file in the package."}`);
}
await writeFile(join(OUT, "THIRD-PARTY-NOTICES.txt"), `Packages bundled into siftcut.mjs, with their licences.\n\n${notices.join(`\n\n${"-".repeat(72)}\n\n`)}\n`);

await copyFile(join(ROOT, "packages/cli/src/review-page.html"), join(OUT, "review-page.html"));
for (const f of ["README.md", "LICENSE"]) await copyFile(join(ROOT, f), join(OUT, f));
await writeFile(
  join(OUT, "package.json"),
  `${JSON.stringify(
    {
      name: "siftcut",
      version: VERSION,
      description: "Local-first AI rough cuts of talking-head videos and vlogs, as timelines for DaVinci Resolve and Final Cut Pro (a Premiere Pro XML is written, not yet opened in Premiere)",
      type: "module",
      bin: { siftcut: "siftcut.mjs" },
      dependencies: RUNTIME_DEPENDENCIES,
      files: ["siftcut.mjs", "siftcut.mjs.LEGAL.txt", "THIRD-PARTY-NOTICES.txt", "review-page.html"],
      engines: { node: ">=20" },
      license: "AGPL-3.0-or-later",
      homepage: "https://www.siftcut.app",
      repository: { type: "git", url: "git+https://github.com/ouyowu/siftcut.git" },
      bugs: { url: "https://github.com/ouyowu/siftcut/issues" },
      keywords: ["video", "rough cut", "davinci resolve", "final cut pro", "premiere", "whisper", "mcp"],
    },
    null,
    2,
  )}\n`,
);
console.log(`built ${OUT}`);
