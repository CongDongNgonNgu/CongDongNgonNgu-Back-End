import { readFileSync } from "node:fs";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import * as ts from "typescript";
import { Bits, rbsp } from "./binary";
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
    let allocation: Buffer = Buffer.alloc(0);
    const privateBuffer = {
      alloc(size: number) { count.allocCalls++; count.allocBytes += size; allocation = Buffer.alloc(size); return allocation; },
      from(value: number[]) { if (Array.isArray(value)) count.fromArrayCalls++; const bytes = Buffer.from(value); count.fromBytes += bytes.length; return bytes; },
    };
    const actual = runInNewContext(javascript + ";rbsp", { Buffer: privateBuffer, content }) as typeof rbsp;
    const nal = Buffer.alloc(1048577, 0x55); nal[0] = 0x61;
    expect(actual(nal)).toEqual(nal.subarray(1));
    expect(count.fromArrayCalls).toBe(0);
    expect(count.allocCalls).toBe(1);
    expect(count.allocBytes + count.fromBytes).toBeLessThanOrEqual(nal.length - 1);
    const dense = Buffer.alloc(65537); dense[0] = 0x61;
    for (let p = 1; p < dense.length; p += 4) { dense[p] = 0; dense[p + 1] = 0; dense[p + 2] = 3; dense[p + 3] = 1; }
    for (const input of [dense, Buffer.concat([nal.subarray(0, 65537), dense.subarray(1)])]) {
      count.allocCalls = 0; count.allocBytes = 0;
      const expected = referenceRbsp(input), output = actual(input);
      expect(output).toEqual(expected);
      expect(count.allocCalls).toBe(1);
      expect(count.allocBytes).toBe(input.length - 1);
      expect(count.fromArrayCalls + count.fromBytes).toBe(0);
      expect(allocation.subarray(output.length).every(byte => byte === 0)).toBe(true);
      input.fill(255); expect(output).toEqual(expected);
    }

  });
});

// Frozen pre-experiment grammar oracle: independent of the bulk scanner.
function referenceRbsp(nal: Buffer): Buffer {
  content(nal.length >= 2 && !(nal[0] & 0x80));
  const out = Buffer.alloc(nal.length - 1); let zeroes = 0, size = 0;
  for (let p = 1; p < nal.length; p++) {
    const byte = nal[p];
    if (zeroes >= 2) {
      if (byte === 3) { content(p + 1 < nal.length && nal[p + 1] <= 3); zeroes = 0; continue; }
      content(byte > 2);
    }
    out[size++] = byte; zeroes = byte === 0 ? zeroes + 1 : 0;
  }
  return out.subarray(0, size);
}

