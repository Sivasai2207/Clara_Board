/**
 * Over every view: its title, its filter, what needs you and the way to the palette
 * (docs/DESIGN.md, "Layout"). The filter is the query language, kept in the address so a
 * filtered board can be linked. As it is typed it offers the fields, and then each field's
 * values on this board: arrows to move, Tab or Enter to take one, Escape to close the list.
 */
import { useSignalEffect } from '@preact/signals';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { Button, Kbd } from '../components/ui.js';
import { MenuIcon, NeedsIcon, PlusIcon, SearchIcon } from '../icons.js';
import { MAC } from '../lib/platform.js';
import {
  applySuggestion,
  awaitsValue,
  contextOf,
  type Suggestion,
  type Suggestions,
  suggest,
} from '../lib/suggest.js';
import { canChange, useClara } from '../state/context.js';
import { organizationProject } from '../state/organization.js';
import { formatRoute } from '../state/router.js';
import type { ViewEntry } from '../views/registry.js';

/** How long the filter waits after the last key before it asks the board. */
const SETTLE_MS = 200;

function Filter() {
  const { router, store, ui } = useClara();
  const query = router.route.value.params.q ?? '';
  const [text, setText] = useState(query);
  const [found, setFound] = useState<Suggestions | undefined>(undefined);
  // No suggestion is chosen until the arrows choose one, so Enter still applies the filter.
  const [active, setActive] = useState(-1);
  const input = useRef<HTMLInputElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const id = 'filter-suggestions';
  const context = useMemo(
    () => contextOf(store.board.value, store.me.value),
    [store.board.value, store.me.value],
  );

  // Another view, or the palette, set the filter: show what it set.
  useEffect(() => {
    if (document.activeElement !== input.current) setText(query);
  }, [query]);

  useSignalEffect(() => {
    if (ui.filterFocus.value === 0) return;
    input.current?.focus();
    input.current?.select();
  });

  const send = (value: string) => {
    clearTimeout(timer.current);
    if (awaitsValue(value)) return;
    timer.current = setTimeout(() => router.setParams({ q: value.trim() }), SETTLE_MS);
  };

  /** What the word at the caret could become. */
  const look = (value: string, caret: number | null) => {
    setFound(caret === null ? undefined : suggest(value, caret, context));
    setActive(-1);
  };

  const close = () => {
    setFound(undefined);
    setActive(-1);
  };

  const choose = (item: Suggestion) => {
    if (found === undefined) return;
    const next = applySuggestion(text, found, item);
    setText(next.text);
    send(next.text);
    look(next.text, next.caret);
    const box = input.current;
    if (box !== null) {
      box.value = next.text;
      box.setSelectionRange(next.caret, next.caret);
      box.focus();
    }
  };

  const items = found?.items ?? [];
  const open = items.length > 0;

  return (
    <search class="filter">
      <SearchIcon class="filter-icon" />
      <input
        ref={input}
        class="filter-input"
        type="text"
        enterKeyHint="search"
        role="combobox"
        aria-label="Filter tickets with a query"
        aria-expanded={open}
        aria-controls={id}
        aria-autocomplete="list"
        aria-activedescendant={open && active >= 0 ? `${id}-${active}` : undefined}
        placeholder="Filter, as in status:todo assignee:me"
        spellcheck={false}
        autoComplete="off"
        value={text}
        onInput={(event) => {
          const box = event.currentTarget;
          setText(box.value);
          send(box.value);
          look(box.value, box.selectionStart);
        }}
        onClick={(event) => look(text, event.currentTarget.selectionStart)}
        onKeyUp={(event) => {
          if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key))
            look(text, event.currentTarget.selectionStart);
        }}
        onBlur={close}
        onKeyDown={(event) => {
          if (open && event.key === 'ArrowDown') {
            event.preventDefault();
            setActive((at) => (at + 1) % items.length);
          } else if (open && event.key === 'ArrowUp') {
            event.preventDefault();
            setActive((at) => (at <= 0 ? items.length - 1 : at - 1));
          } else if (open && event.key === 'Tab' && !event.shiftKey) {
            const item = items[Math.max(active, 0)];
            if (item !== undefined) {
              event.preventDefault();
              choose(item);
            }
          } else if (open && event.key === 'Enter' && active >= 0) {
            event.preventDefault();
            const item = items[active];
            if (item !== undefined) choose(item);
          } else if (event.key === 'Escape') {
            event.preventDefault();
            if (open) close();
            else if (text === '') event.currentTarget.blur();
            else {
              setText('');
              send('');
            }
          } else if (event.key === 'Enter') {
            clearTimeout(timer.current);
            close();
            router.setParams({ q: text.trim() });
          }
        }}
      />
      {query === '' && !open ? <Kbd>/</Kbd> : null}
      {open ? (
        <div class="filter-suggest" id={id} role="listbox" aria-label="Suggestions">
          {items.map((item, index) => (
            // The input keeps the keyboard and points at the active option
            // (aria-activedescendant), so an option takes only the pointer.
            // biome-ignore lint/a11y/useKeyWithClickEvents: the combobox input handles keys.
            <div
              key={item.insert}
              id={`${id}-${index}`}
              role="option"
              tabIndex={-1}
              aria-selected={index === active}
              class={index === active ? 'filter-option filter-option-active' : 'filter-option'}
              // Keeps the focus in the input, which would otherwise close the list first.
              onPointerDown={(event) => event.preventDefault()}
              onPointerMove={() => setActive(index)}
              onClick={() => choose(item)}
            >
              <span class="filter-option-label">{item.label}</span>
              {item.detail === '' ? null : <span class="filter-option-detail">{item.detail}</span>}
            </div>
          ))}
        </div>
      ) : null}
    </search>
  );
}

