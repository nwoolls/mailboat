import { CheckIcon } from "../../../shared/ui/icons";
import { useRadioGroup } from "../../../shared/lib/radioGroup";

/**
 * The Settings page's building blocks, after MonoCode's `SettingsView`:
 * a group is a titled, rounded card of rows; each row is a title, a line
 * saying what it does, and its control on the right, or below them when
 * the two don't fit side by side (a narrow window, a larger font).
 */

export function PageHeader({
  title,
  description,
  action,
}: {
  title: string;
  description: string;
  action?: React.ReactNode;
}) {
  return (
    <header className="flex items-end gap-4 pb-6">
      <div className="min-w-0 flex-1">
        {/* Focusable by script, so a button that opens a section can move focus here. */}
        <h1 tabIndex={-1} className="text-lg font-semibold text-content outline-none">
          {title}
        </h1>
        <p className="mt-1 text-[13px] text-content/50">{description}</p>
      </div>
      {action && <div className="shrink-0">{action}</div>}
    </header>
  );
}

export function Group({
  title,
  description,
  action,
  children,
}: {
  title: React.ReactNode;
  description?: string;
  /** A button beside the title (e.g. "Restore defaults"). */
  action?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <section className="pt-8 first:pt-0">
      <div className="flex items-end gap-4 pb-2.5">
        <div className="min-w-0 flex-1">
          <h2 className="flex items-center gap-2 text-[13px] font-semibold text-content">
            {title}
          </h2>
          {description && (
            <p className="mt-1 text-[12px] leading-relaxed text-muted">{description}</p>
          )}
        </div>
        {action && <div className="shrink-0 pb-0.5">{action}</div>}
      </div>
      <div className="overflow-hidden rounded-xl border border-content/10 bg-content/[0.03]">
        {children}
      </div>
    </section>
  );
}

export function Row({
  label,
  description,
  descriptionId,
  children,
}: {
  label: React.ReactNode;
  description?: React.ReactNode;
  /** An `id` for the description, for a control to point at. */
  descriptionId?: string;
  children?: React.ReactNode;
}) {
  return (
    <div
      data-settings-row
      className="flex flex-wrap items-start gap-x-6 gap-y-3 border-b border-content/5 px-4 py-3.5 last:border-b-0"
    >
      {/* At least 14rem for the words; past that the control wraps below. A
          label alone takes its own width, centered on its control. */}
      <div
        data-settings-row-text
        className={`min-w-0 ${description ? "flex-[1_1_14rem]" : "flex-auto self-center"}`}
      >
        <div className="text-[13px] font-medium text-content">{label}</div>
        {description && (
          <div id={descriptionId} className="mt-1 text-[12px] leading-relaxed text-muted">
            {description}
          </div>
        )}
      </div>
      {children !== undefined && (
        <div
          data-settings-row-control
          className="ml-auto flex max-w-full min-w-0 flex-wrap items-center justify-end gap-2"
        >
          {children}
        </div>
      )}
    </div>
  );
}

export function Toggle({
  label,
  on,
  onChange,
  disabled = false,
  describedBy,
}: {
  label: string;
  on: boolean;
  onChange: (on: boolean) => void;
  disabled?: boolean;
  /** The `id` of the text a screen reader reads after the switch's name. */
  describedBy?: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-label={label}
      aria-describedby={describedBy}
      aria-checked={on}
      disabled={disabled}
      onClick={() => onChange(!on)}
      className={`relative h-5 w-9 shrink-0 rounded-full transition-colors duration-[120ms] disabled:cursor-not-allowed disabled:opacity-40 ${
        on ? "bg-accent" : "bg-content/20"
      }`}
    >
      <span
        className={`absolute top-0.5 size-4 rounded-full bg-white shadow-sm transition-[left] duration-[120ms] ${
          on ? "left-4.5" : "left-0.5"
        }`}
      />
    </button>
  );
}

export function Button({
  children,
  onClick,
  danger = false,
  disabled = false,
  label,
}: {
  children: React.ReactNode;
  onClick: () => void;
  danger?: boolean;
  disabled?: boolean;
  /** An accessible name, when the visible text alone doesn't say enough. */
  label?: string;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      onClick={onClick}
      disabled={disabled}
      className={`rounded-md border border-content/10 px-2.5 py-1 text-[12px] transition-colors duration-[120ms] disabled:opacity-40 ${
        danger
          ? "text-danger hover:border-danger/40 hover:bg-danger/10"
          : "text-content/75 hover:bg-selection hover:text-content"
      }`}
    >
      {children}
    </button>
  );
}

