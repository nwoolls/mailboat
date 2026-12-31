/**
 * The trailer for a release: what's new in it, between the shared opening
 * and end card, on the same track as the others. The end card's icon folds
 * from a sheet of paper. Each feature is a take of someone using it, two or
 * three bars long; the last two are pictures, so the window tilts for them
 * (TRAILERS.md, "The look").
 *
 * 0.7, 29 bars (about 75 seconds): unsubscribing and Subscriptions, To Reply,
 * reactions, tasks, events, Move to, find, import, the warning about a
 * suspicious sender, and contact photos.
 */
import { staticFile } from "remotion";
import brand from "../../../brand.json";
import { makeGrid } from "../kit/grid";
import {
  eventTask,
  findTask,
  importTask,
  KEY_TIMES,
  moveTask,
  reactionsTask,
  todoTask,
  toReplyTask,
  unsubscribeTask,
} from "../kit/tasks";
import { closing, Keycaps, opening, TrailerFrame, view } from "../kit/TrailerKit";
import type { Shot, TrailerSpec } from "../kit/TrailerKit";

export const VERSION = "0.7";

/** The release trailer's own clock: the shared track, 29 bars from its bar 3. */
export const releaseGrid = makeGrid({ bpm: 92.98, firstDownbeat: 0.666, startBar: 3, bars: 29 });
const { at, beats } = releaseGrid;

const SUSPICIOUS = 23;
const MORE = 25;
const END = 27;

const todo = todoTask(releaseGrid, 10);
const event = eventTask(releaseGrid, 13);
const move = moveTask(releaseGrid, 16);
const tasks = [
  unsubscribeTask(releaseGrid, 3),
  toReplyTask(releaseGrid, 6),
  reactionsTask(releaseGrid, 8),
  todo,
  event,
  move,
  findTask(releaseGrid, 18),
  importTask(releaseGrid, 20),
];
const PRESSED = [
  { key: "⇧ T", at: todo.frame(KEY_TIMES.task[0]!) },
  { key: "⌘ K", at: event.frame(KEY_TIMES.event[0]!) },
  { key: "V", at: move.frame(KEY_TIMES.keys[7]!) },
];

const still = (name: string, start: number, theme: Shot["theme"]): Shot => ({
  start,
  theme,
  source: { still: staticFile(`rec/${name}.png`) },
  name,
});

const spec: TrailerSpec = {
  grid: releaseGrid,
  shots: [
    still("inbox-plain-dark", 0, "dark"),
    ...tasks.flatMap((t) => t.shots),
    still("suspicious-light", at(SUSPICIOUS), "light"),
    still("conversation-light", at(MORE), "light"),
  ],
  moves: [
    ...opening(releaseGrid, at(3)),
    ...tasks.flatMap((t) => t.moves),
    ...view(
      releaseGrid,
      SUSPICIOUS,
      2,
      { fx: 1050, fy: 190, s: 1.25, rx: 12, ry: -20, rz: 0, x: 440, y: -40, z: 0 },
      { s: 1.42, rx: 6, ry: -9 },
      { s: 1.47, ry: -6 },
    ),
    ...view(
      releaseGrid,
      MORE,
      2,
      { fx: 980, fy: 330, s: 1.15, rx: 12, ry: 20, rz: 0, x: 440, y: 0, z: 0 },
      { s: 1.35, rx: 6, ry: 10 },
      { s: 1.4, ry: 6 },
    ),
    closing(releaseGrid, END),
  ],
  captions: [
    {
      from: at(1, 3),
      to: at(3),
      eyebrow: `New in ${VERSION}`,
      title: `What's new in ${brand.name}`,
    },
    ...tasks.flatMap((t) => t.captions),
    {
      from: at(SUSPICIOUS, 1.5),
      to: at(SUSPICIOUS + 2),
      eyebrow: "Suspicious mail",
      title: "Get a warning about lookalike senders",
    },
    {
      from: at(MORE, 1.5),
      to: at(MORE + 2),
      eyebrow: "Contact photos",
      title: "See who wrote at a glance",
    },
  ],
  flip: at(SUSPICIOUS),
  endBar: END,
  tagline: "All your Gmail accounts in one calm inbox",
  mark: "fold",
  extras: (frame) =>
    PRESSED.map((k) => (
      <Keycaps
        key={k.key}
        keys={[k]}
        until={k.at + beats(2)}
        frame={frame}
        grid={releaseGrid}
        low
      />
    )),
};

export function ReleaseTrailer({ music }: { music: string | null }) {
  return <TrailerFrame spec={spec} music={music} />;
}
