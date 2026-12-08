/**
 * The trailer for a release: what's new in it, one feature a bar, between
 * the shared opening and end card, on the same track as the others. The end
 * card's icon folds from a sheet of paper.
 *
 * 0.5: saved searches, each email's own menu, images in the message being
 * written, Intel Macs, the person card and more on the shipment card. The
 * pictures and loops are the feature gallery's (docs/images/, 1x). Intel
 * Macs have no screen of their own, so a chip is drawn over the Inbox, with
 * the two kinds of Mac the one download runs on.
 */
import { Easing, interpolate, spring, useVideoConfig } from "remotion";
import brand from "../../../brand.json";
import { clamp, FONT, TrailerFrame, WIN } from "../kit/TrailerKit";
import type { Shot, TrailerSpec } from "../kit/TrailerKit";
import { at, beats } from "../trailer/beats";
import { themed } from "./Themed";
import inboxDark from "../../../docs/images/features/inbox-dark.png";
import personLight from "../../../docs/images/features/person-card-light.png";
import shipmentLight from "../../../docs/images/features/shipment-light.png";
import savedLoop from "../../../docs/images/loops/saved-searches.mp4";
import emailMenuLoop from "../../../docs/images/loops/email-menu.mp4";
import imageLoop from "../../../docs/images/loops/compose-image.mp4";

export const VERSION = "0.5";
const INTEL = "Intel Macs";
/** When the second kind of Mac lands beside the first: on the hit that opens bar 6's hold. */
const LAND = at(6, 2);

export const RELEASE = themed(
  [
    {
      // From Maya, then Fernhill and Edit, as the bar goes (the loop's clicks are 1.6 s apart).
      source: { video: savedLoop, from: 1.4, rate: 1.5 },
      theme: "dark",
      fx: 420,
      fy: 250,
      s: 1.3,
      y: 40,
      eyebrow: "Saved searches",
      title: "A search, kept in the sidebar",
    },
    {
      // The header's buttons showing, then the menu opening early enough to read.
      source: { video: emailMenuLoop, from: 1.3, rate: 1.3 },
      theme: "dark",
      fx: 1180,
      fy: 560,
      s: 1.45,
      eyebrow: "Each email",
      title: "Reply, print or translate just one",
    },
    {
      // The picture pasted into the reply.
      source: { video: imageLoop, from: 2.2, rate: 1.4 },
      theme: "dark",
      fx: 1000,
      fy: 380,
      s: 1.2,
      eyebrow: "Images",
      title: "Paste a picture into the message",
    },
    {
      source: { still: inboxDark },
      theme: "dark",
      fx: WIN.w / 2,
      fy: WIN.h / 2,
      s: 0.95,
      eyebrow: INTEL,
      title: "One download, for every Mac",
    },
    {
      // The card under the sender's name (window pixels).
      source: { still: personLight },
      theme: "light",
      fx: 840,
      fy: 540,
      s: 1.6,
      eyebrow: "People",
      title: "A card for everyone on an email",
    },
    {
      // The card at the top of the shipping email (window pixels).
      source: { still: shipmentLight },
      theme: "light",
      fx: 1040,
      fy: 250,
      s: 1.5,
      y: 60,
      eyebrow: "Shipment cards",
      title: "The store, the day, every email about it",
    },
  ],
  {
    opening: { eyebrow: `New in ${VERSION}`, title: `What's new in ${brand.name}` },
    openingSource: { still: inboxDark },
    mark: "fold",
  },
);

/** A pill naming a kind of Mac, springing up from below. */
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

/** A chip over the dimmed Inbox, then the two kinds of Mac under it, the second on `LAND`. */
function Chip({ frame }: { frame: number }) {
  const { fps } = useVideoConfig();
  const veil = interpolate(frame, [at(6), at(6) + beats(1)], [0, 0.62], {
    ...clamp,
    easing: Easing.out(Easing.quad),
  });
  const rise = spring({ frame: frame - at(6), fps, config: { damping: 16, stiffness: 120 } });
  const glow = interpolate(frame - LAND, [0, 3, 50], [0, 1, 0.2], clamp);
  const pins = [0, 1, 2, 3, 4];
  return (
    <div style={{ position: "absolute", inset: 0, pointerEvents: "none" }}>
      <div style={{ position: "absolute", inset: 0, background: `rgb(8 7 14 / ${veil})` }} />
      <svg
        viewBox="0 0 240 240"
        width={230}
        height={230}
        style={{
          position: "absolute",
          left: WIN.w / 2 - 115,
          top: WIN.h / 2 - 230,
          opacity: Math.min(1, rise * 1.3),
          transform: `translateY(${(1 - rise) * 60}px) scale(${0.8 + rise * 0.2})`,
          filter: `drop-shadow(0 0 ${12 + glow * 40}px rgb(10 132 255 / ${0.35 + glow * 0.5}))`,
          overflow: "visible",
        }}
      >
        {/* The pins, on all four sides. */}
        {pins.map((i) => {
          const p = 56 + i * 32;
          return (
            <g key={i} stroke="#e9eef7" strokeWidth={10} strokeLinecap="round">
              <line x1={p} y1={14} x2={p} y2={40} />
              <line x1={p} y1={200} x2={p} y2={226} />
              <line x1={14} y1={p} x2={40} y2={p} />
              <line x1={200} y1={p} x2={226} y2={p} />
            </g>
          );
        })}
        <rect x={40} y={40} width={160} height={160} rx={28} fill="#0a84ff" />
        <rect
          x={40}
          y={40}
          width={160}
          height={160}
          rx={28}
          fill="none"
          stroke="rgb(255 255 255 / 0.25)"
          strokeWidth={3}
        />
        <rect x={78} y={78} width={84} height={84} rx={14} fill="#06325f" />
      </svg>
      <div
        style={{
          position: "absolute",
          left: 0,
          right: 0,
          top: WIN.h / 2 + 40,
          display: "flex",
          justifyContent: "center",
          gap: 26,
        }}
      >
        <Pill label="Apple silicon" frame={frame} from={at(6, 1)} />
        <Pill label="Intel" frame={frame} from={LAND} />
      </div>
    </div>
  );
}

const SPEC: TrailerSpec = {
  ...RELEASE,
  overlay: (shot: Shot, frame: number) => (shot.name === INTEL ? <Chip frame={frame} /> : null),
};

export function ReleaseTrailer({ music }: { music: string | null }) {
  return <TrailerFrame spec={SPEC} music={music} />;
}
