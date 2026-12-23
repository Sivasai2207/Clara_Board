import { useEffect, useState } from 'preact/hooks';
import type { AuditEvent, Grant } from '../../../library/organization/types.js';
import { hm, validDate } from '../../../library/time/model.js';
import { Dialog } from '../../components/dialog.js';
import { Button, EmptyState } from '../../components/ui.js';
import {
  encode,
  type Me,
  type OverviewData,
  orgRequest,
  projectApi,
  projectHref,
  type SettingsData,
  type TeamDetail,
  type TeamRow,
  type UserDetail,
  type UserRow,
  useResource,
  type WorkspaceCard,
  workspaceApi,
  workspaceHref,
} from './api.js';
import { Effort } from './effort.js';
import {
  Badge,
  FormModal,
  type FormSpec,
  Heading,
  Load,
  Metric,
  mutation,
  Person,
  Search,
  Table,
} from './parts.js';
import { EditPersonAccess, projectAccessLabel } from './person-access.js';
import { PersonCredentials } from './person-credentials.js';

const org = '/api/organization';
const personHref = (id: string) => '/#/organization/people/' + encode(id);
const teamHref = (id: string) => '/#/organization/teams/' + encode(id);
const currentDate = () => new Date().toISOString().slice(0, 10);
function auditRows(events: AuditEvent[]) {
  return events.map((e) => [
    <time dateTime={e.at}>{e.at.replace('T', ' ').replace(/\.\d+Z$/, ' UTC')}</time>,
    e.actor,
    e.action,
    e.target,
    e.detail ?? '—',
  ]);
}
export function Overview() {
  const r = useResource<OverviewData>(org + '/overview');
  const effort = useResource<{ totalMinutes: number }>(
    org + '/effort?month=' + currentDate().slice(0, 7),
  );
  return (
    <>
      <Heading
        title="Organization overview"
        description="People, workspaces and effort across your organization."
        actions={
          <>
            <a class="button button-secondary" href="/#/organization/people">
              Add user
            </a>
            <a class="button button-primary" href="/#/workspaces">
              Manage workspaces
            </a>
          </>
        }
      />
      {!r.data ? (
        <Load error={r.error} retry={r.retry} />
      ) : (
        <>
          <div class="org-metrics">
            <Metric title="Workspaces" value={r.data.workspaces} />
            <Metric title="Projects" value={r.data.projects} />
            <Metric title="Active people" value={r.data.activeUsers} />
            <Metric title="Pending invitations" value={r.data.pendingUsers} />
            <Metric title="Unassigned people" value={r.data.unassignedUsers} />
            <Metric title="Teams" value={r.data.teams} />
            <Metric
              title="Monthly effort"
              value={
                effort.data
                  ? hm(effort.data.totalMinutes)
                  : effort.error
                    ? 'Unavailable'
                    : 'Loading…'
              }
              foot={currentDate().slice(0, 7)}
            />
          </div>
          <section class="org-surface">
            <div class="org-section-heading">
              <h2>Recent activity</h2>
              <a href="/#/organization/audit">View audit history</a>
            </div>
            <Table
              heads={['Time (UTC)', 'Actor', 'Action', 'Target', 'Detail']}
              rows={auditRows(r.data.recentAudit ?? [])}
            />
          </section>
          <section class="org-surface">
            <h2>Manage your organization</h2>
            <div class="org-actions">
              <a class="button button-secondary" href="/#/organization/access">
                Access management
              </a>
              <a class="button button-secondary" href="/#/organization/teams">
                Teams
              </a>
              <a class="button button-secondary" href="/#/organization/effort">
                Effort analytics
              </a>
            </div>
          </section>
        </>
      )}
    </>
  );
}
function invite(): FormSpec {
  return {
    title: 'Add user',
    description:
      'Add a verified GitHub account without workspace or project access. You can grant access separately and share the Clara sign-in link.',
    label: 'Add user',
    fields: [
      {
        id: 'githubLogin',
        label: 'GitHub username',
        required: true,
        hint: 'Use the exact username from their GitHub profile.',
      },
    ],
    submit: mutation(org + '/users', 'POST', (v) => ({
      githubLogin: v.githubLogin?.trim(),
      role: 'USER',
      projectIds: [],
      workspaceIds: [],
    })),
  };
}
const roleLabel = (role: string) => (role === 'OWNER' ? 'Super Admin' : role);
export function People({ me }: { me: Me }) {
  const [refresh, setRefresh] = useState(0),
    [query, setQuery] = useState(''),
    [status, setStatus] = useState(''),
    [role, setRole] = useState(''),
    [offset, setOffset] = useState(0),
    [spec, setSpec] = useState<FormSpec>(),
    [notice, setNotice] = useState(''),
    [linkOpen, setLinkOpen] = useState(false),
    [linkStatus, setLinkStatus] = useState(''),
    [invitedId, setInvitedId] = useState<string>();
  const signInLink = new URL('/', location.origin).href;
  function showLink() {
    setInvitedId(undefined);
    setLinkStatus('');
    setLinkOpen(true);
  }
  async function copyLink() {
    try {
      await navigator.clipboard.writeText(signInLink);
      setLinkStatus('Link copied.');
    } catch {
      setLinkStatus('Clipboard unavailable. Select the link and copy it manually.');
    }
  }
  const r = useResource<UserRow[]>(
    org +
      '/users?limit=50&offset=' +
      offset +
      '&q=' +
      encode(query) +
      '&role=' +
      encode(role) +
      '&status=' +
      encode(status),
    refresh,
  );
  const rows = r.data ?? [];
  return (
    <>
      <Heading
        title="People"
        description="Add GitHub users. Choose Edit access to change a person’s organization role or project assignments."
        actions={
          <>
            <Button kind="secondary" onClick={showLink}>
              Copy sign-in link
            </Button>
            <Button kind="primary" onClick={() => setSpec(invite())}>
              Add user
            </Button>
          </>
        }
      />
      {notice && (
        <p role="status" class="org-notice">
          {notice}
        </p>
      )}
      <section class="org-surface">
        <div class="org-filters">
          <Search
            value={query}
            onChange={(value) => {
              setOffset(0);
              setQuery(value);
            }}
            label="Search people"
          />
          <label class="org-filter">
            Status
            <select
              class="select"
              aria-label="Status"
              value={status}
              onChange={(e) => {
                setOffset(0);
                setStatus(e.currentTarget.value);
              }}
            >
              <option value="">All statuses</option>
              {['ACTIVE', 'INVITED', 'SUSPENDED'].map((s) => (
                <option key={s}>{s}</option>
              ))}
            </select>
          </label>
          <label class="org-filter">
            Role
            <select
              class="select"
              aria-label="Role"
              value={role}
              onChange={(e) => {
                setOffset(0);
                setRole(e.currentTarget.value);
              }}
            >
              <option value="">All roles</option>
              {['OWNER', 'ADMIN', 'USER'].map((s) => (
                <option key={s} value={s}>
                  {roleLabel(s)}
                </option>
              ))}
            </select>
          </label>
        </div>
        {!r.data ? (
          <Load error={r.error} retry={r.retry} />
        ) : (
          <>
            <Table
              heads={['Person', 'Organization role', 'Status', 'Project count', 'Actions']}
              rows={rows.map((u) => [
                <Person name={u.name || u.login} login={u.login} />,
                <Badge>{roleLabel(u.role)}</Badge>,
                <Badge>{u.status}</Badge>,
                u.projectCount,
                <div class="org-actions">
                  <a class="button button-secondary button-sm" href={personHref(u.id)}>
                    Manage
                  </a>
                  {u.role !== 'OWNER' && u.id !== me.user.id && (
                    <a class="button button-secondary button-sm" href={personHref(u.id) + '/edit'}>
                      Edit access
                    </a>
                  )}
                </div>,
              ])}
              empty="No matching people on this page"
            />
            <div class="org-actions">
              <Button
                size="sm"
                disabled={offset === 0}
                onClick={() => setOffset((n) => Math.max(0, n - 50))}
              >
                Previous page
              </Button>
              <span class="org-muted">Page {Math.floor(offset / 50) + 1}</span>
              <Button
                size="sm"
                disabled={r.data.length < 50}
                onClick={() => setOffset((n) => n + 50)}
              >
                Next page
              </Button>
            </div>
          </>
        )}
      </section>
      <FormModal
        spec={spec}
        close={() => setSpec(undefined)}
        done={(value) => {
          setSpec(undefined);
          setRefresh((n) => n + 1);
          const result = value as { id?: unknown; login?: unknown } | null;
          setInvitedId(typeof result?.id === 'string' ? result.id : undefined);
          setOffset(0);
          setStatus('');
          setRole('');
          setQuery(typeof result?.login === 'string' ? result.login : '');
          setNotice('User added with no project access. Choose Edit access to assign projects.');
          setLinkOpen(true);
          setLinkStatus('');
        }}
      />
      <Dialog
        open={linkOpen}
        title="Share Clara’s sign-in link"
        onClose={() => setLinkOpen(false)}
        footer={
          <>
            <Button onClick={() => setLinkOpen(false)}>Done</Button>
            <Button kind="primary" onClick={() => void copyLink()}>
              Copy sign-in link
            </Button>
          </>
        }
      >
        <p>
          Share this link yourself. Clara does not send email, and the link does not grant workspace
          or project access.
        </p>
        <label class="org-filter">
          Clara sign-in link
          <input
            class="input"
            value={signInLink}
            readOnly
            onFocus={(e) => e.currentTarget.select()}
          />
        </label>
        {linkStatus && <p role="status">{linkStatus}</p>}
        {invitedId && (
          <p>
            <a href={`${personHref(invitedId)}/edit`}>Edit access for this user</a>
          </p>
        )}
      </Dialog>
    </>
  );
}
function grantSpec(userId: string, workspaces: WorkspaceCard[]): FormSpec {
  const options = workspaces
    .filter((w) => !w.archived)
    .flatMap((w) => [
      { value: workspaceApi(w.id), label: 'Workspace: ' + w.name },
      ...w.projects
        .filter((p) => !p.archived)
        .map((p) => ({
          value: projectApi(w.id, p.id),
          label: 'Project: ' + w.name + ' / ' + p.name,
        })),
    ]);
  return {
    title: 'Grant access',
    description:
      'Workspace membership does not automatically grant its projects. A project grant provides just enough workspace visibility to open the project.',
    fields: [
      {
        id: 'scope',
        label: 'Workspace or project',
        required: true,
        options: [{ value: '', label: 'Select target' }, ...options],
      },
      {
        id: 'role',
        label: 'Role in this scope',
        options: [
          { value: 'MEMBER', label: 'Member' },
          { value: 'MANAGER', label: 'Manager' },
        ],
      },
    ],
    label: 'Grant access',
    submit: (v, key) =>
      orgRequest(v.scope + '/members/' + encode(userId), 'PUT', { role: v.role }, { key }),
  };
}
function revokeSpec(g: Grant, workspaces: WorkspaceCard[], name: string): FormSpec {
  const w = workspaces.find((w) =>
    g.scope === 'workspace' ? w.id === g.scopeId : w.projects.some((p) => p.id === g.scopeId),
  );
  const base = w
    ? g.scope === 'workspace'
      ? workspaceApi(w.id)
      : projectApi(w.id, g.scopeId)
    : '';
  return {
    title: 'Remove direct grant',
    description: `Remove ${name}'s direct ${g.scope} access? Independently granted or inherited access and work history will remain.`,
    fields: [],
    label: 'Remove grant',
    danger: true,
    submit: (v, key) => {
      if (!base) throw Error('Scope no longer available. Refresh.');
      return mutation(base + '/members/' + encode(g.userId), 'DELETE', () => ({}))(v, key);
    },
  };
}
function grantLabel(g: Grant, workspaces: WorkspaceCard[]) {
  for (const w of workspaces) {
    if (g.scope === 'workspace' && w.id === g.scopeId) return w.name;
    const p = w.projects.find((p) => p.id === g.scopeId);
    if (p) return w.name + ' / ' + p.name;
  }
  return 'Archived or unavailable scope';
}
export function PersonDetail({ id, startEditing = false }: { id: string; startEditing?: boolean }) {
  const [editing, setEditing] = useState(startEditing);
  const [refresh, setRefresh] = useState(0),
    [spec, setSpec] = useState<FormSpec>(),
    [notice, setNotice] = useState('');
  const r = useResource<UserDetail>(org + '/users/' + encode(id), refresh);
  const w = useResource<WorkspaceCard[]>('/api/workspaces?limit=100', refresh);
  const teams = useResource<TeamRow[]>(org + '/teams?limit=100', refresh);
  const u = r.data?.user;
  const editable = r.data?.canEditRole;
  function editingDone(saved = false) {
    setEditing(false);
    if (startEditing) history.replaceState(null, '', personHref(id));
    if (saved) {
      setNotice('Account access updated.');
      setRefresh((n) => n + 1);
    }
  }
  return (
    <>
      <Heading
        title={u?.name || u?.login || 'Person'}
        description="Organization role, membership and assigned workspaces."
        actions={
          (editable || r.data?.canEditProjectAccess) && (
            <Button kind="primary" onClick={() => setEditing(true)}>
              Edit access
            </Button>
          )
        }
      />
      <a href="/#/organization/people">← All people</a>
      {notice && (
        <p role="status" class="org-notice">
          {notice}
        </p>
      )}
      {!u || !r.data ? (
        <Load error={r.error} retry={r.retry} />
      ) : (
        <>
          <section class="org-surface">
            <Person name={u.name || u.login} login={u.login} />
            <div class="org-actions">
              <Badge>{roleLabel(u.role)}</Badge>
              <Badge>{u.status}</Badge>
              <a
                class="button button-secondary"
                href={'/#/organization/effort/person/' + encode(u.id)}
              >
                View effort
              </a>
              {u.role === 'OWNER' && <span class="org-muted">Protected organization owner</span>}
              {editable && u.status !== 'INVITED' && (
                <Button
                  kind={u.status === 'ACTIVE' ? 'danger' : 'secondary'}
                  onClick={() =>
                    setSpec({
                      title: u.status === 'ACTIVE' ? 'Suspend account' : 'Reactivate account',
                      description:
                        u.status === 'ACTIVE'
                          ? 'The user loses access immediately; existing work and time history remain.'
                          : 'Restore the account with its previous authorized grants.',
                      fields: [],
                      danger: u.status === 'ACTIVE',
                      label: u.status === 'ACTIVE' ? 'Suspend' : 'Reactivate',
                      submit: mutation(org + '/users/' + encode(u.id), 'PATCH', () => ({
                        status: u.status === 'ACTIVE' ? 'SUSPENDED' : 'ACTIVE',
                      })),
                    })
                  }
                >
                  {u.status === 'ACTIVE' ? 'Suspend' : 'Reactivate'}
                </Button>
              )}
              {editable && u.status === 'INVITED' && (
                <Button
                  kind="danger"
                  onClick={() =>
                    setSpec({
                      title: 'Revoke invitation',
                      description:
                        'This account will no longer be able to activate the invitation.',
                      fields: [],
                      danger: true,
                      label: 'Revoke',
                      submit: mutation(
                        org + '/invitations/' + encode(u.id) + '/revoke',
                        'POST',
                        () => ({}),
                      ),
                    })
                  }
                >
                  Revoke invitation
                </Button>
              )}
            </div>
            {u.inviteExpires && (
              <p class="org-muted">Invitation expires {u.inviteExpires.slice(0, 10)}</p>
            )}
          </section>
          <section class="org-surface">
            <div class="org-section-heading">
              <h2>Direct grants</h2>
              {editable && (
                <Button onClick={() => setSpec(grantSpec(u.id, w.data ?? []))}>Grant access</Button>
              )}
            </div>
            <Table
              heads={['Scope', 'Name', 'Role', 'Action']}
              rows={r.data.grants.map((g) => [
                g.scope,
                grantLabel(g, w.data ?? []),
                <Badge>{g.role}</Badge>,
                editable ? (
                  <Button
                    kind="danger"
                    size="sm"
                    onClick={() => setSpec(revokeSpec(g, w.data ?? [], u.name || u.login))}
                  >
                    Remove
                  </Button>
                ) : (
                  '—'
                ),
              ])}
              empty="No direct grants"
            />
          </section>
          <section class="org-surface">
            <h2>Effective access</h2>
            <ul class="org-list">
              {r.data.workspaces?.map((w) => (
                <li key={w.id}>
                  <a href={workspaceHref(w.id)}>{w.name}</a>
                  <Badge>Workspace</Badge>
                </li>
              ))}
            </ul>
            <Table
              heads={['Project', 'Direct role', 'Access']}
              rows={r.data.projectAccess
                .filter((p) => p.effective || p.directRole || p.accessSource)
                .map((p) => [
                  <a href={projectHref(p.workspaceId, p.id)}>
                    {p.workspaceName} / {p.name}
                  </a>,
                  p.directRole ? <Badge>{p.directRole}</Badge> : '—',
                  projectAccessLabel(p, u.role, u.status, !!p.directRole),
                ])}
              empty="No project access"
            />
          </section>
          <section class="org-surface">
            <h2>Teams</h2>
            <ul class="org-list">
              {r.data.teams?.map((t) => (
                <li key={t.teamId + ':' + t.from}>
                  <a href={teamHref(t.teamId)}>
                    {teams.data?.find((team) => team.id === t.teamId)?.name ?? 'Reporting team'}
                  </a>
                  <Badge>{t.primary ? 'Primary' : 'Secondary'}</Badge>
                  <span>
                    {t.from} – {t.to ?? 'Current'}
                  </span>
                </li>
              ))}
            </ul>
            {!r.data.teams?.length && <p class="org-muted">No team membership.</p>}
          </section>
        </>
      )}
      {editing && r.data && (editable || r.data.canEditProjectAccess) && (
        <EditPersonAccess
          detail={r.data}
          close={() => editingDone()}
          done={() => editingDone(true)}
          reload={() => setRefresh((n) => n + 1)}
        />
      )}
      {editable && u && <PersonCredentials id={u.id} />}
      <FormModal
        spec={spec}
        close={() => setSpec(undefined)}
        done={() => {
          setSpec(undefined);
          setNotice('Account access updated.');
          setRefresh((n) => n + 1);
        }}
      />
    </>
  );
}
export function Access() {
  const [refresh, setRefresh] = useState(0),
    [query, setQuery] = useState(''),
    [user, setUser] = useState(''),
    [spec, setSpec] = useState<FormSpec>(),
    [notice, setNotice] = useState('');
  const [offset, setOffset] = useState(0);
  const r = useResource<Grant[]>(org + '/access?limit=50&offset=' + offset, refresh);
  const w = useResource<WorkspaceCard[]>('/api/workspaces', refresh);
  const people = useResource<UserRow[]>(org + '/users?limit=100', refresh);
  const lookup = (id: string) => people.data?.find((u) => u.id === id);
  const rows =
    r.data?.filter((g) =>
      [grantLabel(g, w.data ?? []), lookup(g.userId)?.name, lookup(g.userId)?.login, g.role]
        .join(' ')
        .toLowerCase()
        .includes(query.toLowerCase()),
    ) ?? [];
  return (
    <>
      <Heading
        title="Access management"
        description="Review and change direct permissions from one place. Inherited access can remain after revocation."
      />
      {notice && (
        <p role="status" class="org-notice">
          {notice}
        </p>
      )}
      <section class="org-surface">
        <div class="org-filters">
          <Search value={query} onChange={setQuery} label="Search grants" />
          <label class="org-filter">
            Grant user access
            <select class="select" value={user} onChange={(e) => setUser(e.currentTarget.value)}>
              <option value="">Select person</option>
              {people.data
                ?.filter((u) => u.role === 'USER' && u.status !== 'SUSPENDED')
                .map((u) => (
                  <option value={u.id} key={u.id}>
                    {u.name || u.login} (@{u.login})
                  </option>
                ))}
            </select>
          </label>
          <Button
            kind="primary"
            disabled={!user}
            onClick={() => setSpec(grantSpec(user, w.data ?? []))}
          >
            Grant access
          </Button>
        </div>
        {!r.data ? (
          <Load error={r.error} retry={r.retry} />
        ) : (
          <>
            <Table
              heads={['Person', 'Scope', 'Workspace / project', 'Role', 'Actions']}
              rows={rows.map((g) => [
                lookup(g.userId) ? (
                  <a href={personHref(g.userId)}>
                    {lookup(g.userId)?.name || lookup(g.userId)?.login}
                  </a>
                ) : (
                  g.userId
                ),
                g.scope,
                grantLabel(g, w.data ?? []),
                <Badge>{g.role}</Badge>,
                <Button
                  kind="danger"
                  size="sm"
                  onClick={() =>
                    setSpec(revokeSpec(g, w.data ?? [], lookup(g.userId)?.name || 'this account'))
                  }
                >
                  Remove
                </Button>,
              ])}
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
                disabled={r.data.length < 50}
                onClick={() => setOffset((v) => v + 50)}
              >
                Next
              </Button>
            </div>
          </>
        )}
      </section>
      <FormModal
        spec={spec}
        close={() => setSpec(undefined)}
        done={() => {
          setSpec(undefined);
          setNotice('Permissions updated.');
          setRefresh((n) => n + 1);
        }}
      />
    </>
  );
}
export function Teams({ id }: { id?: string }) {
  const [refresh, setRefresh] = useState(0),
    [query, setQuery] = useState(''),
    [spec, setSpec] = useState<FormSpec>(),
    [notice, setNotice] = useState('');
  const r = useResource<TeamRow[] | TeamDetail>(
    org + '/teams' + (id ? '/' + encode(id) : '?limit=100'),
    refresh,
  );
  const people = useResource<UserRow[]>(id ? org + '/users?limit=100' : undefined, refresh);
  const detail = id && !Array.isArray(r.data) ? r.data : undefined;
  const t = detail?.team;
  const teamForm = () =>
    setSpec({
      title: t ? 'Edit team' : 'Create team',
      description: 'Teams organize reporting. Membership of a team does not grant project access.',
      fields: [
        { id: 'name', label: 'Team name', initial: t?.name ?? '', required: true },
        {
          id: 'description',
          label: 'Description',
          type: 'textarea',
          initial: t?.description ?? '',
        },
      ],
      submit: mutation(
        org + '/teams' + (id ? '/' + encode(id) : ''),
        id ? 'PATCH' : 'POST',
        (v) => ({ name: v.name, description: v.description }),
      ),
    });
  const addMember = () =>
    setSpec({
      title: 'Add team member',
      description:
        'Choose an effective date. Only one primary reporting team can apply to a person on a date.',
      fields: [
        {
          id: 'uid',
          label: 'Person',
          required: true,
          options: [
            { value: '', label: 'Select person' },
            ...(people.data ?? [])
              .filter((u) => u.status === 'ACTIVE')
              .map((u) => ({ value: u.id, label: u.name || u.login })),
          ],
        },
        {
          id: 'from',
          label: 'Effective from',
          type: 'date',
          initial: currentDate(),
          required: true,
        },
        {
          id: 'primary',
          label: 'Reporting affiliation',
          options: [
            { value: 'true', label: 'Primary' },
            { value: 'false', label: 'Secondary' },
          ],
        },
      ],
      submit: (v, key) =>
        orgRequest(
          org + '/teams/' + encode(id ?? '') + '/members/' + encode(v.uid ?? ''),
          'POST',
          { from: v.from, primary: v.primary === 'true' },
          { key },
        ),
    });
  return (
    <>
      <Heading
        title={id ? (t?.name ?? 'Team') : 'Teams'}
        description={
          id
            ? t?.description || 'Manage effective-dated reporting membership.'
            : 'Teams organize effort reporting; they do not grant workspace access.'
        }
        actions={
          id ? (
            <>
              {t && !t.archived && (
                <Button kind="primary" onClick={addMember}>
                  Add team member
                </Button>
              )}
              {t && <Button onClick={teamForm}>Edit team</Button>}
            </>
          ) : (
            <Button kind="primary" onClick={teamForm}>
              Create team
            </Button>
          )
        }
      />
      {id && <a href="/#/organization/teams">← All teams</a>}
      {notice && (
        <p class="org-notice" role="status">
          {notice}
        </p>
      )}
      {!r.data ? (
        <Load error={r.error} retry={r.retry} />
      ) : Array.isArray(r.data) ? (
        <section class="org-surface">
          <Search value={query} onChange={setQuery} label="Search teams" />
          <Table
            heads={['Team', 'Description', 'Members', 'Status', 'Actions']}
            rows={r.data
              .filter((t) =>
                (t.name + ' ' + t.description).toLowerCase().includes(query.toLowerCase()),
              )
              .map((t) => [
                <a href={teamHref(t.id)}>{t.name}</a>,
                t.description,
                t.memberCount,
                <Badge>{t.archived ? 'Archived' : 'Active'}</Badge>,
                <a class="button button-sm button-secondary" href={teamHref(t.id)}>
                  Manage
                </a>,
              ])}
            empty="No teams yet"
          />
        </section>
      ) : (
        <>
          {t && (
            <section class="org-surface">
              <div class="org-actions">
                <Badge>{t.archived ? 'Archived' : 'Active'}</Badge>
                <a
                  class="button button-secondary"
                  href={'/#/organization/effort/team/' + encode(t.id)}
                >
                  View effort
                </a>
                <Button
                  onClick={() =>
                    setSpec({
                      title: t.archived ? 'Restore team' : 'Archive team',
                      description: 'Historical team effort remains intact.',
                      fields: [],
                      label: t.archived ? 'Restore' : 'Archive',
                      submit: mutation(org + '/teams/' + encode(t.id), 'PATCH', () => ({
                        archived: !t.archived,
                      })),
                    })
                  }
                >
                  {t.archived ? 'Restore' : 'Archive'}
                </Button>
              </div>
            </section>
          )}
          <section class="org-surface">
            <h2>Membership history</h2>
            <Table
              heads={[
                'Person',
                'Reporting affiliation',
                'Effective from',
                'First inactive date',
                'Action',
              ]}
              rows={
                detail?.members.map((m) => [
                  <Person name={m.user.name || m.user.login} login={m.user.login} />,
                  m.primary ? 'Primary' : 'Secondary',
                  m.from,
                  m.to ?? 'Current',
                  !m.to ? (
                    <Button
                      kind="danger"
                      size="sm"
                      onClick={() =>
                        setSpec({
                          title: 'End team membership',
                          description:
                            'Existing historical effort will remain attributed to its recorded reporting team.',
                          fields: [
                            {
                              id: 'effectiveTo',
                              label: 'First inactive date',
                              hint: `Choose a date after ${m.from}. Membership ends before that day.`,
                              type: 'date',
                              initial: currentDate(),
                              required: true,
                            },
                          ],
                          label: 'End membership',
                          danger: true,
                          submit: mutation(
                            org + '/teams/' + encode(id ?? '') + '/members/' + encode(m.userId),
                            'DELETE',
                            (v) => {
                              const to = v.effectiveTo ?? '';
                              if (!validDate(to) || to <= m.from)
                                throw new Error(`The first inactive date must be after ${m.from}.`);
                              return { effectiveTo: to, expectedFrom: m.from };
                            },
                          ),
                        })
                      }
                    >
                      End membership
                    </Button>
                  ) : (
                    '—'
                  ),
                ]) ?? []
              }
            />
          </section>
        </>
      )}
      <FormModal
        spec={spec}
        close={() => setSpec(undefined)}
        done={() => {
          setSpec(undefined);
          setNotice('Team saved.');
          setRefresh((n) => n + 1);
        }}
      />
    </>
  );
}
export function Audit() {
  const [query, setQuery] = useState('');
  const [{ q, offset }, setPage] = useState({ q: '', offset: 0 });
  const pending = query !== q;
  useEffect(() => {
    if (!pending) return;
    const timer = setTimeout(() => setPage({ q: query, offset: 0 }), 300);
    return () => clearTimeout(timer);
  }, [query, pending]);
  const r = useResource<AuditEvent[]>(
    pending ? undefined : `${org}/audit?limit=51&offset=${offset}&q=${encode(q)}`,
  );
  return (
    <>
      <Heading
        title="Audit history"
        description="Permission changes and administrative actions recorded in UTC."
      />
      <section class="org-surface">
        <Search value={query} onChange={setQuery} label="Search audit entries" />
        {!r.data ? (
          <Load error={r.error} retry={r.retry} />
        ) : (
          <>
            <Table
              heads={['Time (UTC)', 'Actor', 'Action', 'Target', 'Detail']}
              rows={auditRows(r.data.slice(0, 50))}
            />
            <div class="org-actions">
              <Button
                size="sm"
                disabled={!offset}
                onClick={() => setPage({ q, offset: Math.max(0, offset - 50) })}
              >
                Previous
              </Button>
              <Button
                size="sm"
                disabled={r.data.length <= 50}
                onClick={() => setPage({ q, offset: offset + 50 })}
              >
                Next
              </Button>
            </div>
          </>
        )}
      </section>
    </>
  );
}
export function Settings({ me }: { me: Me }) {
  const [refresh, setRefresh] = useState(0),
    [spec, setSpec] = useState<FormSpec>(),
    [notice, setNotice] = useState('');
  const r = useResource<SettingsData>(org + '/settings', refresh);
  return (
    <>
      <Heading
        title="Organization settings"
        description="Portal identity, reporting timezone and access policy."
        actions={
          me.admin &&
          r.data && (
            <Button
              kind="primary"
              onClick={() =>
                setSpec({
                  title: 'Edit organization settings',
                  fields: [
                    {
                      id: 'name',
                      label: 'Organization name',
                      initial: r.data?.name ?? '',
                      required: true,
                    },
                    {
                      id: 'timezone',
                      label: 'Reporting timezone',
                      initial: r.data?.timezone ?? '',
                      required: true,
                    },
                  ],
                  submit: mutation(org + '/settings', 'PATCH', (v) => ({
                    name: v.name,
                    timezone: v.timezone,
                  })),
                })
              }
            >
              Edit settings
            </Button>
          )
        }
      />
      {notice && (
        <p class="org-notice" role="status">
          {notice}
        </p>
      )}
      {!r.data ? (
        <Load error={r.error} retry={r.retry} />
      ) : (
        <section class="org-surface">
          <h2>Organization profile</h2>
          <dl class="org-details">
            <dt>Name</dt>
            <dd>{r.data.name}</dd>
            <dt>Default timezone</dt>
            <dd>{r.data.timezone}</dd>
            <dt>Owner ID</dt>
            <dd>{r.data.ownerId}</dd>
            <dt>Access policy</dt>
            <dd>Verified GitHub sign-in. Project access is assigned separately.</dd>
            <dt>Storage</dt>
            <dd>Server-managed private repository; no GitHub repository membership required.</dd>
            <dt>Security settings</dt>
            <dd>
              Organization administrators can change the name and reporting timezone. Ownership and
              platform credentials are protected.
            </dd>
          </dl>
        </section>
      )}
      <FormModal
        spec={spec}
        close={() => setSpec(undefined)}
        done={() => {
          setSpec(undefined);
          setNotice('Settings updated.');
          setRefresh((n) => n + 1);
        }}
      />
    </>
  );
}
export function AdminScreen({ me, parts }: { me: Me; parts: string[] }) {
  if (!me.admin)
    return (
      <EmptyState title="Page unavailable">
        Organization pages require administrator access.
      </EmptyState>
    );
  const [, area, id, extra] = parts;
  switch (area) {
    case 'people':
      return id ? (
        <PersonDetail key={id + ':' + (extra ?? '')} id={id} startEditing={extra === 'edit'} />
      ) : (
        <People me={me} />
      );
    case 'teams':
      return <Teams key={id ?? 'teams'} {...(id ? { id } : {})} />;
    case 'access':
      return <Access />;
    case 'effort':
      return (
        <Effort
          key={id ?? 'effort'}
          organization
          base={org + '/effort' + (id && extra ? '/' + encode(id) + '/' + encode(extra) : '')}
          title={
            id === 'person'
              ? 'Person effort'
              : id === 'team'
                ? 'Team effort'
                : 'Organization effort'
          }
          {...(id === 'person' || id === 'team' ? { drilldown: id } : {})}
        />
      );
    case 'audit':
      return <Audit />;
    case 'settings':
      return <Settings me={me} />;
    default:
      return <Overview />;
  }
}
