/**
 * Docs (SPEC D7, "Docs"; D10, D-119, D-125, D-126): what the project has learned and written
 * down. The drafts agents proposed come first, waiting for a person to accept or reject them;
 * then the accepted playbooks and decisions, and the pages people keep in `.clara/docs`, such
 * as the conventions and specs. For the one chosen, its text, who stands behind it and which
 * agents it reaches. Accepting and rejecting each come with an Undo.
 *
 * A note or page is written by people and agents and may be hostile: its text goes through
 * the sanitised Markdown renderer, and its title, labels and paths are shown as text.
 */
import type { ComponentChildren } from 'preact';
import { useState } from 'preact/hooks';
import { underTitle } from '../../../library/format/body.js';
import type { NoteOut, NoteSummary, PageOut, PageSummary } from '../../../library/ops/knowledge.js';
import type { CallError } from '../../client/types.js';
import { Dialog } from '../../components/dialog.js';
import { Markdown } from '../../components/markdown.js';
import { Actor, Button, Chip, EmptyState, Hidden, Skeleton, Time } from '../../components/ui.js';
import { ArrowLeftIcon, CheckIcon } from '../../icons.js';
import { isAgent } from '../../lib/format.js';
import { canChange, useClara } from '../../state/context.js';
import { organizationProject } from '../../state/organization.js';
import { formatRoute } from '../../state/router.js';
import { isRefusal } from '../../state/store.js';
import { useReading } from '../reading.js';
import {
  type DocGroups,
  type DocRef,
  docParam,
  groupDocs,
  KIND_WORDS,
  noDocs,
  parseDoc,
  reachLead,
} from './facts.js';

const docsRoute = (doc?: DocRef) =>
  formatRoute({ view: 'docs', params: doc === undefined ? {} : { doc: docParam(doc) } });

/** Items joined as a sentence would: "a, b or c". */
function joined(items: readonly ComponentChildren[], word: 'and' | 'or'): ComponentChildren[] {
  return items.flatMap((item, at) => {
    if (at === 0) return [item];
    return [at === items.length - 1 ? ` ${word} ` : ', ', item];
  });
}

function NoteRow({ note, chosen }: { note: NoteSummary; chosen: boolean }) {
  const { store } = useClara();
  const now = store.clock.value;
  const facts = `doc-${note.kind}-${note.name}-facts`;
  return (
    <li class="queue-row">
      <a
        class="queue-link"
        href={docsRoute(note)}
        aria-current={chosen ? 'true' : undefined}
        aria-describedby={facts}
      >
        <span class="queue-title">{note.title}</span>
      </a>
      <p class="queue-facts" id={facts}>
        {/* The spaces between the parts are for a screen reader; the gap lays them out. */}
        {note.status === 'draft' ? (
          <>
            <span>{KIND_WORDS[note.kind]}</span>{' '}
            {note.proposed_by === undefined ? null : (
              <>
                <span class="docs-by">
                  from <Actor actor={note.proposed_by} />
                </span>{' '}
              </>
            )}
            {note.created === undefined ? null : (
              <span class="queue-when">
                <Time iso={note.created} now={now} />
              </span>
            )}
          </>
        ) : note.accepted_by === undefined ? (
          <span>Written by hand</span>
        ) : (
          <>
            <span class="docs-by">
              Accepted by <Actor actor={note.accepted_by} />
            </span>{' '}
            {note.accepted === undefined ? null : (
              <span class="queue-when">
                <Time iso={note.accepted} now={now} />
              </span>
            )}
          </>
        )}
      </p>
    </li>
  );
}

function PageRow({ page, chosen }: { page: PageSummary; chosen: boolean }) {
  const facts = `doc-page-${page.name}-facts`;
  return (
    <li class="queue-row">
      <a
        class="queue-link"
        href={docsRoute({ kind: 'page', name: page.name })}
        aria-current={chosen ? 'true' : undefined}
        aria-describedby={facts}
      >
        <span class="queue-title">{page.title}</span>
      </a>
      <p class="queue-facts" id={facts}>
        <span>{page.in_context ? 'In every context pack' : `${page.name}.md`}</span>
      </p>
    </li>
  );
}

