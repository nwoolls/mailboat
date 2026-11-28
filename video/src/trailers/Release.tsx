/**
 * The trailer for a release: what's new in it, one feature a bar, between
 * the shared opening and end card, on the same track as the others. The end
 * card's icon folds from a sheet of paper.
 *
 * 0.4: Inbox categories, templates, Write with AI writing in a word at a
 * time, the encrypted cache, reading with the keyboard, and replies that stay
 * in view. The pictures and loops are the feature gallery's (docs/images/,
 * 1x); the encrypted cache has no screen of its own, so a padlock is drawn
 * over the Inbox.
 */
import { Easing, interpolate, spring, useVideoConfig } from "remotion";
import brand from "../../../brand.json";
import { clamp, Keycaps, TrailerFrame, WIN } from "../kit/TrailerKit";
import type { Shot, TrailerSpec } from "../kit/TrailerKit";
import { at, beats, grid } from "../trailer/beats";
import { themed } from "./Themed";
import categoriesDark from "../../../docs/images/features/categories-dark.png";
import inboxDark from "../../../docs/images/features/inbox-dark.png";
import categoriesLoop from "../../../docs/images/loops/inbox-categories.mp4";
import templatesLoop from "../../../docs/images/loops/templates.mp4";
import writeWithAi from "../../../docs/images/loops/write-with-ai.mp4";
import readerKeyboard from "../../../docs/images/loops/reader-keyboard.mp4";
import replyStays from "../../../docs/images/loops/reply-stays.mp4";

export const VERSION = "0.4";
const ENCRYPTED = "Encrypted cache";
/** When the padlock's shackle snaps shut: on the hit that opens bar 6's hold. */
const LOCK = at(6, 2);

export const RELEASE = themed(
  [
    {
      // Promotions at 1.10 s into the loop and Social at about 3.5 s: beats 2 and 4.
      source: { video: categoriesLoop, from: 0, rate: 1.7 },
      theme: "dark",
      fx: 520,
      fy: 160,
      s: 1.45,
      y: 60,
      eyebrow: "Inbox categories",
      title: "Gmail's tabs, beside the Inbox",
    },
    {
      // The changes typed into Fill in, then Insert (9.33 s) on beat 3.
      source: { video: templatesLoop, from: 7.2, rate: 1.6 },
      theme: "dark",
      fx: 700,
      fy: 360,
      s: 1.3,
      eyebrow: "Templates",
      title: "Emails you write often, ready to fill in",
    },
    {
      // The draft writes itself in from about 6 s.
      source: { video: writeWithAi, from: 5.6, rate: 1.2 },
      theme: "dark",
      fx: 1060,
      fy: 430,
      s: 1.35,
      eyebrow: "Write with AI",
      title: "Drafts that appear word by word",
    },
    {
      source: { still: inboxDark },
      theme: "dark",
      fx: WIN.w / 2,
      fy: WIN.h / 2,
      s: 0.95,
      eyebrow: ENCRYPTED,
      title: "The mail on your computer, encrypted",
    },
    {
      // A key every 0.93 s from 0.98 s: at 1.44x they fall on the beats, from beat 1.5.
      source: { video: readerKeyboard, from: 0.52, rate: 1.44 },
      theme: "light",
      fx: 1000,
      fy: 380,
      s: 1.3,
      eyebrow: "Read with the keyboard",
      title: "↑ and ↓ through a conversation",
    },
    {
      // A new line about every beat (Return at 3.5, 4.9, 5.8 and 6.9 s).
      source: { video: replyStays, from: 2.6, rate: 1.6 },
      theme: "light",
      fx: 1000,
      fy: 560,
      s: 1.3,
      eyebrow: "Replies",
      title: "A reply stays in view as it grows",
    },
  ],
  {
    opening: { eyebrow: `New in ${VERSION}`, title: `What's new in ${brand.name}` },
    openingSource: { still: categoriesDark },
    mark: "fold",
  },
);

/** A padlock over the dimmed Inbox; its shackle drops shut at `LOCK`. */
function Padlock({ frame }: { frame: number }) {
  const { fps } = useVideoConfig();
  const veil = interpolate(frame, [at(6), at(6) + beats(1)], [0, 0.62], {
    ...clamp,
    easing: Easing.out(Easing.quad),
  });
  const rise = spring({ frame: frame - at(6), fps, config: { damping: 16, stiffness: 120 } });
  const shut = spring({ frame: frame - LOCK, fps, config: { damping: 9, stiffness: 260 } });
  const glow = interpolate(frame - LOCK, [0, 3, 50], [0, 1, 0.2], clamp);
  return (
    <div style={{ position: "absolute", inset: 0, pointerEvents: "none" }}>
      <div style={{ position: "absolute", inset: 0, background: `rgb(8 7 14 / ${veil})` }} />
      <svg
        viewBox="0 0 200 240"
        width={220}
        height={264}
        style={{
          position: "absolute",
          left: WIN.w / 2 - 110,
          top: WIN.h / 2 - 150,
          opacity: Math.min(1, rise * 1.3),
          transform: `translateY(${(1 - rise) * 60}px) scale(${0.8 + rise * 0.2})`,
          filter: `drop-shadow(0 0 ${12 + glow * 40}px rgb(10 132 255 / ${0.35 + glow * 0.5}))`,
          overflow: "visible",
        }}
      >
        {/* The shackle, lifted until it snaps down into the body. */}
        <path
          d="M 52 112 V 72 a 48 48 0 0 1 96 0 V 112"
          fill="none"
          stroke="#e9eef7"
          strokeWidth={20}
          strokeLinecap="round"
          transform={`translate(0 ${(1 - shut) * -34})`}
        />
        <rect x={22} y={104} width={156} height={124} rx={26} fill="#0a84ff" />
        <rect
          x={22}
          y={104}
          width={156}
          height={124}
          rx={26}
          fill="none"
          stroke="rgb(255 255 255 / 0.25)"
          strokeWidth={3}
        />
        <circle cx={100} cy={156} r={15} fill="#06325f" />
        <rect x={93} y={160} width={14} height={34} rx={6} fill="#06325f" />
      </svg>
    </div>
  );
}

/**
 * The keys the keyboard shot's loop presses (bar 7), on the beats they fall
 * on. Its third ↑ (beat 4.5) is left off: it would come in as the row fades.
 */
const KEYS = [
  { at: at(7, 1.5), key: "→" },
  { at: at(7, 2.5), key: "↑" },
  { at: at(7, 3.5), key: "↑" },
];

const SPEC: TrailerSpec = {
  ...RELEASE,
  overlay: (shot: Shot, frame: number) =>
    shot.name === ENCRYPTED ? <Padlock frame={frame} /> : null,
  extras: (frame, theme) => (
    <Keycaps keys={KEYS} until={at(8)} frame={frame} grid={grid} theme={theme} />
  ),
};

export function ReleaseTrailer({ music }: { music: string | null }) {
  return <TrailerFrame spec={SPEC} music={music} />;
}
