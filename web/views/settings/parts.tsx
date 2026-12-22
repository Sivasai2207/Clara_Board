/**
 * What every section of the settings page is made of: a setting saved through `config.set`,
 * the settings as the board has them now, a choice held while the board takes it, and the
 * section and row that lay a setting out.
 */
import type { ComponentChildren } from 'preact';
import { useState } from 'preact/hooks';
import type { Config } from '../../client/types.js';
import type { Clara } from '../../state/context.js';
import { organizationProject } from '../../state/organization.js';
import { isRefusal } from '../../state/store.js';
import { mayEditOrganizationLimit } from './facts.js';

/** Saves one setting, or puts it back to its default when `value` is undefined. */
export async function save(
  clara: Clara,
  key: string,
  value: unknown,
  done?: string,
): Promise<boolean> {
  const org = organizationProject();
  if (
    org &&
    (!mayEditOrganizationLimit(org.admin, clara.store.me.value, clara.store.account.value) ||
      !/^(wip_limits\.[a-z_]+|stale_after_minutes)$/.test(key))
  )
    return false;
  const input = value === undefined ? { key, unset: true } : { key, value };
  const answer = await clara.store.act(
    'config.set',
    input,
    done === undefined ? {} : { done, undo: true },
  );
  return !isRefusal(answer);
}

/**
 * The settings as the board has them now, with any change this page saved that the board does
 * not show yet: not as the page last drew them.
 */
export function latest(clara: Clara): Config | undefined {
  return clara.store.config.value;
}

/**
 * A choice shown as made while the board takes it, so a switch does not flick back and forth:
 * kept until the board answers with any change to the setting, or dropped on a refusal.
 */
export function usePending<T>(value: T): [T, (next: T | undefined) => void] {
  const [pending, setPending] = useState<{ value: T; over: T }>();
  const shown = pending !== undefined && pending.over === value ? pending.value : value;
  return [
    shown,
    (next) => setPending(next === undefined ? undefined : { value: next, over: value }),
  ];
}

export function Section({
  id,
  title,
  intro,
  children,
}: {
  id: string;
  title: string;
  intro?: ComponentChildren;
  children: ComponentChildren;
}) {
  return (
    <section class="settings-section" aria-labelledby={id}>
      <div class="settings-section-head">
        <h2 class="settings-heading" id={id}>
          {title}
        </h2>
        {intro === undefined ? null : <p class="settings-intro">{intro}</p>}
      </div>
      {children}
    </section>
  );
}

/** A setting: its name and what it does on one side, the field on the other. */
export function Row({
  label,
  field,
  help,
  children,
}: {
  label: string;
  field: string;
  help?: ComponentChildren;
  children: ComponentChildren;
}) {
  return (
    <div class="settings-row">
      <div class="settings-row-text">
        <label class="settings-label" for={field}>
          {label}
        </label>
        {help === undefined ? null : (
          <p class="settings-help" id={`${field}-help`}>
            {help}
          </p>
        )}
      </div>
      <div class="settings-row-field">{children}</div>
    </div>
  );
}
