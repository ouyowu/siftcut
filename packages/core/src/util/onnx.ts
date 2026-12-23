/**
 * Call before loading onnxruntime (also through transformers.js). Its official builds send usage data to Microsoft on
 * macOS and Linux unless this is set before they start (device id hash, processor, model names, timings; docs/Privacy.md
 * in microsoft/onnxruntime), and SiftCut promises that nothing is uploaded. The upload also crashed commands as they
 * ended (exit 134; microsoft/onnxruntime#33251).
 */
export function disableOnnxTelemetry(): void {
  process.env.ORT_DISABLE_TELEMETRY = "1";
}
