/**
 * What every trailer shares: the app's window in 3D on a backdrop, a camera
 * moved on the music's beats, captions, one flip from dark to light, and an
 * end card where the icon draws itself. A trailer is a `TrailerSpec`: its
 * shots, camera moves and captions, placed with its music's grid.
 *
 * The window is a picture or a loop of demo mode (made-up mail) in the
 * feature gallery's 1600x900 layout, at 1x (docs/images/) or 2x
 * (video/capture.sh), cut out of that frame. The window's frame is
 * 1424x820 at 88,40 in it; its one-pixel outline makes the cut 1426x822 at
 * 87,39.
 */
import type { CSSProperties, ReactNode } from "react";
import {
  AbsoluteFill,
  Audio,
  Easing,
  Freeze,
  Img,
  interpolate,
  OffthreadVideo,
  Sequence,
  spring,
  staticFile,
  useCurrentFrame,
  useVideoConfig,
} from "remotion";
import { CameraMotionBlur } from "@remotion/motion-blur";
import brand from "../../../brand.json";
import type { Grid } from "./grid";
import { PaperBoat, PaperBoatDefs } from "./PaperBoat";

export type Theme = "dark" | "light";

/** Where the window sits in each gallery picture and loop (1600x900), and its corner. */
export const WIN = { x: 87, y: 39, w: 1426, h: 822, radius: 17 };
export const CENTER = { x: WIN.w / 2, y: WIN.h / 2 };
/** A picture placed so its window fills the window's box. */
export const FULL: CSSProperties = {
  position: "absolute",
  left: -WIN.x,
  top: -WIN.y,
  width: 1600,
  height: 900,
  maxWidth: "none",
};
export const FONT = '-apple-system, "SF Pro Display", system-ui, sans-serif';
export const clamp = { extrapolateLeft: "clamp", extrapolateRight: "clamp" } as const;

/** Pieces of a text, each with a key from where it starts in the text (words or letters can repeat). */
function keyed(pieces: string[], gap: number): { piece: string; key: string }[] {
  let at = 0;
  return pieces.map((piece) => {
    const key = `${at}:${piece}`;
    at += piece.length + gap;
    return { piece, key };
  });
}

/**
 * What a take's person did (scripts/screenshots/perform.swift): where the
 * pointer was ([seconds, x, y], in window points) and when it clicked.
 */
export type Track = { path: number[][]; presses: number[] };
/** `track` draws the pointer over a take that was recorded without one. */
export type Source =
  | { still: string }
  | { video: string; from: number; rate?: number; track?: Track };
/** What the window shows, from which frame on, in which theme. */
export type Shot = { start: number; theme: Theme; source: Source; name: string };
/**
 * The camera, as where the window is and how it's turned. `fx`/`fy` is the
 * point of the window (in its own pixels) held at the middle of the screen,
 * moved by `x`/`y`; the window turns and zooms around that point.
 */
export type Pose = {
  fx: number;
  fy: number;
  s: number;
  rx: number;
  ry: number;
  rz: number;
  x: number;
  y: number;
  z: number;
};
/**
 * `cut` jumps, `glide` eases in and out, `settle` springs in without passing
 * the mark. For a flat view (TRAILERS.md, "The look"): `travel` goes to the
 * next spot, easing both ways, and `through` speeds up into a button until it
 * fills the screen. Those two zoom evenly to the eye, around one point.
 */
export type Move = {
  at: number;
  dur?: number;
  ease: "cut" | "glide" | "settle" | "travel" | "through";
  pose: Partial<Pose>;
};
/**
 * A small label over a title; it comes in at `from` and has left by `to`.
 * On the left, beside a tilted window, or `low`: along the bottom, for a flat one.
 */
export type Caption = { from: number; to: number; eyebrow: string; title: string; low?: boolean };