/** A heading with its count, its rows, or a line on how the first one comes to be. */
function Group({
  id,
  title,
  count,
  none,
  children,
}: {
  id: string;
  title: string;
  count: number;
  none: ComponentChildren;
  children: ComponentChildren;
}) {
  return (
    <section aria-labelledby={id}>
      <h2 class="runs-heading" id={id}>
        {title} <span class="runs-count">{count}</span>
      </h2>
      {count === 0 ? <p class="docs-none">{none}</p> : <ul class="runs-list">{children}</ul>}
    </section>
  );
}

function DocsList({ groups, chosen }: { groups: DocGroups; chosen: string | undefined }) {
  const isChosen = (doc: DocRef) => docParam(doc) === chosen;
  return (
    <div class="runs-list-pane">
      <Group
        id="docs-drafts"
        title="Drafts"
        count={groups.drafts.length}
        none="No drafts wait for a person. Agents propose them as they learn how this project works."
      >
        {groups.drafts.map((note) => (
          <NoteRow key={docParam(note)} note={note} chosen={isChosen(note)} />
        ))}
      </Group>
      <Group
        id="docs-playbooks"
        title="Playbooks"
        count={groups.playbooks.length}
        none="None yet. A playbook says how to do something here, such as run the migrations."
      >
        {groups.playbooks.map((note) => (
          <NoteRow key={docParam(note)} note={note} chosen={isChosen(note)} />
        ))}
      </Group>
      <Group
        id="docs-decisions"
        title="Decisions"
        count={groups.decisions.length}
        none="None yet. A decision says what was chosen and why, so nobody argues it again."
      >
        {groups.decisions.map((note) => (
          <NoteRow key={docParam(note)} note={note} chosen={isChosen(note)} />
        ))}
      </Group>
      <Group
        id="docs-pages"
        title="Pages"
        count={groups.pages.length}
        none={
          <>
            Write how this project works in <code>.clara/docs/conventions.md</code>, and every
            agent’s context pack carries it. Specs and retros go beside it.
          </>
        }
      >
        {groups.pages.map((page) => (
          <PageRow
            key={page.name}
            page={page}
            chosen={isChosen({ kind: 'page', name: page.name })}
          />
        ))}
      </Group>
    </div>
  );
}

/** Which agents a note reaches, as library/context/notes.ts matches it. */
function Reach({ note }: { note: NoteSummary }) {
  const them = note.tickets.length === 1 ? 'it' : 'them';
  const lines: ComponentChildren[] = [];
  if (note.tickets.length > 0) {
    const links = note.tickets.map((id) => (
      <a key={id} href={`#/ticket/${encodeURIComponent(id)}`}>
        {id}
      </a>
    ));
    lines.push(
      <li key="tickets">
        {joined(links, 'or')}, or work under or waiting for {them}
      </li>,
    );
  }
  if (note.labels.length > 0) {
    const labels = note.labels.map((label) => <Chip key={label}>{label}</Chip>);
    lines.push(<li key="labels">work labelled {joined(labels, 'or')}</li>);
  }
  if (note.files.length > 0) {
    const files = note.files.map((file) => <code key={file}>{file}</code>);
    lines.push(<li key="files">work that changed {joined(files, 'or')}</li>);
  }
  return (
    <section class="room-section" aria-labelledby="doc-reach">
      <h3 class="room-heading" id="doc-reach">
        Who it reaches
      </h3>
      <p>{reachLead(note)}</p>
      {lines.length === 0 ? null : (
        <>
          <ul class="docs-reach prose">{lines}</ul>
          <p class="room-quiet">
            A context pack carries five notes at most, the most relevant first, and cuts each to
            fit.
          </p>
        </>
      )}
    </section>
  );
}

/** Who stands behind a note: who proposed it, and who accepted it and when. */
function Standing({ note }: { note: NoteSummary }) {
  const { store } = useClara();
  const now = store.clock.value;
  const proposer =
    note.proposed_by === undefined ? null : (
      <>
        {note.status === 'draft' ? 'Proposed by ' : 'proposed by '}
        <Actor actor={note.proposed_by} />
      </>
    );
  if (note.status === 'draft') {
    return (
      <p class="docs-standing">
        {proposer ?? 'Proposed'}
        {note.created === undefined ? null : (
          <>
            {' '}
            <Time iso={note.created} now={now} />
          </>
        )}
        .
      </p>
    );
  }
  if (note.accepted_by === undefined) {
    return (
      <p class="docs-standing">
        {proposer === null ? (
          'Written by hand, so accepted as it stands.'
        ) : (
          <>Accepted by hand, {proposer}.</>
        )}
      </p>
    );
  }
  return (
    <p class="docs-standing">
      Accepted by <Actor actor={note.accepted_by} />
      {note.accepted === undefined ? null : (
        <>
          {' '}
          <Time iso={note.accepted} now={now} />
        </>
      )}
      {proposer === null ? null : <>, {proposer}</>}.
    </p>
  );
}

