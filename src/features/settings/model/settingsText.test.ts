import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseSync } from "vite";
import { expect, it } from "vitest";
import type { AiProvider, LicenseInfo, ProviderStatus } from "../../../platform/tauri/bindings";
import { statusLine, trainingNote } from "../../ai/model/providers";
import { REDUCED_MOTION_EFFECTS, reducedMotionIntro } from "../../emptyToys/model/reducedMotion";
import { TOYS } from "../../emptyToys/model/toys";
import { licenseStatus } from "../../license/model/license";
import { defaultMailAppRow } from "./mailApp";
import { openAtLoginRow } from "./openAtLogin";
import { SETTINGS_SECTIONS } from "./sections";

/**
 * The length of the help text in Settings (owner, 2026-12-27; Settings →
 * Privacy has its own test). The text is read from the source of every file
 * that uses the page's groups and rows (`controls.tsx`), so a new row is
 * covered without being listed here. Text a helper returns is listed below.
 */
const LONGEST = 110;
/** What a value only known when the app runs (a name, a date) counts as. */
const VALUE = "x".repeat(10);

type Node = { type: string; [key: string]: unknown };
const isNode = (v: unknown): v is Node =>
  typeof v === "object" && v !== null && typeof (v as Node).type === "string";

/** Every wording an expression can show: each side of a choice, in each combination. */
function wordings(node: Node | null | undefined): string[] {
  const all = (nodes: Node[]) =>
    nodes.reduce<string[]>((out, n) => out.flatMap((a) => wordings(n).map((b) => a + b)), [""]);
  if (!node) return [""];
  switch (node.type) {
    case "Literal":
      return [typeof node.value === "string" ? node.value : ""];
    case "JSXText":
      return [(node.value as string).replace(/\s*\n\s*/g, " ")];
    case "TemplateLiteral": {
      const quasis = node.quasis as { value: { cooked: string } }[];
      return (node.expressions as Node[]).reduce<string[]>(
        (out, e, i) =>
          out.flatMap((a) => wordings(e).map((b) => a + b + quasis[i + 1]!.value.cooked)),
        [quasis[0]!.value.cooked],
      );
    }
    case "BinaryExpression":
      return node.operator === "+" ? all([node.left as Node, node.right as Node]) : [VALUE];
    case "ConditionalExpression":
      return [...wordings(node.consequent as Node), ...wordings(node.alternate as Node)];
    case "LogicalExpression":
      return [
        ...(node.operator === "&&" ? [""] : wordings(node.left as Node)),
        ...wordings(node.right as Node),
      ];
    case "JSXFragment":
    case "JSXElement":
      return all(node.children as Node[]);
    case "JSXEmptyExpression":
      return [""];
    case "JSXExpressionContainer":
    case "ParenthesizedExpression":
      return wordings(node.expression as Node);
    default:
      return [VALUE];
  }
}

/** The texts in a file: each `description`, and each paragraph. */
function textsIn(file: string, source = readFileSync(file, "utf8")): string[] {
  const { program, errors } = parseSync(file, source);
  expect(errors, file).toEqual([]);
  const texts: string[] = [];
  const visit = (value: unknown) => {
    if (Array.isArray(value)) return value.forEach(visit);
    if (!isNode(value)) return;
    if (value.type === "JSXAttribute" && (value.name as Node).name === "description")
      texts.push(...wordings(value.value as Node));
    if (value.type === "JSXElement" && ((value.openingElement as Node).name as Node).name === "p")
      texts.push(...wordings(value));
    Object.values(value).forEach(visit);
  };
  visit(program);
  return texts.map((t) => t.replace(/\s+/g, " ").trim()).filter(Boolean);
}

/** Every file that builds a Settings page from its groups and rows. */
function settingsFiles(): string[] {
  const rows = /import \{[^}]*\b(Group|Row)\b[^}]*\} from "(\.|[^"]*settings\/ui)\/controls"/;
  return readdirSync("src/features", { recursive: true, encoding: "utf8" })
    .filter((f) => f.endsWith(".tsx") && !f.endsWith(".test.tsx"))
    .map((f) => join("src/features", f))
    .filter((f) => rows.test(readFileSync(f, "utf8")))
    .concat("src/features/ai/ui/WritingStyles.tsx"); // Draws its own row.
}

/** Text that comes from a helper rather than the page's own source. */
function helperTexts(): string[] {
  const platforms = ["mac", "windows", "linux"] as const;
  return [
    ...SETTINGS_SECTIONS.map((s) => s.description),
    ...TOYS.map((t) => t.description),
    ...REDUCED_MOTION_EFFECTS.map((e) => e.effect),
    ...platforms.flatMap((p) => [reducedMotionIntro(true, p), reducedMotionIntro(false, p)]),
    ...platforms.flatMap((p) =>
      [
        { kind: "this" } as const,
        { kind: "otherCopy", path: "/Applications/App.app" } as const,
        { kind: "other", name: "Mail" } as const,
        { kind: "none" } as const,
        { kind: "notInstalled" } as const,
        { kind: "unsupported" } as const,
      ].map((app) => defaultMailAppRow(app, p).description),
    ),
    openAtLoginRow({ kind: "needsApproval" })?.description ?? "",
    ...(["apple", "chatgpt", "claude"] as AiProvider[]).flatMap((provider) =>
      (["ready", "signedOut", "notInstalled"] as const).flatMap((state) => [
        statusLine({ provider, state } as ProviderStatus, true),
        statusLine({ provider, state } as ProviderStatus, false),
      ]),
    ),
    ...(["active", "unverified", "refused", "ended", "endedRefused", "none"] as const).flatMap(
      (state) => {
        const info = { state, until: 0, checkedAt: 0 } as LicenseInfo;
        return [licenseStatus(info, 0, true).text, licenseStatus(info, 0, false).text];
      },
    ),
    trainingNote(["claude"]) ?? "",
    trainingNote(["chatgpt", "claude"]) ?? "",
  ];
}

it("reads each way of writing a description", () => {
  const texts = (description: string) => textsIn("a.tsx", `<Row description=${description} />`);
  expect(texts('"One."')).toEqual(["One."]);
  expect(texts('{"One. " + "Two."}')).toEqual(["One. Two."]);
  expect(texts("{`One ${name}.`}")).toEqual([`One ${VALUE}.`]);
  expect(texts('{on ? "One." : "Two."}')).toEqual(["One.", "Two."]);
  expect(texts('{<>One.{on && " Two."}</>}')).toEqual(["One.", "One. Two."]);
});

// When this fails, shorten the text or leave it out: say only what the label
// and the control don't. Don't raise the limits.
it("keeps every text in Settings to two short sentences", () => {
  const files = settingsFiles();
  expect(files.length).toBeGreaterThan(5);
  const tooLong = [...files.flatMap((f) => textsIn(f)), ...helperTexts()].filter(
    (t) => t.length > LONGEST || (t.match(/[.!?](\s|$)/g)?.length ?? 0) > 2,
  );
  expect([...new Set(tooLong)]).toEqual([]);
});
