import type { ControlledFinalizeStatusContext } from "../../src/attachments/test-admission/controlled-finalize-status";
import { Readable } from "node:stream";
import { AttachmentLifecycleLedger } from "../../src/attachments/lifecycle/attachment-lifecycle-ledger";
import { transaction } from "../../src/study-groups/study-group.store";
import {
  PutObjectCommand,
  HeadObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand,
  ListObjectsV2Command,
} from "@aws-sdk/client-s3";
import { R2AttachmentStorage } from "../../src/attachments/storage/r2-attachment-storage";
import { AttachmentFinalizeService } from "../../src/attachments/service/attachment-finalize-service";
import { FinalizePolicyBinding } from "../../src/attachments/test-admission/finalize-policy-binding";
import { ATTACHMENT_FINALIZE_POLICY } from "../../src/attachments/http/attachment-finalize-policy.port";
import type { ControlledTextFinalizationContext } from "../../src/attachments/test-admission/controlled-text-finalize";
import { randomUUID, createHash } from "node:crypto";
import { readdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Pool, PoolClient } from "pg";
import type { Response, RequestHandler } from "express";
import { Test } from "@nestjs/testing";
import { ConfigService } from "@nestjs/config";
import request from "supertest";
import { SqlHarness } from "../phase22/sql-harness";
import { RunLedger } from "../../src/attachments/test-admission/run-ledger";
import { RUN_LEDGER_DDL } from "../../src/attachments/test-admission/run-ledger-schema";
import { ACTIVATION_CONTROL_DDL } from "../../src/attachments/test-admission/activation-control-schema";
import {
  ActivationControlRepository,
  type ControlTuple,
} from "../../src/attachments/test-admission/activation-control";
import { RequestAccounting } from "../../src/attachments/test-admission/request-accounting";
import { createDiagnosticBodyParser } from "../../src/attachments/test-admission/diagnostic-body-parser";
import { validatePinnedDeclarations } from "../../src/attachments/test-admission/pinned-declarations";
import { lowerPinnedRequestPlan } from "../../src/attachments/test-admission/request-plan-lowering";
import { SourceUploadPolicyBinding } from "../../src/attachments/test-admission/source-upload-policy-binding";
import {
  createPinnedPlanRoot,
  createPinnedPlanOptions,
} from "./pinned-plan-fixture";
import {
  AttachmentController,
  ATTACHMENT_HTTP_APPLICATION,
} from "../../src/attachments/http/attachment.controller";
import { ATTACHMENT_UPLOAD_POLICY } from "../../src/attachments/http/attachment-upload-policy.port";
import { AttachmentInitiationRepository } from "../../src/attachments/initiation/attachment-initiation-repository";
import { AttachmentUploadService } from "../../src/attachments/service/attachment-upload-service";
import { AttachmentRuntime } from "../../src/attachments/attachment-runtime";
import {
  createPutSupervisionAuthority,
  supervisionIdentity,
  type PlannedPutSupervisionIdentity,
} from "../../src/attachments/storage/put-supervision-proof";
import type {
  AttachmentStorage,
  AttachmentObjectLocator,
  AttachmentPutSupervision,
} from "../../src/attachments/storage/attachment-storage.port";
import type { ControlledSourceUploadContext } from "../../src/attachments/test-admission/controlled-source-upload";
import { SessionService } from "../../src/auth/session/session.service";
import { AccessTokenService } from "../../src/auth/crypto/access-token";
import { OptionalAccessTokenGuard } from "../../src/community/optional-access-token.guard";
import { IDENTITY_REPOSITORY } from "../../src/identity/identity.module";
import { InMemoryIdentityRepository } from "../../src/identity/identity.repository";
import { configureApp } from "../../src/app.setup";

/** Real native HTTP/auth/parser and owned PostgreSQL, with a supervised fake
 * transport only. TEXT is explicitly enabled in this proof service; the actual
 * ordinary runtime/config stay four-false. Synthetic control is not boot or
 * deployment evidence, and no provider, worker or fixed schema is activated. */