/** Accept and Reject for a draft. Rejecting asks first, with room for why. */
function DraftActions({ note, onRejected }: { note: NoteSummary; onRejected(): void }) {
  const { store } = useClara();
  const [busy, setBusy] = useState(false);
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState('');
  const ref = { kind: note.kind, name: note.name };
  const what = `the ${note.kind} “${note.title}”`;

  const accept = async () => {
    if (busy) return;
    setBusy(true);
    await store.act('knowledge.accept', ref, { done: `Accepted ${what}.`, undo: true });
    setBusy(false);
  };
  const reject = async () => {
    if (busy) return;
    setBusy(true);
    const why = reason.trim();
    const answer = await store.act('knowledge.reject', why === '' ? ref : { ...ref, reason: why }, {
      done: `Rejected the draft: ${what}.`,
      undo: true,
    });
    setBusy(false);
    if (isRefusal(answer)) return;
    setRejecting(false);
    setReason('');
    onRejected();
  };

  return (
    <div class="docs-actions">
      <Button
        kind="primary"
        icon={<CheckIcon size={14} />}
        disabled={busy}
        onClick={() => void accept()}
      >
        Accept
      </Button>
      <Button kind="danger" disabled={busy} onClick={() => setRejecting(true)}>
        Reject
      </Button>
      <Dialog
        open={rejecting}
        title={`Reject this draft ${note.kind}?`}
        size="sm"
        onClose={() => setRejecting(false)}
        footer={
          <>
            <Button kind="quiet" onClick={() => setRejecting(false)}>
              Keep it
            </Button>
            <Button kind="danger-filled" type="submit" form="docs-reject-form" disabled={busy}>
              Reject draft
            </Button>
          </>
        }
      >
        <form
          id="docs-reject-form"
          class="form"
          onSubmit={(event) => {
            event.preventDefault();
            void reject();
          }}
        >
          <p>
            Its file is removed and no agent is given it. Git keeps what it said, and the reason
            goes in the activity log.
          </p>
          <label class="field-label" for="docs-reject-reason">
            Why, if you like
          </label>
          <textarea
            id="docs-reject-reason"
            class="textarea"
            rows={3}
            autoFocus
            value={reason}
            placeholder="What was wrong with it, for whoever proposed it"
            onInput={(event) => setReason(event.currentTarget.value)}
          />
        </form>
      </Dialog>
    </div>
  );
}

function Missing({ title, children }: { title: string; children: ComponentChildren }) {
  return (
    <section class="run-detail run-detail-none">
      <EmptyState
        title={title}
        action={
          <a class="button button-secondary" href={docsRoute()}>
            All docs
          </a>
        }
      >
        {children}
      </EmptyState>
    </section>
  );
}

type Reading = { note: NoteOut } | { page: PageOut };

