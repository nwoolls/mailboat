import { describe, expect, it } from "vitest";
import {
  accountsRoute,
  clientFileFromPaste,
  consoleUrl,
  currentStep,
  explainSignInError,
  explainSyncError,
  finishedForExistingAccounts,
  FRESH,
  gcloudCommands,
  isSyncing,
  makeProjectId,
  nextStage,
  shownStage,
  parseProgress,
  plainError,
  showContinueNote,
  showOnboarding,
  stepLinkLabel,
  stepsFor,
  toggleStep,
  type Flow,
} from "./onboarding";

describe("parseProgress", () => {
  it("starts fresh, and not started, with nothing saved", () => {
    expect(parseProgress(null)).toEqual(FRESH);
    expect(parseProgress("not json")).toEqual({ ...FRESH, started: true });
  });

  it("keeps what's valid and drops what isn't", () => {
    const p = parseProgress(
      JSON.stringify({
        stage: "accounts",
        route: "own",
        path: "gcloud",
        done: ["users", "publish", "nonsense", "branding"],
        projectId: "mail-abc123",
        finished: false,
      }),
    );
    expect(p).toEqual({
      stage: "accounts",
      route: "own",
      path: "gcloud",
      done: ["branding", "users"],
      projectId: "mail-abc123",
      finished: false,
      started: true,
    });
    expect(
      parseProgress(JSON.stringify({ stage: "x", route: "free", projectId: "BAD ID" })),
    ).toMatchObject({
      stage: "welcome",
      route: null,
      projectId: null,
    });
  });
});

describe("showOnboarding", () => {
  it("shows with no accounts until finished, and after the first until finished", () => {
    expect(showOnboarding(0, FRESH)).toBe(true);
    expect(showOnboarding(0, { ...FRESH, started: true })).toBe(true);
    expect(showOnboarding(1, { ...FRESH, started: true })).toBe(true);
    expect(showOnboarding(1, { ...FRESH, started: true, finished: true })).toBe(false);
  });

  it("stays out of the way once finished, even with every account removed", () => {
    expect(showOnboarding(0, { ...FRESH, started: true, finished: true })).toBe(false);
  });

  it("starts over after everything is deleted (the saved progress is gone)", () => {
    expect(showOnboarding(0, parseProgress(null))).toBe(true);
  });

  it("never shows to someone who had accounts before it existed", () => {
    expect(showOnboarding(2, FRESH)).toBe(false);
  });
});

describe("finishedForExistingAccounts", () => {
  it("records someone seen with accounts and no saved progress as past onboarding", () => {
    expect(finishedForExistingAccounts(1, FRESH)).toEqual({ finished: true });
    expect(finishedForExistingAccounts(3, FRESH)).toEqual({ finished: true });
  });

  it("leaves a first launch, a flow under way and a finished one alone", () => {
    expect(finishedForExistingAccounts(0, FRESH)).toBeNull();
    expect(finishedForExistingAccounts(1, { ...FRESH, started: true })).toBeNull();
    expect(finishedForExistingAccounts(2, { ...FRESH, started: true, finished: true })).toBeNull();
  });

  it("keeps someone who had accounts before onboarding existed out of it", () => {
    // Seen with accounts, then every account removed: no onboarding.
    const progress = { ...FRESH, ...finishedForExistingAccounts(2, FRESH), started: true };
    expect(showOnboarding(0, progress)).toBe(false);
  });
});

describe("the note that says you can continue", () => {
  const state = (accountId: number, status: string, lastSyncAt: number | null) =>
    ({ accountId, status, errorKind: null, errorMessage: null, lastSyncAt }) as never;

  it("counts an account as syncing until its first pass has finished", () => {
    expect(isSyncing(undefined)).toBe(true);
    expect(isSyncing(state(1, "syncing", null))).toBe(true);
    expect(isSyncing(state(1, "idle", null))).toBe(true);
    expect(isSyncing(state(1, "backoff", 5))).toBe(true);
    expect(isSyncing(state(1, "idle", 5))).toBe(false);
  });

  it("doesn't call a failed account syncing: it needs the person, not time", () => {
    expect(isSyncing(state(1, "error", null))).toBe(false);
    expect(isSyncing(state(1, "authError", null))).toBe(false);
  });

  it("shows while any account is still syncing, and goes once all are done", () => {
    const accounts = [{ id: 1 }, { id: 2 }];
    expect(showContinueNote(accounts, [state(1, "idle", 5), state(2, "syncing", null)])).toBe(true);
    expect(showContinueNote(accounts, [state(1, "idle", 5), state(2, "idle", 6)])).toBe(false);
    expect(showContinueNote([], [])).toBe(false);
  });
});

