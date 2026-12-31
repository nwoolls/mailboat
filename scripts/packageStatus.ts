// Reads which version Homebrew and winget offer from GitHub's answers
// (`bun run downloads packages`, and each snapshot of the download stats).
import type { Packages } from "./downloadStats";

/** The version in the tap's cask, from GitHub's contents answer. */
export function caskVersion(answer: unknown): string | undefined {
  const content = (answer as { content?: string }).content ?? "";
  return Buffer.from(content, "base64")
    .toString("utf8")
    .match(/^\s*version "([^"]+)"/m)?.[1];
}

/** The newest version folder in winget's list for the package. */
export function newestVersion(answer: unknown): string | undefined {
  return (answer as { name: string; type: string }[])
    .filter((e) => e.type === "dir" && /^\d+(\.\d+)*$/.test(e.name))
    .map((e) => e.name)
    .toSorted((a, b) => b.localeCompare(a, "en", { numeric: true }))[0];
}

/** The newest open pull request that names the package, from GitHub's search answer. */
export function openPull(answer: unknown, id: string): Packages["wingetPull"] {
  const items = (answer as { items: { title: string; html_url: string; created_at: string }[] })
    .items;
  const pull = items
    .filter((i) => i.title.toLowerCase().includes(id.toLowerCase()))
    .toSorted((a, b) => b.created_at.localeCompare(a.created_at))[0];
  return pull && { title: pull.title, url: pull.html_url };
}

/** What `bun run downloads packages` prints. */
export function packageSummary(packages: Packages, latest: string | undefined): string {
  const version = latest?.replace(/^v/, "");
  const line = (name: string, offers: string | undefined, behind: string) =>
    `${name.padEnd(9)} ${offers ?? "couldn't be read"}${offers && version && offers !== version ? ` (${behind})` : ""}`;
  const pull = packages.wingetPull;
  return [
    line("Release", version, ""),
    line("Homebrew", packages.homebrew, "behind: run the tap's workflow"),
    line(
      "winget",
      packages.winget,
      pull ? "behind: a pull request is open" : "behind: submit it with komac update",
    ),
    ...(pull ? [`          ${pull.title}: ${pull.url}`] : []),
  ].join("\n");
}
