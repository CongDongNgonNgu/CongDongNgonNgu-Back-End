import { resolve } from "node:path";
import * as boundary from "./controlled-video-worker-custody";
import { syntheticMp4 } from "../video/synthetic-fixtures";
const names = [
  "video/mp4.js",
  "video/binary.js",
  "video/avc.js",
  "video/aac.js",
  "video/sample-tables.js",
  "video/metadata.js",
  "validation/metadata.js",
  "validation/validation-error.js",
];
const config = () => ({
  workerRoot: resolve("/owned/attachments"),
  brokerDirectory: resolve("/owned/brokers"),
  temporaryRoot: resolve("/owned/temp"),
  nodeSha256: "a".repeat(64),
  workerSha256: "b".repeat(64),
  brokerSha256: "c".repeat(64),
  graphSha256: Object.fromEntries(names.map((n) => [n, "d".repeat(64)])),
});
const create = (value: any): any =>
  (boundary as any).createControlledVideoWorkerCustody(value);
const bytes = () => Buffer.from(syntheticMp4.videoOnly.base64, "base64");
const opts = () => ({
  owner: {},
  signal: new AbortController().signal,
  deadline: performance.now() + 1000,
  admitBroker: jest.fn(async () => performance.now() + 500),
  admitWorker: jest.fn(async () => performance.now() + 500),
});
it("exports a closed original worker custody primitive", () =>
  expect(typeof (boundary as any).createControlledVideoWorkerCustody).toBe(
    "function",
  ));
it("retires an unrun original prepared worker without I/O or invoking gates", async () => {
  const manager = create(config()),
    o = opts(),
    h = manager.prepare(bytes(), o);
  manager.retire(h);
  const receipt = await manager.observeOriginal(h);
  expect(manager.inspectClosure(h, receipt)).toBe("NO_BROKER_DISPATCH");
  expect(manager.hasUnsettled(h)).toBe(false);
  expect(o.admitBroker).not.toHaveBeenCalled();
  expect(o.admitWorker).not.toHaveBeenCalled();
  await expect(manager.run(h)).rejects.toThrow();
});
it("reserves one outstanding preparation synchronously and rejects copies/foreign owners", async () => {
  const a = create(config()),
    b = create(config()),
    h = a.prepare(bytes(), opts());
  expect(() => a.prepare(bytes(), opts())).toThrow();
  expect(() => a.retire({ ...h })).toThrow();
  expect(() => b.retire(h)).toThrow();
  await expect(a.run({ ...h })).rejects.toThrow();
  a.retire(h);
  const r = await a.observeOriginal(h);
  expect(() => b.inspectClosure(h, r)).toThrow();
  expect(() => a.inspectClosure(h, { ...r })).toThrow();
  const next = a.prepare(bytes(), opts());
  a.retire(next);
});
it.each(["nodePath", "workerPath", "extraGraph"])(
  "rejects caller-selectable %s before I/O",
  (name) => {
    const c: any = config();
    if (name === "extraGraph") c.graphSha256["other.js"] = "a".repeat(64);
    else c[name] = "/tmp/other";
    expect(() => create(c)).toThrow();
  },
);
it.each(["owner", "admitBroker", "admitWorker", "deadline"])(
  "rejects preparation getter %s without observing it",
  (key) => {
    const manager = create(config()),
      o: any = opts();
    let reads = 0;
    Object.defineProperty(o, key, {
      enumerable: true,
      get() {
        reads++;
        return key === "owner" ? {} : () => {};
      },
    });
    expect(() => manager.prepare(bytes(), o)).toThrow();
    expect(reads).toBe(0);
    const h = manager.prepare(bytes(), opts());
    manager.retire(h);
  },
);
it.each([NaN, Infinity, 0, "100"])(
  "rejects invalid immutable deadline %s",
  (deadline) => {
    const manager = create(config());
    expect(() => manager.prepare(bytes(), { ...opts(), deadline })).toThrow();
  },
);
it("rejects empty or oversized input and aborted preparation without retaining a hidden guard", () => {
  const manager = create(config());
  for (const input of [Buffer.alloc(0), Buffer.alloc(3145729)])
    expect(() => manager.prepare(input, opts())).toThrow();
  const controller = new AbortController();
  controller.abort();
  expect(() =>
    manager.prepare(bytes(), { ...opts(), signal: controller.signal }),
  ).toThrow();
  const h = manager.prepare(bytes(), opts());
  manager.retire(h);
});
it("captures original input and callbacks without freezing caller objects", async () => {
  const manager = create(config()),
    input = bytes(),
    o = opts(),
    h = manager.prepare(input, o);
  input.fill(0);
  o.admitBroker = jest.fn(async () => {
    throw Error("replaced");
  });
  manager.retire(h);
  await manager.observeOriginal(h);
  expect(Object.isFrozen(o)).toBe(false);
  expect(Object.isFrozen(h)).toBe(true);
});

it("closes a prepared never-dispatched original when cancelled before run without stranding the guard", async () => {
  const manager = create(config()),
    controller = new AbortController();
  const h = manager.prepare(bytes(), { ...opts(), signal: controller.signal });
  controller.abort();
  await expect(manager.run(h)).rejects.toThrow();
  expect(manager.hasUnsettled(h)).toBe(false);
  const receipt = await manager.observeOriginal(h);
  expect(manager.inspectClosure(h, receipt)).toBe("NO_BROKER_DISPATCH");
  const next = manager.prepare(bytes(), opts());
  manager.retire(next);
});
