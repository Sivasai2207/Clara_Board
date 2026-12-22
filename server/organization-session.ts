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
export async function acceptIdentity(
  store: OrgStore,
  identity: GithubIdentity,
  requireInvitation = false,
): Promise<OrgUser> {
  for (let n = 0; n < 3; n++) {
    const s = await store.snapshot(),
      u = s.manifest.users.find((x) => x.githubId === identity.id);
    const now = store.env.clock.now().toISOString();
    if (
      !u ||
      u.status === 'SUSPENDED' ||
      (requireInvitation && u.status !== 'INVITED') ||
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
