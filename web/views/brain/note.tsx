/**
 * One note of the second brain beside the graph (D-165): read, with its properties, the notes
 * it links to and the notes that link to it; or edited as Markdown, with Code and Preview tabs
 * as a code host shows a file, and saved whole with the version it was read at, so an edit made
 * elsewhere since is never written over unseen.
 *
 * A note is written by people and by chats, so it is shown through the same sanitiser as ticket
 * text; a `[[wikilink]]` goes only to another note on this page.
 *
 * Some notes have no file (D-170): a label, a person or an agent the board names is a note of
 * its own, with what links to it, until someone writes a page for it. The repository's own
 * documents, under `@repo/`, are read here and never written; a file of its code, under
 * `@code/`, is named by its path. Under each note is its local graph: the notes within a few
 * links of it.
 */
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { moveRefusal, writeRefusal } from '../../../library/brain/writers.js';
import type { CallError } from '../../client/types.js';
import { Markdown } from '../../components/markdown.js';
import { Button, EmptyState, Kbd, Skeleton } from '../../components/ui.js';
import { CloseIcon, EditIcon } from '../../icons.js';
import { isAgent, plural } from '../../lib/format.js';
import { MOD_KEY } from '../../lib/platform.js';
import { useClara } from '../../state/context.js';
import { isRefusal } from '../../state/store.js';
import { GraphCanvas } from './canvas.js';
import {
  type BrainGraph,
  localGraph,
  type MapNote,
  noteHref,
  obsidianHref,
  splitFront,
  ticketOf,
  withoutTitle,
} from './facts.js';
import { DeleteNoteDialog, RenameNoteDialog } from './manage.js';
import { finishLink, linkChoices, linkQuery, linkTargetFor } from './suggest.js';

interface LinkOut {
  path: string;
  title: string;
  kind: MapNote['kind'];
}

export interface NoteRead {
  note: MapNote;
  text: string;
  /** None for a note the board makes, which has no file until someone writes it. */
  version?: string;
  links: LinkOut[];
  backlinks: LinkOut[];
}

/** The longest note the board takes, as `brain.write` holds it. */
const NOTE_LIMIT = 200_000;
const NO_NOTES: readonly MapNote[] = [];
const PREVIEW_MS = 150;

function Links({ title, links }: { title: string; links: LinkOut[] }) {
  if (links.length === 0) return null;
  return (
    <section class="brain-links" aria-label={title}>
      <h3 class="brain-links-title">
        {title} <span class="brain-links-count">{links.length}</span>
      </h3>
      <ul class="brain-links-list">
        {links.map((link) => (
          <li key={link.path}>
            <a class="brain-links-row" href={noteHref(link.path)}>
              <span class={`brain-dot brain-kind-${link.kind}`} aria-hidden="true" />
              <span class="brain-links-name">{link.title}</span>
              <span class="brain-links-path">{link.path}</span>
            </a>
          </li>
        ))}
      </ul>
    </section>
  );
}

export interface NotePaneProps {
  allowAuthoring: boolean;
  path: string;
  /** Where each wikilink goes; changes only when the vault does. */
  wikilink: (target: string) => { href: string; ghost: boolean };
  /** The graph the page draws, which the note's local graph is cut from. */
  graph?: BrainGraph;
  /** Every note, which `[[` offers while the note is written. */
  notes?: readonly MapNote[];
  /** The vault changed, as a save here does: the map is read again. */
  onSaved(): void;
  /** The note was just made, so it opens to be written; told once it has. */
  fresh?: boolean;
  onFreshOpened?(): void;
  /** The note was renamed or moved, to `to`, or deleted, with none. */
  onMoved(to: string | undefined): void;
  onClose(): void;
}

/** How many links out from the note its local graph reaches, at most. */
const DEPTHS = { min: 1, max: 3 };

