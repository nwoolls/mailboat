import { useEffect, useMemo, useRef, useState } from "react";
import type { Notices } from "../../../platform/tauri/bindings";
import { APP_NAME } from "../../../shared/lib/brand";
import { useThirdPartyNotices } from "../../../shared/lib/queries";
import { ClearIcon, SearchIcon } from "../../../shared/ui/icons";
import {
  counts,
  kindName,
  kindShort,
  licenseTexts,
  plural,
  searchPackages,
  searchTexts,
  sharing,
} from "../model/licenses";
import { Segmented } from "./controls";

const BUTTON =
  "h-7 rounded-md px-3 bg-selection hover:bg-selection-strong disabled:opacity-50 text-[12px]";

type View = "packages" | "texts";
const VIEWS = [
  { value: "packages", label: "Packages" },
  { value: "texts", label: "License texts" },
] as const;

/**
 * Settings → General → Open-source licenses: the license of every
 * open-source package built into the app, from the notices file release
 * builds bundle. A list to search on the left, the chosen package's license
 * on the right. A build without the file (`bun tauri dev`) says so.
 */
export function LicensesDialog({ onClose }: { onClose: () => void }) {
  const notices = useThirdPartyNotices();
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = ref.current;
    el?.showModal();
    return () => el?.close();
  }, []);

  const data = notices.data;
  return (
    <dialog
      ref={ref}
      aria-labelledby="licenses-title"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      className="dialog m-auto flex h-[min(40rem,calc(100vh-4rem))] w-[min(56rem,calc(100vw-4rem))] flex-col overflow-hidden rounded-xl p-0 text-[13px] text-content"
    >
      <header className="flex items-start gap-4 px-5 pt-4 pb-3">
        <div className="min-w-0 flex-1">
          <h2 id="licenses-title" className="text-sm font-semibold">
            Open-source licenses
          </h2>
          {data && (
            <p className="mt-0.5 text-[12px] text-content/50">
              {APP_NAME} is built with{" "}
              {plural(data.packages.length, "open-source package", "open-source packages")}. Each
              comes with the license shown here.
            </p>
          )}
        </div>
        <button
          type="button"
          aria-label="Close"
          onClick={onClose}
          className="flex size-6 shrink-0 items-center justify-center rounded-md text-content/50 hover:bg-selection hover:text-content"
        >
          <ClearIcon size={14} />
        </button>
      </header>
      {notices.error ? (
        <p className="selectable px-5 pb-5 text-[12px] text-danger">
          Couldn’t read the license list: {notices.error.message}
        </p>
      ) : data === undefined ? (
        <p className="px-5 pb-5 text-[12px] text-content/50">Loading…</p>
      ) : data === null ? (
        <div className="flex flex-1 items-center justify-center p-8 text-center">
          <div className="max-w-[40ch]">
            <p className="mb-1.5 font-semibold">The license list isn’t in this build</p>
            <p className="mb-4 text-[12px] text-content/55">
              {APP_NAME}’s release builds include it. A development build leaves it out.
            </p>
            <button type="button" className={BUTTON} onClick={onClose}>
              Close
            </button>
          </div>
        </div>
      ) : (
        <LicensesBrowser notices={data} />
      )}
    </dialog>
  );
}

/** What the right side shows: nothing chosen yet, a package (and which of its texts), or a text. */
type Chosen = { view: "packages"; index: number; tab: number } | { view: "texts"; index: number };

