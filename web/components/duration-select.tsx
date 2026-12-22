import { useEffect, useRef, useState } from 'preact/hooks';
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
  useEffect(() => {
    if (value === undefined) {
      setCustom(false);
      setCustomText('');
    }
  }, [value]);
  const finite = value !== undefined && Number.isFinite(value);
  const hours = finite ? Math.floor(value / 60) : 0;
  const lastMinutes = useRef(0);
  if (finite) lastMinutes.current = value % 60;
  if (value === undefined) lastMinutes.current = 0;
  const minutes = lastMinutes.current;
  const maxHour = Math.floor(max / 60);
  const commonMax = Math.min(168, maxHour);
  const customAllowed = maxHour > commonMax;
  const showCustom = customAllowed && value !== undefined && (custom || hours > commonMax);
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
            value={showCustom ? 'other' : value === undefined ? '' : String(hours)}
            disabled={disabled}
            onChange={(e) => {
              const picked = e.currentTarget.value;
              if (picked === 'other') {
                setCustom(true);
                setCustomText(finite ? String(hours) : '');
                if (value === undefined) onChange(Number.NaN);
              } else {
                setCustom(false);
                onChange(Number(picked) * 60 + lastMinutes.current);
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
            {!customAllowed && hours > commonMax && <option value={hours}>{hours}</option>}
            {customAllowed && <option value="other">Custom hours…</option>}
          </select>
        </label>
        <label class="field">
          <span class="field-label">Minutes</span>
          <select
            class="select"
            id={`${id}-minutes`}
            aria-label="Minutes"
            value={value === undefined ? '' : String(minutes)}
            disabled={disabled}
            onChange={(e) => {
              const picked = Number(e.currentTarget.value);
              lastMinutes.current = picked;
              if (finite || value === undefined) onChange(hours * 60 + picked);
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
              onChange(
                Number.isInteger(h) && h >= 0 && h <= maxHour
                  ? h * 60 + lastMinutes.current
                  : Number.NaN,
              );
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
