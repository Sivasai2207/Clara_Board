/**
 * The settings `clara work` reads (D8): where an agent's work branches from and lands, what
 * happens once it is approved, the limits on a run, the commands that set up each worktree,
 * and the rules that choose the agent for a ticket.
 *
 * The page can change a setup command but never trust one: a command runs only on a machine
 * where a person has read it in a terminal and said yes, and a change made here is asked about
 * again there. The router command is shown and not offered, since it runs too and a field
 * here would make that easy to miss. A rule's query is checked by the board when it is saved.
 */
import { useState } from 'preact/hooks';
import { SETUP_AGENTS } from '../../../library/setup.js';
import type { Config } from '../../client/types.js';
import { Button, Mark } from '../../components/ui.js';
import { ArrowUpIcon, CloseIcon, LockIcon, PlusIcon } from '../../icons.js';
import type { Clara } from '../../state/context.js';
import { organizationProject } from '../../state/organization.js';
import { InlineInput } from '../ticket/inline.js';
import {
  changedRoutes,
  changedSetup,
  numberOf,
  ON_APPROVE_CHOICES,
  type OnApprove,
  type Route,
  RUN_LIMITS,
  routeOf,
  withSetup,
} from './facts.js';
import { latest, Row, Section, save, usePending } from './parts.js';

async function addSetup(clara: Clara, command: string): Promise<boolean> {
  if (command === '') return true;
  const next = withSetup(latest(clara)?.conductor.setup ?? [], command);
  if (typeof next === 'string') {
    clara.store.notify({ tone: 'info', message: next });
    return true;
  }
  return save(clara, 'conductor.setup', next, `Added the setup command ${command}.`);
}

async function changeSetup(clara: Clara, was: string, next: string | undefined): Promise<boolean> {
  const changed = changedSetup(latest(clara)?.conductor.setup ?? [], was, next);
  if (changed === undefined) {
    clara.store.notify({ tone: 'error', message: `The setup command ${was} has been changed.` });
    return false;
  }
  if (next === undefined || next === '') {
    return save(clara, 'conductor.setup', changed, `Removed the setup command ${was}.`);
  }
  return save(clara, 'conductor.setup', changed);
}

async function changeRoute(clara: Clara, route: Route, change: 'remove' | 'up'): Promise<void> {
  const changed = changedRoutes(latest(clara)?.routing ?? [], route, change);
  if (changed === undefined) {
    clara.store.notify({ tone: 'error', message: 'That rule has been changed.' });
    return;
  }
  await save(
    clara,
    'routing',
    changed,
    change === 'remove' ? `Removed the rule for agent:${route.agent}.` : undefined,
  );
}

/** The trust note the checks section has, for the commands of a run. */
function TrustNote() {
  return (
    <p class="settings-trust">
      <LockIcon />
      <span>
        Like checks, setup commands run only on a machine where a person has read them in a terminal
        and said yes, with <code>clara trust</code>. Nothing on this page can trust a command.
      </span>
    </p>
  );
}

