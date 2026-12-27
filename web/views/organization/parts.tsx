import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { Dialog } from '../../components/dialog.js';
import { Button, EmptyState, Field, Mark, Skeleton } from '../../components/ui.js';
import { encode, orgRequest, type UserRow, useResource } from './api.js';

export function Heading({
  title,
  description,
  actions,
}: {
  title: string;
  description?: string;
  actions?: ComponentChildren;
}) {
  return (
    <header class="org-heading">
      <div>
        <h1>{title}</h1>
        {description && <p>{description}</p>}
      </div>
      {actions && <div class="org-actions">{actions}</div>}
    </header>
  );
}
export function Load({ error, retry }: { error?: string | undefined; retry: () => void }) {
  return error ? (
    <EmptyState
      title="Unable to load this page"
      action={<Button onClick={retry}>Try again</Button>}
    >
      {error}
    </EmptyState>
  ) : (
    <div aria-busy="true" class="org-surface">
      <Skeleton rows={5} />
    </div>
  );
}
export function Badge({ children }: { children: ComponentChildren }) {
  return <span class="org-badge">{children}</span>;
}
export function Person({ name, login }: { name: string; login?: string | undefined }) {
  return (
    <div class="org-person">
      <Mark actor={name} size="lg" />
      <div>
        <strong>{name}</strong>
        {login && <small>@{login}</small>}
      </div>
    </div>
  );
}
export function Search({
  value,
  onChange,
  label = 'Search',
}: {
  value: string;
  onChange: (v: string) => void;
  label?: string;
}) {
  return (
    <input
      class="input org-search"
      type="search"
      aria-label={label}
      placeholder={label}
      value={value}
      onInput={(e) => onChange(e.currentTarget.value)}
    />
  );
}
export function Table({
  heads,
  rows,
  empty = 'Nothing to show',
}: {
  heads: string[];
  rows: ComponentChildren[][];
  empty?: string;
}) {
  if (!rows.length) return <EmptyState title={empty} />;
  return (
    // biome-ignore lint/a11y/noNoninteractiveTabindex: A scrollable table needs focus for keyboard scrolling.
    <section class="org-table-scroll" aria-label={heads.join(', ')} tabIndex={0}>
      <table class="org-table">
        <thead>
          <tr>
            {heads.map((h) => (
              <th key={h} scope="col">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr key={i}>
              {row.map((cell, j) => (
                <td key={j} data-label={heads[j]}>
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
export function Metric({
  title,
  value,
  foot,
}: {
  title: string;
  value: ComponentChildren;
  foot?: string;
}) {
  return (
    <div class="org-metric">
      <span>{title}</span>
      <strong>{value}</strong>
      {foot && <small>{foot}</small>}
    </div>
  );
}
export interface InputDef {
  id: string;
  label: string;
  initial?: string;
  hint?: string;
  type?: 'text' | 'date' | 'number' | 'textarea' | 'active-person';
  options?: { value: string; label: string }[];
  required?: boolean;
}
export interface FormSpec {
  title: string;
  description?: string;
  fields: InputDef[];
  label?: string;
  danger?: boolean;
  submit: (values: Record<string, string>, key: string) => Promise<unknown>;
}
export function ActivePersonPicker({
  id,
  value,
  onChange,
  mode = 'active',
}: {
  id: string;
  value: string;
  onChange: (v: string) => void;
  mode?: 'active' | 'grant';
}) {
  const [query, setQuery] = useState('');
  const [offset, setOffset] = useState(0);
  const q = query.trim();
  const grantMode = mode === 'grant';
  const filter = grantMode ? 'role=USER&excludeSuspended=true' : 'status=ACTIVE';
  const r = useResource<UserRow[]>(
    '/api/organization/users?' + filter + '&limit=51&offset=' + offset + '&q=' + encode(q),
  );
  const rows = r.data?.slice(0, 50) ?? [];
  const changePage = (next: number) => {
    if (value) onChange('');
    setOffset(next);
  };
  return (
    <>
      <input
        class="input"
        type="search"
        aria-label={grantMode ? 'Search people for grants' : 'Search active people'}
        placeholder="Search name or GitHub login"
        maxLength={120}
        value={query}
        onInput={(e) => {
          const next = e.currentTarget.value;
          if (next.trim() !== q) {
            if (value) onChange('');
            setOffset(0);
          }
          setQuery(next);
        }}
      />
      <select
        class="select"
        id={id}
        value={value}
        disabled={!r.data || rows.length === 0}
        onChange={(e) => onChange(e.currentTarget.value)}
      >
        <option value="">Select person</option>
        {rows.map((u) => (
          <option key={u.id} value={u.id}>
            {u.name || u.login} (@{u.login})
          </option>
        ))}
      </select>
      {r.error ? (
        <>
          <p role="alert" class="field-message">
            {r.error}
          </p>
          <Button size="sm" onClick={r.retry}>
            Try again
          </Button>
        </>
      ) : (
        <p role="status" class="org-muted">
          {!r.data
            ? 'Loading people…'
            : rows.length
              ? 'Showing ' + (offset + 1) + '–' + (offset + rows.length)
              : grantMode
                ? 'No people found for grants.'
                : 'No active people found.'}
        </p>
      )}
      <div
        class="org-actions"
        {...(grantMode ? { role: 'group', 'aria-label': 'Grant people pages' } : {})}
      >
        <Button size="sm" disabled={!offset} onClick={() => changePage(Math.max(0, offset - 50))}>
          Previous
        </Button>
        <Button
          size="sm"
          disabled={!r.data || r.data.length <= 50}
          onClick={() => changePage(offset + 50)}
        >
          Next
        </Button>
      </div>
    </>
  );
}
export function FormModal({
  spec,
  close,
  done,
}: {
  spec: FormSpec | undefined;
  close: () => void;
  done: (value: unknown) => void;
}) {
  const [values, setValues] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const held = useRef('');
  // A retry of unchanged input uses the same key; a changed payload gets a new key.
  useEffect(() => {
    if (!spec) return;
    setValues(
      Object.fromEntries(spec.fields.map((f) => [f.id, f.initial ?? f.options?.[0]?.value ?? ''])),
    );
    held.current = crypto.randomUUID();
    setError('');
    setBusy(false);
  }, [spec]);
  const update = (id: string, value: string) => {
    setValues((v) => ({ ...v, [id]: value }));
    held.current = crypto.randomUUID();
  };
  const submit = async () => {
    if (!spec || busy || spec.fields.some((f) => f.required && !values[f.id]?.trim())) return;
    setBusy(true);
    setError('');
    try {
      const result = await spec.submit(values, held.current);
      done(result);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Saving failed. Your input is kept; retry.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open={!!spec}
      title={spec?.title ?? ''}
      onClose={() => {
        if (!busy) close();
      }}
      footer={
        <>
          <Button disabled={busy} onClick={close}>
            Cancel
          </Button>
          <Button
            disabled={busy || !!spec?.fields.some((f) => f.required && !values[f.id]?.trim())}
            kind={spec?.danger ? 'danger-filled' : 'primary'}
            onClick={() => void submit()}
          >
            {busy ? 'Saving…' : (spec?.label ?? 'Save')}
          </Button>
        </>
      }
    >
      {spec?.description && <p class="org-muted">{spec.description}</p>}
      {spec?.fields.map((f) => (
        <Field
          key={f.id}
          id={'org-field-' + f.id}
          label={f.label}
          {...(f.hint ? { hint: f.hint } : {})}
        >
          {f.type === 'active-person' ? (
            <ActivePersonPicker
              id={'org-field-' + f.id}
              value={values[f.id] ?? ''}
              onChange={(v) => update(f.id, v)}
            />
          ) : f.options ? (
            <select
              class="select"
              id={'org-field-' + f.id}
              value={values[f.id] ?? ''}
              onChange={(e) => update(f.id, e.currentTarget.value)}
            >
              {f.options.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          ) : f.type === 'textarea' ? (
            <textarea
              class="input"
              rows={3}
              id={'org-field-' + f.id}
              value={values[f.id] ?? ''}
              onInput={(e) => update(f.id, e.currentTarget.value)}
            />
          ) : f.type === 'date' ? (
            <input
              id={'org-field-' + f.id}
              class="input"
              type="date"
              value={values[f.id] ?? ''}
              onInput={(e) => update(f.id, e.currentTarget.value)}
            />
          ) : f.type === 'number' ? (
            <input
              id={'org-field-' + f.id}
              class="input"
              type="number"
              value={values[f.id] ?? ''}
              onInput={(e) => update(f.id, e.currentTarget.value)}
            />
          ) : (
            <input
              id={'org-field-' + f.id}
              class="input"
              type="text"
              maxLength={240}
              value={values[f.id] ?? ''}
              onInput={(e) => update(f.id, e.currentTarget.value)}
            />
          )}
        </Field>
      ))}
      {error && (
        <p class="field-message" role="alert">
          {error}
        </p>
      )}
    </Dialog>
  );
}
export function mutation(
  path: string,
  method: string,
  body: (v: Record<string, string>) => unknown,
) {
  return (values: Record<string, string>, key: string) =>
    orgRequest<unknown>(path, method, body(values), { key });
}
