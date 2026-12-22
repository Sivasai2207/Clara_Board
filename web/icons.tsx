/**
 * Clara's icons (docs/DESIGN.md, "Icons"): a 16-pixel grid, 1.5-pixel strokes, round caps and
 * joins, `currentColor`. An icon beside text is hidden from screen readers; an icon alone gets
 * its name from the control that holds it.
 */
import type { ComponentChildren, JSX } from 'preact';

interface IconProps {
  size?: number;
  class?: string;
}

function Svg({
  size = 16,
  class: className,
  children,
}: IconProps & { children: ComponentChildren }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      stroke-width="1.5"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
      focusable="false"
      class={className === undefined ? 'icon' : `icon ${className}`}
    >
      {children}
    </svg>
  );
}

export type Icon = (props: IconProps) => JSX.Element;

export const BoardIcon: Icon = (p) => (
  <Svg {...p}>
    <rect x="2" y="2.5" width="3.5" height="11" rx="1" />
    <rect x="6.25" y="2.5" width="3.5" height="7" rx="1" />
    <rect x="10.5" y="2.5" width="3.5" height="9" rx="1" />
  </Svg>
);

export const HomeIcon: Icon = (p) => (
  <Svg {...p}>
    <path d="M2.5 7.25 8 2.75l5.5 4.5" />
    <path d="M4 6.25v6.25a1 1 0 0 0 1 1h2v-3.5h2v3.5h2a1 1 0 0 0 1-1V6.25" />
  </Svg>
);

export const BacklogIcon: Icon = (p) => (
  <Svg {...p}>
    <path d="M5.5 4h8M5.5 8h8M5.5 12h8" />
    <path d="M2.5 4h.01M2.5 8h.01M2.5 12h.01" />
  </Svg>
);

export const SprintIcon: Icon = (p) => (
  <Svg {...p}>
    <circle cx="8" cy="9" r="5" />
    <path d="M8 9V6.5M6.5 1.75h3" />
  </Svg>
);

/** Two tickets each feeding a third: the dependency graph. */
export const GraphIcon: Icon = (p) => (
  <Svg {...p}>
    <rect x="1.75" y="2" width="4.5" height="3.5" rx="1" />
    <rect x="1.75" y="10.5" width="4.5" height="3.5" rx="1" />
    <rect x="9.75" y="6.25" width="4.5" height="3.5" rx="1" />
    <path d="M6.25 3.75c2 0 1.5 4.25 3.5 4.25M6.25 12.25c2 0 1.5-4.25 3.5-4.25" />
  </Svg>
);

export const ActivityIcon: Icon = (p) => (
  <Svg {...p}>
    <path d="M1.75 8h2.5l2-5 3.5 10 2-5h2.5" />
  </Svg>
);

export const IdeaIcon: Icon = (p) => (
  <Svg {...p}>
    <path d="M6 12.5h4M6.5 14.5h3" />
    <path d="M5.25 10.25A4.5 4.5 0 1 1 10.75 10.25c-.5.4-.75.95-.75 1.5V12H6v-.25c0-.55-.25-1.1-.75-1.5Z" />
  </Svg>
);

export const DocsIcon: Icon = (p) => (
  <Svg {...p}>
    <path d="M3.75 2.75a1 1 0 0 1 1-1h4.5l3 3v8.5a1 1 0 0 1-1 1h-6.5a1 1 0 0 1-1-1Z" />
    <path d="M9.25 1.75v3h3M6 8.5h4M6 11h2.5" />
  </Svg>
);

export const InsightsIcon: Icon = (p) => (
  <Svg {...p}>
    <path d="M2.5 2.5v11h11" />
    <path d="M5.5 10.5V8.5M8.5 10.5V6M11.5 10.5V4" />
  </Svg>
);

export const SettingsIcon: Icon = (p) => (
  <Svg {...p}>
    <path d="M2.5 4.5h6M11.5 4.5h2M2.5 11.5h2M7.5 11.5h6" />
    <circle cx="10" cy="4.5" r="1.5" />
    <circle cx="6" cy="11.5" r="1.5" />
  </Svg>
);

export const NeedsIcon: Icon = (p) => (
  <Svg {...p}>
    <path d="M2.5 9.5h3l1 1.75h3l1-1.75h3" />
    <path d="M2.5 9.5 4 3.5h8l1.5 6v3a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1v-3Z" />
  </Svg>
);

export const ReviewIcon: Icon = (p) => (
  <Svg {...p}>
    <path d="M9.5 2H4.5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h7a1 1 0 0 0 1-1V5Z" />
    <path d="M9.5 2v3h3" />
    <path d="m5.75 9.5 1.5 1.5 3-3.25" />
  </Svg>
);

