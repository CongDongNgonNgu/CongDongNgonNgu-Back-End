import {plainToInstance} from 'class-transformer';
import {validateSync} from 'class-validator';
import {UpdatePostDto} from '../../community/community.dto';
import {parseCommunityAttachmentMetadata} from './community-attachment-edit';
const id='11111111-1111-4111-8111-111111111111';
it('normalizes the existing metadata contract and accepts an additive nested Community update',()=>{
 const input=[{id,expectedMetadataVersion:0,caption:'  Caption  ',alt:'  Alt  '}];expect(parseCommunityAttachmentMetadata(input)).toEqual([{id,expectedMetadataVersion:0,caption:'Caption',alt:'Alt'}]);expect(validateSync(plainToInstance(UpdatePostDto,{attachmentMetadata:input}))).toEqual([]);
});
it('rejects null, foreign fields, duplicates, excessive patches and invalid versions before mutation',()=>{
 const value={id,expectedMetadataVersion:0,caption:'Caption',alt:''};
 for(const input of [null,{},[null],[{...value,providerKey:'secret'}],[value,value],Array(5).fill(value),[{...value,expectedMetadataVersion:-1}],[{...value,caption:'x'.repeat(501)}]])expect(()=>parseCommunityAttachmentMetadata(input)).toThrow();
 expect(validateSync(plainToInstance(UpdatePostDto,{attachmentMetadata:[{...value,expectedMetadataVersion:-1}]})).length).toBeGreaterThan(0);
});
