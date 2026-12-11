import { types } from "node:util";
import { createDiagnosticSdkCounter } from "./diagnostic-sdk-counter";
import { S3Client } from "@aws-sdk/client-s3";
import {
  R2AttachmentStorage,
  type AttachmentStorageTransport,
} from "./r2-attachment-storage";
import { isCanonicalAttachmentR2Target } from "./canonical-r2-target";
import { createOwnedSdkHttpTransport } from "./owned-sdk-http-transport";
const ConstructS3 = S3Client,
  ConstructStorage = R2AttachmentStorage;
const observeOperations =
  R2AttachmentStorage.prototype.observeOriginalOperations;
const closeStorage = R2AttachmentStorage.prototype.close;
const originalSend = S3Client.prototype.send,
  originalDestroy = S3Client.prototype.destroy;
const associations = new WeakMap<R2AttachmentStorage, object>();
const unavailable = () => Error("DIAGNOSTIC_R2_UNAVAILABLE");
declare const closureBrand: unique symbol;
export interface DiagnosticR2Closure {
  readonly [closureBrand]: true;
}
export interface DiagnosticR2Configuration {
  endpoint: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
}
/** Explicit diagnostic startup only. Matching this fixed location is not live account/ACL approval. */
export function createDiagnosticR2AttachmentStorage(
  configuration: DiagnosticR2Configuration,
) {
  if (
    process.env.NODE_TLS_REJECT_UNAUTHORIZED === "0" ||
    !configuration ||
    typeof configuration !== "object" ||
    types.isProxy(configuration) ||
    Object.getPrototypeOf(configuration) !== Object.prototype
  )
    throw unavailable();
  const keys = ["endpoint", "bucket", "accessKeyId", "secretAccessKey"];
  if (Reflect.ownKeys(configuration).length !== keys.length)
    throw unavailable();
  const captured: Record<string, string> = Object.create(null);
  for (const key of keys) {
    const descriptor = Object.getOwnPropertyDescriptor(configuration, key);
    if (
      !descriptor?.enumerable ||
      !("value" in descriptor) ||
      typeof descriptor.value !== "string" ||
      !descriptor.value.trim()
    )
      throw unavailable();
    captured[key] = descriptor.value;
  }
  let endpoint: URL;
  try {
    endpoint = new URL(captured.endpoint);
  } catch {
    throw unavailable();
  }
  if (!isCanonicalAttachmentR2Target(endpoint, captured.bucket))
    throw unavailable();
  const transport = createOwnedSdkHttpTransport(endpoint.origin);
  const client = new ConstructS3({
    endpoint: endpoint.origin,
    region: "auto",
    forcePathStyle: true,
    maxAttempts: 1,
    requestChecksumCalculation: "WHEN_REQUIRED",
    responseChecksumValidation: "WHEN_REQUIRED",
    credentials: {
      accessKeyId: captured.accessKeyId,
      secretAccessKey: captured.secretAccessKey,
    },
    requestHandler: transport.handler,
  });
  const original = originalSend.bind(client) as AttachmentStorageTransport["send"],
    sdk = createDiagnosticSdkCounter();
  const send: AttachmentStorageTransport["send"] = (command, options) => {
    sdk.record(command);
    return original(command, options);
  };
  const storage = new ConstructStorage(
    {
      classification: "approved-test",
      endpoint: endpoint.origin,
      bucket: captured.bucket,
      accessKeyId: captured.accessKeyId,
      secretAccessKey: captured.secretAccessKey,
    },
    {
      send,
      destroy: () => {
        originalDestroy.call(client);
        transport.handler.destroy();
      },
    },
  );
  const operations = observeOperations.call(storage),
    identity = Object.freeze({});
  associations.set(storage, identity);
  let sealed = false,
    unknown = false,
    receipt: DiagnosticR2Closure | undefined;
  const actual = Promise.all([
    operations.observeOriginalSettlement(),
    transport.observation.observeOriginalSettlement(),
  ]).then(([operationReceipt, transportReceipt]) => {
    operations.inspectReceipt(operationReceipt);
    transport.observation.inspectReceipt(transportReceipt);
    if (!sealed || unknown || associations.get(storage) !== identity)
      throw unavailable();
    receipt = Object.freeze({}) as DiagnosticR2Closure;
    return receipt;
  });
  void actual.catch(() => undefined);
  const observation = Object.freeze({
    sealAndAbort: () => {
      sealed = true;
      operations.sealAndAbort();
      try {
        closeStorage.call(storage);
      } catch {
        unknown = true;
      }
      transport.observation.sealAndAbort();
    },
    snapshot: () =>
      Object.freeze({
        state: unknown
          ? "UNKNOWN"
          : receipt
            ? "CLOSED"
            : sealed
              ? "SEALED"
              : "OPEN",
        sdk: sdk.snapshot(),
        operations: operations.snapshot(),
        transport: transport.observation.snapshot(),
      }),
    observeOriginalSettlement: () => actual,
    inspectReceipt: (value: DiagnosticR2Closure) => {
      if (
        !sealed ||
        unknown ||
        !receipt ||
        value !== receipt ||
        associations.get(storage) !== identity
      )
        throw unavailable();
      return "KNOWN_R2_SDK_AND_TRANSPORT_TASKS_CLOSED" as const;
    },
  });
  return Object.freeze({ storage, observation });
}
