import { useEffect, useRef, useState } from 'preact/hooks';
import { Dialog } from '../../components/dialog.js';
import { Button, EmptyState, Field } from '../../components/ui.js';
import { type Candidate, encode, orgRequest, type Roster, useResource } from './api.js';
import {
  Badge,
  FormModal,
  type FormSpec,
  Heading,
  Load,
  mutation,
  Person,
  Search,
  Table,
} from './parts.js';

interface MembersProps {
  base: string;
  title: string;
  description?: string;
  workspace?: boolean;
  orgAdmin?: boolean;
  scopeId?: string;
}
export function Members(props: MembersProps) {
  return <ScopedMembers key={props.base} {...props} />;
}
function ScopedMembers({
  base,
  title,
  description,
  workspace = false,
  orgAdmin = false,
  scopeId,
}: MembersProps) {
  const [refresh, setRefresh] = useState(0);
  const [offset, setOffset] = useState(0);
  const [search, setSearch] = useState('');
  const q = search.trim().toLowerCase();
  const r = useResource<Roster>(
    base + '/members?limit=50&offset=' + offset + '&q=' + encode(q),
    refresh,
  );
  const lastOffset = r.data && Math.floor(Math.max(0, r.data.total - 1) / 50) * 50;
  const pastEnd = lastOffset !== undefined && offset > lastOffset;
  useEffect(() => {
    if (lastOffset !== undefined && offset > lastOffset) setOffset(lastOffset);
  }, [offset, lastOffset]);
  const [add, setAdd] = useState(false);
  const [login, setLogin] = useState('');
  const [candidates, setCandidates] = useState<Candidate[]>([]);
  const [chosen, setChosen] = useState<Candidate>();
  const [newUser, setNewUser] = useState('');
  const lookupSequence = useRef(0);
  const [role, setRole] = useState('MEMBER');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [shareInvite, setShareInvite] = useState(false);
  const [copyNotice, setCopyNotice] = useState('');
  const signInLink = new URL('/', location.origin).href;
  async function copyInviteLink() {
    try {
      await navigator.clipboard.writeText(signInLink);
      setCopyNotice('Link copied.');
    } catch {
      setCopyNotice('Copy the link from the field below.');
    }
  }
  const [spec, setSpec] = useState<FormSpec>();
  const close = () => {
    if (!busy) {
      lookupSequence.current++;
      setAdd(false);
      setLogin('');
      setCandidates([]);
      setChosen(undefined);
      setNewUser('');
      setRole('MEMBER');
      setError('');
    }
  };
  const find = async () => {
    if (busy || !login.trim()) return;
    const enteredLogin = login.trim();
    const seq = ++lookupSequence.current;
    setBusy(true);
    setError('');
    setChosen(undefined);
    setNewUser('');
    setCandidates([]);
    try {
      const result = await orgRequest<Candidate[]>(
        base + '/member-candidates?login=' + encode(enteredLogin),
      );
      if (seq !== lookupSequence.current) return;
      setCandidates(result);
      if (result.length === 1) setChosen(result[0]);
      if (!result.length) {
        if (orgAdmin && scopeId) {
          setRole('MEMBER');
          setNewUser(enteredLogin);
        } else setError('No active organization account matches that GitHub login.');
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Lookup failed.');
    } finally {
      setBusy(false);
    }
  };
  const save = async () => {
    if (!chosen && !(newUser && orgAdmin && scopeId)) return;
    setBusy(true);
    setError('');
    try {
      setShareInvite(false);
      setCopyNotice('');
      if (chosen) {
        await orgRequest(base + '/members/' + encode(chosen.id), 'PUT', { role });
        setNotice('Access granted.');
      } else if (newUser && orgAdmin && scopeId) {
        await orgRequest('/api/organization/users', 'POST', {
          githubLogin: newUser,
          role: 'USER',
          requireNew: true,
          projectIds: workspace ? [] : [scopeId],
          workspaceIds: workspace ? [scopeId] : [],
        });
        setNotice('User added. Access activates at their first GitHub sign-in.');
        setShareInvite(true);
      }
      setAdd(false);
      setLogin('');
      setCandidates([]);
      setChosen(undefined);
      setNewUser('');
      setRole('MEMBER');
      setRefresh((n) => n + 1);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not grant access.');
    } finally {
      setBusy(false);
    }
  };
  const place = workspace ? 'workspace' : 'project';
  return (
    <div class="org-member-page">
      <Heading
        title={title}
        {...(description ? { description } : {})}
        actions={
          r.data?.canGrant && (
            <Button kind="primary" onClick={() => setAdd(true)}>
              Add people
            </Button>
          )
        }
      />
      {notice && (
        <p role="status" class="org-notice">
          {notice}
        </p>
      )}
      {shareInvite && (
        <section class="org-surface" aria-label="Share the sign-in link">
          <p>Share this link with the invited person. It does not grant access by itself.</p>
          <Field id="scope-sign-in-link" label="Clara sign-in link">
            <input id="scope-sign-in-link" class="input" value={signInLink} readOnly />
          </Field>
          <Button onClick={() => void copyInviteLink()}>Copy sign-in link</Button>
          {copyNotice && <p role="status">{copyNotice}</p>}
        </section>
      )}
      <section class="org-surface">
        <div class="org-section-heading">
          <h2>{workspace ? 'Workspace access' : 'Project roster'}</h2>
          <Search
            value={search}
            onChange={(value) => {
              if (q !== value.trim().toLowerCase()) setOffset(0);
              setSearch(value);
            }}
            label="Search members"
          />
        </div>
        {!r.data || pastEnd ? (
          <Load error={r.error} retry={r.retry} />
        ) : (
          <>
            {r.data.canGrant && (
              <p class="org-muted">
                Use the actions beside each direct member to edit their role or remove access.
                Inherited access is managed where it was granted.
              </p>
            )}
            <Table
              heads={['Person', 'Role', 'Access source', 'Status', 'Actions']}
              rows={r.data.members.map((m) => {
                const global = m.role === 'OWNER' || m.role === 'ADMIN';
                const source = global
                  ? 'From organization role'
                  : m.access === 'DIRECT'
                    ? m.inherited
                      ? 'Direct + inherited'
                      : 'Direct'
                    : workspace
                      ? 'From project access'
                      : 'From workspace role';
                const editRole = r.data?.canGrantManager && m.canEditDirectRole && m.directRole;
                const memberUrl = base + '/members/' + encode(m.id);
                return [
                  <Person name={m.name} login={m.login} />,
                  <div>
                    <Badge>{m.role}</Badge>
                    {!global && m.directRole && m.directRole !== m.role && (
                      <p class="org-muted">Direct role: {m.directRole}</p>
                    )}
                  </div>,
                  source,
                  <Badge>{m.inviteExpired ? 'Invitation expired' : m.status}</Badge>,
                  editRole || m.canRemoveDirectAccess || (orgAdmin && m.role !== 'OWNER') ? (
                    <div class="org-actions">
                      {editRole && (
                        <Button
                          size="sm"
                          onClick={() =>
                            setSpec({
                              title: 'Edit direct role',
                              description: m.inherited
                                ? 'Change ' +
                                  m.name +
                                  "'s direct role. Their inherited access will not change."
                                : 'Change ' + m.name + "'s role in this " + place + '.',
                              label: 'Save role',
                              fields: [
                                {
                                  id: 'role',
                                  label: 'Role',
                                  initial: editRole,
                                  options: [
                                    { value: 'MEMBER', label: 'Member' },
                                    { value: 'MANAGER', label: 'Manager' },
                                  ],
                                },
                              ],
                              submit: mutation(memberUrl, 'PUT', (v) => ({ role: v.role })),
                            })
                          }
                        >
                          Edit role
                        </Button>
                      )}
                      {m.canRemoveDirectAccess && (
                        <Button
                          size="sm"
                          kind="danger"
                          onClick={() =>
                            setSpec({
                              title: 'Remove from ' + place,
                              description: m.inherited
                                ? 'Remove ' +
                                  m.name +
                                  "'s direct access? Their inherited access, assignments, history and logged time will remain."
                                : 'Remove ' +
                                  m.name +
                                  "'s direct access to this " +
                                  place +
                                  '? Existing assignments, history and logged time will remain. Separate grants may still apply.',
                              fields: [],
                              danger: true,
                              label: 'Remove access',
                              submit: mutation(memberUrl, 'DELETE', () => ({})),
                            })
                          }
                        >
                          Remove from {place}
                        </Button>
                      )}
                      {orgAdmin && m.role !== 'OWNER' && (
                        <a
                          class="button button-secondary"
                          href={'/#/organization/people/' + encode(m.id)}
                          title="Manage organization role and all project access"
                        >
                          Manage user
                        </a>
                      )}
                    </div>
                  ) : (
                    <span class="org-muted">
                      {global
                        ? 'Managed in organization People'
                        : m.access !== 'DIRECT'
                          ? 'Managed at the source'
                          : 'No permission to change this grant'}
                    </span>
                  ),
                ];
              })}
              empty={q ? 'No matching members' : 'No people have access'}
            />
            <div class="org-actions">
              <Button
                size="sm"
                disabled={!offset}
                onClick={() => setOffset((v) => Math.max(0, v - 50))}
              >
                Previous
              </Button>
              <Button
                size="sm"
                disabled={offset + r.data.members.length >= r.data.total}
                onClick={() => setOffset((v) => v + 50)}
              >
                Next
              </Button>
            </div>
            {!r.data.canGrant && (
              <p class="org-muted">Only authorized administrators or managers can change access.</p>
            )}
          </>
        )}
      </section>
      <Dialog
        open={add}
        title="Add people"
        onClose={close}
        footer={
          <>
            <Button disabled={busy} onClick={close}>
              Cancel
            </Button>
            <Button
              kind="primary"
              disabled={busy || (!chosen && !newUser)}
              onClick={() => void save()}
            >
              {busy ? 'Working…' : newUser ? 'Invite and grant access' : 'Grant access'}
            </Button>
          </>
        }
      >
        <p class="org-muted">
          Find a user by their exact GitHub username. Access applies only to this {place}.
          {orgAdmin && ' You can also invite a new account if no match exists.'}
        </p>
        <Field id="org-member-login" label="GitHub login">
          <input
            id="org-member-login"
            class="input"
            value={login}
            disabled={busy}
            onInput={(e) => {
              lookupSequence.current++;
              setLogin(e.currentTarget.value);
              setChosen(undefined);
              setNewUser('');
              setCandidates([]);
              setError('');
            }}
          />
        </Field>
        <Button disabled={busy || !login.trim()} onClick={() => void find()}>
          Find account
        </Button>
        {candidates.map((c) => (
          <label class="org-candidate" key={c.id}>
            <input
              type="radio"
              name="candidate"
              checked={chosen?.id === c.id}
              onChange={() => setChosen(c)}
            />
            <Person name={c.name} login={c.login} />
          </label>
        ))}
        {newUser && (
          <p class="org-muted">
            No matching organization user. Invite this GitHub account as a user and grant Member
            access to this {place} only. Share the Clara sign-in link separately.
          </p>
        )}
        {chosen && (
          <Field
            id="org-member-role"
            label="Membership role"
            hint="Managers can grant ordinary scoped access; only organization administrators can create projects."
          >
            <select
              id="org-member-role"
              class="select"
              value={role}
              onChange={(e) => setRole(e.currentTarget.value)}
            >
              <option value="MEMBER">Member</option>
              {r.data?.canGrantManager && <option value="MANAGER">Manager</option>}
            </select>
          </Field>
        )}
        {error && (
          <p role="alert" class="field-message">
            {error}
          </p>
        )}
      </Dialog>
      <FormModal
        spec={spec}
        close={() => setSpec(undefined)}
        done={() => {
          setSpec(undefined);
          setRefresh((v) => v + 1);
          setNotice('Access updated.');
        }}
      />
      {!r.data && r.error?.includes('access') && (
        <EmptyState title="Access is not available">
          Return to your workspace list to select an authorized project.
        </EmptyState>
      )}
    </div>
  );
}
