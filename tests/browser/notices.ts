import type { NoticePackage, Notices } from "../../src/platform/tauri/bindings";

/**
 * Made-up notices for Settings → General → Open-source licenses
 * (`third_party_notices`): enough packages that the list scrolls, one with
 * two license texts, one without a license file, and the last package
 * sharing a text with the first ones, so "Same text" has to scroll to it;
 * and one with alpha-crate's two texts.
 * The license openings are the licenses' own public wording.
 */
/** Made-up lines that make a text long enough to scroll, as real ones are. */
const LONG = Array.from({ length: 120 }, (_, i) => `\nMade-up section ${i + 1}.`).join("");
const MIT = (holder: string) =>
  `MIT License\n\nCopyright (c) 2026 ${holder}\n\nPermission is hereby granted, free of charge, to any person obtaining a copy\nof this made-up software.\n${LONG}`;
const APACHE = `                              Apache License\n                        Version 2.0, January 2004\n\nA made-up stand-in for the Apache License's text.\n${LONG}`;

const pkg = (name: string, texts: number[], extra: Partial<NoticePackage> = {}): NoticePackage => ({
  name,
  version: "1.0.0",
  kind: "rust",
  license: "Apache-2.0",
  repository: `https://example.com/${name}`,
  note: null,
  texts,
  ...extra,
});

const fillers = Array.from({ length: 40 }, (_, i) =>
  pkg(`filler-crate-${String(i + 1).padStart(2, "0")}`, [1]),
);

export const NOTICES: Notices = {
  title: "Third-party notices for App 0.1.0 (aarch64-apple-darwin)",
  intro:
    "App is free software, under the GNU General Public License, version 3 only. It is built with the open-source packages listed below.",
  texts: [MIT("Example Authors"), APACHE, "ISC License\n\nThe ISC standard text."],
  packages: [
    pkg("@example/icons", [0], { kind: "javascript", license: "MIT" }),
    pkg("alpha-crate", [0, 1], { version: "0.4.1", license: "MIT OR Apache-2.0" }),
    ...fillers,
    pkg("zeta-js", [2], {
      kind: "javascript",
      version: "3.1.0",
      license: "ISC",
      repository: null,
      note: "No license file in the package: the standard text of ISC; authors: Jordan Park",
    }),
    // MIT then Apache, as alpha-crate: a jump from alpha-crate's Apache text
    // must open it on Apache, its second.
    pkg("omega-dual", [0, 1], { license: "MIT OR Apache-2.0" }),
    // Two versions of one package under the same text: "Same text" says which.
    pkg("twin-crate", [0], { license: "MIT" }),
    pkg("twin-crate", [0], { version: "2.0.0", license: "MIT" }),
    pkg("zz-last-crate", [0], { license: "MIT" }),
  ],
};
