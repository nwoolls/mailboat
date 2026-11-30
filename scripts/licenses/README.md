# Standard license texts

The third-party notices (`scripts/make-notices.ts`, `scripts/notices.ts`)
print each package's own license files. A package that ships none gets the
standard text of its license from this folder, with the authors its manifest
names.

The texts are SPDX's, unchanged, from the SPDX License List 3.29.0
(`https://github.com/spdx/license-list-data`, tag `v3.29.0`, folder `text/`).
A template line such as `Copyright (c) <year> <copyright holders>` is left
as it is: the notices name the package and its authors above the text.

To add one, when a build stops because a package's license has no text here:
download `text/<SPDX id>.txt` from the same tag, save it here as
`<SPDX id>.txt`, and add the id to `STANDARD_TEXTS` in `scripts/notices.ts`.
