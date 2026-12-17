import { parseSampleTables } from "./sample-tables";
import type { Box } from "./binary";
import { AttachmentValidationError } from "../validation/validation-error";
function table(type: string, rows: number[][]): Box {
  const stride = rows[0]?.length ?? 1,
    data = Buffer.alloc(8 + rows.length * stride * 4);
  data.writeUInt32BE(rows.length, 4);
  rows.forEach((row, i) =>
    row.forEach((n, j) => data.writeUInt32BE(n, 8 + (i * stride + j) * 4)),
  );
  return { type, start: 0, end: data.length + 8, data, depth: 0 };
}
function fixture(count = 4): Box[] {
  const data = Buffer.alloc(12);
  data.writeUInt32BE(2, 4);
  data.writeUInt32BE(count, 8);
  return [
    { type: "stsz", start: 0, end: 20, data, depth: 0 },
    table("stts", [[count, 1024]]),
    table(
      "stco",
      Array.from({ length: count }, (_, i) => [100 + i * 2]),
    ),
    table("stsc", [[1, 1, 1]]),
    table(
      "stss",
      Array.from({ length: count }, (_, i) => [i + 1]),
    ),
  ];
}
const parse = (boxes: Box[], max = 4, video = true) =>
  parseSampleTables(boxes, max, 100, 100 + max * 2, video);
it.each([1, 4, 1024])(
  "bounds transient table-view allocations independently of %i rows",
  (count) => {
    const boxes = fixture(count),
      subarray = jest.spyOn(Buffer.prototype, "subarray");
    let result: ReturnType<typeof parse>;
    let views: number;
    try {
      result = parse(boxes, count);
      views = subarray.mock.calls.length;
    } finally {
      subarray.mockRestore();
    }
    expect(result!.samples).toHaveLength(count);
    expect(result!.samples[0]).toEqual({ offset: 100, size: 2 });
    expect(result!.samples[count - 1]).toEqual({
      offset: 100 + (count - 1) * 2,
      size: 2,
    });
    expect(result!.deltas).toEqual(Array<number>(count).fill(1024));
    expect(result!.duration).toBe(count * 1024);
    expect([...result!.sync]).toEqual(
      Array.from({ length: count }, (_, i) => i + 1),
    );
    expect(views!).toBeLessThanOrEqual(8);
  },
);
it("retains multiple chunk mappings, timing runs and detached returned values", () => {
  const boxes = fixture();
  boxes[2] = table("stco", [[100], [104], [106]]);
  boxes[3] = table("stsc", [
    [1, 2, 1],
    [2, 1, 1],
  ]);
  boxes[4] = table("stss", [[1], [3]]);
  const result = parse(boxes);
  expect(result).toEqual({
    samples: [
      { offset: 100, size: 2 },
      { offset: 102, size: 2 },
      { offset: 104, size: 2 },
      { offset: 106, size: 2 },
    ],
    deltas: [1024, 1024, 1024, 1024],
    duration: 4096,
    sync: new Set([1, 3]),
  });
  for (const b of boxes) b.data.fill(255);
  expect(result.samples[3]).toEqual({ offset: 106, size: 2 });
  expect([...result.sync]).toEqual([1, 3]);
});
it("retains variable sizes, legal audio timing and absence of optional sync table", () => {
  const boxes = fixture();
  boxes.pop();
  const size = Buffer.alloc(28);
  size.writeUInt32BE(4, 8);
  [1, 2, 3, 2].forEach((n, i) => size.writeUInt32BE(n, 12 + i * 4));
  boxes[0] = { ...boxes[0], data: size };
  boxes[1] = table("stts", [
    [2, 1],
    [2, 2],
  ]);
  boxes[2] = table("stco", [[100]]);
  boxes[3] = table("stsc", [[1, 4, 1]]);
  const result = parse(boxes, 4, false);
  expect(result.samples).toEqual([
    { offset: 100, size: 1 },
    { offset: 101, size: 2 },
    { offset: 103, size: 3 },
    { offset: 106, size: 2 },
  ]);
  expect(result.deltas).toEqual([1, 1, 2, 2]);
  expect(result.duration).toBe(6);
  expect([...result.sync]).toEqual([1, 2, 3, 4]);
  expect(() => parse(boxes)).toThrow(AttachmentValidationError);
});
for (const type of ["stts", "stco", "stsc", "stss"])
  it.each([
    "truncated",
    "extra",
    "zero-count",
    "over-limit",
    "version",
    "flags",
  ])("rejects " + type + " %s framing", (mode) => {
    const boxes = fixture(),
      b = boxes.find((x) => x.type === type)!;
    if (mode === "truncated") b.data = b.data.subarray(0, -1);
    if (mode === "extra") b.data = Buffer.concat([b.data, Buffer.from([0])]);
    if (mode === "zero-count") b.data.writeUInt32BE(0, 4);
    if (mode === "over-limit") b.data.writeUInt32BE(5, 4);
    if (mode === "version") b.data[0] = 1;
    if (mode === "flags") b.data[3] = 1;
    expect(() => parse(boxes)).toThrow(AttachmentValidationError);
  });
for (const [name, type, rows] of [
  [
    "late zero duration",
    "stts",
    [
      [3, 1],
      [1, 0],
    ],
  ],
  ["timing undershoot", "stts", [[3, 1]]],
  ["timing overshoot", "stts", [[5, 1]]],
  ["late outside media", "stco", [[100], [102], [104], [108]]],
  ["first mapping not one", "stsc", [[2, 1, 1]]],
  [
    "mapping duplicate",
    "stsc",
    [
      [1, 1, 1],
      [1, 1, 1],
    ],
  ],
  [
    "mapping too late",
    "stsc",
    [
      [1, 1, 1],
      [5, 1, 1],
    ],
  ],
  ["zero samples per chunk", "stsc", [[1, 0, 1]]],
  ["description mismatch", "stsc", [[1, 1, 2]]],
  ["late zero sync", "stss", [[1], [3], [0]]],
  ["late duplicate sync", "stss", [[1], [3], [3]]],
  ["late sync past count", "stss", [[1], [5]]],
] as [string, string, number[][]][])
  it("rejects " + name, () => {
    const boxes = fixture();
    boxes[boxes.findIndex((x) => x.type === type)] = table(type, rows);
    expect(() => parse(boxes)).toThrow(AttachmentValidationError);
  });
it("keeps duplicate table rejection and forbids video roll metadata", () => {
  const boxes = fixture();
  expect(() => parse([...boxes, boxes[2]])).toThrow(AttachmentValidationError);
  expect(() => parse([...boxes, table("sgpd", [[0]])])).toThrow(
    AttachmentValidationError,
  );
  expect(() => parse(fixture(), 4, false)).toThrow(AttachmentValidationError);
});
