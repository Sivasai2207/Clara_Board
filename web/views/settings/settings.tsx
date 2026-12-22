/**
 * Settings (SPEC D7): the board's name and people, who approves work, the checks, how agents
 * run and which agent takes a ticket, the limits, the agent profiles, and the command that sets
 * up each coding agent. Each field is saved by
 * itself through `config.set` when it is left, and follows the board live, so a change made in
 * a terminal shows here at once. A removal says so in a toast that can undo it.
 *
 * Nothing here can trust a command (SPEC D8): checks run only on a machine where a person has
 * read them in a terminal and said yes, and a change made here is asked about again there.
 * Browser notifications are this browser's own choice, kept in its storage, so the switch for
 * them is offered to anyone; it comes in a chunk of its own (alerts.tsx), as the routines do,
 * which are read here and written in config.json (routines.tsx). Only people change
 * the board's settings; an agent sees them read-only.
 */
import { useEffect, useState } from 'preact/hooks';
import { SETUP_AGENT_INFO, SETUP_AGENTS, setupCommand } from '../../../library/setup.js';
import type { Config } from '../../client/types.js';
import { lazy } from '../../components/lazy.js';
import { Button, Mark } from '../../components/ui.js';
import { CloseIcon, CopyIcon, LockIcon, PlusIcon } from '../../icons.js';
import { isAgent, statusLabel } from '../../lib/format.js';
import { type Clara, useClara } from '../../state/context.js';
import { organizationProject } from '../../state/organization.js';
import { formatRoute } from '../../state/router.js';
import { InlineInput } from '../ticket/inline.js';
import { Routing, Runs } from './conductor.js';
import {
  type Check,
  limitStatuses,
  mayEditOrganizationLimit,
  numberOf,
  REVIEW_CHOICES,
  type ReviewMode,
  takenCheckName,
  withCheck,
  withPerson,
} from './facts.js';
import { latest, Row, Section, save, usePending } from './parts.js';

/** Fetched the first time Settings is shown: most visits never touch it. */
const BrowserAlerts = lazy(() => import('./alerts.js').then((m) => m.BrowserAlerts));
/** Likewise: most boards have no routines, and most visits do not look at them. */
const Routines = lazy(() => import('./routines.js').then((m) => m.Routines));

async function addPerson(clara: Clara, name: string): Promise<boolean> {
  if (name === '') return true;
  const next = withPerson(latest(clara)?.people ?? [], name);
  if (next === undefined) {
    clara.store.notify({ tone: 'info', message: `${name} is on the list already.` });
    return true;
  }
  return save(clara, 'people', next, `Added ${name}.`);
}

async function removePerson(clara: Clara, name: string): Promise<void> {
  const people = latest(clara)?.people ?? [];
  await save(
    clara,
    'people',
    people.filter((person) => person !== name),
    `Removed ${name}.`,
  );
}

async function changeCheck(clara: Clara, name: string, change: Partial<Check>): Promise<boolean> {
  const next = withCheck(latest(clara)?.checks ?? [], name, change);
  if (next === undefined) {
    clara.store.notify({ tone: 'error', message: `The check ${name} has been removed.` });
    return false;
  }
  return save(clara, 'checks', next);
}

async function removeCheck(clara: Clara, name: string): Promise<void> {
  const checks = latest(clara)?.checks ?? [];
  await save(
    clara,
    'checks',
    checks.filter((check) => check.name !== name),
    `Removed the check ${name}.`,
  );
}

async function copy(clara: Clara, command: string, agent: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(command);
    clara.store.notify({ tone: 'info', message: `Copied the command for ${agent}.` });
  } catch {
    clara.store.notify({
      tone: 'error',
      message: 'The browser did not let the page copy.',
      hint: 'Select the command and copy it yourself.',
    });
  }
}

