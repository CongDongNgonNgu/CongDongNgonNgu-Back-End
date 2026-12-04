import { types } from "node:util";
import {
  DiagnosticProcessBoot,
  diagnosticServiceManagers,
  type DiagnosticServiceAuthority,
} from "../../src/attachments/test-admission/diagnostic-process-boot";
import { InitiationPolicyBinding } from "../../src/attachments/test-admission/initiation-policy-binding";
import { ATTACHMENT_INITIATION_POLICY } from "../../src/attachments/http/attachment-initiation-policy.port";
import type { ControlledInitiationContext } from "../../src/attachments/initiation/controlled-initiation.port";
import { AttachmentReadService } from "../../src/attachments/service/attachment-read-service";
import { ReadPolicyBinding } from "../../src/attachments/test-admission/read-policy-binding";
import { ATTACHMENT_REQUEST_POLICY } from "../../src/attachments/http/attachment-request-policy.port";
import { createMixedMediaPlanRoot } from "./pinned-mixed-media-plan-fixture";
import sharp from "sharp";
import { transpileModule, ModuleKind, ScriptTarget } from "typescript";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { ImageProcessor } from "../../src/attachments/processing/image-processor";
import { createControlledImagePlanRoot } from "./pinned-image-plan-fixture";
import type {
  ControlledImageFinalizations,
  ControlledImageFinalizationContext,
} from "../../src/attachments/test-admission/controlled-text-finalize";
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

import { createControlledVideoPlanRoot } from "./pinned-video-plan-fixture";
import {
  createSqlVideoProcessor,
  type SqlVideoOptions,
  type GateTrace,
} from "./controlled-video-job.fixture";
import { ControlledVideoProcessor } from "../../src/attachments/video-processing/controlled-video-processor";
import type {
  ControlledVideoFinalizations,
  ControlledVideoFinalizationContext,
} from "../../src/attachments/test-admission/controlled-text-finalize";
import { syntheticMp4 } from "../../src/attachments/video/synthetic-fixtures";