export const PersonIcon: Icon = (p) => (
  <Svg {...p}>
    <circle cx="8" cy="5" r="2.5" />
    <path d="M3 13.5a5 5 0 0 1 10 0" />
  </Svg>
);

export const RunsIcon: Icon = (p) => (
  <Svg {...p}>
    <circle cx="8" cy="8" r="6" />
    <path d="M6.75 5.75v4.5L10.25 8Z" />
  </Svg>
);

export const SearchIcon: Icon = (p) => (
  <Svg {...p}>
    <circle cx="7" cy="7" r="4.25" />
    <path d="m10.25 10.25 3.25 3.25" />
  </Svg>
);

export const FilterIcon: Icon = (p) => (
  <Svg {...p}>
    <path d="M2.5 4h11M4.5 8h7M6.5 12h3" />
  </Svg>
);

export const PlusIcon: Icon = (p) => (
  <Svg {...p}>
    <path d="M8 3v10M3 8h10" />
  </Svg>
);

export const MinusIcon: Icon = (p) => (
  <Svg {...p}>
    <path d="M3 8h10" />
  </Svg>
);

/** Fit to the frame: four corners. */
export const FitIcon: Icon = (p) => (
  <Svg {...p}>
    <path d="M2.75 5.75v-3h3M10.25 2.75h3v3M13.25 10.25v3h-3M5.75 13.25h-3v-3" />
  </Svg>
);

/** The second brain: notes joined by lines. */
export const BrainIcon: Icon = (p) => (
  <Svg {...p}>
    <circle cx="8" cy="8" r="1.75" />
    <circle cx="3.25" cy="4" r="1.25" />
    <circle cx="12.75" cy="3.75" r="1.25" />
    <circle cx="4" cy="12.5" r="1.25" />
    <circle cx="12.5" cy="12" r="1.25" />
    <path d="M4.25 4.85 6.6 7M11.8 4.6 9.3 7M5 11.7l1.75-2.5M11.5 11.2 9.4 9.1" />
  </Svg>
);

export const FolderIcon: Icon = (p) => (
  <Svg {...p}>
    <path d="M1.75 4.25a1 1 0 0 1 1-1h3.5l1.5 1.5h5.5a1 1 0 0 1 1 1v6.5a1 1 0 0 1-1 1h-10.5a1 1 0 0 1-1-1Z" />
  </Svg>
);

export const NoteIcon: Icon = (p) => (
  <Svg {...p}>
    <path d="M3.75 2.75a1 1 0 0 1 1-1h4.5l3 3v8.5a1 1 0 0 1-1 1h-6.5a1 1 0 0 1-1-1Z" />
    <path d="M9.25 1.75v3h3" />
  </Svg>
);

export const EditIcon: Icon = (p) => (
  <Svg {...p}>
    <path d="M10.5 2.75 13.25 5.5 6 12.75l-3.5.75.75-3.5Z" />
    <path d="M9 4.25 11.75 7" />
  </Svg>
);

export const RefreshIcon: Icon = (p) => (
  <Svg {...p}>
    <path d="M13.25 8a5.25 5.25 0 1 1-1.54-3.71" />
    <path d="M13.25 2.5v3h-3" />
  </Svg>
);

export const CloseIcon: Icon = (p) => (
  <Svg {...p}>
    <path d="m4 4 8 8M12 4l-8 8" />
  </Svg>
);

export const MenuIcon: Icon = (p) => (
  <Svg {...p}>
    <path d="M2.5 4.5h11M2.5 8h11M2.5 11.5h11" />
  </Svg>
);

export const ChevronDownIcon: Icon = (p) => (
  <Svg {...p}>
    <path d="m4.5 6.5 3.5 3.5 3.5-3.5" />
  </Svg>
);

export const ChevronRightIcon: Icon = (p) => (
  <Svg {...p}>
    <path d="m6.5 4.5 3.5 3.5-3.5 3.5" />
  </Svg>
);

export const ChevronLeftIcon: Icon = (p) => (
  <Svg {...p}>
    <path d="m9.5 4.5-3.5 3.5 3.5 3.5" />
  </Svg>
);

/** Going back in time: a clock with its hand turning backwards. */
export const ReplayIcon: Icon = (p) => (
  <Svg {...p}>
    <path d="M2.25 8A5.75 5.75 0 1 0 4 3.9L2.25 5.6" />
    <path d="M2.25 2.75v2.85H5.1" />
    <path d="M8 5v3l2 1.25" />
  </Svg>
);

export const PlayIcon: Icon = (p) => (
  <Svg {...p}>
    <path d="M5 3.25v9.5L12.25 8z" />
  </Svg>
);

export const PauseIcon: Icon = (p) => (
  <Svg {...p}>
    <path d="M5.5 3.5v9M10.5 3.5v9" />
  </Svg>
);

