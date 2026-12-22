import { useState } from 'preact/hooks';
import { Button } from '../../components/ui.js';
import { encode, useResource } from './api.js';
import { Badge, FormModal, type FormSpec, Load, mutation, Table } from './parts.js';

interface Credential {
  id: string;
  label: string;
  projectId: string;
  scopes: string[];
  expiresAt: string;
  revokedAt?: string;
}
export function PersonCredentials({ id }: { id: string }) {
  const [refresh, setRefresh] = useState(0),
    [spec, setSpec] = useState<FormSpec>();
  const base = '/api/organization/users/' + encode(id) + '/mcp-credentials';
  const r = useResource<Credential[]>(base, refresh);
  return (
    <section class="org-surface">
      <h2>MCP credentials</h2>
      <p class="org-muted">Never displays a credential secret. Revocation ends agent access.</p>
      {!r.data ? (
        <Load error={r.error} retry={r.retry} />
      ) : (
        <Table
          heads={['Label', 'Scopes', 'Expires', 'Status', 'Actions']}
          rows={r.data.map((c) => [
            c.label,
            c.scopes.join(', '),
            c.expiresAt.slice(0, 10),
            <Badge>
              {c.revokedAt
                ? 'Revoked'
                : Date.parse(c.expiresAt) < Date.now()
                  ? 'Expired'
                  : 'Active'}
            </Badge>,
            c.revokedAt ? (
              '—'
            ) : (
              <Button
                size="sm"
                kind="danger"
                onClick={() =>
                  setSpec({
                    title: 'Revoke MCP credential',
                    description: 'This credential immediately loses all access.',
                    fields: [],
                    label: 'Revoke credential',
                    danger: true,
                    submit: mutation(base + '/' + encode(c.id) + '/revoke', 'POST', () => ({})),
                  })
                }
              >
                Revoke
              </Button>
            ),
          ])}
          empty="No credentials"
        />
      )}
      <FormModal
        spec={spec}
        close={() => setSpec(undefined)}
        done={() => {
          setSpec(undefined);
          setRefresh((v) => v + 1);
        }}
      />
    </section>
  );
}
