/**
 * The project's second brain (D-165): every note in `.clara`, from tickets to people, phases
 * and conversations, drawn as one graph with the project at its centre, the same notes as a
 * file tree beside it, and the note picked open on the other side to read or edit.
 *
 * The note open is in the address (`#/brain?note=people/ada.md`), so a link opens it. The
 * graph of what each ticket waits for stays a tab away, under Dependencies.
 *
 * Sync brings in what the team pushed, fast-forward only, then commits the board's own changes
 * and pushes them; a board kept on this machine is only pulled, and a board that cannot sync
 * says how to do it from the terminal instead.
 *
 * The gear opens the graph's settings, as Obsidian's (D-170): what it leaves out, how it is
 * drawn and how it pulls. Each viewer keeps their own in the browser.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { CallError } from '../../client/types.js';
import { Button, EmptyState, Skeleton } from '../../components/ui.js';
import { ViewTabs } from '../../components/view-tabs.js';
import { PlusIcon, RefreshIcon, SearchIcon, SettingsIcon } from '../../icons.js';
import { plural } from '../../lib/format.js';
import { canChange, useClara } from '../../state/context.js';
import { organizationProject } from '../../state/organization.js';
import { formatRoute } from '../../state/router.js';
import { isRefusal } from '../../state/store.js';
import { reducedMotion } from '../board/flip.js';
import { GraphCanvas } from './canvas.js';
import {
  type BrainMap,
  CENTRE,
  foldersAbove,
  GROUPS,
  type GraphNode,
  type Group,
  graphOf,
  groupOf,
  matches,
  newNotePath,
  treeOf,
  wikiTargets,
} from './facts.js';
import { NewNoteDialog } from './manage.js';
import { NotePane } from './note.js';
import { GraphPanel } from './panel.js';
import {
  DEFAULT_SETTINGS,
  type GraphSettings,
  loadSettings,
  pinned,
  saveSettings,
} from './settings.js';
import { FileTree } from './tree.js';

/** The browser's storage, or none where it is blocked. */
function browserStorage(): Storage | undefined {
  try {
    return window.localStorage;
  } catch {
    return undefined;
  }
}

