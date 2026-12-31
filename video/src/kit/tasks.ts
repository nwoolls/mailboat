/** The features shown by using them, shared by the trailers (made-up mail, from demo mode). */
import event from "../takes/event.json";
import find from "../takes/find.json";
import importing from "../takes/import.json";
import keys from "../takes/keys.json";
import reactions from "../takes/reactions.json";
import reply from "../takes/reply.json";
import search from "../takes/search-light.json";
import sky from "../takes/sky.json";
import todo from "../takes/task.json";
import toReply from "../takes/to-reply.json";
import unsubscribe from "../takes/unsubscribe.json";
import type { Grid } from "./grid";
import { task, WIDE } from "./task";

export const KEY_TIMES = { keys: keys.keys, task: todo.keys, event: event.keys };

/** Open a conversation, read its summary, and answer it with AI (8 bars). */
export const replyTask = (grid: Grid, bar: number) =>
  task(grid, {
    bar,
    bars: 8,
    take: "reply",
    track: reply,
    theme: "dark",
    pieces: [
      { from: 0.6, to: 5.7 },
      // The request is typed at 73 words a minute; a little faster here.
      { from: 6.2, to: 16.4, rate: 1.7 },
      { from: 16.4, to: 18.8 },
      { from: 21.1, to: 25.4 },
      { from: 26.5, to: 30 },
    ],
    start: WIDE,
    stops: [
      { t: 1.15, fx: 1050, fy: 170, s: 2.0 },
      { t: 3.9, fx: 1000, fy: 600, s: 1.7 },
      { t: 5.3, fx: 1040, fy: 430, s: 1.9 },
      { t: 21.9, fx: 1000, fy: 620, s: 1.5, y: -140 },
      { t: 28, ...WIDE, over: 60 },
    ],
    lines: [
      { t: 1.2, until: 4.6, eyebrow: "Summaries", title: "Get the gist of a long conversation" },
      { t: 5.2, eyebrow: "Write with AI", title: "Say what to write and get a draft" },
    ],
  });

/** An email becomes a Todoist task (3 bars). */
export const todoTask = (grid: Grid, bar: number) =>
  task(grid, {
    bar,
    bars: 3,
    take: "task",
    track: todo,
    theme: "dark",
    pieces: [
      { from: 0.4, to: 4 },
      { from: 8.5, to: 13.1 },
    ],
    start: WIDE,
    stops: [
      { t: 2.3, fx: 712, fy: 410, s: 1.95 },
      { t: 10.5, fx: 760, fy: 520, s: 1.3 },
    ],
    lines: [{ t: 0.6, eyebrow: "Tasks", title: "Turn an email into a Todoist task" }],
  });

/** An email becomes a calendar event, from the command palette (3 bars). */
export const eventTask = (grid: Grid, bar: number) =>
  task(grid, {
    bar,
    bars: 3,
    take: "event",
    track: event,
    theme: "dark",
    pieces: [
      { from: 0.2, to: 4.2 },
      { from: 8.4, to: 12.5 },
    ],
    start: WIDE,
    stops: [
      { t: 0.5, fx: 712, fy: 230, s: 1.7 },
      { t: 2.3, fx: 712, fy: 400, s: 1.42, y: -140 },
      { t: 9.85, fx: 1050, fy: 200, s: 1.9 },
    ],
    lines: [{ t: 0.4, eyebrow: "Events", title: "Turn an email into a calendar event" }],
  });

/** J, J, J, E, and V to file one (3 bars). */
export const keysTask = (grid: Grid, bar: number) =>
  task(grid, {
    bar,
    bars: 3,
    take: "keys",
    track: keys,
    theme: "dark",
    pieces: [{ from: 0.3, to: 8.4 }],
    start: { fx: 560, fy: 330, s: 1.4 },
    stops: [
      { t: 3.85, fx: 1120, fy: 160, s: 1.9 },
      { t: 6.15, fx: 712, fy: 470, s: 1.2 },
    ],
    lines: [
      {
        t: 0.35,
        until: 3.7,
        eyebrow: "Keyboard first",
        title: "Clear the inbox without the mouse",
      },
      { t: 3.9, eyebrow: "Move to", title: "Press V to file a conversation" },
    ],
  });

/** Only V, for the release trailer (2 bars). */
export const moveTask = (grid: Grid, bar: number) =>
  task(grid, {
    bar,
    bars: 2,
    take: "keys",
    track: keys,
    theme: "dark",
    pieces: [{ from: 2.7, to: 8.4 }],
    start: { fx: 560, fy: 390, s: 1.4 },
    stops: [
      { t: 3.85, fx: 1120, fy: 160, s: 1.9 },
      { t: 6.15, fx: 712, fy: 470, s: 1.2 },
    ],
    lines: [{ t: 2.75, eyebrow: "Move to", title: "Press V to file a conversation" }],
  });

