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
const record = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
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
  diagnose: (stage: string, httpStatus?: number) => void = () => {},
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
  function rejected(stage: string, httpStatus?: number) {
    diagnose(stage, httpStatus);
    return unavailable();
  }
  async function parseResponse(response: Response, stage: string) {
    let value: unknown;
    try {
      value = await response.json();
    } catch {
      throw rejected(stage);
    }
    const result = record(value);
    if (!result) throw rejected(stage);
    return result;
  }
  function sameRepo(value: Record<string, unknown> | undefined): boolean {
    return (
      (typeof value?.id === 'string' || typeof value?.id === 'number') &&
      String(value.id) === options.repoId &&
      typeof value.full_name === 'string' &&
      value.full_name.toLowerCase() === repo.toLowerCase()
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
      throw rejected('TOKEN_NETWORK');
    }
    if (!res.ok) throw rejected('TOKEN_HTTP', res.status);
    const answer = await parseResponse(res, 'TOKEN_JSON');
    const issued = answer.token;
    const until = typeof answer.expires_at === 'string' ? Date.parse(answer.expires_at) : NaN;
    if (typeof issued !== 'string' || !issued || !Number.isFinite(until) || until <= now() + 60000)
      throw rejected('TOKEN_VALUE_OR_EXPIRY');
    const permissions = record(answer.permissions);
    if (
      permissions?.contents !== 'write' ||
      permissions.metadata !== 'read' ||
      Object.keys(permissions).some((p) => p !== 'contents' && p !== 'metadata')
    )
      throw rejected('TOKEN_PERMISSIONS');
    // GitHub may omit repositories when not included in the token response. When
    // present the list must agree with the single immutable ID requested above.
    if (answer.repositories !== undefined) {
      const listed = Array.isArray(answer.repositories)
        ? record(answer.repositories[0])
        : undefined;
      if (
        !Array.isArray(answer.repositories) ||
        answer.repositories.length !== 1 ||
        !sameRepo(listed)
      )
        throw rejected('TOKEN_REPOSITORIES');
    }
    cached = { token: issued, until };
    return issued;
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
      let res: Response;
      try {
        res = await request(api + '/repos/' + repo, {
          headers: headers(t),
          redirect: 'error',
          cache: 'no-store',
        });
      } catch {
        throw rejected('REPOSITORY_NETWORK');
      }
      if (!res.ok) {
        if (res.status === 401) cached = undefined;
        throw rejected('REPOSITORY_HTTP', res.status);
      }
      const info = await parseResponse(res, 'REPOSITORY_JSON');
      if (!sameRepo(info)) throw rejected('REPOSITORY_IDENTITY');
      if (info.private !== true) throw rejected('REPOSITORY_VISIBILITY');
      // Metadata's permissions.push is a repository-role indicator. Storage
      // authority comes only from the exact installation token grant above.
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
