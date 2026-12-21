import { describe, expect, it, jest, beforeEach, afterEach } from '@jest/globals';
import { ConfigService } from '@nestjs/config';
import type { Request, Response } from 'express';
import { InMemoryIdentityRepository } from '../../identity/identity.repository';
import type { UserRecord } from '../../identity/identity.types';
import { AccessTokenService } from '../crypto/access-token';
import { SessionService } from './session.service';

const NOW = new Date('2026-09-09T00:00:00.000Z');

describe('SessionService', () => {
  it('rotates refresh credentials and revokes the family on replay', async () => {
    const repository = new InMemoryIdentityRepository();
    const sessions = createSessionService(repository);
    const user = await createUser(repository);
    const issuedResponse = response();
    const issued = await sessions.issue(user, issuedResponse, NOW);
    const oldRefresh = cookieValue(issuedResponse.cookies, 'cdn_refresh');
    const csrf = cookieValue(issuedResponse.cookies, 'cdn_csrf');

    const rotatedResponse = response();
    const rotated = await sessions.refresh(
      cookieRequest(oldRefresh, csrf),
      rotatedResponse,
      new Date(NOW.getTime() + 1000),
    );
    expect(rotated.accessToken).not.toBe(issued.accessToken);
    expect(cookieValue(rotatedResponse.cookies, 'cdn_refresh')).not.toBe(oldRefresh);

    await expect(
      sessions.refresh(cookieRequest(oldRefresh, csrf), response(), new Date(NOW.getTime() + 2000)),
    ).rejects.toMatchObject({ code: 'AUTH_REFRESH_REUSE_DETECTED' });

    const replacement = await repository.findSessionById(rotated.sessionId);
    expect(replacement?.revokedAt).not.toBeNull();
  });

  it('requires a matching origin and double-submit CSRF token for cookie refresh', async () => {
    const repository = new InMemoryIdentityRepository();
    const sessions = createSessionService(repository);
    const user = await createUser(repository);
    const issuedResponse = response();
    await sessions.issue(user, issuedResponse, NOW);
    const refresh = cookieValue(issuedResponse.cookies, 'cdn_refresh');
    const csrf = cookieValue(issuedResponse.cookies, 'cdn_csrf');

    await expect(
      sessions.refresh(
        cookieRequest(refresh, csrf, 'wrong-csrf'),
        response(),
        new Date(NOW.getTime() + 1000),
      ),
    ).rejects.toMatchObject({ code: 'AUTH_CSRF_INVALID', httpStatus: 403 });

    await expect(
      sessions.refresh(
        {
          headers: {
            cookie: 'cdn_refresh=' + refresh + '; cdn_csrf=' + csrf,
            origin: 'https://attacker.example',
          },
        } as Request,
        response(),
        new Date(NOW.getTime() + 1000),
      ),
    ).rejects.toMatchObject({ code: 'AUTH_CSRF_INVALID', httpStatus: 403 });
  });

  it('keeps production refresh HttpOnly, Secure and API-host-only', async () => {
    const config = createConfig();
    config.set('app.environment', 'production');
    const repository = new InMemoryIdentityRepository();
    const sessions = new SessionService(repository, new AccessTokenService(config), config);
    const target = response();
    await sessions.issue(await createUser(repository), target, NOW);
    const refresh = target.cookies.find(value => value.startsWith('cdn_refresh='))!;
    expect(refresh).toContain('HttpOnly');
    expect(refresh).toContain('Secure');
    expect(refresh).toContain('SameSite=Lax');
    expect(refresh).toContain('Path=/api/v1/auth');
    for (const cookie of target.cookies) expect(cookie).not.toMatch(/Domain=/i);
    expect(target.cookies.find(value => value.startsWith('cdn_csrf='))).toContain('Secure');
  });

  it('rejects expired refresh sessions even with matching CSRF', async () => {
    const repository = new InMemoryIdentityRepository();
    const sessions = createSessionService(repository);
    const target = response();
    await sessions.issue(await createUser(repository), target, NOW);
    await expect(sessions.refresh(cookieRequest(cookieValue(target.cookies, 'cdn_refresh'),
      cookieValue(target.cookies, 'cdn_csrf')), response(), new Date(NOW.getTime() + 2592000_000)))
      .rejects.toMatchObject({ code: 'AUTH_SESSION_EXPIRED' });
  });

  it('rejects an expired access token even when its signature is valid', async () => {
    const config = createConfig();
    const accessTokens = new AccessTokenService(config);
    const issued = accessTokens.issue('user-id', 'session-id', ['MEMBER'], NOW);

    expect(accessTokens.verify(issued.token, new Date(NOW.getTime() + 899_000))).not.toBeNull();
    expect(accessTokens.verify(issued.token, issued.expiresAt)).toBeNull();
  });
});

