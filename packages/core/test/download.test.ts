import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { download } from "../src/util/download.ts";
import { ensureModel, type DownloadEvent } from "../src/util/model.ts";

describe("download", () => {
  const dir = mkdtempSync(join(tmpdir(), "siftcut-download-"));
  const asked: Record<string, number> = {};
  // "/stalls" sends a few bytes and then nothing, always; "/once" only the first time.
  const server = createServer((q, r) => {
    const n = (asked[q.url!] = (asked[q.url!] ?? 0) + 1);
    r.writeHead(200, { "content-length": "5" });
    if (q.url === "/stalls" || n === 1) r.write("he");
    else r.end("hello");
  });
  let base = "";
  beforeAll(async () => {
    await new Promise<void>((done, reject) => server.once("error", reject).listen(0, "127.0.0.1", done));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => {
    server.closeAllConnections();
    server.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("tries again when the connection stalls", async () => {
    await download(`${base}/once`, join(dir, "once"), { stallSec: 1, retries: 1 });
    expect(readFileSync(join(dir, "once"), "utf8")).toBe("hello");
    expect(asked["/once"]).toBe(2);
  }, 30_000);

  it("fails instead of waiting for ever", async () => {
    await expect(download(`${base}/stalls`, join(dir, "stalls"), { stallSec: 1, retries: 1 })).rejects.toThrow(/curl exited with code 28/);
    expect(asked["/stalls"]).toBe(2);
  }, 30_000);
});

// A model on first use: what is being downloaded, how far it is, and that it is done. Core prints nothing; it reports.
describe("a model downloaded on first use reports how far it is", () => {
  const dir = mkdtempSync(join(tmpdir(), "siftcut-model-"));
  const body = Buffer.alloc(600_000, 7);
  // Sent in six parts a moment apart, so there is something to watch.
  const server = createServer(async (_q, r) => {
    r.writeHead(200, { "content-length": String(body.length) });
    for (let i = 0; i < 6; i++) {
      r.write(body.subarray(i * 100_000, (i + 1) * 100_000));
      await new Promise((done) => setTimeout(done, 150));
    }
    r.end();
  });
  let url = "";
  beforeAll(async () => {
    await new Promise<void>((done, reject) => server.once("error", reject).listen(0, "127.0.0.1", done));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/model.bin`;
  });
  afterAll(() => {
    server.closeAllConnections();
    server.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const model = () => ({ id: "test", name: "test model", size: "0.6 MB", bytes: body.length, file: "model.bin", url, sha256: createHash("sha256").update(body).digest("hex") });

  it("says what, how big and where at the start, how much so far, and when it is there", async () => {
    const seen: DownloadEvent[] = [];
    const path = await ensureModel(model(), { modelsDir: dir, onDownload: (e) => seen.push(e), everyMs: 50 });
    expect(readFileSync(path).length).toBe(body.length);
    expect(seen[0]).toEqual({ id: "test", name: "test model", state: "start", doneBytes: 0, totalBytes: body.length, dir });
    expect(seen.at(-1)).toEqual({ id: "test", name: "test model", state: "done", doneBytes: body.length, totalBytes: body.length, dir });
    const between = seen.slice(1, -1);
    expect(between.length).toBeGreaterThanOrEqual(2);
    expect(between.every((e) => e.state === "progress" && e.doneBytes > 0 && e.doneBytes <= body.length)).toBe(true);
    expect(between.map((e) => e.doneBytes)).toEqual([...between.map((e) => e.doneBytes)].sort((a, b) => a - b));
    // There already: nothing is downloaded, nothing reported.
    seen.length = 0;
    await ensureModel(model(), { modelsDir: dir, onDownload: (e) => seen.push(e) });
    expect(seen).toEqual([]);
  }, 30_000);

  it("says the same in words where only lines of text are taken", async () => {
    const lines: string[] = [];
    await ensureModel({ ...model(), file: "again.bin" }, { modelsDir: dir, log: (l) => lines.push(l) });
    expect(lines[0]).toBe(`Downloading the test model (0.6 MB, only this once) to ${dir}`);
    expect(lines.at(-1)).toBe("Downloaded the test model.");
  }, 30_000);
});