export const ArrowLeftIcon: Icon = (p) => (
  <Svg {...p}>
    <path d="M13 8H3.5M7.5 4 3.5 8l4 4" />
  </Svg>
);

export const ArrowUpIcon: Icon = (p) => (
  <Svg {...p}>
    <path d="M8 13V3.5M4 7.5l4-4 4 4" />
  </Svg>
);

export const SunIcon: Icon = (p) => (
  <Svg {...p}>
    <circle cx="8" cy="8" r="2.75" />
    <path d="M8 1.75v1.5M8 12.75v1.5M1.75 8h1.5M12.75 8h1.5M3.6 3.6l1.05 1.05M11.35 11.35l1.05 1.05M3.6 12.4l1.05-1.05M11.35 4.65l1.05-1.05" />
  </Svg>
);

export const MoonIcon: Icon = (p) => (
  <Svg {...p}>
    <path d="M13.25 9.5A5.5 5.5 0 0 1 6.5 2.75a5.5 5.5 0 1 0 6.75 6.75Z" />
  </Svg>
);

export const CommandIcon: Icon = (p) => (
  <Svg {...p}>
    <path d="M6 6V4.25A1.75 1.75 0 1 0 4.25 6H6Zm0 0h4m-4 0v4m4-4V4.25A1.75 1.75 0 1 1 11.75 6H10Zm0 0v4m0 0h1.75A1.75 1.75 0 1 1 10 11.75V10Zm0 0H6m0 0v1.75A1.75 1.75 0 1 1 4.25 10H6Z" />
  </Svg>
);

export const KeyboardIcon: Icon = (p) => (
  <Svg {...p}>
    <rect x="1.75" y="3.75" width="12.5" height="8.5" rx="1.5" />
    <path d="M4.5 6.5h.01M7 6.5h.01M9.5 6.5h.01M12 6.5h.01M5 9.5h6" />
  </Svg>
);

/** Clara's own mark, an open ring, for the link to Clara's website. */
export const ClaraIcon: Icon = (p) => (
  <Svg {...p}>
    <path d="M12.25 4.5a5.25 5.25 0 1 0 0 7" />
    <circle cx="12.25" cy="8" r=".75" />
  </Svg>
);

export const CheckIcon: Icon = (p) => (
  <Svg {...p}>
    <path d="m3.5 8.5 3 3 6-7" />
  </Svg>
);

export const CopyIcon: Icon = (p) => (
  <Svg {...p}>
    <rect x="5.5" y="5.5" width="8" height="8" rx="1.5" />
    <path d="M10.5 5.5v-2a1 1 0 0 0-1-1h-6a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2" />
  </Svg>
);

export const UndoIcon: Icon = (p) => (
  <Svg {...p}>
    <path d="M5.5 3.5 2.5 6.5l3 3" />
    <path d="M2.5 6.5h7a3.5 3.5 0 0 1 0 7H7" />
  </Svg>
);

export const BranchIcon: Icon = (p) => (
  <Svg {...p}>
    <circle cx="4.5" cy="3.5" r="1.5" />
    <circle cx="4.5" cy="12.5" r="1.5" />
    <circle cx="11.5" cy="5" r="1.5" />
    <path d="M4.5 5v6M11.5 6.5c0 3-3.5 2.5-7 4.5" />
  </Svg>
);

export const PullRequestIcon: Icon = (p) => (
  <Svg {...p}>
    <circle cx="4.5" cy="3.5" r="1.5" />
    <circle cx="4.5" cy="12.5" r="1.5" />
    <circle cx="11.5" cy="12.5" r="1.5" />
    <path d="M4.5 5v6M11.5 11V6a1.5 1.5 0 0 0-1.5-1.5H7.5M9 3 7.5 4.5 9 6" />
  </Svg>
);

export const LinkIcon: Icon = (p) => (
  <Svg {...p}>
    <path d="M7 9a3 3 0 0 0 4.25 0l2-2A3 3 0 0 0 9 2.75l-.75.75" />
    <path d="M9 7a3 3 0 0 0-4.25 0l-2 2A3 3 0 0 0 7 13.25l.75-.75" />
  </Svg>
);

export const CommentIcon: Icon = (p) => (
  <Svg {...p}>
    <path d="M2.5 4a1.5 1.5 0 0 1 1.5-1.5h8A1.5 1.5 0 0 1 13.5 4v5.5A1.5 1.5 0 0 1 12 11H7l-3 2.5V11a1.5 1.5 0 0 1-1.5-1.5V4Z" />
  </Svg>
);

export const AlertIcon: Icon = (p) => (
  <Svg {...p}>
    <circle cx="8" cy="8" r="6" />
    <path d="M8 5v3.5M8 11h.01" />
  </Svg>
);