export type TrailerSpec = {
  grid: Grid;
  shots: Shot[];
  moves: Move[];
  captions: Caption[];
  /** The frame the light half starts to open; none for a trailer that stays dark. */
  flip?: number;
  /** The end card's first bar. */
  endBar: number;
  tagline: string;
  /**
   * How the end card's icon arrives: `pop` (the sails and hull spring in
   * over the drawn outline) or `fold` (a sheet of paper folds into the boat).
   * `pop` when not given.
   */
  mark?: "pop" | "fold";
  /** The end card's small line, under the tagline; the download line when not given. */
  small?: string;
  /** Drawn inside the window over its picture (rows moving, text writing in). */
  overlay?: (shot: Shot, frame: number) => ReactNode;
  /** Drawn over the scene (keycaps). */
  extras?: (frame: number, theme: Theme) => ReactNode;
};

/** The window rising in at a steep angle, before the first move. */
export const START: Pose = {
  fx: CENTER.x,
  fy: CENTER.y,
  s: 0.6,
  rx: 58,
  ry: -34,
  rz: 10,
  x: 280,
  y: 640,
  z: -500,
};

/** The opening: the window rises in over a bar, lands, and drifts until `until`. */
export function opening(grid: Grid, until: number, land: Partial<Pose> = {}): Move[] {
  return [
    { at: 0, ease: "cut", pose: START },
    {
      at: 0,
      dur: grid.beats(4),
      ease: "settle",
      pose: { s: 0.8, rx: 8, ry: -18, rz: 0, x: 300, y: 10, z: 0, ...land },
    },
    {
      at: grid.beats(4),
      dur: until - grid.beats(4),
      ease: "glide",
      pose: { s: 0.86, rx: 4, ry: -12 },
    },
  ];
}

/** Each view: a cut on its downbeat, a move in over a beat and a half, then a slow drift until the next. */
export function view(
  grid: Grid,
  bar: number,
  bars: number,
  cut: Partial<Pose>,
  land: Partial<Pose>,
  drift: Partial<Pose>,
): Move[] {
  return [
    { at: grid.at(bar), ease: "cut", pose: cut },
    { at: grid.at(bar), dur: grid.beats(1.5), ease: "settle", pose: land },
    { at: grid.at(bar, 2.5), dur: bars * grid.BAR - grid.beats(1.5), ease: "glide", pose: drift },
  ];
}

/** The closing: the window drifts away under the end card. */
export function closing(grid: Grid, endBar: number): Move {
  return {
    at: grid.at(endBar - 1, 4),
    dur: grid.beats(2),
    ease: "glide",
    pose: { s: 0.6, rx: 24, ry: 26, rz: -3, z: -600, y: -60 },
  };
}

function progress(t: number, move: Move, fps: number, grid: Grid): number {
  if (move.ease === "cut") return 1;
  if (move.ease === "travel" || move.ease === "through")
    return interpolate(t, [0, move.dur ?? grid.beats(1)], [0, 1], {
      ...clamp,
      easing: move.ease === "travel" ? Easing.bezier(0.6, 0, 0.12, 1) : Easing.in(Easing.cubic),
    });
  if (move.ease === "glide")
    return interpolate(t, [0, move.dur ?? grid.beats(1)], [0, 1], {
      ...clamp,
      easing: Easing.inOut(Easing.sin),
    });
  return spring({
    frame: t,
    fps,
    config: { damping: 200, stiffness: 80, mass: 1 },
    durationInFrames: move.dur,
  });
}

function poseAt(spec: TrailerSpec, frame: number, fps: number): Pose {
  let from = START;
  let pose = START;
  for (const move of spec.moves) {
    if (frame < move.at) break;
    const to = { ...from, ...move.pose };
    const p = progress(frame - move.at, move, fps, spec.grid);
    const even = move.ease === "travel" || move.ease === "through";
    // Even to the eye: the zoom grows by the same share each frame, and the
    // spot moves so that one point of the window holds still on screen.
    const s = even ? from.s * (to.s / from.s) ** p : from.s + (to.s - from.s) * p;
    const q =
      even && Math.abs(to.s / from.s - 1) > 0.01
        ? (1 / from.s - 1 / s) / (1 / from.s - 1 / to.s)
        : p;
    pose = Object.fromEntries(
      Object.keys(to).map((k) => {
        const key = k as keyof Pose;
        if (key === "s") return [key, s];
        const share = key === "fx" || key === "fy" ? q : p;
        return [key, from[key] + (to[key] - from[key]) * share];
      }),
    ) as Pose;
    from = to;
  }
  return pose;
}

