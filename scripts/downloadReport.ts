// The HTML page `bun run downloads report` writes and opens: one file with
// inline SVG charts, no scripts and nothing fetched, readable in light and
// dark. The numbers come from scripts/downloadStats.ts.
import {
  checkRates,
  type Kind,
  lastPerDay,
  PLATFORMS,
  type Point,
  recentAverage,
  series,
  type Snapshot,
  totals,
} from "./downloadStats";

const LABELS: Record<Kind, string> = {
  install: "Installer downloads",
  update: "Update downloads",
  check: "Update checks",
};
const COLORS: Record<Kind, string> = {
  install: "--series-1",
  update: "--series-2",
  check: "--series-1",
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

const W = 720;

function lineChart(points: Point[], kinds: Kind[], title: string): string {
  const H = 240;
  const pad = { l: 44, r: 28, t: 12, b: 28 };
  const t0 = Date.parse(points[0]!.at);
  const t1 = Date.parse(points.at(-1)!.at);
  const x = (iso: string) =>
    pad.l +
    (t1 === t0
      ? (W - pad.l - pad.r) / 2
      : ((Date.parse(iso) - t0) / (t1 - t0)) * (W - pad.l - pad.r));
  const ticks = niceTicks(Math.max(...points.flatMap((p) => kinds.map((k) => p[k]))));
  const top = ticks.at(-1)!;
  const y = (v: number) => H - pad.b - (v / top) * (H - pad.t - pad.b);
  // Labels keep as many decimals as the step has, so small rates don't all read 0.0.
  const step = ticks[1]! - ticks[0]!;
  const decimals = step < 1 ? Math.ceil(-Math.log10(step)) : 0;

  const grid = ticks
    .map(
      (v) =>
        `<line x1="${pad.l}" x2="${W - pad.r}" y1="${y(v)}" y2="${y(v)}" class="grid"/>` +
        `<text x="${pad.l - 8}" y="${y(v) + 4}" text-anchor="end" class="axis">${v.toFixed(decimals)}</text>`,
    )
    .join("");
  const every = Math.max(1, Math.ceil(points.length / 6));
  const xLabels = points
    .filter((_, i) => i % every === 0 || i === points.length - 1)
    .map(
      (p) =>
        `<text x="${x(p.at)}" y="${H - 8}" text-anchor="middle" class="axis">${shortDate(p.at)}</text>`,
    )
    .join("");
  const lines = kinds
    .map((k) => {
      const d = points
        .map((p, i) => `${i ? "L" : "M"}${x(p.at).toFixed(1)},${y(p[k]).toFixed(1)}`)
        .join("");
      const dots = points
        .map(
          (p) =>
            `<g class="pt"><circle cx="${x(p.at)}" cy="${y(p[k])}" r="4" fill="var(${COLORS[k]})" class="dot"/>` +
            `<circle cx="${x(p.at)}" cy="${y(p[k])}" r="12" class="hit"><title>${shortDate(p.at)}: ${fmt(p[k])} ${LABELS[k].toLowerCase()} a day</title></circle></g>`,
        )
        .join("");
      return `<path d="${d}" fill="none" stroke="var(${COLORS[k]})" stroke-width="2" stroke-linejoin="round"${k === "update" ? ' stroke-dasharray="6 4"' : ""}/>${dots}`;
    })
    .join("");
  const legend =
    kinds.length > 1
      ? `<div class="legend">${kinds.map((k) => `<span><svg class="key" viewBox="0 0 16 10"><line x1="0" x2="16" y1="5" y2="5" stroke="var(${COLORS[k]})" stroke-width="2"${k === "update" ? ' stroke-dasharray="6 4"' : ""}/></svg>${LABELS[k]}</span>`).join("")}</div>`
      : "";
  return `<figure><figcaption>${esc(title)}</figcaption>${legend}<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(title)}">${grid}${xLabels}${lines}</svg></figure>`;
}

function releaseBars(rows: ReturnType<typeof totals>["releases"], betas: boolean): string {
  const kinds: Kind[] = ["install", "update"];
  const shown = rows.filter((r) => (betas || !r.prerelease) && (r.install || r.update));
  if (!shown.length) return "";
  const rowH = 34;
  const pad = { l: betas ? 124 : 80, r: 48, t: 4, b: 4 };
  const H = pad.t + pad.b + shown.length * rowH;
  const max = Math.max(...shown.flatMap((r) => kinds.map((k) => r[k])), 1);
  const w = (v: number) => (v / max) * (W - pad.l - pad.r);
  const bars = shown
    .map((r, i) => {
      const y0 = pad.t + i * rowH;
      const label = `<text x="${pad.l - 10}" y="${y0 + rowH / 2 + 4}" text-anchor="end" class="axis${r.prerelease ? " pre" : ""}">${esc(r.tag)}</text>`;
      const pair = kinds
        .map((k, j) => {
          const by = y0 + 5 + j * 12;
          const bw = Math.max(w(r[k]), r[k] ? 2 : 0);
          return (
            `<g class="pt"><rect x="${pad.l}" y="${by}" width="${bw}" height="10" rx="2" fill="var(${COLORS[k]})" class="dot"/>` +
            `<text x="${pad.l + bw + 6}" y="${by + 9}" class="value">${fmt(r[k])}</text>` +
            `<rect x="${pad.l}" y="${by - 1}" width="${W - pad.l - pad.r}" height="12" class="hit"><title>${esc(r.tag)}: ${fmt(r[k])} ${LABELS[k].toLowerCase()}</title></rect></g>`
          );
        })
        .join("");
      return label + pair;
    })
    .join("");
  const legend = `<div class="legend">${kinds.map((k) => `<span><i style="background:var(${COLORS[k]})"></i>${LABELS[k]}</span>`).join("")}</div>`;
  return `<figure><figcaption>Downloads by release${betas ? " (betas in gray)" : ""}</figcaption>${legend}<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Downloads by release">${bars}</svg></figure>`;
}

function tile(label: string, value: string, note: string): string {
  return `<div class="tile"><div class="label">${esc(label)}</div><div class="big">${esc(value)}</div><div class="note">${esc(note)}</div></div>`;
}

/**
 * The parts of the report that test versions' downloads change, with or
 * without them. Update checks count both channels either way: beta testers'
 * copies are in use too.
 */
function body(snapshots: Snapshot[], betas: boolean): string {
  const latest = snapshots.at(-1)!;
  const { releases, platforms, all } = totals(latest, betas);
  const daily = series(lastPerDay(snapshots), betas);
  const rates = checkRates(latest);
  const recent = recentAverage(daily, "check");
  const sinceRelease = rates.reduce((s, r) => s + r.perDay, 0);
  const scope = betas ? "All time, betas included" : "All time, stable releases";

  const active =
    recent !== null
      ? tile(
          "Copies in use (estimate)",
          fmt(recent),
          "Update checks a day, over the last 7 days of snapshots",
        )
      : rates.length
        ? tile(
            "Copies in use (estimate)",
            fmt(sinceRelease),
            `Update checks a day since ${rates.map((r) => `${r.tag} (${r.channel})`).join(" and ")} went up`,
          )
        : tile("Copies in use (estimate)", "–", "Not enough data yet");
  const tiles =
    `<div class="tiles">${active}` +
    tile("Installer downloads", fmt(all.install), scope) +
    tile("Update downloads", fmt(all.update), scope) +
    `</div>`;

  const history =
    daily.length >= 2
      ? lineChart(daily, ["check"], "Update checks a day (about the copies in use each day)") +
        lineChart(daily, ["install", "update"], "Downloads a day")
      : `<p class="empty">The charts over time need snapshots from at least three different days (${snapshots.length} snapshot${snapshots.length === 1 ? "" : "s"} so far, the first on ${date(snapshots[0]!.at)}). The daily job adds one each day.</p>`;

  const platformRows = PLATFORMS.map((p) => {
    const c = platforms.get(p)!;
    return `<tr><td>${p}</td><td>${fmt(c.install)}</td><td>${fmt(c.update)}</td></tr>`;
  }).join("");
  const releaseRows = releases
    .map(
      (r) =>
        `<tr${r.prerelease ? ' class="pre"' : ""}><td>${esc(r.tag)}</td><td>${date(r.publishedAt)}</td><td>${fmt(r.install)}</td><td>${fmt(r.update)}</td><td>${r.prerelease ? "–" : fmt(r.check)}</td></tr>`,
    )
    .join("");
  const rateRows = rates
    .map(
      (r) =>
        `<tr><td>${r.channel}</td><td>${esc(r.tag)}</td><td>${date(r.since)}</td><td>${fmt(r.perDay)}</td></tr>`,
    )
    .join("");
  const dailyRows = daily
    .toReversed()
    .map(
      (p) =>
        `<tr><td>${date(p.at)}</td><td>${fmt(p.check)}</td><td>${fmt(p.install)}</td><td>${fmt(p.update)}</td></tr>`,
    )
    .join("");

  return `<div class="${betas ? "with-betas" : "stable-only"}">
${tiles}
${history}
${releaseBars(releases, betas)}
<h2>By platform</h2>
<div class="scroll"><table><tr><th>Platform</th><th>Installer downloads</th><th>Update downloads</th></tr>${platformRows}</table></div>
<h2>Update checks since each channel's current release</h2>
<div class="scroll"><table><tr><th>Channel</th><th>Release</th><th>Since</th><th>Checks a day</th></tr>${rateRows}</table></div>
<h2>By release</h2>
<div class="scroll"><table><tr><th>Release</th><th>Published</th><th>Installer downloads</th><th>Update downloads</th><th>Update checks</th></tr>${releaseRows}</table></div>
${daily.length ? `<h2>By day (a day per snapshot)</h2><div class="scroll"><table><tr><th>Day</th><th>Update checks</th><th>Installer downloads</th><th>Update downloads</th></tr>${dailyRows}</table></div>` : ""}
</div>`;
}

/**
 * The whole report for these snapshots (oldest first), as one HTML page. A
 * checkbox shows test versions' downloads; the page holds both versions and
 * switches with CSS, so it runs no scripts.
 */
export function renderReport(snapshots: Snapshot[], repo: string, now = new Date()): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Download stats</title>
<style>
:root{color-scheme:light;--surface:#fff;--text:#191919;--muted:#666;--line:#e6e6e6;--series-1:#257de0;--series-2:#f47230}
@media (prefers-color-scheme:dark){:root{color-scheme:dark;--surface:#191919;--text:#efefef;--muted:#9c9c9c;--line:#2e2e2e;--series-1:#338ced;--series-2:#e76624}}
body{margin:0;background:var(--surface);color:var(--text);font:14px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}
main{max-width:760px;margin:0 auto;padding:32px 16px 64px}
h1{font-size:20px;margin:0 0 4px}h2{font-size:15px;margin:36px 0 8px}
.sub,.note,.empty,.axis,.legend,footer{color:var(--muted)}.sub{margin:0 0 12px}
.tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:12px}
.tile{border:1px solid var(--line);border-radius:8px;padding:12px 14px}.label{font-size:13px}.big{font-size:28px;font-weight:600;font-variant-numeric:tabular-nums}.note{font-size:12px}
figure{margin:28px 0 0}figcaption{font-weight:600;margin-bottom:4px}svg{width:100%;height:auto;display:block}
.grid{stroke:var(--line);stroke-width:1}.axis{font-size:11px;fill:var(--muted)}.axis.pre{opacity:.75}.value{font-size:11px;fill:var(--text)}
.hit{fill:transparent}.pt:hover .dot{stroke:var(--text);stroke-width:1.5}
.legend{display:flex;gap:16px;font-size:12px;margin-bottom:6px}.legend .key{display:inline-block;width:16px;height:10px;margin-right:6px;vertical-align:-1px}.legend i{display:inline-block;width:10px;height:10px;border-radius:2px;margin-right:6px;vertical-align:-1px}
table{border-collapse:collapse;width:100%;font-variant-numeric:tabular-nums}th,td{text-align:right;padding:4px 8px;border-bottom:1px solid var(--line)}th:first-child,td:first-child{text-align:left}th{font-weight:600}
tr.pre td{color:var(--muted)}.scroll{overflow-x:auto}
.toggle{display:inline-flex;align-items:center;gap:8px;margin:0 0 20px;cursor:pointer;user-select:none}
.with-betas{display:none}body:has(#betas:checked) .with-betas{display:block}body:has(#betas:checked) .stable-only{display:none}
footer{font-size:12px;margin-top:40px}footer li{margin-bottom:4px}
</style></head>
<body><main>
<h1>Download stats</h1>
<p class="sub">${esc(repo)} · ${snapshots.length} snapshot${snapshots.length === 1 ? "" : "s"} since ${date(snapshots[0]!.at)} · made ${now.toLocaleString("en-US")}</p>
<label class="toggle"><input type="checkbox" id="betas"> Show beta downloads</label>
${body(snapshots, false)}
${body(snapshots, true)}
<footer><ul>
<li>Copies in use: each running copy checks for updates shortly after it starts and then about once a day, so a copy restarted during the day counts more than once, and a copy with automatic checks turned off doesn't count. The Beta channel's checks count whether betas are shown or not.</li>
<li>Update downloads are the Mac app's update file and the versioned Windows installers; someone can also pick a versioned Windows installer from the release page, which counts there too.</li>
<li>When a new beta goes out, the Beta channel's <code>latest.json</code> is replaced, and the checks the old one got since the last snapshot are lost, so that day reads low.</li>
<li>Any download counts: tests by hand, bots and the release workflow itself, which is why each beta shows a few. A beta's own <code>latest.json</code> is left out, because only the workflow reads it.</li>
</ul></footer>
</main></body></html>
`;
}
