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
it("exposes resource observations only through original owner/capability and receipt accessors", () => {
  const manager = create(config());
  expect(typeof manager.resourceSnapshot).toBe("function");
  expect(typeof manager.resourceObservation).toBe("function");
  expect(() => manager.resourceSnapshot({})).toThrow();
  expect(() => manager.resourceObservation({}, {})).toThrow();
});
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

/** Synthetic original I/O callbacks exercise deadline admission only; not Linux proof. */
async function completedMockWorker(
  stage: "terminal-rejection" | "large-node-reads" | "large-node-short-reads" | "large-node-truncated" | "large-node-appended" | "large-node-corrupt" | "large-node-expiry" | "large-node-abort" | "early-timer" | "slow-admission" | "on-time" | "validation" | "cleanup" | "broker-cleanup" | "whole-retention" | "zero-resources" | "batched-resources" | "source-alias" | "resource-ready" | "resource-abort" | "resource-abort-independent",
) {
  const promises = require("node:fs/promises"),
    processes = require("node:child_process"),
    mp4 = require("../video/mp4");
  const { PassThrough, Writable } = require("node:stream"),
    { EventEmitter } = require("node:events");
  const { createHash } = require("node:crypto"),
    path = require("node:path");
  const digest = (b: Buffer) => createHash("sha256").update(b).digest("hex");
  const input = bytes(),
    structure = mp4.validateMp4Structure(input, {
      filename: "source.mp4",
      mime: "video/mp4",
    });
  const originalValidate = mp4.validateMp4Structure;
  const largeNode = stage.startsWith("large-node-");
  const noDispatch = ["source-alias","large-node-truncated","large-node-appended","large-node-corrupt","large-node-expiry","large-node-abort"].includes(stage);
  const nodeBytes = largeNode ? Buffer.alloc(2621440,78) : Buffer.from("node-original"),
    entryBytes = Buffer.from("entry-original"),
    brokerBytes = Buffer.from("broker-original"),
    graphBytes = Buffer.from("graph-original");
  const c = config();
  c.nodeSha256 = digest(nodeBytes);
  c.workerSha256 = digest(entryBytes);
  c.brokerSha256 = digest(brokerBytes);
  const readiness = stage.startsWith("resource-");
  const whole = stage === "whole-retention" || readiness;
  const controller = new AbortController();
  let releaseResource!: () => void, closeOriginal!: () => void;
  c.graphSha256 = Object.fromEntries((whole ? boundary.WHOLE_VIDEO_WORKER_GRAPH : names).map((n) => [n, digest(graphBytes)]));
  const descriptors = Object.fromEntries(
    ["platform", "getuid", "getgid"].map((k) => [
      k,
      Object.getOwnPropertyDescriptor(process, k),
    ]),
  );
  let clock = 100,
    fd = 100,
    spawned = 0;
  let sourceWritten = false, sourceReadOnly = false, permitDeadline: number | undefined, nodeReadCalls=0, nodeEofReads=0, nodeMaxRead=0;
  Object.defineProperty(process, "platform", {
    value: "linux",
    configurable: true,
  });
  Object.defineProperty(process, "getuid", {
    value: () => 0,
    configurable: true,
  });
  Object.defineProperty(process, "getgid", {
    value: () => 0,
    configurable: true,
  });
  const now = jest.spyOn(performance, "now").mockImplementation(() => clock);
  const spies: jest.SpyInstance[] = [now];
  const earlyTimers=stage === "early-timer" ? jest.spyOn(global,"setTimeout") : undefined;
  if(earlyTimers) spies.push(earlyTimers);
  try {
    if (stage === "resource-abort-independent") {
      // Foreground abort must settle its own resource wait independently of
      // the session's transport-retirement callback (whose I/O remains owned).
      const { WholeVideoWorkerSession } = require("./whole-video-worker-session");
      spies.push(jest.spyOn(WholeVideoWorkerSession.prototype, "fail").mockImplementation(() => {}));
    }
    spies.push(
      jest.spyOn(promises, "open").mockImplementation(async (file: any) => {
        const sourceFile = file === path.join(c.temporaryRoot, "phase30-worker-original", "source.mp4");
        const data =
          sourceFile ? input : file === process.execPath
            ? nodeBytes
            : file === path.join(c.brokerDirectory, "phase30-worker-custodian")
              ? brokerBytes
              : file ===
                  path.join(
                    c.workerRoot,
                    whole ? "video-processing/whole-video-worker.js" : "video-processing/controlled-video-worker.js",
                  )
                ? entryBytes
                : graphBytes;
        return {
          fd: fd++,
          stat: async (options?: { bigint?: boolean }) => options?.bigint ? ({
            size: BigInt(sourceFile && sourceWritten ? input.length : 0), dev: 1n, ino: stage === "source-alias" && sourceReadOnly ? 78n : 77n, nlink: 1n,
            mode: sourceReadOnly ? 0o400n : 0o600n, isFile: () => true,
          }) : ({
            size: data.length,
            mode: 0o100555,
            isFile: () => true,
          }),
          read: async (
            b: Buffer,
            offset: number,
            length: number,
            position: number,
          ) => {
            if(file===process.execPath&&largeNode){
              if(position===data.length&&length===1)nodeEofReads++;else{nodeReadCalls++;nodeMaxRead=Math.max(nodeMaxRead,length);}
              if(stage==='large-node-expiry')clock=10001;
              if(stage==='large-node-abort')controller.abort();
              if(stage==='large-node-appended'&&position===data.length){b[offset]=1;return {bytesRead:1};}
              if(stage==='large-node-truncated'&&position>=1310720)return {bytesRead:0};
              const cap=stage==='large-node-short-reads'?32768:length;
              const count=data.copy(b,offset,position,Math.min(data.length,position+cap));
              if(stage==='large-node-corrupt'&&position===0&&count)b[offset]^=1;
              return {bytesRead:count};
            }
            return {bytesRead:data.copy(b,offset,position,Math.min(data.length,position+length))};
          },
          close: async () => {},
          writeFile: async () => { if (sourceFile) sourceWritten = true; },
          chmod: async () => { if (sourceFile) sourceReadOnly = true; },
          sync: async () => {},
        };
      }),
    );
    spies.push(
      jest
        .spyOn(promises, "realpath")
        .mockImplementation(async (value: any) => value),
    );
    spies.push(
      jest
        .spyOn(promises, "lstat")
        .mockImplementation(async () => ({
          isDirectory: () => true,
          isSymbolicLink: () => false,
        })),
    );
    spies.push(
      jest
        .spyOn(promises, "mkdtemp")
        .mockImplementation(async () =>
          path.join(c.temporaryRoot, "phase30-worker-original"),
        ),
    );
    spies.push(
      jest.spyOn(promises, "rm").mockImplementation(async () => {
        if (stage === "cleanup" || stage === "broker-cleanup") clock = 300;
      }),
    );
    spies.push(
      jest
        .spyOn(mp4, "validateMp4Structure")
        .mockImplementation((...args: any[]) => {
          const value = originalValidate(...args);
          if (stage === "validation") clock = 300;
          return value;
        }),
    );
    spies.push(
      jest.spyOn(processes, "spawn").mockImplementation(() => {
        spawned++;
        let sourceHeader: any, permitted = false, acknowledged = false;
        const child = new EventEmitter(),
          status = new PassThrough(),
          stderr = new PassThrough(),
          output = new PassThrough(),
          errors = new PassThrough(),
          thumbnail = new PassThrough(),
          requests = new Writable({ write(chunk: any, _encoding: any, done: any) {
            done();
            if (readiness) { sourceHeader = JSON.parse(chunk.toString()); acknowledge(); }
          } });
        function acknowledge() {
          if (!sourceHeader || !permitted || acknowledged) return; acknowledged = true;
          output.write(JSON.stringify({ ...sourceHeader, metadata: structure }) + "\n");
        }
        const control = new Writable({
          write(chunk: any, _encoding: any, done: any) {
            done();
            if (chunk.toString().startsWith("PERMIT")) permitDeadline=Number(chunk.toString().trim().split(" ").at(-1));
            if (chunk.toString().startsWith("PERMIT"))
              Promise.resolve().then(() => {
                if(earlyTimers) (earlyTimers.mock.calls[0][0] as ()=>void)();
                if (readiness) { permitted = true; acknowledge(); return; }
                if (stage === "batched-resources") {
                  const batch = Buffer.from(Array.from({length:20},(_,i)=>JSON.stringify({kind:"NODE_WORKER",sequence:0,nonce:"a".repeat(64),status:"WORKER_RESOURCE_SAMPLE",selfPeakBytes:(100+i)*1024,rootPeakBytes:(1024+i)*1024})+"\n").join(""));
                  expect(batch.length).toBeGreaterThan(2048); status.write(batch);
                }
                output.end(
                  JSON.stringify({
                    state: "SOURCE_VALIDATED_PENDING_NATIVE",
                    next: "SOURCE_PROBE",
                    sourceSha256: digest(input),
                    sourceBytes: input.length,
                    structure,
                  }) + "\n",
                );
                errors.end();
                thumbnail.end();
                stderr.end();
                status.write(JSON.stringify({kind:"NODE_WORKER",sequence:0,nonce:"a".repeat(64),status:"RESOURCES",selfPeakBytes:stage==="zero-resources"?0:1048576,rootPeakBytes:stage==="zero-resources"?0:32*1048576})+"\n");
                status.end(
                  JSON.stringify({
                    kind: "NODE_WORKER",
                    sequence: 0,
                    nonce: "a".repeat(64),
                    status: "WORKER_CLOSED",
                    ok: stage !== "terminal-rejection",
                    code: stage === "terminal-rejection" ? 2 : 0,
                    signal: 0,
                  }) + "\n",
                );
                control.destroy();
                child.emit("close", 0, null);
              });
          },
        });
        releaseResource = () => status.write(JSON.stringify({kind:"NODE_WORKER",sequence:0,nonce:"a".repeat(64),status:"WORKER_RESOURCE_SAMPLE",selfPeakBytes:1048576,rootPeakBytes:32*1048576})+"\n");
        closeOriginal = () => {
          output.end(); errors.end(); thumbnail.end(); stderr.end(); requests.destroy();
          status.end(JSON.stringify({kind:"NODE_WORKER",sequence:0,nonce:"a".repeat(64),status:"RESOURCES",selfPeakBytes:1048576,rootPeakBytes:32*1048576})+"\n"+
            JSON.stringify({kind:"NODE_WORKER",sequence:0,nonce:"a".repeat(64),status:"WORKER_CLOSED",ok:false,code:2,signal:0})+"\n");
          control.destroy(); child.emit("close",0,null);
        };
        Object.assign(child, {
          stdin: control,
          stdout: status,
          stderr,
          stdio: [control, status, stderr, null, null, output, errors, null, null, null, requests, thumbnail],
        });
        Promise.resolve().then(() =>
          status.write(
            JSON.stringify({
              kind: "NODE_WORKER",
              sequence: 0,
              nonce: "a".repeat(64),
              status: "CHALLENGE",
              clockUs: 1000000,
              guardUs: 16000000,
              uid: 0,
              gid: 0,
              parentPid: process.pid,
            }) + "\n",
          ),
        );
        return child;
      }),
    );
    const manager = whole ? boundary.createWholeVideoWorkerCustody(c) : create(c),
      h = manager.prepare(input, {
        ...opts(),
        signal: controller.signal,
        deadline: 10000,
        admitBroker: async () => (stage === "broker-cleanup" ? 200 : 1000),
        admitWorker: async () => {if(stage === "slow-admission") clock=150; return stage === "on-time" ? 900 : 200;},
      });
    const foreground = manager.run(h).then(
      (value: any) => ({ ok: true, value }),
      () => ({ ok: false }),
    );
    if (readiness) {
      const source = manager.sourceValidated(h); let sourceSettled = false, foregroundSettled = false, assertionError: unknown;
      void source.then(() => { sourceSettled = true; }, () => { sourceSettled = true; });
      void foreground.then(() => { foregroundSettled = true; });
      try {
        await new Promise<void>(resolve => setImmediate(resolve));
        expect(sourceSettled).toBe(false); expect(foregroundSettled).toBe(false);
        if (stage.startsWith("resource-abort")) {
          controller.abort(); await foreground;
          await new Promise<void>(resolve => setImmediate(resolve)); expect(sourceSettled).toBe(true);
          await expect(source).rejects.toThrow();
          expect(manager.hasUnsettled(h)).toBe(true); expect(promises.rm).not.toHaveBeenCalled();
        } else {
          releaseResource(); const record = await source; expect(record.sha256).toBe(digest(input));
          expect(foregroundSettled).toBe(false);
        }
      } catch (error) { assertionError = error; }
      manager.retire(h); manager.releaseCleanup(h); closeOriginal();
      await foreground; await manager.observeOriginal(h);
      if (assertionError) throw assertionError;
    }
    const result = await foreground;
    if (whole) {
      await new Promise<void>(resolve => setImmediate(resolve));
      if (!readiness) { expect(manager.hasUnsettled(h)).toBe(true); expect(promises.rm).not.toHaveBeenCalled(); }
      manager.releaseCleanup(h);
    }
    const receipt = await manager.observeOriginal(h);
    expect(manager.inspectClosure(h, receipt)).toBe(noDispatch ? "NO_BROKER_DISPATCH" : "OWNED_WORKER_REAPED");
    expect(manager.hasUnsettled(h)).toBe(false);
    if (noDispatch) expect(() => manager.scratchSnapshot(h)).toThrow();
    else expect(manager.scratchSnapshot(h)).toEqual({ sourceBytes: input.length, uniqueFiles: 1 });
    if (stage === "zero-resources" || noDispatch) expect(() => manager.resourceObservation(h, receipt)).toThrow();
    else expect(manager.resourceObservation(h, receipt)).toEqual({ selfPeakBytes: 1048576, rootPeakBytes: 32 * 1048576 });
    expect(() => manager.resourceObservation(h, { ...receipt })).toThrow();
    expect(spawned).toBe(noDispatch ? 0 : 1);
    return {...result,permitDeadline,nodeReadCalls,nodeEofReads,nodeMaxRead};
  } finally {
    for (const spy of spies.reverse()) spy.mockRestore();
    for (const [key, value] of Object.entries(descriptors)) {
      if (value) Object.defineProperty(process, key, value);
      else delete (process as any)[key];
    }
  }
}
it("accepts an on-time original completed worker with the same mock lifecycle", async () => {
  expect((await completedMockWorker("on-time")).ok).toBe(true);
});
it("retains whole-job scratch and original receipt after worker protocol failure until native owners release cleanup", async () => {
  expect((await completedMockWorker("whole-retention")).ok).toBe(false);
});
it("retires genuine worker closure with zero unavailable resource facts without approving processing or resource authority", async () => {
  expect((await completedMockWorker("zero-resources")).ok).toBe(false);
});
it("accepts a valid >2048byte batch of bounded monotone original resource samples before genuine final closure", async () => {
  expect((await completedMockWorker("batched-resources")).ok).toBe(true);
});
it("rejects a changed source reader inode before any broker dispatch instead of double-counting or trusting an alias", async () => {
  expect((await completedMockWorker("source-alias")).ok).toBe(false);
});
it.each(["resource-ready", "resource-abort", "resource-abort-independent"] as const)("joins SOURCE acknowledgment with the original delayed authenticated resource channel: %s", async stage => {
  expect((await completedMockWorker(stage)).ok).toBe(false);
});
it.each(["validation", "cleanup", "broker-cleanup"] as const)(
  "denies late %s after the original shorter admitted deadline while preserving genuine closure",
  async (stage) => {
    expect((await completedMockWorker(stage)).ok).toBe(false);
  },
);

