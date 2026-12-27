import { statSync } from "node:fs";
import { run } from "./exec.ts";

/**
 * Downloads a file with curl. A connection that does not open, or stalls (under 1 kB/s for `stallSec`), is tried again
 * and then fails: without a limit curl waits for ever, and the command with it.
 */
export async function download(url: string, to: string, o: { stallSec?: number; retries?: number; onBytes?: (bytes: number) => void; everyMs?: number } = {}): Promise<void> {
  const stall = String(o.stallSec ?? 30);
  // curl stays silent (its meter is for a terminal); how far it is, is read off the file it writes.
  let last = 0;
  const watch = o.onBytes && setInterval(() => {
    try {
      const bytes = statSync(to).size;
      if (bytes > last) o.onBytes!((last = bytes));
    } catch {
      // not begun yet
    }
  }, o.everyMs ?? 500);
  try {
    await get(url, to, stall, o.retries);
  } finally {
    clearInterval(watch);
  }
}

async function get(url: string, to: string, stall: string, retries?: number): Promise<void> {
  const o = { retries };
  await run("curl", ["-fL", "--retry", String(o.retries ?? 3), "--connect-timeout", stall, "--speed-limit", "1000", "--speed-time", stall, "--silent", "--show-error", "-o", to, url]);
}
