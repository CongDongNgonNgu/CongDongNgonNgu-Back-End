import type {ConfigService} from '@nestjs/config';
import type {DiagnosticHttpHooks} from '../../common/http/diagnostic-http-hooks';
import 'reflect-metadata';
import {PATH_METADATA,METHOD_METADATA,GUARDS_METADATA,ROUTE_ARGS_METADATA} from '@nestjs/common/constants';
import {RequestMethod,type ExecutionContext} from '@nestjs/common';
import {AccessTokenGuard} from '../../auth/guards/access-token.guard';
import {OptionalAccessTokenGuard} from '../../community/optional-access-token.guard';
import type {SessionService} from '../../auth/session/session.service';
import {AttachmentController} from './attachment.controller';
const routes=[['initiate','originalInitiate','/',RequestMethod.POST,AccessTokenGuard],['metadata','originalMetadata',':id',RequestMethod.GET,AccessTokenGuard],['metadataPatch','originalMetadataPatch',':id/metadata',RequestMethod.PATCH,AccessTokenGuard],['remove','originalRemove',':id',RequestMethod.DELETE,AccessTokenGuard],['upload','originalUpload',':id/content',RequestMethod.PUT,AccessTokenGuard],['finalize','originalFinalize',':id/finalize',RequestMethod.POST,AccessTokenGuard],['headContent','originalHeadContent',':id/content',RequestMethod.HEAD,OptionalAccessTokenGuard],['getContent','originalGetContent',':id/content',RequestMethod.GET,OptionalAccessTokenGuard],['headPreview','originalHeadPreview',':id/preview',RequestMethod.HEAD,OptionalAccessTokenGuard],['getPreview','originalGetPreview',':id/preview',RequestMethod.GET,OptionalAccessTokenGuard]] as const;
it.each(routes)('preserves native route/guard/parameter metadata for %s and leaves %s undecorated',(name,original,path,method,guard)=>{
 const entry=(AttachmentController.prototype as any)[name],delegate=(AttachmentController.prototype as any)[original];
 expect(typeof delegate).toBe('function');expect(Reflect.getMetadata(PATH_METADATA,entry)).toBe(path);expect(Reflect.getMetadata(METHOD_METADATA,entry)).toBe(method);expect(Reflect.getMetadata(GUARDS_METADATA,entry)).toEqual([guard]);
 expect(Object.keys(Reflect.getMetadata(ROUTE_ARGS_METADATA,AttachmentController,name)??{}).length).toBeGreaterThan(0);
 expect(Reflect.getMetadata(PATH_METADATA,delegate)).toBeUndefined();expect(Reflect.getMetadata(GUARDS_METADATA,delegate)).toBeUndefined();
});
it.each([AccessTokenGuard,OptionalAccessTokenGuard])('ordinary native guard %p retains original authentication promise outcome',async Guard=>{
 const principal={user:{id:'synthetic'},claims:{sid:'session'}},authenticate=jest.fn(async()=>principal),request:any={headers:{authorization:'Bearer synthetic'}},context={switchToHttp:()=>({getRequest:()=>request})} as ExecutionContext;
 const instance=new Guard({authenticate} as unknown as SessionService);expect(typeof (instance as any).originalCanActivate).toBe('function');
 await expect(instance.canActivate(context)).resolves.toBe(true);expect(request.user).toBe(principal);expect(authenticate).toHaveBeenCalledWith('synthetic');
 const failure=Error('original-authentication');authenticate.mockRejectedValueOnce(failure);await expect(instance.canActivate(context)).rejects.toBe(failure);
});

it.each(routes)('hooked %s forwards only its fixed original instance and exact argument tuple',(name)=>{
 const pending=new Promise<never>(()=>{}),hook=jest.fn(()=>pending),hooks={[name]:hook} as unknown as DiagnosticHttpHooks;
 const controller=new AttachmentController({} as any,{} as SessionService,{} as ConfigService,undefined,undefined,undefined,undefined,hooks);
 const req={},res={},input={},query={},id='original-id';const args=name==='initiate'?[req,input,query,res]:name==='metadata'?[req,id,query,res]:name==='metadataPatch'?[req,id,input,query]:name==='remove'?[req,id,query]:[req,res,id,query];
 const result=(controller[name] as Function).apply(controller,args);expect(result).toBe(pending);expect(hook).toHaveBeenCalledTimes(1);expect(hook).toHaveBeenCalledWith(controller,...args);
});
it.each([[AccessTokenGuard,'requiredGuard'],[OptionalAccessTokenGuard,'optionalGuard']] as const)('guard hook retains exact original task and never falls through after denial',(Guard,category)=>{
 const native=jest.fn(),pending=Promise.resolve(false),hook=jest.fn(()=>pending),hooks={[category]:hook} as unknown as DiagnosticHttpHooks,context={} as ExecutionContext;
 const guard=new Guard({authenticate:native} as unknown as SessionService,hooks);
 expect(guard.canActivate(context)).toBe(pending);expect(hook).toHaveBeenCalledWith(guard,context);expect(native).not.toHaveBeenCalled();
 const failure=Error('closed-owner');hook.mockImplementationOnce(()=>{throw failure;});expect(()=>guard.canActivate(context)).toThrow(failure);expect(native).not.toHaveBeenCalled();
});

it.each(routes)('retains baseline reflected return metadata on %s',name=>{
 const expected=['initiate','metadata','metadataPatch','remove','upload','finalize'].includes(name)?Promise:undefined;
 expect(Reflect.getMetadata('design:returntype',AttachmentController.prototype,name)).toBe(expected);
});