function shotAt(spec: TrailerSpec, frame: number): Shot {
  let shot = spec.shots[0]!;
  for (const s of spec.shots) if (frame >= s.start) shot = s;
  return shot;
}

/* ------------------------------------------------------------- the window */

function Content({ shot, fps }: { shot: Shot; fps: number }) {
  if ("still" in shot.source) return <Img src={shot.source.still} style={FULL} />;
  return (
    <Sequence from={shot.start} layout="none">
      <OffthreadVideo
        src={shot.source.video}
        trimBefore={Math.round(shot.source.from * fps)}
        playbackRate={shot.source.rate ?? 1}
        muted
        style={FULL}
      />
    </Sequence>
  );
}

function Window({ spec, frame, pose }: { spec: TrailerSpec; frame: number; pose: Pose }) {
  const shot = shotAt(spec, frame);
  const dark = shot.theme === "dark";
  const style: CSSProperties = {
    position: "absolute",
    left: 960 - pose.fx,
    top: 540 - pose.fy,
    width: WIN.w,
    height: WIN.h,
    transformOrigin: `${pose.fx}px ${pose.fy}px`,
    transform: `translate3d(${pose.x}px, ${pose.y}px, ${pose.z}px) rotateX(${pose.rx}deg) rotateY(${pose.ry}deg) rotateZ(${pose.rz}deg) scale(${pose.s})`,
    borderRadius: WIN.radius,
    overflow: "hidden",
    boxShadow: dark
      ? "0 60px 140px rgb(0 0 0 / 0.65), 0 0 0 1px rgb(255 255 255 / 0.10)"
      : "0 60px 140px rgb(40 20 60 / 0.35), 0 0 0 1px rgb(0 0 0 / 0.08)",
  };
  // A sheen that slides across the glass as the window turns.
  const sheen = 50 + pose.ry * 2.2;
  return (
    <div style={style}>
      <Content shot={shot} fps={spec.grid.fps} />
      {spec.overlay?.(shot, frame)}
      <div
        style={{
          position: "absolute",
          inset: 0,
          // None on a window seen head-on.
          opacity: Math.min(1, Math.abs(pose.ry) / 4),
          background: `linear-gradient(115deg, transparent ${sheen - 22}%, rgb(255 255 255 / ${dark ? 0.07 : 0.18}) ${sheen}%, transparent ${sheen + 22}%)`,
          pointerEvents: "none",
        }}
      />
    </div>
  );
}

/* ------------------------------------------------------------ the pointer */

/**
 * The pointer over the window, its tip on the spot. It keeps most of its size
 * as the camera closes in, and gives a little as it presses; the app itself
 * shows what the click did.
 */
function Pointer({ spec, frame, pose }: { spec: TrailerSpec; frame: number; pose: Pose }) {
  const shot = shotAt(spec, frame);
  if (!("track" in shot.source) || !shot.source.track) return null;
  const { track, from, rate = 1 } = shot.source;
  const t = from + ((frame - shot.start) / spec.grid.fps) * rate;
  const after = track.path.findIndex((p) => p[0]! > t);
  const next = track.path[after < 0 ? track.path.length - 1 : after]!;
  const last = track.path[after < 0 ? track.path.length - 1 : Math.max(0, after - 1)]!;
  const p = next[0]! > last[0]! ? interpolate(t, [last[0]!, next[0]!], [0, 1], clamp) : 0;
  // The track counts from the window; its outline makes the cut picture one pixel wider.
  const x = last[1]! + (next[1]! - last[1]!) * p + 1;
  const y = last[2]! + (next[2]! - last[2]!) * p + 1;
  const press = Math.max(
    0,
    ...track.presses.map((at) =>
      interpolate(t - at, [-0.04, 0.03, 0.09, 0.22], [0, 1, 1, 0], clamp),
    ),
  );
  const size = 46 * pose.s ** 0.45 * (1 - press * 0.14);
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      style={{
        position: "absolute",
        left: 960 + pose.x + (x - pose.fx) * pose.s - size * (5.5 / 24),
        top: 540 + pose.y + (y - pose.fy) * pose.s - size * (3.2 / 24),
        overflow: "visible",
        filter: "drop-shadow(0 3px 5px rgb(0 0 0 / 0.4))",
      }}
    >
      <path
        d="M5.5 3.2v16.1l3.9-3.7 2.5 5.7 2.7-1.2-2.5-5.6h5.4z"
        fill="#0b0b0d"
        stroke="#fff"
        strokeWidth={1.3}
        strokeLinejoin="round"
      />
    </svg>
  );
}

