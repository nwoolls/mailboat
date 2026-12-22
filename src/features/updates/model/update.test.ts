import { describe, expect, it } from "vitest";
import {
  canCheck,
  describeUpdate,
  pageVersion,
  percent,
  releaseNotesUrl,
  showNotice,
  type UpdateState,
  whatsNewSubtitle,
} from "./update";

const available: UpdateState = { kind: "available", version: "0.2.0" };

describe("what the About row says", () => {
  it("says each state in plain words", () => {
    expect(describeUpdate({ kind: "idle" })).toMatch(/not checked/i);
    expect(describeUpdate({ kind: "checking" })).toBe("Checking…");
    expect(describeUpdate({ kind: "upToDate" })).toBe("You have the latest version.");
    expect(describeUpdate(available)).toBe("Version 0.2.0 is available.");
    expect(describeUpdate({ kind: "failed", message: "No network." })).toBe("No network.");
  });

  it("says why an install failed, and that the update is still there", () => {
    expect(describeUpdate({ ...available, error: "The update failed." })).toBe(
      "Version 0.2.0 is available, but it couldn’t be installed: The update failed.",
    );
  });
});

describe("the download's progress", () => {
  it("is a whole percent, held between 0 and 100", () => {
    expect(percent(50, 200)).toBe(25);
    expect(percent(1, 3)).toBe(33);
    expect(percent(300, 200)).toBe(100);
    expect(percent(0, 200)).toBe(0);
  });

  it("is unknown until the size is", () => {
    expect(percent(50, null)).toBeNull();
    expect(percent(50, 0)).toBeNull();
  });
});

describe("pressing Check for updates", () => {
  it("is possible except while checking or installing", () => {
    expect(canCheck({ kind: "idle" })).toBe(true);
    expect(canCheck({ kind: "upToDate" })).toBe(true);
    expect(canCheck(available)).toBe(true);
    expect(canCheck({ kind: "failed", message: "x" })).toBe(true);
    expect(canCheck({ kind: "checking" })).toBe(false);
    expect(canCheck({ kind: "installing", version: "0.2.0", downloaded: 0, total: null })).toBe(
      false,
    );
  });
});

describe("the notice", () => {
  const none = new Set<string>();

  it("shows for an update, not for anything else", () => {
    expect(showNotice(available, none)).toBe(true);
    expect(showNotice({ kind: "idle" }, none)).toBe(false);
    expect(showNotice({ kind: "checking" }, none)).toBe(false);
    expect(showNotice({ kind: "upToDate" }, none)).toBe(false);
    expect(showNotice({ kind: "failed", message: "x" }, none)).toBe(false);
  });

  it("stays away for a version put off with Later, but not for a newer one", () => {
    expect(showNotice(available, new Set(["0.2.0"]))).toBe(false);
    expect(showNotice({ ...available, version: "0.3.0" }, new Set(["0.2.0"]))).toBe(true);
  });

  it("always shows while installing, even for a version put off", () => {
    const installing: UpdateState = {
      kind: "installing",
      version: "0.2.0",
      downloaded: 10,
      total: 100,
    };
    expect(showNotice(installing, new Set(["0.2.0"]))).toBe(true);
  });
});

describe("releaseNotesUrl", () => {
  const repo = "https://github.example/owner/app";
  it("is the version's release page", () => {
    expect(releaseNotesUrl(repo, "0.3.0")).toBe(`${repo}/releases/tag/v0.3.0`);
    expect(releaseNotesUrl(`${repo}/`, "0.3.0-beta.1")).toBe(`${repo}/releases/tag/v0.3.0-beta.1`);
  });
  it("covers every version the release tooling can tag (review)", () => {
    expect(releaseNotesUrl(repo, "0.3.1-beta-hotfix.1")).toBe(
      `${repo}/releases/tag/v0.3.1-beta-hotfix.1`,
    );
    expect(releaseNotesUrl(repo, "1.0.0-rc-1")).toBe(`${repo}/releases/tag/v1.0.0-rc-1`);
    expect(releaseNotesUrl(repo, "0.3.0-BETA.1")).toBe(`${repo}/releases/tag/v0.3.0-BETA.1`);
    // Build metadata's `+`, escaped in the address.
    expect(releaseNotesUrl(repo, "0.3.1+build.4")).toBe(`${repo}/releases/tag/v0.3.1%2Bbuild.4`);
  });
  it("is nothing for a version that isn't one", () => {
    for (const odd of ["", "latest", "0.3", "1.0.0/../../x", "1.0.0?q=1", "1.0.0 "])
      expect(releaseNotesUrl(repo, odd)).toBeNull();
  });
});

describe("pageVersion", () => {
  it("is the version, or for a beta the version it leads to", () => {
    expect(pageVersion("0.7.0")).toBe("0.7.0");
    expect(pageVersion("0.8.0-beta.2")).toBe("0.8.0");
    expect(pageVersion("1.0.0-rc.1+build.5")).toBe("1.0.0");
    expect(pageVersion("1.0.0+build.5")).toBe("1.0.0");
  });
  it("is nothing for a version that isn't one", () => {
    for (const odd of ["", "latest", "0.7", "v0.7.0", "0.7.0-", "0.7.0/../x", "0.7.0 "])
      expect(pageVersion(odd)).toBeNull();
  });
});

describe("whatsNewSubtitle", () => {
  it("says which version you have, and when this one is on offer", () => {
    expect(whatsNewSubtitle("0.7.0", false)).toBe("You have 0.7.0.");
    expect(whatsNewSubtitle("0.7.0", true)).toBe("Ready to install. You have 0.7.0.");
    expect(whatsNewSubtitle(undefined, true)).toBe("Ready to install.");
    expect(whatsNewSubtitle(undefined, false)).toBeNull();
  });
});
