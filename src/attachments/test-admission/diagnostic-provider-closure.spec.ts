import { emitDiagnosticProviderClosed } from "./diagnostic-provider-closure";
const identity = {
  runId: "e2aac866-d9fb-4610-a574-f007e09645dd",
  sourceSha: "f".repeat(40),
  manifestSha256: "b".repeat(64),
};
const snapshot = () => ({
  state: "CLOSED",
  sdk: {
    total: 0,
    put: 0,
    head: 0,
    get: 0,
    delete: 0,
    other: 0,
    overflow: false,
    unknown: false,
  },
  operations: {
    state: "KNOWN_OPERATION_TASKS_SETTLED",
    pendingTasks: 0,
    pendingBodies: 0,
  },
  transport: {
    state: "CLOSED",
    pendingOriginalTasks: 0,
    requestsCreated: 0,
    socketsCreated: 0,
    liveRequests: 0,
    liveSockets: 0,
  },
});
const keys = ["NODE_ENV", "RENDER_SERVICE_ID", "RENDER_GIT_BRANCH", "PHASE30_TEST_RUNTIME", "PHASE30_TEST_ARTIFACT_SHA", "INVOCATION_ID", "RENDER_GIT_COMMIT"];
let saved: Record<string, string | undefined>;
beforeEach(() => {
  saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  Object.assign(process.env, {
    NODE_ENV: "test",
    RENDER_SERVICE_ID: "srv-dahnerh594qs73fp3420",
    RENDER_GIT_BRANCH: "dev",
  });
  jest.spyOn(console, "info").mockImplementation(() => {});
});
afterEach(() => {
  jest.restoreAllMocks();
  for (const k of keys)
    saved[k] === undefined
      ? delete process.env[k]
      : (process.env[k] = saved[k]);
});
it("emits exact finite provider-only identity/counters/closure whitelist", () => {
  emitDiagnosticProviderClosed(identity, snapshot());
  const f = JSON.parse(jest.mocked(console.info).mock.calls[0][0]);
  expect(f).toEqual({
    kind: "DIAGNOSTIC_PROVIDER_CLOSED",
    ...identity,
    scope: "PROVIDER_ONLY_NOT_APPLICATION_SQL_OR_REMOTE_ABSENCE",
    originalClosureInspected: true,
    state: "CLOSED",
    sdk: snapshot().sdk,
    operations: snapshot().operations,
    transport: snapshot().transport,
  });
});
it.each([
  ["NODE_ENV", "production"],
  ["NODE_ENV", "development"],
  ["RENDER_SERVICE_ID", "foreign"],
  ["RENDER_GIT_BRANCH", "main"],
])("ordinary/wrong tuple %s=%s emits nothing", (key, value) => {
  process.env[key] = value;
  emitDiagnosticProviderClosed(identity, snapshot());
  expect(console.info).not.toHaveBeenCalled();
});
it("does not require live/unexpired identity and does not carry expiry fields", () => {
  emitDiagnosticProviderClosed(identity, snapshot());
  expect(console.info).toHaveBeenCalledTimes(1);
  expect(jest.mocked(console.info).mock.calls[0][0]).not.toMatch(
    /expires|deadline|notBefore/,
  );
});
const mutations: Record<string, (s: any) => void> = {
  overflow: (s) => (s.sdk.overflow = true),
  unknown: (s) => (s.sdk.unknown = true),
  wrongTotal: (s) => (s.sdk.total = 1),
  negative: (s) => (s.sdk.put = -1),
  tooLarge: (s) => (s.sdk.total = 65537),
  fraction: (s) => (s.sdk.head = 0.5),
  nonfinite: (s) => (s.sdk.get = Infinity),
  open: (s) => (s.state = "OPEN"),
  operationsUnknown: (s) => (s.operations.state = "UNKNOWN"),
  pendingOperation: (s) => (s.operations.pendingTasks = 1),
  pendingBody: (s) => (s.operations.pendingBodies = 1),
  transportUnknown: (s) => (s.transport.state = "UNKNOWN"),
  pendingOriginal: (s) => (s.transport.pendingOriginalTasks = 1),
  request: (s) => (s.transport.liveRequests = 1),
  socket: (s) => (s.transport.liveSockets = 1),
  tooManyRequests: (s) => (s.transport.requestsCreated = 65537),
  extra: (s) => (s.secret = "credential"),
  nestedExtra: (s) => (s.sdk.objectKey = "private-key"),
};
it.each(Object.keys(mutations))(
  "omits malformed/unknown observation: %s",
  (name) => {
    const s = snapshot();
    mutations[name](s);
    expect(() => emitDiagnosticProviderClosed(identity, s)).not.toThrow();
    expect(console.info).not.toHaveBeenCalled();
  },
);
it("supports exact nonsaturated65536 boundary but omits overflow", () => {
  const s = snapshot();
  s.sdk.total = 65536;
  s.sdk.head = 65536;
  s.transport.requestsCreated = 65536;
  s.transport.socketsCreated = 65536;
  emitDiagnosticProviderClosed(identity, s);
  expect(console.info).toHaveBeenCalledTimes(1);
});
it("rejects getters/proxies without invoking hostile code", () => {
  const hook = jest.fn(() => {
    throw Error("SECRET");
  });
  const samples: any[] = [
    new Proxy(snapshot(), { get: hook, ownKeys: hook, getPrototypeOf: hook }),
    Object.defineProperty(snapshot(), "sdk", { get: hook }),
    Object.assign(snapshot(), {
      sdk: new Proxy(snapshot().sdk, {
        get: hook,
        ownKeys: hook,
        getPrototypeOf: hook,
      }),
    }),
    Object.assign(snapshot(), {
      transport: Object.defineProperty(snapshot().transport, "state", {
        get: hook,
      }),
    }),
  ];
  for (const s of samples) emitDiagnosticProviderClosed(identity, s);
  expect(hook).not.toHaveBeenCalled();
  expect(console.info).not.toHaveBeenCalled();
});
it("rejects foreign/accessor identity without logging any values", () => {
  const hook = jest.fn();
  for (const id of [
    { ...identity, runId: "foreign" },
    Object.defineProperty({ ...identity }, "sourceSha", { get: hook }),
    new Proxy(identity, { get: hook }),
  ])
    emitDiagnosticProviderClosed(id as any, snapshot());
  expect(hook).not.toHaveBeenCalled();
  expect(console.info).not.toHaveBeenCalled();
});
it("logger exceptions stay inert", () => {
  jest.mocked(console.info).mockImplementation(() => {
    throw Error("LOGGER_FAILURE");
  });
  expect(() =>
    emitDiagnosticProviderClosed(identity, snapshot()),
  ).not.toThrow();
});

it('emits VPS closure only for genuine explicit captured source/invocation without Render disguise',()=>{delete process.env.RENDER_SERVICE_ID;delete process.env.RENDER_GIT_BRANCH;delete process.env.RENDER_GIT_COMMIT;Object.assign(process.env,{PHASE30_TEST_RUNTIME:'vps',PHASE30_TEST_ARTIFACT_SHA:identity.sourceSha,INVOCATION_ID:'1'.repeat(32)});emitDiagnosticProviderClosed(identity,snapshot());expect(console.info).toHaveBeenCalledTimes(1);process.env.RENDER_SERVICE_ID='srv-dahnerh594qs73fp3420';emitDiagnosticProviderClosed(identity,snapshot());expect(console.info).toHaveBeenCalledTimes(1);});
