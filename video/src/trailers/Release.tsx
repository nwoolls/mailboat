/**
 * The trailer for a release: what's new in it, between the shared opening
 * and end card, on the same track as the others. The end card's icon folds
 * from a sheet of paper.
 *
 * Slower than the other trailers (owner, 2026-12-14: at one bar a feature
 * they felt rushed, with no time to read): each feature holds two bars, and
 * the one that moves holds four, in two views. It runs 17 bars, about 44
 * seconds, so the end card opens the track's next 8-bar phrase (its bar 17).
 *
 * 0.6: Linux, Mute, the search form, your own mail server and a writing
 * style for each account. The pictures and the loop are the feature
 * gallery's (docs/images/, 1x). Linux has no screen of its own, so a card is
 * drawn over the Inbox with its three packages.
 */
import { Easing, interpolate, spring, useVideoConfig } from "remotion";
import brand from "../../../brand.json";
import { makeGrid } from "../kit/grid";
import { clamp, closing, FONT, opening, TrailerFrame, view, WIN } from "../kit/TrailerKit";
import type { Caption, Move, Pose, Shot, Source, Theme, TrailerSpec } from "../kit/TrailerKit";
import inboxDark from "../../../docs/images/features/inbox-dark.png";
import muteDark from "../../../docs/images/features/mute-dark.png";
import mailServerLight from "../../../docs/images/features/mail-server-light.png";
import writingStyleLight from "../../../docs/images/features/writing-style-light.png";
import searchLoop from "../../../docs/images/loops/search-options.mp4";

export const VERSION = "0.6";

/** The release trailer's own clock: the shared track, 17 bars from its bar 3. */
export const releaseGrid = makeGrid({ bpm: 92.98, firstDownbeat: 0.666, startBar: 3, bars: 17 });
const { at, beats } = releaseGrid;

const LINUX = "Linux";
const FIRST = 3;
const END = 15;

/**
 * One view of a feature: where the camera looks (window pixels), how close,
 * and its caption. `from` restarts the feature's loop at that second, under
 * the camera's cut, to skip a moment not worth showing.
 */
type View = {
  fx: number;
  fy: number;
  s: number;
  y?: number;
  from?: number;
  eyebrow: string;
  title: string;
};
/** A feature: what the window shows, and its views, two bars each. */
type Feature = { source: Source; theme: Theme; views: [View, ...View[]] };

const FEATURES: Feature[] = [
  {
    source: { still: inboxDark },
    theme: "dark",
    views: [{ fx: WIN.w / 2, fy: WIN.h / 2, s: 0.95, eyebrow: LINUX, title: "Now on Linux, too" }],
  },
  {
    // The muted line over the conversation, and the crossed-out bell on its row.
    source: { still: muteDark },
    theme: "dark",
    views: [
      {
        fx: 860,
        fy: 260,
        s: 1.25,
        eyebrow: "Mute a conversation",
        title: "Its new replies skip the Inbox",
      },
    ],
  },
  {
    // The loop at its own speed: the form opens and From takes Maya's
    // address; then, from the moment its results are in, Subject is filled
    // and Search closes the form. (In between, the list shows "No matches"
    // while the new search runs.)
    source: { video: searchLoop, from: 1.2 },
    theme: "dark",
    views: [
      {
        fx: 713,
        fy: 230,
        s: 1.35,
        eyebrow: "Search options",
        title: "Gmail's search form, in the app",
      },
      {
        fx: 713,
        fy: 150,
        s: 1.25,
        y: 80,
        from: 8.7,
        eyebrow: "Search options",
        title: "It writes the search for you",
      },
    ],
  },
  {
    // The address's form, open from Edit.
    source: { still: mailServerLight },
    theme: "light",
    views: [
      {
        fx: 711,
        fy: 400,
        s: 1.4,
        eyebrow: "Your own mail server",
        title: "Send from your own domain's address",
      },
    ],
  },
  {
    // The two accounts' boxes.
    source: { still: writingStyleLight },
    theme: "light",
    views: [
      {
        fx: 824,
        fy: 590,
        s: 1.35,
        eyebrow: "Writing style",
        title: "A writing style for each account",
      },
    ],
  },
];

function build(): TrailerSpec {
  const shots: Shot[] = [{ start: 0, theme: "dark", source: { still: inboxDark }, name: "inbox" }];
  const moves: Move[] = [...opening(releaseGrid, at(FIRST))];
  const captions: Caption[] = [
    {
      from: at(1, 3),
      to: at(FIRST),
      eyebrow: `New in ${VERSION}`,
      title: `What's new in ${brand.name}`,
    },
  ];
  let bar = FIRST;
  let turn = 0;
  for (const f of FEATURES) {
    shots.push({ start: at(bar), theme: f.theme, source: f.source, name: f.views[0].eyebrow });
    for (const v of f.views) {
      if (v.from !== undefined && "video" in f.source) {
        shots.push({
          start: at(bar),
          theme: f.theme,
          source: { ...f.source, from: v.from },
          name: v.eyebrow,
        });
      }
      // The window turns one way, then the other, from one view to the next.
      const side = turn++ % 2 === 0 ? 1 : -1;
      const cut: Partial<Pose> = {
        fx: v.fx,
        fy: v.fy,
        s: v.s * 0.85,
        rx: 12,
        ry: 20 * side,
        rz: 0,
        x: 300,
        y: v.y ?? 40,
        z: 0,
      };
      const land: Partial<Pose> = { s: v.s, rx: 6, ry: 10 * side };
      moves.push(...view(releaseGrid, bar, 2, cut, land, { s: v.s * 1.05, ry: 6 * side }));
      captions.push({ from: at(bar, 1.5), to: at(bar + 2), eyebrow: v.eyebrow, title: v.title });
      bar += 2;
    }
  }
  moves.push(closing(releaseGrid, END));
  return {
    grid: releaseGrid,
    shots,
    moves,
    captions,
    // The light half opens with the mail server, the first light picture.
    flip: at(11),
    endBar: END,
    tagline: "All your Gmail accounts, in one calm inbox.",
    mark: "fold",
  };
}

