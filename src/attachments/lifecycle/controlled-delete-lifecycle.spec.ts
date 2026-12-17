import {AttachmentLifecycleLedger,AttachmentLifecycleError} from "./attachment-lifecycle-ledger";
const actor="11111111-1111-4111-8111-111111111111",id="22222222-2222-4222-8222-222222222222",sourceObjectId="33333333-3333-4333-8333-333333333333",uploadOwnerId="44444444-4444-4444-8444-444444444444";
function fixture(patch:Record<string,unknown>={},objects:{id:string}[]=[],binding:unknown=undefined){
 const row={id,uploader_id:actor,state:"TEMPORARY",first_bound_at:null,pending_slot_held:false,upload_slot_held:false,lease_owner:null,source_object_id:null,normalized_object_id:null,thumbnail_object_id:null,...patch};
 const ledger=new AttachmentLifecycleLedger(),locked=jest.spyOn(ledger as any,"locked").mockResolvedValue({row,binding});
 const query=jest.fn(async(sql:string)=>({rows:sql.startsWith("SELECT id FROM attachment_objects")?objects:[],rowCount:1})),client={query} as any;
 return {ledger,locked,query,client};
}
it("cancels TEMPORARY without allocating objects, cleanup IDs or releasing unheld capacity",async()=>{
 const f=fixture();await expect(f.ledger.deleteOwnedUnbound(f.client,actor,id,{sourceObjectId,uploadOwnerId})).resolves.toEqual({state:"DELETED"});
 expect(f.locked).toHaveBeenCalledWith(f.client,id,actor);expect(f.query.mock.calls.some(([sql])=>sql.startsWith("INSERT"))).toBe(false);
});
it("tombstones exact live UPLOADING source and defers cleanup without clearing its original intake lease",async()=>{
 const f=fixture({state:"UPLOADING",upload_slot_held:true,lease_owner:uploadOwnerId,source_object_id:sourceObjectId},[{id:sourceObjectId}]);
 await expect(f.ledger.deleteOwnedUnbound(f.client,actor,id,{sourceObjectId,uploadOwnerId})).resolves.toEqual({state:"DELETED"});
 const sql=f.query.mock.calls.map(([text])=>text);expect(sql.some(text=>text.includes("lease_owner=CASE WHEN upload_slot_held THEN lease_owner ELSE NULL END"))).toBe(true);
 expect(sql.some(text=>text.includes("UPDATE attachment_objects SET status='DELETE_PENDING'"))).toBe(true);expect(sql.some(text=>text.startsWith("INSERT"))).toBe(false);
});
it.each([
 {source_object_id:sourceObjectId},{normalized_object_id:sourceObjectId},{thumbnail_object_id:sourceObjectId},{state:"PENDING"},{state:"READY"},{state:"DELETED"},{upload_slot_held:true},{lease_owner:uploadOwnerId},{first_bound_at:new Date()},{pending_slot_held:true},
 {state:"UPLOADING",upload_slot_held:true,lease_owner:"foreign"},{state:"UPLOADING",upload_slot_held:false,lease_owner:uploadOwnerId},{state:"UPLOADING",upload_slot_held:true,lease_owner:uploadOwnerId,normalized_object_id:sourceObjectId},{state:"UPLOADING",upload_slot_held:true,lease_owner:uploadOwnerId,thumbnail_object_id:sourceObjectId},{state:"UPLOADING",upload_slot_held:true,lease_owner:uploadOwnerId,source_object_id:sourceObjectId}
])("rejects unexpected refs, state or owner before tombstone: %j",async patch=>{
 const f=fixture(patch);await expect(f.ledger.deleteOwnedUnbound(f.client,actor,id,{sourceObjectId,uploadOwnerId})).rejects.toThrow();expect(f.query.mock.calls.some(([sql])=>sql.startsWith("UPDATE"))).toBe(false);
});
it("rejects foreign or extra source objects and any parent binding",async()=>{
 for(const [objects,binding] of [[[{id:uploadOwnerId}],undefined],[[{id:sourceObjectId},{id:uploadOwnerId}],undefined],[[],{}]] as const){const f=fixture({state:"UPLOADING",upload_slot_held:true,lease_owner:uploadOwnerId},[...objects],binding);await expect(f.ledger.deleteOwnedUnbound(f.client,actor,id,{sourceObjectId,uploadOwnerId})).rejects.toThrow();expect(f.query.mock.calls.some(([sql])=>sql.startsWith("UPDATE"))).toBe(false);}
});

it("maps a missing draft or lifecycle conflict to the same opaque404 as ordinary owner deletion",async()=>{const f=fixture();f.locked.mockRejectedValue(new AttachmentLifecycleError());await expect(f.ledger.deleteOwnedUnbound(f.client,actor,id,{sourceObjectId,uploadOwnerId})).rejects.toMatchObject({code:"ATTACHMENT_UNAVAILABLE",status:404});expect(f.query).not.toHaveBeenCalled();});