it.each([true,false])('limits worker failure diagnostics to exact TEST metadata (enabled=%s)',async enabled=>{
 const previous={NODE_ENV:process.env.NODE_ENV,RENDER_SERVICE_ID:process.env.RENDER_SERVICE_ID,RENDER_GIT_BRANCH:process.env.RENDER_GIT_BRANCH};
 const output=jest.spyOn(console,'info').mockImplementation(()=>{});
 const io=jest.spyOn(require('node:fs/promises'),'open').mockRejectedValue(Error('private-credential-and-file-content'));
 try{
  process.env.NODE_ENV='test';process.env.RENDER_SERVICE_ID=enabled?'srv-dahnerh594qs73fp3420':'other';process.env.RENDER_GIT_BRANCH='dev';
  const manager=create(config()),h=manager.prepare(bytes(),opts());await expect(manager.run(h)).rejects.toThrow('CONTROLLED_WORKER_UNAVAILABLE');await manager.observeOriginal(h);
  if(enabled){expect(output).toHaveBeenCalledTimes(2);const records=output.mock.calls.map(call=>JSON.parse(call[0]));expect(records[0]).toMatchObject({kind:'DIAGNOSTIC_PARENT_OBSERVED_PREFLIGHT',role:'VIDEO_WORKER',outcome:'FOREGROUND_FAILURE',originalClosureObserved:false});const record=records[1];expect(record).toEqual({kind:'DIAGNOSTIC_VIDEO_WORKER_FAILURE',stage:process.platform==='linux'?'NODE_FILE':'PLATFORM',spawnAttempted:false,uncertain:false,elapsedMs:expect.any(Number),reason:'EXECUTION_ERROR',remainingOriginalBudgetMs:expect.any(Number),originalDeadlineExpired:false,cancelled:false,resourceSampleRecords:0,terminalStatus:'NOT_OBSERVED',terminalOk:null,rootCode:null,rootSignal:null});expect(JSON.stringify(record)).not.toContain('private');}else expect(output).not.toHaveBeenCalled();
  expect(manager.hasUnsettled(h)).toBe(false);
 }finally{for(const [key,value]of Object.entries(previous))if(value===undefined)delete process.env[key];else process.env[key]=value;io.mockRestore();output.mockRestore();}
});

