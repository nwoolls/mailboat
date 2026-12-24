import brand from "../../../brand.json";

/**
 * The app's brand, from `brand.json` at the top of the repository (Rust
 * reads the same file). Text that names the app uses `APP_NAME`; nothing
 * else in the code is named after it.
 */
export const APP_NAME: string = brand.name;

/**
 * Where the app's source and releases are, from `brand.json`: each version's
 * release page carries its notes (`releaseNotesUrl`).
 */
export const REPOSITORY: string = brand.repository;

/** Where the newest version can be downloaded by hand. */
export const DOWNLOAD_PAGE: string = `${brand.website}/#download`;
