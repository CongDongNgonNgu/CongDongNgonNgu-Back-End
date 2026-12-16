import { createHash } from "node:crypto";
import {
  validatePinnedLiteral,
  validateColdPinnedLiteral,
  validateColdPinnedIdentity,
} from "./guard";
import { parseControlTuple } from "./activation-control";
const sha = "a".repeat(40),
  invocation = "1".repeat(32),
  deploymentId = "vps-" + invocation;
function fixture() {
  const manifest = Buffer.from("{}");
  return {
    activation: {
      expectedSourceSha: sha,
      expectedManifestSha256: createHash("sha256")
        .update(manifest)
        .digest("hex"),
      expectedDeploymentId: deploymentId,
    },
    env: {
      NODE_ENV: "test",
      PHASE30_TEST_RUNTIME: "vps",
      PHASE30_TEST_ARTIFACT_SHA: sha,
      INVOCATION_ID: invocation,
      ATTACHMENTS_ENABLED: "false",
      ATTACHMENTS_IMAGE_ENABLED: "false",
      ATTACHMENTS_VIDEO_ENABLED: "false",
      ATTACHMENTS_TEXT_ENABLED: "false",
    } as Record<string, string | undefined>,
    config: {
      environment: "test",
      attachments: { enabled: false, image: false, video: false, text: false },
    },
    platform: "linux",
    arch: "x64",
    execArgv: [],
    manifest,
    receipt: {
      service: "cdnn-phase30-test",
      branch: "dev",
      sha,
      deploymentId,
      observedAt: "2026-12-16T00:00:00.000Z",
    },
    nowMs: Date.parse("2026-12-16T00:01:00.000Z"),
  };
}
it("accepts only explicit genuine VPS source/invocation and its matching deployment receipt", () => {
  expect(validatePinnedLiteral(fixture())?.deploymentId).toBe(deploymentId);
  const f = fixture();
  f.activation.expectedDeploymentId = "vps-" + "2".repeat(32);
  f.receipt.deploymentId = f.activation.expectedDeploymentId;
  expect(() => validatePinnedLiteral(f)).toThrow();
});
it("retains bounded cold identity and rejects invocation drift on fresh capture", () => {
  const f = fixture(),
    cold = {
      ...f,
      activation: {
        expectedSourceSha: sha,
        expectedManifestSha256: f.activation.expectedManifestSha256,
      },
    },
    literal = validateColdPinnedLiteral(cold)!;
  expect(literal).not.toBeNull();
  const identity = (literal as any).runtimeIdentity;
  expect(identity.service).toBe("cdnn-phase30-test");
  expect(identity.host).toBe("127.0.0.1");
  expect(
    (validateColdPinnedIdentity as any)(
      cold,
      sha,
      f.activation.expectedManifestSha256,
      identity,
    ),
  ).not.toBeNull();
  f.env.INVOCATION_ID = "2".repeat(32);
  expect(() =>
    (validateColdPinnedIdentity as any)(
      cold,
      sha,
      f.activation.expectedManifestSha256,
      identity,
    ),
  ).toThrow();
});
it("rejects mixed, missing, foreign, production and enabled VPS inputs", () => {
  for (const patch of [
    { PHASE30_TEST_RUNTIME: undefined },
    { PHASE30_TEST_RUNTIME: "other" },
    { PHASE30_TEST_ARTIFACT_SHA: undefined },
    { PHASE30_TEST_ARTIFACT_SHA: "b".repeat(40) },
    { INVOCATION_ID: undefined },
    { INVOCATION_ID: "A".repeat(32) },
    { RENDER_SERVICE_ID: "srv-dahnerh594qs73fp3420" },
    { RENDER_GIT_BRANCH: "main" },
    { RENDER_GIT_COMMIT: sha },
    { NODE_ENV: "production" },
    { ATTACHMENTS_ENABLED: "true" },
  ]) {
    const f = fixture();
    Object.assign(f.env, patch);
    expect(() => validatePinnedLiteral(f)).toThrow();
  }
});
it("permits only closed matching service/deployment tuples", () => {
  const tuple = {
    runId: "11111111-1111-4111-8111-111111111111",
    activationId: "22222222-2222-4222-8222-222222222222",
    bootId: "33333333-3333-4333-8333-333333333333",
    sourceSha: sha,
    manifestSha256: "b".repeat(64),
    service: "cdnn-phase30-test",
    branch: "dev",
    deploymentId,
    notBefore: "2026-12-16T00:00:00.000Z",
    expiresAt: "2026-12-16T00:09:50.000Z",
  };
  expect(parseControlTuple(tuple).service).toBe(tuple.service);
  for (const patch of [
    { service: "other" },
    { service: "srv-dahnerh594qs73fp3420" },
    { branch: "main" },
    { deploymentId: "dep-render" },
    { deploymentId: "vps-" + "z".repeat(32) },
  ])
    expect(() => parseControlTuple({ ...tuple, ...patch })).toThrow();
});

