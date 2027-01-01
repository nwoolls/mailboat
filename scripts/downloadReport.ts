// The HTML page `bun run downloads report` writes and opens: one file with
// inline SVG charts, no scripts and nothing fetched, readable in light and
// dark. The numbers come from scripts/downloadStats.ts.
//
// Each kind of count keeps one color everywhere on the page (installs blue,
// updates orange, update checks aqua), and updates are also drawn dashed or
// lighter, so the two never depend on color alone. A split by system or
// processor adds charts per group; it never recolors the kinds.
import {
  checkRates,
  type Counts,
  groupsFor,
  type Kind,
  type LeftOut,
  type Packages,
  type Point,
  recentAverage,
  series,
  type Snapshot,
  type Split,
  SPLITS,
  totals,
  wholeDays,
  withoutBots,
} from "./downloadStats";

const LABELS: Record<Kind, string> = {
  install: "Installer downloads",
  update: "Update downloads",
  check: "Update checks",
};
const COLOR: Record<Kind, string> = {
  install: "var(--install)",
  update: "var(--update)",
  check: "var(--check)",
};
/** Updates are dashed in lines, as a second cue beside the color. */
const DASH: Record<Kind, string> = { install: "", update: ' stroke-dasharray="6 4"', check: "" };

const SPLIT_NAMES: Record<Exclude<Split, "none">, string> = {
  os: "system",
  arch: "processor",
  both: "system and processor",
};

const esc = (s: string) =>
  s.replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!,
  );
/** A count as a whole number; a rate per day keeps one decimal below 10. */
const fmt = (n: number) =>
  Number.isInteger(n) || n >= 10 ? Math.round(n).toLocaleString("en-US") : n.toFixed(1);
const date = (iso: string) =>
  new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
const shortDate = (iso: string) =>
  new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric" });
const n1 = (v: number) => v.toFixed(1);

/** A round step for about `count` gridlines up to `max`. */
export function niceTicks(max: number, count = 4): number[] {
  if (max <= 0) return [0, 1];
  const raw = max / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((m) => m * mag).find((s) => s >= raw)!;
  const ticks: number[] = [];
  for (let v = 0; v < max + step; v += step) ticks.push(Number(v.toFixed(10)));
  return ticks;
}

/** A tick's label: as many decimals as the step has, and thousands as "k". */
function tickLabel(v: number, step: number): string {
  if (v >= 1000 && step >= 100) return `${Number((v / 1000).toFixed(1))}k`;
  return v.toFixed(step < 1 ? Math.ceil(-Math.log10(step)) : 0);
}

/** A key per kind: a line (dashed for updates) for line charts, a swatch for bars. */
function legend(kinds: Kind[], shape: "line" | "bar" = "line"): string {
  const key = (k: Kind) =>
    shape === "line"
      ? `<line x1="1" x2="17" y1="5" y2="5" stroke="${COLOR[k]}" stroke-width="2.5" stroke-linecap="round"${DASH[k]}/>`
      : `<rect x="4" y="0" width="10" height="10" rx="2" fill="${COLOR[k]}"/>`;
  return `<div class="legend">${kinds
    .map(
      (k) =>
        `<span><svg class="key" viewBox="0 0 18 10" aria-hidden="true">${key(k)}</svg>${LABELS[k]}</span>`,
    )
    .join("")}</div>`;
}

type LineOpts = { width: number; height: number; top?: number; xLabels?: number };

/**
 * Lines over time, one per kind, on one scale (`top` shares it between small
 * multiples). Each line has a faint area under it, a dot and its value at
 * its end, and a tooltip on every day.
 */