function createSessionService(repository: InMemoryIdentityRepository): SessionService {
  const config = createConfig();
  return new SessionService(repository, new AccessTokenService(config), config);
}

function createConfig(): ConfigService {
  return new ConfigService({
    app: {
      environment: 'test',
      corsOrigins: ['http://localhost:5173'],
    },
    auth: {
      accessSecret: 'local-access-secret-that-is-at-least-32-chars',
      accessTtlSeconds: 900,
      refreshSecret: 'local-refresh-secret-that-is-at-least-32-chars',
      refreshTtlSeconds: 2592000,
      refreshCookieName: 'cdn_refresh',
      csrfCookieName: 'cdn_csrf',
    },
  });
}

async function createUser(repository: InMemoryIdentityRepository): Promise<UserRecord> {
  return repository.createUser({
    email: 'session-user@example.com',
    displayName: 'Session User',
    passwordHash: null,
    status: 'ACTIVE',
    emailVerifiedAt: NOW,
  });
}

function response(): Response & { cookies: string[] } {
  const cookies: string[] = [];
  return {
    cookies,
    append(name: string, value: string) {
      if (name === 'Set-Cookie') cookies.push(value);
    },
  } as unknown as Response & { cookies: string[] };
}

function cookieRequest(refresh: string, csrf: string, headerCsrf = csrf): Request {
  return {
    headers: {
      cookie: 'cdn_refresh=' + refresh + '; cdn_csrf=' + csrf,
      origin: 'http://localhost:5173',
      'x-csrf-token': headerCsrf,
    },
  } as unknown as Request;
}

function cookieValue(cookies: string[], name: string): string {
  const cookie = cookies.find((item) => item.startsWith(name + '='));
  return cookie ? decodeURIComponent(cookie.slice(name.length + 1).split(';')[0]) : '';
}


