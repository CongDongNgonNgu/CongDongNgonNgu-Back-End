import { diagnosticRuntimeIdentity } from '../attachments/test-admission/diagnostic-runtime-identity';

/** Explicit VPS TEST only. Ordinary Render/production binding is unchanged.
 * Identity inputs are provenance, not proof of OS isolation or artifact custody.
 */
export function resolveListenerHost(
  env: Readonly<Record<string, string | undefined>>,
): '127.0.0.1' | undefined {
  if (env.PHASE30_TEST_RUNTIME === undefined && env.PHASE30_TEST_ARTIFACT_SHA === undefined)
    return undefined;
  if (env.PHASE30_TEST_RUNTIME !== 'vps' || env.PORT !== '4321')
    throw Error('VPS_TEST_LISTENER_CONFIGURATION');
  const identity = diagnosticRuntimeIdentity(env, env.PHASE30_TEST_ARTIFACT_SHA ?? '');
  if (identity.host !== '127.0.0.1') throw Error('VPS_TEST_LISTENER_CONFIGURATION');
  return identity.host;
}