/* --------------------------------------------------------------- backdrop */

function Backdrop({ theme, frame, duration }: { theme: Theme; frame: number; duration: number }) {
  const drift = interpolate(frame, [0, duration], [1.08, 1.2]);
  return (
    <AbsoluteFill
      style={{ background: theme === "dark" ? "#08070c" : "#eef0f4", overflow: "hidden" }}
    >
      <Img
        src={staticFile(theme === "dark" ? "sunset-blur.png" : "sonoma-blur.png")}
        style={{
          width: "100%",
          height: "100%",
          maxWidth: "none",
          objectFit: "cover",
          transform: `scale(${drift}) rotate(${(drift - 1) * 12}deg)`,
          filter:
            theme === "dark" ? "brightness(0.34) saturate(1.2)" : "brightness(1.02) saturate(0.9)",
        }}
      />
      <AbsoluteFill
        style={{
          background:
            theme === "dark"
              ? "radial-gradient(ellipse at 60% 45%, transparent 30%, rgb(4 3 8 / 0.85) 100%)"
              : "radial-gradient(ellipse at 60% 45%, transparent 35%, rgb(255 255 255 / 0.55) 100%)",
        }}
      />
    </AbsoluteFill>
  );
}

/* --------------------------------------------------------------- captions */

/** Words come in on sixteenth notes: rising, sharpening out of a blur. */
function CaptionText({
  caption,
  theme,
  frame,
  grid,
}: {
  caption: Caption;
  theme: Theme;
  frame: number;
  grid: Grid;
}) {
  const { fps } = useVideoConfig();
  const out = interpolate(
    frame,
    [caption.to - grid.beats(1), caption.to - grid.beats(0.25)],
    [0, 1],
    {
      ...clamp,
      easing: Easing.in(Easing.quad),
    },
  );
  const words = caption.title.split(" ");
  const ink = theme === "dark" ? "255 255 255" : "20 16 32";
  const eyebrowIn = spring({ frame: frame - caption.from, fps, config: { damping: 200 } });
  return (
    <div
      style={{
        position: "absolute",
        left: 120,
        top: 400,
        width: 660,
        fontFamily: FONT,
        opacity: 1 - out,
        transform: `translateY(${-out * 24}px)`,
        filter: `blur(${out * 10}px)`,
      }}
    >
      <div
        style={{
          fontSize: 26,
          fontWeight: 600,
          letterSpacing: "0.14em",
          textTransform: "uppercase",
          color: theme === "dark" ? "#6cb4ff" : "#0a6ad6",
          opacity: eyebrowIn,
          transform: `translateX(${(1 - eyebrowIn) * -24}px)`,
          marginBottom: 18,
        }}
      >
        {caption.eyebrow}
      </div>
      <div style={{ fontSize: 80, fontWeight: 700, lineHeight: 1.04, letterSpacing: "-0.035em" }}>
        {keyed(words, 1).map(({ piece: word, key }, i) => {
          const p = spring({
            frame: frame - caption.from - grid.beats(0.25) * (i + 1),
            fps,
            config: { damping: 22, stiffness: 120 },
          });
          return (
            <span
              key={key}
              style={{
                display: "inline-block",
                marginRight: "0.24em",
                opacity: Math.min(1, p),
                transform: `translateY(${(1 - p) * 36}px)`,
                filter: `blur(${Math.max(0, 1 - p) * 14}px)`,
                backgroundImage: `linear-gradient(180deg, rgb(${ink}) 40%, rgb(${ink} / 0.72))`,
                WebkitBackgroundClip: "text",
                color: "transparent",
              }}
            >
              {word}
            </span>
          );
        })}
      </div>
    </div>
  );
}