/** A pill naming a package, springing up from below. */
function Pill({ label, frame, from }: { label: string; frame: number; from: number }) {
  const { fps } = useVideoConfig();
  const rise = spring({ frame: frame - from, fps, config: { damping: 13, stiffness: 170 } });
  return (
    <div
      style={{
        padding: "14px 30px",
        borderRadius: 999,
        background: "rgb(255 255 255 / 0.1)",
        border: "2px solid rgb(255 255 255 / 0.28)",
        color: "#f2f5fb",
        fontFamily: FONT,
        fontSize: 40,
        fontWeight: 600,
        letterSpacing: -0.3,
        opacity: Math.min(1, rise * 1.4),
        transform: `translateY(${(1 - rise) * 40}px) scale(${0.85 + rise * 0.15})`,
        whiteSpace: "nowrap",
      }}
    >
      {label}
    </div>
  );
}

/**
 * A terminal over the dimmed Inbox, its cursor blinking, then the three
 * packages under it, one a beat from bar 4, and the two kinds of processor.
 */
function LinuxCard({ frame }: { frame: number }) {
  const { fps } = useVideoConfig();
  const veil = interpolate(frame, [at(3), at(3) + beats(1)], [0, 0.62], {
    ...clamp,
    easing: Easing.out(Easing.quad),
  });
  const rise = spring({ frame: frame - at(3), fps, config: { damping: 16, stiffness: 120 } });
  const glow = interpolate(frame - at(4), [0, 3, 50], [0, 1, 0.2], clamp);
  const cursor = Math.floor((frame - at(3)) / beats(0.5)) % 2 === 0 ? 1 : 0;
  const fine = interpolate(frame, [at(4, 4), at(4, 4) + beats(0.5)], [0, 1], clamp);
  return (
    <div style={{ position: "absolute", inset: 0, pointerEvents: "none" }}>
      <div style={{ position: "absolute", inset: 0, background: `rgb(8 7 14 / ${veil})` }} />
      <svg
        viewBox="0 0 260 200"
        width={260}
        height={200}
        style={{
          position: "absolute",
          left: WIN.w / 2 - 130,
          top: WIN.h / 2 - 230,
          opacity: Math.min(1, rise * 1.3),
          transform: `translateY(${(1 - rise) * 60}px) scale(${0.8 + rise * 0.2})`,
          filter: `drop-shadow(0 0 ${12 + glow * 40}px rgb(10 132 255 / ${0.35 + glow * 0.5}))`,
          overflow: "visible",
        }}
      >
        <rect x={10} y={10} width={240} height={180} rx={26} fill="#0a84ff" />
        <rect
          x={10}
          y={10}
          width={240}
          height={180}
          rx={26}
          fill="none"
          stroke="rgb(255 255 255 / 0.25)"
          strokeWidth={3}
        />
        <rect x={30} y={48} width={200} height={124} rx={12} fill="#06325f" />
        {[0, 1, 2].map((i) => (
          <circle key={i} cx={36 + i * 18} cy={29} r={5.5} fill="rgb(255 255 255 / 0.55)" />
        ))}
        <path
          d="M58 86 L84 110 L58 134"
          fill="none"
          stroke="#e9eef7"
          strokeWidth={11}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <rect x={100} y={128} width={50} height={11} rx={5.5} fill="#e9eef7" opacity={cursor} />
      </svg>
      <div
        style={{
          position: "absolute",
          left: 0,
          right: 0,
          top: WIN.h / 2 + 20,
          display: "flex",
          justifyContent: "center",
          gap: 26,
        }}
      >
        <Pill label=".deb" frame={frame} from={at(4, 1)} />
        <Pill label=".rpm" frame={frame} from={at(4, 2)} />
        <Pill label="AppImage" frame={frame} from={at(4, 3)} />
      </div>
      <div
        style={{
          position: "absolute",
          left: 0,
          right: 0,
          top: WIN.h / 2 + 130,
          textAlign: "center",
          color: "rgb(242 245 251 / 0.75)",
          fontFamily: FONT,
          fontSize: 30,
          fontWeight: 500,
          opacity: fine,
        }}
      >
        For x86-64 and Arm
      </div>
    </div>
  );
}

const SPEC: TrailerSpec = {
  ...build(),
  overlay: (shot: Shot, frame: number) =>
    shot.name === LINUX ? <LinuxCard frame={frame} /> : null,
};

export function ReleaseTrailer({ music }: { music: string | null }) {
  return <TrailerFrame spec={SPEC} music={music} />;
}