function DocReader({ doc, version }: { doc: DocRef; version: string }) {
  const clara = useClara();
  const { store, router } = clara;
  const reading = useReading<Reading>(
    clara,
    docParam(doc),
    doc.kind === 'page' ? 'knowledge.page' : 'knowledge.get',
    doc.kind === 'page' ? { name: doc.name } : { kind: doc.kind, name: doc.name },
    version,
  );
  if (reading === undefined)
    return (
      <section class="run-detail" aria-busy="true">
        <Skeleton />
      </section>
    );
  if (isRefusal(reading)) return <Unread doc={doc} error={reading} />;
  const me = store.me.value;
  const organization = organizationProject() !== undefined;
  const changes = canChange(clara);
  // Only a person accepts or rejects, and only on a board that can be changed.
  const person = me !== undefined && !isAgent(me) && changes;
  const note = 'note' in reading ? reading.note : undefined;
  const page = 'page' in reading ? reading.page : undefined;
  const shown = note ?? page;
  if (shown === undefined) return null;
  const text = underTitle(shown.body, shown.title).trim();
  const kind = note === undefined ? 'Page' : KIND_WORDS[note.kind];
  return (
    <section class="run-detail" aria-labelledby="doc-title">
      <a class="run-back" href={docsRoute()}>
        <ArrowLeftIcon size={14} /> All docs
      </a>
      <article class="docs-doc">
        <header class="run-head">
          <p class="docs-kind">{note?.status === 'draft' ? `Draft ${kind.toLowerCase()}` : kind}</p>
          <h2 class="run-detail-title" id="doc-title">
            {shown.title}
          </h2>
          {note === undefined ? null : <Standing note={note} />}
        </header>
        {note?.status !== 'draft' ? null : organization ? (
          <p class="room-quiet">
            You can read this draft here. It can’t be accepted or rejected in the organization
            portal.
          </p>
        ) : person ? (
          <DraftActions note={note} onRejected={() => router.setParams({ doc: '' })} />
        ) : (
          <p class="room-quiet">A person accepts or rejects a draft; agents propose them.</p>
        )}
        {page?.in_context === true ? (
          <p class="docs-carried">
            Every agent’s context pack carries this page, cut to fit when it is long.
          </p>
        ) : null}
        {text === '' ? (
          <p class="room-quiet">There is no text under the title yet.</p>
        ) : (
          <Markdown text={text} class="docs-text" />
        )}
        {note === undefined ? null : <Reach note={note} />}
        <p class="docs-file">
          <Hidden>The file: </Hidden>
          <code>.clara/{shown.path}</code>
          {/* A snapshot's reader has no file to edit; the board's people do, in its repository. */}
          {note?.status === 'draft' || organization || !changes ? null : (
            <span> · edit the file to change it</span>
          )}
        </p>
      </article>
    </section>
  );
}

function Unread({ doc, error }: { doc: DocRef; error: CallError }) {
  if (error.code === 'NOT_FOUND') {
    return (
      <Missing title={error.message}>
        It may have been rejected, renamed or removed. Choose another from the list.
      </Missing>
    );
  }
  return (
    <Missing title={`The ${KIND_WORDS[doc.kind].toLowerCase()} ${doc.name} could not be read.`}>
      {error.message} {error.hint}
    </Missing>
  );
}

export function DocsView() {
  const clara = useClara();
  const { store, router } = clara;
  const version = store.board.value?.version ?? '';
  const notes = useReading<{ notes: NoteSummary[] }>(clara, 'docs', 'knowledge.list', {}, version);
  const pages = useReading<{ pages: PageSummary[] }>(clara, 'docs', 'knowledge.pages', {}, version);
  const asked = router.route.value.params.doc;
  if (notes === undefined || pages === undefined)
    return (
      <div class="docs" aria-busy="true">
        <Skeleton />
      </div>
    );
  if (isRefusal(notes) || isRefusal(pages)) {
    const refusal = isRefusal(notes) ? notes : (pages as CallError);
    return (
      <div class="docs">
        <EmptyState title="The docs could not be read.">
          {refusal.message} {refusal.hint}
        </EmptyState>
      </div>
    );
  }
  const groups = groupDocs(notes.notes, pages.pages);
  if (noDocs(groups) && asked === undefined) {
    return (
      <div class="docs">
        <EmptyState
          title="Nothing is written down yet."
          action={
            <a class="button button-secondary" href={formatRoute({ view: 'board', params: {} })}>
              Back to the board
            </a>
          }
        >
          {organizationProject() ? (
            <>
              Project documents appear here when available. This organization portal is for reading
              them.
            </>
          ) : canChange(clara) ? (
            <>
              Agents propose playbooks and decisions as they learn how this project works, and each
              waits here for a person to accept it. Propose one yourself with{' '}
              <code>clara docs propose</code>, and keep the conventions in{' '}
              <code>.clara/docs/conventions.md</code>.
            </>
          ) : (
            <>
              Agents propose playbooks and decisions as they learn how this project works, and the
              board’s people accept them with <code>clara</code> in its repository. The next export
              shows them here.
            </>
          )}
        </EmptyState>
      </div>
    );
  }
  const doc = parseDoc(asked);
  return (
    <div class={asked === undefined ? 'docs runs-split' : 'docs runs-split runs-chosen'}>
      <DocsList groups={groups} chosen={doc === undefined ? undefined : docParam(doc)} />
      {asked === undefined ? (
        <div class="run-detail run-detail-none">
          <p class="run-quiet">
            <Hidden>No doc chosen. </Hidden>Choose a doc to read it.
          </p>
        </div>
      ) : doc === undefined ? (
        <Missing title="That link names no doc.">Choose one from the list.</Missing>
      ) : (
        <DocReader key={docParam(doc)} doc={doc} version={version} />
      )}
    </div>
  );
}
