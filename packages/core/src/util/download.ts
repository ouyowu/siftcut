import { run } from "./exec.ts";

/**
 * Downloads a file with curl. A connection that does not open, or stalls (under 1 kB/s for `stallSec`), is tried again
 * and then fails: without a limit curl waits for ever, and the command with it.
 */
export async function download(url: string, to: string, o: { stallSec?: number; retries?: number } = {}): Promise<void> {
  const stall = String(o.stallSec ?? 30);
  await run("curl", ["-fL", "--retry", String(o.retries ?? 3), "--connect-timeout", stall, "--speed-limit", "1000", "--speed-time", stall, "--silent", "--show-error", "-o", to, url]);
}
