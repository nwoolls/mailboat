import { describe, expect, it } from "vitest";
import {
  emptyForm,
  formToText,
  hasAccountTerm,
  pickedAccounts,
  type SearchForm,
  textToForm,
  tokens,
} from "./builder";

const accounts = [
  { id: 1, email: "alex@rivera.example" },
  { id: 2, email: "alex@northwind.example" },
  { id: 3, email: "alex@runclub.example" },
];
const all = [1, 2, 3];
const labels = ["Travel", "Clients/Fernhill"];
const DAY = "2026-12-10";

const form = (over: Partial<SearchForm>): SearchForm => ({ ...emptyForm(DAY), ...over });
const read = (text: string) => textToForm(text, labels, DAY);
const chips = (text: string, scope = all) => pickedAccounts(read(text), accounts, scope);

describe("formToText", () => {
  it("writes the fields as Gmail's search options do", () => {
    expect(
      formToText(
        form({
          from: "maya",
          to: "Priya Raman",
          subject: "board deck",
          words: "invoice OR receipt",
          without: "draft",
          size: "5",
          searchIn: "in:inbox",
          attachment: true,
        }),
        accounts,
        all,
      ),
    ).toBe(
      "from:maya to:(Priya Raman) subject:(board deck) invoice OR receipt -draft larger:5M in:inbox has:attachment",
    );
    expect(
      formToText(
        form({ without: "a b", size: "200", sizeUnit: "K", sizeComparison: "smaller" }),
        accounts,
        all,
      ),
    ).toBe("-{a b} smaller:200K");
    expect(formToText(emptyForm(DAY), accounts, all)).toBe("");
  });

  it("writes a date within as the days around it", () => {
    expect(formToText(form({ within: "7" }), accounts, all)).toBe(
      "after:2026/12/3 before:2026/12/18",
    );
    // Nothing without a choice.
    expect(formToText(form({ date: "2026-12-10" }), accounts, all)).toBe("");
  });

  it("writes accounts only when they differ from the sidebar's", () => {
    expect(formToText(form({ accounts: [2] }), accounts, all)).toBe(
      "account:alex@northwind.example",
    );
    expect(formToText(form({ accounts: [1, 2, 3] }), accounts, all)).toBe("");
    // The sidebar on one account, all three picked: all three are written.
    expect(formToText(form({ accounts: [1, 2, 3] }), accounts, [1])).toBe(
      "account:alex@rivera.example account:alex@northwind.example account:alex@runclub.example",
    );
    expect(formToText(form({ accounts: [1] }), accounts, [1])).toBe("");
  });
});

