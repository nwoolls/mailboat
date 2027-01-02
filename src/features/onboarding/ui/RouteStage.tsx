import { useEffect, useRef, useState } from "react";
import { APP_NAME } from "../../../shared/lib/brand";
import { AdvancedIcon, CheckIcon, PrivacyIcon } from "../../../shared/ui/icons";
import { BUILT_IN_ICON } from "../../settings/model/appIcon";
import { previewFor } from "../../settings/ui/AppIconPicker";
import type { LicensePrice } from "../../../platform/tauri/bindings";
import { STORE_NAME } from "../../../platform/tauri/bindings";
import type { Route } from "../model/onboarding";

/**
 * What each route involves, point by point; each row compares directly, and
 * `wins` says which side the row favors (a tick there, a dot on the other).
 */
const pointsFor = (price: LicensePrice | null): { paid: string; own: string; wins: Route }[] => [
  {
    paid: "Nothing to set up or maintain",
    own: "You create and look after the project",
    wins: "paid",
  },
  { paid: "Stays signed in", own: "Signed out by Google every 7 days", wins: "paid" },
  {
    paid: "Any Gmail address, right away",
    own: "Each address added as a test user",
    wins: "paid",
  },
  {
    // With a price, the top of each card says what it costs.
    paid: price ? "Free for 14 days, no card needed" : "Free for 14 days, then a subscription",
    own: price ? "No subscription" : "Free, with no subscription",
    wins: "own",
  },
  { paid: "Up to 3 computers", own: "Any number of computers", wins: "own" },
];

export const BUTTON =
  "flex h-9 w-full items-center justify-center rounded-lg text-[14px] font-medium";
export const PRIMARY = `${BUTTON} bg-accent text-white hover:brightness-110`;
export const SECONDARY = `${BUTTON} ring-1 ring-stroke hover:bg-selection-subtle`;
export const LINK = "text-[13px] text-accent hover:underline";

/**
 * The route, chosen once after the welcome in a build with the paid option
 * (docs/PAID.md → Choosing a route): the app's own sign-in, verified by
 * Google, as a subscription, or the user's own Google Cloud project. Two
 * cards whose points line up row by row, so the tradeoff reads at a
 * glance. The paid card is lit and its button filled, the quiet way to
 * show it's the easy one; the other card says plainly what it wins.
 */
export function RouteStage({
  price,
  onChoose,
  onTrial,
}: {
  /** What the subscription costs, when this build knows. */
  price: LicensePrice | null;
  onChoose: (route: Route) => void;
  /**
   * Starts a trial: opens the store's checkout, then asks for the key. None in
   * a build without the checkout's address, which only takes a key.
   */
  onTrial: (() => void) | null;
}) {
  const [involved, setInvolved] = useState(false);
  // The first button takes focus without scrolling to it: in a short
  // window, focusing it as the screen opened scrolled to the bottom.
  const first = useRef<HTMLButtonElement>(null);
  useEffect(() => first.current?.focus({ preventScroll: true }), []);
  // Below the cards, the explanation can open out of sight in a short
  // window: it's brought into view as it opens.
  const explained = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (!involved) return;
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    explained.current?.scrollIntoView({ block: "nearest", behavior: still ? "auto" : "smooth" });
  }, [involved]);
  return (
    <div className="flex h-full flex-col items-center overflow-y-auto px-6 pt-8 pb-10">
      <img
        src={previewFor(BUILT_IN_ICON)}
        alt=""
        draggable={false}
        className="onb-rise size-14 shrink-0 drop-shadow-lg"
      />
      <h1 className="onb-rise mt-4 text-center text-[24px] font-semibold tracking-tight">
        How should {APP_NAME} reach your Gmail?
      </h1>
      <p
        className="onb-rise mt-2 max-w-[32rem] text-center text-[14px] text-content/60"
        style={{ animationDelay: "60ms" }}
      >
        Either way, your mail goes straight from Google to this computer.
      </p>

      <RouteCards
        price={price}
        className="onb-rise mt-8 max-w-[52rem]"
        style={{ animationDelay: "120ms" }}
        paid={
          onTrial ? (
            <>
              <button type="button" ref={first} className={PRIMARY} onClick={onTrial}>
                Start free trial
              </button>
              <button type="button" className={LINK} onClick={() => onChoose("paid")}>
                I have a license key
              </button>
            </>
          ) : (
            <button type="button" ref={first} className={PRIMARY} onClick={() => onChoose("paid")}>
              Enter a license key
            </button>
          )
        }
        own={
          <>
            <button type="button" className={SECONDARY} onClick={() => onChoose("own")}>
              Set up my own project
            </button>
            <button
              type="button"
              aria-expanded={involved}
              aria-controls="route-involved"
              className={LINK}
              onClick={() => setInvolved((v) => !v)}
            >
              What’s involved
            </button>
          </>
        }
      />

      {/* Kept in the page while closed, so the link's aria-controls always
          names it. */}
      <p
        id="route-involved"
        ref={explained}
        hidden={!involved}
        className="onb-rise mt-4 max-w-[40rem] text-center text-[13px] leading-relaxed text-content/65"
      >
        In Google Cloud’s console you create a project, turn on the APIs {APP_NAME} uses, set up its
        sign-in screen, add each Gmail address as a test user, and download the credentials.{" "}
        {APP_NAME} walks you through each step, with pictures.
      </p>

      <p
        className="onb-rise mt-6 max-w-[36rem] text-center text-[12px] text-content/55"
        style={{ animationDelay: "180ms" }}
      >
        {onTrial && !price && "The trial needs no card. "}
        {STORE_NAME} sells the subscription; {APP_NAME} never sends {STORE_NAME} your mail or
        anything from your Google accounts.
      </p>
    </div>
  );
}

