import { createPrivateKey, sign } from 'node:crypto';
import { fail } from '../library/errors.js';
export interface OrgOptions {
  ownerGithubId: string;
  repoId: string;
  appId: string;
  installationId: string;
  privateKey: string;
}
export interface GithubIdentity {
  id: string;
  login: string;
  name: string;
}
const headers = (token?: string) => ({
  accept: 'application/vnd.github+json',
  'x-github-api-version': '2022-11-28',
  ...(token ? { authorization: 'Bearer ' + token } : {}),
});
const unavailable = () =>
  fail(
    'STORAGE_ERROR',
    'Clara could not verify GitHub connectivity.',
    'Verify the private GitHub App installation and try again.',
  );
const deny = () => fail('NO_ACCESS', 'This account cannot access Clara.', 'Ask an administrator.');
function identity(value: unknown): GithubIdentity {
  const v = value as { id: unknown; login: unknown; name?: unknown };
  if (
    !v ||
    !Number.isSafeInteger(v.id) ||
    Number(v.id) <= 0 ||
    typeof v.login !== 'string' ||
    !/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/.test(v.login)
  )
    throw deny();
  return {
    id: String(v.id),
    login: v.login,
    name: (typeof v.name === 'string' && v.name.trim() ? v.name.trim() : v.login).slice(0, 160),
  };
}
export function githubIdentityProvider(
  api: string,
  repo: string,
  options: OrgOptions,
  request: typeof fetch,
  now: () => number = Date.now,
) {
  let key: ReturnType<typeof createPrivateKey>;
  try {
    key = createPrivateKey(options.privateKey.replace(/\\n/g, '\n'));
    if (key.asymmetricKeyType !== 'rsa') throw Error();
  } catch {
    throw fail(
      'INVALID_INPUT',
      'Invalid GitHub App private key.',
      'Set the private PEM in the host secrets.',
    );
  }
  let cached: { token: string; until: number } | undefined;
  let inFlight: Promise<string> | undefined;
  async function exchange(): Promise<string> {
    const seconds = Math.floor(now() / 1000);
    const enc = (x: unknown) => Buffer.from(JSON.stringify(x)).toString('base64url');
    const unsigned =
      enc({ alg: 'RS256', typ: 'JWT' }) +
      '.' +
      enc({ iat: seconds - 60, exp: seconds + 540, iss: options.appId });
    const jwt =
      unsigned + '.' + sign('RSA-SHA256', Buffer.from(unsigned), key).toString('base64url');
    let res: Response;
    try {
      res = await request(api + '/app/installations/' + options.installationId + '/access_tokens', {
        method: 'POST',
        headers: { ...headers(jwt), 'content-type': 'application/json' },
        body: JSON.stringify({
          repository_ids: [Number(options.repoId)],
          permissions: { contents: 'write', metadata: 'read' },
        }),
        redirect: 'error',
        cache: 'no-store',
      });
    } catch {
      throw unavailable();
    }
    if (!res.ok) throw unavailable();
    const answer = (await res.json()) as {
      token?: string;
      expires_at?: string;
      permissions?: Record<string, string>;
      repositories?: { full_name: string; id?: number }[];
    };
    const until = Date.parse(answer.expires_at ?? '');
    if (
      typeof answer.token !== 'string' ||
      !Number.isFinite(until) ||
      until <= now() + 60000 ||
      answer.permissions?.contents !== 'write' ||
      Object.keys(answer.permissions ?? {}).some((p) => p !== 'contents' && p !== 'metadata')
    )
      throw unavailable();
    // Repository name is not enough: verify the exact owner/name and require private metadata.
    if (
      answer.repositories &&
      (answer.repositories.length !== 1 ||
        answer.repositories[0]?.full_name.toLowerCase() !== repo.toLowerCase() ||
        String(answer.repositories[0]?.id) !== options.repoId)
    )
      throw unavailable();
    cached = { token: answer.token, until };
    return answer.token;
  }
  async function token(): Promise<string> {
    if (cached && cached.until > now() + 60000) return cached.token;
    inFlight ??= exchange().finally(() => {
      inFlight = undefined;
    });
    return inFlight;
  }
  async function get(path: string, token?: string): Promise<unknown> {
    let r: Response;
    try {
      r = await request(api + path, {
        headers: headers(token),
        redirect: 'error',
        cache: 'no-store',
      });
    } catch {
      throw unavailable();
    }
    if (r.status === 401 || r.status === 404) throw deny();
    if (!r.ok) throw unavailable();
    return r.json();
  }
  return {
    async storageToken() {
      const t = await token();
      const info = (await get('/repos/' + repo, t)) as {
        id?: number;
        private?: boolean;
        full_name?: string;
        permissions?: { push?: boolean };
      };
      if (
        info.private !== true ||
        String(info.id) !== options.repoId ||
        info.full_name?.toLowerCase() !== repo.toLowerCase() ||
        info.permissions?.push === false
      )
        throw unavailable();
      return t;
    },
    async current(oauthToken: string) {
      return identity(await get('/user', oauthToken));
    },
    async resolve(login: string) {
      if (!/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/.test(login))
        throw fail('INVALID_INPUT', 'Invalid GitHub login.', 'Enter a GitHub username.');
      return identity(await get('/users/' + encodeURIComponent(login), await token()));
    },
  };
}
