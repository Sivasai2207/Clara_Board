import type { OrgSnapshot } from '../library/organization/types.js';
import type { GithubIdentity } from './organization-identity.js';

export const waitingCookie = '__Host-clara-org-waiting';
export const waitingSeconds = 60 * 60;

interface WaitingIdentity {
  identity: GithubIdentity;
  expiresAt: number;
}

export function waitingIdentity(identity: GithubIdentity, now: number): WaitingIdentity {
  return { identity, expiresAt: now + waitingSeconds * 1000 };
}

export function readWaiting(value: unknown, now: number): WaitingIdentity | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const { identity, expiresAt } = value as Partial<WaitingIdentity>;
  if (
    !identity ||
    typeof identity.id !== 'string' ||
    !/^[1-9]\d{0,19}$/.test(identity.id) ||
    typeof identity.login !== 'string' ||
    !/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/.test(identity.login) ||
    typeof identity.name !== 'string' ||
    !Number.isSafeInteger(expiresAt) ||
    (expiresAt ?? 0) <= now
  )
    return undefined;
  return { identity, expiresAt: expiresAt as number };
}

export function waitingView(s: OrgSnapshot, identity: GithubIdentity, now: Date) {
  const member = s.manifest.users.find((u) => u.githubId === identity.id);
  return {
    onboardingStatus: 'WAITING' as const,
    githubLogin: identity.login,
    canCompleteOnboarding:
      member?.status === 'INVITED' &&
      !!member.inviteExpires &&
      member.inviteExpires > now.toISOString(),
    admin: false as const,
  };
}
