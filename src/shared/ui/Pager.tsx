import { pagerItems } from "../lib/pager";
import { BackIcon, ChevronIcon } from "./icons";

const BUTTON =
  "flex h-7 min-w-7 items-center justify-center rounded-md border px-1.5 text-[12px] tabular-nums transition-colors duration-[120ms]";
/** A page or arrow that isn't the current page. */
const PLAIN = "border-content/10 text-content/70 hover:bg-selection hover:text-content";

/**
 * Numbered page buttons with previous and next arrows; the current page
 * takes the accent color (Settings → Appearance). `page` and `last` are
 * 0-based; the buttons read from 1.
 */
export function Pager({
  label,
  page,
  last,
  onChange,
}: {
  /** What is paged, for screen readers ("Requests from AI apps"). */
  label: string;
  page: number;
  last: number;
  onChange: (page: number) => void;
}) {
  return (
    // The buttons wrap onto a second line rather than run past a narrow
    // panel, whose group clips what overflows.
    <nav aria-label={`${label}, pages`} className="flex flex-wrap items-center justify-end gap-1">
      <button
        type="button"
        aria-label="Previous page"
        disabled={page === 0}
        onClick={() => onChange(page - 1)}
        className={`${BUTTON} ${PLAIN} disabled:opacity-30 disabled:hover:bg-transparent`}
      >
        <BackIcon size={14} />
      </button>
      {pagerItems(page, last).map((item, i, items) =>
        item === "gap" ? (
          // A gap always follows a page, which names it.
          <span
            key={`gap-after-${items[i - 1]}`}
            aria-hidden
            className={`${BUTTON} border-content/10 text-content/40`}
          >
            …
          </span>
        ) : (
          <button
            key={item}
            type="button"
            aria-label={`Page ${item + 1}`}
            aria-current={item === page ? "page" : undefined}
            onClick={() => onChange(item)}
            className={`${BUTTON} ${
              // The focus ring is the accent too, so on this one it goes outside.
              item === page
                ? "border-accent bg-accent font-medium text-white focus-visible:outline-offset-2"
                : PLAIN
            }`}
          >
            {item + 1}
          </button>
        ),
      )}
      <button
        type="button"
        aria-label="Next page"
        disabled={page >= last}
        onClick={() => onChange(page + 1)}
        className={`${BUTTON} ${PLAIN} disabled:opacity-30 disabled:hover:bg-transparent`}
      >
        <ChevronIcon size={14} />
      </button>
    </nav>
  );
}
