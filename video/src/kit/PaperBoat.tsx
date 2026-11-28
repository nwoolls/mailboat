/**
 * The end card's icon, folded from a letter: the icon is a paper boat
 * (design/icon/app-icon.svg), so the folds that make one end on it.
 *
 * 1. A sheet of letter paper (8.5 by 11), lines of text on its face, folds
 *    in half, its top half going behind.
 * 2. The top corners fold down to the middle: they become the sail's halves.
 * 3. The bottom strip folds up over them: a paper hat.
 * 4. The hat opens into the boat: the strip slides down into the hull while
 *    its bottom corners fold back behind it along the hull's slanted sides,
 *    and the halves narrow into the sail.
 *
 * Everything is drawn in the icon's 1024-unit space. A fold turns a flap
 * about a line in the sheet; it's drawn as the flap's points moved toward
 * the line by the cosine of the angle, lifted off the sheet by its sine and
 * seen in perspective, and shaded by how far it has turned. The text is on
 * the sheet's face only, so a flap shows it until it has turned past
 * upright.
 */
import { Easing, interpolate, spring } from "remotion";

type Point = readonly [number, number];
type Polygon = readonly Point[];

const clamp = { extrapolateLeft: "clamp", extrapolateRight: "clamp" } as const;
const ease = { ...clamp, easing: Easing.inOut(Easing.cubic) };

/** The icon's blue; the sail's near half is it mixed 20% toward black, the far half 40%. */
const BLUE: readonly [number, number, number] = [10, 132, 255];
const NEAR_SHADE = 0.2;
const FAR_SHADE = 0.4;

/** The icon's shapes (design/icon/app-icon.svg). */
const NEAR_SAIL: Polygon = [
  [512, 282],
  [350, 590],
  [512, 590],
];
const FAR_SAIL: Polygon = [
  [512, 282],
  [674, 590],
  [512, 590],
];
/** The hull's box, and how far its bottom edge is in from each side. */
const HULL_TOP = 570;
const HULL_BOTTOM = 750;
const HULL_INSET = 145;

/**
 * The sheet: as wide as the hull, letter paper's 11 by 8.5 tall. Its first
 * fold (`FOLD`) halves it; the corners then meet at the middle of the fold
 * line's half width below it (`CORNER`), and the strip below that is the brim.
 */
const L = 170;
const R = 854;
const HALF = ((R - L) * 11) / 8.5 / 2;
const FOLD = 300;
const TOP = FOLD - HALF;
const BOTTOM = FOLD + HALF;
const CORNER = FOLD + (R - L) / 2;
/** How far the bottom strip reaches once folded up. */
const BRIM = CORNER - (BOTTOM - CORNER);

/**
 * The letter's text, as lines of no particular words: a date, a greeting,
 * three paragraphs and a sign-off. Each is [left, top, width].
 */
const TEXT: readonly (readonly [number, number, number])[] = (() => {
  const left = L + 62;
  const width = R - L - 124;
  const lines: [number, number, number][] = [];
  let y = TOP + 70;
  lines.push([left + width * 0.72, y, width * 0.28]);
  y += 62;
  lines.push([left, y, width * 0.22]);
  y += 44;
  for (const paragraph of [
    [1, 0.97, 1, 0.94, 0.62],
    [0.99, 1, 0.95, 1, 0.91, 0.44],
    [0.98, 1, 0.96, 0.7],
  ]) {
    for (const share of paragraph) {
      lines.push([left, y, width * share]);
      y += 29;
    }
    y += 22;
  }
  y += 8;
  lines.push([left, y, width * 0.2]);
  y += 40;
  lines.push([left, y, width * 0.32]);
  return lines;
})();
const TEXT_HEIGHT = 9;
const TEXT_RECTS: Polygon[] = TEXT.map(([x, y, w]) => [
  [x, y],
  [x + w, y],
  [x + w, y + TEXT_HEIGHT],
  [x, y + TEXT_HEIGHT],
]);

function shade(amount: number): string {
  const k = 1 - Math.max(0, Math.min(1, amount));
  return `rgb(${BLUE.map((c) => Math.round(c * k)).join(" ")})`;
}

function mix(a: Polygon, b: Polygon, t: number): Polygon {
  return a.map(([x, y], i) => [x + (b[i]![0] - x) * t, y + (b[i]![1] - y) * t] as const);
}

function path(points: Polygon): string {
  return `M ${points.map(([x, y]) => `${x.toFixed(1)} ${y.toFixed(1)}`).join(" L ")} Z`;
}

/** Seen from 2400 units away, around the icon's middle. */
function perspective([x, y]: Point, z: number): Point {
  const s = 2400 / (2400 - z);
  return [512 + (x - 512) * s, 512 + (y - 512) * s];
}

