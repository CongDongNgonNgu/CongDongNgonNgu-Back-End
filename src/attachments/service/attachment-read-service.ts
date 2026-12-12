import type {ControlledDeleteContext} from "../test-admission/controlled-attachment-reads";
import {ControlledAttachmentReads,type ControlledMetadataContext,type ControlledReadContext} from "../test-admission/controlled-attachment-reads";
import type {TransferObservedAttachmentStorage} from "../storage/attachment-storage.port";
import type { ControlledInitiationContext } from "../initiation/controlled-initiation.port";
﻿import type { SqlPool } from "../../common/sql.port";
import type { Readable } from "node:stream";
import { SessionFailure } from "../../auth/session/session.service";
import { transaction } from "../../study-groups/study-group.store";
import { AttachmentQuotaLedger } from "../attachment-quota-ledger";
import {
  admitAttachmentRead,
  type AttachmentReadConstraint,
  selectAttachmentMetadata,
} from "../access/attachment-access";
import {
  patchDraftMetadata,
  type AttachmentDraftStatus,
} from "../initiation/attachment-draft-repository";
import { AttachmentInitiationRepository } from "../initiation/attachment-initiation-repository";
import { AttachmentLifecycleLedger } from "../lifecycle/attachment-lifecycle-ledger";
import { opaqueAttachmentAuthorizationError } from "../authorization/attachment-authorization";
import {
  attachmentDownloadHeaders,
  attachmentRange,
} from "../transport/attachment-range";
import {
  AttachmentStorageError,
  type AttachmentStorage,
  type AttachmentStoredObject,
} from "../storage/attachment-storage.port";
/** Internal existing-session refresh. Supplied invalid credentials MUST reject;
 * null means genuinely anonymous. No fallback/catch converts failure to null. */
export type RefreshAttachmentIdentity = () => Promise<string | null>;
export interface ReadOptions {
  controlled?:ControlledReadContext;
  /** Internal only; no controller request field maps to this constraint. */
  constraint?: AttachmentReadConstraint;
  variant?: "normalized" | "thumbnail";
  range?: string;
  trustedIpHash?: string;
  signal?: AbortSignal;
}
export interface AttachmentReadResponse {
  status: 200 | 206;
  headers: Record<string, string>;
  body?: Readable;
}
/** Shared internal service, no routes/config activation. Domain admission commits
 * before storage I/O. Revocation denies subsequent admissions, while an already
 * admitted bounded transfer cannot be recalled. Provider metadata never leaves
 * this service; no URLs or source-byte fallback are returned. */