function Review({ clara, config, locked }: { clara: Clara; config: Config; locked: boolean }) {
  const [mode, setMode] = usePending<ReviewMode>(config.review.mode);
  const agents = (clara.store.board.value?.agents ?? []).map((agent) => agent.name);
  const choose = async (next: ReviewMode, title: string) => {
    setMode(next);
    const saved = await save(clara, 'review.mode', next, `Now ${title.toLowerCase()}.`);
    if (!saved) setMode(undefined);
  };
  return (
    <Section id="settings-review" title="Review" intro="Who approves work handed in for review.">
      <fieldset class="settings-choices" disabled={locked}>
        <legend class="visually-hidden">Who approves work in review</legend>
        {REVIEW_CHOICES.map((choice) => (
          <label key={choice.mode} class="settings-choice">
            <input
              type="radio"
              name="settings-review-mode"
              value={choice.mode}
              checked={mode === choice.mode}
              onChange={() => void choose(choice.mode, choice.title)}
            />
            <span class="settings-choice-text">
              <span class="settings-choice-title">{choice.title}</span>
              <span class="settings-choice-help">{choice.help}</span>
            </span>
          </label>
        ))}
      </fieldset>
      {mode === 'agent' ? (
        <Row
          label="Reviewer"
          field="settings-reviewer"
          help="The only agent that may approve. Leave it empty and any agent may."
        >
          <InlineInput
            id="settings-reviewer"
            framed
            value={config.review.reviewer ?? ''}
            placeholder="Any agent"
            list="settings-agent-names"
            describedBy="settings-reviewer-help"
            readOnly={locked}
            onSave={(name) => save(clara, 'review.reviewer', name === '' ? null : name)}
          />
          <datalist id="settings-agent-names">
            {agents.map((name) => (
              <option key={name} value={name} />
            ))}
          </datalist>
        </Row>
      ) : null}
      {mode === 'gates' && config.checks.length === 0 ? (
        <p class="settings-note">With no checks, work waits for a person: add a check below.</p>
      ) : null}
    </Section>
  );
}

function NewCheck({ clara, checks }: { clara: Clara; checks: readonly Check[] }) {
  const [name, setName] = useState('');
  const [run, setRun] = useState('');
  const [busy, setBusy] = useState(false);
  const taken = takenCheckName(checks, name);
  const ready = name.trim() !== '' && run.trim() !== '' && taken === undefined && !busy;
  const add = async () => {
    if (!ready) return;
    setBusy(true);
    const check = { name: name.trim(), run: run.trim() };
    const saved = await save(
      clara,
      'checks',
      [...(latest(clara)?.checks ?? []), check],
      `Added the check ${check.name}.`,
    );
    setBusy(false);
    if (saved) {
      setName('');
      setRun('');
    }
  };
  return (
    <form
      class="settings-new-check"
      aria-label="Add a check"
      onSubmit={(event) => {
        event.preventDefault();
        void add();
      }}
    >
      <div class={taken === undefined ? 'field' : 'field field-error'}>
        <label class="field-label" for="settings-new-check-name">
          Name
        </label>
        <input
          id="settings-new-check-name"
          class="input input-sm"
          value={name}
          placeholder="test"
          autoComplete="off"
          spellcheck={false}
          aria-invalid={taken !== undefined}
          aria-describedby={taken === undefined ? undefined : 'settings-new-check-taken'}
          onInput={(event) => setName(event.currentTarget.value)}
        />
      </div>
      <div class="field settings-grow">
        <label class="field-label" for="settings-new-check-run">
          Command
        </label>
        <input
          id="settings-new-check-run"
          class="input input-sm settings-mono"
          value={run}
          placeholder="npm test"
          autoComplete="off"
          spellcheck={false}
          onInput={(event) => setRun(event.currentTarget.value)}
        />
      </div>
      <Button type="submit" size="sm" icon={<PlusIcon />} disabled={!ready}>
        Add the check
      </Button>
      {taken === undefined ? null : (
        <p class="field-message settings-new-check-taken" id="settings-new-check-taken">
          {taken}
        </p>
      )}
    </form>
  );
}