function lineSvg(
  points: Point[],
  values: { kind: Kind; at: (p: Point) => number }[],
  o: LineOpts,
  label: string,
): string {
  const W = o.width;
  const H = o.height;
  const pad = { l: 40, r: 44, t: 14, b: 26 };
  const t0 = Date.parse(points[0]!.at);
  const t1 = Date.parse(points.at(-1)!.at);
  const x = (iso: string) =>
    pad.l +
    (t1 === t0
      ? (W - pad.l - pad.r) / 2
      : ((Date.parse(iso) - t0) / (t1 - t0)) * (W - pad.l - pad.r));
  const ticks = niceTicks(o.top ?? Math.max(...points.flatMap((p) => values.map((v) => v.at(p)))));
  const top = ticks.at(-1)!;
  const step = ticks[1]! - ticks[0]!;
  const y = (v: number) => H - pad.b - (v / top) * (H - pad.t - pad.b);
  const base = y(0);

  const grid = ticks
    .map(
      (v) =>
        `<line x1="${pad.l}" x2="${W - pad.r}" y1="${n1(y(v))}" y2="${n1(y(v))}" class="${v ? "grid" : "base"}"/>` +
        `<text x="${pad.l - 8}" y="${n1(y(v) + 4)}" text-anchor="end" class="axis">${tickLabel(v, step)}</text>`,
    )
    .join("");
  // Counted back from the last day, so the newest day always has its date.
  const every = Math.max(1, Math.ceil(points.length / (o.xLabels ?? 6)));
  const xLabels = points
    .filter((_, i) => (points.length - 1 - i) % every === 0)
    .map(
      (p) =>
        `<text x="${n1(x(p.at))}" y="${H - 6}" text-anchor="middle" class="axis">${shortDate(p.at)}</text>`,
    )
    .join("");

  // A faint area under the line only when it is alone: two overlapping areas muddy each other.
  const alone = values.length === 1;
  const marks = values
    .map(({ kind, at }) => {
      const xy = points.map((p) => [x(p.at), y(at(p))] as const);
      const line = xy.map(([px, py], i) => `${i ? "L" : "M"}${n1(px)},${n1(py)}`).join("");
      const area = `${line}L${n1(xy.at(-1)![0])},${n1(base)}L${n1(xy[0]![0])},${n1(base)}Z`;
      const [lx, ly] = xy.at(-1)!;
      const hits = points
        .map(
          (p, i) =>
            `<g class="pt"><circle cx="${n1(xy[i]![0])}" cy="${n1(xy[i]![1])}" r="4" fill="${COLOR[kind]}" class="dot"/>` +
            `<circle cx="${n1(xy[i]![0])}" cy="${n1(xy[i]![1])}" r="11" class="hit"><title>${shortDate(p.at)}: ${fmt(at(p))} ${LABELS[kind].toLowerCase()} a day</title></circle></g>`,
        )
        .join("");
      return (
        (alone ? `<path d="${area}" fill="${COLOR[kind]}" class="area"/>` : "") +
        `<path d="${line}" fill="none" stroke="${COLOR[kind]}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"${DASH[kind]}/>` +
        `<circle cx="${n1(lx)}" cy="${n1(ly)}" r="4" fill="${COLOR[kind]}" class="end"/>` +
        hits
      );
    })
    .join("");
  const ends = endLabels(
    values.map(({ at }) => ({ y: y(at(points.at(-1)!)), text: fmt(at(points.at(-1)!)) })),
    pad.t,
    base,
  )
    .map((e) => `<text x="${n1(W - pad.r + 8)}" y="${n1(e.y + 4)}" class="value">${e.text}</text>`)
    .join("");
  return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(label)}">${grid}${xLabels}${marks}${ends}</svg>`;
}

/**
 * The values at the lines' ends, moved apart where they would overlap: the
 * same value once, and the rest at least a line of text apart, within the plot.
 */
export function endLabels(
  ends: { y: number; text: string }[],
  top: number,
  bottom: number,
  gap = 13,
): { y: number; text: string }[] {
  const sorted = ends
    .filter((e, i) => ends.findIndex((o) => o.text === e.text && Math.abs(o.y - e.y) < 1) === i)
    .toSorted((a, b) => a.y - b.y)
    .map((e) => Object.assign({}, e));
  for (let i = 1; i < sorted.length; i++)
    sorted[i]!.y = Math.max(sorted[i]!.y, sorted[i - 1]!.y + gap);
  // Pushed past the bottom: shift the stack back up.
  const over = (sorted.at(-1)?.y ?? 0) - bottom;
  if (over > 0) for (const e of sorted) e.y -= over;
  for (let i = 0; i < sorted.length; i++) sorted[i]!.y = Math.max(sorted[i]!.y, top + i * gap);
  return sorted;
}

