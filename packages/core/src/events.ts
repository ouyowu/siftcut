/**
 * Core never prints. It reports progress through this callback so the same
 * engine can drive a CLI spinner, MCP progress notifications, or a GUI bar.
 */
export type ProgressEvent =
  | { type: "stage"; stage: string; message?: string }
  | { type: "progress"; stage: string; done: number; total: number; item?: string }
  | { type: "warning"; code: string; message: string; item?: string }
  | { type: "log"; level: "debug" | "info"; message: string };

export type ProgressHandler = (event: ProgressEvent) => void;

export const noopProgress: ProgressHandler = () => {};
