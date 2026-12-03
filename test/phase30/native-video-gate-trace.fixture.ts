import type { VideoProcessingGate } from "../../src/attachments/storage/processing-quiescence-proof";
export interface NativeGateTraceEntry {
  readonly gate: Readonly<VideoProcessingGate>;
  state: "ENTERED" | "SUCCEEDED" | "REJECTED";
  limit?: number;
}
/** Test-only observation; the original callback alone supplies the unchanged return value or rejection. */
export function createNativeGateTrace() {
  const entries: NativeGateTraceEntry[] = [];
  return {
    entries,
    wrap:
      (original: (gate: Readonly<VideoProcessingGate>) => Promise<number>) =>
      async (gate: Readonly<VideoProcessingGate>) => {
        const entry: NativeGateTraceEntry = { gate, state: "ENTERED" };
        entries.push(entry);
        try {
          const value = await original(gate);
          entry.limit = value;
          entry.state = "SUCCEEDED";
          return value;
        } catch (error) {
          entry.state = "REJECTED";
          throw error;
        }
      },
  };
}
