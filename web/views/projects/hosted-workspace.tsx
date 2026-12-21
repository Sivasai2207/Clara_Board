/** Hosted project landing, independent of a selected board. Reuses native project cards,
 * dialogs, buttons and theme; switching reloads the page so no old board state can leak. */
import { useEffect, useState } from 'preact/hooks';
import type { HostedProject } from '../../../library/storage/workspace.js';
import { Dialog } from '../../components/dialog.js';
import { Button, EmptyState, Field } from '../../components/ui.js';
import { applyTheme, readTheme } from '../../lib/theme.js';

export interface WorkspaceData {
  initialized: boolean;
  projects: HostedProject[];
  canChange: boolean;
}
export type WorkspaceResponse =
  | { ok: true; value: WorkspaceData }
  | { ok: false; error: { code: string; message: string; hint: string } };
const root = '/api/workspace';
export async function readWorkspace(): Promise<WorkspaceResponse | null> {
  const response = await fetch(root, { cache: 'no-store' });
  if (response.headers.get('x-clara-workspace') !== '1') return null;
  return (await response.json()) as WorkspaceResponse;
}
function href(slug: string, view = 'board') {
  return '/?project=' + encodeURIComponent(slug) + '#/' + view;
}
type Action = 'create' | 'rename' | 'archive' | 'restore';
type Form = {
  action: Action;
  project?: HostedProject;
  name: string;
  key: string;
  timezone: string;
  request_id: string;
};
const newId = () => crypto.randomUUID();
function keptStorage() {
  try {
    return window.localStorage;
  } catch {
    return undefined;
  }
}
export function HostedWorkspace({ initial }: { initial: WorkspaceResponse }) {
  const [response, setResponse] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [form, setForm] = useState<Form>();
  const [theme, setTheme] = useState(() => readTheme(keptStorage()));
  const [notice, setNotice] = useState('');
  useEffect(() => applyTheme(theme, document.documentElement, keptStorage()), [theme]);
  function changeTheme() {
    const next = theme === 'dark' ? 'light' : 'dark';
    setTheme(next);
    applyTheme(next, document.documentElement, keptStorage());
  }
  async function command(action: string, input: unknown) {
    setBusy(true);
    setError('');
    try {
      const r = await fetch(root, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action, input }),
        cache: 'no-store',
      });
      const data = (await r.json()) as WorkspaceResponse;
      if (!data.ok) {
        setError(data.error.message + ' ' + data.error.hint);
        return;
      }
      setResponse(data);
      setNotice(
        action === 'initialize'
          ? 'Workspace initialized.'
          : 'Project ' +
              (action === 'create'
                ? 'created'
                : action === 'restore'
                  ? 'restored'
                  : action === 'rename'
                    ? 'renamed'
                    : 'archived') +
              '.',
      );
      setForm(undefined);
      if (action === 'create' && form) {
        const p = data.value.projects.find((p) => p.key === form.key);
        if (p) location.assign(href(p.slug));
      }
    } catch {
      setError('The workspace could not save. Your form is kept; retry.');
    } finally {
      setBusy(false);
    }
  }
  const retry = async () => {
    try {
      const r = await readWorkspace();
      if (r) setResponse(r);
      else setError('Workspace service unavailable.');
    } catch {
      setError('Could not reach the workspace.');
    }
  };
  const close = () => {
    if (!busy) {
      setForm(undefined);
      setError('');
    }
  };
  const open = (action: Action, p?: HostedProject) => {
    setError('');
    setForm({
      action,
      project: p,
      name: p?.name ?? '',
      key: p?.key ?? '',
      timezone: 'America/New_York',
      request_id: newId(),
    });
  };
  const patch = (p: Partial<Form>) =>
    setForm((f) => (f ? { ...f, ...p, request_id: newId() } : undefined));
  const submit = () => {
    if (!form || busy) return;
    if (form.action === 'create') {
      void command('create', {
        name: form.name,
        key: form.key,
        timezone: form.timezone,
        request_id: form.request_id,
      });
    } else if (form.project) {
      void command(form.action, {
        slug: form.project.slug,
        revision: form.project.revision,
        request_id: form.request_id,
        ...(form.action === 'rename' ? { name: form.name } : {}),
      });
    }
  };
  const selected = new URLSearchParams(location.search).get('project');
  if (!response.ok)
    return (
      <main class="screen">
        <div class="screen-box">
          <h1 class="screen-title">
            {response.error.code === 'NOT_SIGNED_IN' ? 'Sign in to Clara' : 'Workspace unavailable'}
          </h1>
          <p class="screen-text">{response.error.message}</p>
          <p class="screen-text screen-quiet">{response.error.hint}</p>
          {response.error.code === 'NOT_SIGNED_IN' ? (
            <a class="button button-primary" href="/api/auth/login">
              Sign in with GitHub
            </a>
          ) : (
            <Button onClick={() => void retry()}>Retry</Button>
          )}
          {error && <p role="alert">{error}</p>}
        </div>
      </main>
    );
  const data = response.value;
  return (
    <main class="projects hosted-workspace">
      <header class="projects-header">
        <h1 class="projects-title">
          Clara workspace <span class="projects-total">{data.projects.length} projects</span>
        </h1>
        <div class="workspace-controls">
          <Button kind="quiet" onClick={changeTheme}>
            Change theme
          </Button>
          <Button
            kind="quiet"
            onClick={() =>
              void fetch('/api/auth/logout', { method: 'POST' }).finally(() => location.assign('/'))
            }
          >
            Sign out
          </Button>
        </div>
      </header>
      {selected && !data.projects.some((p) => p.slug === selected) && (
        <p role="alert">Project not found. Select an existing project.</p>
      )}
      {notice && <p role="status">{notice}</p>}
      {!form && error && <p role="alert">{error}</p>}
      {!data.initialized ? (
        <EmptyState
          title="Set up your workspace"
          action={
            data.canChange ? (
              <Button kind="primary" disabled={busy} onClick={() => void command('initialize', {})}>
                Set up workspace
              </Button>
            ) : undefined
          }
        >
          Initialize the private data repository once. No example projects will be created.
        </EmptyState>
      ) : (
        <>
          <header class="projects-header">
            <h2 class="projects-title">Projects</h2>
            {data.canChange && (
              <Button kind="primary" onClick={() => open('create')}>
                Create project
              </Button>
            )}
          </header>
          {!data.projects.length ? (
            <EmptyState title="No projects yet">
              Create a project to start tracking tickets and study time.
            </EmptyState>
          ) : (
            <ul class="projects-list">
              {data.projects.map((p) => (
                <li class="projects-card" key={p.id}>
                  <div class="projects-top">
                    <span class="projects-mark" aria-hidden="true">
                      {p.key[0]}
                    </span>
                    <h2 class="projects-heading">
                      <span class="projects-name">{p.name}</span>
                      <span class="projects-key">{p.key}</span>
                    </h2>
                    <a
                      class="button button-primary button-sm"
                      href={href(p.slug)}
                      aria-label={'Open ' + p.name}
                    >
                      Open
                    </a>
                  </div>
                  <div class="workspace-controls">
                    <span class="projects-quiet">
                      {p.archived ? 'Archived · read-only' : 'Active'}
                    </span>
                    <a class="projects-here" href={href(p.slug, 'time')}>
                      Time tracking
                    </a>
                    {data.canChange &&
                      (p.archived ? (
                        <Button size="sm" onClick={() => open('restore', p)}>
                          Restore
                        </Button>
                      ) : (
                        <>
                          <Button size="sm" onClick={() => open('rename', p)}>
                            Rename
                          </Button>
                          <Button size="sm" onClick={() => open('archive', p)}>
                            Archive
                          </Button>
                        </>
                      ))}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      <Dialog
        open={!!form}
        title={
          form
            ? {
                create: 'Create project',
                rename: 'Rename project',
                archive: 'Archive project',
                restore: 'Restore project',
              }[form.action]
            : ''
        }
        onClose={close}
        footer={
          <>
            <Button disabled={busy} onClick={close}>
              Cancel
            </Button>
            <Button
              kind="primary"
              disabled={
                busy ||
                !form ||
                (form.action === 'create' &&
                  (!form.name.trim() || !/^[A-Z][A-Z0-9]{1,7}$/.test(form.key))) ||
                (form.action === 'rename' && !form.name.trim())
              }
              onClick={submit}
            >
              {busy
                ? 'Saving…'
                : form?.action === 'create'
                  ? 'Create project'
                  : form?.action === 'archive'
                    ? 'Archive project'
                    : form?.action === 'restore'
                      ? 'Restore project'
                      : 'Save name'}
            </Button>
          </>
        }
      >
        {form && (form.action === 'create' || form.action === 'rename') && (
          <Field id="workspace-name" label="Project name">
            <input
              id="workspace-name"
              class="input"
              autoFocus
              value={form.name}
              maxLength={120}
              onInput={(e) => {
                const name = e.currentTarget.value;
                patch({
                  name,
                  ...(form.action === 'create' &&
                  (!form.key ||
                    form.key ===
                      form.name
                        .toUpperCase()
                        .replace(/[^A-Z0-9]/g, '')
                        .slice(0, 8))
                    ? {
                        key: name
                          .toUpperCase()
                          .replace(/[^A-Z0-9]/g, '')
                          .slice(0, 8),
                      }
                    : {}),
                });
              }}
            />
          </Field>
        )}
        {form?.action === 'create' && (
          <>
            <Field
              id="workspace-key"
              label="Project key"
              hint="2–8 letters or digits, starting with a letter. Cannot change later."
            >
              <input
                id="workspace-key"
                class="input"
                maxLength={8}
                value={form.key}
                onInput={(e) => patch({ key: e.currentTarget.value.toUpperCase() })}
              />
            </Field>
            <Field
              id="workspace-zone"
              label="Timezone"
              hint="IANA timezone, for example America/New_York."
            >
              <input
                id="workspace-zone"
                class="input"
                value={form.timezone}
                onInput={(e) => patch({ timezone: e.currentTarget.value })}
              />
            </Field>
          </>
        )}
        {form?.action === 'archive' && (
          <p>
            Archive {form.project?.name}? Its history remains available; all writes will be blocked
            until restored.
          </p>
        )}
        {form?.action === 'restore' && (
          <p>Restore {form.project?.name} with its original tickets and time logs?</p>
        )}
        {error && (
          <p role="alert" class="field-message">
            {error}
          </p>
        )}
      </Dialog>
    </main>
  );
}
