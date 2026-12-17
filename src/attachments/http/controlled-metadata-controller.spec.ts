import request from "supertest";
import {EventEmitter} from "node:events";
import type {Response} from "express";
import type {AuthenticatedRequest} from "../../auth/guards/access-token.guard";
import { Test } from "@nestjs/testing";
import { ConfigService } from "@nestjs/config";
import { SessionService } from "../../auth/session/session.service";
import { ApiExceptionFilter } from "../../common/http/api-exception.filter";
import {
  AttachmentController,
  ATTACHMENT_HTTP_APPLICATION,
} from "./attachment.controller";
import { ATTACHMENT_REQUEST_POLICY } from "./attachment-request-policy.port";
import { ReadPolicyBinding } from "../test-admission/read-policy-binding";
import { createControlledMetadataModelFixture } from "../../../test/phase30/controlled-metadata-model.fixture";
import { AttachmentRuntime } from "../attachment-runtime";
import type { ControlledMetadataContext } from "../test-admission/controlled-attachment-reads";
/** Real Nest serialization/finish-close boundary; SQL and native session repository are modelled. */
async function fixture(controlled = true) {
  const f = createControlledMetadataModelFixture();
  let afterProjection: (data: unknown) => unknown = (value) => value;
  const authenticate = jest.fn(async () => ({
    user: { id: f.principal.actorId },
    claims: { sid: f.principal.sessionId },
  }));
  const binder = new ReadPolicyBinding(
    f.d,
    f.p,
    {
      take: () => ({
        runId: f.h.runId,
        candidateKey: f.h.candidateKey,
        attemptKey: f.h.attemptKey,
      }),
    },
    {
      bindMatchedPolicy: async () => f.h as any,
      requireMatchedBoundOperation: (h) => {
        if (h !== f.h) throw Error("FOREIGN");
        return f.h as any;
      },
    },
    f.manager,
  );
  const metadata = jest.fn(
      async (
        refresh: () => Promise<string | null>,
        id: string,
        _ip?: string,
        context?: ControlledMetadataContext,
        signal?: AbortSignal,
      ) => {
        if (!controlled) {
          await refresh();
          return f.value;
        }
        const data = await f.manager.runMetadata(
          context!,
          id,
          { ...f.domain, refresh } as any,
          signal,
        );
        return afterProjection(data);
      },
    ),
    read = jest.fn();
  const module = await Test.createTestingModule({
    controllers: [AttachmentController],
    providers: [
      { provide: SessionService, useValue: { authenticate } },
      { provide: ConfigService, useValue: { get: () => undefined } },
      { provide: ATTACHMENT_HTTP_APPLICATION, useValue: { metadata, read } },
      ...(controlled
        ? [{ provide: ATTACHMENT_REQUEST_POLICY, useValue: binder }]
        : []),
    ],
  }).compile();
  const app = module.createNestApplication();
  app.setGlobalPrefix("api/v1");
  app.useGlobalFilters(new ApiExceptionFilter());
  await app.init();
  const call = () =>
    request(app.getHttpServer())
      .get("/api/v1/attachments/" + f.h.attachmentId)
      .set("Authorization", "Bearer synthetic");
  return {
    ...f,
    app,
    call,
    metadata,
    read,
    authenticate,
    setAfterProjection(fn: typeof afterProjection) {
      afterProjection = fn;
    },
  };
}
it("sends precisely the checked ApiSuccess UTF-8 bytes through real Nest and joins original response finish", async () => {
  const f = await fixture();
  try {
    f.value.caption = 'Quotes " and slash \\ and emoji 😀';
    (f.value as any).alt = null;
    const response = await f.call().expect(200),
      expected = JSON.stringify({
        success: true,
        data: f.value,
        message: "OK",
      });
    expect(response.text).toBe(expected);
    expect(Number(response.headers["content-length"])).toBe(
      Buffer.byteLength(expected, "utf8"),
    );
    expect(response.headers["content-type"]).toBe(
      "application/json; charset=utf-8",
    );
    expect(response.headers["cache-control"]).toBe("private, no-store");
    expect(f.domain.rate).toHaveBeenCalledTimes(1);
    expect(f.read).not.toHaveBeenCalled();
    expect(f.manager.pendingTransfers).toBe(0);
    await f.call().expect(503);
    expect(f.metadata).toHaveBeenCalledTimes(1);
  } finally {
    await f.app.close();
  }
});
it.each(["copy", "changed", "revoked"])(
  "denies %s projection before actual metadata headers/body",
  async (mode) => {
    const f = await fixture();
    f.setAfterProjection((value) => {
      if (mode === "copy") return { ...(value as object) };
      if (mode === "changed")
        f.value.caption = "Changed after original projection";
      else f.setRevoked();
      return value;
    });
    try {
      const response = await f.call().expect(503);
      expect(response.body.success).toBe(false);
      expect(response.body.data).toBeUndefined();
      expect(f.read).not.toHaveBeenCalled();
    expect(f.manager.pendingTransfers).toBe(0);
    } finally {
      f.abort.abort();
      await f.app.close();
    }
  },
);
it("keeps ordinary metadata envelope compatibility without controlled context arguments", async () => {
  const f = await fixture(false);
  try {
    const response = await f.call().expect(200);
    expect(response.body).toEqual({
      success: true,
      data: f.value,
      message: "OK",
    });
    expect(f.metadata.mock.calls[0]).toHaveLength(3);
    expect(f.manager.pendingTransfers).toBe(0);
  } finally {
    await f.app.close();
  }
});
it("rejects explicit controlled metadata at the cold ordinary runtime before its projection service", () => {
  const runtime = new AttachmentRuntime({
      get: () => undefined,
    } as unknown as ConfigService),
    metadata = jest.fn();
  Object.assign(runtime, { reads: { metadata } });
  expect(() =>
    runtime.metadata(
      async () => null,
      "id",
      undefined,
      {} as ControlledMetadataContext,
    ),
  ).toThrow("Attachments unavailable");
  expect(metadata).not.toHaveBeenCalled();
});
it("keeps original response custody after an error until actual close, separately from foreground failure",async()=>{
  const f=createControlledMetadataModelFixture(),context=f.manager.issueMetadata(f.h as any,f.principal,f.abort.signal);
  const principal={user:{id:f.principal.actorId},claims:{sid:f.principal.sessionId}},req=Object.assign(new EventEmitter(),{headers:{authorization:"Bearer synthetic"},user:principal,aborted:false}) as unknown as AuthenticatedRequest;
  const response=Object.assign(new EventEmitter(),{headersSent:false,writableFinished:false,destroyed:false,status:jest.fn(),setHeader:jest.fn(),vary:jest.fn(),end:jest.fn(),destroy:jest.fn()});
  response.destroy.mockImplementation(()=>{response.destroyed=true;});
  response.end.mockImplementation(()=>{response.headersSent=true;response.emit("error",Error("synthetic response failure before close"));});
  const application={metadata:async(refresh:()=>Promise<string|null>,id:string,_ip:unknown,ctx:ControlledMetadataContext,signal:AbortSignal)=>f.manager.runMetadata(ctx,id,{...f.domain,refresh} as any,signal)};
  const controller=new AttachmentController(application as any,{authenticate:async()=>principal} as any,{} as ConfigService,{bind:async()=>({metadataContext:context})});
  try{await controller.metadata(req,f.h.attachmentId,{},response as unknown as Response);expect(f.manager.pendingTransfers).toBe(1);response.emit("close");await new Promise(r=>setImmediate(r));expect(f.manager.pendingTransfers).toBe(0);}finally{response.emit("close");f.abort.abort();}
});
