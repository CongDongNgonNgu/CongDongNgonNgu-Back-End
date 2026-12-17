import { createHash } from "node:crypto";
import {
  parseProcessorResourceDescriptor,
  RESOURCE_BROKERS,
  RESOURCE_GRAPH,
  RESOURCE_DISTRIBUTIONS,
  RESOURCE_IMAGE,
} from "./processor-resource-descriptor";
const pin = { bytes: 37, sha256: "a".repeat(64) },
  sourceSha = "b".repeat(40);
function descriptor() {
  return {
    format: 1,
    sourceSha,
    node: pin,
    image: {
      entry: RESOURCE_IMAGE,
      sharpVersion: "0.35.5",
      lockSha256: "c".repeat(64),
      file: pin,
    },
    graph: Object.fromEntries(RESOURCE_GRAPH.map((name) => [name, pin])),
    workerBroker: pin,
    nativeBrokers: Object.fromEntries(
      Object.keys(RESOURCE_BROKERS).map((name) => [name, pin]),
    ),
    distributions: RESOURCE_DISTRIBUTIONS,
  };
}
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
it("captures exact closed fixed graph/native roles and source without treating digest as approval", () => {
  const bytes = Buffer.from(JSON.stringify(descriptor()));
  const value = parseProcessorResourceDescriptor(bytes, sha(bytes), sourceSha);
  expect(Object.isFrozen(value.graph)).toBe(true);
  expect(Object.keys(value.nativeBrokers)).toHaveLength(11);
  expect(() =>
    parseProcessorResourceDescriptor(bytes, "d".repeat(64), sourceSha),
  ).toThrow();
  expect(() =>
    parseProcessorResourceDescriptor(bytes, sha(bytes), "e".repeat(40)),
  ).toThrow();
});
it.each([
  "extra",
  "missing-role",
  "wrong-image",
  "wrong-distribution",
  "node-cap",
])("rejects %s from even an integrity-matching descriptor", (mode) => {
  const root: any = descriptor();
  if (mode === "extra") root.path = "/arbitrary";
  if (mode === "missing-role") delete root.nativeBrokers.timeBrokerSha256;
  if (mode === "wrong-image") root.image.entry = "/foreign.js";
  if (mode === "wrong-distribution")
    root.distributions = { ...root.distributions, time: "d".repeat(64) };
  if (mode === "node-cap") root.node = { ...pin, bytes: 128 * 1024 * 1024 + 1 };
  const bytes = Buffer.from(JSON.stringify(root));
  expect(() =>
    parseProcessorResourceDescriptor(bytes, sha(bytes), sourceSha),
  ).toThrow();
});
it("rejects own Buffer overrides and nonstring expected pins without executing callbacks", () => {
  const bytes = Buffer.from(JSON.stringify(descriptor())),
    expected = sha(bytes);
  let calls = 0;
  Object.defineProperty(bytes, "length", {
    get() {
      calls++;
      throw Error("BUFFER_CALLBACK");
    },
  });
  expect(() =>
    parseProcessorResourceDescriptor(bytes, expected, sourceSha),
  ).toThrow();
  expect(calls).toBe(0);
  const coercion = {
    toString() {
      calls++;
      return expected;
    },
  };
  expect(() =>
    parseProcessorResourceDescriptor(
      Buffer.from("{}"),
      coercion as any,
      sourceSha,
    ),
  ).toThrow();
  expect(calls).toBe(0);
});
