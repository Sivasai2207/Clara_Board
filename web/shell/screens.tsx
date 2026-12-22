/**
 * What the page shows when it has no board to show, and the banners over a board it cannot
 * fully trust: offline, or with files that could not be read. Every one says what happened
 * and what to do (docs/DESIGN.md, "Words").
 */
import type { ComponentChildren } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { AlertIcon, InfoIcon, LockIcon } from '../icons.js';
import { actorName, utcStamp } from '../lib/format.js';
import { useClara } from '../state/context.js';
import { organizationProject } from '../state/organization.js';
import { formatRoute } from '../state/router.js';

function Screen({
  icon,
  title,
  children,
}: {
  icon?: ComponentChildren;
  title: string;
  children: ComponentChildren;
}) {
  return (
    <main class="screen" id="clara-main">
      <div class="screen-box">
        {icon === undefined ? null : <div class="screen-icon">{icon}</div>}
        <h1 class="screen-title">{title}</h1>
        {children}
      </div>
    </main>
  );
}

/** Where the hosted board signs in and out (server/hosted.ts). */
const SIGN_IN = '/api/auth/login';
const SIGN_OUT = '/api/auth/logout';

function signOut(): void {
  void fetch(SIGN_OUT, { method: 'POST', credentials: 'same-origin' })
    .catch(() => undefined)
    .finally(() => location.assign('/'));
}

/** The hosted board, before anyone has signed in. */
function SignIn() {
  return (
    <Screen icon={<LockIcon size={20} />} title="Sign in to see this board">
      <p class="screen-text">
        This board lives in a GitHub repository. Sign in with GitHub, and you can read it and change
        it exactly as far as the repository lets you.
      </p>
      <p class="screen-text">
        <a class="button button-primary" href={SIGN_IN}>
          Sign in with GitHub
        </a>
      </p>
      <p class="screen-text screen-quiet">
        Your GitHub token stays in an encrypted cookie in this browser; the board keeps nothing.
      </p>
    </Screen>
  );
}

/** The key is missing or is not this server's, or, hosted, nobody has signed in. */
export function Locked() {
  const { store } = useClara();
  if (store.account.value?.signedIn === false) return <SignIn />;
  return (
    <Screen icon={<LockIcon size={20} />} title="This page needs its key">
      <p class="screen-text">
        Open the link that <code>clara serve</code> printed in the terminal. It carries a key that
        lets this browser use the board, and the key never leaves this computer.
      </p>
      <p class="screen-text screen-quiet">
        Started the server again? Each run makes a new key, so use the new link.
      </p>
    </Screen>
  );
}

/** A direct link to a manager-only inbox in an otherwise accessible project. */
export function NeedsUnavailable() {
  return (
    <Screen icon={<LockIcon size={20} />} title="Needs you is unavailable">
      <p class="screen-text">Only project managers and organization admins can open this inbox.</p>
      <a class="button button-primary" href={formatRoute({ view: 'home', params: {} })}>
        Return to project home
      </a>
    </Screen>
  );
}

/** Before the first board has arrived. */
export function Waiting() {
  const { store } = useClara();
  const problem = store.problem.value;
  if (problem !== undefined) {
    return (
      <Screen icon={<AlertIcon size={20} />} title="The board cannot be read">
        <p class="screen-text">{problem.message}</p>
        <p class="screen-text screen-quiet">{problem.hint}</p>
      </Screen>
    );
  }
  if (store.connection.value === 'offline') {
    return (
      <Screen title="Clara’s server is not answering">
        <p class="screen-text">
          Check that <code>clara serve</code> is still running in the terminal. This page keeps
          trying, and shows the board as soon as the server answers.
        </p>
      </Screen>
    );
  }
  return (
    <Screen title="Connecting to the board…">
      <p class="screen-text screen-quiet">This takes a moment on a large board.</p>
    </Screen>
  );
}

