import { useState } from 'preact/hooks';
import { Button, EmptyState } from '../../components/ui.js';
import { FolderIcon, PlusIcon } from '../../icons.js';
import type { Me, ProjectCard, WorkspaceCard } from './api.js';
import { projectApi, projectHref, useResource, workspaceApi, workspaceHref } from './api.js';
import { Badge, FormModal, type FormSpec, Heading, Load, mutation, Search } from './parts.js';

const matches = (name: string, query: string) =>
  name.toLowerCase().includes(query.trim().toLowerCase());
function workspaceForm(w?: WorkspaceCard): FormSpec {
  return {
    title: w ? 'Edit workspace' : 'Create workspace',
    label: w ? 'Save workspace' : 'Create workspace',
    fields: [
      { id: 'name', label: 'Workspace name', initial: w?.name ?? '', required: true },
      {
        id: 'description',
        label: 'Description (optional)',
        type: 'textarea',
        initial: w?.description ?? '',
      },
    ],
    submit: mutation(w ? workspaceApi(w.id) : '/api/workspaces', w ? 'PATCH' : 'POST', (v) => ({
      name: v.name,
      description: v.description,
    })),
  };
}
function ProjectGrid({
  w,
  change,
  admin,
}: {
  w: WorkspaceCard;
  change: (spec: FormSpec) => void;
  admin: boolean;
}) {
  return (
    <div class="org-card-grid">
      {w.projects.map((p) => (
        <article class="org-card" key={p.id}>
          <div class="org-card-title">
            <span class="project-mark">{p.key[0]}</span>
            <div>
              <h2>
                <a href={projectHref(w.id, p.id)}>{p.name}</a>
              </h2>
              <p class="org-muted">{p.key}</p>
            </div>
            <Badge>{p.archived ? 'Archived' : 'Active'}</Badge>
          </div>
          <p class="org-muted">
            {p.archived
              ? 'Historical project · read-only'
              : 'Track work items, time and collaboration.'}
          </p>
          <div class="org-actions">
            <a class="button button-primary" href={projectHref(w.id, p.id)}>
              Open project
            </a>
            <a class="button button-quiet" href={projectHref(w.id, p.id, 'time')}>
              Time tracking
            </a>
            <a class="button button-quiet" href={projectHref(w.id, p.id, 'members')}>
              People
            </a>
          </div>
          {admin && (
            <div class="org-actions org-card-secondary">
              {!p.archived && (
                <Button
                  size="sm"
                  onClick={() =>
                    change({
                      title: 'Rename project',
                      fields: [
                        { id: 'name', label: 'Project name', initial: p.name, required: true },
                      ],
                      submit: mutation(projectApi(w.id, p.id), 'PATCH', (v) => ({ name: v.name })),
                    })
                  }
                >
                  Rename
                </Button>
              )}
              <Button
                size="sm"
                onClick={() =>
                  change({
                    title: p.archived ? 'Restore project' : 'Archive project',
                    description: p.archived
                      ? 'Restore this project with its original identity and history.'
                      : 'All writes will be blocked while archived. Work items and effort remain available.',
                    fields: [],
                    label: p.archived ? 'Restore' : 'Archive',
                    danger: !p.archived,
                    submit: mutation(projectApi(w.id, p.id), 'PATCH', () => ({
                      archived: !p.archived,
                    })),
                  })
                }
              >
                {p.archived ? 'Restore' : 'Archive'}
              </Button>
            </div>
          )}
        </article>
      ))}
    </div>
  );
}
export function Workspaces({ me, wid }: { me: Me; wid?: string }) {
  const [refresh, setRefresh] = useState(0),
    [spec, setSpec] = useState<FormSpec>(),
    [notice, setNotice] = useState(''),
    [query, setQuery] = useState('');
  const path = wid ? workspaceApi(wid) : '/api/workspaces?limit=100';
  const r = useResource<WorkspaceCard[] | WorkspaceCard>(path, refresh);
  const w = wid && r.data && !Array.isArray(r.data) ? r.data : undefined;
  const list = Array.isArray(r.data)
    ? r.data.filter((w) => matches(w.name + ' ' + w.description, query))
    : [];
  const createProject = (w: WorkspaceCard) =>
    setSpec({
      title: 'Create project',
      description: 'The project will have its own board and time history within this workspace.',
      label: 'Create project',
      fields: [
        { id: 'name', label: 'Project name', required: true },
        {
          id: 'key',
          label: 'Project key',
          required: true,
          hint: '2–8 uppercase letters or digits, starting with a letter. Cannot change later.',
        },
        { id: 'timezone', label: 'Timezone', initial: me.organization.timezone, required: true },
      ],
      submit: mutation(workspaceApi(w.id) + '/projects', 'POST', (v) => ({
        name: v.name,
        key: v.key?.toUpperCase(),
        timezone: v.timezone,
      })),
    });
  return (
    <>
      {wid ? (
        <Heading
          title={w?.name ?? 'Workspace'}
          description={w?.description || 'Projects and access within this workspace.'}
          actions={
            w && (
              <>
                <a class="button button-secondary" href={workspaceHref(w.id) + '/members'}>
                  People
                </a>
                {w.canManage && (
                  <a class="button button-secondary" href={workspaceHref(w.id) + '/effort'}>
                    Effort
                  </a>
                )}
                {me.admin && !w.archived && (
                  <Button kind="primary" icon={<PlusIcon />} onClick={() => createProject(w)}>
                    Create project
                  </Button>
                )}
              </>
            )
          }
        />
      ) : (
        <Heading
          title="Workspaces"
          description="Choose a workspace to open its projects."
          actions={
            <>
              <Search value={query} onChange={setQuery} label="Search workspaces" />
              {me.admin && (
                <Button kind="primary" icon={<PlusIcon />} onClick={() => setSpec(workspaceForm())}>
                  Create workspace
                </Button>
              )}
            </>
          }
        />
      )}
      {notice && (
        <p role="status" class="org-notice">
          {notice}
        </p>
      )}
      {!r.data ? (
        <Load error={r.error} retry={r.retry} />
      ) : wid ? (
        w && (
          <>
            <div class="org-actions">
              <Badge>{w.archived ? 'Archived' : 'Active'}</Badge>
              <span class="org-muted">{w.projects.length} projects</span>
              {me.admin && (
                <>
                  {!w.archived && (
                    <Button size="sm" onClick={() => setSpec(workspaceForm(w))}>
                      Edit workspace
                    </Button>
                  )}
                  <Button
                    size="sm"
                    onClick={() =>
                      setSpec({
                        title: w.archived ? 'Restore workspace' : 'Archive workspace',
                        description: w.archived
                          ? 'Restore the previous authorized membership and project history.'
                          : 'All projects become read-only. Existing history and grants are preserved.',
                        fields: [],
                        label: w.archived ? 'Restore' : 'Archive',
                        danger: !w.archived,
                        submit: mutation(workspaceApi(w.id), 'PATCH', () => ({
                          archived: !w.archived,
                        })),
                      })
                    }
                  >
                    {w.archived ? 'Restore workspace' : 'Archive workspace'}
                  </Button>
                </>
              )}
            </div>
            <div class="org-section-heading">
              <h2>Projects</h2>
              <Search value={query} onChange={setQuery} label="Search projects" />
            </div>
            {w.projects.length ? (
              <ProjectGrid
                w={{
                  ...w,
                  projects: w.projects.filter((p) => matches(p.name + ' ' + p.key, query)),
                }}
                admin={me.admin && !w.archived}
                change={setSpec}
              />
            ) : (
              <EmptyState
                title="No projects available"
                action={
                  me.admin && !w.archived ? (
                    <Button kind="primary" onClick={() => createProject(w)}>
                      Create project
                    </Button>
                  ) : undefined
                }
              >
                {me.admin
                  ? 'Create a project when ready.'
                  : 'Ask an administrator for access to a project.'}
              </EmptyState>
            )}
          </>
        )
      ) : (
        <>
          {list.length ? (
            <div class="org-card-grid">
              {list.map((w) => (
                <article class="org-card" key={w.id}>
                  <div class="org-card-title">
                    <span class="org-folder">
                      <FolderIcon size={20} />
                    </span>
                    <div>
                      <h2>
                        <a href={workspaceHref(w.id)}>{w.name}</a>
                      </h2>
                      <p class="org-muted">
                        {w.projects.length} {w.projects.length === 1 ? 'project' : 'projects'}
                      </p>
                    </div>
                    <Badge>{w.archived ? 'Archived' : 'Active'}</Badge>
                  </div>
                  <p class="org-muted">{w.description || 'Projects and team access'}</p>
                  <div class="org-actions">
                    <a class="button button-primary" href={workspaceHref(w.id)}>
                      Open workspace
                    </a>
                    {w.canManage && (
                      <a class="button button-quiet" href={workspaceHref(w.id) + '/members'}>
                        People
                      </a>
                    )}
                  </div>
                </article>
              ))}
            </div>
          ) : (
            <EmptyState
              title={
                query
                  ? 'No matching workspaces'
                  : me.admin
                    ? 'No workspaces available'
                    : 'No projects assigned yet'
              }
              action={
                me.admin && !query ? (
                  <Button kind="primary" onClick={() => setSpec(workspaceForm())}>
                    Create workspace
                  </Button>
                ) : !query && !me.admin ? (
                  <Button onClick={r.retry}>Refresh access</Button>
                ) : undefined
              }
            >
              {query
                ? 'Try a different search.'
                : me.admin
                  ? 'Start by creating your first workspace.'
                  : 'You’re signed in, but no project has been assigned to you. Once an administrator grants access, refresh to see it.'}
            </EmptyState>
          )}
          {Array.isArray(r.data) && r.data.some((w) => w.projects.length > 0) && (
            <section class="org-surface">
              <h2>Available projects</h2>
              <ul class="org-list">
                {r.data.flatMap((w) =>
                  w.projects.map((p: ProjectCard) => (
                    <li key={p.id}>
                      <a href={projectHref(w.id, p.id)}>{p.name}</a>
                      <span>
                        {w.name} · {p.key}
                      </span>
                      <a class="button button-sm" href={projectHref(w.id, p.id, 'time')}>
                        Time tracking
                      </a>
                    </li>
                  )),
                )}
              </ul>
            </section>
          )}
        </>
      )}
      <FormModal
        spec={spec}
        close={() => setSpec(undefined)}
        done={() => {
          setSpec(undefined);
          setNotice('Saved successfully.');
          setRefresh((n) => n + 1);
        }}
      />
    </>
  );
}
