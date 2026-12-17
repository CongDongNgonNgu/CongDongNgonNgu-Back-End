import { createOwnedSdkHttpTransport } from "./owned-sdk-http-transport";
import { HttpRequest } from "@smithy/core/protocols";
it("seals before stock config await resumes and joins the original handler task", async () => {
  const owner = createOwnedSdkHttpTransport("https://localhost");
  const task = owner.handler.handle(
    new HttpRequest({
      protocol: "https:",
      hostname: "localhost",
      port: 443,
      path: "/",
      method: "GET",
    }),
  );
  void task.catch(() => undefined);
  owner.observation.sealAndAbort();
  await expect(task).rejects.toThrow();
  const receipt = await owner.observation.observeOriginalSettlement();
  expect(owner.observation.inspectReceipt(receipt)).toBe(
    "KNOWN_SDK_TRANSPORT_TASKS_CLOSED",
  );
  expect(owner.observation.snapshot().requestsCreated).toBe(0);
});
it("rejects destination escape before original handle dispatch", async () => {
  const owner = createOwnedSdkHttpTransport("https://localhost");
  await expect(
    owner.handler.handle(
      new HttpRequest({ protocol: "http:", hostname: "localhost", port: 443 }),
    ),
  ).rejects.toThrow();
  owner.observation.sealAndAbort();
  await owner.observation.observeOriginalSettlement();
  expect(owner.observation.snapshot().requestsCreated).toBe(0);
});
it("rejects copied and foreign component receipts", async () => {
  const a = createOwnedSdkHttpTransport("https://localhost"),
    b = createOwnedSdkHttpTransport("https://localhost");
  a.observation.sealAndAbort();
  b.observation.sealAndAbort();
  const receipt = await a.observation.observeOriginalSettlement();
  expect(() => b.observation.inspectReceipt(receipt)).toThrow();
  expect(() => a.observation.inspectReceipt({ ...receipt })).toThrow();
});
it.each([
  "http://localhost",
  "https://localhost/path",
  "https://u:p@localhost",
  "https://localhost/?q=1",
])("rejects noncanonical destination %s", (origin) => {
  expect(() => createOwnedSdkHttpTransport(origin)).toThrow();
});