/**
 * The two routes' cards side by side when they fit, one under the other
 * when they don't (the container's width decides, not the window's); the
 * cards share their rows (subgrid), so each point stays level with the
 * other card's even when a line wraps. With `inUse`, the own route's card
 * says it's the one in use (Settings → Subscription on that route), or, with
 * `unfinished`, that the accounts are still switching to it. With `price`,
 * the top of each card says what it costs.
 */
export function RouteCards({
  price,
  paid,
  own,
  inUse = false,
  unfinished = false,
  licensed = false,
  className = "",
  style,
}: {
  price: LicensePrice | null;
  paid: React.ReactNode;
  own: React.ReactNode;
  inUse?: boolean;
  unfinished?: boolean;
  /** A license is here already, so there's nothing left to subscribe to. */
  licensed?: boolean;
  className?: string;
  style?: React.CSSProperties;
}) {
  const rows = pointsFor(price);
  return (
    <div className={`@container w-full ${className}`} style={style}>
      <div className="grid grid-cols-1 gap-x-4 @[34rem]:grid-cols-2">
        <Card
          lit
          icon={<PrivacyIcon size={18} />}
          title={licensed ? "Your subscription" : "Subscribe"}
          subtitle="Sign in with Google, and you’re done."
          time="No setup"
          cost={
            price && (
              <>
                <span className="text-[15px] font-semibold">{price.monthly} a month</span>{" "}
                <span className="text-content/60">or {price.yearly} a year</span>
              </>
            )
          }
          points={rows.map((p) => ({ text: p.paid, wins: p.wins === "paid" }))}
        >
          {paid}
        </Card>
        <Card
          className="mt-4 @[34rem]:mt-0"
          icon={<AdvancedIcon size={18} />}
          title={inUse ? "Your own Google Cloud project" : "Use your own Google Cloud project"}
          subtitle="Google Cloud is Google’s service for developers."
          time={!inUse ? "About 10 minutes to set up" : unfinished ? "Switching" : "In use"}
          cost={price && <span className="text-[15px] font-semibold">Free</span>}
          current={inUse && !unfinished}
          points={rows.map((p) => ({ text: p.own, wins: p.wins === "own" }))}
        >
          {own}
        </Card>
      </div>
    </div>
  );
}

/**
 * One route's card: its header, time and cost, points and buttons each take a row
 * of the grid both cards share (8 rows: the 5 points' own subgrid inside),
 * so the two line up. A lit card has the accent's edge, wash and glow.
 */
function Card({
  lit = false,
  icon,
  title,
  subtitle,
  time,
  cost,
  points,
  current = false,
  className = "",
  children,
}: {
  lit?: boolean;
  /** The route in use: its badge is green. */
  current?: boolean;
  icon: React.ReactNode;
  title: string;
  subtitle: string;
  time: string;
  /** What the route costs, across from its time. */
  cost: React.ReactNode;
  points: { text: string; wins: boolean }[];
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <section
      className={`row-span-8 grid grid-rows-subgrid rounded-2xl p-6 ring-1 ${
        lit
          ? "bg-linear-to-b from-accent/10 via-accent/[0.03] to-background-raised shadow-[0_18px_40px_-14px_color-mix(in_srgb,var(--color-accent)_40%,transparent)] ring-accent/60"
          : "bg-background-raised ring-stroke"
      } ${className}`}
    >
      <div className="flex items-start gap-3 self-start">
        <span
          aria-hidden
          className={`flex size-9 shrink-0 items-center justify-center rounded-[10px] ${
            lit ? "bg-accent/15 text-accent" : "bg-selection text-content/70"
          }`}
        >
          {icon}
        </span>
        <div className="min-w-0">
          <h2 className="text-[16px] font-semibold">{title}</h2>
          <p className="mt-0.5 text-[13px] text-content/60">{subtitle}</p>
        </div>
      </div>
      <div className="mt-4 flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
        <p
          className={`flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
            current
              ? "bg-[hsl(145_55%_45%/0.14)] text-content/80"
              : lit
                ? "bg-accent/15 text-accent"
                : "bg-selection text-content/65"
          }`}
        >
          {current && <span aria-hidden className="size-1.5 rounded-full bg-[hsl(145_55%_45%)]" />}
          {time}
        </p>
        {cost && <p className="text-[13px]">{cost}</p>}
      </div>
      <ul className="row-span-5 mt-4 grid grid-rows-subgrid text-[13px] text-content/85">
        {points.map((point) => (
          <li
            key={point.text}
            className="flex min-h-[34px] items-center gap-2.5 border-t border-stroke py-1.5"
          >
            <span
              aria-hidden
              className={`flex w-4 shrink-0 justify-center ${lit ? "text-accent" : "text-content/55"}`}
            >
              {point.wins ? (
                <CheckIcon size={15} strokeWidth={2.2} />
              ) : (
                <span className="size-[5px] rounded-full bg-current opacity-70" />
              )}
            </span>
            {point.text}
          </li>
        ))}
      </ul>
      <div className="mt-5 flex flex-col items-center gap-2.5">{children}</div>
    </section>
  );
}
