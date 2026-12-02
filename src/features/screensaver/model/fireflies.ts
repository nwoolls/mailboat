import {
  blend,
  clamp,
  type FrameResult,
  ink,
  type Pointer,
  type Scene,
  type SceneSetup,
  SLOT,
} from "./scene";

/**
 * Fireflies at dusk. They drift and blink, and nudge each other's timing
 * whenever one flashes, so the swarm slowly falls into step. They drift
 * towards the pointer. Every so often they gather into the app icon's boat above
 * the icon, glow there a few seconds (the icon nods), and scatter again: each
 * flies out to a new spot anywhere in the area and wanders around it.
 */

/**
 * A fly: where it is and goes, the spot it roams around (`hx`, `hy`, as a
 * share of the area's width and height, so a resize moves it along), where
 * it is in its flash cycle, and how far away (0 near, 1 far).
 */
export type Fly = {
  x: number;
  y: number;
  hx: number;
  hy: number;
  vx: number;
  vy: number;
  phase: number;
  rate: number;
  far: number;
};

const COUNT = 38;
const NUDGE = 0.07;
const REACH = 45;
const GATHER_EVERY = 45;
const GATHER_SECONDS = 9;
/** Seconds the farthest fly may take to reach the boat, at most. */
const GATHER_TRIP = 4;
/** Seconds the flies take to fly back out to their spots after the boat. */
const SCATTER_SECONDS = 6;
/** How strongly a wandering fly is pulled back to its spot. */
const HOME_PULL = 0.05;

export class FireflyScene implements Scene {
  readonly flies: Fly[] = [];
  private t = 0;
  private gatherAt = GATHER_EVERY * 0.6;
  private nodded = false;
  /** When the flies stop flying out to their new spots after the boat. */
  private scatterUntil = 0;
  /** How fast the flies may fly to the boat: quicker when it's far. */
  private gatherMax = 60;
  /** Scratch for the glows' light, one per cell. */
  private light = new Float32Array(0);
  /** Points of the boat, one per fly, while they gather. */
  private targets: { x: number; y: number }[] | null = null;

  /** How many flies (the Toybox's styles can ask for fewer or more). */
  readonly count: number;
  /**
   * How often they flash, as a share of their usual pace (about one flash
   * every two seconds each); the Toybox's styles set it from their dials.
   */
  pace = 1;

  constructor(
    private s: SceneSetup,
    count = COUNT,
  ) {
    this.count = Math.max(1, Math.round(count));
    const { cols, rows, rng } = s;
    for (let i = 0; i < this.count; i++) {
      const x = rng() * cols;
      const y = rng() * rows;
      this.flies.push({
        x,
        y,
        hx: x / cols,
        hy: y / rows,
        vx: 0,
        vy: 0,
        phase: rng(),
        rate: 0.45 + rng() * 0.1,
        far: rng(),
      });
    }
  }

  /** Seconds since it started. */
  get time(): number {
    return this.t;
  }

  /** The grid it flies in, in cells. */
  get size(): { cols: number; rows: number } {
    return { cols: this.s.cols, rows: this.s.rows };
  }

  /**
   * Carries on in a resized area (`setup`): the flies stay where they are,
   * in cells from the top left (kept inside it as they move), the spots
   * they roam around stretch with it, and a boat being formed re-forms
   * above the icon where it is now.
   */
  resize(setup: SceneSetup) {
    this.s = setup;
    if (this.targets) this.gatherTo(logoPoints(setup, this.count));
  }

  /**
   * Sends the flies to the boat's points, fast enough that the farthest
   * gets there in `GATHER_TRIP` seconds however big the area is.
   */
  private gatherTo(targets: { x: number; y: number }[]) {
    this.targets = targets;
    const far = this.flies.reduce(
      (m, f, i) => Math.max(m, Math.hypot(targets[i]!.x - f.x, targets[i]!.y - f.y)),
      0,
    );
    this.gatherMax = Math.max(60, far / GATHER_TRIP);
  }

