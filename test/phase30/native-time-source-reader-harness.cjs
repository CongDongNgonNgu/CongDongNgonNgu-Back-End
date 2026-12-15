// Test-only extraction of the actual private helper: no production export or authority.
const fs = require('node:fs/promises');
const { constants, readFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const { createHash } = require('node:crypto');
const vm = require('node:vm');
const ts = require('typescript');
const sourceFile = resolve(__dirname, '../../src/attachments/video-processing/native-time-observer.ts');
function extractedSource() {
  const source = readFileSync(sourceFile, 'utf8');
  const tree = ts.createSourceFile(sourceFile, source, ts.ScriptTarget.Latest, true);
  const found = [];
  function visit(n) {
    if (ts.isFunctionDeclaration(n) && n.name?.text === 'ownedSource') found.push(n);
    ts.forEachChild(n, visit);
  }
  visit(tree);
  if (found.length !== 1) throw Error('HELPER_EXTRACTION');
  const text = found[0].getText(tree);
  return { text, sha256: createHash('sha256').update(text).digest('hex'),
    javascript: ts.transpileModule(text, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText };
}
function deferred() {
  let resolve;
  const promise = new Promise(yes => { resolve = yes; });
  return { promise, resolve };
}
async function fixture(options = {}) {
  const size = options.size ?? 2621440, maximum = options.maximum ?? size;
  const directory = await fs.mkdtemp(join(tmpdir(), 'phase30-version-reader-'));
  const file = join(directory, 'image.bin');
  const original = Buffer.alloc(size, 78);
  const expected = { bytes: size, sha256: createHash('sha256').update(original).digest('hex') };
  try { await fs.writeFile(file, original, { flag: 'wx', mode: 0o600 }); }
  catch (e) { await fs.rmdir(directory); throw e; }
  const count = { allocCalls: 0, allocBytes: 0, fromCalls: 0, fromBytes: 0, concatCalls: 0, concatBytes: 0,
    chunkCopyBytes: 0, readCalls: 0, readBytes: 0, eofReadCalls: 0, closeCalls: 0, closeObserved: false,
    liveChecks: 0, uncertaintyCalls: 0, maxReadLength: 0, lastReadLength: null, flagsObserved: null };
  const state = { stop: null }, enteredRead = deferred(), releaseRead = deferred(), enteredClose = deferred(), releaseClose = deferred();
  const privateBuffer = {
    alloc(n, ...args) { count.allocCalls++; count.allocBytes += n; return Buffer.alloc(n, ...args); },
    from(...args) { const b = Buffer.from(...args); count.fromCalls++; count.fromBytes += b.length; count.chunkCopyBytes += b.length; return b; },
    concat(...args) { const b = Buffer.concat(...args); count.concatCalls++; count.concatBytes += b.length; return b; },
  };
  const source = extractedSource();
  const context = vm.createContext({ Buffer: privateBuffer, constants, createHash,
    live() { count.liveChecks++; if (state.stop) throw Error(state.stop); },
    unavailable() { throw Error('PROCESSING_UNAVAILABLE'); },
    uncertain() { count.uncertaintyCalls++; }, error() { return Error('PROCESSING_UNAVAILABLE'); },
    openOriginalFile: async (name, flags) => {
      if (name !== file) throw Error('UNEXPECTED_FILE');
      count.flagsObserved = flags;
      const handle = await fs.open(name, flags);
      return {
        async stat() {
          const info = await handle.stat();
          if (options.mutation === 'append') await fs.appendFile(file, Buffer.from([1]));
          if (options.mutation === 'truncate') await fs.truncate(file, size - 1);
          if (options.mutation === 'corrupt') {
            const writer = await fs.open(file, 'r+');
            try { await writer.write(Buffer.from([1]), 0, 1, 0); } finally { await writer.close(); }
          }
          return info;
        },
        async read(buffer, offset, length, position) {
          count.readCalls++; count.lastReadLength = length; count.maxReadLength = Math.max(count.maxReadLength, length);
          const originalRead = handle.read(buffer, offset, Math.min(length, options.maxChunk ?? length), position);
          void originalRead.catch(() => {});
          // Hold outward settlement of the supplied reader promise, not an OS-I/O claim.
          if (options.holdReadAt === count.readCalls) { enteredRead.resolve(); await releaseRead.promise; }
          const result = await originalRead;
          count.readBytes += result.bytesRead; if (!result.bytesRead) count.eofReadCalls++;
          if (options.stopAfterRead === count.readCalls) state.stop = options.stopReason ?? 'PROCESSING_CANCELLED';
          return result;
        },
        async close() {
          count.closeCalls++; enteredClose.resolve();
          if (options.holdClose) await releaseClose.promise;
          await handle.close(); count.closeObserved = true;
          if (options.closeFailure) throw Error('SYNTHETIC_CLOSE_ACK_FAILURE');
        },
      };
    },
  });
  vm.runInContext(source.javascript + ';globalThis.helper=ownedSource;', context);
  const scratchFile = resolve(__dirname, '../../src/attachments/video-processing/owned-preflight-scratch.ts');
  const scratchJavascript = ts.transpileModule(readFileSync(scratchFile, 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const scratchExports = {};
  vm.runInNewContext(scratchJavascript, { exports: scratchExports, Buffer: privateBuffer });
  const facts = { sourceFiles: new Set(), preflightReads: scratchExports.createOwnedPreflightScratch() };
  let used = false, active;
  return { original, expected, count, facts, state, sourceSha256: source.sha256, enteredRead, releaseRead, enteredClose, releaseClose,
    run() {
      if (used) throw Error('FIXTURE_ALREADY_USED'); used = true;
      active = context.helper(facts, file, maximum, options.withoutExpected ? undefined : expected, options.retainBytes ?? true);
      return active;
    },
    async cleanup() { releaseRead.resolve(); releaseClose.resolve(); if (active) await active.catch(() => {}); if (!facts.preflightReads.close()) throw Error('PENDING_ORIGINAL_READ'); await fs.unlink(file); await fs.rmdir(directory); },
  };
}
module.exports = { fixture, extractedSource };
