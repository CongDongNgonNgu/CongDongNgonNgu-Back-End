import { EventEmitter } from "node:events";
import type { ConfigService } from "@nestjs/config";
import type { Response } from "express";
import type { AuthenticatedRequest } from "../../auth/guards/access-token.guard";
import type { SessionService } from "../../auth/session/session.service";
import {
  AttachmentController,
  type AttachmentHttpApplication,
} from "./attachment.controller";
import { AttachmentRuntime } from "../attachment-runtime";
function fixture(context?: object) {
  const req = Object.assign(new EventEmitter(), {
    headers: { authorization: "Bearer synthetic" },
    user: {
      user: { id: "11111111-1111-4111-8111-111111111111" },
      claims: { sid: "original" },
    },
    aborted: false,
  }) as unknown as AuthenticatedRequest;
  const res = Object.assign(new EventEmitter(), {
    status: jest.fn(),
    setHeader: jest.fn(),
    vary: jest.fn(),
    end: jest.fn(),
    destroyed: false,
    writableFinished: false,
  }) as unknown as Response;
  const application = {
    read: jest.fn(async () => ({
      status: 200 as const,
      headers: { "Content-Length": "3" },
    })),
    metadata: jest.fn(),
  };
  const policy = {
    bind: jest.fn(async () => ({
      constraint: "CURRENT_PARENT" as const,
      ...(context ? { context: context as any } : {}),
    })),
  };
  const controller = new AttachmentController(
    application as unknown as AttachmentHttpApplication,
    {} as SessionService,
    {} as ConfigService,
    policy,
  );
  return { req, res, application, policy, controller };
}
it("fails a configured read composition without its original context before application/provider access", async () => {
  const f = fixture();
  await expect(
    f.controller.getContent(
      f.req,
      f.res,
      "22222222-2222-4222-8222-222222222222",
      {},
    ),
  ).rejects.toMatchObject({ status: 503 });
  expect(f.application.read).not.toHaveBeenCalled();
  expect(f.res.setHeader).not.toHaveBeenCalled();
});
it("refuses a copied/foreign header response before writing any response headers", async () => {
  const f = fixture(Object.freeze({}));
  await expect(
    f.controller.headContent(
      f.req,
      f.res,
      "22222222-2222-4222-8222-222222222222",
      {},
    ),
  ).rejects.toMatchObject({ status: 503 });
  expect(f.application.read).toHaveBeenCalledTimes(1);
  expect(f.res.status).not.toHaveBeenCalled();
  expect(f.res.setHeader).not.toHaveBeenCalled();
  expect(f.res.end).not.toHaveBeenCalled();
});
it("rejects controlled metadata before the ordinary projection even if a structural policy returns a constraint", async () => {
  const f = fixture();
  await expect(
    f.controller.metadata(f.req, "22222222-2222-4222-8222-222222222222", {}),
  ).rejects.toMatchObject({ status: 503 });
  expect(f.application.metadata).not.toHaveBeenCalled();
  expect(f.policy.bind).not.toHaveBeenCalled();
});
it("keeps ordinary runtime cold and rejects an explicit controlled read context before ordinary services", () => {
  const runtime = new AttachmentRuntime({
      get: () => undefined,
    } as unknown as ConfigService),
    read = jest.fn();
  Object.assign(runtime, { reads: { read } });
  expect(() =>
    runtime.read(async () => null, "id", "GET", { controlled: {} as any }),
  ).toThrow("Attachments unavailable");
  expect(read).not.toHaveBeenCalled();
});
