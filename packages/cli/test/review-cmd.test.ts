import { beforeAll, expect, it, vi } from "vitest";
import { reviewCommand } from "../src/review-cmd.ts";

// Exercise the request handler without binding a port or reading any real media.
let handle: (req: object, res: object) => Promise<void>;
vi.mock("node:http", () => ({
  createServer(fn: typeof handle) {
    handle = fn;
    return { once() { return this; }, listen(_port: number, _host: string, ready: () => void) { ready(); } };
  },
}));
vi.mock("@siftcut/core", () => ({
  makeReviewCopies: async () => ({ files: new Map(), warnings: [] }),
  readManifest: async () => ({ footageDir: "trip" }),
  loadReview: async () => ({ plan: {}, problems: [], context: {}, workDir: "." }),
  reviewModel: () => ({}),
  clipShots: async () => [],
}));

beforeAll(() => reviewCommand("manifest.json", { port: "4600", open: false }));

async function status(method: string, headers: Record<string, string>) {
  let code = 0;
  await handle({
    method, url: method === "GET" ? "/api/review" : "/api/undo",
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