describe("native controlled TEXT source to genuine READY with original observations", () => {
  const db = new SqlHarness();
  const capabilities = {
    enabled: true,
    text: true,
    image: false,
    video: false,
  };
  const table = (name: string) => '"' + db.schema + '".' + name;
  let language: string;
  beforeAll(async () => {
    await db.open();
    if (!/^phase22_test_[a-f0-9]{32}$/.test(db.schema))
      throw Error("unsafe proof schema");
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
    await db.pool.query(
      RUN_LEDGER_DDL.replace(/phase30_test_execution/g, db.schema),
    );
    await db.pool.query(
      ACTIVATION_CONTROL_DDL.replace(/phase30_test_execution/g, db.schema),
    );
    language = (
      await db.pool.query(
        "INSERT INTO languages(code,slug,native_name,english_name,vietnamese_name) VALUES('en','english','English','English','English') ON CONFLICT(code) DO UPDATE SET active=true RETURNING id",
      )
    ).rows[0].id;
  }, 180000);
  afterAll(async () => db.close());
  type Send = (
    client: PoolClient,
    sql: string,
    values?: unknown[],
  ) => Promise<any>;
  async function fixture(
    ordinary = false,
    proofOptions: {
      send?: Send;
      expiresInMs?: number;
      payload?: string;
      statusAttempts?: number;
      replayAttempts?: number;
      beforeSend?: (command: unknown) => Promise<void>;
    } = {},
  ) {
    const payload = proofOptions.payload ?? "abc",
      sourceBytes = Buffer.byteLength(payload);
    const temporaryRoot = await mkdtemp(
      path.join(tmpdir(), "phase30-source-http-"),
    );
    const identity = new InMemoryIdentityRepository();
    const pool = {
      connect: async () => {
        const c = await db.pool.connect();
        return {
          query: (sql: string, values?: unknown[]) =>
            proofOptions.send
              ? proofOptions.send(
                  c,
                  sql.replace(/phase30_test_execution/g, db.schema),
                  values,
                )
              : c.query(
                  sql.replace(/phase30_test_execution/g, db.schema),
                  values,
                ),
          release: () => c.release(),
        };
      },
    } as unknown as Pool;
    const ledger = new RunLedger(pool),
      controls = new ActivationControlRepository(pool),
      executor = ledger.controlledSourceUploads();
    const config = new ConfigService({
      app: { environment: "test", corsOrigins: ["http://localhost:5173"] },
      auth: {
        accessSecret: "synthetic-source-http-access-secret-32bytes",
        refreshSecret: "synthetic-source-http-refresh-secret-32bytes",
        accessTtlSeconds: 600,
        refreshTtlSeconds: 3600,
        refreshCookieName: "cdn_refresh",
        csrfCookieName: "cdn_csrf",
      },
      attachments: { enabled: false, image: false, video: false, text: false },
      swagger: { enabled: false },
    });
    const ordinaryRuntime = new AttachmentRuntime(config);
    const objects = new Map<
      string,
      { bytes: Buffer; Metadata: Record<string, string>; ETag: string }
    >();
    const send = jest.fn(async (command: unknown) => {
      await proofOptions.beforeSend?.(command);
      if (command instanceof PutObjectCommand) {
        const chunks: Buffer[] = [];
        for await (const part of command.input.Body as Readable)
          chunks.push(Buffer.from(part));
        const bytes = Buffer.concat(chunks);
        expect(bytes.length).toBe(command.input.ContentLength);
        const value = {
          bytes,
          Metadata: { ...command.input.Metadata! },
          ETag: '"synthetic-' + command.input.Metadata!["object-id"] + '"',
        };
        objects.set(command.input.Key!, value);
        return { ETag: value.ETag };
      }
      if (
        command instanceof HeadObjectCommand ||
        command instanceof GetObjectCommand
      ) {
        const value = objects.get(command.input.Key!);
        if (!value)
          throw Object.assign(Error("synthetic missing object"), {
            $metadata: { httpStatusCode: 404 },
          });
        return {
          ContentLength: value.bytes.length,
          Metadata: { ...value.Metadata },
          ETag: value.ETag,
          ...(command instanceof GetObjectCommand
            ? { Body: Readable.from([Buffer.from(value.bytes)]) }
            : {}),
        };
      }
      if (command instanceof DeleteObjectCommand) {
        objects.delete(command.input.Key!);
        return {};
      }
      if (command instanceof ListObjectsV2Command)
        return {
          IsTruncated: false,
          Contents: [...objects.keys()]
            .filter((k) => k.startsWith(command.input.Prefix!))
            .map((Key) => ({ Key })),
        };
      throw Error("Unplanned provider command forbidden");
    });
    const storage = new R2AttachmentStorage(
      {
        classification: "approved-test",
        endpoint:
          "https://0123456789abcdef0123456789abcdef.r2.cloudflarestorage.com",
        bucket: "congdongngonngu",
        accessKeyId: "synthetic-key",
        secretAccessKey: "synthetic-secret",
      },
      { send, destroy: () => {} },
    );
    let service = new AttachmentUploadService(pool, storage, capabilities, {
      temporaryRoot,
      controlled: executor,
    });
    const finalizations = ledger.controlledTextFinalizations();
    let finalizeService = new AttachmentFinalizeService(
      pool,
      storage,
      capabilities,
      { controlled: finalizations },
    );
    let accounting: RequestAccounting | undefined,
      binder: SourceUploadPolicyBinding | undefined,
      finalizeBinder: FinalizePolicyBinding | undefined;
    const adapter = {
      upload: (
        input: Parameters<AttachmentUploadService["upload"]>[0],
        context: ControlledSourceUploadContext,
      ) => service.upload(input, context),
      finalize: (
        input: Parameters<AttachmentFinalizeService["finalize"]>[0],
        context:
          ControlledTextFinalizationContext | ControlledFinalizeStatusContext,
      ) =>
        ordinary
          ? ordinaryRuntime.finalize(input, context)
          : finalizeService.finalize(input, context),
    };
    const module = await Test.createTestingModule({
      controllers: [AttachmentController],
      providers: [
        { provide: ConfigService, useValue: config },
        { provide: IDENTITY_REPOSITORY, useValue: identity },
        SessionService,
        AccessTokenService,
        OptionalAccessTokenGuard,
        { provide: ATTACHMENT_HTTP_APPLICATION, useValue: adapter },
        {
          provide: ATTACHMENT_FINALIZE_POLICY,
          useValue: {
            bind: (
              req: Parameters<FinalizePolicyBinding["bind"]>[0],
              id: string,
              res: Response,
            ) => {
              if (!finalizeBinder) throw Error("proof not ready");
              return finalizeBinder.bind(req, id, res);
            },
          },
        },
        {
          provide: ATTACHMENT_UPLOAD_POLICY,
          useValue: {
            bind: (
              req: Parameters<SourceUploadPolicyBinding["bind"]>[0],
              id: string,
              res: Response,
            ) => {
              if (!binder) throw Error("proof not ready");
              return binder.bind(req, id, res);
            },
          },
        },
      ],
    }).compile();
    const app = module.createNestApplication({ bodyParser: false });
    const middleware: RequestHandler = (req, res, next) => {
      if (!accounting) throw Error("proof not ready");
      return accounting.middleware(req, res, next);
    };
    configureApp(app, {
      attachmentRequestAccounting: middleware,
      attachmentBodyParser: createDiagnosticBodyParser({
        peekCandidate: (req) => accounting!.peekCandidate(req),
        peekBodyRemaining: (req) => accounting!.peekBodyRemaining(req),
      }),
    });
    await app.init();
    const close = async () => {
      try {
        await app.close();
        storage.close();
      } finally {
        if (
          !temporaryRoot.startsWith(path.join(tmpdir(), "phase30-source-http-"))
        )
          throw Error("unsafe owned temp");
        await rm(temporaryRoot, { recursive: true, force: true });
      }
    };
    try {
      const user = await identity.createUser({
        email: randomUUID() + "@phase30.invalid",
        displayName: "Synthetic native source",
        passwordHash: null,
        status: "ACTIVE",
        emailVerifiedAt: new Date(),
      });
      await db.pool.query(
        "INSERT INTO users(id,email,normalized_email,display_name,status,email_verified_at) VALUES($1,$2,$2,'Synthetic native source','ACTIVE',clock_timestamp())",
        [user.id, user.email],
      );
      const sessions = app.get(SessionService),
        credentials = await sessions.issue(user, {
          append: () => {},
        } as unknown as Response);
      const remap = new Map<string, string>();
      let raw = JSON.stringify(createPinnedPlanRoot()).replace(
        /[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}/g,
        (id) => {
          if (!remap.has(id)) remap.set(id, randomUUID());
          return remap.get(id)!;
        },
      );
      let root = JSON.parse(raw) as ReturnType<typeof createPinnedPlanRoot>;
      const body = {
        clientUploadId: randomUUID(),
        scope: {
          kind: "COMMUNITY",
          postType: "DISCUSSION",
          languageId: language,
          visibility: "PUBLIC",
        },
        filename: "source.txt",
        mime: "text/plain",
        bytes: sourceBytes,
      };
      const draft = await new AttachmentInitiationRepository(
        pool,
        capabilities,
      ).initiate(user.id, body);
      if (!("id" in draft)) throw Error("unexpected bound fixture");
      raw = raw.split(root.inventory.attachments[0].id).join(draft.id);
      root = JSON.parse(raw) as typeof root;
      const sha256 = createHash("sha256").update(payload).digest("hex");
      Object.assign(root.inventory.attachments[0].initiation, body);
      root.inventory.attachments[0].ownerId = user.id;
      root.inventory.attachments[0].sourceSha256 = sha256;
      root.inventory.actors[0] = {
        id: user.id,
        sessionIds: [credentials.sessionId],
      };
      const thumbnail = root.objectIdentities.find(
        (o) => o.variant === "thumbnail",
      )!;
      const removed = new Set([
        thumbnail.objectId,
        thumbnail.putClaimId,
        thumbnail.supervisionId,
      ]);
      root.objectIdentities = root.objectIdentities.filter(
        (o) => o.variant !== "thumbnail",
      );
      root.allocationSlots = root.allocationSlots.filter(
        (s) => !removed.has(s.id),
      );
      for (const operation of root.operations) {
        operation.principal = {
          kind: "ACTOR",
          actorId: user.id,
          sessionId: credentials.sessionId,
        };
        operation.slotKeys = (operation.slotKeys as string[]).filter((k) =>
          root.allocationSlots.some((s) => s.key === k),
        );
        if (operation.kind === "INITIATE")
          operation.body = root.inventory.attachments[0].initiation;
        if (operation.kind === "UPLOAD")
          Object.assign(operation, {
            contentType: "text/plain",
            contentLength: sourceBytes,
            inputSha256: sha256,
            transmittedBytes: sourceBytes,
            charges: {
              ...(operation.charges as object),
              ingressBytes: sourceBytes,
            },
          });
      }
      const source = root.objectIdentities.find((o) => o.variant === "source")!,
        owner = randomUUID(),
        job = randomUUID();
      root.allocationSlots.push(
        {
          key: "upload-owner",
          operationKey: "upload",
          role: "UPLOAD_OWNER",
          id: owner,
          attachmentId: draft.id,
        },
        {
          key: "source-cleanup-job",
          operationKey: "source-cleanup",
          role: "CLEANUP_JOB",
          id: job,
          attachmentId: draft.id,
        },
      );
      (
        root.operations.find((o) => o.kind === "UPLOAD")!.slotKeys as string[]
      ).push("upload-owner");
      const normalized = root.objectIdentities.find(
          (o) => o.variant === "normalized",
        )!,
        processingOwner = randomUUID(),
        normalizedJob = randomUUID();
      root.allocationSlots.push(
        {
          key: "processing-owner",
          operationKey: "finalize",
          role: "PROCESSING_OWNER",
          id: processingOwner,
          attachmentId: draft.id,
        },
        {
          key: "normalized-cleanup-job",
          operationKey: "normalized-cleanup",
          role: "CLEANUP_JOB",
          id: normalizedJob,
          attachmentId: draft.id,
        },
      );
      (
        root.operations.find((o) => o.kind === "FINALIZE")!.slotKeys as string[]
      ).push("processing-owner");
      const replayOwners = Array.from(
        { length: proofOptions.replayAttempts ?? 0 },
        () => randomUUID(),
      );
      if (replayOwners.length) {
        const operation = root.operations.find((o) => o.kind === "UPLOAD")!;
        Object.assign(operation, {
          creatorAttemptKey: "z-creator",
          attemptKeys: [
            "z-creator",
            ...replayOwners.map((_, i) => "a-replay-" + i),
          ],
          replayOwners: replayOwners.map((_, i) => ({
            attemptKey: "a-replay-" + i,
            slotKey: "replay-owner-" + i,
          })),
        });
        replayOwners.forEach((id, i) => {
          const key = "replay-owner-" + i;
          root.allocationSlots.push({
            key,
            id,
            role: "REPLAY_OWNER",
            operationKey: "upload",
            attachmentId: draft.id,
          });
          (operation.slotKeys as string[]).push(key);
        });
      }
      if (proofOptions.statusAttempts) {
        Object.assign(
          root.operations.find((o) => o.kind === "FINALIZE")!,
          {
            producerAttemptKey: "z-producer",
            attemptKeys: [
              "z-producer",
              ...Array.from(
                { length: proofOptions.statusAttempts },
                (_, i) => "a-status-" + i,
              ),
            ],
            statusCharges: {
              authenticatedRequests: 1,
              anonymousRequests: 0,
              ingressBytes: 0,
              authenticatedEgressBytes: 0,
              anonymousEgressBytes: 0,
              processingAttempts: 0,
            },
          },
        );
      }
      const now = (
        (await db.pool.query("SELECT clock_timestamp() t")).rows[0].t as Date
      ).getTime();
      root.envelope.notBefore = new Date(now - 1000).toISOString();
      root.envelope.expiresAt = new Date(
        now + (proofOptions.expiresInMs ?? 180000),
      ).toISOString();
      const literal = {
          ...root,
          normalizedCleanup: [
            {
              key: "normalized-cleanup",
              creatorOperationKey: "finalize",
              attachmentId: draft.id,
              objectId: normalized.objectId,
              jobSlotKey: "normalized-cleanup-job",
            },
          ],
          internalCleanup: [
            {
              key: "source-cleanup",
              sourceOperationKey: "upload",
              retirementOperationKey: "finalize",
              attachmentId: draft.id,
              objectId: source.objectId,
              jobSlotKey: "source-cleanup-job",
            },
          ],
        },
        options = createPinnedPlanOptions(literal);
      options.nowMs = now;
      options.receipt.observedAt = new Date(now).toISOString();
      const declarations = validatePinnedDeclarations(options)!,
        lowered = lowerPinnedRequestPlan(declarations),
        p = lowered.prepared;
      const replays = replayOwners.length
        ? ledger.controlledCompletedUploadReplays(declarations, lowered)
        : undefined;
      if (replays)
        service = new AttachmentUploadService(pool, storage, capabilities, {
          temporaryRoot,
          controlled: executor,
          controlledReplays: replays,
        });
      const statuses = proofOptions.statusAttempts
        ? ledger.controlledFinalizeStatuses(declarations, lowered)
        : undefined;
      if (statuses)
        finalizeService = new AttachmentFinalizeService(
          pool,
          storage,
          capabilities,
          { controlled: finalizations, controlledStatuses: statuses },
        );
      await ledger.prepare(p);
      const tuple: ControlTuple = {
        runId: p.runId,
        activationId: p.activationId,
        sourceSha: p.sourceSha,
        manifestSha256: p.manifestSha256,
        service: "srv-dahnerh594qs73fp3420",
        branch: "dev",
        deploymentId: declarations.deploymentId,
        bootId: randomUUID(),
        notBefore: p.notBefore,
        expiresAt: p.expiresAt,
      };
      await controls.arm(tuple);
      await controls.storeReceipt(tuple, {
        service: tuple.service,
        branch: tuple.branch,
        sha: tuple.sourceSha,
        manifestSha256: tuple.manifestSha256,
        deploymentId: tuple.deploymentId,
        bootId: tuple.bootId,
        observedAt: (
          (await db.pool.query("SELECT clock_timestamp() t")).rows[0].t as Date
        ).toISOString(),
        liveObserved: true,
        originalDisabledCommandObserved: true,
        allFourFlagsFalseObserved: true,
      });
      accounting = new RequestAccounting(
        ledger,
        await ledger.activateControlled(tuple),
        lowered.coarse,
      );
      binder = new SourceUploadPolicyBinding(
        declarations,
        lowered,
        accounting,
        ledger,
        executor,
        replays,
      );
      finalizeBinder = new FinalizePolicyBinding(
        declarations,
        lowered,
        accounting,
        ledger,
        finalizations,
        statuses,
      );
      const issue = jest.spyOn(finalizations, "issue"),
        authenticate = jest.spyOn(sessions, "authenticate");
      const state = async () => ({
        counters: (
          await db.pool.query(
            "SELECT counters FROM " + table("runs") + " WHERE run_id=$1",
            [p.runId],
          )
        ).rows[0].counters,
        operation: (
          await db.pool.query(
            "SELECT state FROM " +
              table("bound_operations") +
              " WHERE run_id=$1 AND policy_key=$2",
            [p.runId, "upload"],
          )
        ).rows,
        slots: (
          await db.pool.query(
            "SELECT role,id,state FROM " +
              table("slots") +
              " WHERE run_id=$1 AND operation_key=$2 ORDER BY role",
            [
              p.runId,
              lowered.policies.find((p) => p.policyKey === "upload")!
                .instances[0].instanceKey,
            ],
          )
        ).rows,
        jobs: (
          await db.pool.query(
            "SELECT id FROM attachment_cleanup_jobs WHERE attachment_id=$1",
            [draft.id],
          )
        ).rows,
      });
      return {
        app,
        close,
        prepared: p,
        prepare: (value: typeof p) => ledger.prepare(value),
        expiresAt: p.expiresAt,
        retry: () => service.retryControlledRetirements(),
        credentials,
        payload,
        issue,
        authenticate,
        send,
        objects,
        cleanupSource: async () => {
          // Exact proof-owned source/job only; synthetic SDK transport, no global worker.
          const lifecycle = new AttachmentLifecycleLedger();
          const claim = await transaction(pool, (c) =>
            lifecycle.claimCleanup(
              c,
              { attachmentId: draft.id, objectId: source.objectId, jobId: job },
              randomUUID(),
            ),
          );
          if (!claim.expected) throw Error("missing acknowledged source");
          await storage.deleteOwned(claim.expected);
          await storage.confirmAbsent(claim.manifest.locator);
          await transaction(pool, (c) => lifecycle.finishCleanup(c, claim));
        },
        replayOwners,
        normalized,
        processingOwner,
        normalizedJob,
        sessions,
        user,
        source,
        owner,
        job,
        runId: p.runId,
        attachmentId: draft.id,
        url: "/api/v1/attachments/" + draft.id + "/content",
        state,
      };
    } catch (error) {
      await close();
      throw error;
    }
  }

  const upload = async (f: Awaited<ReturnType<typeof fixture>>) =>
    request(f.app.getHttpServer())
      .put(f.url)
      .set("Authorization", "Bearer " + f.credentials.accessToken)
      .set("Content-Type", "text/plain")
      .send(f.payload)
      .expect(200);
  const finalizeUrl = (f: Awaited<ReturnType<typeof fixture>>) =>
    "/api/v1/attachments/" + f.attachmentId + "/finalize";
  const finalizeCall = (f: Awaited<ReturnType<typeof fixture>>) =>
    request(f.app.getHttpServer())
      .post(finalizeUrl(f))
      .set("Authorization", "Bearer " + f.credentials.accessToken);
  it("admission SQL rejects mode mixing below JS preparation and keeps sealed mode immutable", async () => {
    let mutation: "NULL_MIX" | "BAD_MODE" | "WRONG_STATUS_CHARGE" | undefined;
    const f = await fixture(false, {
      statusAttempts: 1,
      send: async (c, sql, values) => {
        let actual = values;
        if (
          mutation &&
          sql.includes("INSERT INTO") &&
          sql.includes("bound_operations(") &&
          values?.[9] === "STATUS_ONLY"
        ) {
          actual = [...values];
          if (mutation === "NULL_MIX") actual[9] = null;
          if (mutation === "BAD_MODE") actual[9] = "PRODUCER";
          if (mutation === "WRONG_STATUS_CHARGE") actual[5] = 1;
        }
        return c.query(sql, actual);
      },
    });
    try {
      // Exact owned-schema adversarial SQL metadata proof only; this creates no
      // private producer/context authority and sends no provider commands.
      for (const mode of [
        "NULL_MIX",
        "BAD_MODE",
        "WRONG_STATUS_CHARGE",
      ] as const) {
        const remap = new Map<string, string>();
        const q = JSON.parse(
          JSON.stringify(f.prepared).replace(
            /[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}/g,
            (id) => {
              if (!remap.has(id)) remap.set(id, randomUUID());
              return remap.get(id)!;
            },
          ),
        );
        q.manifestSha256 = createHash("sha256")
          .update(randomUUID())
          .digest("hex");
        mutation = undefined;
        await expect(f.prepare(q)).resolves.toBeUndefined();
        const other = JSON.parse(
          JSON.stringify(q)
            .split(q.runId)
            .join(randomUUID())
            .replace(q.activationId, randomUUID()),
        );
        other.manifestSha256 = createHash("sha256")
          .update(randomUUID())
          .digest("hex");
        // Remap every slot/object identity as well, preserving the complete graph.
        const ids = new Map<string, string>();
        const invalid = JSON.parse(
          JSON.stringify(other).replace(
            /[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}/g,
            (id) => {
              if (!ids.has(id)) ids.set(id, randomUUID());
              return ids.get(id)!;
            },
          ),
        );
        mutation = mode;
        await expect(f.prepare(invalid)).rejects.toThrow();
        mutation = undefined;
        expect(
          (
            await db.pool.query(
              "SELECT 1 FROM " + table("runs") + " WHERE run_id=$1",
              [invalid.runId],
            )
          ).rowCount,
        ).toBe(0);
        await expect(
          db.pool.query(
            "UPDATE " +
              table("bound_operations") +
              " SET finalization_mode=NULL WHERE run_id=$1 AND finalization_mode='STATUS_ONLY'",
            [q.runId],
          ),
        ).rejects.toThrow();
      }
      expect(f.send).not.toHaveBeenCalled();
    } finally {
      mutation = undefined;
      await f.close();
    }
  }, 90000);
  const actorReadRate = async (f: Awaited<ReturnType<typeof fixture>>) =>
    Number(
      (
        await db.pool.query(
          "SELECT COALESCE(sum(used),0) AS n FROM attachment_quota_counters WHERE kind='ACTOR' AND subject=$1 AND action='read'",
          [f.user.id],
        )
      ).rows[0].n,
    );
  it("native completed replay survives FINALIZE transfer and exact proof-owned source cleanup without any SDK call or read-rate", async () => {
    const f = await fixture(false, { replayAttempts: 1 });
    try {
      await upload(f);
      await finalizeCall(f).expect(200);
      await f.cleanupSource();
      const source = (
        await db.pool.query(
          "SELECT status,put_claim,put_supervision_id FROM attachment_objects WHERE id=$1",
          [f.source.objectId],
        )
      ).rows[0];
      expect(source).toEqual({
        status: "DELETED",
        put_claim: f.source.putClaimId,
        put_supervision_id: f.source.supervisionId,
      });
      const calls = f.send.mock.calls.length,
        rate = await actorReadRate(f),
        jobs = (await f.state()).jobs;
      const result = await upload(f);
      expect(result.body.data).toEqual({ state: "READY" });
      expect(f.send).toHaveBeenCalledTimes(calls);
      expect(await actorReadRate(f)).toBe(rate);
      expect((await f.state()).jobs).toEqual(jobs);
      expect((await f.state()).counters).toMatchObject({
        authenticatedRequests: 3,
        ingressBytes: 6,
        processingAttempts: 1,
      });
      expect(
        (
          await db.pool.query(
            "SELECT owner FROM attachment_upload_replay_leases WHERE attachment_id=$1",
            [f.attachmentId],
          )
        ).rows,
      ).toEqual([]);
      const slots = (
        await db.pool.query(
          "SELECT id,state FROM " +
            table("slots") +
            " WHERE run_id=$1 AND role='REPLAY_OWNER'",
          [f.runId],
        )
      ).rows;
      expect(slots).toEqual([{ id: f.replayOwners[0], state: "BURNED" }]);
    } finally {
      await f.close();
    }
  }, 90000);
  it("native STATUS reports historical READY without another producer, SDK call or cleanup identity", async () => {
    const f = await fixture(false, { statusAttempts: 2 });
    try {
      await upload(f);
      await finalizeCall(f).expect(200);
      const rateBefore = await actorReadRate(f);
      const calls = f.send.mock.calls.length,
        jobs = (await f.state()).jobs;
      for (let i = 0; i < 2; i++) {
        const result = await finalizeCall(f).expect(200);
        expect(result.body.data).toMatchObject({
          id: f.attachmentId,
          state: "READY",
        });
      }
      expect(await actorReadRate(f)).toBe(rateBefore + 2);
      expect(f.issue).toHaveBeenCalledTimes(1);
      expect(f.send).toHaveBeenCalledTimes(calls);
      expect((await f.state()).jobs).toEqual(jobs);
      expect((await f.state()).counters).toMatchObject({
        authenticatedRequests: 4,
        processingAttempts: 1,
        ingressBytes: 3,
      });
      const ops = (
        await db.pool.query(
          "SELECT policy_attempt_key,processing_attempts,slot_count,state FROM " +
            table("bound_operations") +
            " WHERE run_id=$1 AND policy_key=$2 ORDER BY operation_key",
          [f.runId, "finalize"],
        )
      ).rows;
      expect(ops).toEqual([
        {
          policy_attempt_key: "z-producer",
          processing_attempts: 1,
          slot_count: 5,
          state: "BOUND",
        },
        {
          policy_attempt_key: "a-status-0",
          processing_attempts: 0,
          slot_count: 0,
          state: "BOUND",
        },
        {
          policy_attempt_key: "a-status-1",
          processing_attempts: 0,
          slot_count: 0,
          state: "BOUND",
        },
      ]);
      await finalizeCall(f).expect(503);
      expect(f.send).toHaveBeenCalledTimes(calls);
      expect((await f.state()).counters).toMatchObject({
        authenticatedRequests: 4,
        processingAttempts: 1,
      });
    } finally {
      await f.close();
    }
  }, 90000);
  it("native STATUS observes busy PENDING while the original source HEAD remains blocked", async () => {
    let entered!: () => void,
      release!: () => void,
      blocked = false;
    const started = new Promise<void>((r) => {
        entered = r;
      }),
      pending = new Promise<void>((r) => {
        release = r;
      });
    const f = await fixture(false, {
      statusAttempts: 1,
      beforeSend: async (command) => {
        if (!blocked && command instanceof HeadObjectCommand) {
          blocked = true;
          entered();
          await pending;
        }
      },
    });
    let work: Promise<any> | undefined;
    try {
      await upload(f);
      work = finalizeCall(f).then((r) => r);
      await started;
      const calls = f.send.mock.calls.length,
        result = await finalizeCall(f).expect(200);
      expect(result.body.data).toMatchObject({
        id: f.attachmentId,
        state: "PENDING",
      });
      expect(f.send).toHaveBeenCalledTimes(calls);
      release();
      expect((await work).status).toBe(200);
      expect(await actorReadRate(f)).toBe(2);
      expect((await f.state()).counters).toMatchObject({
        authenticatedRequests: 3,
        processingAttempts: 1,
      });
    } finally {
      release();
      await work?.catch(() => {});
      await f.close();
    }
  }, 90000);
  it("native STATUS reports exact READY after producer publication acknowledgement loss without reallocation", async () => {
    let publishing = false,
      lost = false;
    const f = await fixture(false, {
      statusAttempts: 1,
      send: async (c, sql, values) => {
        if (sql.includes("UPDATE attachments SET state='READY'"))
          publishing = true;
        const result = await c.query(sql, values);
        if (publishing && !lost && sql === "COMMIT") {
          lost = true;
          throw Error("SYNTHETIC_READY_ACK_LOST");
        }
        return result;
      },
    });
    try {
      await upload(f);
      await finalizeCall(f).expect(503);
      expect(lost).toBe(true);
      const calls = f.send.mock.calls.length,
        jobs = (await f.state()).jobs;
      expect(jobs).toEqual([{ id: f.job }]);
      const result = await finalizeCall(f).expect(200);
      expect(result.body.data).toMatchObject({
        id: f.attachmentId,
        state: "READY",
      });
      expect(f.send).toHaveBeenCalledTimes(calls);
      expect(f.issue).toHaveBeenCalledTimes(1);
      expect((await f.state()).jobs).toEqual(jobs);
      expect((await f.state()).counters).toMatchObject({
        authenticatedRequests: 3,
        processingAttempts: 1,
      });
    } finally {
      await f.close();
    }
  }, 90000);
  it("native family guard denials consume finite coarse attempts without issuing STATUS or another producer", async () => {
    const f = await fixture(false, { statusAttempts: 3 });
    try {
      await upload(f);
      await finalizeCall(f).expect(200);
      const calls = f.send.mock.calls.length,
        jobs = (await f.state()).jobs,
        rate = await actorReadRate(f);
      await request(f.app.getHttpServer())
        .post(finalizeUrl(f))
        .set("Authorization", "Bearer invalid")
        .expect(401);
      await request(f.app.getHttpServer())
        .post(finalizeUrl(f) + "?unexpected=1")
        .set("Authorization", "Bearer " + f.credentials.accessToken)
        .expect(400);
      await finalizeCall(f)
        .set("Cookie", "cdn_refresh=synthetic-present-cookie")
        .expect(403);
      expect(f.issue).toHaveBeenCalledTimes(1);
      expect(f.send).toHaveBeenCalledTimes(calls);
      expect(await actorReadRate(f)).toBe(rate);
      expect((await f.state()).jobs).toEqual(jobs);
      expect((await f.state()).counters).toMatchObject({
        authenticatedRequests: 5,
        processingAttempts: 1,
      });
      const modes = (
        await db.pool.query(
          "SELECT state FROM " +
            table("bound_operations") +
            " WHERE run_id=$1 AND finalization_mode='STATUS_ONLY'",
          [f.runId],
        )
      ).rows;
      expect(modes).toEqual([
        { state: "AVAILABLE" },
        { state: "AVAILABLE" },
        { state: "AVAILABLE" },
      ]);
      await finalizeCall(f).expect(503);
      expect(f.send).toHaveBeenCalledTimes(calls);
      expect((await f.state()).counters).toMatchObject({
        authenticatedRequests: 5,
        processingAttempts: 1,
      });
    } finally {
      await f.close();
    }
  }, 90000);
  it.each([
    "NATIVE_SESSION",
    "CURRENT_ACL",
    "RATE_ACK_LOST",
    "RUN_CLOSE",
  ] as const)(
    "native STATUS denies %s after committed read-rate without returning DTO or restarting production",
    async (mode) => {
      let armed = false,
        rate = false,
        fired = false,
        afterRate!: () => Promise<void>;
      const f = await fixture(false, {
        statusAttempts: 1,
        send: async (c, sql, values) => {
          if (
            armed &&
            sql.startsWith("UPDATE attachment_quota_counters SET used=") &&
            values?.[2] === "read"
          )
            rate = true;
          const result = await c.query(sql, values);
          if (armed && rate && sql === "COMMIT") {
            armed = false;
            fired = true;
            await afterRate();
          }
          return result;
        },
      });
      try {
        await upload(f);
        await finalizeCall(f).expect(200);
        const calls = f.send.mock.calls.length,
          jobs = (await f.state()).jobs,
          before = await actorReadRate(f);
        afterRate = async () => {
          if (mode === "NATIVE_SESSION")
            await f.sessions.logout(f.credentials.sessionId, {
              append: () => {},
            } as unknown as Response);
          if (mode === "CURRENT_ACL")
            await db.pool.query(
              "UPDATE users SET status='DISABLED' WHERE id=$1",
              [f.user.id],
            );
          if (mode === "RUN_CLOSE")
            await db.pool.query(
              "UPDATE " + table("runs") + " SET state='CLOSED' WHERE run_id=$1",
              [f.runId],
            );
          if (mode === "RATE_ACK_LOST")
            throw Error("SYNTHETIC_STATUS_RATE_ACK_LOST");
        };
        armed = true;
        const result = await finalizeCall(f).expect(
          mode === "NATIVE_SESSION" ? 401 : mode === "CURRENT_ACL" ? 404 : 503,
        );
        expect(fired).toBe(true);
        expect(result.body.data?.state).toBeUndefined();
        expect(await actorReadRate(f)).toBe(before + 1);
        expect(f.send).toHaveBeenCalledTimes(calls);
        expect((await f.state()).jobs).toEqual(jobs);
        expect(f.issue).toHaveBeenCalledTimes(1);
        expect((await f.state()).counters).toMatchObject({
          authenticatedRequests: 3,
          processingAttempts: 1,
        });
        expect(
          (
            await db.pool.query("SELECT state FROM attachments WHERE id=$1", [
              f.attachmentId,
            ])
          ).rows[0].state,
        ).toBe("READY");
        expect(
          (
            await db.pool.query(
              "SELECT state FROM " +
                table("bound_operations") +
                " WHERE run_id=$1 AND policy_attempt_key=$2",
              [f.runId, "a-status-0"],
            )
          ).rows,
        ).toEqual([{ state: "BOUND" }]);
      } finally {
        armed = false;
        await f.close();
      }
    },
    90000,
  );
  it("performs genuine UTF-8 normalization and original observed source reads before exact READY/source ORPHAN publication", async () => {
    const f = await fixture(false, { payload: "\ufeffa" });
    try {
      await upload(f);
      const result = await request(f.app.getHttpServer())
        .post(finalizeUrl(f))
        .set("Authorization", "Bearer " + f.credentials.accessToken)
        .expect(200);
      expect(result.body.data).toMatchObject({
        id: f.attachmentId,
        state: "READY",
      });
      expect(f.issue).toHaveBeenCalledTimes(1);
      const commands = f.send.mock.calls.map(([c]) => c);
      expect(
        commands.filter((c) => c instanceof PutObjectCommand),
      ).toHaveLength(2);
      expect(
        commands.filter((c) => c instanceof HeadObjectCommand),
      ).toHaveLength(3);
      expect(
        commands.filter((c) => c instanceof GetObjectCommand),
      ).toHaveLength(1);
      const row = (
        await db.pool.query(
          "SELECT state,source_object_id,normalized_object_id,thumbnail_object_id,lease_owner,pending_slot_held FROM attachments WHERE id=$1",
          [f.attachmentId],
        )
      ).rows[0];
      expect(row).toMatchObject({
        state: "READY",
        source_object_id: f.source.objectId,
        normalized_object_id: f.normalized.objectId,
        thumbnail_object_id: null,
        lease_owner: null,
        pending_slot_held: false,
      });
      const normal = (
        await db.pool.query(
          "SELECT attempt_id,put_claim,put_supervision_id,sha256,byte_count FROM attachment_objects WHERE id=$1",
          [f.normalized.objectId],
        )
      ).rows[0];
      expect(normal).toMatchObject({
        attempt_id: f.normalized.attemptId,
        put_claim: f.normalized.putClaimId,
        put_supervision_id: f.normalized.supervisionId,
        sha256: createHash("sha256").update("a").digest("hex"),
        byte_count: "1",
      });
      const jobs = (
        await db.pool.query(
          "SELECT id,object_id,reason FROM attachment_cleanup_jobs WHERE attachment_id=$1",
          [f.attachmentId],
        )
      ).rows;
      expect(jobs).toEqual([
        { id: f.job, object_id: f.source.objectId, reason: "ORPHAN" },
      ]);
      const entries = (
        await db.pool.query(
          "SELECT kind,state,retirement_purpose FROM " +
            table("internal_cleanup_entries") +
            " WHERE run_id=$1 ORDER BY kind",
          [f.runId],
        )
      ).rows;
      expect(entries).toEqual([
        { kind: "NORMALIZED", state: "AVAILABLE", retirement_purpose: null },
        {
          kind: "SOURCE",
          state: "BOUND",
          retirement_purpose: "FINALIZE_SOURCE_ORPHAN",
        },
      ]);
      const slots = (
        await db.pool.query(
          "SELECT role,id,state FROM " +
            table("slots") +
            " WHERE run_id=$1 AND role=$2",
          [f.runId, "PROCESSING_OWNER"],
        )
      ).rows;
      expect(slots).toEqual([
        { role: "PROCESSING_OWNER", id: f.processingOwner, state: "BURNED" },
      ]);
      expect((await f.state()).counters).toMatchObject({
        authenticatedRequests: 2,
        ingressBytes: 4,
        processingAttempts: 1,
      });
    } finally {
      await f.close();
    }
  }, 60000);
  it.each(["token", "query", "csrf", "session"] as const)(
    "preserves native %s denial before any finalizer SDK or identity burn",
    async (mode) => {
      const f = await fixture();
      try {
        await upload(f);
        const calls = f.send.mock.calls.length;
        let token = f.credentials.accessToken;
        if (mode === "session")
          token = (
            await f.sessions.issue(f.user, {
              append: () => {},
            } as unknown as Response)
          ).accessToken;
        let call = request(f.app.getHttpServer()).post(
          finalizeUrl(f) + (mode === "query" ? "?unexpected=1" : ""),
        );
        call = call.set(
          "Authorization",
          mode === "token" ? "Bearer invalid" : "Bearer " + token,
        );
        if (mode === "csrf")
          call = call.set("Cookie", "cdn_refresh=synthetic-present-cookie");
        await call.expect(
          mode === "token"
            ? 401
            : mode === "query"
              ? 400
              : mode === "csrf"
                ? 403
                : 503,
        );
        expect(f.issue).not.toHaveBeenCalled();
        expect(f.send).toHaveBeenCalledTimes(calls);
        expect((await f.state()).jobs).toEqual([]);
        expect(
          (
            await db.pool.query(
              "SELECT state FROM " +
                table("bound_operations") +
                " WHERE run_id=$1 AND policy_key=$2",
              [f.runId, "finalize"],
            )
          ).rows,
        ).toEqual([{ state: "AVAILABLE" }]);
        expect((await f.state()).counters).toMatchObject({
          authenticatedRequests: 2,
          processingAttempts: 0,
          ingressBytes: 3,
        });
      } finally {
        await f.close();
      }
    },
    60000,
  );
  it("rejects an original controlled finalizer context at the ordinary four-false runtime after binding", async () => {
    const f = await fixture(true);
    try {
      await upload(f);
      const calls = f.send.mock.calls.length;
      await request(f.app.getHttpServer())
        .post(finalizeUrl(f))
        .set("Authorization", "Bearer " + f.credentials.accessToken)
        .expect(503);
      expect(f.issue).toHaveBeenCalledTimes(1);
      expect(f.send).toHaveBeenCalledTimes(calls);
      expect((await f.state()).jobs).toEqual([]);
      expect(
        (
          await db.pool.query("SELECT state FROM attachments WHERE id=$1", [
            f.attachmentId,
          ])
        ).rows,
      ).toEqual([{ state: "PENDING" }]);
      expect((await f.state()).counters).toMatchObject({
        authenticatedRequests: 2,
        processingAttempts: 1,
        ingressBytes: 3,
      });
    } finally {
      await f.close();
    }
  }, 60000);
});
