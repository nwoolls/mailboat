import { useState } from "react";
import { APP_NAME } from "../../../shared/lib/brand";
import type { Route } from "../model/onboarding";

/** What each route involves, point by point; each row compares directly. */
const POINTS: { paid: string; own: string }[] = [
  {
    paid: "Nothing to set up or maintain",
    own: "You maintain a Google Cloud project",
  },
  { paid: "Stays signed in", own: "Signed out by Google every 7 days" },
  {
    paid: "Any Gmail address, right away",
    own: "Each address added as a test user",
  },
  {
    paid: "Free for 14 days, then a subscription",
    own: "Free, with no subscription",
  },
  { paid: "Up to 3 computers", own: "Any number of computers" },
];

const BUTTON =
  "inline-flex h-9 items-center rounded-lg px-4 text-[14px] font-medium ring-1 ring-stroke hover:bg-selection-subtle";

/**
 * The route, chosen once after the welcome in a build with the paid option
 * (docs/PAID.md → Choosing a route): the app's own sign-in, verified by
 * Google, as a subscription, or the user's own Google Cloud project. Two
 * cards of equal weight whose points line up row by row, so the tradeoff
 * reads at a glance and neither is pushed.
 */
export function RouteStage({
  onChoose,
  onTrial,
}: {
  onChoose: (route: Route) => void;
  /**
   * Starts a trial: opens Polar's checkout, then asks for the key. None in
   * a build without the checkout's address, which only takes a key.
   */
  onTrial: (() => void) | null;
}) {
  const [involved, setInvolved] = useState(false);
  return (
    <div className="@container flex h-full flex-col items-center overflow-y-auto px-6 pt-6 pb-10">
      <h1 className="onb-rise text-center text-[24px] font-semibold tracking-tight">
        How should {APP_NAME} reach your Gmail?
      </h1>
      <p
        className="onb-rise mt-2 max-w-[32rem] text-center text-[14px] text-content/60"
        style={{ animationDelay: "60ms" }}
      >
        Either way, your mail goes straight from Google to this computer.
      </p>

      {/* Two columns when they fit, one under the other when they don't; the
          cards share their rows (subgrid), so each point stays level with
          the other card's even when a line wraps. */}
      <div
        className="onb-rise mt-8 grid w-full max-w-[52rem] grid-cols-1 gap-x-4 @[34rem]:grid-cols-2"
        style={{ animationDelay: "120ms" }}
      >
        <Card
          title="Sign in with Google"
          subtitle={`Uses ${APP_NAME}’s sign-in, verified by Google.`}
          points={POINTS.map((p) => p.paid)}
        >
          {onTrial ? (
            <>
              <button type="button" autoFocus className={BUTTON} onClick={onTrial}>
                Start free trial
              </button>
              <button
                type="button"
                className="text-[13px] text-accent hover:underline"
                onClick={() => onChoose("paid")}
              >
                I have a license key
              </button>
            </>
          ) : (
            <button type="button" autoFocus className={BUTTON} onClick={() => onChoose("paid")}>
              Enter a license key
            </button>
          )}
        </Card>
        <Card
          className="mt-4 @[34rem]:mt-0"
          title="Use your own Google credentials"
          subtitle="Uses credentials from your own Google Cloud project."
          points={POINTS.map((p) => p.own)}
        >
          <button type="button" className={BUTTON} onClick={() => onChoose("own")}>
            Set up my own project
          </button>
          <button
            type="button"
            aria-expanded={involved}
            className="text-[13px] text-accent hover:underline"
            onClick={() => setInvolved((v) => !v)}
          >
            What’s involved
          </button>
        </Card>
      </div>

      {involved && (
        <p className="onb-rise mt-4 max-w-[40rem] text-center text-[13px] leading-relaxed text-content/65">
          In Google Cloud’s console you create a project, turn on the APIs {APP_NAME} uses, set up
          its sign-in screen, add each Gmail address as a test user, and download the credentials.{" "}
          {APP_NAME} walks you through each step, with pictures.
        </p>
      )}

      <p
        className="onb-rise mt-6 max-w-[36rem] text-center text-[12px] text-content/55"
        style={{ animationDelay: "180ms" }}
      >
        {onTrial && "The trial needs no card. "}Polar sells the subscription; {APP_NAME} never sends
        Polar your mail or anything from your Google accounts.
      </p>
    </div>
  );
}

/**
 * One route's card: its title, subtitle, points and buttons each take a
 * row of the grid both cards share (8 rows: the 5 points' own subgrid
 * inside), so the two line up.
 */
function Card({
  title,
  subtitle,
  points,
  className = "",
  children,
}: {
  title: string;
  subtitle: string;
  points: string[];
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <section
      className={`row-span-8 grid grid-rows-subgrid rounded-2xl bg-background-raised p-6 ring-1 ring-stroke ${className}`}
    >
      <h2 className="text-[16px] font-semibold">{title}</h2>
      <p className="mt-1.5 text-[13px] text-content/60">{subtitle}</p>
      <ul className="row-span-5 mt-4 grid grid-rows-subgrid text-[13px] text-content/85">
        {points.map((point) => (
          <li
            key={point}
            className="flex min-h-[34px] items-center gap-2.5 border-t border-stroke py-1.5"
          >
            <span aria-hidden className="size-[5px] shrink-0 rounded-full bg-content/40" />
            {point}
          </li>
        ))}
      </ul>
      <div className="mt-5 flex min-h-9 flex-wrap items-center gap-x-4 gap-y-2">{children}</div>
    </section>
  );
}
