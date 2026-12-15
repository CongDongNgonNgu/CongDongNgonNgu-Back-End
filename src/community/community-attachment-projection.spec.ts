import type { Pool } from 'pg';
import { PostgresCommunityRepository } from './postgres-community.repository';
import { authorizeBoundParent, opaqueAttachmentAuthorizationError } from '../attachments/authorization/attachment-authorization';
import { selectAttachmentMetadata } from '../attachments/access/attachment-access';
jest.mock('../attachments/authorization/attachment-authorization', () => ({...jest.requireActual('../attachments/authorization/attachment-authorization'), authorizeBoundParent: jest.fn()}));
jest.mock('../attachments/access/attachment-access', () => ({selectAttachmentMetadata: jest.fn()}));
const parent='00000000-0000-4000-8000-000000000001';
function fixture(count=4) {
 const rows=Array.from({length:count},(_,n)=>({attachment_id:'id-'+n,position:count-n-1}));
 const client={release:jest.fn(),query:jest.fn(async(text:string)=>({rows:text.startsWith('SELECT b.attachment_id')?rows:[],rowCount:0}))};
 const pool={connect:async()=>client} as unknown as Pool;
 jest.mocked(authorizeBoundParent).mockResolvedValue({authorId:parent,generation:null,intent:{kind:'COMMUNITY',postType:'DISCUSSION',languageId:parent,visibility:'PUBLIC'}});
 jest.mocked(selectAttachmentMetadata).mockImplementation(async(_c,_actor,id)=>({id,state:'READY',format:'TEXT',expectedBytes:5,filename:'not-a-parent-reference.txt',caption:'Safe caption',alt:'Safe alt',metadataVersion:3,expiresAt:'2030-01-01T00:00:00.000Z'}));
 return {client,repository:new PostgresCommunityRepository(pool)};
}
beforeEach(()=>jest.clearAllMocks());
it('projects at most four ordered reference whitelisted fields for an authorized public anonymous parent',async()=>{
 const f=fixture();const refs=await f.repository.listPostAttachments(parent,null,['TEXT']);
 expect(refs).toEqual([3,2,1,0].map(n=>({id:'id-'+n,format:'TEXT',caption:'Safe caption',alt:'Safe alt'})));
 expect(refs.every(ref=>Object.keys(ref).sort().join(',')==='alt,caption,format,id')).toBe(true);
 expect(jest.mocked(authorizeBoundParent)).toHaveBeenCalledWith(f.client,null,{kind:'COMMUNITY',postId:parent});
 expect(f.client.query.mock.calls.find(([sql])=>sql.startsWith('SELECT b.attachment_id'))?.[0]).toContain('LIMIT 5');
 expect(f.client.query.mock.calls.at(-1)?.[0]).toBe('COMMIT');
});
it('a violated four-reference invariant returns no IDs without selecting full metadata',async()=>{
 const f=fixture(5);expect(await f.repository.listPostAttachments(parent,null,['TEXT'])).toEqual([]);
 expect(selectAttachmentMetadata).not.toHaveBeenCalled();expect(f.client.query.mock.calls.at(-1)?.[0]).toBe('ROLLBACK');
});
it('opaque parent denial returns no IDs and performs no binding selection',async()=>{
 const f=fixture();jest.mocked(authorizeBoundParent).mockRejectedValueOnce(opaqueAttachmentAuthorizationError());
 expect(await f.repository.listPostAttachments(parent,null,['TEXT'])).toEqual([]);
 expect(f.client.query.mock.calls.map(([sql])=>sql)).toEqual(['BEGIN ISOLATION LEVEL READ COMMITTED','ROLLBACK']);
 expect(selectAttachmentMetadata).not.toHaveBeenCalled();
});
it('disabled formats remain absent and unexpected failures are not disguised as access denial',async()=>{
 const f=fixture(1);expect(await f.repository.listPostAttachments(parent,null,['IMAGE'])).toEqual([]);
 jest.mocked(authorizeBoundParent).mockRejectedValueOnce(Error('Synthetic DB failure'));
 await expect(f.repository.listPostAttachments(parent,null,['TEXT'])).rejects.toThrow('Synthetic DB failure');
});
