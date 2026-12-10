/**
 * The search form under the search box (Gmail's search options), and the
 * search text it stands for. Each way round: the form writes the text as
 * it's filled in, and opening it with text in the box fills the fields it
 * can read, the rest going to "Has the words" as typed.
 *
 * `account:` is the app's own term (Gmail has none, since each of its
 * searches covers one account): Rust takes it out before asking Gmail
 * (`db::local_search::split_accounts`). Written more than once it means any
 * of them; `-account:` leaves one out.
 */

export type SizeUnit = "M" | "K" | "";

export type SearchForm = {
  from: string;
  to: string;
  subject: string;
  words: string;
  without: string;
  sizeComparison: "larger" | "smaller";
  size: string;
  sizeUnit: SizeUnit;
  /** Days either side of `date`, as text ("" for any time). */
  within: string;
  /** `YYYY-MM-DD`. */
  date: string;
  /** A view or label as written in the search (`in:inbox`), "" for All Mail. */
  searchIn: string;
  attachment: boolean;
  /** The accounts it searches, or null for those picked in the sidebar. */
  accounts: number[] | null;
};

export type FormAccount = { id: number; email: string };

/** "Date within" choices, in days, with Gmail's names for them. */
export const WITHIN: { days: number; name: string }[] = [
  { days: 1, name: "1 day" },
  { days: 3, name: "3 days" },
  { days: 7, name: "1 week" },
  { days: 14, name: "2 weeks" },
  { days: 30, name: "1 month" },
  { days: 60, name: "2 months" },
  { days: 180, name: "6 months" },
  { days: 365, name: "1 year" },
];

/** "Search in" views, as the search writes them, with other ways to write them. */
export const SEARCH_IN: { term: string; name: string; also?: string[] }[] = [
  { term: "in:inbox", name: "Inbox", also: ["label:inbox"] },
  { term: "is:starred", name: "Starred", also: ["in:starred", "label:starred"] },
  { term: "is:important", name: "Important", also: ["in:important", "label:important"] },
  { term: "in:sent", name: "Sent", also: ["label:sent"] },
  { term: "in:drafts", name: "Drafts", also: ["in:draft", "is:draft", "label:drafts"] },
  { term: "is:unread", name: "Unread" },
  { term: "is:read", name: "Read" },
  { term: "in:spam", name: "Spam", also: ["label:spam"] },
  { term: "in:trash", name: "Trash", also: ["label:trash"] },
  { term: "in:anywhere", name: "All Mail, Spam and Trash" },
];

export function emptyForm(date = today()): SearchForm {
  return {
    from: "",
    to: "",
    subject: "",
    words: "",
    without: "",
    sizeComparison: "larger",
    size: "",
    sizeUnit: "M",
    within: "",
    date,
    searchIn: "",
    attachment: false,
    accounts: null,
  };
}

/** A label's name as `label:` writes it (as `db::local_search::label_key`). */
export function labelTerm(name: string): string {
  return `label:${name.toLowerCase().replace(/[\s/]/g, "-")}`;
}

/**
 * The search the form stands for. `scope` is the accounts the sidebar
 * picks: accounts are written only when they differ from it.
 */
export function formToText(form: SearchForm, accounts: FormAccount[], scope: number[]): string {
  const parts: string[] = [];
  if (form.accounts && !sameSet(form.accounts, scope)) {
    for (const a of accounts) if (form.accounts.includes(a.id)) parts.push(`account:${a.email}`);
  }
  const from = form.from.trim();
  const to = form.to.trim();
  const subject = form.subject.trim();
  const words = form.words.trim();
  const without = form.without.trim();
  const size = form.size.trim();
  if (from) parts.push(`from:${grouped(from)}`);
  if (to) parts.push(`to:${grouped(to)}`);
  if (subject) parts.push(`subject:${grouped(subject)}`);
  if (words) parts.push(words);
  if (without) parts.push(/\s/.test(without) ? `-{${without}}` : `-${without}`);
  if (size) parts.push(`${form.sizeComparison}:${size}${form.sizeUnit}`);
  const days = Number(form.within);
  const day = parseDay(form.date);
  if (days > 0 && day) {
    parts.push(`after:${slashed(addDays(day, -days))}`);
    parts.push(`before:${slashed(addDays(day, days + 1))}`);
  }
  if (form.searchIn) parts.push(form.searchIn);
  if (form.attachment) parts.push("has:attachment");
  return parts.join(" ");
}

/**
 * The form for a search: each term the form has a field for goes there
 * (the first of each kind), the rest stays in "Has the words" as typed.
 * `labels` are the user labels' names, for "Search in".
 */
