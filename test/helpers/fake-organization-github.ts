import { generateKeyPairSync, verify } from 'node:crypto';
import type { OrgManifest } from '../../library/organization/types.js';
import { fakeGitHub } from './fake-github.js';
export function fakeOrganizationGitHub(origin = 'https://clara.example.invalid') {
  const github = fakeGitHub();
  const repo = 'fixture/Clara_Data_Test';
  const ownerId = crypto.randomUUID(),
    adminId = crypto.randomUUID(),
    aliceId = crypto.randomUUID(),
    bobId = crypto.randomUUID(),
    chenId = crypto.randomUUID();
  const date = '2026-01-01T00:00:00.000Z';
  const people = [
    {
      id: ownerId,
      githubId: '101',
      login: 'owner',
      name: 'Sai Owner',
      role: 'OWNER' as const,
      status: 'ACTIVE' as const,
      authVersion: 0,
      createdAt: date,
    },
    {
      id: adminId,
      githubId: '102',
      login: 'admin',
      name: 'Alex Admin',
      role: 'ADMIN' as const,
      status: 'ACTIVE' as const,
      authVersion: 0,
      createdAt: date,
    },
    {
      id: aliceId,
      githubId: '103',
      login: 'alice',
      name: 'Alice',
      role: 'USER' as const,
      status: 'ACTIVE' as const,
      authVersion: 0,
      createdAt: date,
    },
    {
      id: bobId,
      githubId: '104',
      login: 'bob',
      name: 'Bob',
      role: 'USER' as const,
      status: 'ACTIVE' as const,
      authVersion: 0,
      createdAt: date,
    },
    {
      id: chenId,
      githubId: '105',
      login: 'chen',
      name: 'Chen',
      role: 'USER' as const,
      status: 'ACTIVE' as const,
      authVersion: 0,
      createdAt: date,
    },
  ];
  const manifest: OrgManifest = {
    version: 3,
    id: crypto.randomUUID(),
    name: 'Clara Test Organization',
    timezone: 'America/New_York',
    ownerId,
    users: people,
    workspaces: [],
    projectWorkspaces: {},
    grants: [],
    teams: [],
    memberships: [],
    credentials: [],
    receipts: {},
    createdAt: date,
  };
  github.repo(
    repo,
    {
      'README.md': 'Synthetic test fixture',
      'workspace.json': JSON.stringify({ version: 1, projects: [], requests: [] }),
      'organization/manifest.json': JSON.stringify(manifest),
    },
    { private: true },
  );
  // Only installation identity has storage rights; every human has zero data-repo permissions.
  const installation = github.user({
    login: 'clara-fixture-app',
    id: 999,
    read: [],
    write: [repo],
  });
  const humans = new Map(
    people.map((p) => [
      p.login,
      {
        id: Number(p.githubId),
        login: p.login,
        name: p.name,
        token: github.user({
          id: Number(p.githubId),
          login: p.login,
          name: p.name,
          read: [],
          write: [],
        }),
      },
    ]),
  );
  for (const [login, id] of [
    ['dana', 106],
    ['outsider', 107],
    ['directory-invite', 108],
  ] as const)
    humans.set(login, {
      id,
      login,
      name: login,
      token: github.user({ id, login, read: [], write: [] }),
    });
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const history: { path: string; kind: string }[] = [];
  const fetcher: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const auth = new Headers(init?.headers).get('authorization') ?? '';
    const path = url.pathname;
    if (path === '/app/installations/77/access_tokens') {
      history.push({ path, kind: 'jwt' });
      const [, payload, signature] = auth.slice(7).split('.');
      const unsigned = auth.slice(7).split('.').slice(0, 2).join('.');
      const claims = JSON.parse(Buffer.from(payload ?? '', 'base64url').toString()) as {
        iss: string;
      };
      const body = JSON.parse(String(init?.body));
      if (
        !verify(
          'RSA-SHA256',
          Buffer.from(unsigned),
          publicKey,
          Buffer.from(signature ?? '', 'base64url'),
        ) ||
        claims.iss !== '55' ||
        body.repository_ids?.[0] !== 4242 ||
        body.permissions?.contents !== 'write' ||
        body.permissions?.metadata !== 'read' ||
        body.repository_ids.length !== 1 ||
        Object.keys(body.permissions).length !== 2
      )
        return new Response(null, { status: 403 });
      return Response.json({
        token: installation,
        expires_at: new Date(Date.now() + 3600000).toISOString(),
        permissions: { contents: 'write', metadata: 'read' },
        repositories: [{ full_name: repo, id: 4242 }],
      });
    }
    if (path.startsWith('/users/')) {
      const user = humans.get(path.slice(7));
      return auth === 'Bearer ' + installation && user
        ? Response.json({ id: user.id, login: user.login, name: user.name })
        : new Response(null, { status: 404 });
    }
    if (path.startsWith('/repos/')) {
      history.push({
        path,
        kind: auth === 'Bearer ' + installation ? 'installation' : 'unexpected',
      });
      if (auth !== 'Bearer ' + installation) return new Response(null, { status: 403 });
      if (path === '/repos/' + repo)
        return Response.json({
          id: 4242,
          full_name: repo,
          private: true,
          permissions: { push: false, pull: true },
        });
    }
    return github.fetch(
      path === '/login/oauth/access_token' ? 'https://github.com' + path : url,
      init,
    );
  };
  const env = {
    CLARA_MODE: 'organization',
    CLARA_OWNER_GITHUB_ID: '101',
    CLARA_URL: origin,
    CLARA_REPO: repo,
    CLARA_REPO_ID: '4242',
    GITHUB_APP_ID: '55',
    GITHUB_APP_INSTALLATION_ID: '77',
    GITHUB_APP_PRIVATE_KEY: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    GITHUB_CLIENT_ID: github.oauth.clientId,
    GITHUB_CLIENT_SECRET: github.oauth.clientSecret,
    CLARA_SECRET: 'test-only-'.repeat(6),
  };
  return {
    github,
    repo,
    env,
    fetcher,
    humans,
    history,
    ownerId,
    adminId,
    aliceId,
    bobId,
    chenId,
    manifest,
  };
}