function Counter({ views }: { views: readonly ViewEntry[] }) {
  const { store } = useClara();
  const count = store.needsCount.value;
  if (count === 0 || !views.some((view) => view.name === 'needs')) return null;
  return (
    <a
      class="counter"
      href={formatRoute({ view: 'needs', params: {} })}
      aria-label={count === 1 ? '1 ticket needs you' : `${count} tickets need you`}
    >
      <NeedsIcon size={14} />
      <span>{count}</span>
    </a>
  );
}

import { HeaderTimer } from '../views/time/common.js';

export function Header({ views }: { views: readonly ViewEntry[] }) {
  const clara = useClara();
  const { router, ui } = clara;
  const route = router.route.value;
  const view = views.find((entry) => entry.name === route.view) ?? views[0];
  return (
    <header class="header">
      <Button
        kind="quiet"
        class="menu-button"
        icon={<MenuIcon />}
        aria-label="Views"
        onClick={() => {
          ui.nav.value = true;
        }}
      />
      <h1 class="header-title">{view?.title}</h1>
      {organizationProject() && (
        <span
          class="org-project-crumb"
          title={organizationProject()?.workspaceName + ' / ' + organizationProject()?.projectName}
        >
          {organizationProject()?.workspaceName} / {organizationProject()?.projectName}
        </span>
      )}
      {view?.filter === true ? <Filter key={view.name} /> : <div class="header-space" />}
      <div class="header-end">
        <HeaderTimer />
        {organizationProject() && route.view === 'home' && (
          <a
            class="button button-sm button-secondary"
            href={formatRoute({ view: 'members', params: {} })}
          >
            People
          </a>
        )}
        <Counter views={views} />
        <button
          type="button"
          class="palette-hint"
          onClick={() => {
            ui.palette.value = true;
          }}
        >
          <SearchIcon size={14} />
          <span class="palette-hint-text">Jump to…</span>
          <span class="palette-hint-keys" aria-hidden="true">
            <Kbd>{MAC ? '⌘' : 'Ctrl'}</Kbd>
            <Kbd>K</Kbd>
          </span>
        </button>
        {canChange(clara) ? (
          <Button
            kind="primary"
            size="sm"
            icon={<PlusIcon size={14} />}
            aria-label="Add ticket"
            onClick={() => {
              ui.creating.value = {};
            }}
          >
            <span class="add-label">Add ticket</span>
          </Button>
        ) : null}
      </div>
    </header>
  );
}
