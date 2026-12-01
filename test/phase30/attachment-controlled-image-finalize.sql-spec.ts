import { transpileModule, ModuleKind, ScriptTarget } from "typescript";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import sharp from "sharp";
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
describe("controlled IMAGE original native / paired SQL finalization", () => {
  const db = new SqlHarness();
  let ledger: RunLedger;
  const sqlFailures: { sql: string; code?: string; message: string }[] = [];
  let sqlHook:
    | ((client: PoolClient, sql: string, values?: unknown[]) => Promise<any>)
    | undefined;
  const sqlTrace: string[] = [];
  beforeEach(() => {
    sqlTrace.length = 0;
    sqlHook = undefined;
    sqlFailures.length = 0;
  });
  let proofPool: ConstructorParameters<typeof RunLedger>[0];
  const table = (name: string) => '"' + db.schema + '".' + name;
  beforeAll(async () => {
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
  }, 180000);
  let compiled: string;
  beforeAll(async () => {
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
  async function pipeline(
    options: {
      moderation?: { review: () => Promise<"ALLOW" | "REJECT" | "QUARANTINE"> };
      reserve?: boolean;
      expiresInMs?: number;
    } = {},
  ) {
    ledger = new RunLedger(proofPool);
    const input = await sharp({
      create: { width: 1200, height: 800, channels: 3, background: "red" },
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
      video: false,
    };
    const initiation = {
      clientUploadId: randomUUID(),
      scope: {
        kind: "COMMUNITY" as const,
        postType: "DISCUSSION" as const,
        languageId: language,
        visibility: "PRIVATE" as const,
      },
      filename: "source.png",
      mime: "image/png",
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
    const sourceRaw = createControlledImagePlanRoot(),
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
    const processor = new ImageProcessor({
      temporaryRoot,
      workerFile: path.join(compiled, "processing/image-worker.js"),
    });
    const close = async () => {
      await processor.shutdown();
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
      const manager = ledger.controlledImageFinalizations(
        declarations,
        lowered,
        processor,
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
          controlledImages: manager,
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

  it("runs actual compiled IMAGE worker, five observed reads and two original PUTs to paired READY with only the source ORPHAN job", async () => {
    const f = await pipeline();
    try {
      const status = await f.service.finalize(
        {
          actorId: f.actor,
          attachmentId: f.id,
          signal: f.signal.signal,
          reauthorize: async () => {},
        },
        f.context,
      );
      expect(status.state).toBe("READY");
      const objects = (
        await db.pool.query(
          "SELECT id,variant,status,put_claim,put_supervision_id FROM attachment_objects WHERE attachment_id=$1 ORDER BY variant",
          [f.id],
        )
      ).rows;
      expect(objects).toHaveLength(3);
      for (const variant of ["normalized", "thumbnail"]) {
        const entry = (f.p.internalCleanup! as any[]).find(
          (e) => e.kind === variant.toUpperCase(),
        );
        expect(objects.find((o) => o.variant === variant)).toMatchObject({
          id: entry.objectId,
          status: "WRITTEN",
          put_claim: entry.claimId,
          put_supervision_id: entry.supervisionId,
        });
      }
      const source = (f.p.internalCleanup! as any[]).find(
          (e) => e.kind === "SOURCE",
        ),
        slot = f.p.slots.find((s) => s.key === source.jobSlotKey)!;
      expect(
        (
          await db.pool.query(
            "SELECT id,object_id,reason FROM attachment_cleanup_jobs WHERE attachment_id=$1",
            [f.id],
          )
        ).rows,
      ).toEqual([
        { id: slot.id, object_id: source.objectId, reason: "ORPHAN" },
      ]);
      expect(f.calls.filter((c) => c.method === "PUT")).toHaveLength(3);
      expect(f.calls.filter((c) => c.method === "GET")).toHaveLength(1);
      expect(f.calls.filter((c) => c.method === "HEAD")).toHaveLength(4);
      expect(
        (
          await db.pool.query(
            "SELECT owner,attachment_id FROM attachment_processing_lease WHERE singleton",
          )
        ).rows[0],
      ).toEqual({ owner: null, attachment_id: null });
      expect((await f.manager.retryRetirements()).remaining).toBe(0);
    } finally {
      await f.close();
    }
  }, 90000);
  it("rejects original native IMAGE after moderation with source-only cleanup and no fabricated derivative jobs", async () => {
    const f = await pipeline({ moderation: { review: async () => "REJECT" } });
    try {
      await expect(
        f.service.finalize(
          {
            actorId: f.actor,
            attachmentId: f.id,
            signal: f.signal.signal,
            reauthorize: async () => {},
          },
          f.context,
        ),
      ).rejects.toThrow();
      for (let i = 0; i < 30; i++) {
        if ((await f.manager.retryRetirements()).remaining === 0) break;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      expect((await f.manager.retryRetirements()).remaining).toBe(0);
      expect(
        (
          await db.pool.query(
            "SELECT state,lease_owner FROM attachments WHERE id=$1",
            [f.id],
          )
        ).rows[0],
      ).toMatchObject({ state: "REJECTED", lease_owner: null });
      expect(
        (
          await db.pool.query(
            "SELECT variant FROM attachment_objects WHERE attachment_id=$1",
            [f.id],
          )
        ).rows,
      ).toEqual([{ variant: "source" }]);
      expect(
        (
          await db.pool.query(
            "SELECT object_id,reason FROM attachment_cleanup_jobs WHERE attachment_id=$1",
            [f.id],
          )
        ).rows,
      ).toEqual([
        {
          object_id: (f.p.internalCleanup! as any[]).find(
            (e) => e.kind === "SOURCE",
          ).objectId,
          reason: "REJECTED",
        },
      ]);
      expect(f.calls.filter((c) => c.method === "PUT")).toHaveLength(1);
    } finally {
      await f.close();
    }
  }, 90000);
  it.each(["PROCESSING", "ARTIFACT", "PUBLICATION"] as const)(
    "inspects both actual IMAGE artifact identities after %s COMMIT loses acknowledgement without replacement work",
    async (which) => {
      const f = await pipeline();
      let target = false,
        lost = false;
      try {
        f.setSqlHook(async (c, sql, values) => {
          if (
            !lost &&
            ((which === "PROCESSING" &&
              sql.startsWith(
                "UPDATE attachment_processing_lease SET owner=",
              )) ||
              (which === "ARTIFACT" &&
                sql.includes("UPDATE attachment_objects SET put_claim=")) ||
              (which === "PUBLICATION" &&
                sql.includes("UPDATE attachments SET state='READY'")))
          )
            target = true;
          const result = await c.query(sql, values);
          if (!lost && target && sql === "COMMIT") {
            lost = true;
            throw Error("SYNTHETIC_IMAGE_COMMIT_ACK_LOST");
          }
          return result;
        });
        await expect(
          f.service.finalize(
            {
              actorId: f.actor,
              attachmentId: f.id,
              signal: f.signal.signal,
              reauthorize: async () => {},
            },
            f.context,
          ),
        ).rejects.toThrow();
        expect(lost).toBe(true);
        const retirementDeadline = performance.now() + 30000;
        while (performance.now() < retirementDeadline) {
          if (!(await f.manager.retryRetirements()).remaining) break;
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
        const remaining = (await f.manager.retryRetirements()).remaining;
        if (remaining)
          throw Error(
            "IMAGE_RETIREMENT_PENDING " +
              JSON.stringify({
                failures: sqlFailures,
                lastStatements: sqlTrace,
              }),
          );
        expect(
          (
            await db.pool.query(
              "SELECT state,lease_owner FROM attachments WHERE id=$1",
              [f.id],
            )
          ).rows[0],
        ).toEqual({
          state: which === "PUBLICATION" ? "READY" : "REJECTED",
          lease_owner: null,
        });
        const entries = f.p.internalCleanup! as any[],
          jobs = (
            await db.pool.query(
              "SELECT id,object_id,reason FROM attachment_cleanup_jobs WHERE attachment_id=$1 ORDER BY object_id",
              [f.id],
            )
          ).rows;
        const expected = entries
          .filter((e) => which === "ARTIFACT" || e.kind === "SOURCE")
          .map((e) => ({
            id: f.p.slots.find((s) => s.key === e.jobSlotKey)!.id,
            object_id: e.objectId,
            reason: which === "PUBLICATION" ? "ORPHAN" : "REJECTED",
          }))
          .sort((a, b) => a.object_id.localeCompare(b.object_id));
        expect(jobs).toEqual(expected);
        expect(f.calls.filter((c) => c.method === "PUT")).toHaveLength(
          which === "PUBLICATION" ? 3 : 1,
        );
        if (which === "PROCESSING")
          expect(
            f.calls.filter((c) => c.method === "HEAD" || c.method === "GET"),
          ).toHaveLength(0);
        expect(
          (
            await db.pool.query(
              "SELECT owner,attachment_id FROM attachment_processing_lease WHERE singleton",
            )
          ).rows[0],
        ).toEqual({ owner: null, attachment_id: null });
      } finally {
        await f.close();
      }
    },
    90000,
  );
  it("rolls back both IMAGE objects after the second original supervision binding fails and creates no derivative cleanup jobs", async () => {
    const f = await pipeline();
    let bindings = 0;
    try {
      f.setSqlHook(async (c, sql, values) => {
        if (
          sql.startsWith("UPDATE attachment_objects SET put_supervision_id=") &&
          ++bindings === 2
        )
          throw Error("SYNTHETIC_SECOND_IMAGE_BINDING");
        return c.query(sql, values);
      });
      await expect(
        f.service.finalize(
          {
            actorId: f.actor,
            attachmentId: f.id,
            signal: f.signal.signal,
            reauthorize: async () => {},
          },
          f.context,
        ),
      ).rejects.toThrow();
      expect(bindings).toBe(2);
      expect((await f.manager.retryRetirements()).remaining).toBe(0);
      expect(
        (
          await db.pool.query(
            "SELECT variant FROM attachment_objects WHERE attachment_id=$1",
            [f.id],
          )
        ).rows,
      ).toEqual([{ variant: "source" }]);
      expect(
        (
          await db.pool.query(
            "SELECT reason FROM attachment_cleanup_jobs WHERE attachment_id=$1",
            [f.id],
          )
        ).rows,
      ).toEqual([{ reason: "REJECTED" }]);
      expect(f.calls.filter((c) => c.method === "PUT")).toHaveLength(1);
    } finally {
      await f.close();
    }
  }, 90000);
  it("retains the original IMAGE owner while the second PUT is STARTED, then settles both exact derivative jobs after its actual rejection", async () => {
    const f = await pipeline();
    let release!: () => void, entered!: () => void;
    const pending = new Promise<void>((r) => (release = r)),
      started = new Promise<void>((r) => (entered = r));
    let puts = 0;
    f.setSendHook(async (command) => {
      if (command instanceof PutObjectCommand && ++puts === 2) {
        entered();
        await pending;
        throw Error("SYNTHETIC_SECOND_DERIVATIVE_FAILURE");
      }
    });
    try {
      const outcome = f.service
        .finalize(
          {
            actorId: f.actor,
            attachmentId: f.id,
            signal: f.signal.signal,
            reauthorize: async () => {},
          },
          f.context,
        )
        .then(
          (value) => ({ value, error: undefined }),
          (error) => ({ value: undefined, error }),
        );
      await started;
      f.signal.abort();
      const bounded = await Promise.race([
        outcome,
        new Promise<never>((_, reject) => {
          const timer = setTimeout(
            () => reject(Error("IMAGE_ABORT_NOT_BOUNDED")),
            5000,
          );
          timer.unref?.();
        }),
      ]);
      expect(bounded.error).toBeDefined();
      expect((await f.manager.retryRetirements()).remaining).toBe(1);
      expect(
        (
          await db.pool.query(
            "SELECT id FROM attachment_cleanup_jobs WHERE attachment_id=$1",
            [f.id],
          )
        ).rows,
      ).toEqual([]);
      const owner = f.p.slots.find((s) => s.role === "PROCESSING_OWNER")!.id;
      expect(
        (
          await db.pool.query(
            "SELECT owner FROM attachment_processing_lease WHERE singleton",
          )
        ).rows[0],
      ).toEqual({ owner });
      release();
      const deadline = performance.now() + 30000;
      while (performance.now() < deadline) {
        if (!(await f.manager.retryRetirements()).remaining) break;
        await new Promise((r) => setTimeout(r, 100));
      }
      expect((await f.manager.retryRetirements()).remaining).toBe(0);
      expect(
        (
          await db.pool.query(
            "SELECT object_id FROM attachment_cleanup_jobs WHERE attachment_id=$1 ORDER BY object_id",
            [f.id],
          )
        ).rows.map((o) => o.object_id),
      ).toEqual((f.p.internalCleanup! as any[]).map((e) => e.objectId).sort());
      expect(
        (
          await db.pool.query(
            "SELECT state,lease_owner FROM attachments WHERE id=$1",
            [f.id],
          )
        ).rows[0],
      ).toEqual({ state: "REJECTED", lease_owner: null });
    } finally {
      release();
      await f.close();
    }
  }, 90000);
});