it("does not reinterpret an inherited systemd invocation as VPS opt-in on legacy Render", () => {
  const f = fixture();
  delete f.env.PHASE30_TEST_RUNTIME;
  delete f.env.PHASE30_TEST_ARTIFACT_SHA;
  Object.assign(f.env, {
    RENDER_SERVICE_ID: "srv-dahnerh594qs73fp3420",
    RENDER_GIT_BRANCH: "dev",
    RENDER_GIT_COMMIT: sha,
  });
  f.activation.expectedDeploymentId = "dep-legacy";
  f.receipt = {
    ...f.receipt,
    service: "srv-dahnerh594qs73fp3420",
    deploymentId: "dep-legacy",
  };
  const result = validatePinnedLiteral(f)!;
  expect(result.deploymentId).toBe("dep-legacy");
  expect(Object.keys(result)).not.toContain("runtimeIdentity");
});

import {RUN_LEDGER_DDL,VPS_TEST_COMPATIBLE_RUN_LEDGER_DDL} from './run-ledger-schema';
import {ACTIVATION_CONTROL_DDL,VPS_TEST_COMPATIBLE_ACTIVATION_CONTROL_DDL} from './activation-control-schema';
import {STARTUP_EXPECTATION_DDL,VPS_TEST_COMPATIBLE_STARTUP_EXPECTATION_DDL} from './startup-expectation-schema';
it('keeps legacy DDL Render-only and exports no automatic installer or arbitrary target',()=>{for(const [legacy,next] of [[RUN_LEDGER_DDL,VPS_TEST_COMPATIBLE_RUN_LEDGER_DDL],[ACTIVATION_CONTROL_DDL,VPS_TEST_COMPATIBLE_ACTIVATION_CONTROL_DDL],[STARTUP_EXPECTATION_DDL,VPS_TEST_COMPATIBLE_STARTUP_EXPECTATION_DDL]]){expect(legacy).not.toContain('cdnn-phase30-test');expect(next).toContain('cdnn-phase30-test');expect(next).toContain('srv-dahnerh594qs73fp3420');expect(next).not.toMatch(/DROP |GRANT |public\./i);expect(next.match(/ALTER /g)?.length??0).toBe(legacy.match(/ALTER /g)?.length??0);}});
it('correlates both activation table and trigger service/deployment constraints in the inert VPS variant',()=>{expect(VPS_TEST_COMPATIBLE_ACTIVATION_CONTROL_DDL).toContain("service_id='cdnn-phase30-test' AND deployment_id ~ '^vps-[a-f0-9]{32}$'");expect(VPS_TEST_COMPATIBLE_ACTIVATION_CONTROL_DDL).toContain("NEW.service_id='cdnn-phase30-test' AND NEW.deployment_id ~ '^vps-[a-f0-9]{32}$'");expect(VPS_TEST_COMPATIBLE_STARTUP_EXPECTATION_DDL).toContain("service='cdnn-phase30-test' AND expected_deployment_id ~ '^vps-[a-f0-9]{32}$'");});
