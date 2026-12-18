import { diagnosticRuntimeIdentity } from './test-admission/diagnostic-runtime-identity';

/** A normal production/Render startup cannot select the isolated VPS TEST target. */
export function validateAttachmentRuntimeTarget(
  raw: string,
  env: Readonly<Record<string, string | undefined>>,
) {
  const { validatedTestTarget, validatedVpsTestTarget } = require('../../scripts/phase30-sql-target.cjs');
  if (env.PHASE30_TEST_RUNTIME !== undefined || env.PHASE30_TEST_ARTIFACT_SHA !== undefined) {
    if (env.PORT !== '4321') throw Error('VPS_TEST_LISTENER_CONFIGURATION');
    diagnosticRuntimeIdentity(env, env.PHASE30_TEST_ARTIFACT_SHA ?? '');
    return validatedVpsTestTarget(raw);
  }
  return validatedTestTarget(raw);
}
