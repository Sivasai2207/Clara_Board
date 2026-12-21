import { useState } from 'preact/hooks';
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
export function Members({
  base,
  title,
  description,
  workspace = false,
}: {
  base: string;
  title: string;
  description?: string;
  workspace?: boolean;
}) {
  const [refresh, setRefresh] = useState(0);
  const [offset, setOffset] = useState(0);
  const r = useResource<Roster>(base + '/members?limit=50&offset=' + offset, refresh);
  const [search, setSearch] = useState('');
  const [add, setAdd] = useState(false);
  const [login, setLogin] = useState('');
  const [candidates, setCandidates] = useState<Candidate[]>([]);
  const [chosen, setChosen] = useState<Candidate>();
  const [role, setRole] = useState('MEMBER');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [spec, setSpec] = useState<FormSpec>();
  const close = () => {
    if (!busy) {
      setAdd(false);
      setLogin('');
      setCandidates([]);
      setChosen(undefined);
      setRole('MEMBER');
      setError('');
    }
  };
  const find = async () => {
    if (!login.trim()) return;
    setBusy(true);
    setError('');
    setChosen(undefined);
    setCandidates([]);
    try {
      const result = await orgRequest<Candidate[]>(
        base + '/member-candidates?login=' + encode(login.trim()),
      );
      setCandidates(result);
      if (result.length === 1) setChosen(result[0]);
      if (!result.length) setError('No active organization account matches that GitHub login.');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Lookup failed.');
    } finally {
      setBusy(false);
    }
  };
  const save = async () => {
    if (!chosen) return;
    setBusy(true);
    setError('');
    try {
      await orgRequest(base + '/members/' + encode(chosen.id), 'PUT', { role });
      setNotice('Access granted.');
      setAdd(false);
      setLogin('');
      setCandidates([]);
      setChosen(undefined);
      setRole('MEMBER');
      setRefresh((n) => n + 1);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not grant access.');
    } finally {
      setBusy(false);
    }
  };
  const rows =
    r.data?.members.filter((m) =>
      [m.name, m.login, m.role, m.access].join(' ').toLowerCase().includes(search.toLowerCase()),
    ) ?? [];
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
      {!r.data ? (
        <Load error={r.error} retry={r.retry} />
      ) : (
        <section class="org-surface">
          <div class="org-section-heading">
            <h2>{workspace ? 'Workspace access' : 'Project roster'}</h2>
            <Search value={search} onChange={setSearch} label="Search members" />
          </div>
          <Table
            heads={['Person', 'Role', 'Access source', 'Status', 'Actions']}
            rows={rows.map((m) => [
              <Person name={m.name} login={m.login} />,
              <Badge>{m.role}</Badge>,
              m.access === 'INHERITED' ? 'Inherited' : 'Direct',
              <Badge>{m.status}</Badge>,
              r.data?.canGrant &&
              m.access === 'DIRECT' &&
              ['MEMBER', 'MANAGER'].includes(m.role) ? (
                <div class="org-actions">
                  {r.data?.canGrantManager && (
                    <Button
                      size="sm"
                      onClick={() =>
                        setSpec({
                          title: 'Change access role',
                          description: `Change ${m.name}'s direct membership.`,
                          fields: [
                            {
                              id: 'role',
                              label: 'Role',
                              initial: m.role,
                              options: [
                                { value: 'MEMBER', label: 'Member' },
                                { value: 'MANAGER', label: 'Manager' },
                              ],
                            },
                          ],
                          submit: mutation(base + '/members/' + encode(m.id), 'PUT', (v) => ({
                            role: v.role,
                          })),
                        })
                      }
                    >
                      Change role
                    </Button>
                  )}
                  <Button
                    size="sm"
                    kind="danger"
                    onClick={() =>
                      setSpec({
                        title: 'Remove direct access',
                        description: `Remove ${m.name}'s direct membership? Existing assignments, history and logged time remain. Inherited access or separate project grants can still apply.`,
                        fields: [],
                        danger: true,
                        label: 'Remove access',
                        submit: mutation(base + '/members/' + encode(m.id), 'DELETE', () => ({})),
                      })
                    }
                  >
                    Remove
                  </Button>
                </div>
              ) : (
                <span class="org-muted">—</span>
              ),
            ])}
            empty={search ? 'No matching members' : 'No direct memberships'}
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
              disabled={r.data.members.length < 50}
              onClick={() => setOffset((v) => v + 50)}
            >
              Next
            </Button>
          </div>
          {!r.data.canGrant && (
            <p class="org-muted">Only authorized administrators or managers can change access.</p>
          )}
        </section>
      )}
      <Dialog
        open={add}
        title="Add people"
        onClose={close}
        footer={
          <>
            <Button disabled={busy} onClick={close}>
              Cancel
            </Button>
            <Button kind="primary" disabled={busy || !chosen} onClick={() => void save()}>
              {busy ? 'Working…' : 'Grant access'}
            </Button>
          </>
        }
      >
        <p class="org-muted">
          Find an existing active user by their exact GitHub login. This grants access only to the
          current {workspace ? 'workspace' : 'project'}.
        </p>
        <Field id="org-member-login" label="GitHub login">
          <input
            id="org-member-login"
            class="input"
            value={login}
            onInput={(e) => {
              setLogin(e.currentTarget.value);
              setChosen(undefined);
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
