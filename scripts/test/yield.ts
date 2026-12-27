import { afterEach } from "vitest";

// A test file that runs commands with spawnSync / execFileSync one test after another never lets its process read
// what the main vitest process answers: between two tests only promises are awaited. Vitest's worker waits 60 s for
// each answer (birpc's default, not a setting), so a file that goes on like that for longer ends the run with
// `[vitest-worker]: Timeout calling "onTaskUpdate"` and exit code 1, with every test passed. Measured 2026-12-27:
// color.test.ts held its process for 102 s, arguments.test.ts for 97 s. One turn of the event loop after each test
// lets the answers in. It hides nothing: a failing test or a real unhandled error is reported as before.
afterEach(() => new Promise<void>((done) => setImmediate(() => setImmediate(done))));
