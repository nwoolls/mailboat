import { describe, expect, it } from "vitest";
import type { Notices } from "../../../platform/tauri/bindings";
import {
  counts,
  licenseName,
  licenseTexts,
  OTHER_TEXT,
  plural,
  searchPackages,
  searchTexts,
  sharing,
  tabLabels,
} from "./licenses";

// Made-up packages; the license openings are the licenses' own public wording.
const MIT =
  "MIT License\n\nCopyright (c) 2026 Example Authors\n\nPermission is hereby granted, free of charge, to any person obtaining a copy";
const APACHE =
  "                              Apache License\n                        Version 2.0, January 2004\n";
const notices: Notices = {
  title: "Third-party notices for App 1.2.3 (aarch64-apple-darwin)",
  intro: "App is free software.",
  texts: [MIT, APACHE, "Copyright (c) 2026 Beta Authors\n\nSome note about this crate."],
  packages: [
    {
      name: "@example/icons",
      version: "1.0.0",
      kind: "javascript",
      license: "MIT",
      repository: null,
      note: null,
      texts: [0],
    },
    {
      name: "alpha-crate",
      version: "0.4.1",
      kind: "rust",
      license: "MIT OR Apache-2.0",
      repository: "https://example.com/alpha",
      note: null,
      texts: [0, 1],
    },
    {
      name: "beta-crate",
      version: "2.0.0",
      kind: "rust",
      license: "BSD-3-Clause",
      repository: null,
      note: null,
      texts: [2],
    },
  ],
};

describe("licenseName", () => {
  it("names a license by its title or its opening sentence", () => {
    expect(licenseName(MIT)).toBe("MIT License");
    expect(licenseName(APACHE)).toBe("Apache License 2.0");
    // The short licenses open with a copyright line; their first sentence may wrap anywhere.
    expect(
      licenseName(
        "Copyright (c) 2026 Jordan Park\n\nPermission is hereby granted, free of charge, to any\nperson obtaining a copy of this software",
      ),
    ).toBe("MIT License");
    const grant =
      "Permission to use, copy, modify, and/or distribute this\nsoftware for any purpose with or without fee is hereby granted";
    expect(
      licenseName(
        `Copyright (c) 2026 Maya Chen\n\n${grant}, provided that the above\ncopyright notice and this permission notice appear in all copies.`,
      ),
    ).toBe("ISC License");
    // The Zero-Clause BSD License opens with the same grant, with no condition.
    expect(
      licenseName(`Copyright (c) 2026 Maya Chen\n\n${grant}.\n\nTHE SOFTWARE IS PROVIDED "AS IS"`),
    ).toBe("Zero-Clause BSD License");
    // Older ISC copies say "and distribute"; one copied from source keeps its `//`.
    expect(
      licenseName(
        "// Copyright 2026 Example.\n//\n// Permission to use, copy, modify, and distribute this software for any\n// purpose with or without fee is hereby granted, provided that the above\n// copyright notice and this permission notice appear in all copies.",
      ),
    ).toBe("ISC License");
    expect(
      licenseName(
        "Copyright 2026 Example\n\nRedistribution and use in source and binary\nforms, with or without modification",
      ),
    ).toBe("BSD License");
    expect(
      licenseName(
        "Copyright (c) 2026 Example\n\nThis software is provided 'as-is', without any express or implied\nwarranty.",
      ),
    ).toBe("zlib License");
    expect(licenseName("Mozilla Public License Version 2.0\n==================")).toBe(
      "Mozilla Public License 2.0",
    );
    expect(
      licenseName("This is free and unencumbered software released into the public domain."),
    ).toBe("The Unlicense");
  });

  it("calls a note that only mentions a license a notice", () => {
    expect(
      licenseName(
        "Licensed under the Apache License, Version 2.0 <LICENSE-APACHE> or the MIT license",
      ),
    ).toBe(OTHER_TEXT);
    expect(licenseName("MIT OR Apache-2.0")).toBe(OTHER_TEXT);
    expect(licenseName("These test files are copyright their authors.")).toBe(OTHER_TEXT);
  });

  it("looks only at the start, not at a license quoted further down", () => {
    const note = `${"A long note about where this code came from. ".repeat(40)}\nPermission is hereby granted, free of charge, to any person obtaining a copy`;
    expect(licenseName(note)).toBe(OTHER_TEXT);
  });
});

describe("searchPackages", () => {
  it("finds by name or declared license, ignoring case and spaces around", () => {
    expect(searchPackages(notices, "")).toEqual([0, 1, 2]);
    expect(searchPackages(notices, "  ALPHA ")).toEqual([1]);
    expect(searchPackages(notices, "apache")).toEqual([1]);
    expect(searchPackages(notices, "mit")).toEqual([0, 1]);
    expect(searchPackages(notices, "nothing-like-it")).toEqual([]);
  });
});

describe("licenseTexts and searchTexts", () => {
  const texts = licenseTexts(notices);

  it("names each text and lists its packages", () => {
    expect(texts).toEqual([
      { index: 0, name: "MIT License", packages: [0, 1] },
      { index: 1, name: "Apache License 2.0", packages: [1] },
      { index: 2, name: OTHER_TEXT, packages: [2] },
    ]);
  });

  it("finds a text by its name or a package under it", () => {
    expect(searchTexts(notices, texts, "").map((t) => t.index)).toEqual([0, 1, 2]);
    expect(searchTexts(notices, texts, "apache").map((t) => t.index)).toEqual([1]);
    expect(searchTexts(notices, texts, "alpha").map((t) => t.index)).toEqual([0, 1]);
    expect(searchTexts(notices, texts, "icons").map((t) => t.index)).toEqual([0]);
  });

  it("lists the other packages under the same text", () => {
    expect(sharing(texts, 0, 1)).toEqual([0]);
    expect(sharing(texts, 1, 1)).toEqual([]);
  });
});

describe("tabLabels", () => {
  it("numbers the names a package's texts share, and leaves the others", () => {
    expect(tabLabels(["MIT License", "Apache License 2.0"])).toEqual([
      "MIT License",
      "Apache License 2.0",
    ]);
    expect(tabLabels(["MIT License", "Apache License 2.0", "MIT License"])).toEqual([
      "MIT License 1",
      "Apache License 2.0",
      "MIT License 2",
    ]);
    expect(tabLabels(["Notice", "Notice", "Notice"])).toEqual(["Notice 1", "Notice 2", "Notice 3"]);
  });
});

describe("counts and plural", () => {
  it("counts packages by kind and the distinct texts", () => {
    expect(counts(notices)).toEqual({ rust: 2, javascript: 1, texts: 3 });
  });

  it("says one or many", () => {
    expect(plural(1, "package", "packages")).toBe("1 package");
    expect(plural(3, "package", "packages")).toBe("3 packages");
  });
});
