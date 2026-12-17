import { EventEmitter } from "node:events";
jest.mock("./startup-expectation-reader", () => ({
  assertOriginalStartupRuntimeCapsule: jest.fn(),
}));
import { createOriginalDiagnosticHttpRuntime } from "./diagnostic-http-runtime";
const http = require("node:http");
const identity = (service: string) =>
  ({
    reader: { stop: jest.fn() },
    sql: {},
    identity: { service },
    signal: new AbortController().signal,
  }) as any;
let port: string | undefined;
beforeEach(() => {
  port = process.env.PORT;
  process.env.PORT = "4321";
});
afterEach(() => {
  jest.restoreAllMocks();
  if (port === undefined) delete process.env.PORT;
  else process.env.PORT = port;
});
function server(failure?: string) {
  const server: any = new EventEmitter();
  server.listen = jest.fn((options: any, cb: () => void) => {
    queueMicrotask(() =>
      failure
        ? server.emit(
            "error",
            Object.assign(Error("occupied"), {
              code: "EADDRINUSE",
              syscall: "listen",
              address: failure,
              port: 4321,
            }),
          )
        : cb(),
    );
    return server;
  });
  server.close = jest.fn(() => {
    queueMicrotask(() => server.emit("close"));
    return server;
  });
  jest.spyOn(http, "createServer").mockReturnValue(server);
  return server;
}
it.each([
  ["cdnn-phase30-test", "127.0.0.1"],
  ["srv-dahnerh594qs73fp3420", "0.0.0.0"],
])(
  "uses only the closed host for %s and preserves one-use closure",
  async (service, host) => {
    const s = server(),
      capsule = identity(service),
      owner = createOriginalDiagnosticHttpRuntime(capsule);
    await owner.ready;
    expect(s.listen.mock.calls[0][0]).toEqual({
      host,
      port: 4321,
      exclusive: true,
    });
    const receipt = await owner.stop();
    expect(owner.inspectClosure(receipt)).toBe("OWNED_WAITING_HTTP_CLOSED");
    expect(() => createOriginalDiagnosticHttpRuntime(capsule)).toThrow();
  },
);
it("joins original failed loopback bind without treating a foreign address as known closure", async () => {
  server("127.0.0.1");
  const owner = createOriginalDiagnosticHttpRuntime(
    identity("cdnn-phase30-test"),
  );
  await expect(owner.ready).rejects.toThrow();
  const receipt = await owner.observeOriginalClosure();
  expect(owner.inspectClosure(receipt)).toBe("OWNED_WAITING_HTTP_CLOSED");
  jest.restoreAllMocks();
  server("0.0.0.0");
  const other = createOriginalDiagnosticHttpRuntime(
    identity("cdnn-phase30-test"),
  );
  await expect(other.ready).rejects.toThrow();
  await new Promise<void>((r) => queueMicrotask(r));
  expect(other.snapshot().state).toBe("UNKNOWN");
});
it("rejects arbitrary service before constructing any listener", () => {
  const create = jest.spyOn(http, "createServer");
  expect(() =>
    createOriginalDiagnosticHttpRuntime(identity("foreign")),
  ).toThrow();
  expect(create).not.toHaveBeenCalled();
});
