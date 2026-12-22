import { fail, isClaraError } from '../library/errors.js';
import { activeUser } from '../library/organization/authz.js';
import { auditChange, type OrgStore, validateManifest } from '../library/organization/store.js';
import { MANIFEST, type OrgSnapshot, type OrgUser } from '../library/organization/types.js';
import type { GithubIdentity } from './organization-identity.js';
import { recordSignIn } from './organization-login-history.js';
export interface OrgSigned {
  id: string;
  version: number;
}
export const denied = () =>
  fail('NO_ACCESS', 'This account cannot access Clara.', 'Ask an administrator.');
// Keep the last 50 of the manifest's 500 account slots available for administrator invitations.
const AUTO_REGISTRATION_LIMIT = 450;
export const registrationFull =
  'Automatic registration is full. Ask an administrator for an invitation.';
export async function acceptIdentity(
  store: OrgStore,
  identity: GithubIdentity,
  mode: 'existing' | 'oauth' | 'invitation' = 'existing',
): Promise<OrgUser> {
  for (let n = 0; n < 3; n++) {
    const s = await store.snapshot();
    const now = store.env.clock.now().toISOString();
    let u = s.manifest.users.find((x) => x.githubId === identity.id);
    if (!u) {
      if (mode !== 'oauth') throw denied();
      if (s.manifest.users.length >= AUTO_REGISTRATION_LIMIT)
        throw fail('NO_ACCESS', registrationFull, 'Ask an administrator.');
      u = {
        id: crypto.randomUUID(),
        githubId: identity.id,
        login: identity.login,
        name: identity.name,
        role: 'USER',
        status: 'ACTIVE',
        authVersion: 1,
        createdAt: now,
      };
      s.manifest.users.push(u);
    }
    if (
      u.status === 'SUSPENDED' ||
      (mode === 'invitation' && u.status !== 'INVITED') ||
      (u.status === 'INVITED' && (!u.inviteExpires || u.inviteExpires <= now))
    )
      throw denied();
    const invited = u.status === 'INVITED';
    u.status = 'ACTIVE';
    u.login = identity.login;
    u.name = identity.name;
    const action = invited ? 'invitation.accept' : 'session.login';
    const history = await recordSignIn(store, u, { at: now, action });
    u.lastLoginAt = now;
    if (invited) {
      delete u.inviteExpires;
      u.authVersion++;
    }
    validateManifest(s.manifest, s.catalog);
    try {
      await store.root.commit(
        [
          { type: 'write', path: MANIFEST, content: JSON.stringify(s.manifest, null, 2) + '\n' },
          auditChange(store.env, u.id, action, u.id),
          history,
        ],
        'clara org: sign in',
        s.revision,
      );
      return u;
    } catch (e) {
      if (!isClaraError(e) || e.code !== 'CONFLICT' || n === 2) throw e;
    }
  }
  throw fail('CONFLICT', 'Could not complete sign-in.', 'Retry.');
}
export function sessionUser(s: OrgSnapshot, session: OrgSigned | undefined): OrgUser {
  if (!session || typeof session.id !== 'string' || !Number.isInteger(session.version))
    throw fail('NOT_SIGNED_IN', 'Sign in to Clara.', 'Use GitHub sign-in.');
  const user = activeUser(s, session.id);
  if (user.authVersion !== session.version)
    throw fail('NOT_SIGNED_IN', 'Your session has ended.', 'Sign in again.');
  return user;
}
