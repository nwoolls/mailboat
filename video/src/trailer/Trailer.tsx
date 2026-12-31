/**
 * The main trailer: one morning's mail, each step leading to the next
 * (owner, 2026-12-31). It opens and closes on the tilted window; everything
 * used in between is a take of someone using the demo, followed by the flat
 * camera (TRAILERS.md, "The look"). The flip to light comes with the warning
 * about a suspicious sender. All mail is made up (demo mode).
 */
import { staticFile } from "remotion";
import { makeGrid } from "../kit/grid";
import {
  KEY_TIMES,
  keysTask,
  replyTask,
  searchTask,
  skyTask,
  todoTask,
  unsubscribeTask,
} from "../kit/tasks";
import { closing, Keycaps, opening, TrailerFrame, view } from "../kit/TrailerKit";
import type { TrailerSpec } from "../kit/TrailerKit";

/** The shared track, 30 bars from its bar 3: about 77 seconds. */
export const mainGrid = makeGrid({ bpm: 92.98, firstDownbeat: 0.666, startBar: 3, bars: 30 });
const { at, beats } = mainGrid;

const TODO = 11;
const KEYS = 14;
const SUSPICIOUS = 20;
const END = 28;

const todo = todoTask(mainGrid, TODO);
const keys = keysTask(mainGrid, KEYS);
const tasks = [
  replyTask(mainGrid, 3),
  todo,
  keys,
  unsubscribeTask(mainGrid, 17),
  searchTask(mainGrid, 22),
  skyTask(mainGrid, 25),
];

/** What is on the keycaps: the keys pressed in the keyboard take, before it types the label. */
const PRESSED = ["J", "J", "J", "E", "J", "J", "J", "V"].map((key, i) => ({
  key,
  at: keys.frame(KEY_TIMES.keys[i]!),
}));
const TASK_KEY = [{ key: "⇧ T", at: todo.frame(KEY_TIMES.task[0]!) }];

const spec: TrailerSpec = {
  grid: mainGrid,
  shots: [
    {
      start: 0,
      theme: "dark",
      source: { still: staticFile("rec/inbox-dark.png") },
      name: "inbox",
    },
    ...tasks.flatMap((t) => t.shots),
    {
      start: at(SUSPICIOUS),
      theme: "light",
      source: { still: staticFile("rec/suspicious-light.png") },
      name: "suspicious",
    },
  ].toSorted((a, b) => a.start - b.start) as TrailerSpec["shots"],
  moves: [
    ...opening(mainGrid, at(3)),
    ...tasks.flatMap((t) => t.moves),
    ...view(
      mainGrid,
      SUSPICIOUS,
      2,
      { fx: 1050, fy: 190, s: 1.25, rx: 12, ry: -20, rz: 0, x: 440, y: -40, z: 0 },
      { s: 1.42, rx: 6, ry: -9 },
      { s: 1.47, ry: -6 },
    ),
    closing(mainGrid, END),
  ].toSorted((a, b) => a.at - b.at),
  captions: [
    { from: at(1, 3), to: at(3), eyebrow: "Unified inbox", title: "One inbox for all your Gmail" },
    ...tasks.flatMap((t) => t.captions),
    {
      from: at(SUSPICIOUS, 1.5),
      to: at(SUSPICIOUS + 2),
      eyebrow: "Suspicious mail",
      title: "Get a warning about lookalike senders",
    },
  ],
  flip: at(SUSPICIOUS),
  endBar: END,
  tagline: "All your Gmail accounts in one calm inbox",
  extras: (frame) => (
    <>
      <Keycaps
        keys={TASK_KEY}
        until={TASK_KEY[0]!.at + beats(2)}
        frame={frame}
        grid={mainGrid}
        low
      />
      <Keycaps
        keys={PRESSED}
        until={PRESSED[7]!.at + beats(1.5)}
        frame={frame}
        grid={mainGrid}
        low
      />
    </>
  ),
};

export function Trailer({ music }: { music: string | null }) {
  return <TrailerFrame spec={spec} music={music} />;
}
