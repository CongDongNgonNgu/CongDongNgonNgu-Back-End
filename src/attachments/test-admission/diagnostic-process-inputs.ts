import type { ColdActivationInputs } from "./guard";

/** Actual process capture only; no I/O or authority. Shared with boot. */
const envKeys = [
  "NODE_ENV",
    "PHASE30_TEST_RUNTIME",
    "PHASE30_TEST_ARTIFACT_SHA",
    "INVOCATION_ID",
  "RENDER_SERVICE_ID",
  "RENDER_GIT_BRANCH",
  "RENDER_GIT_COMMIT",
  "NODE_OPTIONS",
  "NODE_PATH",
  "LD_PRELOAD",
  "LD_LIBRARY_PATH",
  "ATTACHMENTS_ENABLED",
  "ATTACHMENTS_IMAGE_ENABLED",
  "ATTACHMENTS_VIDEO_ENABLED",
  "ATTACHMENTS_TEXT_ENABLED",
] as const;
export function currentDiagnosticColdInputs(
  input: ColdActivationInputs,
): ColdActivationInputs {
  const env: Record<string, string | undefined> = {};
  for (const k of envKeys) env[k] = process.env[k];
  return {
    ...input,
    env,
    platform: process.platform,
    arch: process.arch,
    execArgv: [...process.execArgv],
    nowMs: Date.now(),
  };
}
