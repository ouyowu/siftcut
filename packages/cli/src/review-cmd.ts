import { generatedFile } from "./generated-file.ts";
import { createReadStream } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { basename, dirname, join } from "node:path";
import { clipShots, editPlan, exportCutPlan, loadReview, makeReviewCopies, readManifest, resolveFolders, reviewModel, run, saveReviewedPlan, type CutPlan, type ProgressEvent, type ReviewEdit, type WordsRequest } from "@siftcut/core";

export function reviewPort(value: string): number {
  if (!/^\d+$/.test(value) || Number(value) > 65535) throw new Error("--port must be an integer from 0 to 65535 (0 picks a free port).");
  return Number(value);
}

/**
 * `siftcut review`: a page in the browser to go through the cut line by line. Serves only this computer
 * (127.0.0.1). Every change is checked and written to cut_plan.json at once; undo goes back one change at a time.
 */
export async function reviewCommand(manifestPath: string, opts: { port: string; open: boolean; lang?: string }) {
  const zh = opts.lang === "zh";
  let port = reviewPort(opts.port);
  const onProgress = (e: ProgressEvent) => {
    if (e.type === "progress" && e.stage === "review") process.stderr.write(`\r  ${zh ? "审片副本" : "review copies"} ${e.done}/${e.total}`.padEnd(40));
  };
  console.log(zh ? "正在工作目录里准备浏览器审片副本，已有且没有过期的副本直接复用…" : "Preparing browser copies in the work folder, reusing current copies...");
  const { files, warnings } = await makeReviewCopies(manifestPath, { onProgress });
  process.stderr.write("\n");
  for (const w of warnings) console.log(`warning ${w}`);

  const name = basename((await readManifest(manifestPath)).footageDir);
  const page = await readFile(new URL("./review-page.html", import.meta.url), "utf8");
  let state = await loadReview(manifestPath);
  const undo: CutPlan[] = [];
  const payload = async () => ({
    name,
    model: reviewModel(state.plan, state.context, await clipShots(state.context, state.workDir)),
    problems: state.problems.map((p) => `${p.at}: ${p.message}`),
    media: Object.fromEntries([...files.keys()].map((id) => [id, `/media/${encodeURIComponent(id)}`])),
    canUndo: undo.length > 0,
  });
  const change = async (next: CutPlan, original: CutPlan) => {
    await saveReviewedPlan(manifestPath, next, original);
    state = { ...state, plan: next };
  };

  let pending = Promise.resolve();
  const server = createServer(async (req, res) => {
    let release: (() => void) | undefined;
    try {
      const { host, origin } = req.headers;
      // Port 80 is the one a browser may leave out: the address printed below has it, Host and Origin may not.
      const name = port === 80 ? host?.replace(/:80$/, "") : host?.endsWith(`:${port}`) ? host.slice(0, -`:${port}`.length) : undefined;
      if ((name !== "127.0.0.1" && name !== "localhost") ||
          (origin !== undefined && origin !== `http://${host}` && !(port === 80 && origin === `http://${name}`)) ||
          req.headers["sec-fetch-site"] === "cross-site")
        return json(res, 403, { error: `Not allowed. Open http://127.0.0.1:${port}/ in a browser on this computer.` });
      const url = new URL(req.url ?? "/", "http://localhost");
      if (req.method === "GET" && url.pathname === "/") return send(res, 200, "text/html; charset=utf-8", page);
      // Read the request before queuing so a slow upload cannot block the review page.
      const post = req.method === "POST";
      if (post && req.headers["content-type"]?.split(";")[0]?.trim().toLowerCase() !== "application/json")
        return json(res, 403, { error: "Not allowed." });
      const body = post ? JSON.parse((await readBody(req)) || "{}") : null;
      if (post || url.pathname === "/api/review") {
        const previous = pending;
        pending = new Promise<void>((done) => { release = done; });
        await previous;
      }
      if (req.method === "GET" && url.pathname === "/api/review") {
        // Pick up changes made outside the page (plan --force, the AI director, a text editor).
        const fresh = await loadReview(manifestPath);
        if (JSON.stringify(fresh.plan) !== JSON.stringify(state.plan)) undo.length = 0;
        state = fresh;
        return json(res, 200, await payload());
      }
      if (req.method === "GET" && url.pathname.startsWith("/sheet/")) {
        const clip = state.context.manifest.clips.find((c) => c.id === decodeURIComponent(url.pathname.slice("/sheet/".length)));
        if (!clip?.contactSheet) return json(res, 404, { error: "No contact sheet for that clip." });
        const file = await generatedFile(state.workDir, "contact", join(state.workDir, clip.contactSheet.file), ".jpg");
        res.writeHead(200, { "content-type": "image/jpeg", "cache-control": "no-store" });
        return void createReadStream(file).on("error", () => res.destroy()).pipe(res);
      }
      if (req.method === "GET" && url.pathname.startsWith("/media/")) {
        const file = files.get(decodeURIComponent(url.pathname.slice("/media/".length)));
        return file ? await media(req, res, await generatedFile(state.workDir, "review", file, ".mp4")) : json(res, 404, { error: "No review copy of that clip." });
      }
      if (post) {
        if (url.pathname === "/api/edit") {
          const original = state.plan;
          const next = await editPlan(original, state.context, state.workDir, body as ReviewEdit | WordsRequest);
          await change(next, original);
          undo.push(original);
          return json(res, 200, await payload());
        }
        if (url.pathname === "/api/undo") {
          const previous = undo.at(-1);
          if (previous) {
            await change(previous, state.plan);
            undo.pop();
          }
          return json(res, 200, await payload());
        }
        if (url.pathname === "/api/export") {
          const r = await exportCutPlan(manifestPath, { preview: false, resolve: resolveFolders() });
          // What the command line says with its exit code (0 pass, 2 draft) the page has to say in words.
          const file = r.files.find((f) => basename(f) === "preflight.json") ?? join(dirname(r.files[0] ?? manifestPath), "preflight.json");
          const preflight = { status: r.preflight.status, exitCode: r.preflight.exitCode, file, gaps: [...r.preflight.invalid, ...r.preflight.gaps].map((g) => `${g.at}: ${g.message}`) };
          return json(res, 200, { files: r.files, warnings: r.warnings.map((w) => w.message), preflight });
        }
      }
      json(res, 404, { error: "Not found." });
    } catch (e) {
      json(res, 400, { error: (e as Error).message });
    } finally {
      release?.();
    }
  });
  await new Promise<void>((resolve, reject) =>
    server
      .once("error", (e: NodeJS.ErrnoException) => {
        const busy = e.code === "EADDRINUSE";
        if (!busy && e.code !== "EPERM" && e.code !== "EACCES") return reject(e);
        // Ports below 1024 need an administrator on most systems: offer a free one instead of the same command again.
        const low = !busy && port > 0 && port < 1024;
        const retry = `siftcut review ${JSON.stringify(manifestPath)}${busy || low ? " --port 0" : ""}${zh ? " --lang zh" : ""}`;
        reject(new Error(zh
          ? `${e.message}。审片页未启动，剪辑表已保留。${busy ? "请换用空闲端口重试" : low ? `1024 以下的端口（${port}）需要管理员权限，请换用空闲端口重试` : "请在允许本地监听的终端重试"}：${retry}`
          : `${e.message}. Review page did not start. Cut plan kept. ${busy ? "Use a free port" : low ? `Ports below 1024 (${port}) need an administrator; use a free port` : "Retry in a terminal that allows local listening"}: ${retry}`, { cause: e }));
      })
      .listen(port, "127.0.0.1", resolve),
  );
  const bound = server.address();
  if (bound && typeof bound !== "string") port = bound.port;
  const address = `http://127.0.0.1:${port}/`;
  console.log(zh ? `审片页：${address} （按 Ctrl+C 停止；每次修改都已保存到 cut_plan.json）` : `Review page: ${address}  (Ctrl+C to stop; every change is already saved to cut_plan.json)`);
  if (opts.open && (process.platform === "darwin" || process.platform === "linux")) {
    await run(process.platform === "darwin" ? "open" : "xdg-open", [address]).catch(() => console.log(zh ? "请在浏览器中打开上面的地址。" : "Open the address above in your browser."));
  }
}

function send(res: ServerResponse, code: number, type: string, body: string) {
  res.writeHead(code, { "content-type": type, "cache-control": "no-store" });
  res.end(body);
}
const json = (res: ServerResponse, code: number, value: unknown) => send(res, code, "application/json", JSON.stringify(value));

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

/** Serves a file with byte ranges, which the video element needs to seek. */
async function media(req: IncomingMessage, res: ServerResponse, file: string) {
  const { size } = await stat(file);
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? "");
  if (!m || (!m[1] && !m[2])) {
    res.writeHead(200, { "content-type": "video/mp4", "content-length": size, "accept-ranges": "bytes" });
    return void createReadStream(file).on("error", () => res.destroy()).pipe(res);
  }
  const start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
  const end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
  if (start > end || start >= size) {
    res.writeHead(416, { "content-range": `bytes */${size}` });
    return void res.end();
  }
  res.writeHead(206, { "content-type": "video/mp4", "content-length": end - start + 1, "content-range": `bytes ${start}-${end}/${size}`, "accept-ranges": "bytes" });
  createReadStream(file, { start, end }).on("error", () => res.destroy()).pipe(res);
}
