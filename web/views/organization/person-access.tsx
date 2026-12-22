import { useRef, useState } from 'preact/hooks';
import type { OrgUser } from '../../../library/organization/types.js';
import { Dialog } from '../../components/dialog.js';
import { Button, Field } from '../../components/ui.js';
import { encode, OrgError, orgRequest, type ProjectAccessRow, type UserDetail } from './api.js';
import { Search } from './parts.js';

export function projectAccessLabel(
  project: ProjectAccessRow,
  role: OrgUser['role'],
  status: OrgUser['status'],
  direct: boolean,
): string {
  const sources = [
    ...(role !== 'USER' ? ['Organization role'] : []),
    ...(project.workspaceInherited ? ['Workspace manager'] : []),
    ...(direct ? ['Direct'] : []),
  ];
  const message = sources.join(' + ') || 'No access';
  const qualifier =
    status === 'INVITED' && sources.length
      ? ' · Pending sign-in'
      : status === 'SUSPENDED'
        ? ' · Suspended'
        : '';
  return message + qualifier + (project.archived ? ' · Archived' : '');
}

export function EditPersonAccess({
  detail,
  close,
  done,
  reload,
}: {
  detail: UserDetail;
  close(): void;
  done(): void;
  reload(): void;
}) {
  const { user, projectAccess } = detail;
  const initial = projectAccess.filter((p) => !!p.directRole).map((p) => p.id);
  const [selected, setSelected] = useState(() => new Set(initial));
  const [role, setRole] = useState<OrgUser['role']>(user.role);
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [stale, setStale] = useState(false);
  const requestKey = useRef<string | undefined>(undefined);
  const add = [...selected].filter((id) => !initial.includes(id));
  const remove = initial.filter((id) => !selected.has(id));
  const changed = role !== user.role || add.length > 0 || remove.length > 0;
  const visible = projectAccess.filter((p) =>
    `${p.workspaceName} ${p.name} ${p.key}`.toLowerCase().includes(query.trim().toLowerCase()),
  );
  async function save() {
    if (!changed || stale || busy) return;
    setBusy(true);
    setError('');
    try {
      requestKey.current ??= crypto.randomUUID();
      await orgRequest(
        `/api/organization/users/${encode(user.id)}`,
        'PATCH',
        {
          revision: detail.revision,
          ...(detail.canEditRole && role !== user.role ? { role } : {}),
          ...(detail.canEditProjectAccess ? { projectAccess: { add, remove } } : {}),
        },
        { key: requestKey.current },
      );
      done();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save access.');
      setStale(e instanceof OrgError && e.code === 'CONFLICT');
      setBusy(false);
    }
  }
  function toggle(project: ProjectAccessRow, checked: boolean) {
    requestKey.current = undefined;
    const next = new Set(selected);
    if (checked) next.add(project.id);
    else next.delete(project.id);
    setSelected(next);
  }
  return (
    <Dialog
      open
      title="Edit access"
      size="lg"
      onClose={() => {
        if (!busy) close();
      }}
      footer={
        <>
          <Button disabled={busy} onClick={close}>
            Cancel
          </Button>
          {stale && <Button onClick={reload}>Discard edits and reload</Button>}
          <Button kind="primary" disabled={!changed || busy || stale} onClick={() => void save()}>
            {busy ? 'Saving…' : 'Save changes'}
          </Button>
        </>
      }
    >
      <p>
        Editing access for <strong>{user.name || user.login}</strong> (@{user.login}).
      </p>
      {detail.canEditRole && (
        <Field id="person-access-role" label="Organization role">
          <select
            id="person-access-role"
            class="select"
            disabled={busy}
            value={role}
            onChange={(e) => {
              requestKey.current = undefined;
              setRole(e.currentTarget.value === 'ADMIN' ? 'ADMIN' : 'USER');
            }}
          >
            <option value="USER">User</option>
            <option value="ADMIN">Admin</option>
          </select>
        </Field>
      )}
      {detail.canEditProjectAccess && (
        <>
          <p class="org-muted">
            Check a project to grant direct access and uncheck it to remove only that grant.
            Workspace manager grants stay in place. Admins can access all projects; their direct
            choices are kept if they later become users.
          </p>
          <details class="org-project-access-picker">
            <summary>
              Projects <span class="org-muted">({selected.size} direct)</span>
            </summary>
            <div class="org-project-access-options">
              <Search label="Search projects" value={query} onChange={setQuery} />
              {visible.length ? (
                visible.map((p) => {
                  const checked = selected.has(p.id);
                  const disabled = busy || (p.directRole ? !p.canRemoveDirect : !p.canAddDirect);
                  return (
                    <label class="org-candidate" key={p.id}>
                      <input
                        type="checkbox"
                        aria-label={`${p.workspaceName} / ${p.name}`}
                        checked={checked}
                        disabled={disabled}
                        onChange={(e) => toggle(p, e.currentTarget.checked)}
                      />
                      <span>
                        <strong>
                          {p.workspaceName} / {p.name}
                        </strong>{' '}
                        <small>({p.key})</small>
                        <br />
                        <small class="org-muted">
                          {projectAccessLabel(p, role, user.status, checked)}
                          {checked && p.directRole === 'MANAGER' ? ' · Direct manager' : ''}
                        </small>
                      </span>
                    </label>
                  );
                })
              ) : (
                <p class="org-muted">{query ? 'No matching projects.' : 'No projects yet.'}</p>
              )}
            </div>
          </details>
        </>
      )}
      {error && (
        <p class="field-message" role="alert">
          {error}
        </p>
      )}
    </Dialog>
  );
}