/**
 * A flat view's caption: along the bottom, on a shade of its own, so the
 * camera has the whole screen above it. It sharpens word by word where it
 * stands, holds still, and blurs away.
 */
function LowerCaption({
  caption,
  theme,
  frame,
}: {
  caption: Caption;
  theme: Theme;
  frame: number;
}) {
  const enter = interpolate(frame - caption.from, [0, 14], [0, 1], clamp);
  const out = interpolate(frame, [caption.to - 12, caption.to], [0, 1], clamp);
  const dark = theme === "dark";
  const shade = dark ? "6 5 10" : "255 255 255";
  return (
    <AbsoluteFill style={{ opacity: 1 - out, fontFamily: FONT }}>
      <div
        style={{
          position: "absolute",
          inset: "auto 0 0 0",
          height: 440,
          opacity: enter,
          background: `linear-gradient(0deg, rgb(${shade} / 0.96) 0%, rgb(${shade} / 0.92) 42%, rgb(${shade} / 0.55) 70%, transparent 100%)`,
        }}
      />
      <div
        style={{
          position: "absolute",
          inset: "auto 0 72px 0",
          textAlign: "center",
          filter: out > 0 ? `blur(${out * 8}px)` : undefined,
        }}
      >
        <div
          style={{
            fontSize: 26,
            fontWeight: 600,
            letterSpacing: "0.14em",
            textTransform: "uppercase",
            color: dark ? "#6cb4ff" : "#0a6ad6",
            opacity: enter,
            marginBottom: 12,
          }}
        >
          {caption.eyebrow}
        </div>
        <div
          style={{
            fontSize: 68,
            fontWeight: 700,
            lineHeight: 1.1,
            letterSpacing: "-0.03em",
            color: dark ? "#fff" : "#141020",
          }}
        >
          {keyed(caption.title.split(" "), 1).map(({ piece: word, key }, i) => {
            const p = interpolate(frame - caption.from - 6 - i * 4, [0, 8], [0, 1], clamp);
            return (
              <span
                key={key}
                style={{
                  display: "inline-block",
                  margin: "0 0.12em",
                  opacity: p,
                  filter: p < 1 ? `blur(${(1 - p) * 6}px)` : undefined,
                }}
              >
                {word}
              </span>
            );
          })}
        </div>
      </div>
    </AbsoluteFill>
  );
}

function Captions({ spec, theme, frame }: { spec: TrailerSpec; theme: Theme; frame: number }) {
  const { grid, captions, endBar } = spec;
  const caption = captions.find((c) => frame >= c.from && frame < c.to);
  if (caption?.low) return <LowerCaption caption={caption} theme={theme} frame={frame} />;
  const first = captions[0]?.from ?? 0;
  // A soft shade behind the words, so they read over the window. It stays from
  // the first caption to the end card, except in a trailer with flat views,
  // where each caption on the left brings its own.
  const own = captions.some((c) => c.low);
  const shade = own
    ? caption
      ? interpolate(
          frame,
          [caption.from, caption.from + grid.beats(0.5), caption.to - grid.beats(1), caption.to],
          [0, 1, 1, 0],
          clamp,
        )
      : 0
    : interpolate(frame, [first - grid.beats(1), first], [0, 1], clamp) *
      interpolate(frame, [grid.at(endBar - 1, 4), grid.at(endBar)], [1, 0], clamp);
  return (
    <>
      <AbsoluteFill
        style={{
          opacity: shade,
          background:
            theme === "dark"
              ? "linear-gradient(90deg, rgb(6 5 10 / 0.92) 0%, rgb(6 5 10 / 0.8) 30%, rgb(6 5 10 / 0.35) 46%, transparent 60%)"
              : "linear-gradient(90deg, rgb(255 255 255 / 0.92) 0%, rgb(255 255 255 / 0.8) 30%, rgb(255 255 255 / 0.35) 46%, transparent 60%)",
        }}
      />
      {caption && <CaptionText caption={caption} theme={theme} frame={frame} grid={grid} />}
    </>
  );
}

