import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { EventEmitter } from "node:events";
import { PassThrough, Writable } from "node:stream";
import { syntheticMp4 } from "../video/synthetic-fixtures";
import { validateMp4Structure } from "../video/mp4";
import * as version from "./native-time-observer";
import * as source from "./native-source-observer";
const originalTurn = setImmediate;
const digest = (b: Buffer) => createHash("sha256").update(b).digest("hex");
type Scenario =
  | "missing-scratch"
  | "bad-scratch-output"
  | "bad-scratch-metric"
  | "foreign-scratch"
  | "bad-scratch"
  | "duplicate-scratch"
  | "positive"
  | "expanded-command"
  | "expired-before-command"
  | "late-validation"
  | "late-close"
  | "pending-gate"
  | "missing-resources"
  | "duplicate-resources"
  | "foreign-resources"
  | "zero-resources"
  | "cpu-negative"
  | "cpu-overflow"
  | "cpu-missing"
  | "cpu-logger-throws"
  | "cpu-log-disabled";
/** Mock callbacks exercise the REAL exported observer APIs; no kernel/OS proof. */
async function fixture(sourceMode: boolean, scenario: Scenario) {
  jest.useFakeTimers();
  let clock = 100,
    permits = 0,
    actualClose = false,
    releaseGate!: (n: number) => void,
    releaseClose!: () => void;
  const identity = require("./native-identity"),
    distribution = require("./native-distribution"),
    time = require("./native-time"),
    probe = require("./probe"),
    files = require("node:fs/promises"),
    children = require("node:child_process");
  const sourceBytes = Buffer.from(syntheticMp4.videoOnly.base64, "base64"),
    structure = validateMp4Structure(sourceBytes, {
      filename: "source.mp4",
      mime: "video/mp4",
    }),
    image = Buffer.from("original-reviewed-native"),
    timeImage = Buffer.from("original-reviewed-time"),
    broker = Buffer.alloc(64);
  Buffer.from("7f454c460201", "hex").copy(broker);
  broker.writeUInt16LE(3, 16);
  broker.writeUInt16LE(62, 18);
  const restores: (() => void)[] = [],
    diagnostics: any[] = [],
    mock = (o: any, k: string, fn: any) => {
      const s = jest.spyOn(o, k).mockImplementation(fn);
      restores.push(() => s.mockRestore());
      return s;
    };
  for(const key of ["NODE_ENV","RENDER_SERVICE_ID","RENDER_GIT_BRANCH"]){const prior=process.env[key];restores.push(()=>{if(prior===undefined)delete process.env[key];else process.env[key]=prior;});}
  process.env.NODE_ENV="test";process.env.RENDER_SERVICE_ID=scenario==="cpu-log-disabled"?"other":"srv-dahnerh594qs73fp3420";process.env.RENDER_GIT_BRANCH="dev";
  mock(console,"info",(line:string)=>{const value=JSON.parse(line);diagnostics.push(value);if(scenario==="cpu-logger-throws"&&value.kind==="DIAGNOSTIC_NATIVE_ROOT_CPU")throw Error("LOGGER_FAILURE");});
  const replace = (o: any, k: string, value: any) => {
    const d = Object.getOwnPropertyDescriptor(o, k)!;
    Object.defineProperty(o, k, { ...d, value });
    restores.push(() => Object.defineProperty(o, k, d));
  };
  const replaceProcess = (k: string, value: any) => {
    const d = Object.getOwnPropertyDescriptor(process, k);
    Object.defineProperty(process, k, { configurable: true, value });
    restores.push(() => {
      if (d) Object.defineProperty(process, k, d);
      else delete (process as any)[k];
    });
  };
  replaceProcess("platform", "linux");
  replaceProcess("getuid", () => 0);
  replaceProcess("getgid", () => 0);
  mock(performance, "now", () => clock);
  replace(identity, "MINIMAL_NATIVE", {
    ffprobe: { bytes: image.length, sha256: digest(image) },
  });
  replace(distribution, "MINIMAL_NATIVE_DISTRIBUTION", []);
  replace(time, "NATIVE_TIME", {
    bytes: timeImage.length,
    sha256: digest(timeImage),
  });
  replace(time, "NATIVE_TIME_DISTRIBUTION", []);
  for (const [o, k] of [
    [identity, "assertMinimalNativeHost"],
    [identity, "assertMinimalNativeManifest"],
    [identity, "assertMinimalNativeVersion"],
    [time, "assertNativeTimeHost"],
    [time, "assertNativeTimeManifest"],
  ] as const)
    mock(o, k, () => {});
  mock(identity, "assertMinimalNativeVersion", () => {
    if (!sourceMode && scenario === "late-validation") clock = 500;
  });
  mock(probe, "inspectProbe", () => {
    if (scenario === "late-validation") clock = 500;
    return structure;
  });
  const pending = new Promise<number>((r) => {
      releaseGate = r;
    }),
    closing = new Promise<void>((r) => {
      releaseClose = r;
    });
  mock(files, "open", async (file: string) => {
    const name = file.replace(/\\/g, "/"),
      bytes = name.endsWith("manifest.json")
        ? Buffer.from("{}")
        : name.endsWith("/ffprobe")
          ? image
          : name.endsWith("/time")
            ? timeImage
            : broker;
    let offset = 0;
    return {
      fd: 80,
      stat: async () => ({
        size: bytes.length,
        isFile: () => true,
        mode: 0o100555,
      }),
      read: async (b: Buffer, o: number, n: number, p: number | null) => {
        const at = p === null ? offset : p,
          count = bytes.copy(b, o, at, Math.min(bytes.length, at + n));
        if (p === null) offset += count;
        return { bytesRead: count };
      },
      close: async () => {
        if (name.endsWith("-broker") && scenario === "late-close")
          await closing;
      },
    };
  });
  const kind = sourceMode ? "SOURCE_PROBE" : "FFPROBE_VERSION";
  mock(children, "spawn", () => {
    const child = new EventEmitter();
    let ports: any[],
      finished = false;
    const finish = (started: boolean) => {
      if (finished) return;
      finished = true;
      actualClose = true;
      if (started)
        status.write(
          JSON.stringify({
            kind,
            sequence: 0,
            nonce: "a".repeat(64),
            status: "STARTED",
          }) + "\n",
        );
      ports[5].end(
        started ? (sourceMode ? "{}" : "ffprobe version pinned") : "",
      );
      ports[6].end();
      if (sourceMode) ports[12].end(started ? "PHASE30_RSS_KIB=2048\n" : "");
      errors.end();
      if(started && scenario!=="missing-resources"){
        const resourceFrame={kind,sequence:0,nonce:scenario==="foreign-resources"?"b".repeat(64):"a".repeat(64),status:"RESOURCES",selfPeakBytes:scenario==="zero-resources"?0:1024,rootPeakBytes:2048,rootUserCpuMicros:1200,rootSystemCpuMicros:300};
        if(scenario==="cpu-negative")resourceFrame.rootUserCpuMicros=-1;
        if(scenario==="cpu-overflow")resourceFrame.rootSystemCpuMicros=Number.MAX_SAFE_INTEGER;
        if(scenario==="cpu-missing")delete (resourceFrame as any).rootUserCpuMicros;
        status.write(JSON.stringify(resourceFrame)+"\n");
        if(scenario==="duplicate-resources")status.write(JSON.stringify(resourceFrame)+"\n");
      }
      status.end(
        JSON.stringify(
          started
            ? {
                kind,
                sequence: 0,
                nonce: "a".repeat(64),
                status: "COMMAND_CLOSED",
                commandOk: true,
                rootCode: 0,
                rootSignal: 0,
                rootResult: "EXITED",
                stdoutEof: true,
                stderrEof: true,
                records: 1,
              }
            : {
                kind,
                sequence: 0,
                nonce: "a".repeat(64),
                status: "NO_COMMAND_FORK",
                forked: false,
              },
        ) + "\n",
      );
      control.destroy();
      Promise.resolve().then(() => child.emit("close", 0, null));
    };
    const status = new PassThrough(),
      errors = new PassThrough(),
      control = new Writable({
        write(chunk, _e, done) {
          done();
          if (chunk.toString().startsWith("PERMIT")) {
            permits++;
            Promise.resolve().then(() => finish(true));
          }
        },
        final(done) {
          done();
          Promise.resolve().then(() => finish(false));
        },
      });
    ports = Array.from(
      { length: sourceMode ? 13 : 8 },
      () => new PassThrough(),
    );
    ports[0] = control;
    ports[1] = status;
    ports[2] = errors;
    ports[sourceMode ? 10 : 3] = new Writable({
      write(_c, _e, done) {
        done();
      },
    });
    Object.assign(child, { stdio: ports, stdout: status, stderr: errors });
    Promise.resolve().then(() => {
      if (scenario === "expired-before-command") clock = 400;
      ports[4].end(image);
      if (sourceMode) {
        ports[9].end(timeImage);
        ports[11].end(sourceBytes);
      }
      status.write(
        JSON.stringify({
          kind,
          sequence: 0,
          nonce: "a".repeat(64),
          status: "CHALLENGE",
          clockUs: 1000000,
          guardUs: 16000000,
          uid: 0,
          gid: 0,
          parentPid: process.pid,
        }) + "\n",
      );
      const scratch={kind,sequence:0,nonce:"a".repeat(64),status:"SCRATCH",nativeBytes:image.length,timeBytes:sourceMode?timeImage.length:0,sourceBytes:sourceMode?sourceBytes.length:0,outputCapBytes:0,metricCapBytes:sourceMode?4096:0};
      if(scenario==="bad-scratch")scratch.sourceBytes++;
      if(scenario==="bad-scratch-output")scratch.outputCapBytes=1;
      if(scenario==="bad-scratch-metric")scratch.metricCapBytes++;
      if(scenario==="foreign-scratch")scratch.nonce="b".repeat(64);
      if(scenario!=="missing-scratch")status.write(JSON.stringify(scratch)+"\n");
      if(scenario==="duplicate-scratch")status.write(JSON.stringify(scratch)+"\n");
    });
    return child;
  });
  const command = jest.fn(async () =>
    scenario === "pending-gate"
      ? pending
      : scenario === "expanded-command"
        ? 900
        : 250,
  );
  try {
    const config = {
        processorsDirectory: resolve("/owned/processors"),
        brokerDirectory: resolve("/owned/brokers"),
        brokerSha256: digest(broker),
      },
      observer = sourceMode
        ? source.createSourceProbeObserver({
            ...config,
            source: sourceBytes,
            sourceSha256: digest(sourceBytes),
          })
        : version.createFfprobeVersionObserver(config),
      h = observer.prepare({
        signal: new AbortController().signal,
        deadline: 1000,
        admitBroker: async () => 300,
        admitCommand: command,
      });
    let result: any,
      settled = false,
      closed = false;
    const foreground = observer.run(h).then(
      (v) => {
        result = { ok: true, value: v };
        settled = true;
      },
      (e) => {
        result = { ok: false, error: e.message };
        settled = true;
      },
    );
    observer.observeOriginal(h).then(() => {
      closed = true;
    });
    const flush = async () => {
      for (let turn = 0; turn < 4; turn++) {
        for (let i = 0; i < 80; i++) {
          jest.runAllTicks();
          await Promise.resolve();
        }
        await new Promise<void>((resolve) => originalTurn(resolve));
      }
    };
    await flush();
    if(scenario==="missing-scratch"){expect(command).not.toHaveBeenCalled();clock=301;await jest.advanceTimersByTimeAsync(201);await flush();}
    if (scenario === "pending-gate") {
      expect(command).toHaveBeenCalledTimes(1);
      clock = 301;
      await jest.advanceTimersByTimeAsync(201);
      await flush();
      expect(settled).toBe(true);
      expect(result.ok).toBe(false);
      expect(closed).toBe(false);
      expect(observer.hasUnsettled(h)).toBe(true);
      releaseGate(250);
      await flush();
    }
    if (scenario === "late-close") {
      expect(actualClose).toBe(true);
      expect(closed).toBe(false);
      clock = 500;
      releaseClose();
      await flush();
    }
    await foreground;
    if(scenario.startsWith("cpu-")&&scenario!=="cpu-logger-throws"&&scenario!=="cpu-log-disabled"||scenario==="duplicate-resources"||scenario==="foreign-resources"||scenario==="bad-scratch"||scenario==="duplicate-scratch"||scenario==="bad-scratch-output"||scenario==="bad-scratch-metric"||scenario==="foreign-scratch"){expect(observer.hasUnsettled(h)).toBe(true);expect(diagnostics.filter(x=>x.kind==="DIAGNOSTIC_NATIVE_ROOT_CPU")).toEqual([]);return {result,permits,commandCalls:command.mock.calls.length,closure:"UNKNOWN",diagnostics};}
    const receipt = await observer.observeOriginal(h);
    expect(observer.hasUnsettled(h)).toBe(false);
    if(scenario!=="missing-resources"&&scenario!=="zero-resources"&&observer.inspectClosure(h,receipt)==="COMMAND_CLOSED"){expect(observer.scratchObservation(h,receipt).nativeBytes).toBe(image.length);expect(()=>observer.scratchObservation(h,{...receipt})).toThrow();expect(observer.resourceObservation(h,receipt)).toEqual({selfPeakBytes:1024,rootPeakBytes:2048});expect(()=>observer.resourceObservation(h,{...receipt})).toThrow();}
    return {
      result,
      permits,
      commandCalls: command.mock.calls.length,
      closure: observer.inspectClosure(h, receipt),
      diagnostics,
    };
  } finally {
    releaseGate?.(250);
    releaseClose?.();
    for (const r of restores.reverse()) r();
    jest.useRealTimers();
  }
}
for (const sourceMode of [false, true])
  describe(
    sourceMode ? "source original gates" : "version original gates",
    () => {
      it("accepts an on-time narrower broker/command result", async () => {
        const r = await fixture(sourceMode, "positive");
        expect(r.result.ok).toBe(true);
        expect(r.permits).toBe(1);
        expect(r.closure).toBe("COMMAND_CLOSED");
      });
      it("does not let the command gate expand the original narrower broker admission", async () => {
        const r = await fixture(sourceMode, "expanded-command");
        expect(r.result.ok).toBe(false);
        expect(r.permits).toBe(0);
        expect(r.closure).toBe("NO_COMMAND_FORK");
      });
      it("rejects expiry before invoking the next gate", async () => {
        const r = await fixture(sourceMode, "expired-before-command");
        expect(r.result.ok).toBe(false);
        expect(r.commandCalls).toBe(0);
        expect(r.closure).toBe("NO_COMMAND_FORK");
      });
      it("rejects a late original FileHandle close without changing actual closure", async () => {
        const r = await fixture(sourceMode, "late-close");
        expect(r.result.ok).toBe(false);
        expect(r.closure).toBe("COMMAND_CLOSED");
      });
      it("times out foreground at the narrowed bound but retains the ORIGINAL pending gate", async () => {
        const r = await fixture(sourceMode, "pending-gate");
        expect(r.result.ok).toBe(false);
        expect(r.permits).toBe(0);
        expect(r.closure).toBe("NO_COMMAND_FORK");
      });
      if (!sourceMode)
        it("rechecks the narrow bound after native version validation", async () => {
          const r = await fixture(false, "late-validation");
          expect(r.result.ok).toBe(false);
          expect(r.closure).toBe("COMMAND_CLOSED");
        });
      if (sourceMode)
        it("rechecks the narrow bound after output validation", async () => {
          const r = await fixture(true, "late-validation");
          expect(r.result.ok).toBe(false);
          expect(r.closure).toBe("COMMAND_CLOSED");
        });
    },
  );