function LicensesBrowser({ notices }: { notices: Notices }) {
  const [view, setView] = useState<View>("packages");
  const [query, setQuery] = useState("");
  const [chosen, setChosen] = useState<Chosen | null>(null);
  const texts = useMemo(() => licenseTexts(notices), [notices]);
  const packages = useMemo(() => searchPackages(notices, query), [notices, query]);
  const found = useMemo(() => searchTexts(notices, texts, query), [notices, texts, query]);
  const shown = view === "packages" ? packages.length : found.length;

  const listRef = useRef<HTMLDivElement>(null);
  const showPackage = (index: number) => {
    // Out of the current search: clear it, so the list shows what was chosen.
    if (!searchPackages(notices, query).includes(index)) setQuery("");
    setView("packages");
    setChosen({ view: "packages", index, tab: 0 });
    // It may be far down the list: bring it into view once the list shows it.
    requestAnimationFrame(() =>
      listRef.current
        ?.querySelector<HTMLElement>("[aria-pressed='true']")
        ?.scrollIntoView({ block: "nearest" }),
    );
  };

  return (
    <>
      <div className="flex flex-wrap items-center gap-2 border-b border-content/10 px-5 pb-3">
        <label className="relative min-w-0 flex-[1_1_14rem]">
          <SearchIcon
            size={14}
            className="pointer-events-none absolute top-1/2 left-2 -translate-y-1/2 text-content/45"
          />
          <input
            type="search"
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search packages and licenses"
            aria-label="Search packages and licenses"
            autoComplete="off"
            spellCheck={false}
            className="h-7 w-full rounded-md border border-content/10 bg-background-base pr-2 pl-7 text-[12px] outline-none placeholder:text-content/40 focus:border-accent"
          />
        </label>
        <Segmented
          label="Show"
          value={view}
          options={VIEWS}
          onChange={(next) => {
            setView(next);
            setChosen(null);
          }}
        />
        <span className="ml-auto text-[11.5px] text-content/45 tabular-nums" aria-live="polite">
          {view === "packages"
            ? plural(shown, "package", "packages")
            : plural(shown, "license text", "license texts")}
        </span>
      </div>
      <div className="flex min-h-0 flex-1 flex-col sm:flex-row">
        <div
          ref={listRef}
          role="list"
          aria-label={view === "packages" ? "Packages" : "License texts"}
          className="max-h-[40%] shrink-0 overflow-y-auto border-b border-content/10 p-1.5 sm:max-h-none sm:w-68 sm:border-r sm:border-b-0"
        >
          {shown === 0 && (
            <p className="px-3 py-6 text-center text-[12px] text-content/45">
              Nothing matches “{query.trim()}”.
            </p>
          )}
          {view === "packages"
            ? packages.map((i) => {
                const p = notices.packages[i]!;
                return (
                  <ListItem
                    key={i}
                    pressed={chosen?.view === "packages" && chosen.index === i}
                    onClick={() => setChosen({ view: "packages", index: i, tab: 0 })}
                    title={p.name}
                    aside={p.version}
                    line={`${kindShort(p.kind)} · ${p.license}`}
                  />
                );
              })
            : found.map((t) => (
                <ListItem
                  key={t.index}
                  pressed={chosen?.view === "texts" && chosen.index === t.index}
                  onClick={() => setChosen({ view: "texts", index: t.index })}
                  title={t.name}
                  aside={String(t.packages.length)}
                  line={
                    t.packages
                      .slice(0, 4)
                      .map((i) => notices.packages[i]!.name)
                      .join(", ") + (t.packages.length > 4 ? "…" : "")
                  }
                />
              ))}
        </div>
        {/* Keyed, so each choice starts at the top. */}
        <div
          key={chosen ? `${chosen.view}:${chosen.index}` : "intro"}
          className="min-h-0 min-w-0 flex-1 overflow-y-auto px-6 pt-4 pb-6"
        >
          {chosen === null ? (
            <Intro notices={notices} />
          ) : chosen.view === "packages" ? (
            <PackageDetail
              notices={notices}
              texts={texts}
              index={chosen.index}
              tab={chosen.tab}
              onTab={(tab) => setChosen({ ...chosen, tab })}
              onPackage={showPackage}
            />
          ) : (
            <TextDetail
              notices={notices}
              texts={texts}
              index={chosen.index}
              onPackage={showPackage}
            />
          )}
        </div>
      </div>
    </>
  );
}

function ListItem({
  pressed,
  onClick,
  title,
  aside,
  line,
}: {
  pressed: boolean;
  onClick: () => void;
  title: string;
  aside: string;
  line: string;
}) {
  return (
    <div role="listitem">
      <button
        type="button"
        aria-pressed={pressed}
        onClick={onClick}
        className={`block w-full rounded-md px-2 py-1.5 text-left transition-colors duration-[120ms] ${
          pressed ? "bg-selection-strong" : "hover:bg-selection"
        }`}
      >
        <span className="flex items-baseline gap-2">
          <span className="min-w-0 flex-1 truncate font-medium">{title}</span>
          <span className="shrink-0 text-[11px] text-content/45 tabular-nums">{aside}</span>
        </span>
        <span className="block truncate text-[11px] text-content/45">{line}</span>
      </button>
    </div>
  );
}