/** Keys as they're pressed: a row of keycaps, the newest lit. Shown from the first key until `until`. */
export function Keycaps({
  keys,
  until,
  frame,
  grid,
  theme = "dark",
  low = false,
}: {
  keys: { at: number; key: string }[];
  until: number;
  frame: number;
  grid: Grid;
  /** Light keycaps with dark letters over a light scene. */
  theme?: Theme;
  /** Smaller and centered above a flat view's caption. */
  low?: boolean;
}) {
  const light = theme === "light";
  const { fps } = useVideoConfig();
  if (keys.length === 0 || frame < keys[0]!.at - 2 || frame >= until) return null;
  const exit = interpolate(frame, [until - grid.beats(1), until - grid.beats(0.25)], [1, 0], clamp);
  const newest = keys.filter((k) => k.at <= frame).length - 1;
  return (
    <div
      style={{
        position: "absolute",
        display: "flex",
        opacity: exit,
        ...(low
          ? { left: 0, right: 0, bottom: 270, gap: 14, justifyContent: "center" }
          : { left: 124, top: 640, gap: 18 }),
      }}
    >
      {keys.map((k, i) => {
        if (frame < k.at) return null;
        const enter = spring({ frame: frame - k.at, fps, config: { damping: 16, stiffness: 200 } });
        const down = interpolate(frame - k.at, [0, 3, 14], [0, 1, 0], clamp);
        const lit = i === newest ? 1 : 0.45;
        return (
          <div
            key={k.at}
            style={{
              minWidth: low ? 76 : 108,
              height: low ? 76 : 108,
              padding: low ? "0 16px" : undefined,
              boxSizing: "border-box",
              borderRadius: low ? 19 : 26,
              fontFamily: FONT,
              fontSize: low ? 38 : 54,
              fontWeight: 600,
              display: "grid",
              placeItems: "center",
              color: light ? "#1a1626" : "#f4f4f8",
              background: light
                ? "linear-gradient(180deg, rgb(255 255 255 / 0.95), rgb(238 240 246 / 0.88))"
                : "linear-gradient(180deg, rgb(255 255 255 / 0.16), rgb(255 255 255 / 0.05))",
              border: light
                ? "1px solid rgb(20 16 40 / 0.12)"
                : "1px solid rgb(255 255 255 / 0.22)",
              boxShadow: `0 ${14 - down * 10}px ${36 - down * 20}px rgb(${light ? "40 20 60 / 0.22" : "0 0 0 / 0.45"}), inset 0 1px 0 rgb(255 255 255 / 0.25), 0 0 ${down * 60}px rgb(80 160 255 / ${down * 0.7})`,
              transform: `translateY(${down * 8 + (1 - enter) * 20}px) scale(${0.7 + enter * 0.3 - down * 0.04})`,
              opacity: Math.min(1, enter) * lit,
            }}
          >
            {k.key}
          </div>
        );
      })}
    </div>
  );
}

/* -------------------------------------------------------------- the scene */

function Scene({ spec, frame }: { spec: TrailerSpec; frame: number }) {
  const { fps } = useVideoConfig();
  const pose = poseAt(spec, frame, fps);
  const theme = shotAt(spec, frame).theme;
  return (
    <AbsoluteFill>
      <Backdrop theme={theme} frame={frame} duration={spec.grid.durationInFrames} />
      <AbsoluteFill style={{ perspective: 2200 }}>
        <Window spec={spec} frame={frame} pose={pose} />
      </AbsoluteFill>
      <Pointer spec={spec} frame={frame} pose={pose} />
      <Captions spec={spec} theme={theme} frame={frame} />
      {spec.extras?.(frame, theme)}
    </AbsoluteFill>
  );
}

/**
 * The flip: the light half opens in a circle from the middle of the screen
 * over a beat, while the dark half holds its last frame around it.
 */
