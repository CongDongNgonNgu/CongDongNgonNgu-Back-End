import { resolveListenerHost } from './listener';

const vps = () => ({
  NODE_ENV: 'test', PORT: '4321', PHASE30_TEST_RUNTIME: 'vps',
  PHASE30_TEST_ARTIFACT_SHA: 'a'.repeat(40), INVOCATION_ID: 'b'.repeat(32),
});
describe('ordinary API listener and explicit isolated VPS TEST', () => {
  it.each(['production', 'development', 'test'])('keeps ordinary %s binding unchanged', NODE_ENV => {
    expect(resolveListenerHost({ NODE_ENV, PORT: '3201' })).toBeUndefined();
  });
  it('does not reinterpret a genuine Render deployment as VPS TEST', () => {
    expect(resolveListenerHost({ NODE_ENV: 'test', PORT: '10000', RENDER_SERVICE_ID: 'srv-dahnerh594qs73fp3420',
      RENDER_GIT_BRANCH: 'dev', RENDER_GIT_COMMIT: 'a'.repeat(40) })).toBeUndefined();
  });
  it('uses only loopback for the explicit TEST identity and fixed collision-checked port', () => {
    expect(resolveListenerHost(vps())).toBe('127.0.0.1');
  });
  it.each([
    { NODE_ENV: 'production' }, { NODE_ENV: 'development' }, { PORT: '3201' }, { PORT: '0' },
    { PHASE30_TEST_RUNTIME: 'unknown' }, { PHASE30_TEST_ARTIFACT_SHA: undefined },
    { PHASE30_TEST_ARTIFACT_SHA: 'invalid' }, { INVOCATION_ID: undefined }, { INVOCATION_ID: 'invalid' },
    { RENDER_SERVICE_ID: 'srv-dahnerh594qs73fp3420' }, { RENDER_GIT_BRANCH: 'dev' },
    { RENDER_GIT_COMMIT: 'a'.repeat(40) }, { PHASE30_TEST_RUNTIME: undefined },
  ])('rejects mixed, incomplete or non-TEST identity %j', patch => {
    expect(() => resolveListenerHost({ ...vps(), ...patch })).toThrow();
  });
});
