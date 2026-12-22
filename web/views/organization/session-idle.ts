/** Only the server decides whether a cookie is still authorized. The client hides
 * the old page and restarts sign-in when that server-side deadline is reached. */
export interface OrganizationSessionWindow {
  idleExpiresAt: string;
  absoluteExpiresAt: string;
  serverNow: string;
}

const ROOT = '/api/auth/activity';
const INTERVAL = 30_000;
const TIMEOUT = 8_000;
const reasonKey = 'clara:session-ended';
const inputEvents = ['pointerdown', 'keydown', 'wheel'] as const;

function millisLeft(session: OrganizationSessionWindow): number {
  return (
    Math.min(Date.parse(session.idleExpiresAt), Date.parse(session.absoluteExpiresAt)) -
    Date.parse(session.serverNow)
  );
}

function setReason() {
  try {
    sessionStorage.setItem(reasonKey, 'idle');
  } catch {
    // Storage can be unavailable; the normal sign-in screen still works.
  }
}

export function takeOrganizationIdleReason(): boolean {
  try {
    const expired = sessionStorage.getItem(reasonKey) === 'idle';
    sessionStorage.removeItem(reasonKey);
    return expired;
  } catch {
    return false;
  }
}

export function installOrganizationIdle(
  session: OrganizationSessionWindow | undefined,
): () => void {
  if (!session || !Number.isFinite(millisLeft(session))) return () => {};
  let deadline = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let lastRequest = -Infinity;
  let activityInFlight = false;
  let checking = false;
  let disposed = false;
  const abort = new AbortController();

  function finish() {
    if (disposed) return;
    cleanup();
    setReason();
    // Preserve a same-origin deep link for GitHub reauthentication.
    location.reload();
  }
  function arm(next: OrganizationSessionWindow) {
    const remaining = millisLeft(next);
    if (!Number.isFinite(remaining) || disposed) return;
    deadline = Date.now() + Math.max(0, remaining);
    clearTimeout(timer);
    timer = setTimeout(checkIfDue, Math.max(0, remaining));
  }
  async function request<T>(url: string, method: 'GET' | 'POST') {
    const controller = new AbortController();
    const cancel = () => controller.abort();
    abort.signal.addEventListener('abort', cancel, { once: true });
    const pending = setTimeout(cancel, TIMEOUT);
    try {
      const r = await fetch(url, {
        method,
        cache: 'no-store',
        credentials: 'same-origin',
        signal: controller.signal,
      });
      const data = (await r.json().catch(() => undefined)) as
        | { ok?: boolean; value?: T; error?: { code?: string } }
        | undefined;
      return { status: r.status, data };
    } finally {
      clearTimeout(pending);
      abort.signal.removeEventListener('abort', cancel);
    }
  }
  async function checkIfDue() {
    if (disposed || checking) return;
    // A short setTimeout may fire just before Date.now advances to the deadline.
    const remaining = deadline - Date.now();
    if (remaining > 0) {
      clearTimeout(timer);
      timer = setTimeout(checkIfDue, remaining);
      return;
    }
    checking = true;
    try {
      // A different tab may have handled real input most recently. This read does
      // not renew or mutate anything; it observes the same cookie as every tab.
      const { status, data } = await request<{ session?: OrganizationSessionWindow }>(
        '/api/me',
        'GET',
      );
      const current = data?.value?.session;
      if (status === 200 && data?.ok && current && millisLeft(current) > 0) arm(current);
      else finish();
    } catch {
      finish();
    } finally {
      checking = false;
    }
  }
  async function renew() {
    if (disposed || Date.now() >= deadline) return;
    try {
      const { status, data } = await request<OrganizationSessionWindow>(ROOT, 'POST');
      if (data?.ok && data.value) arm(data.value);
      else if (status === 401) {
        // A concurrent tab may have renewed first. Recheck without renewal.
        deadline = 0;
        void checkIfDue();
      }
    } catch {
      // No automatic retry; only a subsequent human action may renew.
    }
  }
  function onInput(event: Event) {
    if (!event.isTrusted || document.visibilityState !== 'visible' || disposed) return;
    if (event instanceof KeyboardEvent && event.repeat) return;
    if (Date.now() >= deadline) {
      void checkIfDue();
      return;
    }
    if (activityInFlight || performance.now() - lastRequest < INTERVAL) return;
    activityInFlight = true;
    lastRequest = performance.now();
    const locks = navigator.locks;
    // If a second tab also reports input, let the active request update the
    // shared cookie. Do not queue an activity write for a stale input.
    const attempt = locks
      ? locks.request('clara-organization-activity', { ifAvailable: true }, (lock) =>
          lock ? renew() : Promise.resolve(),
        )
      : renew();
    void attempt
      .catch(() => {
        // A failed browser lock or fetch does not authorize a new deadline.
      })
      .finally(() => {
        activityInFlight = false;
      });
  }
  function onVisibility() {
    if (document.visibilityState === 'visible' && Date.now() >= deadline) void checkIfDue();
  }
  function cleanup() {
    disposed = true;
    clearTimeout(timer);
    abort.abort();
    for (const event of inputEvents) document.removeEventListener(event, onInput, true);
    document.removeEventListener('visibilitychange', onVisibility);
    window.removeEventListener('pageshow', onVisibility);
  }
  arm(session);
  for (const event of inputEvents)
    document.addEventListener(event, onInput, { capture: true, passive: true });
  document.addEventListener('visibilitychange', onVisibility);
  window.addEventListener('pageshow', onVisibility);
  return cleanup;
}