export function BrainView() {
  const clara = useClara();
  const { store, router } = clara;
  const orgReadOnly = organizationProject() !== undefined;
  const changes = !orgReadOnly && canChange(clara);
  const version = store.board.value?.version ?? '';
  const chosen = router.route.value.params.note;
  const [map, setMap] = useState<BrainMap | CallError>();
  const [again, setAgain] = useState(0);
  const [filter, setFilter] = useState('');
  const [hidden, setHidden] = useState<ReadonlySet<Group>>(new Set());
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const [pulling, setPulling] = useState(false);
  // On a narrow screen the tree folds away behind a button.
  const [treeShown, setTreeShown] = useState(false);
  const [settings, setSettings] = useState<GraphSettings>(() => loadSettings(browserStorage()));
  const [panelShown, setPanelShown] = useState(false);
  const gear = useRef<HTMLButtonElement>(null);
  // Closing the settings gives focus back to the gear that opened them.
  const closePanel = useCallback(() => {
    setPanelShown(false);
    gear.current?.focus();
  }, []);
  const [replay, setReplay] = useState(0);
  const [newShown, setNewShown] = useState(false);
  // A note just made from the New menu opens to be written.
  const [fresh, setFresh] = useState<string>();

  const changeSettings = useCallback((next: GraphSettings) => {
    setSettings(next);
    saveSettings(browserStorage(), next);
  }, []);
  const pinNote = useCallback((id: string, at: { x: number; y: number } | undefined) => {
    setSettings((was) => {
      const next = { ...was, pins: pinned(was.pins, id, at) };
      saveSettings(browserStorage(), next);
      return next;
    });
  }, []);

  useEffect(() => {
    let live = true;
    void store.read<BrainMap>('brain.map', {}).then((answer) => {
      if (live) setMap(answer);
    });
    return () => {
      live = false;
    };
  }, [store, version, again]);

  // Escape closes the settings even when focus has fallen out of them, as it does when the
  // button that had it is disabled; a key meant for another field is left to that field.
  useEffect(() => {
    if (!panelShown) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && event.target === document.body) closePanel();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [panelShown, closePanel]);

  // The folders above the note open in the tree, so the note shows where it sits.
  useEffect(() => {
    if (chosen === undefined) return;
    setOpen((was) => {
      const above = foldersAbove(chosen).filter((folder) => !was.has(folder));
      return above.length === 0 ? was : new Set([...was, ...above]);
    });
  }, [chosen]);

  const value = map === undefined || isRefusal(map) ? undefined : map;
  const shown = useMemo(() => {
    if (hidden.size === 0) return undefined;
    const groups = new Set<Group>([...GROUPS.map((entry) => entry.group), 'ghost']);
    for (const group of hidden) groups.delete(group);
    return groups;
  }, [hidden]);
  const graph = useMemo(
    () => (value === undefined ? undefined : graphOf(value, shown, settings.filters)),
    [value, shown, settings.filters],
  );
  const tree = useMemo(() => (value === undefined ? [] : treeOf(value.notes)), [value]);
  // What the notes say, not only their titles: the server's search, asked once typing pauses.
  const [said, setSaid] = useState<{ query: string; paths: ReadonlySet<string> }>();
  useEffect(() => {
    const query = filter.trim();
    if (query === '') return;
    let live = true;
    const wait = setTimeout(() => {
      void store
        .read<{ hits: { path: string }[] }>('brain.search', { query, limit: 100 })
        .then((answer) => {
          if (live && !isRefusal(answer)) {
            setSaid({ query, paths: new Set(answer.hits.map((hit) => hit.path)) });
          }
        });
    }, 200);
    return () => {
      live = false;
      clearTimeout(wait);
    };
  }, [store, filter, version, again]);
  const kept = useMemo(() => {
    const query = filter.trim();
    if (value === undefined || query === '') return undefined;
    const found = new Set(
      value.notes.filter((note) => matches(note, filter)).map((note) => note.path),
    );
    if (said?.query === query) for (const path of said.paths) found.add(path);
    return found;
  }, [value, filter, said]);
  const wikilink = useMemo(
    () => wikiTargets(value === undefined ? [] : value.notes.map((note) => note.path)),
    [value],
  );
  const counts = useMemo(() => {
    const tally = new Map<Group, number>();
    for (const note of value?.notes ?? []) {
      const group = groupOf(note.kind);
      tally.set(group, (tally.get(group) ?? 0) + 1);
    }
    return tally;
  }, [value]);

  const openNote = useCallback(
    (path: string | undefined) =>
      router.go({ view: 'brain', params: path === undefined ? {} : { note: path } }),
    [router],
  );

  const onOpen = useCallback(
    (node: GraphNode) => {
      if (node.id === CENTRE) {
        const home = value?.notes.find((note) => note.kind === 'home' || note.kind === 'brief');
        openNote(home?.path);
      } else openNote(node.path ?? newNotePath(node.label));
    },
    [value, openNote],
  );

  const toggleFolder = (path: string) =>
    setOpen((was) => {
      const next = new Set(was);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });

  const toggleGroup = (group: Group) =>
    setHidden((was) => {
      const next = new Set(was);
      if (next.has(group)) next.delete(group);
      else next.add(group);
      return next;
    });

  const pull = async () => {
    if (!changes || pulling) return;
    setPulling(true);
    const result = await store.act<{ pulled: boolean; note: string }>(
      'brain.pull',
      {},
      { quiet: true },
    );
    setPulling(false);
    if (isRefusal(result)) {
      store.notify({ tone: 'error', message: result.message, hint: result.hint });
      return;
    }
    store.notify({ tone: 'info', message: result.value.note });
    if (result.value.pulled) setAgain((count) => count + 1);
  };

  const [settingUp, setSettingUp] = useState(false);
  const setUp = async () => {
    if (!changes || settingUp) return;
    setSettingUp(true);
    const result = await store.act<{ written: string[] }>('brain.init', {}, { quiet: true });
    setSettingUp(false);
    if (isRefusal(result)) {
      store.notify({ tone: 'error', message: result.message, hint: result.hint });
      return;
    }
    store.notify({
      tone: 'info',
      message: `Wrote ${plural(result.value.written.length, 'note')}.`,
    });
    setAgain((count) => count + 1);
  };

  const tabs = (
    <ViewTabs
      label="Look at the project as"
      tabs={[
        { href: formatRoute({ view: 'brain', params: {} }), title: 'Graph', here: true },
        { href: formatRoute({ view: 'graph', params: {} }), title: 'Dependencies', here: false },
      ]}
    />
  );

  if (map === undefined)
    return (
      <div class="brain" aria-busy="true">
        <Skeleton />
      </div>
    );
  if (isRefusal(map) || value === undefined || graph === undefined) {
    const refusal = isRefusal(map) ? map : undefined;
    return (
      <div class="brain brain-alone">
        <div class="brain-bar">{tabs}</div>
        <EmptyState
          title={refusal?.message ?? 'The brain could not be read.'}
          action={<Button onClick={() => setAgain((count) => count + 1)}>Try again</Button>}
        >
          {refusal?.hint}
        </EmptyState>
      </div>
    );
  }

  const notes = value.notes.length;
  const label = `The second brain of ${value.project.name}: ${plural(notes, 'note')} and ${plural(graph.edges.length, 'link')}. Every note is in the list of notes.`;

  return (
    <div
      class={[
        'brain',
        chosen === undefined ? '' : 'brain-with-note',
        treeShown ? 'brain-tree-shown' : '',
      ]
        .filter(Boolean)
        .join(' ')}
    >
      <div class="brain-bar">
        {tabs}
        <Button
          size="sm"
          class="brain-tree-toggle"
          aria-expanded={treeShown}
          onClick={() => setTreeShown((was) => !was)}
        >
          Notes
        </Button>
        <label class="brain-search">
          <SearchIcon class="brain-search-icon" />
          <span class="visually-hidden">Find notes</span>
          <input
            type="search"
            class="brain-search-input"
            placeholder="Find notes"
            value={filter}
            onInput={(event) => setFilter((event.currentTarget as HTMLInputElement).value)}
          />
        </label>
        <span class="brain-count">
          {kept === undefined ? plural(notes, 'note') : `${kept.size} of ${plural(notes, 'note')}`}
        </span>
        {orgReadOnly && (
          <span class="brain-count">Brain notes are read-only in this organization.</span>
        )}
        {changes ? (
          <Button size="sm" icon={<PlusIcon />} onClick={() => setNewShown(true)}>
            New note
          </Button>
        ) : null}
        {changes ? (
          <Button
            size="sm"
            icon={<RefreshIcon class={pulling ? 'brain-spin' : undefined} />}
            disabled={pulling}
            onClick={() => void pull()}
            title="Pull what the team pushed, then commit and push the board's changes"
          >
            Sync
          </Button>
        ) : null}
      </div>
      {notes === 0 ? (
        <EmptyState
          title="The brain has no notes yet."
          action={
            changes ? (
              <Button kind="primary" disabled={settingUp} onClick={() => void setUp()}>
                Set up the brain
              </Button>
            ) : undefined
          }
        >
          It starts with a home note, the status, a note for each person, and a folder each for
          meetings, chats, phases and the days. Every chat on a ticket then reads what fits it, and
          leaves a note when its work is handed in.
          {changes || orgReadOnly ? null : (
            <>
              {' '}
              Run <code>npx clara brain init</code> in the project to start it.
            </>
          )}
        </EmptyState>
      ) : (
        <div class="brain-body">
          <FileTree
            entries={tree}
            open={open}
            selected={chosen}
            kept={kept}
            onToggle={toggleFolder}
            onPick={() => setTreeShown(false)}
          />
          <div class="brain-stage">
            <GraphCanvas
              graph={graph}
              selected={chosen}
              kept={kept}
              label={label}
              display={settings.display}
              forces={settings.forces}
              replay={replay}
              onOpen={onOpen}
              pins={settings.pins}
              onPin={pinNote}
            />
            <button
              type="button"
              ref={gear}
              class="brain-gear"
              aria-label="Graph settings"
              aria-expanded={panelShown}
              title="Graph settings"
              onClick={() => setPanelShown((was) => !was)}
            >
              <SettingsIcon />
            </button>
            {panelShown ? (
              <GraphPanel
                settings={settings}
                onChange={changeSettings}
                onReset={() => changeSettings(DEFAULT_SETTINGS)}
                onReplay={reducedMotion(window) ? undefined : () => setReplay((count) => count + 1)}
                onClose={closePanel}
              />
            ) : null}
            <ul class="brain-legend" aria-label="Kinds of note">
              {GROUPS.filter((entry) => (counts.get(entry.group) ?? 0) > 0).map((entry) => (
                <li key={entry.group}>
                  <button
                    type="button"
                    class="brain-legend-item"
                    title={entry.about}
                    aria-pressed={!hidden.has(entry.group)}
                    onClick={() => toggleGroup(entry.group)}
                  >
                    <span class={`brain-dot brain-group-${entry.group}`} aria-hidden="true" />
                    {entry.label}
                    <span class="brain-legend-count">{counts.get(entry.group)}</span>
                  </button>
                </li>
              ))}
              {graph.nodes.some((node) => node.group === 'ghost') || hidden.has('ghost') ? (
                <li>
                  <button
                    type="button"
                    class="brain-legend-item"
                    aria-pressed={!hidden.has('ghost')}
                    onClick={() => toggleGroup('ghost')}
                  >
                    <span class="brain-dot brain-group-ghost" aria-hidden="true" />
                    Not written yet
                  </button>
                </li>
              ) : null}
            </ul>
          </div>
          {chosen === undefined ? null : (
            <NotePane
              path={chosen}
              allowAuthoring={changes}
              wikilink={wikilink}
              graph={graph}
              notes={value.notes}
              fresh={fresh === chosen}
              onFreshOpened={() => setFresh(undefined)}
              onSaved={() => setAgain((count) => count + 1)}
              onMoved={(to) => {
                setAgain((count) => count + 1);
                openNote(to);
              }}
              onClose={() => openNote(undefined)}
            />
          )}
        </div>
      )}
      {changes && (
        <NewNoteDialog
          open={newShown}
          onClose={() => setNewShown(false)}
          onCreated={(path) => {
            setNewShown(false);
            setFresh(path);
            setAgain((count) => count + 1);
            openNote(path);
          }}
        />
      )}
    </div>
  );
}