type Map = (points: Polygon) => Polygon;
const flat: Map = (points) => points;

/**
 * Turning by `angle` (0 to π) about the line from `a` to `b`; `toward` is 1
 * when it lifts toward the viewer, -1 when it goes behind.
 */
function turning(a: Point, b: Point, angle: number, toward: 1 | -1): Map {
  const [ux, uy] = [b[0] - a[0], b[1] - a[1]];
  const len = Math.hypot(ux, uy);
  const [dx, dy] = [ux / len, uy / len];
  return (points) =>
    points.map((p) => {
      const along = (p[0] - a[0]) * dx + (p[1] - a[1]) * dy;
      const foot: Point = [a[0] + along * dx, a[1] + along * dy];
      const [vx, vy] = [p[0] - foot[0], p[1] - foot[1]];
      const z = Math.hypot(vx, vy) * Math.sin(angle) * toward;
      return perspective([foot[0] + vx * Math.cos(angle), foot[1] + vy * Math.cos(angle)], z);
    });
}

/** How dark a turning flap is: darker while it stands up, then its resting shade. */
function flapShade(angle: number, rest: number): number {
  return (rest * (1 - Math.cos(angle))) / 2 + 0.22 * Math.sin(angle);
}

const EDGE = {
  stroke: "rgb(255 255 255 / 0.16)",
  strokeWidth: 3,
  strokeLinejoin: "round",
} as const;

/**
 * A piece of the sheet, drawn where `map` puts it. Facing the viewer
 * (`angle` under a right angle) it shows the letter's text, cut to its
 * outline.
 */
function Face({
  id,
  shape,
  map = flat,
  angle = 0,
  fill,
  filter,
}: {
  id: string;
  shape: Polygon;
  map?: Map;
  angle?: number;
  fill: string;
  filter?: string;
}) {
  const outline = path(map(shape));
  const text = angle < Math.PI / 2;
  return (
    <>
      <path d={outline} fill={fill} filter={filter} {...EDGE} />
      {text && (
        <>
          <clipPath id={`paper-boat-${id}`}>
            <path d={outline} />
          </clipPath>
          <g clipPath={`url(#paper-boat-${id})`} opacity={Math.cos(angle) * 0.4}>
            {TEXT_RECTS.map((rect) => (
              <path key={`${rect[0]![0]}:${rect[0]![1]}`} d={path(map(rect))} fill="#ffffff" />
            ))}
          </g>
        </>
      )}
    </>
  );
}

/**
 * The folding boat at `frame`. `beat(n)` is the frame of the end card's bar's
 * beat n (from 1); the paper comes in over the beat before it, and the boat
 * lands on beat 4.
 */