  get gathering(): boolean {
    return this.targets !== null;
  }

  frame(dt: number, pointer: Pointer): FrameResult {
    const { s } = this;
    const { cols, rows, rng } = s;
    this.t += dt;
    let nod = false;
    if (!this.targets && this.t >= this.gatherAt) {
      this.gatherTo(logoPoints(s, this.count));
      this.nodded = false;
    } else if (this.targets && this.t >= this.gatherAt + GATHER_SECONDS) {
      this.targets = null;
      this.gatherAt = this.t + GATHER_EVERY;
      this.scatterUntil = this.t + SCATTER_SECONDS;
      // Each fly picks a new spot anywhere in the area and flies out to it,
      // so the swarm spreads out again as it was before the boat.
      for (const f of this.flies) {
        f.hx = rng();
        f.hy = rng();
        f.vx = (rng() - 0.5) * 45;
        f.vy = (rng() - 0.5) * 45;
      }
    }
    const scattering = !this.targets && this.t < this.scatterUntil;
    const flashed: Fly[] = [];
    this.flies.forEach((f, i) => {
      f.phase += f.rate * this.pace * dt;
      if (f.phase >= 1) {
        f.phase -= 1;
        flashed.push(f);
      }
      let ax = (rng() - 0.5) * 27;
      let ay = (rng() - 0.5) * 27;
      const target = this.targets?.[i];
      const hx = clamp(f.hx * cols, 2, cols - 3);
      const hy = clamp(f.hy * rows, 2, rows - 3);
      if (target) {
        ax = (target.x - f.x) * 6 - f.vx * 3;
        ay = (target.y - f.y) * 6 - f.vy * 3;
      } else if (scattering) {
        ax += (hx - f.x) * 1.2 - f.vx * 1.5;
        ay += (hy - f.y) * 1.2 - f.vy * 1.5;
      } else {
        ax += (hx - f.x) * HOME_PULL;
        ay += (hy - f.y) * HOME_PULL;
      }
      if (!target && !scattering && pointer) {
        const dx = pointer.x - f.x;
        const dy = pointer.y - f.y;
        const d = Math.hypot(dx, dy);
        if (d < 105 && d > 6) {
          ax += (dx / d) * 9;
          ay += (dy / d) * 9;
        }
      }
      f.vx = (f.vx + ax * dt) * 0.98;
      f.vy = (f.vy + ay * dt) * 0.98;
      const max = target ? this.gatherMax : scattering ? 45 : 10;
      const sp = Math.hypot(f.vx, f.vy);
      if (sp > max) {
        f.vx *= max / sp;
        f.vy *= max / sp;
      }
      f.x = clamp(f.x + f.vx * dt, 2, cols - 3);
      f.y = clamp(f.y + f.vy * dt, 2, rows - 3);
    });
    // A flash pulls nearby flies' timing forward: they drift into step.
    for (const a of flashed)
      for (const b of this.flies)
        if (b !== a && Math.hypot(a.x - b.x, a.y - b.y) < REACH)
          b.phase = Math.min(0.999, b.phase + NUDGE);
    if (this.targets && !this.nodded) {
      const off = this.flies.reduce(
        (n, f, i) => n + Math.hypot(f.x - this.targets![i]!.x, f.y - this.targets![i]!.y),
        0,
      );
      if (off / this.count < 2.2) {
        this.nodded = true;
        nod = true;
      }
    }
    return { nod };
  }

  /**
   * How bright a fly is now, 0 to 1: a flash that swells quickly and fades,
   * then dark. Gathered in the boat, they glow steadily, shimmering a little.
   */
  glow(f: Fly): number {
    if (this.targets) return 0.75 + 0.25 * Math.sin(this.t * 3 + f.x);
    if (f.phase < 0.05) return f.phase / 0.05;
    return Math.max(0, 1 - (f.phase - 0.05) * 2.6) ** 1.5;
  }

