import express from "express";
import { createServer, request } from "node:http";
import type { AddressInfo } from "node:net";
import * as parser from "./diagnostic-body-parser";
const create = (a: any) => (parser as any).createOwnedDiagnosticBodyParser(a);
const accounting = {
  peekCandidate: (req: any) => ({
    key: "exact",
    method: req.method,
    path: req.url,
    authClass: "AUTH",
    ingressBytes: 102400,
    egressBytes: 0,
  }),
  peekBodyRemaining: () => 30000,
};
it("owned parser with no inputs seals with an original one-use closure receipt", async () => {
  const owner = create(accounting);
  owner.sealAndAbort();
  const receipt = await owner.observeOriginalSettlement();
  expect(owner.inspectReceipt(receipt)).toBe("OWNED_DIAGNOSTIC_PARSER_CLOSED");
  expect(() => owner.inspectReceipt({ ...receipt })).toThrow();
  expect(owner.snapshot()).toMatchObject({
    state: "CLOSED",
    pendingOriginalTasks: 0,
  });
});
it("raw request close does not settle an actual original JSON callback continuation", async () => {
  const json = express.json;
  let enter!: (value: any) => void;
  const entered = new Promise<any>((r) => (enter = r));
  const spy = jest
    .spyOn(express, "json")
    .mockImplementation((options?: any) => {
      const original = json(options);
      return (req, res, next) =>
        original(req, res, (error: any) => {
          enter({ req, release: () => next(error) });
        });
    });
  const owner = create(accounting),
    next = jest.fn();
  const server = createServer((req, res) =>
    owner.middleware(req, res, () => {
      next();
      res.end("accepted");
    }),
  );
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as AddressInfo).port;
  const input = request(
    {
      host: "127.0.0.1",
      port,
      path: "/api/v1/attachments",
      method: "POST",
      headers: { "Content-Type": "application/json", "Content-Length": 2 },
    },
    (res) => res.resume(),
  );
  input.on("error", () => {});
  input.end("{}");
  let hold: any;
  try {
    hold = await entered;
    const closed = hold.req.closed
      ? Promise.resolve()
      : new Promise<void>((r) => hold.req.once("close", r));
    await closed;
    owner.sealAndAbort();
    let quiet = false;
    const actual = owner.observeOriginalSettlement().then((r: any) => {
      quiet = true;
      return r;
    });
    await Promise.resolve();
    expect(quiet).toBe(false);
    expect(owner.snapshot().pendingOriginalTasks).toBe(1);
    const release = hold.release;
    hold.release = undefined;
    release();
    const receipt = await actual;
    expect(owner.inspectReceipt(receipt)).toBe(
      "OWNED_DIAGNOSTIC_PARSER_CLOSED",
    );
    expect(next).not.toHaveBeenCalled();
  } finally {
    hold?.release?.();
    input.destroy();
    owner.sealAndAbort();
    await new Promise<void>((r) => server.close(() => r()));
    spy.mockRestore();
  }
});
it("owned middleware never forwards new dispatch after seal", async () => {
  const owner = create(accounting);
  owner.sealAndAbort();
  const req: any = new (require("node:stream").PassThrough)();
  req.method = "PUT";
  req.url = "/api/v1/attachments/x/content";
  req.originalUrl = req.url;
  req.headers = {};
  req.rawHeaders = [];
  const next = jest.fn();
  owner.middleware(req, {} as any, next);
  expect(next).not.toHaveBeenCalled();
  expect(req.destroyed).toBe(true);
});
it("sealed normal JSON callback cannot dispatch a later form parser", async () => {
  const json = express.json;
  let enter!: (v: any) => void;
  const entered = new Promise<any>((r) => (enter = r));
  const spy = jest
    .spyOn(express, "json")
    .mockImplementation((options?: any) => {
      const original = json(options);
      return (req, res, next) =>
        original(req, res, (error: any) =>
          enter({ req, release: () => next(error) }),
        );
    });
  const originalForm = express.urlencoded,
    formDispatch = jest.fn(),
    form = jest.spyOn(express, "urlencoded").mockImplementation((options) => {
      const actual = originalForm(options);
      return (req, res, next) => {
        formDispatch();
        return actual(req, res, next);
      };
    }),
    owner = create(accounting),
    next = jest.fn(),
    server = createServer((req, res) =>
      owner.middleware(req, res, () => {
        next();
        res.end("ok");
      }),
    );
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const input = request(
    {
      host: "127.0.0.1",
      port: (server.address() as AddressInfo).port,
      path: "/outside",
      method: "POST",
      headers: { "Content-Type": "application/json", "Content-Length": 2 },
    },
    (res) => res.resume(),
  );
  input.on("error", () => {});
  input.end("{}");
  let hold: any;
  try {
    hold = await entered;
    owner.sealAndAbort();
    hold.release();
    await owner.observeOriginalSettlement();
    expect(next).not.toHaveBeenCalled();
    expect(formDispatch).not.toHaveBeenCalled();
  } finally {
    input.destroy();
    owner.sealAndAbort();
    await new Promise<void>((r) => server.close(() => r()));
    spy.mockRestore();
    form.mockRestore();
  }
});
it("raw pass-through retains original request and parser timer until actual terminal close", async () => {
  const owner = create(accounting);
  let enter!: () => void;
  const entered = new Promise<void>((r) => (enter = r));
  const next = jest.fn();
  const server = createServer((req, res) =>
    owner.middleware(req, res, () => {
      next();
      enter();
    }),
  );
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const input = request(
    {
      host: "127.0.0.1",
      port: (server.address() as AddressInfo).port,
      path: "/api/v1/attachments/11111111-1111-4111-8111-111111111111/content",
      method: "PUT",
      headers: { "Content-Type": "image/png", "Content-Length": 10 },
    },
    (res) => res.resume(),
  );
  input.on("error", () => {});
  input.write("a");
  try {
    await entered;
    expect(owner.snapshot().pendingOriginalTasks).toBe(1);
    owner.sealAndAbort();
    const receipt = await owner.observeOriginalSettlement();
    expect(owner.inspectReceipt(receipt)).toBe(
      "OWNED_DIAGNOSTIC_PARSER_CLOSED",
    );
    expect(owner.snapshot().pendingOriginalTasks).toBe(0);
    expect(next).toHaveBeenCalledTimes(1);
  } finally {
    input.destroy();
    owner.sealAndAbort();
    await new Promise<void>((r) => server.close(() => r()));
  }
});
