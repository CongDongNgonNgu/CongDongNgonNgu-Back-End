import {Readable} from 'node:stream';import {EventEmitter} from 'node:events';import type {ConfigService} from '@nestjs/config';import type {Response} from 'express';import type {AuthenticatedRequest} from '../../auth/guards/access-token.guard';import type {SessionService} from '../../auth/session/session.service';import {AttachmentController,type AttachmentHttpApplication} from './attachment.controller';
describe('raw upload HTTP declaration bounds',()=>{
 it.each([['100000000',413],['9007199254740992',400],['0',400],['1e3',400]] as const)('classifies exact Content-Length %s before body admission',async(length,status)=>{const body=new Readable({read(){throw Error('must not read');}}) as AuthenticatedRequest;Object.assign(body,{headers:{authorization:'Bearer synthetic','content-type':'text/plain','content-length':length},user:{user:{id:'11111111-1111-4111-8111-111111111111'},claims:{sid:'synthetic-session'}}});const application={upload:jest.fn()} as unknown as AttachmentHttpApplication,session={assertCsrfForCookie:jest.fn()} as unknown as SessionService,response=new EventEmitter() as unknown as Response;const controller=new AttachmentController(application,session,{} as ConfigService);await expect(controller.upload(body,response,'22222222-2222-4222-8222-222222222222',{})).rejects.toMatchObject({status});expect(application.upload).not.toHaveBeenCalled();body.destroy();});
});

import { ATTACHMENT_LIMITS } from '../attachment-policy';
import { SessionFailure } from '../../auth/session/session.service';

function headerFixture(type: unknown, length: unknown, controlled = true) {
 const read = jest.fn(), body = new Readable({ read }) as AuthenticatedRequest;
 Object.assign(body, { headers: { authorization: 'Bearer synthetic', 'content-type': type, 'content-length': length }, user: { user: { id: '11111111-1111-4111-8111-111111111111' }, claims: { sid: 'synthetic-session' } } });
 const upload = jest.fn(async (_input: unknown, _context?: unknown) => ({ state: 'PENDING' as const }));
 const bind = jest.fn(async () => Object.freeze({}) as never);
 const csrf = jest.fn();
 const response = new EventEmitter() as Response;
 const controller = new AttachmentController({ upload } as unknown as AttachmentHttpApplication,
  { assertCsrfForCookie: csrf } as unknown as SessionService, {} as ConfigService,
  undefined, undefined, controlled ? { bind } : undefined);
 return { body, read, upload, bind, csrf, response, invoke: (query = {}) => controller.originalUpload(body, response, '22222222-2222-4222-8222-222222222222', query) };
}
const sourceCaps = [
 ['text/plain', ATTACHMENT_LIMITS.textBytes], ['video/mp4', ATTACHMENT_LIMITS.videoBytes],
 ['image/jpeg', ATTACHMENT_LIMITS.imageBytes], ['image/png', ATTACHMENT_LIMITS.imageBytes], ['image/webp', ATTACHMENT_LIMITS.imageBytes],
] as const;
it.each(sourceCaps)('forwards exact %s source cap %i to the unchanged downstream path', async (mime, limit) => {
 const f = headerFixture(mime, String(limit));
 try {
  await expect(f.invoke()).resolves.toMatchObject({ data: { state: 'PENDING' } });
  expect(f.bind).toHaveBeenCalledTimes(1); expect(f.upload).toHaveBeenCalledTimes(1);
  expect(f.upload.mock.calls[0]?.[0]).toMatchObject({ contentType: mime, contentLength: limit, body: f.body });
  expect(f.read).not.toHaveBeenCalled();
 } finally { f.body.destroy(); }
});
it.each(sourceCaps)('rejects %s cap plus one before binding, application or body consumption', async (mime, limit) => {
 const f = headerFixture(mime, String(limit + 1));
 try {
  await expect(f.invoke()).rejects.toMatchObject({ status: 413 });
  expect(f.bind).not.toHaveBeenCalled(); expect(f.upload).not.toHaveBeenCalled();
  expect(f.read).not.toHaveBeenCalled(); expect(f.body.listenerCount('data')).toBe(0); expect(f.body.destroyed).toBe(false);
 } finally { f.body.destroy(); }
});
it.each(['application/octet-stream', 'text/plain; charset=utf-8', 'Text/Plain', 'VIDEO/MP4'])(
 'preserves the global cap and downstream MIME checks for exact unsupported header %s', async mime => {
  const f = headerFixture(mime, '65537');
  try {
   await f.invoke(); expect(f.bind).toHaveBeenCalledTimes(1); expect(f.upload).toHaveBeenCalledTimes(1);
   expect(f.upload.mock.calls[0]?.[0]).toMatchObject({ contentType: mime, contentLength: 65537 });
  } finally { f.body.destroy(); }
  const over = headerFixture(mime, String(ATTACHMENT_LIMITS.imageBytes + 1));
  try { await expect(over.invoke()).rejects.toMatchObject({ status: 413 }); expect(over.bind).not.toHaveBeenCalled(); expect(over.upload).not.toHaveBeenCalled(); }
  finally { over.body.destroy(); }
 });
it.each([['query', 400], ['csrf', 403], ['header', 400]] as const)('retains %s rejection ahead of an oversized MIME declaration', async (first, status) => {
 const f = headerFixture('text/plain', first === 'header' ? '1e6' : '65537');
 if (first === 'csrf') f.csrf.mockImplementation(() => { throw new SessionFailure('AUTH_CSRF_INVALID', 403); });
 try {
  await expect(f.invoke(first === 'query' ? { unexpected: 'x' } : {})).rejects.toMatchObject({ status });
  expect(f.csrf).toHaveBeenCalledTimes(first === 'query' ? 0 : 1);
  expect(f.bind).not.toHaveBeenCalled(); expect(f.upload).not.toHaveBeenCalled(); expect(f.read).not.toHaveBeenCalled();
 } finally { f.body.destroy(); }
});
it.each([undefined, ['text/plain']])('retains invalid Content-Type shape rejection for %s', async type => {
 const f = headerFixture(type, '65537');
 try { await expect(f.invoke()).rejects.toMatchObject({ status: 400 }); expect(f.bind).not.toHaveBeenCalled(); expect(f.upload).not.toHaveBeenCalled(); }
 finally { f.body.destroy(); }
});
