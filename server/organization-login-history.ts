import { z } from 'zod';
import { fail } from '../library/errors.js';
import type { OrgStore } from '../library/organization/store.js';
import type { OrgUser } from '../library/organization/types.js';
import type { Change } from '../library/storage/types.js';

const MAX_ENTRIES = 20;
const history = z
  .array(
    z.strictObject({
      at: z.iso.datetime(),
      action: z.enum(['session.login', 'invitation.accept']),
    }),
  )
  .max(MAX_ENTRIES);
type SignIn = z.infer<typeof history>[number];

const pathFor = (id: string) => 'organization/login-history/' + z.uuid().parse(id) + '.json';

/** Only the callers' own authenticated identity or acceptIdentity may select this user. */
export async function readLoginHistory(store: OrgStore, user: OrgUser): Promise<SignIn[]> {
  const file = await store.root.read(pathFor(user.id));
  if (!file) return user.lastLoginAt ? [{ at: user.lastLoginAt, action: 'session.login' }] : [];
  try {
    return history.parse(JSON.parse(file.content));
  } catch {
    throw fail('STORAGE_ERROR', 'Could not read sign-in history.', 'Ask an administrator.');
  }
}

export async function recordSignIn(
  store: OrgStore,
  user: OrgUser,
  signIn: SignIn,
): Promise<Change> {
  const entries = [signIn, ...(await readLoginHistory(store, user))].slice(0, MAX_ENTRIES);
  return {
    type: 'write',
    path: pathFor(user.id),
    content: JSON.stringify(entries, null, 2) + '\n',
  };
}