/** The notes within a few links of this one, drawn small, with how far it reaches. */
function LocalGraph({ graph, path }: { graph: BrainGraph; path: string }) {
  const { router } = useClara();
  const [depth, setDepth] = useState(1);
  const local = useMemo(() => localGraph(graph, path, depth), [graph, path, depth]);
  if (local.nodes.length < 2) return null;
  return (
    <section class="brain-local" aria-label="Local graph">
      <div class="brain-local-bar">
        <h3 class="brain-links-title">
          Around this note <span class="brain-links-count">{local.nodes.length - 1}</span>
        </h3>
        <label class="brain-local-depth">
          <span>Depth</span>
          <input
            type="range"
            min={DEPTHS.min}
            max={DEPTHS.max}
            step={1}
            value={depth}
            aria-valuetext={plural(depth, 'link')}
            onInput={(event) => setDepth(Number((event.currentTarget as HTMLInputElement).value))}
          />
          <output>{depth}</output>
        </label>
      </div>
      <div class="brain-local-stage">
        <GraphCanvas
          graph={local}
          selected={path}
          kept={undefined}
          label={`The notes within ${plural(depth, 'link')} of this one: ${plural(local.nodes.length - 1, 'note')}. Each is listed under Links to and Linked from.`}
          small
          onOpen={(node) => {
            if (node.path !== undefined && node.path !== path)
              router.go({ view: 'brain', params: { note: node.path } });
          }}
        />
      </div>
    </section>
  );
}

