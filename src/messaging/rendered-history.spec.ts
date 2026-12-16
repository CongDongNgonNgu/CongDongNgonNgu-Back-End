import { randomUUID } from 'node:crypto';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { MessageHistoryDto } from './messaging.dto';
import { PostgresDirectMessageRepository } from './postgres-direct-message.repository';
import { PostgresDirectConversationRepository } from './postgres-direct-conversation.repository';
import { MessageCursorCodec } from './message-cursor';
import type { Pool, PoolClient } from 'pg';

it('accepts comma serialized rendered IDs and rejects malformed, duplicate and over-cap IDs',()=>{
 const id=randomUUID(),other=randomUUID();
 expect(plainToInstance(MessageHistoryDto,{renderedIds:id+','+other}).renderedIds).toEqual([id,other]);
 for(const renderedIds of ['bad',id+','+id,[id,id.toUpperCase()],Array.from({length:21},()=>randomUUID())])expect(validateSync(plainToInstance(MessageHistoryDto,{renderedIds})).length).toBeGreaterThan(0);
});
it('refreshes only requested same-conversation messages inside the original authorized transaction',async()=>{
 const id=randomUUID(),actor=randomUUID(),conversation=randomUUID(),message={id,conversation_id:conversation,text:'Retained',sequence:'1'};
 const query=jest.fn().mockResolvedValueOnce({rows:[]}).mockResolvedValueOnce({rows:[message],rowCount:1});
 const client={query} as unknown as PoolClient;
 const conversations={withConversation:jest.fn(async(_a:string,_c:string,operation:Function)=>operation(client,{next_sequence:'2'}))} as unknown as PostgresDirectConversationRepository;
 const repo=new PostgresDirectMessageRepository({} as Pool,conversations,new MessageCursorCodec('synthetic-rendered-history-secret'));
 const project=jest.fn(async()=>({id,text:'Retained',attachments:[],hasRemovedAttachments:true}));Object.assign(repo,{projectMessage:project});
 const result=await repo.history(actor,conversation,{renderedIds:[id]});
 expect(result.items).toEqual([]);expect(result.renderedItems).toEqual([{id,text:'Retained',attachments:[],hasRemovedAttachments:true}]);
 expect(query.mock.calls[1][0]).toMatch(/conversation_id=\$1 AND id=ANY\(\$2::uuid\[\]\)/);expect(query.mock.calls[1][1]).toEqual([conversation,[id]]);
 expect(project).toHaveBeenCalledWith(client,actor,message,null);
});
it('rejects invalid direct input before authorization and denies missing or foreign IDs opaquely',async()=>{
 const withConversation=jest.fn(async(_a:string,_c:string,operation:Function)=>operation({query:jest.fn().mockResolvedValue({rows:[]})},{next_sequence:'1'}));
 const repo=new PostgresDirectMessageRepository({} as Pool,{withConversation} as unknown as PostgresDirectConversationRepository,new MessageCursorCodec('synthetic-rendered-history-secret'));
 const id=randomUUID();
 for(const renderedIds of [null,'bad',[id,id.toUpperCase()],Array(21).fill(id)])await expect(repo.history(id,id,{renderedIds} as never)).rejects.toMatchObject({code:'MESSAGE_INVALID_PAGINATION'});
 expect(withConversation).not.toHaveBeenCalled();
 await expect(repo.history(id,id,{renderedIds:[randomUUID()]})).rejects.toMatchObject({code:'MESSAGE_UNAVAILABLE'});
 expect((await repo.history(id,id,{})).renderedItems).toEqual([]);
});
