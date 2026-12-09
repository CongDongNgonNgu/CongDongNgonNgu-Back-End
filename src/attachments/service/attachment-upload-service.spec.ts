import type {Pool} from 'pg';import {Readable} from 'node:stream';
import {AttachmentUploadService} from './attachment-upload-service';import type {AttachmentStorage} from '../storage/attachment-storage.port';
describe('raw intake before database admission',()=>{
 it('observes source failures during session refresh without unhandled error events or database work',async()=>{
  const body=new Readable({read(){}}),query=jest.fn(()=>{throw Error('unexpected database work');});
  const service=new AttachmentUploadService({connect:query} as unknown as Pool,{} as AttachmentStorage,{enabled:true,text:true,image:false,video:false});
  const operation=service.upload({actorId:'unused',attachmentId:'unused',contentType:'text/plain',contentLength:3,body,reauthorize:async()=>{body.destroy(Error('synthetic-input-failure'));await new Promise<void>(r=>setImmediate(r));}});
  await expect(operation).rejects.toThrow('ATTACHMENT_UPLOAD_UNAVAILABLE');expect(query).not.toHaveBeenCalled();expect(body.destroyed).toBe(true);
 });
});
import * as drafts from '../initiation/attachment-draft-repository';
import * as transport from '../transport/attachment-upload';
import { AttachmentValidationError } from '../validation/validation-error';

afterEach(() => jest.restoreAllMocks());
it.each(['ordinary-limit', 'controlled-mime', 'controlled-quota'] as const)(
 'does not use rejected-body discard for %s failures outside initial controlled size preflight', async mode => {
  const read = jest.fn(), body = new Readable({ read });
  jest.spyOn(drafts, 'lockAuthorizedDraft').mockResolvedValue({
   id:'22222222-2222-4222-8222-222222222222',format:'TEXT',state:'TEMPORARY',expected_bytes:'65536',init_fingerprint:'a'.repeat(64),
  } as any);
  const query=jest.fn(async()=>({rows:[{declared_mime:mode==='controlled-mime'?'image/jpeg':'text/plain'}],rowCount:1}));
  const client={query,release:jest.fn()},pool={connect:jest.fn(async()=>client)};
  const access={signal:new AbortController().signal,initiationFingerprint:'a'.repeat(64),assertForward:jest.fn(),stage:jest.fn(async(work:any)=>work(client))};
  const manager={run:jest.fn(async(_context:any,_identity:any,work:any)=>work(access))};
  const consumeUploadAttempt=jest.fn(async()=>{throw new AttachmentValidationError('ATTACHMENT_LIMIT_EXCEEDED');});
  const discard=jest.spyOn(transport,'discardRejectedAttachmentUpload');
  const service=new AttachmentUploadService(pool as any,{} as AttachmentStorage,{enabled:true,text:true,image:false,video:false},
   mode==='ordinary-limit'?{}:{controlled:manager as any},undefined,undefined,{consumeUploadAttempt} as any);
  const input={actorId:'11111111-1111-4111-8111-111111111111',attachmentId:'22222222-2222-4222-8222-222222222222',contentType:'text/plain',contentLength:mode==='controlled-quota'?65536:65537,body,reauthorize:async()=>{}};
  await expect(mode==='ordinary-limit'?service.upload(input):service.upload(input,{} as any)).rejects.toBeInstanceOf(AttachmentValidationError);
  expect(discard).not.toHaveBeenCalled(); expect(read).not.toHaveBeenCalled(); expect(body.closed).toBe(true);
  expect(consumeUploadAttempt).toHaveBeenCalledTimes(mode==='controlled-quota'?1:0);
 });
