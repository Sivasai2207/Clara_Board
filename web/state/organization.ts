/** Organization mode is determined by the authenticated server probe at page start, never
 * from a query flag or local storage. This per-page context is presentation only; the
 * server authorizes every board request independently. A scope switch reloads the page. */
export interface NativeOrganization {
  workspaceId: string;
  workspaceName: string;
  projectId: string;
  projectName: string;
  slug: string;
  admin: boolean;
  canManage: boolean;
  /** Project-scoped read eligibility, independent of whether grants can currently change. */
  managerBoardRead: boolean;
  owner: boolean;
  legacyActor?: string;
  actors: Record<string, string>;
}
let current: NativeOrganization | undefined;
export function configureOrganization(value: NativeOrganization): void {
  current = value;
}
export function organizationProject(): NativeOrganization | undefined {
  return current;
}
/** Only managers can read the organization project's inbox and Brain, including when archived. */
export function canReadManagerBoard(): boolean {
  return current === undefined || current.managerBoardRead === true;
}
export function organizationActor(actor: string): string | undefined {
  return current?.actors[actor];
}