export function Slider({
  label,
  value,
  display,
  min,
  max,
  onChange,
  onReset,
}: {
  label: string;
  value: number;
  display: string;
  min: number;
  max: number;
  onChange: (value: number) => void;
  /** Double-click puts it back to the default, like the splitters. */
  onReset: () => void;
}) {
  return (
    <div className="flex w-60 max-w-full items-center gap-3">
      <input
        type="range"
        min={min}
        max={max}
        step={1}
        value={value}
        aria-label={label}
        className="settings-slider min-w-0 flex-1"
        onChange={(e) => onChange(Number(e.target.value))}
        onDoubleClick={onReset}
      />
      <span className="w-14 shrink-0 text-right text-[12px] text-content/70 tabular-nums">
        {display}
      </span>
    </div>
  );
}

/** A row of choices, one chosen (as MonoCode's). */
export function Segmented<T extends string>({
  label,
  value,
  options,
  onChange,
  disabled = false,
}: {
  label: string;
  value: T;
  options: readonly { value: T; label: string }[];
  onChange: (value: T) => void;
  disabled?: boolean;
}) {
  const keys = useRadioGroup(
    options.map((o) => o.value),
    value,
  );
  return (
    <div
      role="radiogroup"
      aria-label={label}
      onKeyDown={keys.onKeyDown}
      onFocus={keys.onFocus}
      onBlur={keys.onBlur}
      className="inline-grid max-w-full gap-0.5 rounded-md border border-content/10 p-0.5 text-[12px]"
      style={{ gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))` }}
    >
      {options.map((option, i) => (
        <button
          key={option.value}
          type="button"
          role="radio"
          aria-checked={value === option.value}
          tabIndex={keys.tabIndex(i)}
          disabled={disabled}
          onClick={() => onChange(option.value)}
          className={`min-w-0 rounded-[5px] px-2.5 py-1 transition-colors duration-[120ms] disabled:opacity-40 ${
            value === option.value
              ? "bg-selection-strong text-content"
              : "text-content/55 hover:text-content"
          }`}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

/**
 * Choices laid out in a wrapping grid, for more than fit a segmented
 * control. Each may carry a small picture (e.g. a palette's colours).
 */
export function ChoiceGrid<T extends string>({
  label,
  value,
  options,
  onChange,
  columns = 4,
}: {
  label: string;
  value: T;
  options: readonly { value: T; label: string; picture?: React.ReactNode }[];
  onChange: (value: T) => void;
  columns?: number;
}) {
  const keys = useRadioGroup(
    options.map((o) => o.value),
    value,
  );
  return (
    <div
      role="radiogroup"
      aria-label={label}
      onKeyDown={keys.onKeyDown}
      onFocus={keys.onFocus}
      onBlur={keys.onBlur}
      className="grid w-full gap-1.5 text-[12px]"
      style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}
    >
      {options.map((option, i) => {
        const chosen = value === option.value;
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={chosen}
            tabIndex={keys.tabIndex(i)}
            onClick={() => onChange(option.value)}
            className={`flex min-w-0 flex-col items-center gap-1.5 rounded-lg border px-2 py-2 transition-colors duration-[120ms] ${
              chosen
                ? "border-accent bg-selection-strong text-content"
                : "border-content/10 text-content/60 hover:bg-selection hover:text-content"
            }`}
          >
            {option.picture}
            {/* Wraps in a narrow tile rather than spilling past it. */}
            <span className="max-w-full text-center leading-snug break-words">{option.label}</span>
          </button>
        );
      })}
    </div>
  );
}

/** Round colour choices, the chosen one ticked (account and accent colours). */
export function Swatches<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: readonly { value: T; label: string; color: string }[];
  onChange: (value: T) => void;
}) {
  const keys = useRadioGroup(
    options.map((o) => o.value),
    value,
  );
  return (
    <div
      role="radiogroup"
      aria-label={label}
      onKeyDown={keys.onKeyDown}
      onFocus={keys.onFocus}
      onBlur={keys.onBlur}
      className="flex gap-1.5"
    >
      {options.map((o, i) => {
        const chosen = o.value === value;
        return (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={chosen}
            tabIndex={keys.tabIndex(i)}
            aria-label={o.label}
            title={o.label}
            onClick={() => onChange(o.value)}
            className={`flex size-5 items-center justify-center rounded-full text-white transition-shadow duration-[120ms] ${
              chosen ? "ring-2 ring-content/60 ring-offset-1 ring-offset-transparent" : ""
            }`}
            style={{ background: o.color }}
          >
            {chosen && <CheckIcon size={12} strokeWidth={2.5} />}
          </button>
        );
      })}
    </div>
  );
}