describe("nextStage", () => {
  const own = {
    configured: false,
    paidAvailable: false,
    licensed: false,
    route: null,
  };

  it("goes in order, past Google when a client is already set up", () => {
    expect(nextStage("welcome", own)).toBe("google");
    expect(nextStage("welcome", { ...own, configured: true })).toBe("accounts");
    expect(nextStage("google", own)).toBe("accounts");
    expect(nextStage("accounts", own)).toBe("yours");
    expect(nextStage("yours", own)).toBeNull();
  });

  it("asks the route only with the paid option", () => {
    const paid = { ...own, paidAvailable: true };
    expect(nextStage("welcome", paid)).toBe("route");
    expect(nextStage("route", { ...paid, route: "own" })).toBe("google");
    expect(nextStage("route", { ...paid, route: "own", configured: true })).toBe("accounts");
  });

  it("enters a key on the paid route unless a license is here", () => {
    const paid = { ...own, paidAvailable: true, route: "paid" as const };
    expect(nextStage("route", paid)).toBe("key");
    expect(nextStage("route", { ...paid, licensed: true })).toBe("accounts");
    expect(nextStage("key", paid)).toBe("accounts");
  });
});

describe("shownStage", () => {
  const at = (over: Partial<Flow & { accounts: number }>) => ({
    configured: false,
    paidAvailable: true,
    licensed: false,
    route: null,
    accounts: 0,
    ...over,
  });

  it("falls back to the Google Cloud setup without the paid option", () => {
    expect(shownStage("route", at({ paidAvailable: false }))).toBe("google");
    expect(shownStage("key", at({ paidAvailable: false }))).toBe("google");
    expect(shownStage("route", at({}))).toBe("route");
    expect(shownStage("accounts", at({ paidAvailable: false, configured: true }))).toBe("accounts");
  });

  it("shows the accounts stage only with what signing in needs", () => {
    // The paid route chosen, the license ended or never entered.
    expect(shownStage("accounts", at({ route: "paid" }))).toBe("key");
    expect(shownStage("accounts", at({ route: "paid", licensed: true }))).toBe("accounts");
    // A paid route saved in a build that has since lost the paid option.
    expect(shownStage("accounts", at({ route: "paid", paidAvailable: false }))).toBe("google");
    expect(shownStage("accounts", at({ route: "own" }))).toBe("google");
    expect(shownStage("accounts", at({ route: "own", configured: true }))).toBe("accounts");
    // Without the paid option and no route ever chosen, as before it.
    expect(shownStage("accounts", at({ paidAvailable: false }))).toBe("accounts");
    // Once an account is in, the stage stays: it shows that account.
    expect(shownStage("accounts", at({ route: "paid", accounts: 1 }))).toBe("accounts");
  });
});

describe("accountsRoute", () => {
  it("follows the accounts already here, as signing in does", () => {
    expect(accountsRoute([])).toBeNull();
    expect(accountsRoute([{ oauthClient: "paid" }])).toBe("paid");
    expect(accountsRoute([{ oauthClient: "default" }])).toBe("own");
    // The demo's accounts are on neither route.
    expect(accountsRoute([{ oauthClient: "demo" }])).toBeNull();
    expect(accountsRoute([{ oauthClient: "demo" }, { oauthClient: "paid" }])).toBe("paid");
  });
});

