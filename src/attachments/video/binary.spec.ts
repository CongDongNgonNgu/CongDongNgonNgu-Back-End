import { readFileSync } from "node:fs";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import * as ts from "typescript";
import { rbsp } from "./binary";
import { AttachmentValidationError, content } from "../validation/validation-error";

function invalid(bytes: number[]) {
  expect(() => rbsp(Buffer.from(bytes))).toThrow(AttachmentValidationError);
}
describe("complete RBSP emulation-prevention scan", () => {
  it.each([0, 1, 2, 3])("removes a valid escape before payload byte %i", byte => {
    expect(rbsp(Buffer.from([0x61, 0, 0, 3, byte, 0x55]))).toEqual(Buffer.from([0, 0, byte, 0x55]));
    expect(rbsp(Buffer.from([0x61, 0, 0, 3, byte]))).toEqual(Buffer.from([0, 0, byte]));
  });
  it("preserves minimum, terminal zeroes and non-escaped boundary bytes", () => {
    for (const bytes of [[0x80], [0, 0], [0, 0, 4], [0, 0, 255]])
      expect(rbsp(Buffer.from([0x61, ...bytes]))).toEqual(Buffer.from(bytes));
    expect(rbsp(Buffer.from([0x61, 0, 0, 3, 3, 0, 0, 3, 2]))).toEqual(Buffer.from([0, 0, 3, 0, 0, 2]));
  });
  it.each([[], [0x61], [0xe1, 0x80]].map(bytes => ({ bytes })))("rejects invalid minimum/header $bytes", ({ bytes }) => invalid(bytes));
  it.each([0, 1, 2])("rejects unescaped 00 00 %i even after a long valid prefix", byte => {
    invalid([0x61, 0, 0, byte]);
    invalid([0x61, ...Array<number>(4096).fill(0x55), 0, 0, byte]);
  });
  it.each([[0, 0, 3], [0, 0, 3, 4], [0, 0, 3, 255]].map(tail => ({ tail })))("rejects malformed/truncated escape $tail anywhere", ({ tail }) => {
    invalid([0x61, ...tail]);
    invalid([0x61, ...Array<number>(4096).fill(0x55), ...tail]);
  });
  it("detaches the logical output from source storage", () => {
    const source = Buffer.from([0x61, 0, 0, 3, 1, 0x55]);
    const output = rbsp(source);
    source.fill(0xff);
    expect(output).toEqual(Buffer.from([0, 0, 1, 0x55]));
    output.fill(0);
    expect(source).toEqual(Buffer.alloc(6, 0xff));
  });
  it("uses one payload-sized zeroed Buffer without a number-array copy", () => {
    // Count only this actual function's private VM Buffer calls; never patch global Buffer.
    const file = join(__dirname, "binary.ts"), source = readFileSync(file, "utf8");
    const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
    const found = ast.statements.filter((node): node is ts.FunctionDeclaration => ts.isFunctionDeclaration(node) && node.name?.text === "rbsp");
    expect(found).toHaveLength(1);
    const javascript = ts.transpileModule(found[0].getText(ast).replace(/^export /, ""), {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
    }).outputText;
    const count = { allocCalls: 0, allocBytes: 0, fromArrayCalls: 0, fromBytes: 0 };
    const privateBuffer = {
      alloc(size: number) { count.allocCalls++; count.allocBytes += size; return Buffer.alloc(size); },
      from(value: number[]) { if (Array.isArray(value)) count.fromArrayCalls++; const bytes = Buffer.from(value); count.fromBytes += bytes.length; return bytes; },
    };
    const actual = runInNewContext(javascript + ";rbsp", { Buffer: privateBuffer, content }) as typeof rbsp;
    const nal = Buffer.alloc(1048577, 0x55); nal[0] = 0x61;
    expect(actual(nal)).toEqual(nal.subarray(1));
    expect(count.fromArrayCalls).toBe(0);
    expect(count.allocCalls).toBe(1);
    expect(count.allocBytes + count.fromBytes).toBeLessThanOrEqual(nal.length - 1);
  });
});