function figure(title: string, note: string, inner: string): string {
  return `<figure><figcaption><span class="title">${esc(title)}</span>${note ? `<span class="fnote">${esc(note)}</span>` : ""}</figcaption>${inner}</figure>`;
}

/** A bar from `x` to the right, square at the baseline and rounded at its end. */
function bar(x: number, y: number, w: number, h: number, fill: string, cls: string): string {
  if (w <= 0) return "";
  const r = Math.min(3, w, h / 2);
  return `<path d="M${n1(x)},${n1(y)}H${n1(x + w - r)}Q${n1(x + w)},${n1(y)} ${n1(x + w)},${n1(y + r)}V${n1(y + h - r)}Q${n1(x + w)},${n1(y + h)} ${n1(x + w - r)},${n1(y + h)}H${n1(x)}Z" fill="${fill}" class="${cls}"/>`;
}

/**
 * A pair of bars per row (installs, then updates), on one scale; rows with a
 * muted label (`dim`) are test versions.
 */
function pairBars(rows: { label: string; dim?: boolean; counts: Counts }[], label: string): string {
  const kinds: Kind[] = ["install", "update"];
  const W = 720;
  const rowH = 30;
  const barH = 9;
  const longest = Math.max(...rows.map((r) => r.label.length));
  const pad = { l: Math.max(64, 14 + longest * 6.6), r: 52, t: 2, b: 2 };
  const H = pad.t + pad.b + rows.length * rowH;
  const max = Math.max(...rows.flatMap((r) => kinds.map((k) => r.counts[k])), 1);
  const w = (v: number) => (v / max) * (W - pad.l - pad.r);
  const marks = rows
    .map((r, i) => {
      const y0 = pad.t + i * rowH;
      const name = `<text x="${n1(pad.l - 12)}" y="${n1(y0 + rowH / 2 + 4)}" text-anchor="end" class="axis${r.dim ? " pre" : ""}">${esc(r.label)}</text>`;
      const pair = kinds
        .map((k, j) => {
          const by = y0 + (rowH - 2 * barH - 2) / 2 + j * (barH + 2);
          const v = r.counts[k];
          const bw = v ? Math.max(w(v), 2) : 0;
          return (
            `<g class="pt">${bar(pad.l, by, bw, barH, COLOR[k], "bar")}` +
            `<text x="${n1(pad.l + bw + 6)}" y="${n1(by + barH - 1)}" class="value small">${fmt(v)}</text>` +
            `<rect x="${pad.l}" y="${n1(by - 1)}" width="${W - pad.l - pad.r}" height="${barH + 2}" class="hit"><title>${esc(r.label)}: ${fmt(v)} ${LABELS[k].toLowerCase()}</title></rect></g>`
          );
        })
        .join("");
      return name + pair;
    })
    .join("");
  const axis = `<line x1="${n1(pad.l)}" x2="${n1(pad.l)}" y1="0" y2="${H}" class="base"/>`;
  return `${legend(kinds, "bar")}<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(label)}">${axis}${marks}</svg>`;
}

/** A small line of a kind's last 30 days, for a tile, spaced by time like the charts. */
export function spark(points: Point[], kind: Kind): string {
  if (!points.length) return "";
  const end = Date.parse(points.at(-1)!.at);
  const span = 30 * 24 * 60 * 60 * 1000;
  const recent = points.filter((p) => end - Date.parse(p.at) < span);
  if (recent.length < 2) return "";
  const W = 120;
  const H = 30;
  const start = Date.parse(recent[0]!.at);
  const max = Math.max(...recent.map((p) => p[kind]), 1e-9);
  const xy = recent.map(
    (p) =>
      [
        ((Date.parse(p.at) - start) / (end - start)) * (W - 4) + 2,
        H - 3 - (p[kind] / max) * (H - 6),
      ] as const,
  );
  const line = xy.map(([px, py], i) => `${i ? "L" : "M"}${n1(px)},${n1(py)}`).join("");
  const area = `${line}L${n1(xy.at(-1)![0])},${H}L${n1(xy[0]![0])},${H}Z`;
  const dash = kind === "update" ? ' stroke-dasharray="4 3"' : "";
  return `<svg class="spark" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true"><path d="${area}" fill="${COLOR[kind]}" class="area"/><path d="${line}" fill="none" stroke="${COLOR[kind]}" stroke-width="1.5" stroke-linejoin="round" vector-effect="non-scaling-stroke"${dash}/></svg>`;
}