/** Real Nest HTTP/auth/owned SQL. VIDEO job default is mocked, not native/resource/provider/TEST evidence. */
/** Test-only closed selector. No flags, authority, resource construction or I/O. */
export function diagnosticAuthorityProofMode(
  value: unknown,
): "ORIGINAL" | "COPIED" | "FOREIGN_MANAGER" | undefined {
  if (value === undefined) return undefined;
  const fail = (): never => {
    throw Error("DIAGNOSTIC_AUTHORITY_PROOF_OPTION");
  };
  if (
    !value ||
    typeof value !== "object" ||
    types.isProxy(value) ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(value))
  )
    return fail();
  const keys = Reflect.ownKeys(value);
  if (keys.some((k) => k !== "mode")) return fail();
  if (keys.length === 0) return "ORIGINAL";
  const mode = Object.getOwnPropertyDescriptor(value, "mode");
  if (
    !mode?.enumerable ||
    !("value" in mode) ||
    !["ORIGINAL", "COPIED", "FOREIGN_MANAGER"].includes(mode.value)
  )
    return fail();
  return mode.value;
}
/** Test-only setup retirement; retain the primary error and original cleanup debt. */
export async function rejectAfterMediaFixtureCleanup(
  original: unknown,
  close: () => Promise<void>,
): Promise<never> {
  try {
    await close();
  } catch (cleanup) {
    throw new AggregateError(
      [original, cleanup],
      "MEDIA_FIXTURE_SETUP_AND_CLEANUP_FAILED",
    );
  }
  throw original;
}
export function createControlledMediaHttpSqlFixture(
  requestedFormat: "IMAGE" | "VIDEO" | "MIXED" = "IMAGE",
) {
  const mixed = requestedFormat === "MIXED",
    format = mixed ? "VIDEO" : requestedFormat;
  const db = new SqlHarness();
  const legacyCapabilities = () => ({
    enabled: true,
    text: true,
    image: mixed || format === "IMAGE",
    video: format === "VIDEO",
  });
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
  let compiled: string;
  beforeAll(async () => {
    if (format === "VIDEO" && !mixed) return;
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
  });
  afterAll(async () => {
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
  });

  type Send = (
    client: PoolClient,
    sql: string,
    values?: unknown[],
  ) => Promise<any>;
  async function fixture(
    ordinary = false,
    proofOptions: {
      diagnosticAuthority?: {
        mode?: "ORIGINAL" | "COPIED" | "FOREIGN_MANAGER";
      };
      send?: Send;
      expiresInMs?: number;
      payload?: Buffer;
      statusAttempts?: number;
      replayAttempts?: number;
      moderation?: { review: () => Promise<"ALLOW" | "REJECT" | "QUARANTINE"> };
      beforeSend?: (command: unknown) => Promise<void>;
      controlledMetadata?: { attempts?: number };
      controlledRead?: {
        method: "GET" | "HEAD";
        variant: "normalized" | "thumbnail";
        range?: string;
        attempts?: number;
      };
      mixedStatus?: "TEXT" | "IMAGE" | "VIDEO";
      video?: SqlVideoOptions;
      processorFactory?: (
        input: Buffer,
        options: SqlVideoOptions,
      ) => Promise<{
        processor: ControlledVideoProcessor;
        gates: GateTrace[];
        releaseOriginal: () => void;
      }>;
    } = {},
  ) {
    const authorityMode = diagnosticAuthorityProofMode(
      proofOptions.diagnosticAuthority,
    );
    if (
      proofOptions.diagnosticAuthority &&
      (requestedFormat !== "IMAGE" ||
        ordinary ||
        proofOptions.controlledRead ||
        proofOptions.controlledMetadata)
    )
      throw Error("AUTHORITY_PROOF_IMAGE_ONLY");
    const capabilities = proofOptions.diagnosticAuthority
      ? Object.freeze({
          enabled: false,
          text: false,
          image: false,
          video: false,
        })
      : legacyCapabilities();
    const payload =
        proofOptions.payload ??
        (format === "VIDEO"
          ? Buffer.from(syntheticMp4.videoOnly.base64, "base64")
          : await sharp({
              create: {
                width: 1200,
                height: 800,
                channels: 3,
                background: "red",
              },
            })
              .png()
              .toBuffer()),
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
    let ledger = new RunLedger(pool),
      executor = ledger.controlledSourceUploads();
    const controls = new ActivationControlRepository(pool);
    let boot: DiagnosticProcessBoot | undefined,
      authority: DiagnosticServiceAuthority | undefined,
      restoreIdentity: (() => void) | undefined;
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
        const range =
          command instanceof GetObjectCommand && command.input.Range
            ? /^bytes=(\d+)-(\d+)$/.exec(command.input.Range)
            : null;
        const delivered = range
          ? value.bytes.subarray(Number(range[1]), Number(range[2]) + 1)
          : value.bytes;
        return {
          ContentLength: delivered.length,
          ...(range
            ? {
                ContentRange: `bytes ${range[1]}-${range[2]}/${value.bytes.length}`,
              }
            : {}),
          Metadata: { ...value.Metadata },
          ETag: value.ETag,
          ...(command instanceof GetObjectCommand
            ? { Body: Readable.from([Buffer.from(delivered)]) }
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
    const video =
      format === "VIDEO"
        ? await (proofOptions.processorFactory ?? createSqlVideoProcessor)(
            payload,
            proofOptions.video ?? {},
          )
        : undefined;
    const mixedImage = mixed
      ? new ImageProcessor({
          temporaryRoot,
          workerFile: path.join(compiled, "processing/image-worker.js"),
        })
      : undefined;
    const processor =
      video?.processor ??
      new ImageProcessor({
        temporaryRoot,
        workerFile: path.join(compiled, "processing/image-worker.js"),
      });
    let readPolicy: ReadPolicyBinding | undefined,
      readService: AttachmentReadService | undefined;
    let readManager:
      ReturnType<RunLedger["controlledAttachmentReads"]> | undefined;
    let finalizations:
      ControlledImageFinalizations | ControlledVideoFinalizations;
    let finalizeService: AttachmentFinalizeService;
    let accounting: RequestAccounting | undefined,
      binder: SourceUploadPolicyBinding | undefined,
      finalizeBinder: FinalizePolicyBinding | undefined,
      initiationBinder: InitiationPolicyBinding | undefined,
      initiationRepository: AttachmentInitiationRepository | undefined;
    const initiationReads = new AttachmentReadService(pool, storage);
    const adapter = {
      initiate: (
        refresh: () => Promise<string | null>,
        input: unknown,
        context?: ControlledInitiationContext,
      ) => {
        if (!initiationRepository || !context) throw Error("proof not ready");
        return initiationReads.initiate(
          refresh,
          initiationRepository,
          input,
          context,
        );
      },
      metadata: (...args: Parameters<AttachmentReadService["metadata"]>) => {
        if (ordinary) return ordinaryRuntime.metadata(...args);
        if (!readService) throw Error("proof not ready");
        return readService.metadata(...args);
      },
      read: (...args: Parameters<AttachmentReadService["read"]>) => {
        if (!readService) throw Error("proof not ready");
        return readService.read(...args);
      },
      upload: (
        input: Parameters<AttachmentUploadService["upload"]>[0],
        context: ControlledSourceUploadContext,
      ) => service.upload(input, context),
      finalize: (
        input: Parameters<AttachmentFinalizeService["finalize"]>[0],
        context:
          | ControlledTextFinalizationContext
          | ControlledImageFinalizationContext
          | ControlledVideoFinalizationContext
          | ControlledFinalizeStatusContext,
      ) =>
        ordinary
          ? ordinaryRuntime.finalize(input, context)
          : finalizeService.finalize(input, context),
    };
    const module = await Test.createTestingModule({
      controllers: [AttachmentController],
      providers: [
        ...(proofOptions.diagnosticAuthority
          ? [
              {
                provide: ATTACHMENT_INITIATION_POLICY,
                useValue: {
                  bind: (
                    ...args: Parameters<InitiationPolicyBinding["bind"]>
                  ) => {
                    if (!initiationBinder) throw Error("proof not ready");
                    return initiationBinder.bind(...args);
                  },
                },
              },
            ]
          : []),
        { provide: ConfigService, useValue: config },
        { provide: IDENTITY_REPOSITORY, useValue: identity },
        SessionService,
        AccessTokenService,
        OptionalAccessTokenGuard,
        { provide: ATTACHMENT_HTTP_APPLICATION, useValue: adapter },
        ...(proofOptions.controlledRead || proofOptions.controlledMetadata
          ? [
              {
                provide: ATTACHMENT_REQUEST_POLICY,
                useValue: {
                  bind: (...args: Parameters<ReadPolicyBinding["bind"]>) => {
                    if (!readPolicy) throw Error("proof not ready");
                    return readPolicy.bind(...args);
                  },
                },
              },
            ]
          : []),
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
      if (proofOptions.diagnosticAuthority) {
        boot?.stop();
        await app.close();
        if (processor instanceof ImageProcessor) await processor.shutdown();
        if (
          (await service.retryControlledRetirements()).remaining !== 0 ||
          (finalizeService &&
            (await finalizeService.retryControlledRetirements()).remaining !==
              0)
        )
          throw Error("AUTHORITY_PROOF_ORIGINAL_DEBT");
        storage.close();
        if (
          !temporaryRoot.startsWith(path.join(tmpdir(), "phase30-source-http-"))
        )
          throw Error("unsafe owned temp");
        await rm(temporaryRoot, { recursive: true, force: true });
        restoreIdentity?.();
        return;
      }
      try {
        await app.close();
        if (processor instanceof ImageProcessor) await processor.shutdown();
        await mixedImage?.shutdown();
        video?.releaseOriginal();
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
      let raw = JSON.stringify(
        mixed
          ? createMixedMediaPlanRoot(proofOptions.mixedStatus)
          : format === "VIDEO"
            ? createControlledVideoPlanRoot()
            : createControlledImagePlanRoot(),
      ).replace(
        /[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}/g,
        (id) => {
          if (!remap.has(id)) remap.set(id, randomUUID());
          return remap.get(id)!;
        },
      );
      let root = JSON.parse(raw) as ReturnType<
        typeof createControlledImagePlanRoot
      >;
      const families: Array<{
        format: "TEXT" | "IMAGE" | "VIDEO";
        attachmentId: string;
        payload: Buffer;
        body: any;
      }> = [];
      for (let index = 0; index < root.inventory.attachments.length; index++) {
        const declared = root.inventory.attachments[index].initiation;
        const familyFormat =
          declared.mime === "text/plain"
            ? "TEXT"
            : declared.mime === "video/mp4"
              ? "VIDEO"
              : "IMAGE";
        const bytes = mixed
          ? familyFormat === "TEXT"
            ? Buffer.from("abc")
            : familyFormat === "VIDEO"
              ? payload
              : await sharp({
                  create: {
                    width: 2,
                    height: 2,
                    channels: 3,
                    background: "red",
                  },
                })
                  .png()
                  .toBuffer()
          : payload;
        const body = {
          clientUploadId: randomUUID(),
          scope: {
            kind: "COMMUNITY",
            postType: "DISCUSSION",
            languageId: language,
            visibility: "PUBLIC",
          },
          filename:
            familyFormat === "TEXT"
              ? "source.txt"
              : familyFormat === "VIDEO"
                ? "source.mp4"
                : "source.png",
          mime:
            familyFormat === "TEXT"
              ? "text/plain"
              : familyFormat === "VIDEO"
                ? "video/mp4"
                : "image/png",
          bytes: bytes.length,
        };
        const draft = proofOptions.diagnosticAuthority
          ? { id: root.inventory.attachments[index].id }
          : await new AttachmentInitiationRepository(
              pool,
              capabilities,
            ).initiate(user.id, body);
        if (!("id" in draft)) throw Error("unexpected bound fixture");
        raw = JSON.stringify(root)
          .split(root.inventory.attachments[index].id)
          .join(draft.id);
        root = JSON.parse(raw) as typeof root;
        Object.assign(root.inventory.attachments[index].initiation, body);
        root.inventory.attachments[index].ownerId = user.id;
        root.inventory.attachments[index].sourceSha256 = createHash("sha256")
          .update(bytes)
          .digest("hex");
        families.push({
          format: familyFormat,
          attachmentId: draft.id,
          payload: bytes,
          body,
        });
      }
      const primary = families.find((f) => f.format === format)!,
        draft = { id: primary.attachmentId };
      root.inventory.actors[0] = {
        id: user.id,
        sessionIds: [credentials.sessionId],
      };
      let readPost: string | undefined;
      if (proofOptions.controlledRead) {
        readPost = (
          await db.pool.query(
            "INSERT INTO community_posts(author_user_id,target_language_id,post_type,content,visibility) VALUES($1,$2,'DISCUSSION','Synthetic controlled read context','PUBLIC') RETURNING id",
            [user.id, language],
          )
        ).rows[0].id;
        root.inventory.attachments[0].parent = {
          kind: "COMMUNITY",
          postId: readPost!,
        };
        const read = proofOptions.controlledRead,
          cap =
            read.variant === "thumbnail"
              ? 262144
              : format === "VIDEO"
                ? 3145728
                : 4194304;
        root.operations.push({
          key: "controlled-read",
          kind: "READ",
          attachmentId: draft.id,
          principal: {
            kind: "ACTOR",
            actorId: user.id,
            sessionId: credentials.sessionId,
          },
          assertion: "NORMAL_AUTHORIZATION",
          attemptKeys: Array.from(
            { length: read.attempts ?? 2 },
            (_, i) => "controlled-read-" + i,
          ),
          charges: {
            authenticatedRequests: 1,
            anonymousRequests: 0,
            ingressBytes: 0,
            authenticatedEgressBytes: cap,
            anonymousEgressBytes: 0,
            processingAttempts: 0,
          },
          slotKeys: [],
          method: read.method,
          variant: read.variant,
          range: read.range ?? null,
        });
      }
      if (proofOptions.controlledMetadata) {
        if (!readPost) {
          readPost = (
            await db.pool.query(
              "INSERT INTO community_posts(author_user_id,target_language_id,post_type,content,visibility) VALUES($1,$2,'DISCUSSION','Synthetic controlled metadata context','PUBLIC') RETURNING id",
              [user.id, language],
            )
          ).rows[0].id;
          root.inventory.attachments[0].parent = {
            kind: "COMMUNITY",
            postId: readPost!,
          };
        }
        root.operations.push({
          kind: "METADATA",
          key: "controlled-metadata",
          attachmentId: draft.id,
          principal: {
            kind: "ACTOR",
            actorId: user.id,
            sessionId: credentials.sessionId,
          },
          assertion: "NORMAL_AUTHORIZATION",
          attemptKeys: Array.from(
            { length: proofOptions.controlledMetadata.attempts ?? 2 },
            (_, i) => "controlled-metadata-" + i,
          ),
          charges: {
            authenticatedRequests: 1,
            anonymousRequests: 0,
            ingressBytes: 0,
            authenticatedEgressBytes: 0,
            anonymousEgressBytes: 0,
            processingAttempts: 0,
          },
          slotKeys: [],
        });
      }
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
          operation.body = families.find(
            (f) => f.attachmentId === operation.attachmentId,
          )!.body;
        if (operation.kind === "UPLOAD")
          Object.assign(operation, {
            contentType: families.find(
              (f) => f.attachmentId === operation.attachmentId,
            )!.body.mime,
            contentLength: families.find(
              (f) => f.attachmentId === operation.attachmentId,
            )!.payload.length,
            inputSha256: root.inventory.attachments.find(
              (a) => a.id === operation.attachmentId,
            )!.sourceSha256,
            transmittedBytes: families.find(
              (f) => f.attachmentId === operation.attachmentId,
            )!.payload.length,
            charges: {
              ...(operation.charges as object),
              ingressBytes: families.find(
                (f) => f.attachmentId === operation.attachmentId,
              )!.payload.length,
            },
          });
      }
      const source = root.objectIdentities.find(
          (o) => o.variant === "source" && o.attachmentId === draft.id,
        )!,
        normalized = root.objectIdentities.find(
          (o) => o.variant === "normalized" && o.attachmentId === draft.id,
        )!,
        thumbnail = root.objectIdentities.find(
          (o) => o.variant === "thumbnail" && o.attachmentId === draft.id,
        )!;
      const owner = root.allocationSlots.find(
          (s) => s.role === "UPLOAD_OWNER" && s.attachmentId === draft.id,
        )!.id,
        job = root.allocationSlots.find(
          (s) =>
            s.key ===
            root.internalCleanup.find((e) => e.attachmentId === draft.id)!
              .jobSlotKey,
        )!.id,
        processingOwner = root.allocationSlots.find(
          (s) => s.role === "PROCESSING_OWNER" && s.attachmentId === draft.id,
        )!.id,
        normalizedJob = root.allocationSlots.find(
          (s) =>
            s.key ===
            root.normalizedCleanup.find((e) => e.attachmentId === draft.id)!
              .jobSlotKey,
        )!.id;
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
      if (proofOptions.statusAttempts && !mixed) {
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
      const options = createPinnedPlanOptions(root);
      options.nowMs = now;
      options.receipt.observedAt = new Date(now).toISOString();
      let declarations = validatePinnedDeclarations(options)!,
        lowered = lowerPinnedRequestPlan(declarations),
        p = lowered.prepared;
      let active: import("../../src/attachments/test-admission/run-ledger").ControlledActiveRun;
      if (proofOptions.diagnosticAuthority) {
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
          ],
          saved = Object.fromEntries(keys.map((k) => [k, process.env[k]])),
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
        const tuple = boot.identity()!;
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
        const ticket = await boot.activate();
        if (!ticket) throw Error("NO_ORIGINAL_BOOT_ACTIVATION");
        const composition = boot.claimComposition(ticket);
        authority = boot.claimServiceAuthority(composition, {
          imageProcessor: processor as ImageProcessor,
        });
        ledger = composition.ledger;
        declarations = composition.declarations;
        lowered = composition.lowered;
        p = lowered.prepared;
        active = composition.active;
        executor = diagnosticServiceManagers(authority).source;
      }
      const replays = replayOwners.length
        ? ledger.controlledCompletedUploadReplays(declarations, lowered)
        : undefined;
      if (replays)
        service = new AttachmentUploadService(pool, storage, capabilities, {
          temporaryRoot,
          controlled: executor,
          controlledReplays: replays,
        });
      finalizations = video
        ? ledger.controlledVideoFinalizations(
            declarations,
            lowered,
            video.processor,
          )
        : ledger.controlledImageFinalizations(
            declarations,
            lowered,
            processor as ImageProcessor,
          );
      const statuses =
        mixed || proofOptions.statusAttempts
          ? ledger.controlledFinalizeStatuses(declarations, lowered)
          : undefined;
      finalizeService = new AttachmentFinalizeService(
        pool,
        storage,
        capabilities,
        {
          ...(mixed
            ? {
                controlled: ledger.controlledTextFinalizations(),
                controlledImages: ledger.controlledImageFinalizations(
                  declarations,
                  lowered,
                  mixedImage!,
                ),
                controlledVideos: finalizations as ControlledVideoFinalizations,
              }
            : video
              ? {
                  controlledVideos:
                    finalizations as ControlledVideoFinalizations,
                }
              : {
                  controlledImages:
                    finalizations as ControlledImageFinalizations,
                }),
          controlledStatuses: statuses,
          ...(authority ? { diagnosticAuthority: authority } : {}),
          ...(proofOptions.moderation
            ? { moderation: proofOptions.moderation }
            : {}),
        },
      );
      if (!proofOptions.diagnosticAuthority) {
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
        active = await ledger.activateControlled(tuple);
      }
      if (authority) {
        service = new AttachmentUploadService(pool, storage, capabilities, {
          temporaryRoot,
          controlled:
            authorityMode === "FOREIGN_MANAGER"
              ? new RunLedger(pool).controlledSourceUploads()
              : executor,
          controlledReplays: replays,
          diagnosticAuthority:
            authorityMode === "COPIED"
              ? ({ ...authority } as DiagnosticServiceAuthority)
              : authority,
        });
        initiationRepository = new AttachmentInitiationRepository(
          pool,
          capabilities,
          undefined,
          ledger,
          authority,
        );
      }
      accounting = new RequestAccounting(ledger, active!, lowered.coarse);
      if (authority)
        initiationBinder = new InitiationPolicyBinding(
          declarations,
          lowered,
          accounting,
          ledger,
        );
      if (proofOptions.controlledRead || proofOptions.controlledMetadata) {
        readManager = ledger.controlledAttachmentReads(declarations, lowered);
        readService = new AttachmentReadService(
          pool,
          storage,
          undefined,
          undefined,
          readManager,
        );
        readPolicy = new ReadPolicyBinding(
          declarations,
          lowered,
          accounting,
          ledger,
          readManager,
        );
      }
      binder = new SourceUploadPolicyBinding(
        declarations,
        lowered,
        accounting,
        ledger,
        executor,
        replays,
      );
      const selector = mixed
        ? ledger.controlledFinalizationSelector(declarations, lowered, {
            imageProcessor: mixedImage!,
            videoProcessor: video!.processor,
          })
        : undefined;
      finalizeBinder = new FinalizePolicyBinding(
        declarations,
        lowered,
        accounting,
        ledger,
        selector ?? finalizations,
        statuses,
      );
      const issue = jest.spyOn(finalizations, "issue"),
        authenticate = jest.spyOn(sessions, "authenticate");
      const primaryUpload = root.operations.find(
        (o) => o.kind === "UPLOAD" && o.attachmentId === draft.id,
      )!.key;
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
            [p.runId, primaryUpload],
          )
        ).rows,
        slots: (
          await db.pool.query(
            "SELECT role,id,state FROM " +
              table("slots") +
              " WHERE run_id=$1 AND operation_key=$2 ORDER BY role",
            [
              p.runId,
              lowered.policies.find((p) => p.policyKey === primaryUpload)!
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
        boot,
        authority,
        capabilities,
        config,
        initiate: () =>
          request(app.getHttpServer())
            .post("/api/v1/attachments")
            .set("Authorization", "Bearer " + credentials.accessToken)
            .send(primary.body),
        video,
        format,
        readManager,
        bindReadParent: async () => {
          if (!readPost) throw Error("no read fixture");
          await db.pool.query(
            "INSERT INTO attachment_bindings(attachment_id,uploader_id,scope,scope_id,community_post_id,position) VALUES($1,$2,'COMMUNITY',$3,$4,0)",
            [draft.id, user.id, language, readPost],
          );
        },
        families,
        selector,
        declarations,
        lowered,
        db,
        table,
        language,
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
        // Test-only original owner closure; no production capability or arbitrary active handle.
        retireUnfinalized: () => ledger.retireUnfinalizedSources(active),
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
        finalizations,
        finalizeService,
        thumbnail,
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
      return rejectAfterMediaFixtureCleanup(error, close);
    }
  }

  const upload = (f: Awaited<ReturnType<typeof fixture>>): request.Test =>
    request(f.app.getHttpServer())
      .put(f.url)
      .set("Authorization", "Bearer " + f.credentials.accessToken)
      .set("Content-Type", format === "VIDEO" ? "video/mp4" : "image/png")
      .send(f.payload)
      .expect(200);
  const finalizeUrl = (f: Awaited<ReturnType<typeof fixture>>) =>
    "/api/v1/attachments/" + f.attachmentId + "/finalize";
  const finalizeCall = (f: Awaited<ReturnType<typeof fixture>>): request.Test =>
    request(f.app.getHttpServer())
      .post(finalizeUrl(f))
      .set("Authorization", "Bearer " + f.credentials.accessToken);

  return { db, table, fixture, upload, finalizeUrl, finalizeCall };
}
