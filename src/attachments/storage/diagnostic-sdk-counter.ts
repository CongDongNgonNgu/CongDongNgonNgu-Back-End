import { types } from "node:util";
import {
  PutObjectCommand,
  HeadObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand,
  ListObjectsV2Command,
} from "@aws-sdk/client-s3";
const kinds = new Map<object, string>([
  [PutObjectCommand.prototype, "put"],
  [HeadObjectCommand.prototype, "head"],
  [GetObjectCommand.prototype, "get"],
  [DeleteObjectCommand.prototype, "delete"],
  [ListObjectsV2Command.prototype, "other"],
]);
/** Observation only; count before calling the captured original SDK delegate. */
export function createDiagnosticSdkCounter() {
  const counts = { total: 0, put: 0, head: 0, get: 0, delete: 0, other: 0 };
  let overflow = false,
    unknown = false;
  const increment = (key: keyof typeof counts) => {
    if (counts[key] === 65536) overflow = true;
    else counts[key]++;
  };
  return Object.freeze({
    record(command: unknown) {
      let kind: string | undefined;
      try {
        if (command && typeof command === "object" && !types.isProxy(command))
          kind = kinds.get(Object.getPrototypeOf(command));
      } catch {
        unknown = true;
      }
      if (kind === undefined) unknown = true;
      increment("total");
      increment((kind ?? "other") as keyof typeof counts);
    },
    snapshot: () => Object.freeze({ ...counts, overflow, unknown }),
  });
}
