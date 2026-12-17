import type {ExecutionContext} from '@nestjs/common';
import type {AccessTokenGuard} from '../../auth/guards/access-token.guard';
import type {OptionalAccessTokenGuard} from '../../community/optional-access-token.guard';
import type {AttachmentController} from '../../attachments/http/attachment.controller';
/** Leaf DI token only. The actual hook object belongs to the private app constructor. */
export const DIAGNOSTIC_HTTP_HOOKS=Symbol('DIAGNOSTIC_HTTP_HOOKS');
/** Fixed native dispatch only; no caller task, callback, completion or publication writer. */
export interface DiagnosticHttpHooks {
 requiredGuard(instance:AccessTokenGuard,context:ExecutionContext):ReturnType<AccessTokenGuard['originalCanActivate']>;
 optionalGuard(instance:OptionalAccessTokenGuard,context:ExecutionContext):ReturnType<OptionalAccessTokenGuard['originalCanActivate']>;
 initiate(instance:AttachmentController,...args:Parameters<AttachmentController['originalInitiate']>):ReturnType<AttachmentController['originalInitiate']>;
 metadata(instance:AttachmentController,...args:Parameters<AttachmentController['originalMetadata']>):ReturnType<AttachmentController['originalMetadata']>;
 metadataPatch(instance:AttachmentController,...args:Parameters<AttachmentController['originalMetadataPatch']>):ReturnType<AttachmentController['originalMetadataPatch']>;
 remove(instance:AttachmentController,...args:Parameters<AttachmentController['originalRemove']>):ReturnType<AttachmentController['originalRemove']>;
 upload(instance:AttachmentController,...args:Parameters<AttachmentController['originalUpload']>):ReturnType<AttachmentController['originalUpload']>;
 finalize(instance:AttachmentController,...args:Parameters<AttachmentController['originalFinalize']>):ReturnType<AttachmentController['originalFinalize']>;
 headContent(instance:AttachmentController,...args:Parameters<AttachmentController['originalHeadContent']>):ReturnType<AttachmentController['originalHeadContent']>;
 getContent(instance:AttachmentController,...args:Parameters<AttachmentController['originalGetContent']>):ReturnType<AttachmentController['originalGetContent']>;
 headPreview(instance:AttachmentController,...args:Parameters<AttachmentController['originalHeadPreview']>):ReturnType<AttachmentController['originalHeadPreview']>;
 getPreview(instance:AttachmentController,...args:Parameters<AttachmentController['originalGetPreview']>):ReturnType<AttachmentController['originalGetPreview']>;
}