describe('isolated VPS TEST absolute session window', () => {
  beforeEach(() => { jest.useFakeTimers(); jest.setSystemTime(NOW); });
  afterEach(() => { jest.useRealTimers(); });
  const deadline = NOW.getTime() + 600000;
  function scoped() {
    const config = createConfig();
    config.set('auth.testSessionDeadlineMs', deadline);
    config.set('auth.accessTtlSeconds', 600);
    const repository = new InMemoryIdentityRepository();
    const tokens = new AccessTokenService(config);
    return { config, repository, tokens, sessions: new SessionService(repository, tokens, config) };
  }
  it('persists the bootstrap deadline, bounds cookies and refresh at 590s never extends it', async () => {
    const { repository, sessions } = scoped();
    const user = await createUser(repository), first = response();
    const issued = await sessions.issue(user, first);
    expect((await repository.findSessionById(issued.sessionId))?.expiresAt.getTime()).toBe(deadline);
    expect(first.cookies.every(c => c.includes('Max-Age=600'))).toBe(true);
    jest.setSystemTime(NOW.getTime() + 590000);
    const target = response();
    const rotated = await sessions.refresh(cookieRequest(cookieValue(first.cookies, 'cdn_refresh'), cookieValue(first.cookies, 'cdn_csrf')), target);
    expect((await repository.findSessionById(rotated.sessionId))?.expiresAt.getTime()).toBe(deadline);
    expect(rotated.accessTokenExpiresAt.getTime()).toBe(deadline);
    expect(target.cookies.every(c => c.includes('Max-Age=10'))).toBe(true);
    await expect(sessions.authenticate(rotated.accessToken)).resolves.toMatchObject({ user: { id: user.id } });
    jest.setSystemTime(deadline);
    await expect(sessions.issue(user, response())).rejects.toMatchObject({ code: 'AUTH_SESSION_EXPIRED' });
    await expect(sessions.issue(user, response(), NOW)).rejects.toMatchObject({ code: 'AUTH_SESSION_EXPIRED' });
    await expect(sessions.refresh(cookieRequest(cookieValue(target.cookies, 'cdn_refresh'), cookieValue(target.cookies, 'cdn_csrf')), response())).rejects.toMatchObject({ code: 'AUTH_SESSION_EXPIRED' });
    await expect(sessions.authenticate(rotated.accessToken)).rejects.toMatchObject({ code: 'AUTH_SESSION_EXPIRED' });
  });
  it('rejects at the deadline even with an independently valid JWT and unexpired session', async () => {
    const { config, repository, tokens, sessions } = scoped();
    const user = await createUser(repository), target = response();
    const issued = await sessions.issue(user, target);
    config.set('auth.accessTtlSeconds', 900);
    const valid = tokens.issue(user.id, issued.sessionId, user.roles);
    const find = jest.spyOn(repository, 'findSessionById').mockResolvedValue({ ...(await repository.findSessionById(issued.sessionId))!, expiresAt: new Date(deadline + 900000) });
    find.mockClear();
    jest.setSystemTime(deadline);
    expect(tokens.verify(valid.token)).not.toBeNull();
    await expect(sessions.authenticate(valid.token)).rejects.toMatchObject({ code: 'AUTH_SESSION_EXPIRED' });
    expect(find).not.toHaveBeenCalled();
  });
  it('rejects a legacy session when deferred identity reads cross the deadline', async () => {
    const { config, repository, tokens, sessions } = scoped();
    const user = await createUser(repository), target = response();
    const issued = await sessions.issue(user, target);
    config.set('auth.accessTtlSeconds', 900);
    const valid = tokens.issue(user.id, issued.sessionId, user.roles);
    const legacy = { ...(await repository.findSessionById(issued.sessionId))!, expiresAt: new Date(deadline + 900000) };
    let release!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    jest.spyOn(repository, 'findSessionById').mockImplementation(async () => { await pending; return legacy; });
    jest.setSystemTime(deadline - 1);
    const authentication = sessions.authenticate(valid.token);
    const rejected = expect(authentication).rejects.toMatchObject({ code: 'AUTH_SESSION_EXPIRED' });
    jest.setSystemTime(deadline);
    expect(tokens.verify(valid.token)).not.toBeNull();
    release();
    await rejected;
  });
  it('late login receives only the remaining window and restart refresh cannot extend the old expiry', async () => {
    const { config, repository, sessions } = scoped();
    jest.setSystemTime(NOW.getTime() + 590500);
    const target = response(), issued = await sessions.issue(await createUser(repository), target);
    expect(target.cookies.every(c => c.includes('Max-Age=9;'))).toBe(true);
    config.set('auth.testSessionDeadlineMs', deadline + 600000);
    const rotated = await sessions.refresh(cookieRequest(cookieValue(target.cookies, 'cdn_refresh'), cookieValue(target.cookies, 'cdn_csrf')), response());
    expect((await repository.findSessionById(rotated.sessionId))?.expiresAt.getTime()).toBe(deadline);
    expect(issued.accessTokenExpiresAt.getTime()).toBe(deadline);
  });
  it('keeps ordinary production sliding refresh and cookie lifetime unchanged', async () => {
    const config = createConfig(); config.set('app.environment', 'production');
    const repository = new InMemoryIdentityRepository(), sessions = new SessionService(repository, new AccessTokenService(config), config);
    const user = await createUser(repository), first = response();
    const issued = await sessions.issue(user, first);
    jest.setSystemTime(NOW.getTime() + 590000);
    const target = response(), rotated = await sessions.refresh(cookieRequest(cookieValue(first.cookies, 'cdn_refresh'), cookieValue(first.cookies, 'cdn_csrf')), target);
    expect((await repository.findSessionById(rotated.sessionId))!.expiresAt.getTime()).toBe((await repository.findSessionById(issued.sessionId))!.expiresAt.getTime() + 590000);
    expect(target.cookies.every(c => c.includes('Max-Age=2592000'))).toBe(true);
  });
});
