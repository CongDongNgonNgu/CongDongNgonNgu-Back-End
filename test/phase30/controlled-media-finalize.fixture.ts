import { readFile, writeFile, mkdir } from "node:fs/promises";

import { ImageProcessor } from "../../src/attachments/processing/image-processor";
import { createControlledImagePlanRoot } from "./pinned-image-plan-fixture";
import { createPinnedPlanOptions } from "./pinned-plan-fixture";
import { validatePinnedDeclarations } from "../../src/attachments/test-admission/pinned-declarations";
import { lowerPinnedRequestPlan } from "../../src/attachments/test-admission/request-plan-lowering";
import { SessionFailure } from "../../src/auth/session/session.service";
import type { PoolClient } from "pg";
import { Readable } from "node:stream";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import {
  PutObjectCommand,
  HeadObjectCommand,
  GetObjectCommand,
} from "@aws-sdk/client-s3";
import { R2AttachmentStorage } from "../../src/attachments/storage/r2-attachment-storage";
import { AttachmentInitiationRepository } from "../../src/attachments/initiation/attachment-initiation-repository";
import { AttachmentUploadService } from "../../src/attachments/service/attachment-upload-service";
import { AttachmentFinalizeService } from "../../src/attachments/service/attachment-finalize-service";
import {
  ActivationControlRepository,
  type ControlTuple,
} from "../../src/attachments/test-admission/activation-control";
import { randomUUID, createHash } from "node:crypto";
import { readdir } from "node:fs/promises";
import path from "node:path";
import { SqlHarness } from "../phase22/sql-harness";
import {
  RunLedger,
  RUN_LIMITS,
  type PreparedRun,
} from "../../src/attachments/test-admission/run-ledger";
import { RUN_LEDGER_DDL } from "../../src/attachments/test-admission/run-ledger-schema";
import { ACTIVATION_CONTROL_DDL } from "../../src/attachments/test-admission/activation-control-schema";
/** Owned PostgreSQL proof only. These declarations do not attest process or provider state. */
import { createControlledVideoPlanRoot } from "./pinned-video-plan-fixture";
import type { SqlVideoOptions } from "./controlled-video-job.fixture";
import { syntheticMp4 } from "../../src/attachments/video/synthetic-fixtures";
import { ControlledVideoFinalizations } from "../../src/attachments/test-admission/controlled-text-finalize";
import { ControlledVideoProcessor } from "../../src/attachments/video-processing/controlled-video-processor";
export function createControlledMediaSqlHarness(
  format: "IMAGE" | "VIDEO" = "IMAGE",
) {
  const db = new SqlHarness();
  let ledger: RunLedger;
  const sqlFailures: { sql: string; code?: string; message: string }[] = [];
  let sqlHook:
    | ((client: PoolClient, sql: string, values?: unknown[]) => Promise<any>)
    | undefined;
  const sqlTrace: string[] = [];
  const reset = () => {
    sqlTrace.length = 0;
    sqlHook = undefined;
    sqlFailures.length = 0;
  };
  let proofPool: ConstructorParameters<typeof RunLedger>[0];
  const table = (name: string) => '"' + db.schema + '".' + name;
  const openDatabase = async () => {
    await db.open();
    await db.migration("0027_phase22_study_groups.down.sql");
    const files = (
      await readdir(path.resolve(__dirname, "../../database/migrations"))
    )
      .filter(
        (f) =>
          f.endsWith(".sql") &&
          !f.endsWith(".down.sql") &&
          Number(f.slice(0, 4)) >= 2 &&
          Number(f.slice(0, 4)) <= 39,
      )
      .sort();
    for (const file of files) await db.migration(file);
    const ddl = RUN_LEDGER_DDL.replace(/phase30_test_execution/g, db.schema);
    try {
      await db.pool.query(ddl);
    } catch (error) {
      const failure = error as {
        code?: string;
        position?: string;
        where?: string;
        internalPosition?: string;
        internalQuery?: string;
      };
      const pos = Number(failure.internalPosition ?? failure.position),
        text = failure.internalQuery ?? ddl;
      throw new Error(
        "CONTROLLED_TEXT_DDL_SETUP " +
          JSON.stringify({
            code: failure.code,
            position: failure.position,
            internalPosition: failure.internalPosition,
            where: failure.where,
            snippet: Number.isFinite(pos)
              ? text.slice(Math.max(0, pos - 170), pos + 170)
              : undefined,
          }),
      );
    }
    await db.pool.query(
      ACTIVATION_CONTROL_DDL.replace(/phase30_test_execution/g, db.schema),
    );
    const pool = {
      connect: async () => {
        const c = await db.pool.connect();
        return {
          query: (sql: string, values?: unknown[]) => {
            const mapped = sql.replace(/phase30_test_execution/g, db.schema);
            sqlTrace.push(sql.slice(0, 180));
            if (sqlTrace.length > 12) sqlTrace.shift();
            return Promise.resolve(
              sqlHook ? sqlHook(c, mapped, values) : c.query(mapped, values),
            ).catch((error) => {
              sqlFailures.push({
                sql: mapped.slice(0, 200),
                code: error.code,
                message: error.message,
              });
              throw error;
            });
          },
          release: () => c.release(),
        };
      },
    };
    proofPool = pool as ConstructorParameters<typeof RunLedger>[0];
    ledger = new RunLedger(proofPool);
  };
  let compiled: string;
  const compileImage = async () => {
    if (format === "VIDEO") return;
    const { transpileModule, ModuleKind, ScriptTarget } =
      await import("typescript");
    compiled = await mkdtemp(path.join(process.cwd(), ".image-sql-worker-"));
    for (const directory of ["processing", "validation"]) {
      await mkdir(path.join(compiled, directory));
      for (const name of await readdir(
        path.resolve("src/attachments", directory),
      )) {
        if (!name.endsWith(".ts") || name.endsWith(".spec.ts")) continue;
        const source = await readFile(
          path.resolve("src/attachments", directory, name),
          "utf8",
        );
        await writeFile(
          path.join(compiled, directory, name.replace(/\.ts$/, ".js")),
          transpileModule(source, {
            compilerOptions: {
              module: ModuleKind.CommonJS,
              target: ScriptTarget.ES2022,
              esModuleInterop: true,
            },
          }).outputText,
        );
      }
    }
  };
  const close = async () => {
    await db.close();
    if (compiled) {
      if (
        !path
          .resolve(compiled)
          .startsWith(
            path.resolve(process.cwd()) + path.sep + ".image-sql-worker-",
          )
      )
        throw Error("unsafe compiled scratch");
      await rm(compiled, { recursive: true, force: true });
    }
  };
  async function pipeline(
    options: {
      moderation?: { review: () => Promise<"ALLOW" | "REJECT" | "QUARANTINE"> };
      reserve?: boolean;
      status?: boolean;
      video?: SqlVideoOptions;
      videoInput?: Buffer;
      /** Test-owned startup hook for a later real packaged native/SQL case. */
      videoProcessor?: (input: Buffer) => Promise<{
        processor: ControlledVideoProcessor;
        close: () => Promise<void>;
      }>;
      expiresInMs?: number;
    } = {},
  ) {
    ledger = new RunLedger(proofPool);
    const input =
      format === "VIDEO"
        ? options.videoInput
          ? Buffer.from(options.videoInput)
          : Buffer.from(syntheticMp4.videoOnly.base64, "base64")
        : await (
            await import("sharp")
          )
            .default({
              create: {
                width: 1200,
                height: 800,
                channels: 3,
                background: "red",
              },
            })
            .png()
            .toBuffer();
    const actor = randomUUID();
    await db.pool.query(
      "INSERT INTO users(id,email,normalized_email,display_name,status,email_verified_at) VALUES($1,$2,$2,'Synthetic controlled IMAGE','ACTIVE',clock_timestamp())",
      [actor, actor + "@phase30.invalid"],
    );
    const language = (
      await db.pool.query(
        "INSERT INTO languages(code,slug,native_name,english_name,vietnamese_name) VALUES('en','english','English','English','English') ON CONFLICT(code) DO UPDATE SET active=true RETURNING id",
      )
    ).rows[0].id;
    const capabilities = {
      enabled: true,
      text: true,
      image: true,
      video: format === "VIDEO",
    };
    const initiation = {
      clientUploadId: randomUUID(),
      scope: {
        kind: "COMMUNITY" as const,
        postType: "DISCUSSION" as const,
        languageId: language,
        visibility: "PRIVATE" as const,
      },
      filename: format === "VIDEO" ? "source.mp4" : "source.png",
      mime: format === "VIDEO" ? "video/mp4" : "image/png",
      bytes: input.length,
    };
    const draft = await new AttachmentInitiationRepository(
      db.pool,
      capabilities,
    ).initiate(actor, initiation);
    if (!("id" in draft)) throw Error("unexpected fixture draft");
    const fingerprint = (
      await db.pool.query(
        "SELECT init_fingerprint FROM attachments WHERE id=$1",
        [draft.id],
      )
    ).rows[0].init_fingerprint;
    const sourceRaw = (
        format === "VIDEO"
          ? createControlledVideoPlanRoot
          : createControlledImagePlanRoot
      )(options.status),
      sessionId = randomUUID(),
      oldAttachment = sourceRaw.inventory.attachments[0].id,
      oldActor = sourceRaw.inventory.actors[0].id,
      oldSession = sourceRaw.inventory.actors[0].sessionIds[0];
    const raw = JSON.parse(
      JSON.stringify(sourceRaw)
        .split(oldAttachment)
        .join(draft.id)
        .split(oldActor)
        .join(actor)
        .split(oldSession)
        .join(sessionId),
    );
    raw.envelope.notBefore = new Date(Date.now() - 1000).toISOString();
    raw.envelope.expiresAt = new Date(
      Date.now() + (options.expiresInMs ?? 120000),
    ).toISOString();
    raw.inventory.attachments[0].initiation = initiation;
    raw.inventory.attachments[0].sourceSha256 = createHash("sha256")
      .update(input)
      .digest("hex");
    raw.operations.find((o: any) => o.kind === "INITIATE").body = initiation;
    Object.assign(
      raw.operations.find((o: any) => o.kind === "UPLOAD"),
      {
        contentType: initiation.mime,
        contentLength: input.length,
        inputSha256: raw.inventory.attachments[0].sourceSha256,
        transmittedBytes: input.length,
        charges: {
          authenticatedRequests: 1,
          anonymousRequests: 0,
          ingressBytes: input.length,
          authenticatedEgressBytes: 0,
          anonymousEgressBytes: 0,
          processingAttempts: 0,
        },
      },
    );
    const settings = createPinnedPlanOptions(raw);
    settings.nowMs = Date.now();
    settings.receipt.observedAt = new Date(settings.nowMs - 100).toISOString();
    const declarations = validatePinnedDeclarations(settings);
    if (!declarations) throw Error("invalid IMAGE fixture declarations");
    const lowered = lowerPinnedRequestPlan(declarations),
      p = lowered.prepared;
    await ledger.prepare(p);
    const controls = new ActivationControlRepository(proofPool),
      t: ControlTuple = {
        runId: p.runId,
        activationId: p.activationId,
        sourceSha: p.sourceSha,
        manifestSha256: p.manifestSha256,
        notBefore: p.notBefore,
        expiresAt: p.expiresAt,
        service: "srv-dahnerh594qs73fp3420",
        branch: "dev",
        deploymentId: declarations.deploymentId,
        bootId: randomUUID(),
      };
    await controls.arm(t);
    await controls.storeReceipt(t, {
      service: t.service,
      branch: t.branch,
      sha: t.sourceSha,
      manifestSha256: t.manifestSha256,
      deploymentId: t.deploymentId,
      bootId: t.bootId,
      observedAt: (
        await db.pool.query("SELECT clock_timestamp() t")
      ).rows[0].t.toISOString(),
      liveObserved: true,
      originalDisabledCommandObserved: true,
      allFourFlagsFalseObserved: true,
    });
    const active = await ledger.activateControlled(t),
      sourceExecutor = ledger.controlledSourceUploads(),
      signal = new AbortController();
    const bound = await ledger.bindMatchedPolicy(
      await ledger.reserveRequest(
        active,
        p.requests!.candidates.find((c) => c.method === "PUT")!.key,
      ),
      {
        policyKey: "upload",
        instanceKeys: lowered.policies
          .find((o) => o.policyKey === "upload")!
          .instances.map((i) => i.instanceKey),
      },
    );
    const sourceContext = sourceExecutor.issue(
      bound,
      {
        actorId: actor,
        sessionId,
        initiationFingerprint: fingerprint,
        contentType: initiation.mime,
        contentLength: input.length,
        inputSha256: createHash("sha256").update(input).digest("hex"),
      },
      signal.signal,
    );
    let sendHook: ((command: object) => Promise<void>) | undefined;
    const objects = new Map<
        string,
        { bytes: Buffer; metadata: Record<string, string>; version: string }
      >(),
      calls: { method: string; key: string }[] = [];
    const storage = new R2AttachmentStorage(
      {
        classification: "approved-test",
        endpoint:
          "https://0123456789abcdef0123456789abcdef.r2.cloudflarestorage.com",
        bucket: "congdongngonngu",
        accessKeyId: "synthetic-key",
        secretAccessKey: "synthetic-secret",
      },
      {
        send: async (command: object) => {
          await sendHook?.(command);
          if (command instanceof PutObjectCommand) {
            const key = command.input.Key!,
              chunks: Buffer[] = [];
            for await (const chunk of command.input.Body as Readable)
              chunks.push(Buffer.from(chunk));
            const bytes = Buffer.concat(chunks),
              version =
                '"synthetic-' +
                createHash("sha256").update(key).digest("hex").slice(0, 16) +
                '"';
            objects.set(key, {
              bytes,
              metadata: { ...command.input.Metadata },
              version,
            });
            calls.push({ method: "PUT", key });
            return { ETag: version };
          }
          if (
            command instanceof HeadObjectCommand ||
            command instanceof GetObjectCommand
          ) {
            const key = command.input.Key!,
              object = objects.get(key);
            calls.push({
              method: command instanceof HeadObjectCommand ? "HEAD" : "GET",
              key,
            });
            if (!object)
              throw Object.assign(Error("synthetic missing"), {
                $metadata: { httpStatusCode: 404 },
              });
            return {
              ContentLength: object.bytes.length,
              Metadata: object.metadata,
              ETag: object.version,
              ...(command instanceof GetObjectCommand
                ? { Body: Readable.from([object.bytes]) }
                : {}),
            };
          }
          throw Error("unexpected provider operation");
        },
        destroy: () => {},
      },
    );
    const temporaryRoot = await mkdtemp(
      path.join(tmpdir(), "phase30-image-finalize-"),
    );
    const nativeVideo =
      format === "VIDEO" ? await options.videoProcessor?.(input) : undefined;
    const video =
      format === "VIDEO" && !nativeVideo
        ? await (
            await import("./controlled-video-job.fixture")
          ).createSqlVideoProcessor(input, options.video)
        : undefined;
    const processor =
      nativeVideo?.processor ??
      video?.processor ??
      new ImageProcessor({
        temporaryRoot,
        workerFile: path.join(compiled, "processing/image-worker.js"),
      });
    const close = async () => {
      if (processor instanceof ImageProcessor) await processor.shutdown();
      video?.releaseOriginal();
      await nativeVideo?.close();
      sqlHook = undefined;
      storage.close();
      if (
        !temporaryRoot.startsWith(
          path.join(tmpdir(), "phase30-image-finalize-"),
        )
      )
        throw Error("unsafe scratch");
      await rm(temporaryRoot, { recursive: true, force: true });
    };
    try {
      await new AttachmentUploadService(db.pool, storage, capabilities, {
        temporaryRoot,
        controlled: sourceExecutor,
      }).upload(
        {
          actorId: actor,
          attachmentId: draft.id,
          contentType: initiation.mime,
          contentLength: input.length,
          body: Readable.from([input]),
          signal: signal.signal,
          reauthorize: async () => {},
        },
        sourceContext,
      );
      const manager =
        format === "VIDEO"
          ? new ControlledVideoFinalizations(
              proofPool,
              declarations,
              lowered,
              processor as ControlledVideoProcessor,
              sourceExecutor,
              (handle) => ({
                handle: ledger.requireMatchedBoundOperation(handle),
                active,
              }),
            )
          : ledger.controlledImageFinalizations(
              declarations,
              lowered,
              processor as ImageProcessor,
            );
      const context =
        options.reserve === false
          ? undefined
          : await (async () => {
              const finalizeBound = await ledger.bindMatchedPolicy(
                await ledger.reserveRequest(
                  active,
                  p.requests!.candidates.find((c) =>
                    c.path.endsWith("/finalize"),
                  )!.key,
                ),
                {
                  policyKey: "finalize",
                  instanceKeys: lowered.policies
                    .find((o) => o.policyKey === "finalize")!
                    .instances.map((i) => i.instanceKey),
                },
              );
              return manager.issue(
                finalizeBound,
                {
                  actorId: actor,
                  sessionId,
                  initiationFingerprint: fingerprint,
                },
                signal.signal,
              );
            })();
      const service = new AttachmentFinalizeService(
        proofPool,
        storage,
        capabilities,
        {
          ...(format === "VIDEO"
            ? { controlledVideos: manager as ControlledVideoFinalizations }
            : {
                controlledImages: manager as ReturnType<
                  RunLedger["controlledImageFinalizations"]
                >,
              }),
          ...(options.status
            ? {
                controlledStatuses: ledger.controlledFinalizeStatuses(
                  declarations,
                  lowered,
                ),
              }
            : {}),
          ...(options.moderation ? { moderation: options.moderation } : {}),
        },
      );
      return {
        setSqlHook: (hook: typeof sqlHook) => {
          sqlHook = hook;
        },
        setSendHook: (hook: typeof sendHook) => {
          sendHook = hook;
        },
        actor,
        sessionId,
        declarations,
        lowered,
        ledger,
        video,
        proofPool,
        status: options.status
          ? ledger.controlledFinalizeStatuses(declarations, lowered)
          : undefined,
        manager,
        processor,
        active,
        sourceExecutor,
        bindFinalizer: async () =>
          ledger.bindMatchedPolicy(
            await ledger.reserveRequest(
              active,
              p.requests!.candidates.find((c) => c.path.endsWith("/finalize"))!
                .key,
            ),
            {
              policyKey: "finalize",
              instanceKeys: lowered.policies
                .find((o) => o.policyKey === "finalize")!
                .instances.map((i) => i.instanceKey),
            },
          ),
        id: draft.id,
        p,
        context,
        service,
        storage,
        calls,
        objects,
        close,
        signal,
      };
    } catch (error) {
      await close();
      throw error;
    }
  }

  return {
    db,
    table,
    pipeline,
    sqlTrace,
    sqlFailures,
    reset,
    open: async () => {
      await openDatabase();
      await compileImage();
    },
    close,
  };
}

/** Existing Jest entry preserves case registration; lifecycle itself has no framework dependency. */
export function createControlledMediaSqlFixture(
  format: "IMAGE" | "VIDEO" = "IMAGE",
) {
  const fixture = createControlledMediaSqlHarness(format);
  beforeEach(fixture.reset);
  beforeAll(fixture.open, 180000);
  afterAll(fixture.close);
  return fixture;
}