it('worker admission waiting consumes remaining time without subtracting it twice from the permit',async()=>{const result=await completedMockWorker('slow-admission');expect(result.ok).toBe(true);expect(result.permitDeadline).toBe(1098000);});

it('an early worker timer callback cannot retire before the current absolute deadline',async()=>{expect((await completedMockWorker('early-timer')).ok).toBe(true);});

it('verifies the complete2.5MiB Node image with bounded batched reads and a separate EOF probe',async()=>{const r=await completedMockWorker('large-node-reads');expect(r.ok).toBe(true);expect(r.nodeReadCalls).toBeLessThanOrEqual(4);expect(r.nodeMaxRead).toBeLessThanOrEqual(1048576);expect(r.nodeEofReads).toBe(1);});
it('complete verification still accepts genuine partial original reads',async()=>{const r=await completedMockWorker('large-node-short-reads');expect(r.ok).toBe(true);expect(r.nodeReadCalls).toBe(80);expect(r.nodeEofReads).toBe(1);});
it.each(['large-node-truncated','large-node-appended','large-node-corrupt','large-node-expiry','large-node-abort'] as const)('rejects %s without later dispatch or fabricated closure',async mode=>{expect((await completedMockWorker(mode)).ok).toBe(false);});

it.each(['normal','logger-throws'])('observes a validated worker terminal separately from original join (%s)',async mode=>{
 const keys=['NODE_ENV','RENDER_SERVICE_ID','RENDER_GIT_BRANCH'] as const,prior=Object.fromEntries(keys.map(k=>[k,process.env[k]])),output=jest.spyOn(console,'info').mockImplementation(()=>{if(mode==='logger-throws')throw Error('credential-private-logger');});
 try{process.env.NODE_ENV='test';process.env.RENDER_SERVICE_ID='srv-dahnerh594qs73fp3420';process.env.RENDER_GIT_BRANCH='dev';const result=await completedMockWorker('on-time');expect(result.ok).toBe(true);const records=output.mock.calls.map(c=>JSON.parse(c[0])).filter(r=>r.kind==='DIAGNOSTIC_VIDEO_WORKER_TERMINAL');expect(records).toHaveLength(1);expect(records[0]).toMatchObject({role:'VIDEO_WORKER',terminalStatus:'WORKER_CLOSED',terminalOk:true,rootCode:0,rootSignal:0,originalClosureObserved:false,scope:'VALIDATED_C_TERMINAL_NOT_ORIGINAL_JOIN'});expect(Number.isFinite(records[0].remainingOriginalBudgetMs)).toBe(true);expect(JSON.stringify(records)).not.toContain('credential');
 }finally{for(const key of keys)if(prior[key]===undefined)delete process.env[key];else process.env[key]=prior[key];output.mockRestore();}
});