describe('bounded RBSP header output with complete grammar validation', () => {
  // The cast keeps these regressions executable against the original one-argument API.
  const prefixRbsp = rbsp as (nal: Buffer, maximumOutputBytes: number) => Buffer;
  const densePayload = () => Buffer.from(Array.from({ length: 4096 }, () => [0, 0, 3, 1]).flat());

  it.each([0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])('rejects an invalid output bound %s', limit => {
    expect(() => prefixRbsp(Buffer.from([0x61, 0x80]), limit)).toThrow(AttachmentValidationError);
  });

  it('matches prefixes of the frozen decoder across short boundary-byte payloads', () => {
    const alphabet = [0, 1, 2, 3, 4, 255];
    for (let length = 1; length <= 5; length++) {
      for (let code = 0; code < alphabet.length ** length; code++) {
        const nal = Buffer.alloc(length + 1); nal[0] = 0x61; let value = code;
        for (let p = 1; p < nal.length; p++) { nal[p] = alphabet[value % alphabet.length]; value = Math.floor(value / alphabet.length); }
        let expected: Buffer;
        try { expected = referenceRbsp(nal); } catch (error) {
          if (!(error instanceof AttachmentValidationError)) throw error;
          for (const limit of [1, 2, 6]) expect(() => prefixRbsp(nal, limit)).toThrow(AttachmentValidationError);
          continue;
        }
        for (const limit of [1, 2, 6]) expect(prefixRbsp(nal, limit)).toEqual(expected.subarray(0, limit));
      }
    }
  });

  it('returns detached six-byte prefixes for sparse, dense and late-dense payloads', () => {
    const sparse = Buffer.alloc(65536, 0x55), dense = densePayload();
    for (const payload of [sparse, dense, Buffer.concat([sparse, dense])]) {
      const nal = Buffer.concat([Buffer.from([0x61]), payload]);
      const expected = referenceRbsp(nal).subarray(0, 6), output = prefixRbsp(nal, 6);
      expect(output.length).toBe(expected.length);
      expect(output).toEqual(expected);
      nal.fill(255); expect(output).toEqual(expected);
      output.fill(0); expect(nal.every(byte => byte === 255)).toBe(true);
    }
  });

  it('rejects malformed escapes and unescaped triples after the retained prefix in every scanner path', () => {
    const sparse = Buffer.alloc(65536, 0x55), dense = densePayload();
    for (const payload of [sparse, dense, Buffer.concat([sparse, dense])]) {
      for (const tail of [[0, 0, 0], [0, 0, 1], [0, 0, 2], [0, 0, 3], [0, 0, 3, 4], [0, 0, 3, 255]]) {
        const nal = Buffer.concat([Buffer.from([0x61]), payload, Buffer.from(tail)]);
        expect(() => referenceRbsp(nal)).toThrow(AttachmentValidationError);
        expect(() => prefixRbsp(nal, 6)).toThrow(AttachmentValidationError);
      }
    }
  });

  it('allocates at most six private output bytes even when the validated tail is large or dense', () => {
    const file = join(__dirname, 'binary.ts'), source = readFileSync(file, 'utf8');
    const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
    const found = ast.statements.filter((node): node is ts.FunctionDeclaration => ts.isFunctionDeclaration(node) && node.name?.text === 'rbsp');
    expect(found).toHaveLength(1);
    const javascript = ts.transpileModule(found[0].getText(ast).replace(/^export /, ''), {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
    }).outputText;
    let allocated = 0;
    const privateBuffer = {
      alloc(size: number) { allocated += size; return Buffer.alloc(size); },
      allocUnsafe(size: number) { allocated += size; return Buffer.allocUnsafe(size); },
      from(value: number[] | Buffer) { const result = Buffer.from(value); allocated += result.length; return result; },
    };
    const actual = runInNewContext(javascript + ';rbsp', { Buffer: privateBuffer, content }) as typeof prefixRbsp;
    const sparse = Buffer.alloc(1048576, 0x55), dense = densePayload();
    for (const payload of [Buffer.from([0x80]), sparse, dense, Buffer.concat([sparse, dense])]) {
      const nal = Buffer.concat([Buffer.from([0x61]), payload]); allocated = 0;
      const output = actual(nal, 6);
      expect(allocated).toBeLessThanOrEqual(Math.min(6, payload.length));
      expect(output).toEqual(referenceRbsp(nal).subarray(0, 6));
    }
  });

  it('retains all 47 bits of the maximum accepted VCL header in six bytes', () => {
    const ue = (value: number) => { const bits = (value + 1).toString(2); return '0'.repeat(bits.length - 1) + bits; };
    const header = ue(3599) + ue(7) + ue(255);
    expect(header).toHaveLength(47);
    const raw = Buffer.from((header + '1').match(/.{8}/g)!.map(bits => parseInt(bits, 2)));
    const escaped: number[] = []; let zeroes = 0;
    for (const byte of raw) { if (zeroes >= 2 && byte <= 3) { escaped.push(3); zeroes = 0; } escaped.push(byte); zeroes = byte === 0 ? zeroes + 1 : 0; }
    const nal = Buffer.concat([Buffer.from([0x61, ...escaped]), Buffer.alloc(4096, 0x55)]);
    const output = prefixRbsp(nal, 6);
    expect(output).toHaveLength(6);
    const bits = new Bits(output);
    expect([bits.ue(3599), bits.ue(9), bits.ue(255)]).toEqual([3599, 7, 255]);
    expect(bits.remaining).toBe(1);
  });
});
function compareRbsp(nal: Buffer): void {
  const outcome = (fn: typeof rbsp) => { try { return fn(nal); } catch (error) {
    if (!(error instanceof AttachmentValidationError)) throw error;
    return null;
  } };
  const expected = outcome(referenceRbsp), actual = outcome(rbsp);
  if (expected === null ? actual !== null : actual === null || !actual.equals(expected))
    throw Error('RBSP differential mismatch: ' + nal.subarray(0, 32).toString('hex'));
}
describe('RBSP bulk-scan equivalence and bounded copying', () => {
  it('matches the frozen grammar for every short payload over boundary byte classes', () => {
    const alphabet = [0, 1, 2, 3, 4, 255];
    for (let length = 0; length <= 6; length++) {
      const nal = Buffer.alloc(length + 1); nal[0] = 0x61;
      for (let code = 0; code < alphabet.length ** length; code++) {
        let value = code;
        for (let p = 1; p < nal.length; p++) { nal[p] = alphabet[value % alphabet.length]; value = Math.floor(value / alphabet.length); }
        compareRbsp(nal);
      }
    }
  });
  it('matches long dense escapes, zero-pair runs, malformed tails and deterministic data', () => {
    const dense = Buffer.alloc(1048577); dense[0] = 0x61;
    for (let p = 1; p < dense.length; p += 4) { dense[p] = 0; dense[p + 1] = 0; dense[p + 2] = 3; dense[p + 3] = 1; }
    compareRbsp(dense);
    for (const tail of [[0], [0, 0], [0, 0, 0], [0, 0, 1], [0, 0, 2], [0, 0, 3], [0, 0, 3, 4], [0, 0, 3, 255], [0, 0, 3, 0, 0], [0, 0, 3, 0, 0, 1]]) {
      compareRbsp(Buffer.concat([dense, Buffer.from(tail)]));
      compareRbsp(Buffer.concat([Buffer.alloc(65537, 0x55), Buffer.from(tail)]));
    }
    let seed = 0x12345678;
    for (let n = 0; n < 1024; n++) {
      const nal = Buffer.alloc(257); nal[0] = n % 2 ? 0x61 : 0xe1;
      for (let p = 1; p < nal.length; p++) { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; nal[p] = seed >>> 24; }
      compareRbsp(nal);
    }
  });
  it('bulk-copies a sparse payload without overlapping or repeated source runs', () => {
    const nal = Buffer.alloc(1048577, 0x55); nal[0] = 0x61;
    const original = nal.copy.bind(nal), ranges: { start: number; end: number }[] = [];
    nal.copy = (target, targetStart = 0, sourceStart = 0, sourceEnd = nal.length) => {
      ranges.push({ start: sourceStart, end: sourceEnd });
      return original(target, targetStart, sourceStart, sourceEnd);
    };
    expect(rbsp(nal)).toEqual(nal.subarray(1));
    // A long sparse payload must use native bulk transfer, with each byte copied once.
    expect(ranges).toEqual([{ start: 1, end: nal.length }]);
  });
});

