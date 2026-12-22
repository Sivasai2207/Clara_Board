import { generateKeyPairSync } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { githubIdentityProvider } from '../../../server/organization-identity.js';

const api = 'https://api.example.invalid';
const repo = 'fixture/Clara_Data_Test';
const now = Date.parse('2026-12-21T00:00:00.000Z');
const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const options = {
  ownerGithubId: '101',
  repoId: '4242',
  appId: '55',
  installationId: '77',
  privateKey: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
};
const goodToken = {
  token: 'synthetic-fixture',
  expires_at: new Date(now + 3600000).toISOString(),
  permissions: { contents: 'write', metadata: 'read' },
  repositories: [{ id: 4242, full_name: repo }],
};
const goodRepo = { id: 4242, full_name: repo, private: true, permissions: { push: false } };
function setup(
  issued: () => Response = () => Response.json(goodToken),
  meta: () => Response = () => Response.json(goodRepo),
) {
  const drain = vi.fn();
  const request = vi.fn<typeof fetch>(async (input, init) => {
    expect(init?.redirect).toBe('error');
    if (input === api + '/app/installations/77/access_tokens') {
      expect(init?.method).toBe('POST');
      expect(JSON.parse(String(init?.body))).toEqual({
        repository_ids: [4242],
        permissions: { contents: 'write', metadata: 'read' },
      });
      return issued();
    }
    expect(input).toBe(api + '/repos/' + repo);
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer synthetic-fixture');
    return meta();
  });
  let time = now;
  return {
    provider: githubIdentityProvider(api, repo, options, request, () => time, drain),
    request,
    drain,
    advance: (delta: number) => {
      time += delta;
    },
  };
}
describe('organization installation storage verification', () => {
  it('uses the scoped installation grant, not repository-role push; coalesces token loads', async () => {
    const f = setup();
    expect(await Promise.all([f.provider.storageToken(), f.provider.storageToken()])).toEqual([
      goodToken.token,
      goodToken.token,
    ]);
    expect(f.request.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1);
    expect(f.request.mock.calls.filter(([, init]) => init?.method !== 'POST')).toHaveLength(2);
    expect(f.drain).not.toHaveBeenCalled();
    f.advance(3550000);
    await expect(f.provider.storageToken()).rejects.toMatchObject({ code: 'STORAGE_ERROR' });
    expect(f.request.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(2);
  });
  it.each([
    [{ permissions: { contents: 'read', metadata: 'read' } }, 'TOKEN_PERMISSIONS'],
    [{ permissions: { contents: 'write' } }, 'TOKEN_PERMISSIONS'],
    [{ permissions: { contents: 'write', metadata: 'write' } }, 'TOKEN_PERMISSIONS'],
    [
      { permissions: { contents: 'write', metadata: 'read', administration: 'write' } },
      'TOKEN_PERMISSIONS',
    ],
    [{ token: '' }, 'TOKEN_VALUE_OR_EXPIRY'],
    [{ expires_at: new Date(now).toISOString() }, 'TOKEN_VALUE_OR_EXPIRY'],
    [{ repositories: [{ id: 44, full_name: repo }] }, 'TOKEN_REPOSITORIES'],
    [{ repositories: [{ id: 4242 }] }, 'TOKEN_REPOSITORIES'],
    [{ repositories: [goodRepo, goodRepo] }, 'TOKEN_REPOSITORIES'],
  ])('rejects invalid token shape/scope %j', async (override, diagnostic) => {
    const f = setup(() => Response.json({ ...goodToken, ...override }));
    await expect(f.provider.storageToken()).rejects.toMatchObject({ code: 'STORAGE_ERROR' });
    expect(f.request).toHaveBeenCalledTimes(1);
    expect(f.drain).toHaveBeenCalledWith(diagnostic, undefined);
  });
  it.each([
    [{ private: false }, 'REPOSITORY_VISIBILITY'],
    [{ id: 99 }, 'REPOSITORY_IDENTITY'],
    [{ full_name: 'fixture/Clara_Data' }, 'REPOSITORY_IDENTITY'],
  ])('rejects incompatible private repo metadata %j', async (override, diagnostic) => {
    const f = setup(undefined, () => Response.json({ ...goodRepo, ...override }));
    await expect(f.provider.storageToken()).rejects.toMatchObject({ code: 'STORAGE_ERROR' });
    expect(f.drain).toHaveBeenCalledWith(diagnostic, undefined);
  });
  it.each([401, 403, 404, 429, 500])(
    'reports sanitized provider HTTP %s by stage',
    async (status) => {
      const issue = setup(() => new Response('sensitive provider body', { status }));
      await expect(issue.provider.storageToken()).rejects.toMatchObject({ code: 'STORAGE_ERROR' });
      expect(issue.drain.mock.calls).toEqual([['TOKEN_HTTP', status]]);
      const meta = setup(undefined, () => new Response('sensitive provider body', { status }));
      await expect(meta.provider.storageToken()).rejects.toMatchObject({ code: 'STORAGE_ERROR' });
      expect(meta.drain.mock.calls).toEqual([['REPOSITORY_HTTP', status]]);
    },
  );
  it('rejects malformed provider bodies and does not emit their content', async () => {
    const f = setup(() => new Response('provider details'));
    await expect(f.provider.storageToken()).rejects.toMatchObject({ code: 'STORAGE_ERROR' });
    expect(f.drain.mock.calls).toEqual([['TOKEN_JSON', undefined]]);
  });
  it('rejects invalid PEM before contacting provider', () => {
    const request = vi.fn<typeof fetch>();
    expect(() =>
      githubIdentityProvider(api, repo, { ...options, privateKey: 'invalid' }, request),
    ).toThrow('Invalid GitHub App private key');
    expect(request).not.toHaveBeenCalled();
  });
});
