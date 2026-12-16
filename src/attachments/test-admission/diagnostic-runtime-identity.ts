/** Closed TEST process profiles only. Invocation/source inputs are operator provenance,
 * not cryptographic platform attestation or permission to activate a runtime. */
export const VPS_TEST_SERVICE = "cdnn-phase30-test";
const RENDER_SERVICE = "srv-dahnerh594qs73fp3420";
export interface VpsTestIdentity {
  readonly service: typeof VPS_TEST_SERVICE;
  readonly branch: "dev";
  readonly host: "127.0.0.1";
  readonly deploymentId: string;
  readonly sourceSha: string;
}
const fail = (): never => {
  throw Error("TEST_RUNTIME_IDENTITY");
};
function own(
  env: Readonly<Record<string, string | undefined>>,
  key: string,
): string | undefined {
  const d = Object.getOwnPropertyDescriptor(env, key);
  if (!d) return undefined;
  if (!("value" in d) || (d.value !== undefined && typeof d.value !== "string"))
    return fail();
  return d.value;
}
export function diagnosticRuntimeIdentity(
  env: Readonly<Record<string, string | undefined>>,
  sourceSha: string,
) {
  if (!/^[a-f0-9]{40}$/.test(sourceSha) || own(env, "NODE_ENV") !== "test")
    return fail();
  const selector = own(env, "PHASE30_TEST_RUNTIME"),
    artifact = own(env, "PHASE30_TEST_ARTIFACT_SHA"),
    invocation = own(env, "INVOCATION_ID");
  if (selector === "vps") {
    if (
      ["RENDER_SERVICE_ID", "RENDER_GIT_BRANCH", "RENDER_GIT_COMMIT"].some(
        (k) => own(env, k) !== undefined,
      ) ||
      artifact !== sourceSha ||
      typeof invocation !== "string" ||
      !/^[a-f0-9]{32}$/.test(invocation)
    )
      return fail();
    return Object.freeze({
      service: VPS_TEST_SERVICE,
      branch: "dev",
      host: "127.0.0.1",
      deploymentId: "vps-" + invocation,
      sourceSha,
    }) as Readonly<VpsTestIdentity>;
  }
  if (
    selector !== undefined ||
    artifact !== undefined ||
    own(env, "RENDER_SERVICE_ID") !== RENDER_SERVICE ||
    own(env, "RENDER_GIT_BRANCH") !== "dev" ||
    own(env, "RENDER_GIT_COMMIT") !== sourceSha
  )
    return fail();
  return Object.freeze({
    service: RENDER_SERVICE,
    branch: "dev",
    host: "0.0.0.0",
  } as const);
}
/** Closed correlation for already validated tuples/declarations. Not a process check. */
export function diagnosticDeploymentProfile(deploymentId: unknown) {
  if (typeof deploymentId !== "string") return fail();
  if (/^dep-[a-z0-9-]{1,80}$/.test(deploymentId))
    return Object.freeze({ service: RENDER_SERVICE, host: "0.0.0.0" } as const);
  if (/^vps-[a-f0-9]{32}$/.test(deploymentId))
    return Object.freeze({
      service: VPS_TEST_SERVICE,
      host: "127.0.0.1",
    } as const);
  return fail();
}
export function diagnosticService(service: unknown): boolean {
  return service === RENDER_SERVICE || service === VPS_TEST_SERVICE;
}

/** Host is selected from the already private validated startup identity only. */
export function diagnosticListenerHost(
  service: unknown,
): "0.0.0.0" | "127.0.0.1" {
  if (service === RENDER_SERVICE) return "0.0.0.0";
  if (service === VPS_TEST_SERVICE) return "127.0.0.1";
  return fail();
}