for(const sourceMode of [false,true])for(const scenario of ["missing-resources","duplicate-resources","foreign-resources"] as const)it(`resource frame ${scenario} cannot grant ${sourceMode?"source":"version"} success`,async()=>{const r=await fixture(sourceMode,scenario);expect(r.result.ok).toBe(false);expect(r.closure).toBe(scenario==="missing-resources"?"COMMAND_CLOSED":"UNKNOWN");});

for(const sourceMode of [false,true])it(`actual zero owner RSS cannot grant ${sourceMode?"source":"version"} success but preserves authenticated closure`,async()=>{const r=await fixture(sourceMode,"zero-resources");expect(r.result.ok).toBe(false);expect(r.closure).toBe("COMMAND_CLOSED");});

for(const sourceMode of [false,true])for(const scenario of ["bad-scratch","duplicate-scratch"] as const)it(`scratch ${scenario} denies original gate ${sourceMode}`,async()=>{const r=await fixture(sourceMode,scenario);expect(r.result.ok).toBe(false);expect(r.commandCalls).toBe(0);expect(r.permits).toBe(0);expect(r.closure).toBe("UNKNOWN");});

for(const sourceMode of [false,true])for(const scenario of ["bad-scratch-output","bad-scratch-metric","foreign-scratch"] as const)it(`scratch exact role capacities/provenance ${scenario} ${sourceMode}`,async()=>{const r=await fixture(sourceMode,scenario);expect(r.result.ok).toBe(false);expect(r.commandCalls).toBe(0);expect(r.permits).toBe(0);expect(r.closure).toBe("UNKNOWN");});
for(const sourceMode of [false,true])it(`missing scratch frame cannot invoke command admission ${sourceMode}`,async()=>{const r=await fixture(sourceMode,"missing-scratch");expect(r.result.ok).toBe(false);expect(r.commandCalls).toBe(0);expect(r.permits).toBe(0);expect(r.closure).toBe("NO_COMMAND_FORK");});

