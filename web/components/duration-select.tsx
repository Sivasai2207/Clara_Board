import { useRef, useState } from 'preact/hooks';
import { hm } from '../../library/time/model.js';
import { Button } from './ui.js';

export const validDuration = (value: number | undefined, max: number): value is number =>
  value !== undefined && Number.isInteger(value) && value >= 1 && value <= max;

/** Whole minutes at the boundary, hours and minutes independently editable in the UI. */
export function DurationSelect({
  id,
  label,
  value,
  onChange,
  max,
  optional = false,
  disabled = false,
}: {
  id: string;
  label: string;
  value: number | undefined;
  onChange(value: number | undefined): void;
  max: number;
  optional?: boolean;
  disabled?: boolean;
}) {
  const [custom, setCustom] = useState(false);
  const [customText, setCustomText] = useState('');
  // Native events can arrive before Preact repaints. Both selectors must use the latest parts,
  // not the other selector's old render. Reconcile only when a new controlled value arrives.
  const split = (
    next: number | undefined,
    previousMinutes = 0,
  ): { hours: number | undefined; minutes: number } =>
    next === undefined
      ? { hours: undefined, minutes: 0 }
      : Number.isFinite(next)
        ? { hours: Math.floor(next / 60), minutes: next % 60 }
        : { hours: Number.NaN, minutes: previousMinutes };
  const observed = useRef(value);
  const parts = useRef(split(value));
  if (!Object.is(observed.current, value)) {
    observed.current = value;
    parts.current = split(value, parts.current.minutes);
  }
  const { hours, minutes } = parts.current;
  const finite = hours !== undefined && Number.isFinite(hours);
  const maxHour = Math.floor(max / 60);
  const commonMax = Math.min(168, maxHour);
  const customAllowed = maxHour > commonMax;
  const showCustom =
    customAllowed && hours !== undefined && (custom || !finite || hours > commonMax);
  const invalid = value !== undefined && !validDuration(value, max);
  return (
    <fieldset class="duration-select" aria-label={label}>
      <div class="duration-fields">
        <label class="field">
          <span class="field-label">Hours</span>
          <select
            class="select"
            id={`${id}-hours`}
            aria-label="Hours"
            value={showCustom ? 'other' : hours === undefined ? '' : String(hours)}
            disabled={disabled}
            onChange={(e) => {
              const picked = e.currentTarget.value;
              if (picked === 'other') {
                setCustom(true);
                setCustomText(
                  Number.isFinite(parts.current.hours) ? String(parts.current.hours) : '',
                );
                if (parts.current.hours === undefined) {
                  parts.current.hours = Number.NaN;
                  onChange(Number.NaN);
                }
              } else {
                setCustom(false);
                const h = Number(picked);
                parts.current.hours = h;
                onChange(h * 60 + parts.current.minutes);
              }
            }}
          >
            <option value="" disabled>
              —
            </option>
            {Array.from({ length: commonMax + 1 }, (_, hour) => (
              <option key={hour} value={hour}>
                {hour}
              </option>
            ))}
            {!customAllowed && hours !== undefined && hours > commonMax && (
              <option value={hours}>{hours}</option>
            )}
            {customAllowed && <option value="other">Custom hours…</option>}
          </select>
        </label>
        <label class="field">
          <span class="field-label">Minutes</span>
          <select
            class="select"
            id={`${id}-minutes`}
            aria-label="Minutes"
            value={hours === undefined ? '' : String(minutes)}
            disabled={disabled}
            onChange={(e) => {
              const picked = Number(e.currentTarget.value);
              parts.current.minutes = picked;
              if (parts.current.hours === undefined) {
                parts.current.hours = 0;
                setCustom(false);
              }
              if (Number.isFinite(parts.current.hours)) onChange(parts.current.hours * 60 + picked);
              // A custom hour is still being corrected. Keep Save disabled until it is valid.
            }}
          >
            <option value="" disabled>
              —
            </option>
            {Array.from({ length: 60 }, (_, minute) => (
              <option key={minute} value={minute}>
                {minute}
              </option>
            ))}
          </select>
        </label>
      </div>
      {showCustom && (
        <label class="field">
          <span class="field-label">Custom hours</span>
          <input
            class="input"
            type="number"
            min={0}
            max={maxHour}
            step={1}
            aria-label="Custom hours"
            value={finite ? String(hours) : customText}
            disabled={disabled}
            onInput={(e) => {
              const input = e.currentTarget;
              setCustom(true);
              setCustomText(input.value);
              const h = input.valueAsNumber;
              const valid = Number.isInteger(h) && h >= 0 && h <= maxHour;
              parts.current.hours = valid ? h : Number.NaN;
              onChange(valid ? h * 60 + parts.current.minutes : Number.NaN);
            }}
          />
        </label>
      )}
      {invalid && (
        <p class="field-message" role="alert">
          Choose a duration from 1 minute to {hm(max)}.
        </p>
      )}
      {optional && value !== undefined && (
        <div class="duration-actions">
          <Button
            size="sm"
            kind="quiet"
            disabled={disabled}
            aria-label={`Clear ${label.toLowerCase()}`}
            onClick={() => {
              setCustom(false);
              parts.current = split(undefined);
              onChange(undefined);
              requestAnimationFrame(() => document.getElementById(`${id}-hours`)?.focus());
            }}
          >
            Clear
          </Button>
        </div>
      )}
    </fieldset>
  );
}
