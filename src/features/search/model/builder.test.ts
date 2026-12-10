import { describe, expect, it } from "vitest";
import {
  emptyForm,
  formToText,
  hasAccountTerm,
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
const read = (text: string) => textToForm(text, accounts, labels, DAY);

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
    const f = read("size:10mb has:attachment after:2026/12/3 before:2026/12/18");
    expect([f.sizeComparison, f.size, f.sizeUnit]).toEqual(["larger", "10", "M"]);
    expect(f.attachment).toBe(true);
    expect([f.within, f.date]).toEqual(["7", "2026-12-10"]);
    // A range the form has no choice for stays as typed.
    expect(read("after:2026/12/1 before:2026/12/3").words).toBe("after:2026/12/1 before:2026/12/3");
    expect(read("after:2026/12/1").words).toBe("after:2026/12/1");
  });

  it("reads accounts, by any piece of the address, with - leaving one out", () => {
    expect(read("account:northwind").accounts).toEqual([2]);
    expect(read("account:rivera account:runclub").accounts).toEqual([1, 3]);
    expect(read("-account:runclub").accounts).toEqual([1, 2]);
    expect(read("invoice").accounts).toBeNull();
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
    expect(read(text)).toEqual(filled);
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
  });
});
