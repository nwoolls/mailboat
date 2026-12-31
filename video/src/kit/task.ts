/**
 * A feature shown by using it: a take of the demo (scripts/screenshots/
 * gallery.sh, `takes`), cut to whole bars, with the flat camera following it
 * (TRAILERS.md, "The flat camera"). Everything is written in the take's own
 * seconds; this puts it on the music's bars.
 */
import { staticFile } from "remotion";
import type { Grid } from "./grid";
import { WIN } from "./TrailerKit";
import type { Caption, Move, Pose, Shot, Theme, Track } from "./TrailerKit";

export type Take = Track & { keys: number[] };

/** A piece of the take, from one second to another. Waits are cut out between pieces. */
type Piece = { from: number; to: number; rate?: number };
/** Where the camera goes, and when it sets off. `over` is how long the move takes (frames). */
type Stop = { t: number; fx: number; fy: number; s: number; y?: number; over?: number };
/** A caption, from one moment of the take to another (to the task's end when not given). */
type Line = { t: number; until?: number; eyebrow: string; title: string };

/** The window head-on, all of it in view above the caption. */
export const WIDE = { fx: WIN.w / 2, fy: WIN.h / 2, s: 1.0, y: -60 };
const FLAT: Partial<Pose> = { rx: 0, ry: 0, rz: 0, x: 0, z: 0 };

export function task(
  grid: Grid,
  spec: {
    bar: number;
    bars: number;
    /** The take's file in public/rec and its track. */
    take: string;
    track: Take;
    theme: Theme;
    pieces: Piece[];
    /** Where the camera is at the cut; the first stop when not given. */
    start?: Omit<Stop, "t">;
    stops: Stop[];
    lines: Line[];
  },
): { shots: Shot[]; moves: Move[]; captions: Caption[]; frame: (t: number) => number } {
  const begin = grid.at(spec.bar);
  const end = grid.at(spec.bar + spec.bars);
  let at = begin;
  const pieces = spec.pieces.map((p) => {
    const placed = { ...p, start: at, rate: p.rate ?? 1 };
    at += ((p.to - p.from) / placed.rate) * grid.fps;
    return placed;
  });
  // The last piece runs into the next feature: a take that ends early would leave a hole.
  if (at < end - 2) throw new Error(`${spec.take}: ${((end - at) / grid.fps).toFixed(2)} s short`);
  const frame = (t: number) => {
    const p = pieces.find((x) => t < x.to) ?? pieces[pieces.length - 1]!;
    return p.start + (Math.max(0, t - p.from) / p.rate) * grid.fps;
  };
  const pose = ({ fx, fy, s, y = -90 }: Omit<Stop, "t">) => ({ ...FLAT, fx, fy, s, y });
  return {
    frame,
    shots: pieces.map((p) => ({
      start: p.start,
      theme: spec.theme,
      name: spec.take,
      source: {
        video: staticFile(`rec/${spec.take}.mp4`),
        from: p.from,
        rate: p.rate,
        track: spec.track,
      },
    })),
    moves: [
      { at: begin, ease: "cut", pose: pose(spec.start ?? spec.stops[0]!) },
      ...spec.stops.map((s): Move => ({
        at: frame(s.t),
        dur: s.over ?? 46,
        ease: "travel",
        pose: pose(s),
      })),
    ],
    captions: spec.lines.map((l) => ({
      from: frame(l.t),
      to: l.until === undefined ? end : frame(l.until),
      eyebrow: l.eyebrow,
      title: l.title,
      low: true,
    })),
  };
}