/** Leave a list from its email, then see the rest (3 bars). */
export const unsubscribeTask = (grid: Grid, bar: number) =>
  task(grid, {
    bar,
    bars: 3,
    take: "unsubscribe",
    track: unsubscribe,
    theme: "dark",
    pieces: [{ from: 0.9, to: 9.3 }],
    start: WIDE,
    stops: [
      { t: 0.95, fx: 1130, fy: 190, s: 2.1 },
      { t: 2.25, fx: 712, fy: 408, s: 2.1 },
      { t: 4.05, fx: 712, fy: 640, s: 1.5 },
      { t: 5.75, fx: 420, fy: 360, s: 1.6 },
      { t: 7.0, fx: 810, fy: 190, s: 1.5 },
    ],
    lines: [
      { t: 1, until: 5.8, eyebrow: "Unsubscribe", title: "Leave a mailing list from its email" },
      { t: 6.3, eyebrow: "Subscriptions", title: "See which lists write to you most" },
    ],
  });

/** Search, then the command palette, in light (3 bars). */
export const searchTask = (grid: Grid, bar: number) =>
  task(grid, {
    bar,
    bars: 3,
    take: "search-light",
    track: search,
    theme: "light",
    pieces: [{ from: 0.45, to: 9.2 }],
    start: WIDE,
    stops: [
      { t: 0.5, fx: 620, fy: 150, s: 1.75 },
      { t: 5.5, fx: 712, fy: 300, s: 1.35, y: -110 },
    ],
    lines: [
      { t: 0.7, until: 5.3, eyebrow: "Search", title: "Search all your accounts at once" },
      { t: 5.7, eyebrow: "Command palette", title: "Press ⌘K to find any action" },
    ],
  });

/** The sky behind an empty label, sped up from afternoon to night, then a shooting star (3 bars). */
export const skyTask = (grid: Grid, bar: number) =>
  task(grid, {
    bar,
    bars: 3,
    take: "sky",
    track: sky,
    theme: "light",
    pieces: [{ from: 4.6, to: 12.5 }],
    // Small enough for the land to stay clear of the caption's shade.
    start: { ...WIDE, s: 0.86, y: -110 },
    stops: [{ t: 4.6, fx: 730, fy: 400, s: 0.93, y: -105, over: 460 }],
    lines: [{ t: 4.8, eyebrow: "Toys", title: "Watch day turn to night at Inbox Zero" }],
  });

/** The view of questions not answered yet (2 bars). */
export const toReplyTask = (grid: Grid, bar: number) =>
  task(grid, {
    bar,
    bars: 2,
    take: "to-reply",
    track: toReply,
    theme: "dark",
    pieces: [{ from: 0.4, to: 5.6 }],
    start: WIDE,
    stops: [
      { t: 0.45, fx: 400, fy: 200, s: 1.7 },
      { t: 2.9, fx: 1000, fy: 210, s: 1.6 },
    ],
    lines: [{ t: 0.5, eyebrow: "To Reply", title: "See the questions you haven't answered" }],
  });

/** A heart under an email (2 bars). */
export const reactionsTask = (grid: Grid, bar: number) =>
  task(grid, {
    bar,
    bars: 2,
    take: "reactions",
    track: reactions,
    theme: "dark",
    pieces: [{ from: 1.0, to: 6.2 }],
    start: WIDE,
    stops: [{ t: 1.02, fx: 1050, fy: 500, s: 1.95 }],
    lines: [{ t: 1.1, eyebrow: "Emoji reactions", title: "React to an email with an emoji" }],
  });

/** ⌘F in an open conversation (2 bars). */
export const findTask = (grid: Grid, bar: number) =>
  task(grid, {
    bar,
    bars: 2,
    take: "find",
    track: find,
    theme: "dark",
    pieces: [{ from: 0.3, to: 5.5 }],
    start: WIDE,
    stops: [
      { t: 0.35, fx: 1060, fy: 150, s: 1.75 },
      { t: 2.75, fx: 1050, fy: 330, s: 1.45 },
    ],
    lines: [{ t: 0.4, eyebrow: "Find", title: "Search inside a conversation" }],
  });

/** An Apple Mail export goes into Gmail (3 bars). */
export const importTask = (grid: Grid, bar: number) =>
  task(grid, {
    bar,
    bars: 3,
    take: "import",
    track: importing,
    theme: "dark",
    pieces: [
      { from: 0.5, to: 3.1 },
      { from: 8.5, to: 10.7 },
      { from: 12.94, to: 15.9 },
    ],
    start: WIDE,
    stops: [{ t: 0.55, fx: 712, fy: 390, s: 1.55 }],
    lines: [{ t: 0.6, eyebrow: "Import", title: "Bring old mail from Apple Mail into Gmail" }],
  });
