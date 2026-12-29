import { describe, expect, it } from "vitest";
import { hasWrittenImage, mentionsAttachment } from "./mentionsAttachment";

const p = (...lines: string[]) => lines.map((l) => `<p>${l}</p>`).join("");

describe("mentionsAttachment", () => {
  it.each([
    "I’ve attached the floor plan for the new studio.",
    "I have also attached last year's budget",
    "Hi Priya, I attached both versions.",
    "I'm attaching two photos of the window.",
    "Please find attached the signed lease.",
    "Please see the attached invoice.",
    "Could you review the attached before Friday?",
    "Have a look at the attached and tell me what you think.",
    "See attachment.",
    "The report is attached.",
    "Both files are attached to this email.",
    "Attached is the agenda for Monday.",
    "Attached: the agenda.",
    "Slides attached!",
    "Please find enclosed the form.",
    "Sorry, I forgot the attachment.",
    "Oops, I forgot to attach the file.",
    "I have attached the report you sent me.",
    "I've attached it to this email.",
    "I'm attaching the report you sent me.",
    "Thanks for your patience, please see the attached invoice.",
    "Thank you for waiting and please find attached the contract.",
  ])("says a file comes with it: %s", (line) => {
    expect(mentionsAttachment(p("Hi,", line, "Thanks"))).toBe(true);
  });

  it.each([
    "Thanks for the attachment.",
    "Thank you for sending the attached plan.",
    "I opened the file you attached, and it looks good.",
    "Did you see the attachment I sent last week?",
    "I couldn’t open the attachment.",
    "I can't see the attached photo.",
    "Your attachment didn't come through.",
    "Could you attach the invoice?",
    "Please attach a copy of your ID.",
    "The offer comes with no strings attached.",
    "I'm very attached to this chair.",
    "The label is attached to the back of the box.",
    "The kids were attached to him.",
    "The garage is attached to the house.",
    "If I attached it, would you have time to read it?",
    "I attached it to the wall.",
    "Please see the attached photo you sent me.",
    "See my previous attachment.",
    "See the previous attachment.",
    "Nothing is attached.",
    "Let's talk on Friday.",
    "",
  ])("doesn't: %s", (line) => {
    expect(mentionsAttachment(p("Hi,", line, "Thanks"))).toBe(false);
  });

  it("reads each line on its own", () => {
    expect(mentionsAttachment("<p>Hello<br>Slides attached<br>Alex</p>")).toBe(true);
    expect(mentionsAttachment(p("Please find", "the attachments menu"))).toBe(false);
  });

  it("leaves out a quoted email and a signature saved in the text", () => {
    const old = "I've attached the plan.";
    expect(mentionsAttachment(`${p("Thanks!")}<blockquote>${p(old)}</blockquote>`)).toBe(false);
    expect(mentionsAttachment(`${p("Thanks!")}<div class="gmail_quote">${old}</div>`)).toBe(false);
    expect(mentionsAttachment(p("Thanks!", "-- ", old))).toBe(false);
    expect(mentionsAttachment(p("Thanks!", "On Mon, Jan 4, 2027, Maya wrote:", old))).toBe(false);
    expect(mentionsAttachment(p("See below", "---------- Forwarded message ---------", old))).toBe(
      false,
    );
  });
});

describe("hasWrittenImage", () => {
  it("counts a picture in the text, not one in the quote", () => {
    expect(hasWrittenImage('<p>Here: <img src="data:image/png;base64,AA=="></p>')).toBe(true);
    expect(hasWrittenImage('<p>Hi</p><blockquote><img src="cid:a"></blockquote>')).toBe(false);
    // A forwarded email in a reopened draft, whose block the editor drops.
    const forwarded = "---------- Forwarded message ---------";
    expect(hasWrittenImage(`${p("Hi", forwarded)}<p><img src="cid:a"></p>`)).toBe(false);
  });
});