  /**
   * Each lit fly casts a round glow that fades smoothly into the dusk,
   * smaller and dimmer the farther away it is; where glows overlap their
   * light adds up. The glow runs from the accent at its rim to a pale
   * accent at its heart. Between flashes a fly is a barely seen speck.
   */
  draw(out: Uint8Array, opacity: Uint8Array) {
    out.fill(0);
    const { cols, rows } = this.s;
    if (this.light.length !== cols * rows) this.light = new Float32Array(cols * rows);
    const light = this.light;
    light.fill(0);
    for (const f of this.flies) {
      const b = this.glow(f);
      const near = 1 - f.far * 0.45;
      if (b < 0.04) {
        const x = Math.round(f.x);
        const y = Math.round(f.y);
        if (x >= 0 && x < cols && y >= 0 && y < rows && !out[y * cols + x]) {
          out[y * cols + x] = ink(SLOT.mid, 0);
          opacity[y * cols + x] = Math.round(110 * near);
        }
        continue;
      }
      const reach = (3 + 9 * b) * near;
      for (let y = Math.floor(f.y - reach); y <= Math.ceil(f.y + reach); y++)
        for (let x = Math.floor(f.x - reach); x <= Math.ceil(f.x + reach); x++) {
          if (x < 0 || x >= cols || y < 0 || y >= rows) continue;
          const d = Math.hypot(x - f.x, y - f.y) / reach;
          if (d >= 1) continue;
          light[y * cols + x]! += (1 - d) ** 1.9 * b * near;
        }
    }
    for (let i = 0; i < light.length; i++) {
      const g = light[i]!;
      if (g < 0.03) continue;
      // Never quite white, so the heart still shows on a light background.
      out[i] = blend(SLOT.accent, SLOT.bright, Math.min(0.6, (g - 0.3) * 0.9));
      opacity[i] = Math.round(Math.min(1, g * 1.5) * 255);
    }
  }
}

/**
 * `n` points evenly around the app icon's paper boat (the hull and the
 * sail rising from it), centred above the icon box, or high in the area
 * without one.
 */
export function logoPoints(s: SceneSetup, n: number): { x: number; y: number }[] {
  const w = Math.min(66, s.cols * 0.5);
  const h = w * 0.8;
  const cx = s.icon ? (s.icon.x0 + s.icon.x1) / 2 : s.cols / 2;
  const bottom = s.icon ? s.icon.y0 - 12 : s.rows * 0.4;
  const top = Math.max(3, bottom - h);
  // The outline in the icon's own units (design/icon/app-icon.svg, the
  // boat 684 wide and 468 high), scaled into the box.
  const at = (x: number, y: number) =>
    [cx - w / 2 + ((x - 170) / 684) * w, top + ((y - 282) / 468) * (bottom - top)] as const;
  const path = [
    at(170, 570),
    at(360.5, 570),
    at(512, 282),
    at(663.5, 570),
    at(854, 570),
    at(709, 750),
    at(315, 750),
    at(170, 570),
  ] as const;
  const lengths = path.slice(1).map((p, i) => Math.hypot(p[0] - path[i]![0], p[1] - path[i]![1]));
  const total = lengths.reduce((a, b) => a + b, 0);
  const out: { x: number; y: number }[] = [];
  for (let k = 0; k < n; k++) {
    // A closed outline: spread around it, so the last point isn't the first.
    let d = (k / n) * total;
    let seg = 0;
    while (seg < lengths.length - 1 && d > lengths[seg]!) d -= lengths[seg++]!;
    const a = path[seg]!;
    const b = path[seg + 1]!;
    const t = d / lengths[seg]!;
    out.push({ x: a[0] + (b[0] - a[0]) * t, y: a[1] + (b[1] - a[1]) * t });
  }
  return out;
}