export function Runs({ clara, config, locked }: { clara: Clara; config: Config; locked: boolean }) {
  const [approve, setApprove] = usePending<OnApprove>(config.conductor.on_approve);
  const choose = async (next: OnApprove, title: string) => {
    setApprove(next);
    const saved = await save(
      clara,
      'conductor.on_approve',
      next,
      `Approved work: ${title.toLowerCase()}.`,
    );
    if (!saved) setApprove(undefined);
  };
  const setup = config.conductor.setup;
  return (
    <Section
      id="settings-runs"
      title="Agent runs"
      intro={
        <>
          How <code>clara work</code> runs an agent on a ticket: each run works in a worktree of its
          own, on a branch of its own, within the limits below.
        </>
      }
    >
      <Row
        label="Base branch"
        field="settings-base-branch"
        help="Each run branches from it, and approved work lands on it."
      >
        <InlineInput
          id="settings-base-branch"
          framed
          class="settings-mono"
          value={config.conductor.base_branch}
          describedBy="settings-base-branch-help"
          readOnly={locked}
          onSave={(branch) =>
            save(clara, 'conductor.base_branch', branch === '' ? undefined : branch)
          }
        />
      </Row>
      <fieldset class="settings-block" disabled={locked}>
        <legend class="settings-label">When work is approved</legend>
        <div class="settings-choices">
          {ON_APPROVE_CHOICES.map((choice) => (
            <label key={choice.how} class="settings-choice">
              <input
                type="radio"
                name="settings-on-approve"
                value={choice.how}
                checked={approve === choice.how}
                onChange={() => void choose(choice.how, choice.title)}
              />
              <span class="settings-choice-text">
                <span class="settings-choice-title">{choice.title}</span>
                <span class="settings-choice-help">{choice.help}</span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>
      <fieldset class="settings-block">
        <legend class="settings-label">Limits</legend>
        <p class="settings-help" id="settings-run-limits-help">
          A run stops at its time, turns or dollars, counted over all its tries. The dollars a day
          count every run on this machine in the last 24 hours; at 0, no run starts.
        </p>
        <div class="settings-limits">
          {RUN_LIMITS.map((limit) => (
            <div key={limit.key} class="field">
              <label class="field-label" for={`settings-run-${limit.key}`}>
                {limit.label}
              </label>
              <InlineInput
                id={`settings-run-${limit.key}`}
                framed
                type="number"
                min={limit.min}
                {...(limit.max === undefined ? {} : { max: limit.max })}
                {...(limit.step === undefined ? {} : { step: limit.step })}
                value={String(config.conductor[limit.key])}
                describedBy="settings-run-limits-help"
                readOnly={locked}
                onSave={(text) => save(clara, `conductor.${limit.key}`, numberOf(text))}
              />
            </div>
          ))}
        </div>
      </fieldset>
      {organizationProject() ? (
        <p class="settings-help">
          Setup commands are not displayed or configured in the organization portal.
        </p>
      ) : (
        <fieldset class="settings-block settings-block-spaced">
          <legend class="settings-label">Setup commands</legend>
          <p class="settings-help" id="settings-setup-help">
            Run in order in each new worktree before the agent starts, such as the install your
            lockfile pins. A run whose setup fails stops there.
          </p>
          <TrustNote />
          {setup.length === 0 ? (
            <p class="settings-empty">
              No setup commands. Add the install your project needs, such as <code>npm ci</code>, or
              the checks will run without it.
            </p>
          ) : (
            <ol class="settings-run-setup">
              {setup.map((command, index) => (
                <li key={`${index}:${command}`} class="settings-run-setup-item">
                  <label class="visually-hidden" for={`settings-setup-${index}`}>
                    Setup command {index + 1}
                  </label>
                  <InlineInput
                    id={`settings-setup-${index}`}
                    framed
                    class="settings-mono"
                    value={command}
                    readOnly={locked}
                    onSave={(next) => changeSetup(clara, command, next)}
                  />
                  {locked ? null : (
                    <Button
                      size="sm"
                      kind="quiet"
                      icon={<CloseIcon />}
                      aria-label={`Remove the setup command ${command}`}
                      onClick={() => void changeSetup(clara, command, undefined)}
                    />
                  )}
                </li>
              ))}
            </ol>
          )}
          {locked ? null : (
            <div class="settings-add">
              <label class="visually-hidden" for="settings-new-setup">
                Add a setup command
              </label>
              <InlineInput
                id="settings-new-setup"
                framed
                class="settings-mono"
                value=""
                clearOnSave
                placeholder="Add a command, such as npm ci"
                onSave={(command) => addSetup(clara, command)}
              />
            </div>
          )}
        </fieldset>
      )}
    </Section>
  );
}

function NewRoute({ clara, agents }: { clara: Clara; agents: readonly string[] }) {
  const [when, setWhen] = useState('');
  const [agent, setAgent] = useState('');
  const [model, setModel] = useState('');
  const [busy, setBusy] = useState(false);
  const ready = agent.trim().replace(/^agent:/, '') !== '' && !busy;
  const add = async () => {
    if (!ready) return;
    setBusy(true);
    const route = routeOf(when, agent, model);
    const saved = await save(
      clara,
      'routing',
      [...(latest(clara)?.routing ?? []), route],
      `Added a rule for agent:${route.agent}.`,
    );
    setBusy(false);
    if (saved) {
      setWhen('');
      setAgent('');
      setModel('');
    }
  };
  return (
    <form
      class="settings-new-route"
      aria-label="Add a rule"
      onSubmit={(event) => {
        event.preventDefault();
        void add();
      }}
    >
      <div class="field settings-grow">
        <label class="field-label" for="settings-new-route-when">
          Tickets that match
        </label>
        <input
          id="settings-new-route-when"
          class="input input-sm settings-mono"
          value={when}
          placeholder="label:docs, or empty for every ticket"
          autoComplete="off"
          spellcheck={false}
          onInput={(event) => setWhen(event.currentTarget.value)}
        />
      </div>
      <div class="field">
        <label class="field-label" for="settings-new-route-agent">
          Go to agent
        </label>
        <input
          id="settings-new-route-agent"
          class="input input-sm"
          value={agent}
          placeholder="claude"
          list="settings-route-agents"
          autoComplete="off"
          spellcheck={false}
          onInput={(event) => setAgent(event.currentTarget.value)}
        />
        <datalist id="settings-route-agents">
          {agents.map((name) => (
            <option key={name} value={name} />
          ))}
        </datalist>
      </div>
      <div class="field">
        <label class="field-label" for="settings-new-route-model">
          Model
        </label>
        <input
          id="settings-new-route-model"
          class="input input-sm"
          value={model}
          placeholder="The agent's own"
          autoComplete="off"
          spellcheck={false}
          onInput={(event) => setModel(event.currentTarget.value)}
        />
      </div>
      <Button type="submit" size="sm" icon={<PlusIcon />} disabled={!ready}>
        Add the rule
      </Button>
    </form>
  );
}

export function Routing({
  clara,
  config,
  locked,
}: {
  clara: Clara;
  config: Config;
  locked: boolean;
}) {
  const profiles = (clara.store.board.value?.agents ?? []).map((agent) => agent.name);
  const agents = [...new Set([...profiles, ...SETUP_AGENTS])];
  const routes = config.routing;
  return (
    <Section
      id="settings-routing"
      title="Routing"
      intro={
        <>
          Which agent <code>clara work</code> gives a ticket that is not assigned. The first rule
          that matches wins. A ticket assigned to an agent goes to that agent, and one assigned to a
          person is never given to an agent.
        </>
      }
    >
      {config.router.command === null ? null : (
        <p class="settings-trust">
          <LockIcon />
          <span>
            The router command <code>{config.router.command}</code> chooses before these rules, once
            it is trusted with <code>clara trust</code>. When it chooses no agent, the rules do.
            Change it in <code>.clara/config.json</code>.
          </span>
        </p>
      )}
      {routes.length === 0 ? (
        <p class="settings-empty">
          No rules yet, so only assigned tickets are worked. Add a rule with no query to give every
          other ticket to one agent.
        </p>
      ) : (
        <ol class="settings-routes">
          {routes.map((route, index) => {
            const said = `rule ${index + 1}, for agent:${route.agent}`;
            return (
              <li key={`${index}:${route.when ?? ''}:${route.agent}`} class="settings-route">
                <span class="settings-route-when">
                  {route.when === undefined || route.when.trim() === '' ? (
                    <span class="settings-route-every">Every ticket</span>
                  ) : (
                    <code>{route.when}</code>
                  )}
                </span>
                <span class="settings-route-agent">
                  <Mark actor={`agent:${route.agent}`} size="sm" />
                  <span>{route.agent}</span>
                  {route.model === undefined ? null : (
                    <span class="settings-item-note">{route.model}</span>
                  )}
                </span>
                {locked ? null : (
                  <span class="settings-route-actions">
                    {index === 0 ? null : (
                      <Button
                        size="sm"
                        kind="quiet"
                        icon={<ArrowUpIcon />}
                        aria-label={`Move up ${said}`}
                        onClick={() => void changeRoute(clara, route, 'up')}
                      />
                    )}
                    <Button
                      size="sm"
                      kind="quiet"
                      icon={<CloseIcon />}
                      aria-label={`Remove ${said}`}
                      onClick={() => void changeRoute(clara, route, 'remove')}
                    />
                  </span>
                )}
              </li>
            );
          })}
        </ol>
      )}
      {locked ? null : <NewRoute clara={clara} agents={agents} />}
    </Section>
  );
}
