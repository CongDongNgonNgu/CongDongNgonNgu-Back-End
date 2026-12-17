import { MINIMAL_NATIVE } from "../video-processing/native-identity";
import { NATIVE_TIME } from "../video-processing/native-time";
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import {
  open,
  mkdtemp,
  mkdir,
  lstat,
  realpath,
  readdir,
  rmdir,
} from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import { join, resolve, dirname, sep, basename } from "node:path";
import { tmpdir } from "node:os";
import {
  DiagnosticProcessBoot,
  type DiagnosticComposition,
} from "./diagnostic-process-boot";
import { ImageProcessor } from "../processing/image-processor";
import { ControlledVideoProcessor } from "../video-processing/controlled-video-processor";
import type { WholeVideoJobStartup } from "../video-processing/whole-video-job";
import {
  parseProcessorResourceDescriptor,
  RESOURCE_BROKERS,
  RESOURCE_GRAPH,
  RESOURCE_IMAGE,
  type ResourceFile,
} from "./processor-resource-descriptor";
const inspect = DiagnosticProcessBoot.prototype.inspectProcessorResources,
  shutdownImage = ImageProcessor.prototype.shutdown,
  sealVideo = ControlledVideoProcessor.prototype.sealResourcePhase;
const ConstructImage = ImageProcessor,
  ConstructVideo = ControlledVideoProcessor;