function tile(kind: Kind, label: string, value: string, note: string, sparkline: string): string {
  return `<div class="tile" style="--k:${COLOR[kind]}"><div class="label"><i></i>${esc(label)}</div><div class="big">${esc(value)}</div>${sparkline}<div class="note">${esc(note)}</div></div>`;
}

function table(head: string[], rows: string[]): string {
  return `<div class="scroll"><table><thead><tr>${head.map((h) => `<th>${h}</th>`).join("")}</tr></thead><tbody>${rows.join("")}</tbody></table></div>`;
}

/**
 * The parts of the report that test versions' downloads and the split
 * change, for one choice of each. Update checks count both channels either
 * way: beta testers' copies are in use too.
 */
function body(snapshots: Snapshot[], betas: boolean, split: Split): string {
  const latest = snapshots.at(-1)!;
  const { releases, groups, all } = totals(latest, betas, split);
  const daily = wholeDays(series(snapshots, betas, split));
  const rates = checkRates(latest);
  const recent = recentAverage(daily, "check");
  const sinceRelease = rates.reduce((s, r) => s + r.perDay, 0);
  const scope = betas ? "All time, betas included" : "All time, stable releases";

  const active =
    recent !== null
      ? tile(
          "check",
          "Copies in use (estimate)",
          fmt(recent),
          "Update checks a day, last 7 days",
          spark(daily, "check"),
        )
      : rates.length
        ? tile(
            "check",
            "Copies in use (estimate)",
            fmt(sinceRelease),
            `Update checks a day since ${rates.map((r) => `${r.tag} (${r.channel})`).join(" and ")} went up`,
            "",
          )
        : tile("check", "Copies in use (estimate)", "–", "Not enough data yet", "");
  const tiles =
    `<div class="tiles">${active}` +
    tile("install", "Installer downloads", fmt(all.install), scope, spark(daily, "install")) +
    tile("update", "Update downloads", fmt(all.update), scope, spark(daily, "update")) +
    `</div>`;

  const splitName = split === "none" ? "" : SPLIT_NAMES[split];
  const shown = [...groups.keys()];
  const kinds: Kind[] = ["install", "update"];
  // A panel for every group with downloads now or on any day of the history,
  // so a group whose files are gone today still shows the days it had.
  const panelGroups = groupsFor(split).filter(
    (g) => groups.has(g) || daily.some((p) => kinds.some((k) => of(p, g, k) > 0)),
  );

  let history: string;
  if (daily.length < 2) {
    history = `<p class="empty">The charts over time need snapshots covering at least two whole days (${snapshots.length} snapshot${snapshots.length === 1 ? "" : "s"} so far, the first on ${date(snapshots[0]!.at)}). The daily job adds one each day.</p>`;
  } else {
    const checks = figure(
      "Update checks a day (about the copies in use each day)",
      split === "none" ? "" : `Not split by ${splitName}: every copy reads the same update file.`,
      lineSvg(
        daily,
        [{ kind: "check", at: (p) => p.check }],
        { width: 720, height: 220 },
        "Update checks a day",
      ),
    );
    let downloads: string;
    if (split === "none" || !panelGroups.length) {
      downloads = figure(
        "Downloads a day",
        "",
        legend(kinds) +
          lineSvg(
            daily,
            kinds.map((kind) => ({ kind, at: (p: Point) => p[kind] })),
            { width: 720, height: 220 },
            "Downloads a day",
          ),
      );
    } else {
      const top = Math.max(
        ...daily.flatMap((p) => panelGroups.flatMap((g) => kinds.map((k) => of(p, g, k)))),
      );
      const panels = panelGroups
        .map(
          (g) =>
            `<div class="panel"><div class="ptitle">${esc(g)}</div>${lineSvg(
              daily,
              kinds.map((kind) => ({ kind, at: (p: Point) => of(p, g, kind) })),
              { width: 360, height: 170, top, xLabels: 3 },
              `${g}: downloads a day`,
            )}</div>`,
        )
        .join("");
      downloads = figure(
        `Downloads a day, by ${splitName}`,
        "Same scale in every panel.",
        `${legend(kinds)}<div class="panels">${panels}</div>`,
      );
    }
    history = checks + downloads;
  }

  const byGroup =
    split !== "none" && shown.length
      ? figure(
          `Downloads by ${splitName}`,
          `${scope}.${split === "os" ? "" : " Mac downloads since 0.5.0 are universal, for either kind of Mac."}`,
          pairBars(
            shown.map((g) => ({ label: g, counts: groups.get(g)! })),
            `Downloads by ${splitName}`,
          ),
        )
      : "";

  const releaseRows = releases.filter((r) => (betas || !r.prerelease) && (r.install || r.update));
  const byRelease = releaseRows.length
    ? figure(
        "Downloads by release",
        betas ? "Betas in gray." : "",
        pairBars(
          releaseRows.map((r) => ({ label: r.tag, dim: r.prerelease, counts: r })),
          "Downloads by release",
        ),
      )
    : "";

  const groupHead =
    split === "os" ? "System" : split === "arch" ? "Processor" : "System · processor";
  const tables = [
    split !== "none" && shown.length
      ? `<h3>By ${splitName}</h3>` +
        table(
          [groupHead, "Installer downloads", "Update downloads"],
          shown.map((g) => {
            const c = groups.get(g)!;
            return `<tr><td>${esc(g)}</td><td>${fmt(c.install)}</td><td>${fmt(c.update)}</td></tr>`;
          }),
        )
      : "",
    `<h3>Update checks since each channel's current release</h3>` +
      table(
        ["Channel", "Release", "Since", "Checks a day"],
        rates.map(
          (r) =>
            `<tr><td>${r.channel}</td><td>${esc(r.tag)}</td><td>${date(r.since)}</td><td>${fmt(r.perDay)}</td></tr>`,
        ),
      ),
    `<h3>By release</h3>` +
      table(
        ["Release", "Published", "Installer downloads", "Update downloads", "Update checks"],
        releases.map(
          (r) =>
            `<tr${r.prerelease ? ' class="pre"' : ""}><td>${esc(r.tag)}</td><td>${date(r.publishedAt)}</td><td>${fmt(r.install)}</td><td>${fmt(r.update)}</td><td>${r.prerelease ? "–" : fmt(r.check)}</td></tr>`,
        ),
      ),
    daily.length
      ? `<h3>By day (whole days only)</h3>` +
        table(
          ["Day", "Update checks", "Installer downloads", "Update downloads"],
          daily
            .toReversed()
            .map(
              (p) =>
                `<tr><td>${date(p.at)}</td><td>${fmt(p.check)}</td><td>${fmt(p.install)}</td><td>${fmt(p.update)}</td></tr>`,
            ),
        )
      : "",
  ].join("");

  return `<div class="v ${variant(betas, split)}">
${tiles}
${history}
${byGroup}
${byRelease}
<details class="tables"><summary>The numbers as tables</summary>${tables}</details>
</div>`;
}