function Flip({
  at: flip,
  grid,
  children,
}: {
  at?: number;
  grid: Grid;
  children: (frame: number) => ReactNode;
}) {
  const frame = useCurrentFrame();
  if (flip === undefined) return <>{children(frame)}</>;
  const p = interpolate(frame, [flip, flip + grid.beats(1)], [0, 1], {
    ...clamp,
    easing: Easing.inOut(Easing.cubic),
  });
  const radius = p * 1250;
  if (p <= 0 || p >= 1) return <>{children(frame)}</>;
  return (
    <>
      {/* Frozen as a whole: its camera, overlays and a playing loop all hold the same frame. */}
      <Freeze frame={flip - 1}>{children(flip - 1)}</Freeze>
      <AbsoluteFill style={{ clipPath: `circle(${radius}px at 960px 540px)` }}>
        {children(frame)}
      </AbsoluteFill>
      <AbsoluteFill
        style={{
          // A ring of light on the circle's edge.
          background: `radial-gradient(circle at 960px 540px, transparent ${radius - 40}px, rgb(255 255 255 / 0.45) ${radius}px, transparent ${radius + 6}px)`,
          mixBlendMode: "screen",
        }}
      />
    </>
  );
}

function Movie({ spec }: { spec: TrailerSpec }) {
  const frame = useCurrentFrame();
  // Under the end card once it's opaque.
  if (frame > spec.grid.at(spec.endBar) + 2) return null;
  return (
    <Flip at={spec.flip} grid={spec.grid}>
      {(f) => <Scene spec={spec} frame={f} />}
    </Flip>
  );
}

/* --------------------------------------------------------------- end card */

const SMALL = `Free and open source, for Mac, Windows and Linux · get${brand.shortName}.app`;

function EndCard({ spec }: { spec: TrailerSpec }) {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const { at } = spec.grid;
  const END = spec.endBar;
  const show = interpolate(frame, [at(END - 1, 4), at(END)], [0, 1], clamp);
  if (show <= 0) return null;
  const draw = interpolate(frame, [at(END), at(END, 3)], [0, 1], {
    ...clamp,
    easing: Easing.inOut(Easing.cubic),
  });
  const folding = spec.mark === "fold";
  // Folding, the tile fills as the boat lands; popping, before the sails come in.
  const fill = folding
    ? interpolate(frame, [at(END, 3.5), at(END, 4)], [0, 1], clamp)
    : interpolate(frame, [at(END, 2.5), at(END, 3)], [0, 1], clamp);
  const pop = (start: number) =>
    spring({ frame: frame - start, fps, config: { damping: 11, stiffness: 170 } });
  const nearSail = pop(at(END, 3));
  const farSail = pop(at(END, 3.5));
  const hull = pop(at(END, 4));
  const glow = interpolate(frame - at(END, 4), [0, 4, 40], [0, 1, 0.25], clamp);
  const letters = brand.name.split("");
  const reveal = (start: number) =>
    spring({ frame: frame - start, fps, config: { damping: 20, stiffness: 120 } });
  const tagline = reveal(at(END + 1, 3));
  const small = reveal(at(END + 2));
  return (
    <AbsoluteFill style={{ opacity: show, fontFamily: FONT, color: "#f4f4f8" }}>
      <AbsoluteFill
        style={{
          background: "radial-gradient(ellipse at 50% 42%, #191628 0%, #09080e 60%, #040306 100%)",
        }}
      />
      <AbsoluteFill
        style={{
          background: `radial-gradient(circle at 50% 36%, rgb(10 132 255 / ${0.28 * glow + 0.06 * fill}) 0%, transparent 30%)`,
        }}
      />
      <svg
        viewBox="0 0 1024 1024"
        width={260}
        height={260}
        style={{ position: "absolute", left: 830, top: 250, overflow: "visible" }}
      >
        <rect
          x={100}
          y={100}
          width={824}
          height={824}
          rx={186}
          fill="#0d0f14"
          fillOpacity={fill}
          stroke="#ffffff"
          strokeOpacity={0.9 - fill * 0.77}
          strokeWidth={6}
          pathLength={1}
          strokeDasharray={1}
          strokeDashoffset={1 - draw}
        />
        {folding ? (
          <>
            <PaperBoatDefs />
            <PaperBoat frame={frame} fps={fps} beat={(n) => at(END, n)} />
          </>
        ) : (
          <>
            <g style={{ transformOrigin: "512px 590px", transform: `scale(${farSail})` }}>
              <path d="M 512 282 L 674 590 L 512 590 Z" fill="#064f99" />
            </g>
            <g style={{ transformOrigin: "512px 590px", transform: `scale(${nearSail})` }}>
              <path d="M 512 282 L 512 590 L 350 590 Z" fill="#086acc" />
            </g>
            <g
              style={{
                transform: `translateY(${(1 - hull) * 220}px)`,
                opacity: Math.min(1, hull * 1.5),
              }}
            >
              <path d="M 170 570 L 854 570 L 709 750 L 315 750 Z" fill="#0a84ff" />
            </g>
          </>
        )}
      </svg>
      <div
        style={{
          position: "absolute",
          top: 560,
          width: "100%",
          textAlign: "center",
          fontSize: 120,
          fontWeight: 700,
          letterSpacing: "-0.04em",
        }}
      >
        {keyed(letters, 0).map(({ piece: letter, key }, i) => {
          const p = reveal(at(END + 1) + i * 3);
          return (
            <span
              key={key}
              style={{
                display: "inline-block",
                opacity: Math.min(1, p),
                transform: `translateY(${(1 - p) * 50}px)`,
                filter: `blur(${Math.max(0, 1 - p) * 16}px)`,
              }}
            >
              {letter}
            </span>
          );
        })}
      </div>
      <div
        style={{
          position: "absolute",
          top: 720,
          width: "100%",
          textAlign: "center",
          fontSize: 44,
          fontWeight: 500,
          letterSpacing: "-0.015em",
          color: "rgb(244 244 248 / 0.86)",
          opacity: tagline,
          transform: `translateY(${(1 - tagline) * 24}px)`,
          filter: `blur(${(1 - tagline) * 8}px)`,
        }}
      >
        {spec.tagline}
      </div>
      <div
        style={{
          position: "absolute",
          top: 812,
          width: "100%",
          textAlign: "center",
          fontSize: 26,
          fontWeight: 500,
          letterSpacing: "0.01em",
          color: "rgb(244 244 248 / 0.5)",
          opacity: small,
        }}
      >
        {spec.small ?? SMALL}
      </div>
    </AbsoluteFill>
  );
}