export class AttachmentReadService {
  constructor(
    private readonly pool: SqlPool,
    private readonly storage: AttachmentStorage,
    private readonly quotas = new AttachmentQuotaLedger(),
    private readonly lifecycle = new AttachmentLifecycleLedger(),
    private readonly controlled?:ControlledAttachmentReads,
  ) {}
  private async actor(
    refresh: RefreshAttachmentIdentity,
    required = false,
  ): Promise<string | null> {
    const actor = await refresh();
    if (actor === null) {
      if (required) throw new SessionFailure("AUTH_UNAUTHORIZED");
      return null;
    }
    if (
      typeof actor !== "string" ||
      !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(
        actor,
      )
    )
      throw new SessionFailure("AUTH_UNAUTHORIZED");
    return actor;
  }
  private async readRate(
    actor: string | null,
    trustedIpHash?: string,
  ): Promise<void> {
    if (actor === null && !/^[a-f0-9]{64}$/.test(trustedIpHash ?? ""))
      throw new SessionFailure("AUTH_UNAUTHORIZED");
    // This transaction touches rate rows only and releases them before domain locks.
    await transaction(this.pool, (c) =>
      this.quotas.consumeRead(c, actor, trustedIpHash),
    );
  }
  async metadata(
    refresh: RefreshAttachmentIdentity,
    id: string,
    trustedIpHash?: string,
    context?:ControlledMetadataContext,
    signal?:AbortSignal,
  ): Promise<AttachmentDraftStatus> {
    if(arguments.length>=4){if(!this.controlled?.ownsMetadata(context))throw new AttachmentStorageError("UNAVAILABLE");return this.controlled.runMetadata(context,id,{refresh:()=>this.actor(refresh,true),rate:(c,actor)=>this.quotas.consumeRead(c,actor,trustedIpHash),select:(c,actor)=>selectAttachmentMetadata(c,actor,id)},signal);}
    const actor = await this.actor(refresh, true);
    await this.readRate(actor, trustedIpHash);
    return transaction(this.pool, (c) =>
      selectAttachmentMetadata(c, actor, id),
    );
  }
  async patchMetadata(
    refresh: RefreshAttachmentIdentity,
    id: string,
    input: unknown,
  ): Promise<AttachmentDraftStatus> {
    const actor = (await this.actor(refresh, true))!;
    return transaction(this.pool, (c) =>
      patchDraftMetadata(c, actor, id, input),
    );
  }
  async delete(
    refresh: RefreshAttachmentIdentity,
    id: string,
    context?: ControlledDeleteContext,
  ): Promise<{ state: "DELETED" }> {
    if(arguments.length>=3){if(!this.controlled?.ownsDelete(context))throw new AttachmentStorageError("UNAVAILABLE");return this.controlled.runDelete(context,id,{refresh:()=>this.actor(refresh,true),remove:(c,actor,source)=>this.lifecycle.deleteOwnedUnbound(c,actor,id,source)});}
    const actor = (await this.actor(refresh, true))!;
    return transaction(this.pool, (c) =>
      this.lifecycle.deleteOwned(c, actor, id),
    );
  }
  async initiate(
    refresh: RefreshAttachmentIdentity,
    repository: AttachmentInitiationRepository,
    input: unknown,
    context?: ControlledInitiationContext,
  ): Promise<AttachmentDraftStatus> {
    const actor = (await this.actor(refresh, true))!;
    const reauthorize = async () => {
      const current = await this.actor(refresh, true);
      if (current !== actor) throw new SessionFailure("AUTH_UNAUTHORIZED");
    };
    if (arguments.length >= 4) {
      let refreshFailure: SessionFailure | undefined;
      try {
        return await repository.initiateProjected(actor, input, context!, {
          refresh: async () => {
            try {
              await reauthorize();
            } catch (error) {
              if (error instanceof SessionFailure) refreshFailure = error;
              throw error;
            }
          },
          rate: (client) => this.quotas.consumeRead(client, actor),
          select: (client, id) => selectAttachmentMetadata(client, actor, id),
        });
      } catch (error) {
        if (refreshFailure) throw refreshFailure;
        throw error;
      }
    }
    const created = await repository.initiate(actor, input);
    // Every replay, including bound history, receives fresh exact-parent metadata
    // authorization. An internal replay reference never becomes an API projection.
    return this.metadata(
      async () => {
        await reauthorize();
        return actor;
      },
      "requiresBoundProjection" in created ? created.attachmentId : created.id,
    );
  }
  private matches(
    expected: AttachmentStoredObject,
    actual: AttachmentStoredObject | null,
  ): void {
    if (!actual) throw opaqueAttachmentAuthorizationError();
    if (
      actual.sha256 !== expected.sha256 ||
      actual.sizeBytes !== expected.sizeBytes ||
      actual.version !== expected.version ||
      Object.entries(expected.locator).some(
        ([k, v]) => actual.locator[k as keyof typeof expected.locator] !== v,
      )
    )
      throw new AttachmentStorageError("INTEGRITY");
  }
  async read(
    refresh: RefreshAttachmentIdentity,
    id: string,
    method: "GET" | "HEAD",
    options: ReadOptions = {},
  ): Promise<AttachmentReadResponse> {
    const constraint = options.constraint === undefined ? "CURRENT_PARENT" : options.constraint;
    if (constraint !== "CURRENT_PARENT" && constraint !== "AUTHENTICATED_PUBLIC_COMMUNITY")
      throw opaqueAttachmentAuthorizationError();
    if(Object.prototype.hasOwnProperty.call(options,"controlled")){
      if(!this.controlled?.owns(options.controlled))throw new AttachmentStorageError("UNAVAILABLE");
      const storage=this.storage as TransferObservedAttachmentStorage;
      if(typeof storage.headTransfer!=="function"||typeof storage.openReadTransfer!=="function")throw new AttachmentStorageError("UNAVAILABLE");
      return this.controlled.run(options.controlled,{
        request:{attachmentId:id,method,variant:options.variant??"normalized",range:options.range,constraint},
        refresh:()=>this.actor(refresh,constraint==="AUTHENTICATED_PUBLIC_COMMUNITY"),
        rate:(c,actor)=>this.quotas.consumeRead(c,actor,options.trustedIpHash),
        select:(c,actor)=>admitAttachmentRead(c,actor,id,options.variant??"normalized",constraint),
      },async access=>{
        const expected=access.selected.object,range=attachmentRange(options.range,expected.sizeBytes),responseBytes=range?range.end-range.start+1:expected.sizeBytes;
        const headers={...attachmentDownloadHeaders(access.selected.format,options.variant??"normalized",""),"Content-Length":String(responseBytes),...(range?{"Content-Range":`bytes ${range.start}-${range.end}/${expected.sizeBytes}`}:{})};
        if(method==="HEAD"){this.matches(expected,await storage.headTransfer(expected.locator,access.ticket("HEAD"),access.signal));return {status:range?206:200,headers};}
        const opened=await storage.openReadTransfer(expected,range,{get head(){return access.ticket("HEAD");},get get(){return access.ticket("GET");}},access.signal);
        try{this.matches(expected,opened);if(opened.responseBytes!==responseBytes)throw new AttachmentStorageError("INTEGRITY");return {status:range?206:200,headers,body:opened.body};}
        catch(error){opened.body.destroy();throw error;}
      },options.signal);
    }
    const actor = await this.actor(refresh, constraint === "AUTHENTICATED_PUBLIC_COMMUNITY");
    await this.readRate(actor, options.trustedIpHash);
    if (method !== "GET" && method !== "HEAD")
      throw opaqueAttachmentAuthorizationError();
    const variant = options.variant ?? "normalized";
    const admitted = await transaction(this.pool, (c) =>
      admitAttachmentRead(c, actor, id, variant, constraint),
    );
    const range = attachmentRange(options.range, admitted.object.sizeBytes),
      responseBytes = range
        ? range.end - range.start + 1
        : admitted.object.sizeBytes;
    const headers = {
      ...attachmentDownloadHeaders(admitted.format, variant, ""),
      "Content-Length": String(responseBytes),
      ...(range
        ? {
            "Content-Range": `bytes ${range.start}-${range.end}/${admitted.object.sizeBytes}`,
          }
        : {}),
    };
    if (options.signal?.aborted)
      throw new AttachmentStorageError("UNAVAILABLE");
    if (method === "HEAD") {
      this.matches(
        admitted.object,
        await this.storage.head(admitted.object.locator),
      );
      return { status: range ? 206 : 200, headers };
    }
    const opened = await this.storage.openRead(
      admitted.object,
      range,
      options.signal,
    );
    try {
      this.matches(admitted.object, opened);
      if (opened.responseBytes !== responseBytes)
        throw new AttachmentStorageError("INTEGRITY");
      return { status: range ? 206 : 200, headers, body: opened.body };
    } catch (error) {
      opened.body.destroy();
      throw error;
    }
  }
}
