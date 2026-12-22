import { EmptyState } from '../../components/ui.js';
import { organizationProject } from '../../state/organization.js';
import { projectApi } from './api.js';
import { Members } from './members.js';
export function NativePeople() {
  const current = organizationProject();
  if (!current) return <EmptyState title="No organization context" />;
  return (
    <div class="org-native-page">
      <Members
        base={projectApi(current.workspaceId, current.projectId)}
        orgAdmin={current.admin}
        scopeId={current.projectId}
        title="Project people"
        description={current.projectName + ' · Direct and inherited access'}
      />
    </div>
  );
}