export const InfoIcon: Icon = (p) => (
  <Svg {...p}>
    <circle cx="8" cy="8" r="6" />
    <path d="M8 7.5V11M8 5h.01" />
  </Svg>
);

export const LockIcon: Icon = (p) => (
  <Svg {...p}>
    <rect x="3" y="7" width="10" height="7" rx="1.5" />
    <path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2" />
  </Svg>
);

export const DragIcon: Icon = (p) => (
  <Svg {...p}>
    <path d="M6 4h.01M10 4h.01M6 8h.01M10 8h.01M6 12h.01M10 12h.01" stroke-width="2" />
  </Svg>
);

export const GaugeIcon: Icon = (p) => (
  <Svg {...p}>
    <path d="M2.5 11a5.5 5.5 0 1 1 11 0" />
    <path d="m8 11 2.5-3.5" />
  </Svg>
);

/**
 * A ticket's status, drawn rather than coloured (docs/DESIGN.md, "Status icon"): the circle
 * fills as the work goes on. Blocked is the one in the warm colour, because it needs someone.
 */
export function StatusIcon({ status, size = 16 }: { status: string; size?: number }) {
  const ring = <circle cx="8" cy="8" r="5.75" />;
  let inner: JSX.Element | null = null;
  switch (status) {
    case 'backlog':
      return (
        <Svg size={size} class="status-icon">
          <circle cx="8" cy="8" r="5.75" stroke-dasharray="2.2 2.3" />
        </Svg>
      );
    case 'todo':
      break;
    case 'in_progress':
      inner = <path d="M8 4.5a3.5 3.5 0 0 1 0 7Z" fill="currentColor" stroke="none" />;
      break;
    case 'in_review':
      inner = <path d="M8 4.5a3.5 3.5 0 1 1-3.5 3.5H8Z" fill="currentColor" stroke="none" />;
      break;
    case 'done':
      return (
        <Svg size={size} class="status-icon status-done">
          <circle cx="8" cy="8" r="6.5" fill="currentColor" stroke="none" />
          <path d="m5.25 8.25 1.9 1.9 3.6-4.15" stroke="var(--clara-surface)" />
        </Svg>
      );
    case 'blocked':
      return (
        <Svg size={size} class="status-icon status-blocked">
          {ring}
          <path d="M5.25 8h5.5" />
        </Svg>
      );
  }
  return (
    <Svg size={size} class="status-icon">
      {ring}
      {inner}
    </Svg>
  );
}

/**
 * A run's state, drawn rather than coloured (docs/DESIGN.md, "Runs"): going plays, handed in
 * ticks, waiting on a person is the warm dash, paused is two bars, and gone wrong is a cross.
 */
export function RunIcon({ tone, size = 16 }: { tone: string; size?: number }) {
  const ring = <circle cx="8" cy="8" r="5.75" />;
  switch (tone) {
    case 'going':
      return (
        <Svg size={size} class="run-icon run-icon-going">
          {ring}
          <path d="M7 5.75v4.5L10.25 8Z" fill="currentColor" />
        </Svg>
      );
    case 'good':
      return (
        <Svg size={size} class="run-icon run-icon-good">
          <circle cx="8" cy="8" r="6.5" fill="currentColor" stroke="none" />
          <path d="m5.25 8.25 1.9 1.9 3.6-4.15" stroke="var(--clara-surface)" />
        </Svg>
      );
    case 'needs':
      return (
        <Svg size={size} class="run-icon run-icon-needs">
          {ring}
          <path d="M5.25 8h5.5" />
        </Svg>
      );
    case 'bad':
      return (
        <Svg size={size} class="run-icon run-icon-bad">
          {ring}
          <path d="m6 6 4 4M10 6l-4 4" />
        </Svg>
      );
    default:
      return (
        <Svg size={size} class="run-icon run-icon-quiet">
          {ring}
          <path d="M6.75 6v4M9.25 6v4" />
        </Svg>
      );
  }
}

/** Signal bars, neutral: four for p0 down to one for p3. */
export function PriorityIcon({ priority, size = 16 }: { priority: string; size?: number }) {
  const level = 4 - (Number(priority.slice(1)) || 0);
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      aria-hidden="true"
      focusable="false"
      class="icon priority-icon"
    >
      {[0, 1, 2, 3].map((bar) => (
        <rect
          key={bar}
          x={2 + bar * 3.25}
          y={11.5 - bar * 2.5}
          width="2.25"
          height={2.5 + bar * 2.5}
          rx="0.75"
          fill="currentColor"
          opacity={bar < level ? 1 : 0.25}
        />
      ))}
    </svg>
  );
}