export function textToForm(
  text: string,
  accounts: FormAccount[],
  labels: string[],
  date = today(),
): SearchForm {
  const form = emptyForm(date);
  const words: string[] = [];
  const wanted: string[] = [];
  const unwanted: string[] = [];
  let after: Date | null = null;
  let before: Date | null = null;
  const dateWords: string[] = [];
  const labelTerms = new Set(labels.map(labelTerm));

  for (const word of tokens(text)) {
    const negated = word.startsWith("-") && word.length > 1;
    const bare = negated ? word.slice(1) : word;
    const colon = bare.indexOf(":");
    const key = colon > 0 ? bare.slice(0, colon).toLowerCase() : "";
    const raw = colon > 0 ? bare.slice(colon + 1) : "";
    const val = unwrap(raw);

    if (key === "account" && val) {
      (negated ? unwanted : wanted).push(val.toLowerCase());
      continue;
    }
    if (negated) {
      if (!key && !form.without) {
        form.without = bare.startsWith("{") && bare.endsWith("}") ? bare.slice(1, -1).trim() : bare;
        continue;
      }
      words.push(word);
      continue;
    }
    if ((key === "from" || key === "to" || key === "subject") && val && !form[key]) {
      form[key] = val;
      continue;
    }
    if ((key === "larger" || key === "smaller" || key === "size") && !form.size) {
      const m = /^(\d+(?:\.\d+)?)([km])?b?$/i.exec(raw);
      if (m) {
        form.sizeComparison = key === "smaller" ? "smaller" : "larger";
        form.size = m[1] ?? "";
        form.sizeUnit = ((m[2] ?? "").toUpperCase() as SizeUnit) || "";
        continue;
      }
    }
    if (key === "has" && raw.toLowerCase() === "attachment" && !form.attachment) {
      form.attachment = true;
      continue;
    }
    if ((key === "after" || key === "before") && !(key === "after" ? after : before)) {
      const day = parseDay(raw);
      if (day) {
        if (key === "after") after = day;
        else before = day;
        dateWords.push(word);
        continue;
      }
    }
    if ((key === "in" || key === "is" || key === "label") && !form.searchIn) {
      const term = `${key}:${raw.toLowerCase()}`;
      const view = SEARCH_IN.find((v) => v.term === term || v.also?.includes(term));
      const label = key === "label" ? labelTerm(val) : "";
      if (view || labelTerms.has(label)) {
        form.searchIn = view?.term ?? label;
        continue;
      }
    }
    words.push(word);
  }

  // A date range the form can show: a day and as many days either side.
  if (after && before) {
    const span = Math.round((before.getTime() - after.getTime()) / DAY);
    const days = (span - 1) / 2;
    if (WITHIN.some((w) => w.days === days)) {
      form.within = String(days);
      form.date = isoDay(addDays(after, days));
    } else words.push(...dateWords);
  } else words.push(...dateWords);

  if (wanted.length > 0 || unwanted.length > 0) {
    form.accounts = accounts
      .filter((a) => {
        const email = a.email.toLowerCase();
        const kept = wanted.length === 0 || wanted.some((p) => email.includes(p));
        return kept && !unwanted.some((p) => email.includes(p));
      })
      .map((a) => a.id);
  }
  form.words = words.join(" ");
  return form;
}

/** Whether a search names its own accounts (`account:`), so the sidebar's don't apply. */
export function hasAccountTerm(text: string): boolean {
  return tokens(text).some((w) => /^-?account:./i.test(w));
}

/**
 * Splits on spaces outside quotes and groups (`(…)`, `{…}`), so
 * `subject:(board deck)` and `-{a b}` stay one word each.
 */
export function tokens(text: string): string[] {
  const out: string[] = [];
  let current = "";
  let depth = 0;
  let quoted = false;
  for (const c of text) {
    if (c === '"') quoted = !quoted;
    else if (!quoted && (c === "(" || c === "{")) depth++;
    else if (!quoted && (c === ")" || c === "}")) depth = Math.max(0, depth - 1);
    if (/\s/.test(c) && !quoted && depth === 0) {
      if (current) out.push(current);
      current = "";
    } else current += c;
  }
  if (current) out.push(current);
  return out;
}

/** A value without the quotes or brackets around it. */
function unwrap(value: string): string {
  const v = value.trim();
  if (v.length >= 2 && ((v[0] === '"' && v.endsWith('"')) || (v[0] === "(" && v.endsWith(")"))))
    return v.slice(1, -1).trim();
  return v;
}

/** A value with spaces in Gmail's brackets, so it stays one term. */
function grouped(v: string): string {
  return /\s/.test(v) ? `(${v})` : v;
}

const pad = (n: number) => String(n).padStart(2, "0");

function sameSet(a: number[], b: number[]): boolean {
  return a.length === b.length && a.every((x) => b.includes(x));
}

const DAY = 24 * 60 * 60 * 1000;

/** A day from `YYYY-MM-DD` or Gmail's `YYYY/M/D`, at noon UTC so adding days never skips one. */
function parseDay(text: string): Date | null {
  const m = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/.exec(text.trim());
  if (!m) return null;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12));
  return Number.isNaN(d.getTime()) || d.getUTCDate() !== Number(m[3]) ? null : d;
}

function addDays(d: Date, days: number): Date {
  return new Date(d.getTime() + days * DAY);
}

function slashed(d: Date): string {
  return `${d.getUTCFullYear()}/${d.getUTCMonth() + 1}/${d.getUTCDate()}`;
}

function isoDay(d: Date): string {
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

function today(): string {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
