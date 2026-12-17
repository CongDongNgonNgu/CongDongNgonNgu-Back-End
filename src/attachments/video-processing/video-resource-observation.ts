export interface NativeResourceObservation {
  readonly selfPeakBytes: number;
  readonly rootPeakBytes: number;
}
const maximum = 201326592;
function unavailable(): never {
  throw Error("PROCESSING_UNAVAILABLE");
}
export function strictNativeResourceObservation(
  raw: unknown,
  allowZero = false,
): Readonly<NativeResourceObservation> {
  if (
    !raw ||
    typeof raw !== "object" ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(raw)) ||
    Reflect.ownKeys(raw).length !== 2
  )
    return unavailable();
  const out: Record<string, number> = {};
  for (const key of ["selfPeakBytes", "rootPeakBytes"]) {
    const d = Object.getOwnPropertyDescriptor(raw, key);
    if (
      !d?.enumerable ||
      !("value" in d) ||
      !Number.isSafeInteger(d.value) ||
      d.value < (allowZero ? 0 : 1)
    )
      return unavailable();
    out[key] = d.value;
  }
  return Object.freeze(out) as unknown as Readonly<NativeResourceObservation>;
}
/** Trusted original-owner data only. Does not attest OS truth, scratch, worker RSS or headroom. */
export function createSerializedNativeResourceAccount() {
  const tickets = new WeakSet<object>();
  let count = 0,
    peak = 0,
    failed = false;
  return Object.freeze({
    recordClosedCommand(
      ticket: object,
      raw: unknown,
      nativePeakBytes: number | null,
    ) {
      if (
        failed ||
        !ticket ||
        typeof ticket !== "object" ||
        tickets.has(ticket) ||
        count >= 10
      )
        return unavailable();
      try {
        const data = strictNativeResourceObservation(raw);
        if (
          nativePeakBytes !== null &&
          (!Number.isSafeInteger(nativePeakBytes) || nativePeakBytes < 1)
        )
          return unavailable();
        const sum =
          data.selfPeakBytes + data.rootPeakBytes + (nativePeakBytes ?? 0);
        if (!Number.isSafeInteger(sum)) return unavailable();
        if (sum > maximum) {
          failed = true;
          throw Error("PROCESSING_MEMORY_LIMIT");
        }
        tickets.add(ticket);
        count++;
        peak = Math.max(peak, sum);
      } catch (error) {
        failed = true;
        throw error;
      }
    },
    snapshot() {
      return Object.freeze({
        closedCommands: count,
        maximumCommandBytes: peak,
      });
    },
  });
}

export interface NativeScratchObservation {
  readonly nativeBytes: number;
  readonly timeBytes: number;
  readonly sourceBytes: number;
  readonly outputCapBytes: number;
  readonly metricCapBytes: number;
}
const scratchKeys = [
  "nativeBytes",
  "timeBytes",
  "sourceBytes",
  "outputCapBytes",
  "metricCapBytes",
] as const;
/** Closed trusted original-FD data only; not a caller resource grant. */
export function strictNativeScratchObservation(
  raw: unknown,
): Readonly<NativeScratchObservation> {
  if (
    !raw ||
    typeof raw !== "object" ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(raw)) ||
    Reflect.ownKeys(raw).length !== 5
  )
    return unavailable();
  const out: Record<string, number> = {};
  for (const key of scratchKeys) {
    const d = Object.getOwnPropertyDescriptor(raw, key);
    if (
      !d?.enumerable ||
      !("value" in d) ||
      !Number.isSafeInteger(d.value) ||
      d.value < 0
    )
      return unavailable();
    out[key] = d.value;
  }
  if (out.nativeBytes < 1) return unavailable();
  return Object.freeze(out) as unknown as Readonly<NativeScratchObservation>;
}
export function createSerializedNativeScratchAccount() {
  const tickets = new WeakSet<object>();
  let count = 0,
    peak = 0,
    failed = false;
  return Object.freeze({
    recordClosedCommand(ticket: object, raw: unknown) {
      if (
        failed ||
        !ticket ||
        typeof ticket !== "object" ||
        tickets.has(ticket) ||
        count >= 10
      )
        return unavailable();
      try {
        const data = strictNativeScratchObservation(raw);
        const sum = scratchKeys.reduce((n, key) => n + data[key], 0);
        if (!Number.isSafeInteger(sum)) return unavailable();
        if (sum > 67108864) {
          failed = true;
          throw Error("PROCESSING_SCRATCH_LIMIT");
        }
        tickets.add(ticket);
        count++;
        peak = Math.max(peak, sum);
      } catch (e) {
        failed = true;
        throw e;
      }
    },
    snapshot() {
      return Object.freeze({
        closedCommands: count,
        maximumScratchReservationBytes: peak,
      });
    },
  });
}

/** Original waited-root CPU, including its already-reaped descendants; not FFmpeg-exclusive. */
export interface NativeRootCpuObservation {
  readonly rootUserCpuMicros: number;
  readonly rootSystemCpuMicros: number;
}
export function strictNativeRootCpuObservation(raw: unknown): Readonly<NativeRootCpuObservation> {
  if (!raw || typeof raw !== "object" || ![Object.prototype, null].includes(Object.getPrototypeOf(raw)) || Reflect.ownKeys(raw).length !== 2) return unavailable();
  const out: Record<string, number> = {};
  for (const key of ["rootUserCpuMicros", "rootSystemCpuMicros"]) {
    const d = Object.getOwnPropertyDescriptor(raw, key);
    if (!d?.enumerable || !("value" in d) || !Number.isSafeInteger(d.value) || d.value < 0) return unavailable();
    out[key] = d.value;
  }
  if (!Number.isSafeInteger(out.rootUserCpuMicros + out.rootSystemCpuMicros)) return unavailable();
  return Object.freeze(out) as unknown as Readonly<NativeRootCpuObservation>;
}