it('bounds native-search work on dense and late-dense input before scalar completion', () => {
  for (const prefix of [0, 1048576]) {
    const nal = Buffer.alloc(prefix + 1048577, 0x55); nal[0] = 0x61;
    for (let p = prefix + 1; p + 3 < nal.length; p += 4) { nal[p] = 0; nal[p + 1] = 0; nal[p + 2] = 3; nal[p + 3] = 1; }
    const find = nal.indexOf.bind(nal), copy = nal.copy.bind(nal); let searches = 0, copied = 0;
    nal.indexOf = ((value: number, offset?: number) => { searches++; return find(value, offset); }) as typeof nal.indexOf;
    nal.copy = (target, targetStart = 0, sourceStart = 0, sourceEnd = nal.length) => { copied += sourceEnd - sourceStart; return copy(target, targetStart, sourceStart, sourceEnd); };
    expect(rbsp(nal)).toEqual(referenceRbsp(nal));
    // Native work must stay finite after entering dense data; repeated restarts
    // or continuing native search for every dense escape violate this budget.
    expect(searches).toBeLessThanOrEqual(64);
    expect(copied).toBeLessThanOrEqual(nal.length - 1);
  }
});
it('matches the oracle across crossover densities and repeated sparse/dense transitions', () => {
  for (const gap of [7, 8, 9, 15, 16, 17, 23, 24, 31, 32, 33]) {
    const singleton = Buffer.alloc(65537, 0x55); singleton[0] = 0x61;
    for (let p = 1; p < singleton.length; p += gap) singleton[p] = 0;
    compareRbsp(singleton);
    const dense = Buffer.alloc(65536); for (let p = 0; p < dense.length; p += 4) { dense[p] = 0; dense[p + 1] = 0; dense[p + 2] = 3; dense[p + 3] = 1; }
    const sparse = singleton.subarray(1), header = Buffer.from([0x61]);
    for (const parts of [[sparse, dense], [dense, sparse], [sparse, dense, sparse, dense], [sparse, sparse, dense]]) {
      const nal = Buffer.concat([header, ...parts.flatMap(part => [part, Buffer.from([0x55])])]); compareRbsp(nal);
      compareRbsp(Buffer.concat([nal, Buffer.from([0, 0, 3, 4])]));
      const expected = referenceRbsp(nal), output = rbsp(nal); nal.fill(255); expect(output).toEqual(expected);
    }
  }
});
