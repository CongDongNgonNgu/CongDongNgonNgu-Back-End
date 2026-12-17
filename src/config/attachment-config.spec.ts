import {validateEnvironment} from './env.validation';
import {buildConfiguration} from './configuration';
const base={NODE_ENV:'test',PORT:'3000',PUBLIC_APP_URL:'http://localhost:5173',CORS_ALLOWED_ORIGINS:'http://localhost:5173',DATABASE_URL:'postgresql://postgres:postgres@localhost:5432/congdongngonngu',JWT_ACCESS_SECRET:'synthetic-access-secret-at-least-32-characters',JWT_REFRESH_SECRET:'synthetic-refresh-secret-at-least-32-characters'};
describe('attachment opt-in configuration',()=>{
 it('does not activate uploads or processing through existing backup R2 configuration',()=>{
  expect(buildConfiguration(validateEnvironment(base)).attachments).toEqual({enabled:false,image:false,video:false,text:false});
 });
 it('rejects ambiguous flags and individually activated formats without the master gate',()=>{
  expect(()=>validateEnvironment({...base,ATTACHMENTS_ENABLED:'yes'})).toThrow();
  expect(()=>validateEnvironment({...base,ATTACHMENTS_IMAGE_ENABLED:'true'})).toThrow();
 });
 it('requires real R2 storage for any enabled format',()=>{
  expect(()=>validateEnvironment({...base,ATTACHMENTS_ENABLED:'true',ATTACHMENTS_TEXT_ENABLED:'true'})).toThrow('Attachment formats require R2 storage');
 });
});


describe('attachment identity storage alignment',()=>{
 const media={...base,ATTACHMENTS_ENABLED:'true',ATTACHMENTS_TEXT_ENABLED:'true',STORAGE_PROVIDER:'r2',STORAGE_API_URL:'https://4f351f7ca844a641384440a09b1b2ba0.r2.cloudflarestorage.com',STORAGE_BUCKET:'congdongngonngu',STORAGE_ACCESS_KEY_ID:'synthetic-access-key',STORAGE_SECRET_ACCESS_KEY:'synthetic-storage-secret-at-least-32-characters'};
 it('uses database identity for enabled media without an auth persistence variable',()=>{
  expect(buildConfiguration(validateEnvironment(media)).auth.persistence).toBe('postgres');
 });
 it('preserves explicit postgres and media-disabled memory defaults',()=>{
  expect(buildConfiguration(validateEnvironment({...media,AUTH_PERSISTENCE:'postgres'})).auth.persistence).toBe('postgres');
  expect(buildConfiguration(validateEnvironment({...base,AUTH_PERSISTENCE:'memory'})).auth.persistence).toBe('memory');
  expect(buildConfiguration(validateEnvironment(base)).auth.persistence).toBe('memory');
 });
 it('rejects an explicit conflicting memory store before accepting uploads',()=>{
  expect(()=>validateEnvironment({...media,AUTH_PERSISTENCE:'memory'})).toThrow('Enabled attachments require database-backed identity; remove the memory override');
 });
 it('keeps database identity when writes are paused but reads and cleanup remain active',()=>{
  expect(buildConfiguration(validateEnvironment({...base,ATTACHMENTS_ENABLED:'true'})).auth.persistence).toBe('postgres');
 });
});
