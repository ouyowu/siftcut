import { beforeAll, expect, it, vi } from "vitest";
import { reviewCommand } from "../src/review-cmd.ts";

// Exercise the request handler without binding a port or reading any real media.
let handle: (req: object, res: object) => Promise<void>;
vi.mock("node:http", () => ({
  createServer(fn: typeof handle) {
    handle = fn;
    let port = 0; return { address: () => ({ port }), once() { return this; }, listen(_port: number, _host: string, ready: () => void) { port = _port || 9876; ready(); } };
  },
}));
const disk = vi.hoisted(() => ({ n: 0 }));
vi.mock("@siftcut/core", () => ({
  makeReviewCopies: async () => ({ files: new Map(), warnings: [] }),
  readManifest: async () => ({ footageDir: "trip" }),
  loadReview: async () => ({ plan: { n: disk.n }, problems: [], context: {}, workDir: "." }),
  editPlan: async (plan: typeof disk) => ({ n: plan.n + 1 }),
  saveReviewedPlan: async (_: string, next: typeof disk, old: typeof disk) => {
    if (old.n !== disk.n) throw new Error("changed");
    disk.n = next.n;
  },
  reviewModel: () => ({}),
  clipShots: async () => [],
}));

beforeAll(() => reviewCommand("manifest.json", { port: "4600", open: false }));

async function status(method: string, headers: Record<string, string>, route = "/api/undo") {
  let code = 0;
  await handle({
    method, url: method === "GET" ? "/api/review" : route,
    headers: { host: "127.0.0.1:4600", "content-type": "application/json", ...headers },
    async *[Symbol.asyncIterator]() { yield Buffer.from("{}"); },
  }, { writeHead(n: number) { code = n; }, end() {} });
  return code;
}

it("allows the review page to read and edit", async () => {
  expect(await status("GET", {})).toBe(200);
  expect(await status("POST", { origin: "http://127.0.0.1:4600" })).toBe(200);
});
it("checks the host on reads", async () => {
  expect(await status("GET", { host: "other.invalid:4600" })).toBe(403);
});
it("checks the origin and exact JSON media type before edits", async () => {
  expect(await status("POST", { origin: "http://localhost:8000" })).toBe(403);
  expect(await status("POST", { "content-type": "application/jsonp" })).toBe(403);
});

it.each([["0", "localhost:9876"], ["80", "127.0.0.1"]])("uses the bound port for %s", async (port, host) => {
  await reviewCommand("manifest.json", { port, open: false });
  expect(await status("GET", { host, origin: "http://" + host })).toBe(200);
  expect(await status("GET", { host: "localhost:4600" })).toBe(403);
});
it("on port 80 takes the address it prints, with or without the :80", async () => {
  await reviewCommand("manifest.json", { port: "80", open: false });
  for (const host of ["127.0.0.1:80", "localhost:80", "127.0.0.1", "localhost"]) {
    expect(await status("GET", { host }), host).toBe(200);
    expect(await status("POST", { host, origin: "http://" + host }), host).toBe(200);
  }
  // A browser leaves the default port out of Origin even when the address bar had it.
  expect(await status("POST", { host: "127.0.0.1:80", origin: "http://127.0.0.1" })).toBe(200);
  expect(await status("POST", { host: "127.0.0.1:80", origin: "http://localhost" })).toBe(403);
  expect(await status("GET", { host: "127.0.0.1:8080" })).toBe(403);
});
it.each(["-1", "65536", "abc", "0.5"])("rejects port %s before preparing copies", async (port) => {
  await expect(reviewCommand("manifest.json", { port, open: false })).rejects.toThrow(/--port/);
});
it("serializes quick edits with reloads and preserves both undo steps", async () => {
  await reviewCommand("manifest.json", { port: "4600", open: false });
  const codes = await Promise.all([status("POST", {}, "/api/edit"), status("POST", {}, "/api/edit"), status("GET", {})]);
  expect(codes).toEqual([200, 200, 200]);
  expect(disk.n).toBe(2);
  await status("POST", {});
  expect(disk.n).toBe(1);
  await status("POST", {});
  expect(disk.n).toBe(0);
});