function OtherTimers() {
  const [other, setOther] = useState<
    { slug: string; name: string; ticket: string; stopped: boolean }[]
  >([]);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    const refresh = () =>
      void fetch('/api/workspace/timers', { cache: 'no-store' })
        .then(async (r) => {
          if (!r.ok) throw Error();
          const body = (await r.json()) as { value: typeof other };
          if (live) {
            setOther(
              body.value.filter(
                (t) =>
                  t.slug !==
                  (organizationProject()?.slug ??
                    new URLSearchParams(location.search).get('project')),
              ),
            );
            setFailed(false);
          }
        })
        .catch(() => {
          if (live) setFailed(true);
        });
    refresh();
    const visible = () => {
      if (document.visibilityState === 'visible') refresh();
    };
    document.addEventListener('visibilitychange', visible);
    return () => {
      live = false;
      document.removeEventListener('visibilitychange', visible);
    };
  }, []);
  return (
    <>
      {other.map((t) => (
        <p class="banner" key={t.slug}>
          <InfoIcon size={14} />
          <span>
            {t.stopped ? 'Pending timer review' : 'Running timer'} in {t.name} · {t.ticket}.{' '}
            <a class="banner-action" href={'/?project=' + encodeURIComponent(t.slug) + '#/time'}>
              Open project
            </a>
          </span>
        </p>
      ))}
      {failed && (
        <p class="banner" role="status">
          Other project timers could not be checked.{' '}
          <a href={organizationProject() ? '/#/workspaces' : '/#/projects'}>Open workspace</a>
        </p>
      )}
    </>
  );
}

/** Over a board that is shown but may be behind, or missing files. */
export function Banners() {
  const { store } = useClara();
  const offline = store.connection.value === 'offline';
  const problems = store.board.value?.problems ?? [];
  const problem = store.problem.value;
  const simulation = store.simulation.value;
  const snapshot = store.readOnly;
  const account = store.account.value;
  if (
    account === undefined &&
    !offline &&
    problems.length === 0 &&
    problem === undefined &&
    simulation === undefined &&
    snapshot === undefined
  ) {
    return null;
  }
  return (
    <div class="banners">
      {account?.hostedWorkspace && <OtherTimers />}
      {account?.archived && (
        <p class="banner" role="note">
          <InfoIcon size={14} /> Archived project · read-only.{' '}
          <a href={organizationProject() ? '/#/workspaces' : '/#/projects'}>
            Restore from workspace
          </a>
        </p>
      )}
      {snapshot === undefined ? null : (
        // In UTC, so every reader of the same snapshot reads the same moment.
        <p class="banner banner-snapshot" role="note">
          <InfoIcon size={14} />
          <span>
            A snapshot of the board as it stood on {utcStamp(snapshot.at)} UTC
            {snapshot.commit === undefined ? null : <>, at commit {snapshot.commit.slice(0, 7)}</>}.
            It changes when the board is exported again.
          </span>
        </p>
      )}
      {account === undefined ? null : (
        <p class="banner banner-simulation" role="note">
          <InfoIcon size={14} />
          {account.signedIn ? (
            <span>
              {account.hostedWorkspace && (
                <>
                  {store.board.value?.config.name} ({store.board.value?.config.key}) ·{' '}
                </>
              )}
              Signed in with GitHub as {actorName(store.me.value ?? '')}
              {account.repo === undefined ? null : <>, on {account.repo}</>}.{' '}
              {account.canChange === false && !account.archived ? (
                <>
                  GitHub gives this account read access only, so nothing here can be changed. Ask
                  someone who looks after the repository for write access, then sign in again.{' '}
                </>
              ) : null}
              <button type="button" class="banner-action" onClick={signOut}>
                Sign out
              </button>
            </span>
          ) : (
            <span>
              Reading without signing in, so nothing here can be changed.{' '}
              <a class="banner-action" href={SIGN_IN}>
                Sign in with GitHub
              </a>{' '}
              to change it.
            </span>
          )}
        </p>
      )}
      {simulation === undefined ? null : (
        <p class="banner banner-simulation" role="note">
          <InfoIcon size={14} />
          <span>{simulation}</span>
        </p>
      )}
      {offline ? (
        <p class="banner" role="status">
          <AlertIcon size={14} />
          <span>
            Lost touch with <code>clara serve</code>. Trying again; changes made now will not save
            until it answers.
          </span>
        </p>
      ) : null}
      {problem === undefined ? null : (
        <p class="banner banner-danger" role="alert">
          <AlertIcon size={14} />
          <span>
            {problem.message} {problem.hint}
          </span>
        </p>
      )}
      {problems.length === 0 ? null : (
        <details class="banner banner-details">
          <summary>
            <AlertIcon size={14} />
            <span>
              {problems.length === 1
                ? '1 file on the board could not be read, so its ticket is not shown.'
                : `${problems.length} files on the board could not be read, so their tickets are not shown.`}
            </span>
          </summary>
          <ul class="banner-list">
            {problems.map((found) => (
              <li key={found.path}>
                <code>{found.path}</code>: {found.message} {found.hint}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