export function NotePane({
  allowAuthoring,
  path,
  wikilink,
  graph,
  notes = NO_NOTES,
  onSaved,
  fresh = false,
  onFreshOpened,
  onMoved,
  onClose,
}: NotePaneProps) {
  const clara = useClara();
  const { store, router } = clara;
  const version = store.board.value?.version ?? '';
  const me = store.me.value;
  const folder = store.folder.value;
  const obsidian = folder === undefined ? undefined : obsidianHref(folder, path);
  const [reading, setReading] = useState<NoteRead | CallError>();
  const [again, setAgain] = useState(0);
  const [draft, setDraft] = useState<{ text: string; from: string; version?: string }>();
  const [tab, setTab] = useState<'code' | 'preview'>('code');
  const [saving, setSaving] = useState(false);
  const code = useRef<HTMLTextAreaElement>(null);
  const [managing, setManaging] = useState<'rename' | 'delete'>();
  // The link being typed after `[[`, and which offer is picked.
  const [linking, setLinking] = useState<{ start: number; query: string; active: number }>();
  const choices = useMemo(
    () => (linking === undefined ? [] : linkChoices(notes, linking.query)),
    [notes, linking],
  );
  const targetOf = useMemo(() => linkTargetFor(notes.map((note) => note.path)), [notes]);
  const lookForLink = (area: HTMLTextAreaElement) => {
    const found =
      area.selectionStart === area.selectionEnd
        ? linkQuery(area.value, area.selectionStart)
        : undefined;
    setLinking((was) =>
      found === undefined
        ? undefined
        : { ...found, active: was?.start === found.start ? Math.min(was.active, 7) : 0 },
    );
  };
  const pickLink = (path: string) => {
    const area = code.current;
    if (area === null || linking === undefined || draft === undefined) return;
    const done = finishLink(area.value, linking.start, area.selectionStart, targetOf(path));
    setDraft({ ...draft, text: done.text });
    setLinking(undefined);
    requestAnimationFrame(() => {
      area.focus();
      area.setSelectionRange(done.caret, done.caret);
    });
  };
  const onCodeKey = (event: KeyboardEvent) => {
    if (linking === undefined || choices.length === 0) return;
    const move = (by: number) => {
      event.preventDefault();
      setLinking({ ...linking, active: (linking.active + by + choices.length) % choices.length });
    };
    if (event.key === 'ArrowDown') move(1);
    else if (event.key === 'ArrowUp') move(-1);
    else if (event.key === 'Enter' || event.key === 'Tab') {
      event.preventDefault();
      const choice = choices[Math.min(linking.active, choices.length - 1)];
      if (choice !== undefined) pickLink(choice.path);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      setLinking(undefined);
    }
  };

  useEffect(() => {
    let live = true;
    void store.read<NoteRead>('brain.read', { path }).then((answer) => {
      if (live) setReading(answer);
    });
    return () => {
      live = false;
    };
  }, [store, path, version, again]);

  // Another note: whatever was being edited was for the last one.
  useEffect(() => {
    setDraft(undefined);
    setTab('code');
    setManaging(undefined);
    setLinking(undefined);
  }, [path]);

  const writable =
    allowAuthoring && writeRefusal(path, me !== undefined && isAgent(me)) === undefined;
  const dirty = draft !== undefined && draft.text !== draft.from;

  const edit = (text: string, at: string | undefined) => {
    if (!writable) return;
    setDraft({ text, from: text, ...(at === undefined ? {} : { version: at }) });
    setTab('code');
    requestAnimationFrame(() => code.current?.focus());
  };

  const save = async () => {
    if (!writable || draft === undefined || saving || !dirty || draft.text.length > NOTE_LIMIT)
      return;
    setSaving(true);
    const result = await store.act<{ path: string; version?: string; created: boolean }>(
      'brain.write',
      {
        path,
        text: draft.text,
        ...(draft.version === undefined ? {} : { version: draft.version }),
      },
      { quiet: true },
    );
    setSaving(false);
    if (isRefusal(result)) {
      if (result.code === 'STALE_EDIT') {
        store.notify({
          tone: 'error',
          message: 'Someone saved this note while you were editing it.',
          hint: 'Your words are still here. Copy what you need, then load theirs.',
          action: {
            label: 'Load theirs',
            run: () => {
              setDraft(undefined);
              setAgain((count) => count + 1);
            },
          },
        });
      } else store.notify({ tone: 'error', message: result.message, hint: result.hint });
      return;
    }
    store.notify({ tone: 'info', message: result.value.created ? 'Note created.' : 'Note saved.' });
    setDraft(undefined);
    setAgain((count) => count + 1);
    onSaved();
  };

  // `⌘ S` or `Ctrl S` saves while editing.
  const saveRef = useRef(save);
  saveRef.current = save;
  const editing = draft !== undefined;
  useEffect(() => {
    if (!editing) return;
    const onKey = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return;
      if (event.key.toLowerCase() !== 's') return;
      event.preventDefault();
      void saveRef.current();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [editing]);

  useEffect(() => {
    if (!dirty) return;
    const onLeave = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', onLeave);
    return () => window.removeEventListener('beforeunload', onLeave);
  }, [dirty]);

  const [preview, setPreview] = useState('');
  const typed = draft?.text ?? '';
  useEffect(() => {
    if (preview === typed) return;
    const timer = setTimeout(() => setPreview(typed), PREVIEW_MS);
    return () => clearTimeout(timer);
  }, [typed, preview]);

  const read = reading === undefined || isRefusal(reading) ? undefined : reading;

  // A note just made opens to be written, once its first text is read.
  useEffect(() => {
    if (!writable || !fresh || read === undefined || read.note.path !== path || draft !== undefined)
      return;
    onFreshOpened?.();
    edit(read.text, read.version);
  });
  const shown = useMemo(() => splitFront(read?.text ?? ''), [read?.text]);
  const previewed = useMemo(() => splitFront(preview), [preview]);

  const close = (
    <Button
      kind="quiet"
      size="sm"
      icon={<CloseIcon />}
      aria-label="Close the note"
      onClick={onClose}
    />
  );

  if (reading === undefined)
    return (
      <aside class="brain-note" aria-busy="true" aria-label="Note">
        <Skeleton />
      </aside>
    );

  const missing = isRefusal(reading) && reading.code === 'NOT_FOUND';
  if (isRefusal(reading) && !(missing && draft !== undefined)) {
    const name = path.replace(/\.md$/i, '').split('/').pop() ?? path;
    return (
      <aside class="brain-note" aria-label="Note">
        <div class="brain-note-bar">
          <span class="brain-note-path">{path}</span>
          {close}
        </div>
        <EmptyState
          title={missing ? `There is no note at ${path} yet.` : reading.message}
          action={
            missing && writable ? (
              <Button kind="primary" size="sm" onClick={() => edit(`# ${name}\n\n`, undefined)}>
                Create the note
              </Button>
            ) : (
              <Button size="sm" onClick={() => setAgain((count) => count + 1)}>
                Try again
              </Button>
            )
          }
        >
          {missing ? 'A link names it, so it shows in the graph as an outline.' : reading.hint}
        </EmptyState>
      </aside>
    );
  }

  const note = read?.note;
  const ticket = note === undefined ? undefined : ticketOf(note);
  const title = note?.title ?? path;
  const kind = note?.kind ?? 'note';
  const unwritten = note?.virtual === true;
  const codePath = path.startsWith('@code/') ? path.slice('@code/'.length) : undefined;

  return (
    <aside class="brain-note" aria-label={`Note: ${title}`}>
      <div class="brain-note-bar">
        <span class="brain-note-path" title={path}>
          {path}
        </span>
        {draft === undefined ? (
          <>
            {ticket !== undefined ? (
              <Button size="sm" onClick={() => router.openTicket(ticket)}>
                Open {ticket}
              </Button>
            ) : writable && read !== undefined && unwritten ? (
              <Button
                size="sm"
                icon={<EditIcon />}
                onClick={() => edit(`# ${title}\n\n`, undefined)}
              >
                Write a page
              </Button>
            ) : writable && read !== undefined ? (
              <>
                {/* The brief, the status, the index and the log are read by name: edited, never moved. */}
                {moveRefusal(path) === undefined ? (
                  <>
                    <Button size="sm" kind="quiet" onClick={() => setManaging('rename')}>
                      Rename
                    </Button>
                    <Button size="sm" kind="quiet" onClick={() => setManaging('delete')}>
                      Delete
                    </Button>
                  </>
                ) : null}
                <Button size="sm" icon={<EditIcon />} onClick={() => edit(read.text, read.version)}>
                  Edit
                </Button>
              </>
            ) : null}
            {obsidian !== undefined && read !== undefined && !unwritten ? (
              <a
                class="button button-quiet button-sm"
                href={obsidian}
                title="Opens the note in Obsidian, when the board's folder is one of its vaults"
              >
                <span>Open in Obsidian</span>
              </a>
            ) : null}
            {close}
          </>
        ) : null}
      </div>
      {writable && managing === 'rename' && read !== undefined ? (
        <RenameNoteDialog
          path={path}
          version={read.version}
          onClose={() => setManaging(undefined)}
          onRenamed={(to) => {
            setManaging(undefined);
            onMoved(to);
          }}
        />
      ) : null}
      {writable && managing === 'delete' && read !== undefined ? (
        <DeleteNoteDialog
          path={path}
          version={read.version}
          linkedFrom={read.backlinks.length}
          onClose={() => setManaging(undefined)}
          onDeleted={() => {
            setManaging(undefined);
            onMoved(undefined);
          }}
        />
      ) : null}

      {draft === undefined ? (
        <div class="brain-note-body">
          <h2 class="brain-note-title">
            <span class={`brain-dot brain-kind-${kind}`} aria-hidden="true" />
            {title}
          </h2>
          {shown.props.length > 0 ? (
            <dl class="brain-props">
              {shown.props.map(([key, value]) => (
                <div class="brain-prop" key={key}>
                  <dt>{key}</dt>
                  <dd>{value === '' ? '—' : value}</dd>
                </div>
              ))}
            </dl>
          ) : null}
          {codePath !== undefined ? (
            <p class="brain-note-hint">
              A file of the project’s code, at <code>{codePath}</code>. The notes below name it.
            </p>
          ) : unwritten ? (
            <p class="brain-note-hint">
              The board names this, so it is a note before anyone writes it.
              {writable ? ' Write a page to say more about it; the links stay.' : ''}
            </p>
          ) : (
            <Markdown
              text={withoutTitle(shown.body, title)}
              class="brain-prose"
              wikilink={wikilink}
            />
          )}
          {graph === undefined ? null : <LocalGraph graph={graph} path={path} />}
          <Links title="Links to" links={read?.links ?? []} />
          <Links title="Linked from" links={read?.backlinks ?? []} />
          {ticket === undefined && !writable && read !== undefined && codePath === undefined ? (
            <p class="brain-note-hint">
              {path.startsWith('@repo/')
                ? 'A document of the repository: it is read here, and changed in the repository itself.'
                : path.toLowerCase().startsWith('agents/')
                  ? 'An agent profile says what an agent may run, so it is edited by hand in an editor.'
                  : allowAuthoring
                    ? 'This note is written through its own commands.'
                    : 'This note is read-only.'}
            </p>
          ) : null}
        </div>
      ) : (
        <div class="brain-edit">
          <div class="brain-edit-bar">
            <div class="brain-tabs" role="tablist" aria-label="Edit the note">
              {(['code', 'preview'] as const).map((each) => (
                <button
                  key={each}
                  type="button"
                  role="tab"
                  id={`brain-tab-${each}`}
                  aria-controls={`brain-panel-${each}`}
                  aria-selected={tab === each}
                  class={tab === each ? 'brain-tab brain-tab-here' : 'brain-tab'}
                  onClick={() => setTab(each)}
                >
                  {each === 'code' ? 'Code' : 'Preview'}
                </button>
              ))}
            </div>
            <span class="brain-edit-state" aria-live="polite">
              {saving
                ? 'Saving…'
                : draft.text.length > NOTE_LIMIT
                  ? `Too long to save, by ${plural(draft.text.length - NOTE_LIMIT, 'character')}`
                  : dirty
                    ? 'Not saved'
                    : 'No changes'}
            </span>
          </div>
          {tab === 'code' ? (
            <div
              class="brain-edit-panel"
              role="tabpanel"
              id="brain-panel-code"
              aria-labelledby="brain-tab-code"
            >
              <textarea
                ref={code}
                class="brain-code"
                spellcheck={false}
                aria-label={`Markdown of ${path}`}
                aria-autocomplete="list"
                aria-controls={choices.length > 0 ? 'brain-suggest' : undefined}
                aria-activedescendant={
                  linking !== undefined && choices.length > 0
                    ? `brain-suggest-${Math.min(linking.active, choices.length - 1)}`
                    : undefined
                }
                value={draft.text}
                onInput={(event) => {
                  const area = event.currentTarget as HTMLTextAreaElement;
                  setDraft({ ...draft, text: area.value });
                  lookForLink(area);
                }}
                onKeyDown={onCodeKey}
                onClick={(event) => lookForLink(event.currentTarget as HTMLTextAreaElement)}
                onBlur={() => setLinking(undefined)}
              />
              {linking !== undefined && choices.length > 0 ? (
                <div
                  class="brain-suggest"
                  id="brain-suggest"
                  role="listbox"
                  aria-label="Notes to link"
                >
                  {choices.map((choice, at) => (
                    // The textarea keeps the keyboard and points at the active option
                    // (aria-activedescendant), so an option takes only the pointer.
                    // biome-ignore lint/a11y/useKeyWithClickEvents: the textarea handles keys.
                    <div
                      key={choice.path}
                      id={`brain-suggest-${at}`}
                      role="option"
                      tabIndex={-1}
                      aria-selected={at === linking.active}
                      class={
                        at === linking.active
                          ? 'brain-suggest-option brain-suggest-here'
                          : 'brain-suggest-option'
                      }
                      // Keeps the focus, and the caret, in the textarea.
                      onPointerDown={(event) => event.preventDefault()}
                      onPointerMove={() => setLinking({ ...linking, active: at })}
                      onClick={() => pickLink(choice.path)}
                    >
                      <span class="brain-suggest-title">{choice.title}</span>
                      <span class="brain-suggest-path">{choice.path}</span>
                    </div>
                  ))}
                </div>
              ) : null}
            </div>
          ) : (
            <div
              class="brain-edit-panel brain-note-body"
              role="tabpanel"
              id="brain-panel-preview"
              aria-labelledby="brain-tab-preview"
            >
              {previewed.props.length > 0 ? (
                <dl class="brain-props">
                  {previewed.props.map(([key, value]) => (
                    <div class="brain-prop" key={key}>
                      <dt>{key}</dt>
                      <dd>{value === '' ? '—' : value}</dd>
                    </div>
                  ))}
                </dl>
              ) : null}
              <Markdown text={previewed.body} class="brain-prose" wikilink={wikilink} />
            </div>
          )}
          <div class="brain-edit-actions">
            <span class="brain-edit-key">
              <Kbd>{MOD_KEY}</Kbd> <Kbd>S</Kbd> saves
            </span>
            <Button size="sm" onClick={() => setDraft(undefined)} disabled={saving}>
              Cancel
            </Button>
            <Button
              kind="primary"
              size="sm"
              onClick={() => void save()}
              disabled={saving || !dirty}
            >
              Save
            </Button>
          </div>
        </div>
      )}
    </aside>
  );
}
