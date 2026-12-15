import { randomUUID } from 'node:crypto';
import { normalizeGroupText } from './group-collaboration.validation';
it('normalizes optional ordered unique bounded attachment IDs without changing text-only payloads',()=>{
 const ids=[randomUUID(),randomUUID()];expect(normalizeGroupText({body:'Original text',attachmentIds:ids} as never)).toMatchObject({body:'Original text',attachmentIds:ids});
 expect(normalizeGroupText({body:'Original text'})).not.toHaveProperty('attachmentIds');
 for(const attachmentIds of [null,'bad',['bad'],[...ids,...ids],[randomUUID(),randomUUID(),randomUUID(),randomUUID(),randomUUID()]])expect(()=>normalizeGroupText({body:'Original text',attachmentIds} as never)).toThrow();
});
it('attachments never relax the existing required group-text body',()=>{expect(()=>normalizeGroupText({body:'',attachmentIds:[randomUUID()]} as never)).toThrow();});
