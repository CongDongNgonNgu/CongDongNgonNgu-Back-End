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
describe("controlled TEXT FINALIZE allocation and pipeline", () => {
  const db = new SqlHarness();
  let ledger: RunLedger;
  const sqlFailures: { sql: string; code?: string; message: string }[] = [];
  let sqlHook:
    | ((client: PoolClient, sql: string, values?: unknown[]) => Promise<any>)
    | undefined;
  beforeEach(() => {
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
  afterAll(async () => db.close());
  function plan() {
    const attachmentId = randomUUID(),
      sourceKey = "upload.one",
      finalizeKey = "finalize.one";
    const sourceRoles = [
      "UPLOAD_OWNER",
      "SOURCE_OBJECT",
      "SOURCE_ATTEMPT",
      "PUT_CLAIM",
      "PUT_SUPERVISION",
    ] as const;
    const outputRoles = [
      "PROCESSING_OWNER",
      "DERIVATIVE_ATTEMPT",
      "NORMALIZED_OBJECT",
      "PUT_CLAIM",
      "PUT_SUPERVISION",
    ] as const;
    const source = sourceRoles.map((role) => ({
      key: "source." + role.toLowerCase(),
      operationKey: sourceKey,
      role,
      id: randomUUID(),
      attachmentId,
    }));
    const output = outputRoles.map((role) => ({
      key: "output." + role.toLowerCase(),
      operationKey: finalizeKey,
      role,
      id: randomUUID(),
      attachmentId,
    }));
    const sid = (role: (typeof sourceRoles)[number]) =>
      source.find((v) => v.role === role)!.id;
    const oid = (role: (typeof outputRoles)[number]) =>
      output.find((v) => v.role === role)!.id;
    const p = {
      runId: randomUUID(),
      activationId: randomUUID(),
      manifestSha256: createHash("sha256").update(randomUUID()).digest("hex"),
      sourceSha: "b".repeat(40),
      notBefore: new Date(Date.now() - 1000).toISOString(),
      expiresAt: new Date(Date.now() + 120000).toISOString(),
      limits: { ...RUN_LIMITS },
      activationControlRequired: true,
      slots: [
        ...source,
        ...output,
        {
          key: "source.job",
          operationKey: "source.cleanup",
          role: "CLEANUP_JOB",
          id: randomUUID(),
          attachmentId,
        },
        {
          key: "normalized.job",
          operationKey: "normalized.cleanup",
          role: "CLEANUP_JOB",
          id: randomUUID(),
          attachmentId,
        },
      ],
      requests: {
        candidates: [
          {
            key: "upload",
            method: "PUT",
            path: "/api/v1/attachments/" + attachmentId + "/content",
            authClass: "AUTH",
            ingressBytes: 3,
            egressBytes: 0,
          },
          {
            key: "finalize",
            method: "POST",
            path: "/api/v1/attachments/" + attachmentId + "/finalize",
            authClass: "AUTH",
            ingressBytes: 0,
            egressBytes: 0,
          },
        ],
        attempts: [
          { key: "request.upload", candidateKey: "upload" },
          { key: "request.finalize", candidateKey: "finalize" },
        ],
      },
      bindings: {
        operations: [
          {
            key: sourceKey,
            policyKey: "upload",
            policyAttemptKey: "one",
            attachmentId,
            ingressBytes: 3,
            egressBytes: 0,
            processingAttempts: 0,
            slotKeys: source.map((v) => v.key),
          },
          {
            key: finalizeKey,
            policyKey: "finalize",
            policyAttemptKey: "one",
            attachmentId,
            ingressBytes: 0,
            egressBytes: 0,
            processingAttempts: 1,
            slotKeys: output.map((v) => v.key),
          },
        ],
        edges: [
          { attemptKey: "request.upload", operationKey: sourceKey },
          { attemptKey: "request.finalize", operationKey: finalizeKey },
        ],
      },
      internalCleanup: [
        {
          kind: "SOURCE",
          key: "source.cleanup",
          creatorOperationKey: sourceKey,
          retirementOperationKey: finalizeKey,
          attachmentId,
          objectId: sid("SOURCE_OBJECT"),
          attemptId: sid("SOURCE_ATTEMPT"),
          claimId: sid("PUT_CLAIM"),
          supervisionId: sid("PUT_SUPERVISION"),
          sha256: createHash("sha256").update("abc").digest("hex"),
          byteCount: 3,
          jobSlotKey: "source.job",
        },
        {
          kind: "NORMALIZED",
          format: "TEXT",
          key: "normalized.cleanup",
          creatorOperationKey: finalizeKey,
          attachmentId,
          objectId: oid("NORMALIZED_OBJECT"),
          attemptId: oid("DERIVATIVE_ATTEMPT"),
          claimId: oid("PUT_CLAIM"),
          supervisionId: oid("PUT_SUPERVISION"),
          jobSlotKey: "normalized.job",
        },
      ],
    };
    return p as unknown as PreparedRun;
  }
  it("seals exactly ten HTTP roles plus two separate canonical source/normalized cleanup jobs", async () => {
    const p = plan();
    await expect(ledger.prepare(p)).resolves.toBeUndefined();
    expect(
      (
        await db.pool.query(
          "SELECT preparation_sealed,internal_cleanup_count,internal_slot_count,slot_count FROM " +
            table("runs") +
            " WHERE run_id=$1",
          [p.runId],
        )
      ).rows[0],
    ).toMatchObject({
      preparation_sealed: true,
      internal_cleanup_count: 2,
      internal_slot_count: 2,
      slot_count: 12,
    });
    const entries = (
      await db.pool.query(
        "SELECT kind,creator_operation_key,retirement_operation_key,sha256,byte_count,state,retirement_purpose,executing_operation_key,manifest_sha256,manifest_byte_count FROM " +
          table("internal_cleanup_entries") +
          " WHERE run_id=$1 ORDER BY kind",
        [p.runId],
      )
    ).rows;
    expect(entries).toEqual([
      expect.objectContaining({
        kind: "NORMALIZED",
        creator_operation_key: "finalize.one",
        retirement_operation_key: null,
        sha256: null,
        byte_count: null,
        state: "AVAILABLE",
        retirement_purpose: null,
        executing_operation_key: null,
        manifest_sha256: null,
        manifest_byte_count: null,
      }),
      expect.objectContaining({
        kind: "SOURCE",
        creator_operation_key: "upload.one",
        retirement_operation_key: "finalize.one",
        sha256: createHash("sha256").update("abc").digest("hex"),
        byte_count: "3",
        state: "AVAILABLE",
        retirement_purpose: null,
        executing_operation_key: null,
        manifest_sha256: null,
        manifest_byte_count: null,
      }),
    ]);
    expect(
      (
        await db.pool.query(
          "SELECT count(*)::int n FROM " +
            table("operation_slots") +
            " WHERE run_id=$1",
          [p.runId],
        )
      ).rows[0].n,
    ).toBe(10);
    expect(
      (
        await db.pool.query(
          "SELECT count(*)::int n FROM " +
            table("request_candidates") +
            " WHERE run_id=$1",
          [p.runId],
        )
      ).rows[0].n,
    ).toBe(2);
  });

  it.each([
    "MISSING_NORMALIZED",
    "UNLINKED_SOURCE",
    "FOREIGN_CREATOR",
    "OVERLAPPING_JOB",
    "FAKE_NORMALIZED_HASH",
    "EXTRA_HTTP_ROLE",
  ] as const)(
    "rejects %s atomically before a run can be installed",
    async (which) => {
      const p = plan(),
        raw = p as any;
      if (which === "MISSING_NORMALIZED") raw.internalCleanup.pop();
      if (which === "UNLINKED_SOURCE")
        delete raw.internalCleanup[0].retirementOperationKey;
      if (which === "FOREIGN_CREATOR")
        raw.internalCleanup[1].creatorOperationKey = "upload.one";
      if (which === "OVERLAPPING_JOB")
        raw.internalCleanup[1].jobSlotKey = raw.internalCleanup[0].jobSlotKey;
      if (which === "FAKE_NORMALIZED_HASH")
        raw.internalCleanup[1].sha256 = "a".repeat(64);
      if (which === "EXTRA_HTTP_ROLE")
        raw.slots.find((v: any) => v.role === "NORMALIZED_OBJECT").role =
          "THUMBNAIL_OBJECT";
      await expect(ledger.prepare(p)).rejects.toThrow();
      expect(
        (
          await db.pool.query(
            "SELECT 1 FROM " + table("runs") + " WHERE run_id=$1",
            [p.runId],
          )
        ).rowCount,
      ).toBe(0);
    },
  );
  it("normalizes an exact legacy SOURCE tuple without granting a retirement executor", async () => {
    const p = plan(),
      raw = p as any,
      source = raw.internalCleanup[0];
    raw.slots = raw.slots.filter(
      (v: any) =>
        v.operationKey !== "finalize.one" &&
        v.operationKey !== "normalized.cleanup",
    );
    raw.requests.candidates = raw.requests.candidates.slice(0, 1);
    raw.requests.attempts = raw.requests.attempts.slice(0, 1);
    raw.bindings.operations = raw.bindings.operations.slice(0, 1);
    raw.bindings.edges = raw.bindings.edges.slice(0, 1);
    const { kind, creatorOperationKey, retirementOperationKey, ...legacy } =
      source;
    raw.internalCleanup = [
      { ...legacy, sourceOperationKey: creatorOperationKey },
    ];
    await expect(ledger.prepare(p)).resolves.toBeUndefined();
    expect(
      (
        await db.pool.query(
          "SELECT kind,creator_operation_key,retirement_operation_key FROM " +
            table("internal_cleanup_entries") +
            " WHERE run_id=$1",
          [p.runId],
        )
      ).rows,
    ).toEqual([
      {
        kind: "SOURCE",
        creator_operation_key: "upload.one",
        retirement_operation_key: null,
      },
    ]);
  });
  it("keeps kind, creator, pairing and tuple immutable after preparation", async () => {
    const p = plan();
    await ledger.prepare(p);
    for (const sql of [
      "UPDATE " +
        table("internal_cleanup_entries") +
        " SET retirement_operation_key=NULL WHERE run_id=$1 AND kind='SOURCE'",
      "UPDATE " +
        table("internal_cleanup_entries") +
        " SET creator_operation_key='upload.one' WHERE run_id=$1 AND kind='NORMALIZED'",
      "UPDATE " +
        table("internal_cleanup_entries") +
        " SET object_id='" +
        randomUUID() +
        "' WHERE run_id=$1",
      "DELETE FROM " + table("internal_cleanup_entries") + " WHERE run_id=$1",
    ])
      await expect(db.pool.query(sql, [p.runId])).rejects.toThrow();
    const c = await db.pool.connect();
    try {
      await c.query("BEGIN");
      await expect(
        c.query("TRUNCATE " + table("internal_cleanup_entries") + " CASCADE"),
      ).rejects.toThrow();
    } finally {
      await c.query("ROLLBACK");
      c.release();
    }
    expect(
      (
        await db.pool.query(
          "SELECT count(*)::int n FROM " +
            table("internal_cleanup_entries") +
            " WHERE run_id=$1",
          [p.runId],
        )
      ).rows[0].n,
    ).toBe(2);
  });

  async function pipeline(
    options: {
      moderation?: { review: () => Promise<"ALLOW" | "REJECT" | "QUARANTINE"> };
      reserve?: boolean;
      expiresInMs?: number;
    } = {},
  ) {
    const actor = randomUUID();
    await db.pool.query(
      "INSERT INTO users(id,email,normalized_email,display_name,status,email_verified_at) VALUES($1,$2,$2,'Synthetic controlled TEXT','ACTIVE',clock_timestamp())",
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
      image: false,
      video: false,
    };
    const draft = await new AttachmentInitiationRepository(
      db.pool,
      capabilities,
    ).initiate(actor, {
      clientUploadId: randomUUID(),
      scope: {
        kind: "COMMUNITY",
        postType: "DISCUSSION",
        languageId: language,
        visibility: "PRIVATE",
      },
      filename: "source.txt",
      mime: "text/plain",
      bytes: 3,
    });
    if (!("id" in draft)) throw Error("unexpected fixture draft");
    const original = plan(),
      prior = original.bindings!.operations[0].attachmentId;
    const p = JSON.parse(
      JSON.stringify(original).split(prior).join(draft.id),
    ) as PreparedRun;
    if (options.expiresInMs)
      p.expiresAt = new Date(Date.now() + options.expiresInMs).toISOString();
    const fingerprint = (
      await db.pool.query(
        "SELECT init_fingerprint FROM attachments WHERE id=$1",
        [draft.id],
      )
    ).rows[0].init_fingerprint;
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
        deploymentId: "dep-synthetic-controlled-text",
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
      sessionId = randomUUID(),
      signal = new AbortController();
    const bound = await ledger.bindMatchedPolicy(
      await ledger.reserveRequest(active, "upload"),
      { policyKey: "upload", instanceKeys: ["upload.one"] },
    );
    const sourceContext = sourceExecutor.issue(
      bound,
      {
        actorId: actor,
        sessionId,
        initiationFingerprint: fingerprint,
        contentType: "text/plain",
        contentLength: 3,
        inputSha256: createHash("sha256").update("abc").digest("hex"),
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
      path.join(tmpdir(), "phase30-text-finalize-"),
    );
    const close = async () => {
      sqlHook = undefined;
      storage.close();
      if (
        !temporaryRoot.startsWith(path.join(tmpdir(), "phase30-text-finalize-"))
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
          contentType: "text/plain",
          contentLength: 3,
          body: Readable.from([Buffer.from("abc")]),
          signal: signal.signal,
          reauthorize: async () => {},
        },
        sourceContext,
      );
      const manager = ledger.controlledTextFinalizations();
      const context =
        options.reserve === false
          ? undefined
          : await (async () => {
              const finalizeBound = await ledger.bindMatchedPolicy(
                await ledger.reserveRequest(active, "finalize"),
                { policyKey: "finalize", instanceKeys: ["finalize.one"] },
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
          controlled: manager,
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
        active,
        sourceExecutor,
        bindFinalizer: async () =>
          ledger.bindMatchedPolicy(
            await ledger.reserveRequest(active, "finalize"),
            { policyKey: "finalize", instanceKeys: ["finalize.one"] },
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
  it("runs real TEXT validation and original observed storage to READY with one exact source ORPHAN job", async () => {
    const f = await pipeline();
    try {
      const result = await f.service.finalize(
        {
          actorId: f.actor,
          attachmentId: f.id,
          signal: f.signal.signal,
          reauthorize: async () => {},
        },
        f.context,
      );
      expect(result).toMatchObject({ state: "READY" });
      const rows = (
        await db.pool.query(
          "SELECT id,variant,status,put_claim,put_supervision_id FROM attachment_objects WHERE attachment_id=$1 ORDER BY variant",
          [f.id],
        )
      ).rows;
      const normalizedSlot = f.p.slots.find(
        (v) => v.role === "NORMALIZED_OBJECT",
      )!;
      expect(rows).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            id: normalizedSlot.id,
            variant: "normalized",
            status: "WRITTEN",
          }),
        ]),
      );
      const sourceEntry = (f.p.internalCleanup as any[]).find(
          (v) => v.kind === "SOURCE",
        ),
        job = f.p.slots.find((v) => v.key === sourceEntry.jobSlotKey)!;
      expect(
        (
          await db.pool.query(
            "SELECT id,object_id,reason,completed_at FROM attachment_cleanup_jobs WHERE attachment_id=$1",
            [f.id],
          )
        ).rows,
      ).toEqual([
        {
          id: job.id,
          object_id: sourceEntry.objectId,
          reason: "ORPHAN",
          completed_at: null,
        },
      ]);
      expect(
        (
          await db.pool.query(
            "SELECT kind,state,retirement_purpose FROM " +
              table("internal_cleanup_entries") +
              " WHERE run_id=$1 ORDER BY kind",
            [f.p.runId],
          )
        ).rows,
      ).toEqual([
        { kind: "NORMALIZED", state: "AVAILABLE", retirement_purpose: null },
        {
          kind: "SOURCE",
          state: "BOUND",
          retirement_purpose: "FINALIZE_SOURCE_ORPHAN",
        },
      ]);
      expect(f.calls.filter((v) => v.method === "PUT")).toHaveLength(2);
      expect(f.calls.filter((v) => v.method === "GET")).toHaveLength(1);
      expect(f.calls.filter((v) => v.method === "HEAD")).toHaveLength(3);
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
  }, 90000);

  it("enforces reciprocal cleanup entry and job-slot burns at the deferred SQL boundary", async () => {
    const f = await pipeline();
    try {
      // Admission-schema procedural attestation only: this does not grant cleanup
      // or manufacture the private original normalized producer proof.
      for (const kind of ["SOURCE", "NORMALIZED"]) {
        const e = (f.p.internalCleanup as any[]).find((v) => v.kind === kind),
          owner = f.p.slots.find((v) => v.role === "PROCESSING_OWNER")!.id;
        for (const mode of ["PAIRED_CONTROL", "ENTRY_ONLY", "SLOT_ONLY"]) {
          const c = await db.pool.connect();
          try {
            await c.query("BEGIN");
            if (mode !== "SLOT_ONLY")
              await c.query(
                "UPDATE " +
                  table("internal_cleanup_entries") +
                  " SET state='BOUND',proof_kind='SETTLED',lease_owner=$3,attachment_version=1,object_version=1,retirement_purpose='FINALIZE_FAILURE',executing_operation_key=$4,manifest_sha256=$5,manifest_byte_count=3 WHERE run_id=$1 AND entry_key=$2",
                [
                  f.p.runId,
                  e.key,
                  owner,
                  "finalize.one",
                  createHash("sha256").update("abc").digest("hex"),
                ],
              );
            if (mode === "SLOT_ONLY") {
              await expect(
                c.query(
                  "UPDATE " +
                    table("slots") +
                    " SET state='BURNED' WHERE run_id=$1 AND slot_key=$2",
                  [f.p.runId, e.jobSlotKey],
                ),
              ).rejects.toMatchObject({ code: "P0001" });
              continue;
            }
            if (mode === "PAIRED_CONTROL")
              await c.query(
                "UPDATE " +
                  table("slots") +
                  " SET state='BURNED' WHERE run_id=$1 AND slot_key=$2",
                [f.p.runId, e.jobSlotKey],
              );
            if (mode === "PAIRED_CONTROL")
              await expect(
                c.query("SET CONSTRAINTS ALL IMMEDIATE"),
              ).resolves.toBeDefined();
            else
              await expect(
                c.query("SET CONSTRAINTS ALL IMMEDIATE"),
              ).rejects.toMatchObject({ code: "P0001" });
          } finally {
            await c.query("ROLLBACK");
            c.release();
          }
        }
      }
      expect(
        (
          await db.pool.query(
            "SELECT state FROM " +
              table("internal_cleanup_entries") +
              " WHERE run_id=$1",
            [f.p.runId],
          )
        ).rows,
      ).toEqual([{ state: "AVAILABLE" }, { state: "AVAILABLE" }]);
    } finally {
      await f.close();
    }
  }, 90000);
  async function expectJobs(
    f: Awaited<ReturnType<typeof pipeline>>,
    purpose: "FINALIZE_FAILURE" | "FINALIZE_SOURCE_ORPHAN",
    normalized: boolean,
  ) {
    const rows = (
      await db.pool.query(
        "SELECT id,object_id,reason,completed_at FROM attachment_cleanup_jobs WHERE attachment_id=$1 ORDER BY object_id",
        [f.id],
      )
    ).rows;
    const entries = f.p.internalCleanup as any[],
      expected = entries
        .filter((v) => v.kind === "SOURCE" || normalized)
        .map((v) => ({
          id: f.p.slots.find((s) => s.key === v.jobSlotKey)!.id,
          object_id: v.objectId,
          reason: purpose === "FINALIZE_SOURCE_ORPHAN" ? "ORPHAN" : "REJECTED",
          completed_at: null,
        }));
    expect(rows).toHaveLength(expected.length);
    expect(rows).toEqual(expect.arrayContaining(expected));
  }
  it.each(["PROCESSING", "ARTIFACT", "PUBLICATION"] as const)(
    "retains original custody and exact planned jobs after actual %s COMMIT loses acknowledgement",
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
            throw Error("SYNTHETIC_FINALIZE_" + which + "_ACK_LOST");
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
        {
          const retirement = await f.service.retryControlledRetirements();
          if (retirement.remaining)
            throw Error(
              "CONTROLLED_FINALIZE_RETIREMENT_PENDING " +
                JSON.stringify(sqlFailures),
            );
          expect(retirement).toEqual({ remaining: 0 });
        }
        expect(
          (
            await db.pool.query("SELECT state FROM attachments WHERE id=$1", [
              f.id,
            ])
          ).rows[0].state,
        ).toBe(which === "PUBLICATION" ? "READY" : "REJECTED");
        expect(f.calls.filter((v) => v.method === "PUT")).toHaveLength(
          which === "PUBLICATION" ? 2 : 1,
        );
        if (which === "PROCESSING")
          expect(
            f.calls.filter((v) => v.method === "GET" || v.method === "HEAD"),
          ).toHaveLength(0);
        await expectJobs(
          f,
          which === "PUBLICATION"
            ? "FINALIZE_SOURCE_ORPHAN"
            : "FINALIZE_FAILURE",
          which === "ARTIFACT",
        );
        expect(
          (
            await db.pool.query(
              "SELECT owner,attachment_id FROM attachment_processing_lease WHERE singleton",
            )
          ).rows[0],
        ).toEqual({ owner: null, attachment_id: null });
        {
          const retirement = await f.service.retryControlledRetirements();
          if (retirement.remaining)
            throw Error(
              "CONTROLLED_FINALIZE_RETIREMENT_PENDING " +
                JSON.stringify(sqlFailures),
            );
          expect(retirement).toEqual({ remaining: 0 });
        }
      } finally {
        await f.close();
      }
    },
    90000,
  );
  it("runs a fresh gate between the hidden source HEAD and GET when the run closes during HEAD", async () => {
    const f = await pipeline();
    let closed = false;
    try {
      f.setSendHook(async (command) => {
        if (!closed && command instanceof HeadObjectCommand) {
          closed = true;
          await db.pool.query(
            "UPDATE " + table("runs") + " SET state='CLOSED' WHERE run_id=$1",
            [f.p.runId],
          );
        }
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
      expect(closed).toBe(true);
      expect(f.calls.filter((v) => v.method === "GET")).toHaveLength(0);
      expect(f.calls.filter((v) => v.method === "PUT")).toHaveLength(1);
      {
        const retirement = await f.service.retryControlledRetirements();
        if (retirement.remaining)
          throw Error(
            "CONTROLLED_FINALIZE_RETIREMENT_PENDING " +
              JSON.stringify(sqlFailures),
          );
        expect(retirement).toEqual({ remaining: 0 });
      }
      await expectJobs(f, "FINALIZE_FAILURE", false);
      expect(
        (
          await db.pool.query("SELECT state FROM attachments WHERE id=$1", [
            f.id,
          ])
        ).rows[0].state,
      ).toBe("REJECTED");
    } finally {
      await f.close();
    }
  }, 90000);
  it("stops at original database expiry before the storage cap, retaining the blocked original HEAD until actual settlement", async () => {
    const f = await pipeline({ expiresInMs: 45000 });
    let entered = false,
      headStarted = 0,
      released = false,
      release!: () => void;
    const actualHead = new Promise<void>((r) => {
      release = r;
    });
    try {
      f.setSendHook(async (command) => {
        if (!entered && command instanceof HeadObjectCommand) {
          entered = true;
          headStarted = performance.now();
          await actualHead;
        }
      });
      const sample = (
        await db.pool.query(
          "SELECT expires_at,clock_timestamp() AS observed_at FROM " +
            table("runs") +
            " WHERE run_id=$1",
          [f.p.runId],
        )
      ).rows[0];
      await new Promise((r) =>
        setTimeout(
          r,
          Math.max(
            0,
            sample.expires_at.getTime() - sample.observed_at.getTime() - 9000,
          ),
        ),
      );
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
      expect(entered).toBe(true);
      expect(released).toBe(false);
      expect(performance.now() - headStarted).toBeLessThan(9500);
      let run = (
        await db.pool.query(
          "SELECT state,expires_at,clock_timestamp() AS observed_at FROM " +
            table("runs") +
            " WHERE run_id=$1",
          [f.p.runId],
        )
      ).rows[0];
      // The original monotonic deadline is deliberately conservative. On a
      // loopback DB its abort may precede the wall-clock expiry by one ms.
      // Keep the actual HEAD blocked and observe the immutable DB expiry
      // naturally before asserting cleanup eligibility; never alter the window.
      const observedUntil = performance.now() + 1500;
      while (
        run.observed_at.getTime() < run.expires_at.getTime() &&
        performance.now() < observedUntil
      ) {
        await new Promise((r) => setTimeout(r, 2));
        run = (
          await db.pool.query(
            "SELECT state,expires_at,clock_timestamp() AS observed_at FROM " +
              table("runs") +
              " WHERE run_id=$1",
            [f.p.runId],
          )
        ).rows[0];
      }
      expect(run.state).toBe("ACTIVE");
      expect(run.expires_at.toISOString()).toBe(f.p.expiresAt);
      expect(run.observed_at.getTime()).toBeGreaterThanOrEqual(
        run.expires_at.getTime(),
      );
      expect(await f.service.retryControlledRetirements()).toEqual({
        remaining: 1,
      });
      expect(
        (
          await db.pool.query(
            "SELECT id FROM attachment_cleanup_jobs WHERE attachment_id=$1",
            [f.id],
          )
        ).rowCount,
      ).toBe(0);
      expect(
        (
          await db.pool.query(
            "SELECT attachment_id FROM attachment_processing_lease WHERE singleton",
          )
        ).rows[0].attachment_id,
      ).toBe(f.id);
      released = true;
      release();
      let remaining = 1;
      const until = performance.now() + 10000;
      while (remaining && performance.now() < until) {
        await new Promise((r) => setTimeout(r, 20));
        remaining = (await f.service.retryControlledRetirements()).remaining;
      }
      if (remaining)
        throw Error(
          "NATURAL_EXPIRY_RETIREMENT_PENDING " + JSON.stringify(sqlFailures),
        );
      expect(remaining).toBe(0);
      expect(f.calls.filter((v) => v.method === "PUT")).toHaveLength(1);
      expect(f.calls.filter((v) => v.method === "HEAD")).toHaveLength(1);
      expect(f.calls.filter((v) => v.method === "GET")).toHaveLength(0);
      await expectJobs(f, "FINALIZE_FAILURE", false);
      expect(
        (
          await db.pool.query("SELECT state FROM attachments WHERE id=$1", [
            f.id,
          ])
        ).rows[0].state,
      ).toBe("REJECTED");
    } finally {
      release();
      await f.close();
    }
  }, 90000);
  it("rejects actual moderation without allocating a normalized object or ghost job", async () => {
    const review = jest.fn(async () => "REJECT" as const),
      f = await pipeline({ moderation: { review } });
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
      expect(review).toHaveBeenCalledTimes(1);
      expect(f.calls.filter((v) => v.method === "PUT")).toHaveLength(1);
      {
        const retirement = await f.service.retryControlledRetirements();
        if (retirement.remaining)
          throw Error(
            "CONTROLLED_FINALIZE_RETIREMENT_PENDING " +
              JSON.stringify(sqlFailures),
          );
        expect(retirement).toEqual({ remaining: 0 });
      }
      await expectJobs(f, "FINALIZE_FAILURE", false);
      expect(
        (
          await db.pool.query(
            "SELECT id FROM attachment_objects WHERE attachment_id=$1 AND variant='normalized'",
            [f.id],
          )
        ).rowCount,
      ).toBe(0);
    } finally {
      await f.close();
    }
  }, 90000);

  it.each(["GET", "MODERATION"] as const)(
    "retains processing ownership until the original %s task actually settles after abort",
    async (mode) => {
      let enter!: () => void, release!: () => void;
      const entered = new Promise<void>((r) => {
          enter = r;
        }),
        pending = new Promise<void>((r) => {
          release = r;
        });
      const f = await pipeline(
        mode === "MODERATION"
          ? {
              moderation: {
                review: async () => {
                  enter();
                  await pending;
                  return "ALLOW";
                },
              },
            }
          : {},
      );
      if (mode === "GET")
        f.setSendHook(async (command) => {
          if (command instanceof GetObjectCommand) {
            enter();
            await pending;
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
        await entered;
        f.signal.abort();
        const bounded = await Promise.race([
          outcome,
          new Promise<never>((_, reject) =>
            setTimeout(
              () => reject(Error("FINALIZE_ABORT_FOREGROUND_NOT_BOUNDED")),
              5000,
            ),
          ),
        ]);
        expect(bounded.error).toBeDefined();
        expect(bounded.value).toBeUndefined();
        const processingOwner = f.p.slots.find(
          (s) => s.role === "PROCESSING_OWNER",
        )!.id;
        expect(
          (
            await db.pool.query(
              "SELECT owner,attachment_id FROM attachment_processing_lease WHERE singleton",
            )
          ).rows[0],
        ).toEqual({ owner: processingOwner, attachment_id: f.id });
        expect(
          (
            await db.pool.query(
              "SELECT id FROM attachment_cleanup_jobs WHERE attachment_id=$1",
              [f.id],
            )
          ).rows,
        ).toEqual([]);
        await expect(f.service.retryControlledRetirements()).resolves.toEqual({
          remaining: 1,
        });
        release();
        let remaining = 1;
        for (let i = 0; i < 50 && remaining; i++) {
          await new Promise((r) => setTimeout(r, 100));
          remaining = (await f.service.retryControlledRetirements()).remaining;
        }
        expect(remaining).toBe(0);
        await expectJobs(f, "FINALIZE_FAILURE", false);
        expect(
          (
            await db.pool.query("SELECT state FROM attachments WHERE id=$1", [
              f.id,
            ])
          ).rows[0].state,
        ).toBe("REJECTED");
        expect(
          (
            await db.pool.query(
              "SELECT owner,attachment_id FROM attachment_processing_lease WHERE singleton",
            )
          ).rows[0],
        ).toEqual({ owner: null, attachment_id: null });
        expect(f.calls.filter((v) => v.method === "PUT")).toHaveLength(1);
      } finally {
        release();
        await f.close();
      }
    },
    90000,
  );

  it.each(["UNBOUND", "BOUND_UNSTARTED", "TERMINAL_ACK_LOST"] as const)(
    "retires closed-run source from original unfinalized custody without a fake finalizer: %s",
    async (mode) => {
      const f = await pipeline({ reserve: false });
      let terminal = false,
        lost = false;
      try {
        if (mode === "BOUND_UNSTARTED") await f.bindFinalizer();
        if (mode === "TERMINAL_ACK_LOST")
          f.setSqlHook(async (c, sql, values) => {
            if (sql.includes("internal_cleanup_entries SET state="))
              terminal = true;
            const result = await c.query(sql, values);
            if (terminal && !lost && sql === "COMMIT") {
              lost = true;
              throw Error("SYNTHETIC_UNFINALIZED_TERMINAL_ACK_LOST");
            }
            return result;
          });
        await db.pool.query(
          "UPDATE " + table("runs") + " SET state='CLOSED' WHERE run_id=$1",
          [f.p.runId],
        );
        const first = await f.sourceExecutor.retireUnfinalized(f.active);
        expect(first).toEqual({
          remaining: mode === "TERMINAL_ACK_LOST" ? 1 : 0,
        });
        await expect(
          f.sourceExecutor.retireUnfinalized(f.active),
        ).resolves.toEqual({ remaining: 0 });
        const source = (f.p.internalCleanup as any[]).find(
            (v) => v.kind === "SOURCE",
          ),
          job = f.p.slots.find((s) => s.key === source.jobSlotKey)!;
        expect(
          (
            await db.pool.query(
              "SELECT state,pending_slot_held,upload_slot_held,lease_owner FROM attachments WHERE id=$1",
              [f.id],
            )
          ).rows[0],
        ).toMatchObject({
          state: "DELETED",
          pending_slot_held: false,
          upload_slot_held: false,
          lease_owner: null,
        });
        expect(
          (
            await db.pool.query(
              "SELECT id,object_id,reason FROM attachment_cleanup_jobs WHERE attachment_id=$1",
              [f.id],
            )
          ).rows,
        ).toEqual([
          { id: job.id, object_id: source.objectId, reason: "REJECTED" },
        ]);
        expect(
          (
            await db.pool.query(
              "SELECT kind,state,retirement_purpose FROM " +
                table("internal_cleanup_entries") +
                " WHERE run_id=$1 ORDER BY kind",
              [f.p.runId],
            )
          ).rows,
        ).toEqual([
          { kind: "NORMALIZED", state: "AVAILABLE", retirement_purpose: null },
          {
            kind: "SOURCE",
            state: "BOUND",
            retirement_purpose: "SOURCE_UNFINALIZED_RETIREMENT",
          },
        ]);
        expect(
          (
            await db.pool.query(
              "SELECT state FROM " +
                table("slots") +
                " WHERE run_id=$1 AND operation_key='finalize.one'",
              [f.p.runId],
            )
          ).rows,
        ).toEqual(
          Array.from({ length: 5 }, () => ({
            state: mode === "BOUND_UNSTARTED" ? "BURNED" : "AVAILABLE",
          })),
        );
        expect(f.calls).toHaveLength(1);
        expect(f.calls[0].method).toBe("PUT");
        expect(
          (
            await db.pool.query(
              "SELECT owner,attachment_id FROM attachment_processing_lease WHERE singleton",
            )
          ).rows[0],
        ).toEqual({ owner: null, attachment_id: null });
        if (mode === "TERMINAL_ACK_LOST") expect(lost).toBe(true);
      } finally {
        await f.close();
      }
    },
    90000,
  );

  it("resolves an uncommitted processing claim into cleanup-only source custody without any read or new attempt", async () => {
    const f = await pipeline();
    let claimTx = false,
      rolledBack = false,
      inspectionLost = false;
    try {
      f.setSqlHook(async (c, sql, values) => {
        if (
          !rolledBack &&
          sql.startsWith("UPDATE attachment_processing_lease SET owner=")
        )
          claimTx = true;
        if (claimTx && !rolledBack && sql === "COMMIT") {
          rolledBack = true;
          claimTx = false;
          throw Error("SYNTHETIC_PROCESSING_COMMIT_NEVER_EXECUTED");
        }
        const result = await c.query(sql, values);
        if (rolledBack && !inspectionLost && sql === "COMMIT") {
          inspectionLost = true;
          throw Error("SYNTHETIC_ROLLBACK_INSPECTION_ACK_LOST");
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
      expect(rolledBack).toBe(true);
      expect(inspectionLost).toBe(true);
      await expect(f.service.retryControlledRetirements()).resolves.toEqual({
        remaining: 0,
      });
      expect(
        (
          await db.pool.query(
            "SELECT state,lease_owner FROM attachments WHERE id=$1",
            [f.id],
          )
        ).rows[0],
      ).toEqual({ state: "PENDING", lease_owner: null });
      expect(
        (
          await db.pool.query(
            "SELECT owner,attachment_id FROM attachment_processing_lease WHERE singleton",
          )
        ).rows[0],
      ).toEqual({ owner: null, attachment_id: null });
      expect(f.calls).toHaveLength(1);
      expect(f.calls[0].method).toBe("PUT");
      expect(
        (
          await db.pool.query(
            "SELECT id FROM attachment_cleanup_jobs WHERE attachment_id=$1",
            [f.id],
          )
        ).rows,
      ).toEqual([]);
      await db.pool.query(
        "UPDATE " + table("runs") + " SET state='CLOSED' WHERE run_id=$1",
        [f.p.runId],
      );
      await expect(
        f.sourceExecutor.retireUnfinalized(f.active),
      ).resolves.toEqual({ remaining: 0 });
      const entry = (f.p.internalCleanup as any[]).find(
        (v) => v.kind === "SOURCE",
      );
      expect(
        (
          await db.pool.query(
            "SELECT id,object_id,reason FROM attachment_cleanup_jobs WHERE attachment_id=$1",
            [f.id],
          )
        ).rows,
      ).toEqual([
        {
          id: f.p.slots.find((s) => s.key === entry.jobSlotKey)!.id,
          object_id: entry.objectId,
          reason: "REJECTED",
        },
      ]);
      expect(
        (
          await db.pool.query(
            "SELECT retirement_purpose FROM " +
              table("internal_cleanup_entries") +
              " WHERE run_id=$1 AND kind='SOURCE'",
            [f.p.runId],
          )
        ).rows[0].retirement_purpose,
      ).toBe("SOURCE_UNFINALIZED_RETIREMENT");
      expect(f.calls).toHaveLength(1);
    } finally {
      await f.close();
    }
  }, 90000);
  it("denies final status on native session revocation after READY COMMIT without undoing historical publication", async () => {
    const f = await pipeline();
    let publishing = false,
      revoked = false;
    const denied = new SessionFailure("AUTH_UNAUTHORIZED");
    try {
      f.setSqlHook(async (c, sql, values) => {
        if (sql.includes("UPDATE attachments SET state='READY'"))
          publishing = true;
        const result = await c.query(sql, values);
        if (publishing && sql === "COMMIT") revoked = true;
        return result;
      });
      await expect(
        f.service.finalize(
          {
            actorId: f.actor,
            attachmentId: f.id,
            signal: f.signal.signal,
            reauthorize: async () => {
              if (revoked) throw denied;
            },
          },
          f.context,
        ),
      ).rejects.toBe(denied);
      expect(revoked).toBe(true);
      expect(
        (
          await db.pool.query(
            "SELECT state,normalized_object_id,lease_owner FROM attachments WHERE id=$1",
            [f.id],
          )
        ).rows[0],
      ).toMatchObject({ state: "READY", lease_owner: null });
      await expect(f.service.retryControlledRetirements()).resolves.toEqual({
        remaining: 0,
      });
      await expectJobs(f, "FINALIZE_SOURCE_ORPHAN", false);
      expect(f.calls.filter((v) => v.method === "PUT")).toHaveLength(2);
      expect(f.calls.filter((v) => v.method === "GET")).toHaveLength(1);
      expect(f.calls.filter((v) => v.method === "HEAD")).toHaveLength(3);
    } finally {
      await f.close();
    }
  }, 90000);
  it("rechecks current account authorization after artifact COMMIT before normalized PUT", async () => {
    const f = await pipeline();
    let artifact = false,
      disabled = false;
    try {
      f.setSqlHook(async (c, sql, values) => {
        if (sql.includes("UPDATE attachment_objects SET put_claim="))
          artifact = true;
        const result = await c.query(sql, values);
        if (artifact && !disabled && sql === "COMMIT") {
          disabled = true;
          await db.pool.query(
            "UPDATE users SET status='DISABLED' WHERE id=$1",
            [f.actor],
          );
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
      expect(disabled).toBe(true);
      expect(f.calls.filter((v) => v.method === "PUT")).toHaveLength(1);
      let remaining = 1;
      const until = performance.now() + 10000;
      while (remaining && performance.now() < until) {
        remaining = (await f.service.retryControlledRetirements()).remaining;
        if (remaining) await new Promise((r) => setTimeout(r, 20));
      }
      if (remaining)
        throw Error(
          "REVOKED_NORMALIZED_PUT_RETIREMENT_PENDING " +
            JSON.stringify(sqlFailures),
        );
      expect(remaining).toBe(0);
      await expectJobs(f, "FINALIZE_FAILURE", true);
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
  }, 90000);
  it("rechecks current account authorization after source HEAD before dispatching GET", async () => {
    const f = await pipeline();
    let disabled = false;
    try {
      f.setSendHook(async (command) => {
        if (!disabled && command instanceof HeadObjectCommand) {
          disabled = true;
          await db.pool.query(
            "UPDATE users SET status='DISABLED' WHERE id=$1",
            [f.actor],
          );
        }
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
      expect(disabled).toBe(true);
      expect(f.calls.filter((v) => v.method === "GET")).toHaveLength(0);
      await expect(f.service.retryControlledRetirements()).resolves.toEqual({
        remaining: 0,
      });
      await expectJobs(f, "FINALIZE_FAILURE", false);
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
  }, 90000);
});
