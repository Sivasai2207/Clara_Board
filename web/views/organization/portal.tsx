import { useEffect, useState } from 'preact/hooks';
import { Dialog } from '../../components/dialog.js';
import { Button, Mark } from '../../components/ui.js';
import {
  ActivityIcon,
  ClaraIcon,
  FolderIcon,
  HomeIcon,
  LockIcon,
  MenuIcon,
  MoonIcon,
  PersonIcon,
  ReviewIcon,
  SettingsIcon,
  SunIcon,
} from '../../icons.js';
import { applyTheme, readTheme } from '../../lib/theme.js';
import { Account } from './account.js';
import { AdminScreen } from './admin.js';
import {
  isScopeUnavailable,
  type Me,
  type OrganizationResponse,
  useResource,
  type WaitingMe,
  type WorkspaceCard,
  workspaceApi,
  workspaceHref,
} from './api.js';
import { Workspaces } from './catalog.js';
import { Effort } from './effort.js';
import { Members } from './members.js';
import { Heading, Load } from './parts.js';
import { takeOrganizationIdleReason } from './session-idle.js';

export function segments(hash = location.hash) {
  return (
    hash
      .replace(/^#\/?/, '')
      .split('?')[0]
      ?.split('/')
      .filter(Boolean)
      .map((s) => {
        try {
          return decodeURIComponent(s);
        } catch {
          return s;
        }
      }) ?? []
  );
}
export function isNativeProjectRoute(hash: string) {
  const p = segments(hash);
  return p[0] === 'workspaces' && !!p[1] && p[2] === 'projects' && !!p[3];
}
const navigation = [
  { name: 'Overview', href: '/#/organization', icon: HomeIcon, admin: true },
  { name: 'Workspaces', href: '/#/workspaces', icon: FolderIcon, admin: false },
  { name: 'People', href: '/#/organization/people', icon: PersonIcon, admin: true },
  { name: 'Teams', href: '/#/organization/teams', icon: ClaraIcon, admin: true },
  { name: 'Access', href: '/#/organization/access', icon: LockIcon, admin: true },
  { name: 'Effort', href: '/#/organization/effort', icon: ActivityIcon, admin: true },
  { name: 'Audit', href: '/#/organization/audit', icon: ReviewIcon, admin: true },
  { name: 'Settings', href: '/#/organization/settings', icon: SettingsIcon, admin: true },
  { name: 'Account', href: '/#/account', icon: SettingsIcon, admin: false },
];
function storage() {
  try {
    return localStorage;
  } catch {
    return undefined;
  }
}
function Nav({ me, parts, close }: { me: Me; parts: string[]; close: () => void }) {
  const active =
    parts[0] === 'organization'
      ? parts[1]
        ? '/#/organization/' + parts[1]
        : '/#/organization'
      : parts[0] === 'account'
        ? '/#/account'
        : '/#/workspaces';
  return (
    <nav aria-label="Organization navigation" class="nav org-nav">
      <ul class="nav-list">
        {navigation
          .filter((item) => !item.admin || me.admin)
          .map((item) => (
            <li key={item.href}>
              <a
                href={item.href}
                onClick={close}
                class={active === item.href ? 'nav-item nav-item-here' : 'nav-item'}
                aria-current={active === item.href ? 'page' : undefined}
              >
                <item.icon />
                <span>{item.name}</span>
              </a>
            </li>
          ))}
      </ul>
    </nav>
  );
}
function ContextBreadcrumb({ parts, workspace }: { parts: string[]; workspace: WorkspaceCard }) {
  return (
    <nav aria-label="Breadcrumb" class="org-breadcrumb">
      <a href="/#/workspaces">Workspaces</a>
      <span aria-hidden="true">/</span>
      <a href={workspaceHref(workspace.id)}>{workspace.name}</a>
      {parts[2] === 'members' && (
        <>
          <span aria-hidden="true">/</span>
          <span>People</span>
        </>
      )}
      {parts[2] === 'effort' && (
        <>
          <span aria-hidden="true">/</span>
          <span>Effort</span>
        </>
      )}
    </nav>
  );
}
export type BlockedScope =
  | { kind: 'workspace' }
  | { kind: 'project'; workspaceName?: string }
  | { kind: 'temporary' };

function ScopeDenied({ block }: { block: BlockedScope }) {
  const workspace = block.kind === 'workspace';
  const unavailable = block.kind === 'temporary';
  return (
    <Heading
      title={
        unavailable
          ? 'Unable to open this page'
          : workspace
            ? 'Workspace access denied'
            : 'Project unavailable'
      }
      description={
        unavailable
          ? 'Clara could not verify your access. Try again or return home.'
          : workspace
            ? 'You don’t have access to this workspace.'
            : block.workspaceName
              ? `You don’t have access to this project in ${block.workspaceName}.`
              : 'The project does not exist or you don’t have access.'
      }
      actions={
        <>
          {unavailable && <Button onClick={() => location.reload()}>Try again</Button>}
          <a class="button button-primary" href="/">
            Return to home page
          </a>
        </>
      }
    />
  );
}

function RoutedBody({
  parts,
  me,
  blocked,
}: {
  parts: string[];
  me: Me;
  blocked?: BlockedScope | undefined;
}) {
  const wid = parts[0] === 'workspaces' ? parts[1] : undefined;
  const r = useResource<WorkspaceCard>(wid && !blocked ? workspaceApi(wid) : undefined);
  if (blocked) return <ScopeDenied block={blocked} />;
  if (wid && isScopeUnavailable(r.requestError))
    return <ScopeDenied block={{ kind: 'workspace' }} />;
  if (wid && !r.data) return <Load error={r.error} retry={r.retry} />;
  return (
    <>
      {r.data && <ContextBreadcrumb parts={parts} workspace={r.data} />}
      <Body parts={parts} me={me} />
    </>
  );
}

function Body({ parts, me }: { parts: string[]; me: Me }) {
  if (parts[0] === 'organization') return <AdminScreen me={me} parts={parts} />;
  if (parts[0] === 'account') return <Account me={me} />;
  const wid = parts[0] === 'workspaces' ? parts[1] : undefined;
  if (wid && parts[2] === 'members')
    return (
      <Members
        base={workspaceApi(wid)}
        orgAdmin={me.admin}
        scopeId={wid}
        title="Workspace people"
        description="Direct and inherited workspace access."
        workspace
      />
    );
  if (wid && parts[2] === 'effort')
    return <Effort base={workspaceApi(wid) + '/effort'} title="Workspace effort" />;
  return <Workspaces key={wid ?? 'all'} me={me} {...(wid ? { wid } : {})} />;
}
function SignIn({ response }: { response: Extract<OrganizationResponse, { ok: false }> }) {
  const signedOut = response.error.code === 'NOT_SIGNED_IN';
  const [sessionEnded] = useState(takeOrganizationIdleReason);
  return (
    <main class="screen">
      <div class="screen-box">
        <div class="org-login-mark">
          <ClaraIcon size={32} />
        </div>
        <h1 class="screen-title">{signedOut ? 'Sign in to Clara' : 'Access unavailable'}</h1>
        <p class="screen-text">
          {signedOut
            ? sessionEnded
              ? 'Your session ended. Sign in again to continue.'
              : 'A private workspace for your projects and team.'
            : response.error.message}
        </p>
        <p class="screen-text screen-quiet">
          {signedOut
            ? 'Sign in with GitHub. Your Clara administrator controls which projects you can open.'
            : response.error.hint || 'Contact your administrator if you need access.'}
        </p>
        {signedOut ? (
          <a
            class="button button-primary"
            href={'/api/auth/login?return=' + encodeURIComponent(location.hash)}
          >
            Sign in with GitHub
          </a>
        ) : (
          <>
            <Button onClick={() => location.reload()}>Try again</Button>
            <a
              class="button button-secondary"
              href={'/api/auth/login?return=' + encodeURIComponent(location.hash)}
            >
              Use another GitHub account
            </a>
          </>
        )}
      </div>
    </main>
  );
}
function WaitingForAccess({ me }: { me: WaitingMe }) {
  const [error, setError] = useState('');
  const denied = segments()[0] === 'workspaces' && !!segments()[1];
  async function logout() {
    setError('');
    try {
      const r = await fetch('/api/auth/logout', { method: 'POST', cache: 'no-store' });
      if (!r.ok) throw Error('Could not sign out. Try again.');
      location.assign('/');
    } catch {
      setError('Could not sign out. Try again.');
    }
  }
  return (
    <main class="screen">
      <div class="screen-box">
        <div class="org-login-mark">
          <ClaraIcon size={32} />
        </div>
        <h1 class="screen-title">
          {denied ? 'Workspace access denied' : 'No projects assigned yet'}
        </h1>
        <p class="screen-text">
          {denied
            ? 'You don’t have access to this workspace.'
            : `You’re signed in as @${me.githubLogin}, but no project has been assigned to you.`}
        </p>
        <p class="screen-text screen-quiet">
          {me.canCompleteOnboarding
            ? 'Refresh to finish accepting your invitation.'
            : 'Sign in again to finish registering. Project access is assigned by your Clara administrator.'}
        </p>
        <div class="org-actions">
          {denied ? (
            <a class="button button-primary" href="/">
              Return to home page
            </a>
          ) : me.canCompleteOnboarding ? (
            <Button kind="primary" onClick={() => location.reload()}>
              Refresh access
            </Button>
          ) : (
            <a class="button button-primary" href="/api/auth/login">
              Sign in again with GitHub
            </a>
          )}
          <Button kind="secondary" onClick={() => void logout()}>
            Sign out
          </Button>
        </div>
        {error && <p role="alert">{error}</p>}
      </div>
    </main>
  );
}

export function Portal({
  initial,
  blockedScope,
}: {
  initial: OrganizationResponse;
  blockedScope?: BlockedScope;
}) {
  const [parts, setParts] = useState(() => segments());
  const [hash, setHash] = useState(location.hash);
  const [theme, setTheme] = useState(() => readTheme(storage()));
  const [menu, setMenu] = useState(false),
    [logoutError, setLogoutError] = useState('');
  const [blocked, setBlocked] = useState(blockedScope);
  useEffect(() => {
    applyTheme(theme, document.documentElement, storage());
  }, [theme]);
  useEffect(() => {
    const change = () => {
      if (isNativeProjectRoute(location.hash)) {
        location.reload();
        return;
      }
      setParts(segments());
      setHash(location.hash);
      setBlocked(undefined);
      setMenu(false);
      document.getElementById('clara-main')?.focus();
    };
    window.addEventListener('hashchange', change);
    if (!location.hash && initial.ok && initial.value.onboardingStatus !== 'WAITING')
      history.replaceState(history.state, '', '/#/workspaces');
    return () => window.removeEventListener('hashchange', change);
  }, [initial.ok]);
  if (!initial.ok) return <SignIn response={initial} />;
  if (initial.value.onboardingStatus === 'WAITING') return <WaitingForAccess me={initial.value} />;
  const me = initial.value;
  const close = () => setMenu(false);
  const logout = async () => {
    setLogoutError('');
    try {
      const r = await fetch('/api/auth/logout', { method: 'POST', cache: 'no-store' });
      if (!r.ok) throw Error('Could not sign out. Try again.');
      location.assign('/');
    } catch (e) {
      setLogoutError(e instanceof Error ? e.message : 'Could not sign out.');
    }
  };
  const footer = (
    <div class="org-footer">
      <div class="org-account-summary">
        <Mark actor={me.user.name || me.user.login} size="lg" />
        <div>
          <strong>{me.user.name || me.user.login}</strong>
          <small>
            {me.user.role === 'OWNER' ? 'Super admin' : me.user.role === 'ADMIN' ? 'Admin' : 'User'}
          </small>
        </div>
      </div>
      <Button
        kind="quiet"
        icon={theme === 'dark' ? <SunIcon /> : <MoonIcon />}
        onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
      >
        {theme === 'dark' ? 'Light theme' : 'Dark theme'}
      </Button>
      <Button kind="quiet" onClick={() => void logout()}>
        Sign out
      </Button>
      {logoutError && <p role="alert">{logoutError}</p>}
    </div>
  );
  const brand = (
    <a class="org-brand" href="/#/workspaces">
      <ClaraIcon size={22} />
      <div>
        <strong>Clara</strong>
        <small>{me.organization.name}</small>
      </div>
    </a>
  );
  const display =
    parts[0] === 'organization'
      ? 'Organization'
      : parts[0] === 'account'
        ? 'Account'
        : 'Workspaces';
  return (
    <div class="org-shell">
      <button
        class="skip-link"
        type="button"
        onClick={() => document.getElementById('clara-main')?.focus()}
      >
        Skip to content
      </button>
      <aside class="org-sidebar">
        {brand}
        <Nav me={me} parts={parts} close={close} />
        {footer}
      </aside>
      <div class="org-main">
        <header class="org-topbar">
          <div class="org-actions">
            <Button
              class="org-menu-button"
              kind="quiet"
              icon={<MenuIcon />}
              aria-label="Open navigation"
              onClick={() => setMenu(true)}
            />
            <span class="org-top-label">{display}</span>
          </div>
          <span class="org-muted">{me.organization.name}</span>
        </header>
        <main id="clara-main" tabIndex={-1} class="org-content">
          <RoutedBody key={hash} parts={parts} me={me} blocked={blocked} />
        </main>
      </div>
      <Dialog open={menu} label="Navigation" class="sheet" onClose={close}>
        <div class="org-mobile-nav">
          {brand}
          <Nav me={me} parts={parts} close={close} />
          {footer}
        </div>
      </Dialog>
    </div>
  );
}
