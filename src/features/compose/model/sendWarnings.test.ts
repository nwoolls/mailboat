import { describe, expect, it } from "vitest";
import type { Address, ReplySource } from "../../../platform/tauri/bindings";
import { newDraft, replyDraft, switchedKind, type Draft } from "./draft";
import { fixLabel, sendWarnings, toSenderOnly, warningText } from "./sendWarnings";

const a = (email: string, name: string | null = null): Address => ({ name, email });
const maya = a("maya@z.example", "Maya Chen");

const source: ReplySource = {
  messageId: 10,
  accountId: 1,
  threadId: 5,
  from: maya,
  to: [a("jordan@z.example", "Jordan Park")],
  cc: [a("priya@z.example")],
  replyTo: [],
  subject: "Lease",
  date: 0,
  text: "I've attached the lease.",
  html: null,
  attachments: [],
  inlineImages: [],
  bccd: true,
  reaction: false,
};
const reply = (kind: "reply" | "replyAll" | "forward", over: Partial<ReplySource> = {}) =>
  replyDraft(kind, { ...source, ...over }, [], "alex@x.example", () => "today");
const kinds = (d: Draft) => sendWarnings(d).map((w) => w.kind);
const fresh = (over: Partial<Draft> = {}): Draft => ({
  ...newDraft([], 1, "alex@x.example"),
  subject: "Plan",
  html: "<p>Hello</p>",
  ...over,
});
const file = { filename: "plan.pdf", mimeType: "application/pdf", data: "AA==" };
const says = "<p>I’ve attached the plan.</p>";

describe("sendWarnings", () => {
  it("asks about nothing in an ordinary message", () => {
    expect(kinds(fresh())).toEqual([]);
  });

  it("asks about a new message with no subject, not a reply", () => {
    expect(kinds(fresh({ subject: "  " }))).toEqual(["subject"]);
    expect(kinds({ ...reply("reply"), subject: "" })).toEqual([]);
  });

  it("asks about a missing file, unless a file or a picture is in it", () => {
    expect(kinds(fresh({ html: says }))).toEqual(["attachment"]);
    expect(kinds(fresh({ html: says, attachments: [file] }))).toEqual([]);
    expect(kinds(fresh({ html: `${says}<p><img src="data:image/png;base64,AA=="></p>` }))).toEqual(
      [],
    );
  });

  it("doesn't read the quoted email or the signature", () => {
    expect(kinds({ ...reply("reply"), html: "<p>Thanks</p>" })).toEqual([]);
    expect(kinds(fresh({ signature: says }))).toEqual([]);
  });

  it("asks on Reply all when you were Bcc'd, not on Reply or Forward", () => {
    expect(kinds(reply("replyAll"))).toEqual(["bccd"]);
    expect(kinds(reply("reply"))).toEqual([]);
    expect(kinds(reply("forward"))).toEqual([]);
    expect(kinds(reply("replyAll", { bccd: false }))).toEqual([]);
  });

  it("doesn't ask when only the sender gets it", () => {
    expect(kinds(reply("replyAll", { to: [], cc: [] }))).toEqual([]);
    expect(kinds({ ...reply("replyAll"), cc: [] })).toEqual([]);
  });

  it("counts someone in Bcc, not a copy to yourself", () => {
    const all = { ...reply("replyAll"), cc: [] };
    expect(kinds({ ...all, bcc: [a("jordan@z.example")] })).toEqual(["bccd"]);
    expect(kinds({ ...all, bcc: [a("alex@x.example")] })).toEqual([]);
  });

  it("follows a reply switched to Reply all and back", () => {
    const all = switchedKind(reply("reply"), reply("replyAll"));
    expect(kinds(all)).toEqual(["bccd"]);
    expect(kinds(switchedKind(all, reply("reply")))).toEqual([]);
  });

  it("turns Reply all into a reply to who a reply goes to, keeping the text", () => {
    const all = {
      ...reply("replyAll", { replyTo: [a("desk@z.example")] }),
      bcc: [a("sam@z.example")],
      html: "<p>Written</p>",
    };
    const only = toSenderOnly(all);
    expect(only).toMatchObject({
      kind: "reply",
      to: [a("desk@z.example")],
      cc: [],
      bcc: [],
      html: "<p>Written</p>",
    });
    expect(kinds(only)).toEqual([]);
  });
});

describe("the line", () => {
  it("says no subject and no file in one sentence, and offers the first fix", () => {
    const both = sendWarnings(fresh({ subject: "", html: says }));
    expect(warningText(both)).toBe("No subject, and the attachment you mention isn’t here.");
    expect(fixLabel(both[0]!)).toBe("Add a subject");
  });

  it("says the others one after another", () => {
    const two = sendWarnings({ ...reply("replyAll"), html: says });
    expect(warningText(two)).toBe(
      "You were Bcc’d. Everyone here will see that you got this email. " +
        "You mention an attachment, but there isn’t one.",
    );
  });

  it("names the sender when there's a name to use", () => {
    const label = (sender: Address[]) => fixLabel({ kind: "bccd", sender });
    expect(label([maya])).toBe("Reply to Maya only");
    expect(label([a("maya@z.example")])).toBe("Reply to sender only");
    expect(label([a("maya@z.example", "Chen, Maya")])).toBe("Reply to sender only");
  });
});
