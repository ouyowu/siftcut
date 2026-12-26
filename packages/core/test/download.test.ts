import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { download } from "../src/util/download.ts";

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