describe("guided steps", () => {
  it("walks the steps in order, the gcloud path skipping the first two", () => {
    expect(currentStep([], "guide")).toBe("project");
    expect(currentStep(["project"], "guide")).toBe("apis");
    expect(currentStep([], "gcloud")).toBe("branding");
    expect(currentStep(["project", "apis", "branding", "users", "client"], "guide")).toBeNull();
    expect(stepsFor("gcloud")).toEqual(["branding", "users", "client"]);
    expect(stepsFor("guide")).toHaveLength(5);
  });

  it("ticks and unticks, keeping the steps' order", () => {
    expect(toggleStep(["apis"], "project")).toEqual(["project", "apis"]);
    expect(toggleStep(["project", "apis"], "project")).toEqual(["apis"]);
  });

  it("opens each step's console page, on the project once known", () => {
    expect(consoleUrl("project", "p-123456")).toBe(
      "https://console.cloud.google.com/projectcreate",
    );
    expect(consoleUrl("apis", null)).toBe(
      "https://console.cloud.google.com/flows/enableapi?apiid=gmail.googleapis.com,people.googleapis.com,calendar-json.googleapis.com",
    );
    expect(consoleUrl("apis", "p-123456")).toMatch(
      /calendar-json\.googleapis\.com&project=p-123456$/,
    );
    expect(consoleUrl("users", "p-123456")).toBe(
      "https://console.cloud.google.com/auth/audience?project=p-123456",
    );
  });
});

describe("stepLinkLabel", () => {
  it("names the page each step opens", () => {
    expect(stepLinkLabel("users")).toBe("Open Test users");
    expect(stepLinkLabel("client")).toBe("Open Clients");
  });
});

describe("gcloud", () => {
  it("makes a valid project ID from the app's name", () => {
    const id = makeProjectId("Mail Boat!", () => 0.5);
    expect(id).toBe("mail-boat-iiiiii");
    expect(parseProgress(JSON.stringify({ projectId: id })).projectId).toBe(id);
    expect(makeProjectId("123", () => 0)).toBe("mail-000000");
  });

  it("creates the project and turns on all three APIs, in two commands", () => {
    // Two lines, because `&&` fails in Windows PowerShell 5.1 (owner, 2026-10-30).
    expect(gcloudCommands("mail-abc123", 'Ma"il')).toEqual([
      'gcloud projects create mail-abc123 --name="Mail"',
      "gcloud services enable gmail.googleapis.com people.googleapis.com calendar-json.googleapis.com --project=mail-abc123",
    ]);
  });
});

describe("clientFileFromPaste", () => {
  it("builds the file Google downloads, trimmed", () => {
    expect(JSON.parse(clientFileFromPaste(" id.apps.googleusercontent.com\n", " s "))).toEqual({
      installed: {
        client_id: "id.apps.googleusercontent.com",
        client_secret: "s",
        redirect_uris: ["http://localhost"],
      },
    });
  });
});

describe("messages", () => {
  it("drops Rust's category prefix", () => {
    expect(plainError(new Error("invalid input: This is a Web client."))).toBe(
      "This is a Web client.",
    );
    expect(plainError(new Error("network error: The server stopped answering."))).toBe(
      "The server stopped answering.",
    );
    expect(plainError("plain")).toBe("plain");
  });

  it("explains sign-in failures in terms of the Google steps", () => {
    expect(explainSignInError("token error: invalid_client: Unauthorized").step).toBe("client");
    expect(explainSignInError("Google returned: org_internal").message).toMatch(/External/);
    // A cancelled sign-in, and "Access blocked" (which only ever shows as the wait
    // running out): both point at Test users, never at publishing.
    for (const message of [
      "Google returned: access_denied",
      "sign-in required: sign-in timed out",
    ]) {
      const advice = explainSignInError(message);
      expect(advice.step).toBe("users");
      expect(advice.message).toMatch(/Test users/);
      expect(advice.message).not.toMatch(/publish/i);
    }
    // Rust's own plain message (a missing mail permission) is shown as it is.
    expect(explainSignInError("The app wasn't given permission to read your mail.")).toEqual({
      message: "The app wasn't given permission to read your mail.",
      step: null,
    });
  });

  it("explains a first sync the APIs or tick boxes stopped", () => {
    expect(
      explainSyncError("Google API error 403: Gmail API has not been used in project 1")?.step,
    ).toBe("apis");
    expect(explainSyncError("Request had insufficient authentication scopes.")?.message).toMatch(
      /Select all/,
    );
    expect(explainSyncError("network error: offline")).toBeNull();
    expect(explainSyncError(null)).toBeNull();
  });
});