/** A group's per-day rate of a kind on one day. */
const of = (p: Point, g: string, k: Kind) => p.groups?.[g]?.[k] ?? 0;

const variant = (betas: boolean, split: Split) => `v-${betas ? "betas" : "stable"}-${split}`;

/** The CSS that shows the one variant the checkboxes pick. */
const on = (id: string, yes: boolean) => `:has(#${id}:${yes ? "checked" : "not(:checked)"})`;

function switches(): string {
  return [false, true]
    .flatMap((betas) =>
      SPLITS.map((split) => {
        const os = split === "os" || split === "both";
        const arch = split === "arch" || split === "both";
        return `body${on("betas", betas)}${on("by-os", os)}${on("by-arch", arch)} .${variant(betas, split)}{display:block}`;
      }),
    )
    .join("\n");
}

/** What the counts leave out, in a line under the title. */
const leftOutLine = (l: LeftOut) =>
  `Left out of the downloads, betas included: ${fmt(l.crawled)} by whatever copies every file of a release, and ${fmt(l.notUpdates)} of older versions or through winget.`;

/** What each package manager offers, next to the newest stable release. */
export function packagesLine(packages: Packages | undefined, latest: string | undefined): string {
  if (!packages) return "";
  const version = latest?.replace(/^v/, "");
  const state = (offers: string | undefined) =>
    !offers
      ? "couldn't be read"
      : offers === version || !version
        ? offers
        : `${offers}, behind ${version}`;
  const pull = packages.wingetPull;
  return (
    `Homebrew: ${esc(state(packages.homebrew))} · winget: ${esc(state(packages.winget))}` +
    (pull ? ` (<a href="${esc(pull.url)}">${esc(pull.title)}</a> is open)` : "")
  );
}

