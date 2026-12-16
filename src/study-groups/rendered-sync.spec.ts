import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { StudyGroupService } from './study-group.service';

it('projects current rendered rows through the same scoped client and existing hidden policy',async()=>{
 const actor=randomUUID(),group=randomUUID(),id=randomUUID(),row={id,hidden_at:null};
 const query=jest.fn().mockResolvedValueOnce({rowCount:1}).mockResolvedValueOnce({rows:[]}).mockResolvedValueOnce({rows:[row]}).mockResolvedValueOnce({rows:[{count:0}]});
 const client={query},service=new StudyGroupService({} as Pool);
 const projectTexts=jest.fn(async(_actor:string,rows:unknown[])=>rows);
 Object.assign(service,{scoped:async(_a:string,_g:string,_write:boolean,_rate:unknown,operation:Function)=>operation(client,{text_sequence:'1',change_version:'2'},{role:'MEMBER',generation:randomUUID(),read_sequence:'0'}),projectTexts});
 const page=await service.syncTexts(actor,group,{renderedIds:[id]});
 expect(page.items).toEqual([]);expect(page.renderedItems).toEqual([row]);expect(page.stillVisibleIds).toEqual([id]);expect(page.hiddenIds).toEqual([]);
 expect(query.mock.calls[2][0]).toMatch(/t.id=ANY\(\$2::uuid\[\]\).*t.hidden_at IS NULL/);expect(query.mock.calls[2][1]).toEqual([group,[id],false]);
 expect(projectTexts).toHaveBeenLastCalledWith(actor,[row],client,group);
});