const fail = () => Error("DIAGNOSTIC_PROCESSOR_BINDING");
declare const brand: unique symbol;
export interface ProcessorResourceClosure {
  readonly [brand]: true;
}
/** Closed diagnostic startup owner. Expected descriptor digest must be independently operator-bound. */
export function createDiagnosticProcessorResources(
  boot: DiagnosticProcessBoot,
  composition: DiagnosticComposition,
  expectedDescriptorSha256: string,
) {
  const original = inspect.call(boot, composition);
  if (
    typeof expectedDescriptorSha256 !== "string" ||
    !/^[a-f0-9]{64}$/.test(expectedDescriptorSha256)
  )
    throw fail();
  const dist = resolve(__dirname, "../.."),
    attachments = join(dist, "attachments"),
    processors = join(attachments, "processors");
  let sealed = false,
    unknown = false,
    started = false,
    retired = false,
    receipt: ProcessorResourceClosure | undefined;
  let rootParent: string | undefined,
    root: string | undefined,
    rootIdentity: { dev: bigint; ino: bigint } | undefined,
    image: ImageProcessor | undefined,
    video: ControlledVideoProcessor | undefined;
  const handles = new Set<FileHandle>(),
    tasks = new Set<Promise<unknown>>();
  let resolveClosure!: (value: ProcessorResourceClosure) => void;
  const closure = new Promise<ProcessorResourceClosure>((r) => {
    resolveClosure = r;
  });
  function check() {
    const current = inspect.call(boot, composition);
    if (
      sealed ||
      current.sourceSha !== original.sourceSha ||
      current.signal !== original.signal ||
      current.signal.aborted ||
      performance.now() >= current.deadline
    )
      throw fail();
  }
  function enroll<T>() {
    let yes!: (value: T) => void, no!: (error: unknown) => void;
    const promise = new Promise<T>((resolve, reject) => {
      yes = resolve;
      no = reject;
    });
    tasks.add(promise);
    void promise.then(
      () => tasks.delete(promise),
      () => tasks.delete(promise),
    );
    return { promise, yes, no };
  }
  function dispatch<T>(
    slot: ReturnType<typeof enroll<T>>,
    work: () => Promise<T>,
  ) {
    try {
      const original = work();
      void original.then(slot.yes, slot.no);
    } catch (error) {
      slot.no(error);
    }
  }
  function task<T>(work: () => Promise<T>): Promise<T> {
    const slot = enroll<T>();
    dispatch(slot, work);
    return slot.promise;
  }
  async function read(
    file: string,
    max: number,
    expected?: ResourceFile,
  ): Promise<{ bytes: Buffer; sha256: string }> {
    check();
    const handle = await task(() =>
      open(
        file,
        constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
      ),
    );
    handles.add(handle);
    try {
      check();
      const before = await task(() => handle.stat({ bigint: true }));
      if (
        !before.isFile() ||
        before.size < 1n ||
        before.size > BigInt(max) ||
        before.mode & 0o6022n
      )
        throw fail();
      if (expected && before.size !== BigInt(expected.bytes)) throw fail();
      const nativeBinary =
        file.startsWith(join(processors, "bin") + sep) ||
        file === join(processors, "worker", "phase30-worker-custodian");
      if (
        (file === process.execPath || nativeBinary) &&
        !(before.mode & 0o111n)
      )
        throw fail();
      if (nativeBinary && before.mode & 0o222n) throw fail();
      const hash = createHash("sha256"),
        // Each chunk revalidates the full manifest; bound that cost for large binaries.
        buffer = Buffer.alloc(Math.min(Number(before.size), 1024 * 1024)),
        chunks: Buffer[] = [];
      let at = 0;
      while (at < Number(before.size)) {
        check();
        const { bytesRead } = await task(() =>
          handle.read(
            buffer,
            0,
            Math.min(buffer.length, Number(before.size) - at),
            at,
          ),
        );
        if (bytesRead < 1) throw fail();
        const bytes = buffer.subarray(0, bytesRead);
        hash.update(bytes);
        if (max <= 65536) chunks.push(Buffer.from(bytes));
        at += bytesRead;
      }
      const extra = await task(() => handle.read(buffer, 0, 1, at)),
        after = await task(() => handle.stat({ bigint: true }));
      if (
        extra.bytesRead ||
        ["dev", "ino", "size", "mtimeNs", "ctimeNs", "nlink"].some(
          (key) => (before as any)[key] !== (after as any)[key],
        )
      )
        throw fail();
      const digest = hash.digest("hex");
      if (expected && digest !== expected.sha256) throw fail();
      check();
      return { bytes: Buffer.concat(chunks), sha256: digest };
    } finally {
      try {
        await task(() => handle.close());
        handles.delete(handle);
      } catch (error) {
        unknown = true;
        throw error;
      }
    }
  }
  async function execute() {
    check();
    if (process.platform !== "linux" || process.arch !== "x64") throw fail();
    const descriptorBytes = await read(
      join(dist, "processors/phase30-diagnostic/resources.json"),
      65536,
    );
    const descriptor = parseProcessorResourceDescriptor(
      descriptorBytes.bytes,
      expectedDescriptorSha256,
      original.sourceSha,
    );
    await read(process.execPath, 128 * 1024 * 1024, descriptor.node);
    const lock = await read(
      join(dist, "../package-lock.json"),
      16 * 1024 * 1024,
    );
    if (lock.sha256 !== descriptor.image.lockSha256) throw fail();
    for (const [name, pin] of Object.entries({
      ...MINIMAL_NATIVE,
      time: NATIVE_TIME,
    }))
      await read(join(processors, "bin", name), 16 * 1024 * 1024, pin);
    await read(
      join(attachments, RESOURCE_IMAGE),
      1024 * 1024,
      descriptor.image.file,
    );
    for (const name of RESOURCE_GRAPH)
      await read(join(attachments, name), 1024 * 1024, descriptor.graph[name]);
    for (const [field, name] of Object.entries(RESOURCE_BROKERS))
      await read(
        join(processors, "bin", name),
        1024 * 1024,
        descriptor.nativeBrokers[field as keyof typeof RESOURCE_BROKERS],
      );
    await read(
      join(processors, "worker/phase30-worker-custodian"),
      1024 * 1024,
      descriptor.workerBroker,
    );
    check();
    const parent = await task(() => realpath(tmpdir()));
    rootParent = parent;
    check();
    try {
      root = await task(() =>
        mkdtemp(join(parent, "phase30-diagnostic-processors-")),
      );
    } catch (error) {
      unknown = true;
      throw error;
    }
    const identity = await task(() => lstat(root!, { bigint: true }));
    rootIdentity = { dev: identity.dev, ino: identity.ino };
    await task(() => mkdir(join(root!, "image"), { mode: 0o700 }));
    await task(() => mkdir(join(root!, "video"), { mode: 0o700 }));
    check();
    const startup: WholeVideoJobStartup = {
      worker: {
        workerRoot: attachments,
        brokerDirectory: join(processors, "worker"),
        temporaryRoot: join(root, "video"),
        nodeSha256: descriptor.node.sha256,
        workerSha256:
          descriptor.graph["video-processing/whole-video-worker.js"].sha256,
        brokerSha256: descriptor.workerBroker.sha256,
        graphSha256: Object.fromEntries(
          RESOURCE_GRAPH.filter(
            (name) => name !== "video-processing/whole-video-worker.js",
          ).map((name) => [name, descriptor.graph[name].sha256]),
        ),
      },
      native: {
        processorsDirectory: processors,
        brokerDirectory: join(processors, "bin"),
        ...Object.fromEntries(
          Object.keys(RESOURCE_BROKERS).map((name) => [
            name,
            descriptor.nativeBrokers[name as keyof typeof RESOURCE_BROKERS]
              .sha256,
          ]),
        ),
      } as WholeVideoJobStartup["native"],
    };
    image = new ConstructImage({
      temporaryRoot: join(root, "image"),
      workerFile: join(attachments, RESOURCE_IMAGE),
    });
    check();
    video = new ConstructVideo(startup);
    check();
    return Object.freeze({ imageProcessor: image, videoProcessor: video });
  }
  let actual:
    | Promise<
        Readonly<{
          imageProcessor: ImageProcessor;
          videoProcessor: ControlledVideoProcessor;
        }>
      >
    | undefined;
  let final: Promise<ProcessorResourceClosure> | undefined;
  return Object.freeze({
    load() {
      if (started || sealed) return Promise.reject(fail());
      started = true;
      const slot = enroll<Awaited<ReturnType<typeof execute>>>();
      actual = slot.promise;
      dispatch(slot, execute);
      void actual.catch(() => undefined);
      return new Promise<Awaited<ReturnType<typeof execute>>>((yes, no) => {
        const abort = () => no(fail());
        original.signal.addEventListener("abort", abort, { once: true });
        actual!.then(
          (value) => {
            original.signal.removeEventListener("abort", abort);
            try {
              check();
              yes(value);
            } catch (error) {
              no(error);
            }
          },
          (error) => {
            original.signal.removeEventListener("abort", abort);
            no(error);
          },
        );
        if (original.signal.aborted) abort();
      });
    },
    finishResourcePhase() {
      if (final) return final;
      sealed = true;
      const phase = enroll<ProcessorResourceClosure>();
      final = phase.promise;
      if (video && !sealVideo.call(video)) unknown = true;
      let imageShutdown = image
        ? task(() => shutdownImage.call(image!))
        : undefined;
      dispatch(phase, async () => {
        if (actual) await Promise.allSettled([actual]);
        if (image && !imageShutdown)
          imageShutdown = task(() => shutdownImage.call(image!));
        if (imageShutdown) await imageShutdown;
        if (video && !sealVideo.call(video)) unknown = true;
        if (
          unknown ||
          handles.size ||
          [...tasks].some((original) => original !== final)
        )
          throw fail();
        if (root) {
          const identity = await lstat(root, { bigint: true });
          if (
            !rootParent ||
            dirname(root) !== rootParent ||
            !basename(root).startsWith("phase30-diagnostic-processors-") ||
            !rootIdentity ||
            !identity.isDirectory() ||
            identity.isSymbolicLink() ||
            identity.dev !== rootIdentity.dev ||
            identity.ino !== rootIdentity.ino ||
            (await realpath(root)) !== root
          )
            throw fail();
          for (const name of ["image", "video"]) {
            const directory = join(root, name);
            const st = await lstat(directory);
            if (
              !st.isDirectory() ||
              st.isSymbolicLink() ||
              (await readdir(directory)).length
            )
              throw fail();
            await rmdir(directory);
          }
          if (
            (await readdir(root)).length ||
            dirname(root) !== (await realpath(tmpdir()))
          )
            throw fail();
          await rmdir(root);
        }
        return Object.freeze({}) as ProcessorResourceClosure;
      });
      void final.then(
        (value) => {
          retired = true;
          receipt = value;
          resolveClosure(value);
        },
        () => {
          unknown = true;
        },
      );
      return final;
    },
    observeOriginal: () => closure,
    snapshot: () =>
      Object.freeze({
        state: unknown
          ? "UNKNOWN"
          : retired
            ? "RETIRED"
            : sealed
              ? "SEALED"
              : "OPEN",
        pendingOriginalTasks: tasks.size,
        originalHandles: handles.size,
      }),
    inspectClosure(value: ProcessorResourceClosure) {
      if (!receipt || value !== receipt || !retired || unknown) throw fail();
      return "OWNED_PROCESSOR_RESOURCE_PHASE_CLOSED" as const;
    },
  });
}
