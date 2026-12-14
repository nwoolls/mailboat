/**
 * The search form under the search box (Gmail's search options), and the
 * search text it stands for. Each way round: the form writes the text as
 * it's filled in, and opening it with text in the box fills the fields it
 * can read, the rest going to "Has the words" as typed.
 *
 * `account:` is the app's own term (Gmail has none, since each of its
 * searches covers one account): Rust takes it out before asking Gmail
 * (`db::local_search::split_accounts`), and `accountTerms` reads it by the
 * same rules. Written more than once it means any of them; `-account:`
 * leaves one out.
 *
 * Text the form has no field for keeps its meaning: a term next to an
 * `OR` stays in "Has the words" with it, and quotes stay as typed.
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
  /**
   * The accounts picked with the chips, or null until one is: the
   * search's own `account:` terms (`accountText`) apply, or else the
   * sidebar's accounts.
   */
  accounts: number[] | null;
  /** The `account:` terms as typed, written back as they are until a chip changes. */
  accountText: string;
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
    accountText: "",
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
  // A chip writes the account's whole address, which means that account
  // only (`accountMatches`).
  if (form.accounts) {
    if (!sameSet(form.accounts, scope))
      for (const a of accounts) if (form.accounts.includes(a.id)) parts.push(`account:${a.email}`);
  } else if (form.accountText) parts.push(form.accountText);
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
  // A quote or group still being typed runs to the end of the search, so
  // it goes last, where it can't take in the terms after it.
  if (words && unfinished(words)) {
    parts.splice(parts.indexOf(words), 1);
    parts.push(words);
  }
  return parts.join(" ");
}

/**
 * The form for a search: each term the form has a field for goes there
 * (the first of each kind), the rest stays in "Has the words" as typed.
 * `labels` are the user labels' names, for "Search in".
 */
export function textToForm(text: string, labels: string[], date = today()): SearchForm {
  const form = emptyForm(date);
  const words: string[] = [];
  let after: Date | null = null;
  let before: Date | null = null;
  const dateWords: string[] = [];
  const labelTerms = new Set(labels.map(labelTerm));
  const all = tokens(text);
  const accountWords = new Set(accountTermIndexes(all));

  for (const [i, word] of all.entries()) {
    if (accountWords.has(i)) {
      form.accountText = form.accountText ? `${form.accountText} ${word}` : word;
      continue;
    }
    // One side of an `OR` (or the `OR` itself), or a quote or group still
    // being typed: only "Has the words" can hold it without changing what
    // the search means.
    if (
      isOperator(all[i]) ||
      isOperator(all[i - 1]) ||
      isOperator(all[i + 1]) ||
      unfinished(word)
    ) {
      words.push(word);
      continue;
    }
    const negated = word.startsWith("-") && word.length > 1;
    const bare = negated ? word.slice(1) : word;
    const colon = bare.indexOf(":");
    const key = colon > 0 ? bare.slice(0, colon).toLowerCase() : "";
    const raw = colon > 0 ? bare.slice(colon + 1) : "";
    const val = unwrap(raw);

    if (negated) {
      if (!key && !form.without) {
        form.without = bare.startsWith("{") && bare.endsWith("}") ? bare.slice(1, -1).trim() : bare;
        continue;
      }
      words.push(word);
      continue;
    }
    if ((key === "from" || key === "to" || key === "subject") && val && !form[key]) {
      // A phrase keeps its quotes: `subject:"board deck"` is those words
      // side by side, `subject:(board deck)` both anywhere.
      form[key] = raw.startsWith('"') ? raw : val;
      continue;
    }
    // `size:` is Gmail's "larger than" too, but written back as `larger:`
    // it would look changed; it stays in "Has the words".
    if ((key === "larger" || key === "smaller") && !form.size) {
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

  form.words = words.join(" ");
  return form;
}

/**
 * The accounts the chips show: those picked with them, else those the
 * search's `account:` terms take in, else the sidebar's.
 */
export function pickedAccounts(
  form: SearchForm,
  accounts: FormAccount[],
  scope: number[],
): number[] {
  if (form.accounts) return form.accounts;
  if (!form.accountText) return scope;
  const terms = accountTerms(form.accountText);
  const all = accounts.map((a) => a.email.toLowerCase());
  return accounts
    .filter((a) => {
      const email = a.email.toLowerCase();
      const wanted = terms.filter((t) => !t.negated);
      const kept = wanted.length === 0 || wanted.some((t) => accountMatches(email, t.piece, all));
      return kept && !terms.some((t) => t.negated && accountMatches(email, t.piece, all));
    })
    .map((a) => a.id);
}

/**
 * Whether an account's address answers to an `account:` piece: it holds
 * it, except that a whole account's address means that account only (as
 * `account_matches` in `db::local_search`). `all` is every account's
 * address, in lower case.
 */
export function accountMatches(email: string, piece: string, all: string[]): boolean {
  return email === piece || (email.includes(piece) && !all.includes(piece));
}

/** The search's `account:` terms, by `split_accounts`'s rules. */
export function accountTerms(text: string): { negated: boolean; piece: string }[] {
  const all = tokens(text);
  return accountTermIndexes(all).map((i) => {
    const word = all[i] ?? "";
    const negated = word.startsWith("-");
    return { negated, piece: accountValue(word) ?? "" };
  });
}

/** Whether a search names its own accounts (`account:`), so the sidebar's don't apply. */
export function hasAccountTerm(text: string): boolean {
  return accountTerms(text).length > 0;
}

/**
 * Which words are `account:` terms Rust takes out
 * (`db::local_search::split_accounts`): at the top level, with a value
 * that isn't a group or empty, and not next to an `OR`.
 */
function accountTermIndexes(words: string[]): number[] {
  return words.flatMap((w, i) =>
    accountValue(w) && !isOperator(words[i - 1]) && !isOperator(words[i + 1]) ? [i] : [],
  );
}

/** An `account:` word's piece, in lower case, as Rust's `unquote` reads it. */
function accountValue(word: string): string | null {
  const m = /^-?account:(.*)$/is.exec(word);
  if (!m) return null;
  let v = m[1] ?? "";
  if (v.startsWith('"')) {
    if (v.length < 2 || !v.endsWith('"')) return null;
    v = v.slice(1, -1);
  }
  if (/["(){}]/.test(v)) return null;
  v = v.replace(SPACE_AT_ENDS, "").toLowerCase();
  return v || null;
}

/**
 * A space between words, the same set as Rust's (`is_space` in
 * `db::local_search`): JavaScript's `\s` plus U+0085, which Rust counts.
 */
const SPACE = /[\s\u0085]/;
const SPACE_AT_ENDS = /^[\s\u0085]+|[\s\u0085]+$/g;

/** Whether text ends inside a quote or group, as one still being typed does. */
function unfinished(text: string): boolean {
  let quoted = false;
  let depth = 0;
  for (const c of text) {
    if (c === '"') quoted = !quoted;
    else if (!quoted && (c === "(" || c === "{")) depth++;
    else if (!quoted && (c === ")" || c === "}")) depth = Math.max(0, depth - 1);
  }
  return quoted || depth > 0;
}

function isOperator(word: string | undefined): boolean {
  return word === "OR" || word === "AND";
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
    if (SPACE.test(c) && !quoted && depth === 0) {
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

/** A value with spaces in Gmail's brackets, so it stays one term (a phrase in quotes as it is). */
function grouped(v: string): string {
  if (v.length >= 2 && v.startsWith('"') && v.endsWith('"')) return v;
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