it('records original validated terminal rejection without treating it as deadline expiry',async()=>{
 const keys=['NODE_ENV','RENDER_SERVICE_ID','RENDER_GIT_BRANCH'] as const,prior=Object.fromEntries(keys.map(k=>[k,process.env[k]])),output=jest.spyOn(console,'info').mockImplementation(()=>{});
 try{process.env.NODE_ENV='test';process.env.RENDER_SERVICE_ID='srv-dahnerh594qs73fp3420';process.env.RENDER_GIT_BRANCH='dev';const result=await completedMockWorker('terminal-rejection');expect(result.ok).toBe(false);const records=output.mock.calls.map(c=>JSON.parse(c[0])),failures=records.filter(r=>r.kind==='DIAGNOSTIC_VIDEO_WORKER_FAILURE');expect(failures).toHaveLength(1);expect(failures[0]).toMatchObject({reason:'WORKER_TERMINAL_REJECTED',terminalStatus:'WORKER_CLOSED',terminalOk:false,rootCode:2,rootSignal:0,originalDeadlineExpired:false,cancelled:false});expect(failures[0].remainingOriginalBudgetMs).toBeGreaterThan(0);const terminal=records.filter(r=>r.kind==='DIAGNOSTIC_VIDEO_WORKER_TERMINAL');expect(terminal).toHaveLength(1);expect(terminal[0].originalClosureObserved).toBe(false);
 }finally{for(const key of keys)if(prior[key]===undefined)delete process.env[key];else process.env[key]=prior[key];output.mockRestore();}
});
