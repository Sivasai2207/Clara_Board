import { useState } from 'preact/hooks';
import { Dialog } from '../../components/dialog.js';
import { Button } from '../../components/ui.js';
import type { Me, WorkspaceCard } from './api.js';
import { encode, orgRequest, useResource } from './api.js';
import {
  Badge,
  FormModal,
  type FormSpec,
  Heading,
  Load,
  mutation,
  Person,
  Table,
} from './parts.js';

type Credential = {
  id: string;
  projectId: string;
  label: string;
  scopes: string[];
  createdAt: string;
  expiresAt: string;
  revokedAt?: string;
  endpoint: string;
};
type Created = { credential: Credential; token: string; endpoint: string };
type LoginHistory = {
  entries: { at: string; action: 'session.login' | 'invitation.accept' }[];
};
const localTime = (at: string) => new Date(at).toLocaleString();
export function Account({ me }: { me: Me }) {
  const [refresh, setRefresh] = useState(0),
    [spec, setSpec] = useState<FormSpec>(),
    [secret, setSecret] = useState<Created>(),
    [copied, setCopied] = useState(''),
    [notice, setNotice] = useState('');
  const r = useResource<Credential[]>('/api/account/mcp-credentials', refresh);
  const w = useResource<WorkspaceCard[]>('/api/workspaces', refresh);
  const logins = useResource<LoginHistory>('/api/organization/account/login-history');
  const options =
    w.data?.flatMap((w) =>
      w.archived
        ? []
        : w.projects
            .filter((p) => !p.archived)
            .map((p) => ({ value: p.id, label: w.name + ' / ' + p.name })),
    ) ?? [];
  const label = (id: string) =>
    w.data?.flatMap((w) => w.projects).find((p) => p.id === id)?.name ?? 'No current access';
  const create = () =>
    setSpec({
      title: 'Create MCP credential',
      description:
        'Choose a single project and explicit permissions. The secret is shown once; store it in your agent’s secret manager. Agents cannot grant access or log human time.',
      label: 'Create credential',
      fields: [
        {
          id: 'projectId',
          label: 'Project',
          required: true,
          options: [{ value: '', label: 'Select authorized project' }, ...options],
        },
        { id: 'label', label: 'Credential label', required: true },
        {
          id: 'scope',
          label: 'Permissions',
          options: [
            { value: 'tickets:read', label: 'Read tickets (recommended)' },
            { value: 'tickets:read,tickets:write', label: 'Read and write tickets' },
            { value: 'tickets:read,comments:write', label: 'Read tickets and write comments' },
            {
              value: 'tickets:read,tickets:write,comments:write',
              label: 'Read and write tickets and comments',
            },
          ],
        },
        {
          id: 'expiryDays',
          label: 'Expires after (days)',
          type: 'number',
          initial: '30',
          required: true,
          hint: 'Between 1 and 90 days.',
        },
      ],
      submit: (v, key) =>
        orgRequest(
          '/api/account/mcp-credentials',
          'POST',
          {
            projectId: v.projectId,
            label: v.label,
            scopes: v.scope?.split(','),
            expiryDays: Number(v.expiryDays),
          },
          { key },
        ),
    });
  async function copy(value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopied('Copied to clipboard.');
    } catch {
      setCopied('Clipboard unavailable. Select the value and copy it manually.');
    }
  }
  function closeSecret() {
    setSecret(undefined);
    setCopied('');
  }
  return (
    <>
      <Heading
        title="My account"
        description="Your verified GitHub identity and project integrations."
      />
      {notice && (
        <p role="status" class="org-notice">
          {notice}
        </p>
      )}
      <section class="org-surface">
        <Person name={me.user.name || me.user.login} login={me.user.login} />
        <div class="org-actions">
          <Badge>{me.user.role}</Badge>
          <Badge>{me.user.status}</Badge>
        </div>
        <div class="org-details">
          <p>
            Project access is managed by your organization. Only credentials for accessible projects
            can be created.
          </p>
        </div>
      </section>
      <section class="org-surface">
        <h2>Recent sign-ins</h2>
        <p class="org-muted">Clara asks you to sign in again after one hour of inactivity.</p>
        {me.user.lastLoginAt && (
          <p>
            Last sign-in:{' '}
            <time dateTime={me.user.lastLoginAt}>{localTime(me.user.lastLoginAt)}</time>
          </p>
        )}
        {logins.data ? (
          <Table
            heads={['Date and time', 'Event']}
            rows={logins.data.entries.map(({ at, action }) => [
              <time dateTime={at}>{localTime(at)}</time>,
              action === 'invitation.accept' ? 'Invitation accepted' : 'Signed in',
            ])}
            empty="No sign-ins recorded"
          />
        ) : (
          <Load error={logins.error} retry={logins.retry} />
        )}
      </section>
      <section class="org-surface">
        <div class="org-section-heading">
          <h2>MCP integrations</h2>
          <Button kind="primary" disabled={!options.length} onClick={create}>
            Create credential
          </Button>
        </div>
        <p class="org-muted">
          Credentials are project-scoped and revocable. Use a client that supports Streamable HTTP
          and custom Authorization headers.
        </p>
        {!r.data ? (
          <Load error={r.error} retry={r.retry} />
        ) : (
          <Table
            heads={['Label', 'Project', 'Scopes', 'Expiry', 'Status', 'Action']}
            rows={r.data.map((c) => [
              c.label,
              label(c.projectId),
              c.scopes.join(', '),
              c.expiresAt.slice(0, 10),
              <Badge>
                {c.revokedAt
                  ? 'Revoked'
                  : Date.parse(c.expiresAt) < Date.now()
                    ? 'Expired'
                    : 'Active'}
              </Badge>,
              !c.revokedAt ? (
                <Button
                  size="sm"
                  kind="danger"
                  onClick={() =>
                    setSpec({
                      title: 'Revoke MCP credential',
                      description:
                        'Agents using this credential will no longer be able to access the project.',
                      fields: [],
                      danger: true,
                      label: 'Revoke credential',
                      submit: mutation(
                        '/api/account/mcp-credentials/' + encode(c.id),
                        'DELETE',
                        () => ({}),
                      ),
                    })
                  }
                >
                  Revoke
                </Button>
              ) : (
                '—'
              ),
            ])}
            empty="No MCP credentials"
          />
        )}
      </section>
      <FormModal
        spec={spec}
        close={() => setSpec(undefined)}
        done={(value) => {
          setSpec(undefined);
          setRefresh((v) => v + 1);
          const result = value as Created | undefined;
          if (result?.token && result.endpoint) {
            setCopied('');
            setSecret(result);
          } else setNotice('Credential updated.');
        }}
      />
      <Dialog
        open={!!secret}
        title="Save your MCP credential"
        onClose={closeSecret}
        footer={
          <Button kind="primary" onClick={closeSecret}>
            Done
          </Button>
        }
      >
        {secret && (
          <>
            <p class="org-notice">
              This is the only time you will see the secret. Do not commit it to source code or
              share it.
            </p>
            <label class="org-filter">
              Endpoint
              <input
                class="input"
                readOnly
                value={location.origin + secret.endpoint}
                onFocus={(e) => e.currentTarget.select()}
              />
            </label>
            <Button onClick={() => void copy(location.origin + secret.endpoint)}>
              Copy endpoint
            </Button>
            <label class="org-filter">
              Secret token
              <input
                class="input"
                readOnly
                value={secret.token}
                onFocus={(e) => e.currentTarget.select()}
              />
            </label>
            <Button onClick={() => void copy(secret.token)}>Copy token</Button>
            <h3>Client configuration example</h3>
            <pre class="org-code">
              {JSON.stringify(
                {
                  url: location.origin + secret.endpoint,
                  headers: { Authorization: 'Bearer ${CLARA_PROJECT_TOKEN}' },
                },
                null,
                2,
              )}
            </pre>
            <p class="org-muted">
              Use your client’s MCP configuration format and inject the secret from its environment
              or secret manager.
            </p>
            {copied && <p role="status">{copied}</p>}
          </>
        )}
      </Dialog>
    </>
  );
}
