import type {ControlledFinalizeStatusContext} from '../test-admission/controlled-finalize-status';
import type { Response } from "express";
import type { AuthenticatedRequest } from "../../auth/guards/access-token.guard";
import type { ControlledTextFinalizationContext, ControlledImageFinalizationContext } from "../test-admission/controlled-text-finalize";
export const ATTACHMENT_FINALIZE_POLICY = "ATTACHMENT_FINALIZE_POLICY";
export interface AttachmentFinalizePolicy {
  bind(
    req: AuthenticatedRequest,
    attachmentId: string,
    res: Response,
  ): Promise<ControlledTextFinalizationContext|ControlledImageFinalizationContext|ControlledFinalizeStatusContext>;
}