function Intro({ notices }: { notices: Notices }) {
  const c = counts(notices);
  return (
    <div>
      <h3 className="text-[15px] font-semibold">About these licenses</h3>
      <div className="my-3.5 flex flex-wrap gap-2">
        <Stat value={c.rust} label="Rust crates" />
        <Stat value={c.javascript} label="JavaScript packages" />
        <Stat value={c.texts} label="distinct license texts" />
      </div>
      <p className="selectable mb-2.5 max-w-[60ch] text-content/75">{notices.intro}</p>
      <p className="text-content/45">Choose a package to read its license.</p>
    </div>
  );
}

function Stat({ value, label }: { value: number; label: string }) {
  return (
    <div className="min-w-[7.5rem] rounded-lg border border-content/10 px-3 py-2">
      <div className="text-base font-semibold tabular-nums">{value}</div>
      <div className="text-[11.5px] text-content/45">{label}</div>
    </div>
  );
}

function LicenseText({ text }: { text: string }) {
  return (
    <pre className="selectable rounded-lg border border-content/5 bg-content/[0.03] px-4 py-3.5 font-mono text-[11.5px] leading-relaxed break-words whitespace-pre-wrap text-content/75">
      {text}
    </pre>
  );
}

function PackageButtons({
  notices,
  indexes,
  onPackage,
  versions = false,
}: {
  notices: Notices;
  indexes: number[];
  onPackage: (index: number) => void;
  versions?: boolean;
}) {
  return (
    <div className="mt-1.5 flex flex-wrap gap-1">
      {indexes.map((i) => {
        const p = notices.packages[i]!;
        return (
          <button
            key={i}
            type="button"
            onClick={() => onPackage(i)}
            className="rounded-[5px] border border-content/10 px-1.5 py-px text-[11.5px] text-content/75 hover:bg-selection hover:text-content"
          >
            {versions ? `${p.name} ${p.version}` : p.name}
          </button>
        );
      })}
    </div>
  );
}

function PackageDetail({
  notices,
  texts,
  index,
  tab,
  onTab,
  onPackage,
}: {
  notices: Notices;
  texts: ReturnType<typeof licenseTexts>;
  index: number;
  tab: number;
  onTab: (tab: number) => void;
  onPackage: (index: number) => void;
}) {
  const p = notices.packages[index]!;
  const current = p.texts[Math.min(tab, p.texts.length - 1)]!;
  const others = sharing(texts, current, index);
  return (
    <div>
      <h3 className="flex flex-wrap items-baseline gap-2 text-[15px] font-semibold">
        <span className="selectable">{p.name}</span>
        <span className="text-[12px] font-normal text-content/45">{p.version}</span>
      </h3>
      <dl className="selectable mt-3 mb-4 grid grid-cols-[max-content_1fr] gap-x-3.5 gap-y-1 text-[12px]">
        <dt className="text-content/45">Kind</dt>
        <dd className="min-w-0">{kindName(p.kind)}</dd>
        <dt className="text-content/45">License</dt>
        <dd className="min-w-0 break-words">{p.license}</dd>
        {p.repository && (
          <>
            <dt className="text-content/45">Source</dt>
            <dd className="min-w-0 break-all">{p.repository}</dd>
          </>
        )}
        {p.note && (
          <>
            <dt className="text-content/45">Note</dt>
            <dd className="min-w-0 break-words">{p.note}</dd>
          </>
        )}
      </dl>
      {p.texts.length > 1 && (
        <div className="mb-2.5">
          <Segmented
            label="License text"
            value={String(Math.min(tab, p.texts.length - 1))}
            options={p.texts.map((t, i) => ({ value: String(i), label: texts[t]!.name }))}
            onChange={(next) => onTab(Number(next))}
          />
        </div>
      )}
      <LicenseText text={notices.texts[current]!} />
      {others.length > 0 && (
        <div className="mt-3.5 text-[12px] text-content/45">
          Same text: {plural(others.length, "other package", "other packages")}
          <PackageButtons notices={notices} indexes={others} onPackage={onPackage} />
        </div>
      )}
    </div>
  );
}

function TextDetail({
  notices,
  texts,
  index,
  onPackage,
}: {
  notices: Notices;
  texts: ReturnType<typeof licenseTexts>;
  index: number;
  onPackage: (index: number) => void;
}) {
  const t = texts[index]!;
  return (
    <div>
      <h3 className="text-[15px] font-semibold">{t.name}</h3>
      <div className="mt-2 mb-3.5 text-[12px] text-content/45">
        Comes with {plural(t.packages.length, "package", "packages")}
        <PackageButtons notices={notices} indexes={t.packages} onPackage={onPackage} versions />
      </div>
      <LicenseText text={notices.texts[index]!} />
    </div>
  );
}