describe("textToForm", () => {
  it("fills the fields it can read and keeps the rest as typed", () => {
    const f = read('from:maya label:travel is:unread "board deck" -draft');
    expect(f.from).toBe("maya");
    expect(f.searchIn).toBe("label:travel");
    expect(f.without).toBe("draft");
    expect(f.words).toBe('is:unread "board deck"');
  });

  it("keeps a second term of a kind, and negated terms, in the words", () => {
    const f = read("from:maya from:sam -from:jordan in:inbox in:sent -a -b");
    expect(f.from).toBe("maya");
    expect(f.searchIn).toBe("in:inbox");
    expect(f.without).toBe("a");
    expect(f.words).toBe("from:sam -from:jordan in:sent -b");
  });

  it("reads a label only when there is one by that name", () => {
    expect(read("label:clients-fernhill").searchIn).toBe("label:clients-fernhill");
    expect(read('label:"Clients/Fernhill"').searchIn).toBe("label:clients-fernhill");
    expect(read("label:nowhere").words).toBe("label:nowhere");
    expect(read("in:starred").searchIn).toBe("is:starred");
  });

  it("reads sizes and dates the form can show", () => {
    const f = read("larger:10mb has:attachment after:2026/12/3 before:2026/12/18");
    expect([f.sizeComparison, f.size, f.sizeUnit]).toEqual(["larger", "10", "M"]);
    // `size:` would be written back as `larger:`: it stays as typed.
    expect(read("size:10mb").words).toBe("size:10mb");
    expect(f.attachment).toBe(true);
    expect([f.within, f.date]).toEqual(["7", "2026-12-10"]);
    // A range the form has no choice for stays as typed.
    expect(read("after:2026/12/1 before:2026/12/3").words).toBe("after:2026/12/1 before:2026/12/3");
    expect(read("after:2026/12/1").words).toBe("after:2026/12/1");
  });

  it("reads accounts, by any piece of the address, with - leaving one out", () => {
    expect(chips("account:northwind")).toEqual([2]);
    expect(chips("account:rivera account:runclub")).toEqual([1, 3]);
    expect(chips("-account:runclub")).toEqual([1, 2]);
    // None named: the sidebar's.
    expect(chips("invoice", [2])).toEqual([2]);
    // A whole address is that account only.
    const more = [...accounts, { id: 4, email: "malex@rivera.example" }];
    expect(pickedAccounts(read("account:alex@rivera.example"), more, all)).toEqual([1]);
    expect(pickedAccounts(read("account:rivera"), more, all)).toEqual([1, 4]);
  });

  it("keeps typed account terms as typed until a chip changes", () => {
    // Matching nobody, or the sidebar's own account: still written back.
    for (const text of ["account:nowhere.example invoice", "account:rivera invoice"]) {
      const f = read(text);
      expect(formToText({ ...f, attachment: true }, accounts, [1])).toBe(
        `${text.split(" ")[0]} invoice has:attachment`,
      );
    }
    // A chip replaces them with whole addresses.
    const f = read("account:rivera invoice");
    expect(formToText({ ...f, accounts: [2] }, accounts, all)).toBe(
      "account:alex@northwind.example invoice",
    );
  });

  it("leaves both sides of an OR in the words, in place", () => {
    const f = read("invoice OR subject:receipt");
    expect(f.subject).toBe("");
    expect(formToText({ ...f, attachment: true }, accounts, all)).toBe(
      "invoice OR subject:receipt has:attachment",
    );
    // An account term next to an OR is Gmail's words, as in Rust.
    expect(read("invoice OR account:northwind").accountText).toBe("");
    expect(read("account:northwind invoice OR receipt").accountText).toBe("account:northwind");
  });

  it("keeps a quote or group still being typed at the end", () => {
    const f = read('in:trash "draft');
    expect(f.searchIn).toBe("in:trash");
    expect(f.words).toBe('"draft');
    expect(formToText({ ...f, attachment: true }, accounts, all)).toBe(
      'in:trash has:attachment "draft',
    );
    const g = read('subject:"board deck');
    expect(g.subject).toBe("");
    expect(formToText({ ...g, attachment: true }, accounts, all)).toBe(
      'has:attachment subject:"board deck',
    );
    expect(formToText(read("from:maya (a b"), accounts, all)).toBe("from:maya (a b");
  });

  it("keeps a phrase's quotes", () => {
    const f = read('subject:"board deck"');
    expect(f.subject).toBe('"board deck"');
    expect(formToText(f, accounts, all)).toBe('subject:"board deck"');
    expect(formToText(read("subject:(board deck)"), accounts, all)).toBe("subject:(board deck)");
  });

  it("gives back the text the form wrote", () => {
    const filled = form({
      from: "Maya Chen",
      to: "priya",
      subject: "board deck",
      words: "invoice OR receipt",
      without: "a b",
      size: "5",
      sizeUnit: "K",
      sizeComparison: "smaller",
      within: "30",
      searchIn: "label:travel",
      attachment: true,
      accounts: [1, 3],
    });
    const text = formToText(filled, accounts, all);
    expect(read(text)).toEqual({
      ...filled,
      accounts: null,
      accountText: "account:alex@rivera.example account:alex@runclub.example",
    });
    expect(pickedAccounts(read(text), accounts, all)).toEqual([1, 3]);
    expect(formToText(read(text), accounts, all)).toBe(text);
  });
});

describe("tokens", () => {
  it("keeps quotes and groups together", () => {
    expect(tokens('subject:(board deck) -{a b} "x y" z')).toEqual([
      "subject:(board deck)",
      "-{a b}",
      '"x y"',
      "z",
    ]);
  });
});

describe("hasAccountTerm", () => {
  it("finds account: and -account:", () => {
    expect(hasAccountTerm("invoice account:work")).toBe(true);
    expect(hasAccountTerm("-Account:home")).toBe(true);
    expect(hasAccountTerm("account: invoice")).toBe(false);
    expect(hasAccountTerm('"account:work"')).toBe(false);
    // As Rust reads it: not a group, empty quotes or one side of an OR…
    expect(hasAccountTerm("account:(work) x")).toBe(false);
    expect(hasAccountTerm('account:"" x')).toBe(false);
    expect(hasAccountTerm("(invoice OR account:work receipt)")).toBe(false);
    expect(hasAccountTerm("invoice OR account:work")).toBe(false);
    // Words split on the same spaces as Rust's.
    expect(hasAccountTerm("invoice\u0085account:work")).toBe(true);
    expect(hasAccountTerm("invoice\ufeffaccount:work")).toBe(true);
    // …and still there while a quote is being typed.
    expect(hasAccountTerm('account:work invoice "draft')).toBe(true);
  });
});
