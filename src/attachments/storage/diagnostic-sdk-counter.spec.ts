import {
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
} from "@aws-sdk/client-s3";
import { createDiagnosticSdkCounter } from "./diagnostic-sdk-counter";
it("counts every original send monotonically even if it fully settles between snapshots", () => {
  const c = createDiagnosticSdkCounter(),
    before = c.snapshot();
  c.record(new PutObjectCommand({ Bucket: "private", Key: "secret" }));
  c.record(new HeadObjectCommand({ Bucket: "private", Key: "secret" }));
  c.record(new GetObjectCommand({ Bucket: "private", Key: "secret" }));
  expect(c.snapshot()).toEqual({
    total: 3,
    put: 1,
    head: 1,
    get: 1,
    delete: 0,
    other: 0,
    overflow: false,
    unknown: false,
  });
  expect(before.total).toBe(0);
  expect(Object.isFrozen(before)).toBe(true);
  expect(JSON.stringify(c.snapshot())).not.toMatch(/private|secret/);
});
it("bounds counters and retains overflow rather than wrapping to a zero delta", () => {
  const c = createDiagnosticSdkCounter(),
    command = new HeadObjectCommand({ Bucket: "fixture", Key: "fixture" });
  for (let n = 0; n < 65537; n++) c.record(command);
  expect(c.snapshot()).toMatchObject({
    total: 65536,
    head: 65536,
    overflow: true,
  });
});
it("does not execute proxy or accessor command inspection and marks unknown", () => {
  const c = createDiagnosticSdkCounter();
  let calls = 0;
  c.record(
    new Proxy(
      {},
      {
        getPrototypeOf() {
          calls++;
          throw Error("SECRET");
        },
      },
    ),
  );
  c.record({
    get constructor() {
      calls++;
      throw Error("SECRET");
    },
  });
  expect(calls).toBe(0);
  expect(c.snapshot()).toMatchObject({ total: 2, other: 2, unknown: true });
});