/* ---------------------------------------------------------------- trailer */

/**
 * The music's level at frame `f`. It starts mid-track, so it comes up over
 * 80 ms instead of starting at full level. It goes out over the last bar on
 * a curve (the square of a straight fade), so it gets quieter evenly to the
 * ear: a straight fade sounds full for most of the bar, then drops at the end.
 */
export function musicVolume(f: number, duration: number, bar: number, fps: number): number {
  const fadeIn = interpolate(f, [0, 0.08 * fps], [0, 1], clamp);
  const out = interpolate(f, [duration - bar, duration - 1], [1, 0], clamp);
  return fadeIn * out * out;
}

export function TrailerFrame({ spec, music }: { spec: TrailerSpec; music: string | null }) {
  const frame = useCurrentFrame();
  const { durationInFrames: duration, BAR, trackStart, fps, beats } = spec.grid;
  // A trailer with flat views has frames where the camera stands still: they
  // need no blur, and each is one picture to draw instead of twelve.
  const flat = spec.captions.some((c) => c.low);
  const [before, pose] = [frame - 1, frame].map((f) => poseAt(spec, f, fps)) as [Pose, Pose];
  const moving =
    !flat || Object.keys(pose).some((k) => pose[k as keyof Pose] !== before[k as keyof Pose]);
  const fadeIn = interpolate(frame, [0, 24], [1, 0], { extrapolateRight: "clamp" });
  const fadeOut = interpolate(frame, [duration - beats(2), duration - 1], [0, 1], {
    extrapolateLeft: "clamp",
  });
  return (
    <AbsoluteFill style={{ background: "#040306" }}>
      {moving ? (
        <CameraMotionBlur shutterAngle={180} samples={flat ? 12 : 6}>
          <Movie spec={spec} />
        </CameraMotionBlur>
      ) : (
        <Movie spec={spec} />
      )}
      <EndCard spec={spec} />
      <AbsoluteFill style={{ background: "#040306", opacity: Math.max(fadeIn, fadeOut) }} />
      {music && (
        <Audio
          src={staticFile(music)}
          trimBefore={Math.round(trackStart * fps)}
          volume={(f) => musicVolume(f, duration, BAR, fps)}
        />
      )}
    </AbsoluteFill>
  );
}
