import { organizationProject } from '../../state/organization.js';
import { projectApi } from './api.js';
import { Effort } from './effort.js';
export function NativeEffort() {
  const org = organizationProject();
  if (!org) return null;
  return (
    <Effort
      base={projectApi(org.workspaceId, org.projectId) + '/effort'}
      project={{ wid: org.workspaceId, pid: org.projectId }}
      title={org.canManage ? 'Team effort' : 'My effort'}
    />
  );
}