export function PaperBoat({
  frame,
  fps,
  beat,
}: {
  frame: number;
  fps: number;
  beat: (n: number) => number;
}) {
  // The sheet drops in, turning straight.
  const enter = spring({ frame: frame - beat(0), fps, config: { damping: 18, stiffness: 90 } });
  const back = interpolate(frame, [beat(1), beat(1.9)], [0, Math.PI], ease);
  const left = interpolate(frame, [beat(2), beat(2.6)], [0, Math.PI], ease);
  const right = interpolate(frame, [beat(2.25), beat(2.85)], [0, Math.PI], ease);
  const brim = interpolate(frame, [beat(3), beat(3.55)], [0, Math.PI], ease);
  // The hat opens into the boat, landing on beat 4 with a little give, while
  // the brim's bottom corners fold back behind it.
  const open = spring({
    frame: frame - beat(3.55),
    fps,
    config: { damping: 13, stiffness: 140 },
  });
  const tuck = interpolate(frame, [beat(3.55), beat(4.05)], [0, Math.PI], ease);

  const group = {
    opacity: Math.min(1, enter * 1.4),
    transformOrigin: "512px 512px",
    transform: `translateY(${(1 - enter) * -260}px) rotate(${(1 - enter) * -14}deg) scale(${0.85 + enter * 0.15})`,
  };

  // Before the corners fold: the sheet, its top half turning behind it.
  if (left === 0) {
    const bottom: Polygon = [
      [L, FOLD],
      [R, FOLD],
      [R, BOTTOM],
      [L, BOTTOM],
    ];
    const top: Polygon = [
      [L, TOP],
      [R, TOP],
      [R, FOLD],
      [L, FOLD],
    ];
    return (
      <g style={group}>
        {back < Math.PI && (
          <Face
            id="top"
            shape={top}
            map={turning([L, FOLD], [R, FOLD], back, -1)}
            angle={back}
            fill={shade(flapShade(back, 0.3))}
          />
        )}
        <Face id="bottom" shape={bottom} fill={shade(0)} />
      </g>
    );
  }

  // The corners, then the strip, then the opening. Folded, each corner is a
  // half of the hat (its point, the outer corner, the middle), and opens into a
  // half of the sail; the strip is the brim, and opens into the hull.
  const leftFlap: Polygon = [
    [512, FOLD],
    [L, CORNER],
    [L, FOLD],
  ];
  const rightFlap: Polygon = [
    [512, FOLD],
    [R, CORNER],
    [R, FOLD],
  ];
  const strip: Polygon = [
    [L, BOTTOM],
    [R, BOTTOM],
    [R, CORNER],
    [L, CORNER],
  ];
  const stripMap = turning([L, CORNER], [R, CORNER], brim, 1);
  // The body under the corners: the triangle they cover, and the strip until it folds.
  const body: Polygon = [
    [512, FOLD],
    [R, CORNER],
    [L, CORNER],
  ];

  if (open <= 0) {
    return (
      <g style={group}>
        <Face id="body" shape={body} fill={shade(0)} />
        {brim < Math.PI / 2 && (
          <Face
            id="strip"
            shape={strip}
            map={stripMap}
            angle={brim}
            fill={shade(flapShade(brim, 0))}
          />
        )}
        <Face
          id="right"
          shape={rightFlap}
          map={turning([512, FOLD], [R, CORNER], right, 1)}
          angle={right}
          fill={shade(flapShade(right, FAR_SHADE))}
        />
        <Face
          id="left"
          shape={leftFlap}
          map={turning([512, FOLD], [L, CORNER], left, 1)}
          angle={left}
          fill={shade(flapShade(left, NEAR_SHADE))}
        />
        {brim >= Math.PI / 2 && (
          <Face
            id="strip"
            shape={strip}
            map={stripMap}
            angle={brim}
            fill={shade(flapShade(brim, 0))}
            filter="url(#paper-boat-fold)"
          />
        )}
      </g>
    );
  }

  // Opening: the hat's halves narrow into the sail, and the brim's box moves to
  // the hull's while its bottom corners fold back behind it, about the lines
  // that become the hull's slanted sides.
  const nearSail = mix(
    [
      [512, FOLD],
      [L, CORNER],
      [512, CORNER],
    ],
    NEAR_SAIL,
    open,
  );
  const farSail = mix(
    [
      [512, FOLD],
      [R, CORNER],
      [512, CORNER],
    ],
    FAR_SAIL,
    open,
  );
  const top = BRIM + (HULL_TOP - BRIM) * open;
  const bottom = CORNER + (HULL_BOTTOM - CORNER) * open;
  // The fold lines keep the hull's slant from the start, scaled to the box's
  // height, so the corners are there to fold from the first frame.
  const inset = (HULL_INSET * (bottom - top)) / (HULL_BOTTOM - HULL_TOP);
  const hull: Polygon = [
    [L, top],
    [R, top],
    [R - inset, bottom],
    [L + inset, bottom],
  ];
  const leftCorner: Polygon = [
    [L, top],
    [L + inset, bottom],
    [L, bottom],
  ];
  const rightCorner: Polygon = [
    [R, top],
    [R, bottom],
    [R - inset, bottom],
  ];
  return (
    <g style={group}>
      <Face id="near" shape={nearSail} angle={Math.PI} fill={shade(NEAR_SHADE)} />
      <Face id="far" shape={farSail} angle={Math.PI} fill={shade(FAR_SHADE)} />
      {tuck < Math.PI && inset > 0 && (
        <>
          <Face
            id="tuck-left"
            shape={leftCorner}
            map={turning([L, top], [L + inset, bottom], tuck, -1)}
            angle={Math.PI}
            fill={shade(flapShade(tuck, 0.3))}
          />
          <Face
            id="tuck-right"
            shape={rightCorner}
            map={turning([R, top], [R - inset, bottom], tuck, -1)}
            angle={Math.PI}
            fill={shade(flapShade(tuck, 0.3))}
          />
        </>
      )}
      <Face id="hull" shape={hull} angle={Math.PI} fill={shade(0)} filter="url(#paper-boat-fold)" />
    </g>
  );
}

/** The hull's shadow over the sail, as in the icon. Put once inside the icon's `<svg>`. */
export function PaperBoatDefs() {
  return (
    <defs>
      <filter id="paper-boat-fold" x="-30%" y="-30%" width="160%" height="160%">
        <feDropShadow dx="0" dy="0" stdDeviation="12" floodColor="#000" floodOpacity="0.5" />
      </filter>
    </defs>
  );
}