function Checks({ clara, config, locked }: { clara: Clara; config: Config; locked: boolean }) {
  return (
    <Section
      id="settings-checks"
      title="Checks"
      intro="Commands that check a piece of work. With checks, a ticket is handed in for review only once they have passed on its commit."
    >
      <p class="settings-trust">
        <LockIcon />
        <span>
          Clara runs these only on a machine where a person has read them in a terminal and said
          yes, with <code>clara trust</code>. A change made here is asked about again there. Nothing
          on this page can trust a command.
        </span>
      </p>
      {config.checks.length === 0 ? (
        <p class="settings-empty">No checks yet.</p>
      ) : (
        <ul class="settings-checks">
          {config.checks.map((check) => (
            <li key={check.name} class="settings-check">
              <div class="settings-check-head">
                <span class="settings-check-name">{check.name}</span>
                {locked ? null : (
                  <Button
                    size="sm"
                    kind="quiet"
                    icon={<CloseIcon />}
                    aria-label={`Remove the check ${check.name}`}
                    onClick={() => void removeCheck(clara, check.name)}
                  />
                )}
              </div>
              <div class="settings-check-fields">
                <div class="field settings-grow">
                  <label class="field-label" for={`settings-check-${check.name}-run`}>
                    Command
                  </label>
                  <InlineInput
                    id={`settings-check-${check.name}-run`}
                    framed
                    class="settings-mono"
                    value={check.run}
                    readOnly={locked}
                    onSave={(run) => changeCheck(clara, check.name, { run })}
                  />
                </div>
                <div class="field settings-check-time">
                  <label class="field-label" for={`settings-check-${check.name}-time`}>
                    Time limit, in seconds
                  </label>
                  <InlineInput
                    id={`settings-check-${check.name}-time`}
                    framed
                    type="number"
                    min={1}
                    max={86_400}
                    value={String(check.timeout_s)}
                    readOnly={locked}
                    onSave={(text) =>
                      changeCheck(clara, check.name, { timeout_s: numberOf(text) ?? 600 })
                    }
                  />
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}
      {locked ? null : <NewCheck clara={clara} checks={config.checks} />}
    </Section>
  );
}

function Limits({
  clara,
  config,
  locked,
  automationLocked = locked,
}: {
  clara: Clara;
  config: Config;
  locked: boolean;
  automationLocked?: boolean;
}) {
  const [epics, setEpics] = usePending(config.automations.epic_auto_done);
  const limits = config.wip_limits as Record<string, number | undefined>;
  return (
    <Section id="settings-limits" title="Limits and automations">
      <fieldset class="settings-block">
        <legend class="settings-label">Work in progress</legend>
        <p class="settings-help" id="settings-wip-help">
          The most tickets a status may hold. An agent that would go over is refused; a person is
          warned and the change goes ahead. Epics do not count.
        </p>
        <div class="settings-limits">
          {limitStatuses(config.wip_limits).map((status) => (
            <div key={status} class="field">
              <label class="field-label" for={`settings-limit-${status}`}>
                {statusLabel(status)}
              </label>
              <InlineInput
                id={`settings-limit-${status}`}
                framed
                type="number"
                min={1}
                placeholder="No limit"
                value={limits[status] === undefined ? '' : String(limits[status])}
                describedBy="settings-wip-help"
                readOnly={locked}
                onSave={(text) => save(clara, `wip_limits.${status}`, numberOf(text))}
              />
            </div>
          ))}
        </div>
      </fieldset>
      <Row
        label="Stale after, in minutes"
        field="settings-stale"
        help={
          <>
            How long an agent may hold a ticket in progress without changing it before its claim
            counts as stale.{' '}
            {!organizationProject() && (
              <>
                <code>clara doctor --fix</code> lets a stale claim go.
              </>
            )}
          </>
        }
      >
        <InlineInput
          id="settings-stale"
          framed
          type="number"
          min={1}
          step="any"
          value={String(config.stale_after_minutes)}
          describedBy="settings-stale-help"
          readOnly={locked}
          onSave={(text) => save(clara, 'stale_after_minutes', numberOf(text))}
        />
      </Row>
      <label class="settings-choice">
        <input
          type="checkbox"
          checked={epics}
          disabled={automationLocked}
          onChange={async (event) => {
            const next = event.currentTarget.checked;
            setEpics(next);
            const saved = await save(clara, 'automations.epic_auto_done', next);
            if (!saved) setEpics(undefined);
          }}
        />
        <span class="settings-choice-text">
          <span class="settings-choice-title">Close an epic when its tickets are done</span>
          <span class="settings-choice-help">
            An epic moves to done when all its tickets are done, and back to in progress when one of
            them opens again.
          </span>
        </span>
      </label>
    </Section>
  );
}

export function SettingsView() {
  const clara = useClara();
  const { store, router } = clara;
  const board = store.board.value;
  const section = router.route.value.params.section;
  const ready = board !== undefined;
  // Opened at a section, from the palette, the page starts at its heading.
  useEffect(() => {
    if (section === undefined || !ready) return;
    // Only the view scrolls; scrolling the heading into view would move the page around it too.
    const heading = document.getElementById(section);
    const view = heading?.closest('main');
    if (heading == null || view == null) return;
    view.scrollTop += heading.getBoundingClientRect().top - view.getBoundingClientRect().top;
  }, [section, ready]);
  if (board === undefined) return null;
  const { agents } = board;
  const config = store.config.value ?? board.config;
  const me = store.me.value;
  const org = organizationProject();
  const agent = me !== undefined && isAgent(me);
  const locked = !!org || agent;
  const limitsLocked = org ? !mayEditOrganizationLimit(org.admin, me, store.account.value) : locked;

  return (
    <div class="settings">
      {org ? (
        <p class="settings-trust">
          <LockIcon />
          <span>
            {limitsLocked
              ? 'Project settings are read-only here.'
              : 'You can change work-in-progress limits and the stale-claim time here. Other board settings are read-only.'}
          </span>
        </p>
      ) : agent ? (
        <p class="settings-trust">
          <LockIcon />
          <span>Only people change the settings. Agents can read them.</span>
        </p>
      ) : null}

      <Section id="settings-project" title="Project">
        <Row
          label="Name"
          field="settings-name"
          help={org ? 'Project names are managed in the workspace project list.' : undefined}
        >
          <InlineInput
            id="settings-name"
            framed
            value={config.name}
            readOnly={locked}
            onSave={(name) => save(clara, 'name', name)}
          />
        </Row>
        <Row
          label="Key"
          field="settings-key"
          help="Every ticket id, link and branch name carries the key, so it stays as it is."
        >
          {/* Plain text, not a field that cannot be typed in: the key is shown, never changed. */}
          <output id="settings-key" class="settings-key" aria-describedby="settings-key-help">
            {config.key}
          </output>
        </Row>
      </Section>

      {org ? (
        <Section
          id="settings-people"
          title="People"
          intro="Project access is managed in Project people."
        >
          <a class="button button-sm" href={formatRoute({ view: 'members', params: {} })}>
            Open Project people
          </a>
        </Section>
      ) : (
        <Section
          id="settings-people"
          title="People"
          intro="The people who work this board. They are offered when a ticket is assigned, and a comment that mentions someone not listed gets a warning."
        >
          {config.people.length === 0 ? (
            <p class="settings-empty">No one is listed yet.</p>
          ) : (
            <ul class="settings-list">
              {config.people.map((person) => (
                <li key={person} class="settings-item">
                  <Mark actor={person} size="sm" />
                  <span class="settings-item-name">{person}</span>
                  {person === me ? <span class="settings-item-note">you</span> : null}
                  {locked ? null : (
                    <Button
                      size="sm"
                      kind="quiet"
                      icon={<CloseIcon />}
                      aria-label={`Remove ${person}`}
                      onClick={() => void removePerson(clara, person)}
                    />
                  )}
                </li>
              ))}
            </ul>
          )}
          {locked ? null : (
            <div class="settings-add">
              <label class="visually-hidden" for="settings-person">
                Add a person
              </label>
              <InlineInput
                id="settings-person"
                framed
                value=""
                clearOnSave
                placeholder="Add a person by name, such as bharat"
                onSave={(name) => addPerson(clara, name)}
              />
            </div>
          )}
        </Section>
      )}

      <Review clara={clara} config={config} locked={locked} />
      {org ? (
        <Section id="settings-checks" title="Checks">
          <p class="settings-help">
            Check commands are not displayed or configured in the organization portal.
          </p>
        </Section>
      ) : (
        <Checks clara={clara} config={config} locked={locked} />
      )}
      <Runs clara={clara} config={config} locked={locked} />
      {org ? (
        <Section id="settings-routing" title="Routing">
          <p class="settings-help">
            Agent routing rules are not displayed or configured in the organization portal.
          </p>
        </Section>
      ) : (
        <Routing clara={clara} config={config} locked={locked} />
      )}
      <Limits clara={clara} config={config} locked={limitsLocked} automationLocked={locked} />
      <Routines clara={clara} />
      {clara.store.readOnly === undefined ? <BrowserAlerts clara={clara} /> : null}

      <Section
        id="settings-agents"
        title="Agent profiles"
        intro={
          <>
            The files in <code>.clara/agents/</code>, one for each agent. Their agents are offered
            when a ticket is assigned. Change a profile in its file.
          </>
        }
      >
        {agents.length === 0 ? (
          <p class="settings-empty">No agent profiles yet.</p>
        ) : (
          <ul class="settings-list">
            {agents.map((agent) => (
              <li key={agent.name} class="settings-item">
                <Mark actor={`agent:${agent.name}`} size="sm" />
                <span class="settings-item-name">{agent.name}</span>
                <span class="settings-item-note">
                  {agent.adapter}
                  {agent.model === null ? '' : `, ${agent.model}`}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section
        id="settings-setup"
        title="Set up an agent"
        intro={
          org ? (
            'These commands are for a local repository checkout. Copying one does not configure or grant access to this portal.'
          ) : (
            <>
              Run one of these in the repository. It adds Clara's MCP server, its skill and the
              working agreement where that agent reads them, and leaves everything else as it was.
              Which agents have been run for real is in <code>docs/CONDUCTOR.md</code>.
            </>
          )
        }
      >
        <ul class="settings-setups">
          {SETUP_AGENTS.map((agent) => {
            const info = SETUP_AGENT_INFO[agent];
            const command = setupCommand(agent);
            return (
              <li key={agent} class="settings-setup">
                <span class="settings-setup-name">{info.name}</span>
                <code class="settings-command">{command}</code>
                <Button
                  size="sm"
                  icon={<CopyIcon />}
                  aria-label={`Copy the command for ${info.name}`}
                  onClick={() => void copy(clara, command, info.name)}
                >
                  Copy
                </Button>
              </li>
            );
          })}
        </ul>
      </Section>
    </div>
  );
}
