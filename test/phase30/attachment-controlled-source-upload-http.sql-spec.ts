import {AttachmentReadService} from "../../src/attachments/service/attachment-read-service";
import {ReadPolicyBinding} from "../../src/attachments/test-admission/read-policy-binding";
import {ATTACHMENT_REQUEST_POLICY} from "../../src/attachments/http/attachment-request-policy.port";
import { request as nativeRequest } from "node:http";
import {
  DiagnosticProcessBoot,
  diagnosticServiceManagers,
  type DiagnosticServiceAuthority,
} from "../../src/attachments/test-admission/diagnostic-process-boot";
import * as uploadTransport from "../../src/attachments/transport/attachment-upload";
import type { Readable } from "node:stream";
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
import { PostgresIdentityRepository } from "../../src/identity/postgres-identity.repository";
import { configureApp } from "../../src/app.setup";

/** Real native HTTP/auth/parser and owned PostgreSQL, with a supervised fake
 * transport only. Legacy cases explicitly enable TEXT; diagnostic cases use
 * the original boot authority with four-false capabilities and synthetic local
 * identity/control. None is deployment/provider evidence; no fixed schema is used. */
describe("native controlled source upload with exact planned ownership", () => {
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
  // Full per-case fixture isolation, not evidence of physical/provider cleanup.
  // Prove every transitive CASCADE relation belongs to our exact random schema.
  beforeEach(async () => {
    const closure = await db.pool.query(
      "WITH RECURSIVE targets(oid) AS (SELECT unnest(ARRAY[$1::regclass::oid,$2::regclass::oid]) UNION SELECT c.conrelid FROM pg_constraint c JOIN targets t ON c.confrelid=t.oid WHERE c.contype='f') SELECT DISTINCT n.nspname FROM targets t JOIN pg_class c ON c.oid=t.oid JOIN pg_namespace n ON n.oid=c.relnamespace",
      [table("attachments"), table("attachment_quota_counters")],
    );
    expect(closure.rows.length).toBeGreaterThan(0);
    expect(closure.rows.every((r) => r.nspname === db.schema)).toBe(true);
    await db.pool.query(
      "TRUNCATE TABLE " +
        table("attachments") +
        ", " +
        table("attachment_quota_counters") +
        " CASCADE",
    );
  });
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
      replay?: boolean;
      interrupted?: boolean;
      diagnostic?: boolean;
      controlledDelete?: boolean;
      missingDraft?: boolean;
      beforeProviderReceipt?: () => Promise<void>;
    } = {},
  ) {
    const temporaryRoot = await mkdtemp(
      path.join(tmpdir(), "phase30-source-http-"),
    );
    const identity = proofOptions.controlledDelete
      ? new PostgresIdentityRepository(db.pool)
      : new InMemoryIdentityRepository();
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
    let ledger = new RunLedger(pool),
      executor = ledger.controlledSourceUploads();
    const controls = new ActivationControlRepository(pool);
    let boot: DiagnosticProcessBoot | undefined,
      restoreIdentity: (() => void) | undefined;
    const payload = Buffer.alloc(
      proofOptions.interrupted ? 65536 : 3,
      proofOptions.interrupted ? 97 : 0,
    );
    if (!proofOptions.interrupted) Buffer.from("abc").copy(payload);
    const proofCapabilities = proofOptions.diagnostic
      ? { enabled: false, text: false, image: false, video: false }
      : capabilities;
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
    const authorities = new Map<
      AttachmentPutSupervision,
      ReturnType<typeof createPutSupervisionAuthority>
    >();
    const transport = {
      putTemporary: jest.fn(async () => {
        throw Error("unsupervised provider forbidden");
      }),
      supervisePut: jest.fn(
        (
          locator: AttachmentObjectLocator,
          planned?: PlannedPutSupervisionIdentity,
        ) => {
          const authority = createPutSupervisionAuthority(
            locator,
            () => {},
            planned,
          );
          authorities.set(authority.handle, authority);
          return authority.handle;
        },
      ),
      putSupervised: jest.fn(
        async (
          handle: AttachmentPutSupervision,
          input: Parameters<AttachmentStorage["putTemporary"]>[0],
        ) => {
          const authority = authorities.get(handle);
          if (
            !authority ||
            supervisionIdentity(handle, input.locator) !== handle.id
          )
            throw Error("original supervision required");
          authority.start();
          try {
            const chunks: Buffer[] = [];
            for await (const chunk of input.body)
              chunks.push(Buffer.from(chunk));
            expect(Buffer.concat(chunks)).toEqual(payload);
            const observed = {
              locator: { ...input.locator },
              sha256: input.sha256,
              sizeBytes: input.sizeBytes,
              version: '"synthetic-source-http"',
            };
            await proofOptions.beforeProviderReceipt?.();
            authority.recordReceipt(observed);
            return observed;
          } finally {
            authority.settle();
          }
        },
      ),
    };
    let service = new AttachmentUploadService(
      pool,
      transport as unknown as AttachmentStorage,
      proofCapabilities,
      { temporaryRoot, controlled: executor },
    );
    let accounting: RequestAccounting | undefined,
      binder: SourceUploadPolicyBinding | undefined;
    const originalBodies: Readable[] = [];
    let deleteService: AttachmentReadService | undefined, deletePolicy: ReadPolicyBinding | undefined;
    const adapter = {
      delete: (refresh:Parameters<AttachmentReadService["delete"]>[0],id:string,context:Parameters<AttachmentReadService["delete"]>[2])=>{if(!deleteService)throw Error("DELETE_PROOF_NOT_READY");return deleteService.delete(refresh,id,context);},
      upload: (
        input: Parameters<AttachmentUploadService["upload"]>[0],
        context: ControlledSourceUploadContext,
      ) => {
        originalBodies.push(input.body);
        return ordinary
          ? ordinaryRuntime.upload(input, context)
          : service.upload(input, context);
      },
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
        ...(proofOptions.controlledDelete ? [{provide:ATTACHMENT_REQUEST_POLICY,useValue:{bind:(req:any,action:any)=>{if(!deletePolicy)throw Error("DELETE_PROOF_NOT_READY");return deletePolicy.bind(req,action);}}}] : []),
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
    // Transparent observer: default spy delegates the ORIGINAL spool implementation.
    const helper = jest.spyOn(uploadTransport, "withAttachmentUpload");
    const close = async () => {
      try {
        boot?.stop();
        await app.close();
        if (boot) {
          if ((await service.retryControlledRetirements()).remaining !== 0)
            throw Error("ORIGINAL_SOURCE_RETIREMENT_RETAINED");
          await boot.closeRunForShutdown();
        }
      } finally {
        restoreIdentity?.();
        helper.mockRestore();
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
      if (!proofOptions.controlledDelete) await db.pool.query(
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
        bytes: payload.length,
      };
      const draft = proofOptions.missingDraft ? {id:randomUUID()} : await new AttachmentInitiationRepository(
        pool,
        capabilities,
      ).initiate(user.id, body);
      if (!("id" in draft)) throw Error("unexpected bound fixture");
      raw = raw.split(root.inventory.attachments[0].id).join(draft.id);
      root = JSON.parse(raw) as typeof root;
      const sha256 = createHash("sha256").update(payload).digest("hex");
      Object.assign(root.inventory.attachments[0].initiation, body);
      root.inventory.attachments[0].ownerId = user.id;
      if(proofOptions.controlledDelete)Object.assign(root.inventory.attachments[0],{parent:null,generation:null});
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
            contentLength: payload.length,
            inputSha256: sha256,
            transmittedBytes: proofOptions.interrupted ? 32768 : payload.length,
            case: proofOptions.interrupted ? "INTERRUPTED" : "COMPLETE",
            assertion: proofOptions.interrupted
              ? "EXPECTED_DENIAL"
              : "NORMAL_AUTHORIZATION",
            charges: {
              ...(operation.charges as object),
              ingressBytes: payload.length,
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
      const replayOwners = [randomUUID(), randomUUID()];
      if (proofOptions.replay) {
        const upload = root.operations.find((o) => o.kind === "UPLOAD")!;
        Object.assign(upload, {
          attemptKeys: ["z-creator", "a-replay-0", "a-replay-1"],
          creatorAttemptKey: "z-creator",
          replayOwners: replayOwners.map((_, i) => ({
            attemptKey: "a-replay-" + i,
            slotKey: "replay-owner-" + i,
          })),
        });
        replayOwners.forEach((id, i) => {
          const key = "replay-owner-" + i;
          root.allocationSlots.push({
            key,
            operationKey: "upload",
            role: "REPLAY_OWNER",
            id,
            attachmentId: draft.id,
          });
          (upload.slotKeys as string[]).push(key);
        });
      }
      const now = (
        (await db.pool.query("SELECT clock_timestamp() t")).rows[0].t as Date
      ).getTime();
      root.envelope.notBefore = new Date(now - 1000).toISOString();
      root.envelope.expiresAt = new Date(
        now + (proofOptions.expiresInMs ?? 60000),
      ).toISOString();
      if(proofOptions.controlledDelete)root.operations.push({kind:"DELETE",key:"owner-delete",attachmentId:draft.id,principal:{kind:"ACTOR",actorId:user.id,sessionId:credentials.sessionId},assertion:"NORMAL_AUTHORIZATION",attemptKeys:["owner-delete-attempt"],charges:{authenticatedRequests:1,anonymousRequests:0,ingressBytes:0,authenticatedEgressBytes:0,anonymousEgressBytes:0,processingAttempts:0},slotKeys:[]});
      const literal = {
          ...root,
          internalCleanup: [
            {
              key: "source-cleanup",
              sourceOperationKey: "upload",
              attachmentId: draft.id,
              objectId: source.objectId,
              jobSlotKey: "source-cleanup-job",
            },
          ],
        },
        options = createPinnedPlanOptions(literal);
      options.nowMs = now;
      options.receipt.observedAt = new Date(now).toISOString();
      let declarations = validatePinnedDeclarations(options)!,
        lowered = lowerPinnedRequestPlan(declarations),
        p = lowered.prepared;
      let authority: DiagnosticServiceAuthority | undefined;
      if (proofOptions.diagnostic) {
        // Original boot/authority with synthetic local process identity and operator receipt,
        // matching the existing diagnostic service fixture; never deployment evidence.
        const keys = [
          "NODE_ENV",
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
        ];
        const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]])),
          platform = Object.getOwnPropertyDescriptor(process, "platform")!,
          arch = Object.getOwnPropertyDescriptor(process, "arch")!,
          argv = Object.getOwnPropertyDescriptor(process, "execArgv")!;
        restoreIdentity = () => {
          Object.defineProperty(process, "platform", platform);
          Object.defineProperty(process, "arch", arch);
          Object.defineProperty(process, "execArgv", argv);
          for (const k of keys) {
            if (saved[k] === undefined) delete process.env[k];
            else process.env[k] = saved[k];
          }
        };
        for (const k of keys) {
          const v = (options.env as Record<string, string | undefined>)[k];
          if (v === undefined) delete process.env[k];
          else process.env[k] = v;
        }
        Object.defineProperty(process, "platform", {
          ...platform,
          value: "linux",
        });
        Object.defineProperty(process, "arch", { ...arch, value: "x64" });
        Object.defineProperty(process, "execArgv", { ...argv, value: [] });
        boot = new DiagnosticProcessBoot({
          pool,
          manifest: options.manifest,
          activation: options.activation,
          config: options.config,
        });
        await boot.start();
        const originalTuple = boot.identity()!;
        await controls.arm(originalTuple);
        await controls.storeReceipt(originalTuple, {
          service: originalTuple.service,
          branch: originalTuple.branch,
          sha: originalTuple.sourceSha,
          manifestSha256: originalTuple.manifestSha256,
          deploymentId: originalTuple.deploymentId,
          bootId: originalTuple.bootId,
          observedAt: (
            (await db.pool.query("SELECT clock_timestamp() t")).rows[0]
              .t as Date
          ).toISOString(),
          liveObserved: true,
          originalDisabledCommandObserved: true,
          allFourFlagsFalseObserved: true,
        });
        const ticket = await boot.activate();
        if (!ticket) throw Error("ORIGINAL_DIAGNOSTIC_ACTIVATION_REQUIRED");
        const composition = boot.claimComposition(ticket);
        authority = boot.claimServiceAuthority(composition, {});
        ledger = composition.ledger;
        declarations = composition.declarations;
        lowered = composition.lowered;
        p = lowered.prepared;
        executor = diagnosticServiceManagers(authority).source;
        accounting = new RequestAccounting(
          ledger,
          composition.active,
          lowered.coarse,
        );
        service = new AttachmentUploadService(
          pool,
          transport as unknown as AttachmentStorage,
          proofCapabilities,
          {
            temporaryRoot,
            controlled: executor,
            diagnosticAuthority: authority,
          },
        );
      } else {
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
            (await db.pool.query("SELECT clock_timestamp() t")).rows[0]
              .t as Date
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
      }
      const replays = proofOptions.replay
        ? ledger.controlledCompletedUploadReplays(declarations, lowered)
        : undefined;
      if (replays)
        service = new AttachmentUploadService(
          pool,
          transport as unknown as AttachmentStorage,
          capabilities,
          { temporaryRoot, controlled: executor, controlledReplays: replays },
        );
      binder = new SourceUploadPolicyBinding(
        declarations,
        lowered,
        accounting,
        ledger,
        executor,
        replays,
      );
      if(proofOptions.controlledDelete){const reads=ledger.controlledAttachmentReads(declarations,lowered);deleteService=new AttachmentReadService(pool,transport as unknown as AttachmentStorage,undefined,undefined,reads);deletePolicy=new ReadPolicyBinding(declarations,lowered,accounting,ledger,reads);}
      const issue = jest.spyOn(executor, "issue"),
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
        payload,
        proofCapabilities,
        diagnosticAuthority: authority,
        temporaryRoot,
        expiresAt: p.expiresAt,
        retry: () => service.retryControlledRetirements(),
        originalReleased: () =>
          [...authorities.values()].every((a) => a.released),
        credentials,
        issue,
        authenticate,
        transport,
        source,
        replayOwners,
        originalBodies,
        helper,
        identity,
        userId: user.id,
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
  it("owner DELETE tombstones declared unbound raced intake while preserving lease until actual native closure", async () => {
    const f = await fixture(false, { interrupted: true, diagnostic: true, controlledDelete: true });
    expect(f.proofCapabilities).toEqual({
      enabled: false,
      text: false,
      image: false,
      video: false,
    });
    expect(f.diagnosticAuthority).toBeDefined();
    let req: ReturnType<typeof nativeRequest> | undefined;
    let closed: Promise<void> | undefined;
    try {
      await f.app.listen(0, "127.0.0.1");
      const address = f.app.getHttpServer().address();
      if (!address || typeof address === "string")
        throw Error("NATIVE_LISTEN_REQUIRED");
      let requestClosed = false,
        socketSeen = false,
        socketClosed = false,
        intentional = false,
        earlyFailure: Error | undefined;
      req = nativeRequest({
        hostname: "127.0.0.1",
        port: address.port,
        path: f.url,
        method: "PUT",
        agent: false,
        headers: {
          Authorization: "Bearer " + f.credentials.accessToken,
          "Content-Type": "text/plain",
          "Content-Length": "65536",
        },
      });
      closed = new Promise<void>((resolve) => {
        const done = () => {
          if (requestClosed && (!socketSeen || socketClosed)) resolve();
        };
        req!.on("close", () => {
          requestClosed = true;
          done();
        });
        req!.on("socket", (socket) => {
          socketSeen = true;
          socket.on("close", () => {
            socketClosed = true;
            done();
          });
        });
      });
      req.on("response", (res) => {
        earlyFailure = Error("UNEXPECTED_RESPONSE_BEFORE_INTENTIONAL_ABORT");
        res.resume();
      });
      req.on("error", (error) => {
        if (!intentional) earlyFailure = error;
      });
      req.setTimeout(10000, () => req!.destroy(Error("NATIVE_INPUT_TIMEOUT")));
      req.flushHeaders();
      await new Promise<void>((resolve, reject) =>
        req!.write(Buffer.from(f.payload.subarray(0, 32768)), (error) =>
          error ? reject(error) : resolve(),
        ),
      );
      const deadline = performance.now() + 10000;
      let uploading = false;
      while (performance.now() < deadline) {
        const row = (
          await db.pool.query("SELECT state FROM attachments WHERE id=$1", [
            f.attachmentId,
          ])
        ).rows[0];
        if (row.state === "UPLOADING") {
          uploading = true;
          break;
        }
        if (earlyFailure) throw earlyFailure;
        await new Promise((r) => setTimeout(r, 10));
      }
      expect(uploading).toBe(true);
      expect(earlyFailure).toBeUndefined();
      const removed=await request(f.app.getHttpServer()).delete("/api/v1/attachments/"+f.attachmentId).set("Authorization","Bearer "+f.credentials.accessToken).expect(200);
      expect(removed.body.data).toEqual({state:"DELETED"});
      expect((await db.pool.query("SELECT state,upload_slot_held,lease_owner FROM attachments WHERE id=$1",[f.attachmentId])).rows[0]).toEqual({state:"DELETED",upload_slot_held:true,lease_owner:f.owner});
      expect(f.transport.putSupervised).not.toHaveBeenCalled();
      intentional = true;
      req.destroy();
      await closed;
      expect(requestClosed && socketClosed).toBe(true);
      const until = performance.now() + 10000;
      let row: any;
      do {
        row = (
          await db.pool.query(
            "SELECT state,source_object_id,upload_slot_held,pending_slot_held,lease_owner FROM attachments WHERE id=$1",
            [f.attachmentId],
          )
        ).rows[0];
        if (
          row.state === "DELETED" &&
          !row.upload_slot_held &&
          row.lease_owner === null
        )
          break;
        await new Promise((r) => setTimeout(r, 10));
      } while (performance.now() < until);
      expect(row).toEqual({
        state: "DELETED",
        source_object_id: null,
        upload_slot_held: false,
        pending_slot_held: false,
        lease_owner: null,
      });
      expect(await drained(f)).toEqual({ remaining: 0 });
      expect(f.originalBodies).toHaveLength(1);
      expect(f.originalBodies[0].closed).toBe(true);
      expect(f.transport.putSupervised).not.toHaveBeenCalled();
      expect(f.transport.supervisePut).not.toHaveBeenCalled();
      expect(
        (
          await db.pool.query(
            "SELECT id FROM attachment_objects WHERE attachment_id=$1",
            [f.attachmentId],
          )
        ).rows,
      ).toEqual([]);
      expect((await f.state()).counters).toMatchObject({
        authenticatedRequests: 2,
        ingressBytes: 65536,
      });
      expect(await readdir(f.temporaryRoot)).toEqual([]);
    } finally {
      req?.destroy();
      if (closed) await closed;
      await f.close();
    }
  }, 60000);
  it("rolls back owner DELETE when the canonical session is revoked while waiting on the attachment lock",async()=>{
    let watching=false,entered!:()=>void;
    const waiting=new Promise<void>(resolve=>{entered=resolve;});
    const f=await fixture(false,{interrupted:true,diagnostic:true,controlledDelete:true,send:async(client,sql,values)=>{
      if(watching && sql.includes("FROM attachments WHERE id=$1 FOR UPDATE"))entered();
      return client.query(sql,values);
    }});
    const blocker=await db.pool.connect();let held=false,pending:Promise<any>|undefined;
    const snapshot=async()=>({
      attachment:(await db.pool.query("SELECT row_to_json(a) AS value FROM attachments a WHERE id=$1",[f.attachmentId])).rows,
      objects:(await db.pool.query("SELECT row_to_json(o) AS value FROM attachment_objects o WHERE attachment_id=$1 ORDER BY id",[f.attachmentId])).rows,
      jobs:(await db.pool.query("SELECT row_to_json(j) AS value FROM attachment_cleanup_jobs j WHERE attachment_id=$1 ORDER BY id",[f.attachmentId])).rows,
      quota:(await db.pool.query("SELECT row_to_json(q) AS value FROM attachment_quota_counters q ORDER BY row_to_json(q)::text")).rows,
    });
    try{
      const before=await snapshot();await blocker.query("BEGIN");held=true;
      await blocker.query("SELECT id FROM attachments WHERE id=$1 FOR UPDATE",[f.attachmentId]);watching=true;
      pending=request(f.app.getHttpServer()).delete("/api/v1/attachments/"+f.attachmentId).set("Authorization","Bearer "+f.credentials.accessToken).then(r=>r);
      let timer:ReturnType<typeof setTimeout>|undefined;
      try{await Promise.race([waiting,pending.then(()=>{throw Error("DELETE_RETURNED_BEFORE_LOCK");}),new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(Error("DELETE_LOCK_NOT_OBSERVED")),10000);})]);}finally{if(timer)clearTimeout(timer);}
      expect(f.authenticate).toHaveBeenCalled();
      await f.identity.revokeSession(f.credentials.sessionId,new Date());
      expect((await db.pool.query("SELECT revoked_at IS NOT NULL AS revoked FROM auth_sessions WHERE id=$1",[f.credentials.sessionId])).rows).toEqual([{revoked:true}]);
      await blocker.query("COMMIT");held=false;
      const response=await pending;expect(response.status).toBe(401);
      expect(await snapshot()).toEqual(before);
      expect(f.transport.putSupervised).not.toHaveBeenCalled();expect(f.transport.supervisePut).not.toHaveBeenCalled();
    }finally{if(held)await blocker.query("ROLLBACK");blocker.release();if(pending)await pending.catch(()=>{});await f.close();}
  },60000);
  it("owner DELETE defers source cleanup until the original in-flight PUT actually settles",async()=>{
    let entered!:()=>void,release!:()=>void;
    const started=new Promise<void>(r=>{entered=r;}),gate=new Promise<void>(r=>{release=r;});
    const f=await fixture(false,{diagnostic:true,controlledDelete:true,beforeProviderReceipt:async()=>{entered();await gate;}});
    let pending:Promise<any>|undefined;
    try{
      pending=request(f.app.getHttpServer()).put(f.url).set("Authorization","Bearer "+f.credentials.accessToken).set("Content-Type","text/plain").send("abc").then(r=>r);
      let timer:ReturnType<typeof setTimeout>|undefined;try{await Promise.race([started,pending.then(()=>{throw Error("PUT_COMPLETED_BEFORE_GATE");}),new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(Error("PUT_NOT_STARTED")),15000);})]);}finally{if(timer)clearTimeout(timer);}
      const deleted=await request(f.app.getHttpServer()).delete("/api/v1/attachments/"+f.attachmentId).set("Authorization","Bearer "+f.credentials.accessToken);
      expect(deleted.status).toBe(200);expect(deleted.body.data).toEqual({state:"DELETED"});
      expect((await db.pool.query("SELECT state,upload_slot_held,lease_owner,pending_slot_held FROM attachments WHERE id=$1",[f.attachmentId])).rows).toEqual([{state:"DELETED",upload_slot_held:true,lease_owner:f.owner,pending_slot_held:false}]);
      expect((await f.state()).jobs).toEqual([]);expect(f.originalReleased()).toBe(false);
      expect((await db.pool.query("SELECT id,status FROM attachment_objects WHERE attachment_id=$1",[f.attachmentId])).rows).toEqual([{id:f.source.objectId,status:"DELETE_PENDING"}]);
      release();const response=await pending;expect({status:response.status,code:response.body.error?.code}).toEqual({status:400,code:"ATTACHMENT_UPLOAD_CANCELLED"});expect(response.body.data).toBeUndefined();expect(await drained(f)).toEqual({remaining:0});
      expect(f.originalReleased()).toBe(true);expect(f.transport.putSupervised).toHaveBeenCalledTimes(1);
      expect((await f.state()).jobs).toEqual([{id:f.job}]);
      expect((await db.pool.query("SELECT state,upload_slot_held,lease_owner,pending_slot_held FROM attachments WHERE id=$1",[f.attachmentId])).rows).toEqual([{state:"DELETED",upload_slot_held:false,lease_owner:null,pending_slot_held:false}]);
    }finally{release();if(pending)await pending.catch(()=>{});await f.close();}
  },60000);
  it("owner DELETE cancels exact TEMPORARY draft without admitting an upload or provider operation",async()=>{
    const f=await fixture(false,{interrupted:true,diagnostic:true,controlledDelete:true});
    try{
      expect(f.proofCapabilities).toEqual({enabled:false,text:false,image:false,video:false});
      const response=await request(f.app.getHttpServer()).delete("/api/v1/attachments/"+f.attachmentId).set("Authorization","Bearer "+f.credentials.accessToken).expect(200);
      expect(response.body.data).toEqual({state:"DELETED"});
      expect((await db.pool.query("SELECT state,lease_owner,upload_slot_held,pending_slot_held FROM attachments WHERE id=$1",[f.attachmentId])).rows[0]).toEqual({state:"DELETED",lease_owner:null,upload_slot_held:false,pending_slot_held:false});
      expect((await f.state()).operation).toEqual([{state:"AVAILABLE"}]);
      expect((await f.state()).jobs).toEqual([]);expect(f.transport.putSupervised).not.toHaveBeenCalled();expect(f.transport.supervisePut).not.toHaveBeenCalled();
      await request(f.app.getHttpServer()).delete("/api/v1/attachments/"+f.attachmentId).set("Authorization","Bearer "+f.credentials.accessToken).expect(503);
    }finally{await f.close();}
  },60000);
  it.each(["undeclared","session-revoked","run-closed","missing-draft"] as const)("owner DELETE denies %s without provider dispatch",async mode=>{
    const f=await fixture(false,{interrupted:true,diagnostic:true,controlledDelete:true,missingDraft:mode==="missing-draft"});
    try{
      if(mode==="session-revoked")await f.identity.revokeAllSessions(f.userId,new Date());
      if(mode==="run-closed")await db.pool.query("UPDATE "+table("runs")+" SET state='CLOSED' WHERE run_id=$1",[f.runId]);
      const id=mode==="undeclared"?randomUUID():f.attachmentId;
      const response=await request(f.app.getHttpServer()).delete("/api/v1/attachments/"+id).set("Authorization","Bearer "+f.credentials.accessToken);
      expect(response.status).toBe(mode==="session-revoked"?401:mode==="missing-draft"?404:503);expect(response.body.success).toBe(false);
      expect(f.transport.putSupervised).not.toHaveBeenCalled();expect(f.transport.supervisePut).not.toHaveBeenCalled();
    }finally{await f.close();}
  },60000);
  it("tombstones a genuine diagnostic interrupted prefix with original native input closure", async () => {
    const f = await fixture(false, { interrupted: true, diagnostic: true });
    expect(f.proofCapabilities).toEqual({
      enabled: false,
      text: false,
      image: false,
      video: false,
    });
    expect(f.diagnosticAuthority).toBeDefined();
    let req: ReturnType<typeof nativeRequest> | undefined;
    let closed: Promise<void> | undefined;
    try {
      await f.app.listen(0, "127.0.0.1");
      const address = f.app.getHttpServer().address();
      if (!address || typeof address === "string")
        throw Error("NATIVE_LISTEN_REQUIRED");
      let requestClosed = false,
        socketSeen = false,
        socketClosed = false,
        intentional = false,
        earlyFailure: Error | undefined;
      req = nativeRequest({
        hostname: "127.0.0.1",
        port: address.port,
        path: f.url,
        method: "PUT",
        agent: false,
        headers: {
          Authorization: "Bearer " + f.credentials.accessToken,
          "Content-Type": "text/plain",
          "Content-Length": "65536",
        },
      });
      closed = new Promise<void>((resolve) => {
        const done = () => {
          if (requestClosed && (!socketSeen || socketClosed)) resolve();
        };
        req!.on("close", () => {
          requestClosed = true;
          done();
        });
        req!.on("socket", (socket) => {
          socketSeen = true;
          socket.on("close", () => {
            socketClosed = true;
            done();
          });
        });
      });
      req.on("response", (res) => {
        earlyFailure = Error("UNEXPECTED_RESPONSE_BEFORE_INTENTIONAL_ABORT");
        res.resume();
      });
      req.on("error", (error) => {
        if (!intentional) earlyFailure = error;
      });
      req.setTimeout(10000, () => req!.destroy(Error("NATIVE_INPUT_TIMEOUT")));
      req.flushHeaders();
      await new Promise<void>((resolve, reject) =>
        req!.write(Buffer.from(f.payload.subarray(0, 32768)), (error) =>
          error ? reject(error) : resolve(),
        ),
      );
      const deadline = performance.now() + 10000;
      let uploading = false;
      while (performance.now() < deadline) {
        const row = (
          await db.pool.query("SELECT state FROM attachments WHERE id=$1", [
            f.attachmentId,
          ])
        ).rows[0];
        if (row.state === "UPLOADING") {
          uploading = true;
          break;
        }
        if (earlyFailure) throw earlyFailure;
        await new Promise((r) => setTimeout(r, 10));
      }
      expect(uploading).toBe(true);
      expect(earlyFailure).toBeUndefined();
      intentional = true;
      req.destroy();
      await closed;
      expect(requestClosed && socketClosed).toBe(true);
      const until = performance.now() + 10000;
      let row: any;
      do {
        row = (
          await db.pool.query(
            "SELECT state,source_object_id,upload_slot_held,pending_slot_held,lease_owner FROM attachments WHERE id=$1",
            [f.attachmentId],
          )
        ).rows[0];
        if (
          row.state === "DELETED" &&
          !row.upload_slot_held &&
          row.lease_owner === null
        )
          break;
        await new Promise((r) => setTimeout(r, 10));
      } while (performance.now() < until);
      expect(row).toEqual({
        state: "DELETED",
        source_object_id: null,
        upload_slot_held: false,
        pending_slot_held: false,
        lease_owner: null,
      });
      expect(await drained(f)).toEqual({ remaining: 0 });
      expect(f.originalBodies).toHaveLength(1);
      expect(f.originalBodies[0].closed).toBe(true);
      expect(f.transport.putSupervised).not.toHaveBeenCalled();
      expect(f.transport.supervisePut).not.toHaveBeenCalled();
      expect(
        (
          await db.pool.query(
            "SELECT id FROM attachment_objects WHERE attachment_id=$1",
            [f.attachmentId],
          )
        ).rows,
      ).toEqual([]);
      expect((await f.state()).counters).toMatchObject({
        authenticatedRequests: 1,
        ingressBytes: 65536,
      });
      expect(await readdir(f.temporaryRoot)).toEqual([]);
    } finally {
      req?.destroy();
      if (closed) await closed;
      await f.close();
    }
  }, 60000);
  it("rejects a full body lying under INTERRUPTED before source claim or SDK PUT with original diagnostic authority", async () => {
    const f = await fixture(false, { interrupted: true, diagnostic: true });
    try {
      expect(f.proofCapabilities).toEqual({
        enabled: false,
        text: false,
        image: false,
        video: false,
      });
      expect(f.diagnosticAuthority).toBeDefined();
      const response = await request(f.app.getHttpServer())
        .put(f.url)
        .set("Authorization", "Bearer " + f.credentials.accessToken)
        .set("Content-Type", "text/plain")
        .send(f.payload);
      expect(response.status).toBeGreaterThanOrEqual(400);
      expect(response.body.data).toBeUndefined();
      expect(f.helper).toHaveBeenCalledTimes(1);
      expect(f.originalBodies).toHaveLength(1);
      expect(f.originalBodies[0].closed).toBe(true);
      expect(f.transport.supervisePut).not.toHaveBeenCalled();
      expect(f.transport.putSupervised).not.toHaveBeenCalled();
      expect(
        (
          await db.pool.query(
            "SELECT id FROM attachment_objects WHERE attachment_id=$1",
            [f.attachmentId],
          )
        ).rows,
      ).toEqual([]);
      expect(
        (
          await db.pool.query(
            "SELECT state,source_object_id,upload_slot_held,pending_slot_held,lease_owner FROM attachments WHERE id=$1",
            [f.attachmentId],
          )
        ).rows[0],
      ).toEqual({
        state: "DELETED",
        source_object_id: null,
        upload_slot_held: false,
        pending_slot_held: false,
        lease_owner: null,
      });
      expect(await drained(f)).toEqual({ remaining: 0 });
      expect((await f.state()).counters).toMatchObject({
        authenticatedRequests: 1,
        ingressBytes: 65536,
      });
      expect(await readdir(f.temporaryRoot)).toEqual([]);
    } finally {
      await f.close();
    }
  }, 60000);
  it.each(["complete", "wrong-bytes"] as const)(
    "replays an acknowledged source through native auth and exact owner without another PUT: %s",
    async (mode) => {
      const f = await fixture(false, { replay: true });
      const send = (body: string) =>
        request(f.app.getHttpServer())
          .put(f.url)
          .set("Authorization", "Bearer " + f.credentials.accessToken)
          .set("Content-Type", "text/plain")
          .send(body);
      try {
        await send("abc").expect(200);
        const replay = await send(mode === "complete" ? "abc" : "abd");
        expect(replay.status).toBe(mode === "complete" ? 200 : 400);
        if (mode === "complete")
          expect(replay.body.data).toEqual({ state: "PENDING" });
        expect(await drained(f)).toEqual({ remaining: 0 });
        expect(f.helper).toHaveBeenCalledTimes(2);
        expect(f.transport.putSupervised).toHaveBeenCalledTimes(1);
        expect(f.transport.supervisePut).toHaveBeenCalledTimes(1);
        expect(f.transport.putTemporary).not.toHaveBeenCalled();
        expect(f.issue).toHaveBeenCalledTimes(1);
        expect((await f.state()).counters).toMatchObject({
          authenticatedRequests: 2,
          ingressBytes: 6,
        });
        // Normal product rate is distinct from diagnostic accounting and capacity.
        expect(
          (
            await db.pool.query(
              "SELECT action,sum(used)::int AS used FROM attachment_quota_counters WHERE kind='ACTOR' AND subject=$1 AND action IN ('upload_attempt','ingress') GROUP BY action ORDER BY action",
              [f.userId],
            )
          ).rows,
        ).toEqual([
          { action: "ingress", used: 6 },
          { action: "upload_attempt", used: 2 },
        ]);
        const slots = (
          await db.pool.query(
            "SELECT id,state FROM " +
              table("slots") +
              " WHERE run_id=$1 AND role='REPLAY_OWNER' ORDER BY id",
            [f.runId],
          )
        ).rows;
        expect(slots.find((s) => s.id === f.replayOwners[0])?.state).toBe(
          "BURNED",
        );
        expect(slots.find((s) => s.id === f.replayOwners[1])?.state).toBe(
          "AVAILABLE",
        );
        expect(
          (
            await db.pool.query(
              "SELECT owner FROM attachment_upload_replay_leases WHERE attachment_id=$1",
              [f.attachmentId],
            )
          ).rows,
        ).toEqual([]);
        const objects = (
          await db.pool.query(
            "SELECT id FROM attachment_objects WHERE attachment_id=$1",
            [f.attachmentId],
          )
        ).rows;
        expect(objects).toEqual([{ id: f.source.objectId }]);
        expect((await f.state()).jobs).toEqual([]);
      } finally {
        await f.close();
      }
    },
    60000,
  );

  const sendReplay = (f: Awaited<ReturnType<typeof fixture>>, bytes = "abc") =>
    request(f.app.getHttpServer())
      .put(f.url)
      .set("Authorization", "Bearer " + f.credentials.accessToken)
      .set("Content-Type", "text/plain")
      .send(bytes);
  async function drained(f: Awaited<ReturnType<typeof fixture>>) {
    let result = { remaining: 1 };
    const until = performance.now() + 15000;
    do {
      result = await f.retry();
      if (result.remaining === 0) return result;
      await new Promise((r) => setTimeout(r, 20));
    } while (performance.now() < until);
    return result;
  }
  async function replayDebt(f: Awaited<ReturnType<typeof fixture>>) {
    return {
      leases: (
        await db.pool.query(
          "SELECT owner FROM attachment_upload_replay_leases WHERE attachment_id=$1",
          [f.attachmentId],
        )
      ).rows,
      capacity: (
        await db.pool.query(
          "SELECT kind,subject,action,used FROM attachment_quota_counters WHERE action IN ('upload','pending') ORDER BY kind,subject,action",
        )
      ).rows,
    };
  }
  it.each(["intake-ack", "settlement-ack"] as const)(
    "retains exact native replay owner after actual %s loss and retires once without a new source",
    async (mode) => {
      let armed = false,
        intake = false,
        settlement = false,
        lost = false,
        readAtAdmission: boolean | undefined;
      let f!: Awaited<ReturnType<typeof fixture>>;
      f = await fixture(false, {
        replay: true,
        send: async (c, sql, values) => {
          const result = await c.query(sql, values);
          if (
            armed &&
            sql.includes("INSERT INTO attachment_upload_replay_leases")
          )
            intake = true;
          if (
            armed &&
            sql.includes("DELETE FROM attachment_upload_replay_leases")
          )
            settlement = true;
          if (
            armed &&
            sql === "COMMIT" &&
            !lost &&
            (mode === "intake-ack" ? intake : settlement)
          ) {
            lost = true;
            readAtAdmission = f.originalBodies[1]?.readableDidRead;
            throw Error("synthetic actual replay COMMIT acknowledgement loss");
          }
          return result;
        },
      });
      try {
        await sendReplay(f).expect(200);
        const before = await replayDebt(f);
        armed = true;
        let response: Awaited<ReturnType<typeof sendReplay>> | undefined;
        try {
          response = await sendReplay(f);
        } catch (error) {
          expect((error as NodeJS.ErrnoException).code).toMatch(
            /ECONNRESET|ECONNABORTED/,
          );
        }
        expect(lost).toBe(true);
        if (response) {
          expect(response.status).toBe(503);
          expect(response.body.data).toBeUndefined();
        }
        if (mode === "intake-ack") {
          expect(readAtAdmission).toBe(false);
          expect(f.helper).toHaveBeenCalledTimes(1);
        }
        expect(await drained(f)).toEqual({ remaining: 0 });
        expect(f.originalBodies[1].closed).toBe(true);
        expect(await replayDebt(f)).toEqual(before);
        expect(await f.retry()).toEqual({ remaining: 0 });
        expect(f.transport.putSupervised).toHaveBeenCalledTimes(1);
        expect((await f.state()).jobs).toEqual([]);
        expect((await f.state()).counters).toMatchObject({
          authenticatedRequests: 2,
          ingressBytes: 6,
        });
        expect(
          (
            await db.pool.query(
              "SELECT state,source_object_id FROM attachments WHERE id=$1",
              [f.attachmentId],
            )
          ).rows,
        ).toEqual([{ state: "PENDING", source_object_id: f.source.objectId }]);
      } finally {
        await f.close();
      }
    },
    90000,
  );
  it.each(["run-close", "native-revoke", "natural-expiry"] as const)(
    "denies native replay forward intake after admission COMMIT %s and releases only actual closed intake",
    async (mode) => {
      let armed = false,
        inserted = false,
        triggered = false;
      let f!: Awaited<ReturnType<typeof fixture>>;
      f = await fixture(false, {
        replay: true,
        expiresInMs: mode === "natural-expiry" ? 45000 : 60000,
        send: async (c, sql, values) => {
          const result = await c.query(sql, values);
          if (
            armed &&
            sql.includes("INSERT INTO attachment_upload_replay_leases")
          )
            inserted = true;
          if (armed && inserted && !triggered && sql === "COMMIT") {
            triggered = true;
            if (mode === "run-close")
              await db.pool.query(
                "UPDATE " +
                  table("runs") +
                  " SET state='CLOSED' WHERE run_id=$1",
                [f.runId],
              );
            else if (mode === "native-revoke")
              await f.identity.updateUser(f.userId, { status: "DISABLED" });
            else {
              const remaining = Number(
                (
                  await c.query(
                    "SELECT EXTRACT(epoch FROM $1::timestamptz-clock_timestamp())*1000 AS remaining",
                    [f.expiresAt],
                  )
                ).rows[0].remaining,
              );
              await new Promise((r) =>
                setTimeout(r, Math.max(0, remaining) + 25),
              );
            }
          }
          return result;
        },
      });
      try {
        await sendReplay(f).expect(200);
        const before = await replayDebt(f);
        if (mode === "natural-expiry") {
          const left = Number(
            (
              await db.pool.query(
                "SELECT EXTRACT(epoch FROM $1::timestamptz-clock_timestamp())*1000 AS remaining",
                [f.expiresAt],
              )
            ).rows[0].remaining,
          );
          // Keep the immutable run remainder below the independent 30s body cap.
          await new Promise((r) => setTimeout(r, Math.max(0, left - 18000)));
        }
        armed = true;
        let response: Awaited<ReturnType<typeof sendReplay>> | undefined;
        try {
          response = await sendReplay(f);
        } catch (error) {
          expect((error as NodeJS.ErrnoException).code).toMatch(
            /ECONNRESET|ECONNABORTED/,
          );
        }
        expect(triggered).toBe(true);
        if (response) {
          if (mode === "natural-expiry")
            expect([408, 503]).toContain(response.status);
          else
            expect(response.status).toBe(mode === "native-revoke" ? 401 : 503);
          expect(response.body.data).toBeUndefined();
        }
        if (mode === "natural-expiry") {
          let expired = false;
          const until = performance.now() + 1500;
          do {
            expired = (
              await db.pool.query(
                "SELECT clock_timestamp()>=$1::timestamptz AS expired",
                [f.expiresAt],
              )
            ).rows[0].expired;
            if (!expired) await new Promise((r) => setTimeout(r, 5));
          } while (!expired && performance.now() < until);
          expect(expired).toBe(true);
        }
        expect(f.helper).toHaveBeenCalledTimes(1);
        expect(await drained(f)).toEqual({ remaining: 0 });
        expect(f.originalBodies[1].closed).toBe(true);
        expect(await replayDebt(f)).toEqual(before);
        expect(f.transport.putSupervised).toHaveBeenCalledTimes(1);
        expect((await f.state()).jobs).toEqual([]);
      } finally {
        await f.close();
      }
    },
    90000,
  );
  it("exhausts exactly the creator and two declared native replay attempts without a fourth owner or request refund", async () => {
    const f = await fixture(false, { replay: true });
    try {
      for (let i = 0; i < 3; i++) await sendReplay(f).expect(200);
      await sendReplay(f).expect(503);
      expect(await drained(f)).toEqual({ remaining: 0 });
      expect(f.transport.putSupervised).toHaveBeenCalledTimes(1);
      expect(f.issue).toHaveBeenCalledTimes(1);
      expect((await f.state()).counters).toMatchObject({
        authenticatedRequests: 3,
        ingressBytes: 9,
      });
      expect(
        (
          await db.pool.query(
            "SELECT id,state FROM " +
              table("slots") +
              " WHERE run_id=$1 AND role='REPLAY_OWNER' ORDER BY id",
            [f.runId],
          )
        ).rows,
      ).toEqual(
        f.replayOwners
          .map((id) => ({ id, state: "BURNED" }))
          .sort((a, b) => a.id.localeCompare(b.id)),
      );
      expect((await replayDebt(f)).leases).toEqual([]);
      expect((await f.state()).jobs).toEqual([]);
    } finally {
      await f.close();
    }
  }, 90000);

  it("withholds replay history after creator publication and inspection ACK loss until original retry acknowledges", async () => {
    let pendingWrite = false,
      publishLost = false,
      inspectionLost = false;
    const f = await fixture(false, {
      replay: true,
      send: async (c, sql, values) => {
        const result = await c.query(sql, values);
        if (/UPDATE attachments SET state='PENDING'/.test(sql))
          pendingWrite = true;
        if (sql === "COMMIT" && pendingWrite && !publishLost) {
          publishLost = true;
          throw Error("synthetic creator publication lost ACK");
        } else if (sql === "COMMIT" && publishLost && !inspectionLost) {
          inspectionLost = true;
          throw Error("synthetic creator inspection lost ACK");
        }
        return result;
      },
    });
    try {
      const creator = await sendReplay(f);
      expect(creator.status).toBe(503);
      expect(creator.body.data).toBeUndefined();
      expect(publishLost).toBe(true);
      expect(inspectionLost).toBe(true);
      const denied = await sendReplay(f);
      expect(denied.status).toBe(503);
      expect(denied.body.data).toBeUndefined();
      expect(f.transport.putSupervised).toHaveBeenCalledTimes(1);
      expect((await replayDebt(f)).leases).toEqual([]);
      expect((await f.state()).jobs).toEqual([]);
      expect(await drained(f)).toEqual({ remaining: 0 });
      expect(f.originalReleased()).toBe(true);
      await sendReplay(f).expect(200);
      expect(f.transport.putSupervised).toHaveBeenCalledTimes(1);
      expect(f.issue).toHaveBeenCalledTimes(1);
      expect((await f.state()).counters).toMatchObject({
        authenticatedRequests: 3,
        ingressBytes: 9,
      });
      expect((await replayDebt(f)).leases).toEqual([]);
      expect((await f.state()).jobs).toEqual([]);
      expect(
        (
          await db.pool.query(
            "SELECT state,source_object_id FROM attachments WHERE id=$1",
            [f.attachmentId],
          )
        ).rows,
      ).toEqual([{ state: "PENDING", source_object_id: f.source.objectId }]);
      expect(
        (
          await db.pool.query(
            "SELECT id,state FROM " +
              table("slots") +
              " WHERE run_id=$1 AND role='REPLAY_OWNER' ORDER BY id",
            [f.runId],
          )
        ).rows,
      ).toEqual(
        f.replayOwners
          .map((id) => ({ id, state: "BURNED" }))
          .sort((a, b) => a.id.localeCompare(b.id)),
      );
    } finally {
      await f.close();
    }
  }, 90000);
  it("uploads exact three-byte TEXT through native guards and one original planned supervised PUT", async () => {
    const f = await fixture();
    try {
      await request(f.app.getHttpServer())
        .put(f.url)
        .set("Authorization", "Bearer " + f.credentials.accessToken)
        .set("Content-Type", "text/plain")
        .send("abc")
        .expect(200)
        .expect(({ body }) => expect(body.data).toEqual({ state: "PENDING" }));
      expect(f.transport.putTemporary).not.toHaveBeenCalled();
      expect(f.transport.putSupervised).toHaveBeenCalledTimes(1);
      expect(f.issue).toHaveBeenCalledTimes(1);
      expect(f.authenticate.mock.calls.length).toBeGreaterThanOrEqual(3);
      const [handle, input] = f.transport.putSupervised.mock.calls[0];
      expect(handle.id).toBe(f.source.supervisionId);
      expect(input.locator).toEqual({
        attachmentId: f.attachmentId,
        objectId: f.source.objectId,
        attemptId: f.source.attemptId,
        kind: "source",
      });
      const state = await f.state();
      expect(state.counters).toMatchObject({
        authenticatedRequests: 1,
        ingressBytes: 3,
      });
      expect(state.operation).toEqual([{ state: "BOUND" }]);
      expect(state.slots).toHaveLength(5);
      expect(state.slots.every((s) => s.state === "BURNED")).toBe(true);
      expect(state.jobs).toEqual([]);
      const row = (
        await db.pool.query(
          "SELECT a.state,a.source_object_id,o.id,o.attempt_id,o.put_claim,o.put_supervision_id,o.sha256,o.byte_count FROM attachments a JOIN attachment_objects o ON o.id=a.source_object_id WHERE a.id=$1",
          [f.attachmentId],
        )
      ).rows[0];
      expect(row).toMatchObject({
        state: "PENDING",
        source_object_id: f.source.objectId,
        id: f.source.objectId,
        attempt_id: f.source.attemptId,
        put_claim: f.source.putClaimId,
        put_supervision_id: f.source.supervisionId,
        sha256: createHash("sha256").update("abc").digest("hex"),
        byte_count: "3",
      });
      expect(state.slots.find((s) => s.role === "UPLOAD_OWNER")).toMatchObject({
        id: f.owner,
      });
      expect(
        (
          await db.pool.query(
            "SELECT state FROM " +
              table("internal_cleanup_entries") +
              " WHERE run_id=$1",
            [f.runId],
          )
        ).rows,
      ).toEqual([{ state: "AVAILABLE" }]);
    } finally {
      await f.close();
    }
  }, 30000);
  it.each(["token", "query", "csrf", "header"])(
    "charges conservative ingress but starts no producer on %s mismatch",
    async (mode) => {
      const f = await fixture();
      try {
        let call = request(f.app.getHttpServer()).put(
          f.url + (mode === "query" ? "?unexpected=1" : ""),
        );
        call = call
          .set(
            "Authorization",
            mode === "token"
              ? "Bearer invalid"
              : "Bearer " + f.credentials.accessToken,
          )
          .set(
            "Content-Type",
            mode === "header" ? "application/octet-stream" : "text/plain",
          );
        if (mode === "csrf")
          call = call.set("Cookie", "cdn_refresh=synthetic-present-cookie");
        await call
          .send("abc")
          .expect(
            mode === "token"
              ? 401
              : mode === "query"
                ? 400
                : mode === "csrf"
                  ? 403
                  : 503,
          );
        expect(f.issue).not.toHaveBeenCalled();
        expect(f.transport.putSupervised).not.toHaveBeenCalled();
        expect(f.transport.supervisePut).not.toHaveBeenCalled();
        const state = await f.state();
        expect(state.counters).toMatchObject({
          authenticatedRequests: 1,
          ingressBytes: 3,
        });
        expect(state.operation).toEqual([{ state: "AVAILABLE" }]);
        expect(state.slots.every((s) => s.state === "AVAILABLE")).toBe(true);
        expect(state.jobs).toEqual([]);
      } finally {
        await f.close();
      }
    },
    30000,
  );
  it("rejects the controlled context at the ordinary four-false runtime after binding", async () => {
    const f = await fixture(true);
    try {
      await request(f.app.getHttpServer())
        .put(f.url)
        .set("Authorization", "Bearer " + f.credentials.accessToken)
        .set("Content-Type", "text/plain")
        .send("abc")
        .expect(503);
      expect(f.issue).toHaveBeenCalledTimes(1);
      expect(f.transport.putSupervised).not.toHaveBeenCalled();
      const state = await f.state();
      expect(state.operation).toEqual([{ state: "BOUND" }]);
      expect(state.counters).toMatchObject({
        authenticatedRequests: 1,
        ingressBytes: 3,
      });
      expect(state.slots.every((s) => s.state === "BURNED")).toBe(true);
      expect(state.jobs).toEqual([]);
    } finally {
      await f.close();
    }
  }, 30000);
  it.each(["lost-ack", "lost-inspection-ack", "natural-expiry"] as const)(
    "preserves committed PENDING custody and no DTO after %s, with original-only manual retry",
    async (mode) => {
      let pendingWrite = false,
        pendingCommitSeen = false,
        inspectionAckLost = false,
        expiry = "";
      const f = await fixture(false, {
        expiresInMs: mode === "natural-expiry" ? 14000 : 60000,
        send: async (c, sql, values) => {
          const result = await c.query(sql, values);
          if (/UPDATE attachments SET state='PENDING'/.test(sql))
            pendingWrite = true;
          if (sql === "COMMIT" && pendingWrite && !pendingCommitSeen) {
            pendingCommitSeen = true;
            if (mode !== "natural-expiry")
              throw Error("synthetic lost PENDING acknowledgement");
            const remaining = Number(
              (
                await c.query(
                  "SELECT EXTRACT(epoch FROM $1::timestamptz-clock_timestamp())*1000 remaining",
                  [expiry],
                )
              ).rows[0].remaining,
            );
            await new Promise((r) =>
              setTimeout(r, Math.max(0, remaining) + 25),
            );
          } else if (
            sql === "COMMIT" &&
            pendingCommitSeen &&
            mode === "lost-inspection-ack" &&
            !inspectionAckLost
          ) {
            inspectionAckLost = true;
            throw Error("synthetic lost custody inspection acknowledgement");
          }
          return result;
        },
      });
      expiry = f.expiresAt;
      try {
        const response = await request(f.app.getHttpServer())
          .put(f.url)
          .set("Authorization", "Bearer " + f.credentials.accessToken)
          .set("Content-Type", "text/plain")
          .send("abc")
          .expect(503);
        expect(response.body.success).toBe(false);
        expect(response.body.data).toBeUndefined();
        expect(pendingCommitSeen).toBe(true);
        expect(
          (
            await db.pool.query(
              "SELECT state,lease_owner,upload_slot_held,pending_slot_held,source_object_id FROM attachments WHERE id=$1",
              [f.attachmentId],
            )
          ).rows[0],
        ).toMatchObject({
          state: "PENDING",
          lease_owner: null,
          upload_slot_held: false,
          pending_slot_held: true,
          source_object_id: f.source.objectId,
        });
        expect((await f.state()).jobs).toEqual([]);
        expect(await f.retry()).toEqual({ remaining: 0 });
        expect(inspectionAckLost).toBe(mode === "lost-inspection-ack");
        expect(f.originalReleased()).toBe(true);
        expect(await f.retry()).toEqual({ remaining: 0 });
        expect(f.transport.putSupervised).toHaveBeenCalledTimes(1);
        const state = await f.state();
        expect(state.jobs).toEqual([]);
        expect(state.counters).toMatchObject({
          authenticatedRequests: 1,
          ingressBytes: 3,
        });
        expect(
          (
            await db.pool.query(
              "SELECT state FROM " +
                table("internal_cleanup_entries") +
                " WHERE run_id=$1",
              [f.runId],
            )
          ).rows,
        ).toEqual([{ state: "AVAILABLE" }]);
      } finally {
        await f.close();
      }
    },
    35000,
  );
});