it("preserves an already-aborted original request signal before config dispatch", async () => {
  const owner = createOwnedSdkHttpTransport("https://localhost"),
    source = new AbortController();
  source.abort();
  await expect(
    owner.handler.handle(
      new HttpRequest({ protocol: "https:", hostname: "localhost", port: 443 }),
      { abortSignal: source.signal },
    ),
  ).rejects.toThrow();
  owner.observation.sealAndAbort();
  await owner.observation.observeOriginalSettlement();
  expect(owner.observation.snapshot().requestsCreated).toBe(0);
});
it.each(["timeout-getter", "proxy", "inherited", "extra"])(
  "rejects hostile handler options without invoking callbacks: %s",
  async (mode) => {
    const owner = createOwnedSdkHttpTransport("https://localhost"),
      callback = jest.fn(() => {
        throw Error("OPTIONS_CALLBACK");
      });
    const options =
      mode === "timeout-getter"
        ? Object.defineProperty({}, "requestTimeout", {
            enumerable: true,
            get: callback,
          })
        : mode === "proxy"
          ? new Proxy(
              {},
              {
                get: callback,
                getOwnPropertyDescriptor: callback,
                getPrototypeOf: callback,
              },
            )
          : mode === "inherited"
            ? Object.create({ abortSignal: new AbortController().signal })
            : { extra: "foreign" };
    const request = new HttpRequest({
      protocol: "https:",
      hostname: "localhost",
      port: 443,
    });
    const task = owner.handler.handle(request, options);
    void task.catch(() => undefined);
    owner.observation.sealAndAbort();
    await expect(task).rejects.toThrow("OWNED_SDK_TRANSPORT_UNAVAILABLE");
    await owner.observation.observeOriginalSettlement();
    expect(callback).not.toHaveBeenCalled();
    expect(owner.observation.snapshot().requestsCreated).toBe(0);
  },
);
it("rejects port coercion without executing caller valueOf", async () => {
  const owner = createOwnedSdkHttpTransport("https://localhost");
  let calls = 0;
  const request = new HttpRequest({
    protocol: "https:",
    hostname: "localhost",
  });
  (request as any).port = {
    valueOf() {
      calls++;
      return 443;
    },
  };
  await expect(owner.handler.handle(request)).rejects.toThrow();
  expect(calls).toBe(0);
  owner.observation.sealAndAbort();
});
it("snapshots request authority before the stock config await so later mutation cannot select HTTP", async () => {
  const owner = createOwnedSdkHttpTransport("https://localhost");
  const request = new HttpRequest({
    protocol: "https:",
    hostname: "localhost",
  });
  const task = owner.handler.handle(request);
  void task.catch(() => undefined);
  request.protocol = "http:";
  request.hostname = "foreign.invalid";
  owner.observation.sealAndAbort();
  await expect(task).rejects.toThrow();
  await owner.observation.observeOriginalSettlement();
  expect(owner.observation.snapshot().requestsCreated).toBe(0);
});
it("retains UNKNOWN when the originally captured socket-creation call throws, never granting from handler rejection", async () => {
  const https = require("node:https");
  const originalCreate = https.Agent.prototype.createConnection;
  https.Agent.prototype.createConnection = function () {
    throw Error("MODEL_ORIGINAL_CREATION_UNCERTAIN");
  };
  let owned: ReturnType<typeof createOwnedSdkHttpTransport>;
  try {
    jest.isolateModules(() => {
      owned = require("./owned-sdk-http-transport").createOwnedSdkHttpTransport(
        "https://localhost",
      );
    });
  } finally {
    https.Agent.prototype.createConnection = originalCreate;
  }
  const task = owned!.handler.handle(
    new HttpRequest({ protocol: "https:", hostname: "localhost" }),
  );
  await expect(task).rejects.toThrow("MODEL_ORIGINAL_CREATION_UNCERTAIN");
  owned!.observation.sealAndAbort();
  let resolved = false;
  void owned!.observation.observeOriginalSettlement().then(() => {
    resolved = true;
  });
  await Promise.resolve();
  expect(owned!.observation.snapshot().state).toBe("UNKNOWN");
  expect(resolved).toBe(false);
});
it.each(["getter", "array-getter", "fragment-coercion"])(
  "rejects %s query/URI callbacks before invoking them",
  async (mode) => {
    const owner = createOwnedSdkHttpTransport("https://localhost");
    let calls = 0;
    const callback = () => {
      calls++;
      throw Error("URI_CALLBACK_EXECUTED");
    };
    const request = new HttpRequest({
      protocol: "https:",
      hostname: "localhost",
      method: "GET",
      path: "/",
    });
    if (mode === "getter")
      request.query = Object.defineProperty({}, "q", {
        enumerable: true,
        get: callback,
      });
    if (mode === "array-getter") {
      const array: any = [];
      Object.defineProperty(array, "0", { enumerable: true, get: callback });
      request.query = { q: array };
    }
    if (mode === "fragment-coercion")
      (request as any).fragment = { toString: callback };
    const task = owner.handler.handle(request);
    void task.catch(() => undefined);
    try {
      await expect(task).rejects.toThrow("OWNED_SDK_TRANSPORT_UNAVAILABLE");
      expect(calls).toBe(0);
    } finally {
      owner.observation.sealAndAbort();
    }
  },
);
it.each([
  "query-proxy",
  "inherited-query",
  "query-value",
  "method-object",
  "path-object",
])("rejects %s shapes before the config await", async (mode) => {
  const owner = createOwnedSdkHttpTransport("https://localhost"),
    signal = new AbortController();
  signal.abort();
  const request = new HttpRequest({
    protocol: "https:",
    hostname: "localhost",
    method: "GET",
    path: "/",
  });
  if (mode === "query-proxy") request.query = new Proxy({ q: "a" }, {});
  if (mode === "inherited-query") request.query = Object.create({ q: "a" });
  if (mode === "query-value") (request as any).query = { q: 37 };
  if (mode === "method-object")
    (request as any).method = {
      toString: () => {
        throw Error("METHOD_CALLBACK");
      },
    };
  if (mode === "path-object")
    (request as any).path = {
      toString: () => {
        throw Error("PATH_CALLBACK");
      },
    };
  try {
    await expect(
      owner.handler.handle(request, { abortSignal: signal.signal }),
    ).rejects.toThrow("OWNED_SDK_TRANSPORT_UNAVAILABLE");
  } finally {
    owner.observation.sealAndAbort();
  }
});
