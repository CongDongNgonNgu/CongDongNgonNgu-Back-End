import { createServer, request } from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import type { Response } from "express";
import { Readable } from "node:stream";
import { EventEmitter } from "node:events";
import type { ArgumentsHost, HttpException } from "@nestjs/common";
import type { ConfigService } from "@nestjs/config";
import type { SessionService } from "../../auth/session/session.service";
import type { AuthenticatedRequest } from "../../auth/guards/access-token.guard";
import { ApiExceptionFilter } from "../../common/http/api-exception.filter";
import * as drafts from "../initiation/attachment-draft-repository";
import { AttachmentController, type AttachmentHttpApplication } from "./attachment.controller";
import { AttachmentUploadService } from "../service/attachment-upload-service";
import type { SqlPool } from "../../common/sql.port";
import type { AttachmentStorage } from "../storage/attachment-storage.port";
import type { ControlledSourceUploads, SourceUploadAccess } from "../test-admission/controlled-source-upload";
import type { AttachmentUploadLedger } from "../upload/attachment-upload-ledger";
import type { AttachmentQuotaLedger } from "../attachment-quota-ledger";

// Native socket regression with the real controller and an installed real upload
// service. Header denial must happen before binder, service or mocked SQL boundaries.
it.each(["controlled", "ordinary"] as const)("delivers %s TEXT overlimit preflight as wire 413 without admitting upload or opening provider PUT", async mode => {
  const actorId = "11111111-1111-4111-8111-111111111111";
  const attachmentId = "22222222-2222-4222-8222-222222222222";
  const principal = { user: { id: actorId }, claims: { sid: "synthetic-session" } };
  const draft = {
    id: attachmentId, uploader_id: actorId, state: "TEMPORARY", format: "TEXT",
    expected_bytes: "65536", init_fingerprint: "a".repeat(64), lease_owner: null,
  };
  const locked = jest.spyOn(drafts, "lockAuthorizedDraft").mockResolvedValue(draft as unknown as drafts.DraftRow);
  const query = jest.fn(async (sql: string) => {
    if (["BEGIN ISOLATION LEVEL READ COMMITTED", "ROLLBACK", "COMMIT"].includes(sql)) return { rows: [], rowCount: 0 };
    if (sql !== "SELECT declared_mime FROM attachments WHERE id=$1") throw Error("unexpected SQL");
    return { rows: [{ declared_mime: "text/plain" }], rowCount: 1 };
  });
  const access = {
    signal: new AbortController().signal, initiationFingerprint: draft.init_fingerprint,
    assertForward: jest.fn(), stage: jest.fn(async (work: (client: unknown) => unknown) => work({ query })),
  };
  const controlled = { run: jest.fn(async (_context: unknown, _identity: unknown, work: (value: SourceUploadAccess) => unknown) => work(access as unknown as SourceUploadAccess)) };
  const beginUpload = jest.fn(), prepareSource = jest.fn(), consumeUploadAttempt = jest.fn(), putTemporary = jest.fn();
  const service = new AttachmentUploadService(
    { connect: async () => ({ query, release() {} }) } as unknown as SqlPool, { putTemporary } as unknown as AttachmentStorage,
    { enabled: true, text: true, image: false, video: false },
    mode === "controlled" ? { controlled: controlled as unknown as ControlledSourceUploads } : {},
    { beginUpload, prepareSource } as unknown as AttachmentUploadLedger,
    undefined, { consumeUploadAttempt } as unknown as AttachmentQuotaLedger,
  );
  const context = Object.freeze({});
  const policy = { bind: jest.fn(async () => context as never) };
  const sessions = { assertCsrfForCookie: jest.fn(), authenticate: jest.fn(async () => principal) };
  const upload = jest.fn(service.upload.bind(service));
  const controller = new AttachmentController(
    { upload } as unknown as AttachmentHttpApplication,
    sessions as unknown as SessionService, {} as ConfigService, undefined, undefined, mode === "controlled" ? policy : undefined,
  );
  let mapped: HttpException | undefined;
  let socketDestroyedBeforeResponse: boolean | undefined;
  let completeHandler!: () => void;
  const handlerFinished = new Promise<void>(resolve => { completeHandler = resolve; });
  const app = express();
  app.put("/api/v1/attachments/:id/content", async (req, res) => {
    try {
      Object.assign(req, { user: principal });
      const value = await controller.originalUpload(req as AuthenticatedRequest, res, attachmentId, {});
      res.json(value);
    } catch (error) {
      mapped = error as HttpException;
      socketDestroyedBeforeResponse = req.socket.destroyed;
      new ApiExceptionFilter().catch(error, {
        switchToHttp: () => ({ getResponse: () => res }),
      } as unknown as ArgumentsHost);
    } finally { completeHandler(); }
  });
  const server = createServer(app);
  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject); server.listen(0, "127.0.0.1", resolve);
    });
    const port = (server.address() as AddressInfo).port;
    const wire = await new Promise<{ status: number | undefined; body?: unknown; error?: string }>(resolve => {
      const call = request({ hostname: "127.0.0.1", port, method: "PUT", path: `/api/v1/attachments/${attachmentId}/content`, agent: false,
        headers: { Authorization: "Bearer synthetic", "Content-Type": "text/plain", "Content-Length": "65537" } }, response => {
        const pieces: Buffer[] = [];
        response.on("data", (piece: Buffer) => pieces.push(piece));
        response.once("end", () => {
          try { resolve({ status: response.statusCode, body: JSON.parse(Buffer.concat(pieces).toString("utf8")) }); }
          catch { resolve({ status: response.statusCode, error: "INVALID_JSON" }); }
        });
        response.once("error", () => resolve({ status: response.statusCode, error: "RESPONSE_ERROR" }));
      });
      call.setTimeout(2000, () => call.destroy(Object.assign(Error("timeout"), { code: "CLIENT_TIMEOUT" })));
      call.once("error", (error: NodeJS.ErrnoException) => resolve({ status: undefined, error: error.code }));
      call.end(Buffer.alloc(65537, 97));
    });
    await handlerFinished;
    expect(policy.bind).not.toHaveBeenCalled();
    expect(upload).not.toHaveBeenCalled();
    expect(controlled.run).not.toHaveBeenCalled();
    expect(locked).not.toHaveBeenCalled();
    expect(query).not.toHaveBeenCalled();
    expect(sessions.authenticate).not.toHaveBeenCalled();
    expect(mapped?.getStatus()).toBe(413);
    expect(mapped?.getResponse()).toMatchObject({ code: "ATTACHMENT_LIMIT_EXCEEDED" });
    expect(consumeUploadAttempt).not.toHaveBeenCalled();
    expect(beginUpload).not.toHaveBeenCalled();
    expect(prepareSource).not.toHaveBeenCalled();
    expect(putTemporary).not.toHaveBeenCalled();
    expect(draft).toMatchObject({ state: "TEMPORARY", lease_owner: null });
    expect({ wire, socketDestroyedBeforeResponse }).toEqual({
      wire: { status: 413, body: expect.objectContaining({ success: false, error: expect.objectContaining({ code: "ATTACHMENT_LIMIT_EXCEEDED" }) }) },
      socketDestroyedBeforeResponse: false,
    });
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    jest.restoreAllMocks();
  }
});
it("still invokes real stored MIME validation for a request within its claimed header cap", async () => {
  const actorId = "11111111-1111-4111-8111-111111111111", attachmentId = "22222222-2222-4222-8222-222222222222";
  const principal = { user: { id: actorId }, claims: { sid: "synthetic-session" } };
  const locked = jest.spyOn(drafts, "lockAuthorizedDraft").mockResolvedValue({ id: attachmentId, format: "TEXT", state: "TEMPORARY", expected_bytes: "65536" } as drafts.DraftRow);
  const query = jest.fn(async (sql: string) => ({ rows: sql.startsWith("SELECT declared_mime") ? [{ declared_mime: "text/plain" }] : [], rowCount: 1 }));
  const consumeUploadAttempt = jest.fn(), beginUpload = jest.fn(), prepareSource = jest.fn(), putTemporary = jest.fn();
  const service = new AttachmentUploadService({ connect: async () => ({ query, release() {} }) } as unknown as SqlPool,
    { putTemporary } as unknown as AttachmentStorage, { enabled: true, text: true, image: true, video: false }, {},
    { beginUpload, prepareSource } as unknown as AttachmentUploadLedger, undefined, { consumeUploadAttempt } as unknown as AttachmentQuotaLedger);
  const upload = jest.fn(service.upload.bind(service));
  const body = Readable.from([Buffer.alloc(65536)]) as AuthenticatedRequest;
  Object.assign(body, { headers: { authorization: "Bearer synthetic", "content-type": "image/jpeg", "content-length": "65536" }, user: principal });
  const controller = new AttachmentController({ upload } as unknown as AttachmentHttpApplication,
    { assertCsrfForCookie() {}, authenticate: async () => principal } as unknown as SessionService, {} as ConfigService);
  try {
    await expect(controller.originalUpload(body, new EventEmitter() as unknown as Response, attachmentId, {})).rejects.toMatchObject({ status: 415 });
    expect(upload).toHaveBeenCalledTimes(1); expect(locked).toHaveBeenCalledTimes(1);
    expect(query.mock.calls.some(([sql]) => sql.startsWith("SELECT declared_mime"))).toBe(true);
    expect(consumeUploadAttempt).not.toHaveBeenCalled(); expect(beginUpload).not.toHaveBeenCalled();
    expect(prepareSource).not.toHaveBeenCalled(); expect(putTemporary).not.toHaveBeenCalled();
  } finally { body.destroy(); jest.restoreAllMocks(); }
});