/**
 * The whole report for these snapshots (oldest first), as one HTML page.
 * Checkboxes show test versions' downloads and split downloads by system
 * and processor (all off at first); the page holds every combination and
 * switches with CSS, so it runs no scripts.
 */
export function renderReport(raw: Snapshot[], repo: string, now = new Date()): string {
  const { snapshots, leftOut } = withoutBots(raw);
  const newest = raw.at(-1)!;
  const variants = [false, true].flatMap((betas) =>
    SPLITS.map((split) => body(snapshots, betas, split)),
  );
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Download stats</title>
<style>
:root{color-scheme:light;--page:#f9f9f9;--surface:#fff;--text:#191919;--muted:#666;--line:#e7e7e7;--axis:#c2c2c2;--ring:rgba(11,11,11,.10);--install:#257de0;--update:#f47230;--check:#00b894}
@media (prefers-color-scheme:dark){:root{color-scheme:dark;--page:#0b0b0b;--surface:#191919;--text:#efefef;--muted:#9c9c9c;--line:#303030;--axis:#474747;--ring:rgba(255,255,255,.10);--install:#338ced;--update:#e76624;--check:#00a888}}
*{box-sizing:border-box}
body{margin:0;background:var(--page);color:var(--text);font:14px/1.5 system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;-webkit-font-smoothing:antialiased}
main{max-width:820px;margin:0 auto;padding:40px 20px 72px}
header{display:flex;flex-wrap:wrap;align-items:flex-end;justify-content:space-between;gap:12px 24px;margin-bottom:24px}
h1{font-size:22px;letter-spacing:-.01em;margin:0}h3{font-size:13px;margin:20px 0 6px}
.sub,.note,.empty,.legend,.fnote,footer,summary{color:var(--muted)}.sub{margin:2px 0 0;font-size:13px}.sub a{color:inherit}
.controls{display:flex;flex-wrap:wrap;gap:6px;align-items:center}.controls .lbl{font-size:12px;color:var(--muted);margin:0 2px 0 8px}
.chip{position:relative;display:inline-flex;align-items:center;gap:7px;padding:4px 12px 4px 10px;border-radius:999px;border:1px solid var(--ring);background:var(--surface);font-size:13px;cursor:pointer;user-select:none;transition:border-color .15s}
.chip input{position:absolute;opacity:0;pointer-events:none}.chip::before{content:"";width:12px;height:12px;border-radius:4px;border:1.5px solid var(--axis);transition:background .15s,border-color .15s}
.chip:has(input:checked){border-color:var(--text)}.chip:has(input:checked)::before{background:var(--text);border-color:var(--text);box-shadow:inset 0 0 0 2px var(--surface)}
.chip:has(input:focus-visible){outline:2px solid var(--install);outline-offset:2px}
.tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:12px}
.tile,figure{background:var(--surface);border:1px solid var(--ring);border-radius:12px}
.tile{padding:14px 16px 12px;display:flex;flex-direction:column}
.tile .label{font-size:13px;color:var(--muted);display:flex;align-items:center;gap:8px}.tile .label i{width:8px;height:8px;border-radius:50%;background:var(--k)}
.big{font-size:32px;font-weight:600;letter-spacing:-.02em;line-height:1.2;margin-top:4px}
.spark{width:100%;height:30px;margin:8px 0 4px}.note{font-size:12px;margin-top:auto}
figure{margin:16px 0 0;padding:16px 18px 12px}figcaption{display:flex;flex-wrap:wrap;align-items:baseline;gap:4px 12px;margin-bottom:8px}.title{font-weight:600}.fnote{font-size:12px}
svg{width:100%;height:auto;display:block;overflow:visible}
.grid{stroke:var(--line);stroke-width:1}.base{stroke:var(--axis);stroke-width:1}.axis{font-size:11px;fill:var(--muted);font-variant-numeric:tabular-nums}.axis.pre{opacity:.7}
.value{font-size:12px;font-weight:600;fill:var(--text);font-variant-numeric:tabular-nums}.value.small{font-size:11px;font-weight:500}
.area{opacity:.1}.end{stroke:var(--surface);stroke-width:2}
.hit{fill:transparent}.pt circle.dot{opacity:0;stroke:var(--surface);stroke-width:2;transition:opacity .1s}.pt:hover circle.dot{opacity:1}.pt:hover .bar{filter:brightness(1.12)}
.legend{display:flex;flex-wrap:wrap;gap:4px 18px;font-size:12px;margin-bottom:8px}.legend .key{display:inline-block;width:18px;height:10px;margin-right:6px;vertical-align:-1px}
.panels{display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:8px 20px}.ptitle{font-size:12px;font-weight:600;margin:6px 0 2px}
.empty{background:var(--surface);border:1px dashed var(--axis);border-radius:12px;padding:16px 18px;margin:16px 0 0}
details.tables{margin-top:16px}summary{cursor:pointer;font-size:13px;padding:6px 0}
table{border-collapse:collapse;width:100%;font-variant-numeric:tabular-nums;font-size:13px}th,td{text-align:right;padding:5px 10px;border-bottom:1px solid var(--line)}th:first-child,td:first-child{text-align:left;padding-left:0}th{font-weight:600;color:var(--muted);font-size:12px}
tr.pre td{color:var(--muted)}.scroll{overflow-x:auto}
.v{display:none}
${switches()}
footer{font-size:12px;margin-top:32px;border-top:1px solid var(--line);padding-top:16px}footer ul{margin:0;padding-left:18px}footer li{margin-bottom:6px}
@media (prefers-reduced-motion:reduce){*{transition:none!important}}
</style></head>
<body><main>
<header><div><h1>Download stats</h1>
<p class="sub">${esc(repo)} · ${snapshots.length} snapshot${snapshots.length === 1 ? "" : "s"} since ${date(snapshots[0]!.at)} · made ${now.toLocaleString("en-US")}</p>
<p class="sub">${leftOutLine(leftOut)}</p>${packagesLine(newest.packages, newest.latest) ? `\n<p class="sub">${packagesLine(newest.packages, newest.latest)}</p>` : ""}</div>
<div class="controls"><label class="chip"><input type="checkbox" id="betas">Betas</label><span class="lbl">Split by</span><label class="chip"><input type="checkbox" id="by-os">System</label><label class="chip"><input type="checkbox" id="by-arch">Processor</label></div></header>
${variants.join("\n")}
<footer><ul>
<li>Copies in use: each running copy checks for updates shortly after it starts and then about once a day, so a copy restarted during the day counts more than once, and a copy with automatic checks turned off doesn't count. The Beta channel's checks count whether betas are shown or not.</li>
<li>Update downloads are the Mac app's update file and the versioned Windows installers and Linux packages, counted only while the updater offers that version. Someone can also pick a versioned one from the release page, which counts there too. While winget offers the newest version, Windows updates to it can't be told from winget's downloads and are left out.</li>
<li>The Mac app has been universal since 0.5.0 (before that, Apple silicon only), so its downloads don't say which kind of Mac they went to. Update checks can't be split at all: every copy reads the same <code>latest.json</code>.</li>
<li>When a new beta goes out, the Beta channel's <code>latest.json</code> is replaced, and the checks the old one got since the last snapshot are lost, so that day reads low.</li>
<li>The rest can still include tests by hand and bots that download the website's installers, which look like people. Downloads from before the first snapshot can't be dated, so old ones may include some that weren't updates. The charts show whole days only; today's downloads are in the totals and join the charts with the next daily snapshot. A beta's own <code>latest.json</code> is left out, because only the workflow reads it.</li>
</ul></footer>
</main></body></html>
`;
}
