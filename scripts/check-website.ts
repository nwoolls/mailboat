// Checks the website in website/: every link, picture and file a page or
// style sheet names exists, nothing the Content Security Policy in
// website/_headers would block (inline scripts and styles, event-handler
// attributes, files from other servers), a policy no wider than the site's
// own files, and the basics each page needs. Every .html and .css file under
// website/ is read, folders included. The rules are in scripts/website.ts,
// where scripts/website.test.ts tests them (the security contact file,
// .well-known/security.txt, included). The policy is also checked against the
// code (scripts/policy.ts): the Google permissions and the defaults it states.
// And the version on the home page against package.json, for a stable
// version (versionChipProblems), and the trailers' length where they're
// linked against the videos in website/video/ (trailerLengthProblems).
// Run by `bun run check:website`, which `bun run check:web` includes.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import {
  checkSite,
  SECURITY_TXT_PATH,
  securityTxtDaysLeft,
  securityTxtProblems,
  type Pages,
  type Sheets,
  mp4DurationSeconds,
  trailerLengthProblems,
  versionChipProblems,
} from "./website";
import {
  behaviorProblems,
  claimProblems,
  parseScopes,
  POLICY_FOLDERS,
  POLICY_SOURCES,
  scopeProblems,
} from "./policy";

const root = new URL("../website/", import.meta.url).pathname;
const read = (name: string) =>
  existsSync(`${root}${name}`) ? readFileSync(`${root}${name}`, "utf8") : "";

const pages: Pages = {};
const sheets: Sheets = {};
for (const name of readdirSync(root, { recursive: true }) as string[]) {
  if (name.endsWith(".html")) pages[name] = read(name);
  else if (name.endsWith(".css")) sheets[name] = read(name);
}
if (!pages["index.html"]) {
  console.error("check:website: website/index.html is missing");
  process.exit(1);
}

const securityTxt = existsSync(`${root}${SECURITY_TXT_PATH}`)
  ? readFileSync(`${root}${SECURITY_TXT_PATH}`, "utf8")
  : undefined;

// The policy against the code: the Google permissions asked for, and the
// defaults and behavior it states (scripts/policy.ts).
const repoFile = (path: string) =>
  readFileSync(new URL(`../${path}`, import.meta.url).pathname, "utf8");
const policyChecks = (): string[] => {
  try {
    const policy = pages["privacy.html"] ?? "";
    const inFolders = POLICY_FOLDERS.flatMap((folder) =>
      readdirSync(new URL(`../${folder}`, import.meta.url).pathname, {
        recursive: true,
      })
        .map(String)
        .filter((name) => name.endsWith(".rs"))
        .map((name) => `${folder}${name}`),
    );
    const sources = Object.fromEntries(
      [...POLICY_SOURCES, ...inFolders].map((path) => [path, repoFile(path)]),
    );
    return [
      ...scopeProblems(parseScopes(repoFile("crates/core/src/auth/oauth.rs")), policy),
      ...claimProblems(policy, sources),
      ...behaviorProblems(policy, sources),
    ];
  } catch (e) {
    return [`policy: ${e instanceof Error ? e.message : String(e)}`];
  }
};

// The trailers' lengths, read from the videos themselves.
const trailerLengths = (): Record<string, number> => {
  const folder = `${root}video/`;
  if (!existsSync(folder)) return {};
  const lengths: Record<string, number> = {};
  for (const name of readdirSync(folder)) {
    if (!/^trailer[\w-]*\.mp4$/.test(name)) continue;
    const length = mp4DurationSeconds(new Uint8Array(readFileSync(`${folder}${name}`)));
    if (length !== undefined) lengths[name] = length;
  }
  return lengths;
};

const problems = [
  ...checkSite(pages, (path) => existsSync(`${root}${path}`), read("_headers"), sheets),
  ...securityTxtProblems(securityTxt),
  ...policyChecks(),
  // The home page's version against the app's (a stable release must match).
  ...versionChipProblems(pages["index.html"], JSON.parse(repoFile("package.json")).version),
  // The trailers' length, typed by hand where they're linked, against the videos.
  ...trailerLengthProblems(
    pages["index.html"],
    { "README.md": repoFile("README.md"), "docs/FEATURES.md": repoFile("docs/FEATURES.md") },
    trailerLengths(),
  ),
];

if (problems.length) {
  console.error(`check:website: ${problems.length} problem(s) in website/:`);
  for (const p of problems) console.error(`  ${p}`);
  process.exit(1);
}
const daysLeft = securityTxt === undefined ? undefined : securityTxtDaysLeft(securityTxt);
if (daysLeft !== undefined && daysLeft < 60) {
  console.warn(
    `check:website: ${SECURITY_TXT_PATH} expires in ${daysLeft} day(s): renew its Expires date (the check fails once it has passed)`,
  );
}
console.log(
  `check:website: ${Object.keys(pages).length} pages and ${Object.keys(sheets).length} style sheet(s) are sound`,
);
