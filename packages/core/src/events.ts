/**
 * Core never prints. It reports progress through this callback so the same
 * engine can drive a CLI spinner, MCP progress notifications, or a GUI bar.
 */
import type { DownloadEvent } from "./util/model.ts";

export type ProgressEvent =
  | { type: "stage"; stage: string; message?: string }
  | { type: "progress"; stage: string; done: number; total: number; item?: string }
  | { type: "warning"; code: string; message: string; item?: string }
  | { type: "log"; level: "debug" | "info"; message: string }
  /** A model downloaded on first use: what, how far, done (util/model.ts). */
  | ({ type: "download" } & DownloadEvent);

export type ProgressHandler = (event: ProgressEvent) => void;

export const noopProgress: ProgressHandler = () => {};