for (const sourceMode of [false,true]) {
  it("logs original-root CPU only after genuine "+(sourceMode?"source":"version")+" closure",async()=>{
    const r=await fixture(sourceMode,"positive");expect(r.result.ok).toBe(true);
    expect(r.diagnostics.filter(x=>x.kind==="DIAGNOSTIC_NATIVE_ROOT_CPU")).toEqual([{kind:"DIAGNOSTIC_NATIVE_ROOT_CPU",command:sourceMode?"SOURCE_PROBE":"FFPROBE_VERSION",rootUserCpuMicros:1200,rootSystemCpuMicros:300,scope:"DIRECT_WAITED_ROOT_INCLUDING_REAPED_DESCENDANTS_NOT_FFMPEG_EXCLUSIVE",originalClosureObserved:true}]);
  });
  it("does not emit CPU diagnostics outside the exact TEST service "+sourceMode,async()=>{const r=await fixture(sourceMode,"cpu-log-disabled");expect(r.result.ok).toBe(true);expect(r.diagnostics).toEqual([]);});
  it("retains original closure if the CPU diagnostic logger throws "+sourceMode,async()=>{const r=await fixture(sourceMode,"cpu-logger-throws");expect(r.result.ok).toBe(true);expect(r.closure).toBe("COMMAND_CLOSED");});
  for(const scenario of ["cpu-negative","cpu-overflow","cpu-missing"] as const)it("fails closed on "+scenario+" "+sourceMode,async()=>{const r=await fixture(sourceMode,scenario);expect(r.result.ok).toBe(false);expect(r.closure).toBe("UNKNOWN");});
}
