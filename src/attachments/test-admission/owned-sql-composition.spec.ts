import { createDiagnosticPgOwner } from "./diagnostic-pg-owner";
import { RunLedger } from "./run-ledger";
import { PostgresIdentityRepository } from "../../identity/postgres-identity.repository";
import { AttachmentReadService } from "../service/attachment-read-service";
import { AttachmentUploadService } from "../service/attachment-upload-service";
import { AttachmentFinalizeService } from "../service/attachment-finalize-service";
import { R2AttachmentStorage } from "../storage/r2-attachment-storage";
/** Genuine driver construction without any socket/provider dispatch; composition/type proof only. */
it("accepts the same genuine owner facade directly across ledger/native identity/attachment services", async () => {
  const owner = createDiagnosticPgOwner({
    connectionString:
      "postgresql://postgres@localhost:5432/congdongngonngu_phase22_ci",
  });
  const storage = new R2AttachmentStorage({
    classification: "approved-test",
    endpoint:
      "https://4f351f7ca844a641384440a09b1b2ba0.r2.cloudflarestorage.com",
    bucket: "congdongngonngu",
    accessKeyId: "public-passive-fixture",
    secretAccessKey: "public-passive-fixture",
  });
  try {
    const ledger = new RunLedger(owner.sql);
    expect(new PostgresIdentityRepository(owner.sql)).toBeInstanceOf(
      PostgresIdentityRepository,
    );
    expect(new AttachmentReadService(owner.sql, storage)).toBeInstanceOf(
      AttachmentReadService,
    );
    const off = { enabled: false, text: false, image: false, video: false };
    expect(new AttachmentUploadService(owner.sql, storage, off)).toBeInstanceOf(
      AttachmentUploadService,
    );
    expect(
      new AttachmentFinalizeService(owner.sql, storage, off),
    ).toBeInstanceOf(AttachmentFinalizeService);
    expect(ledger.controlledSourceUploads()).toBe(
      ledger.controlledSourceUploads(),
    );
    expect(owner.snapshot().clientsCreated).toBe(0);
  } finally {
    storage.close();
    const receipt = await owner.finishResourcePhase();
    expect(owner.inspectClosure(receipt)).toBe("OWNED_PG_CLOSED");
  }
});
