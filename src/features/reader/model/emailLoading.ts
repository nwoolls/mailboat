/**
 * On an email's placeholder while its text loads, and on its frame until
 * the frame has measured it, and while its warning is looked for
 * (`SuspicionBanner`): the reader keeps landing on the first unread
 * email until none is left (`useLandOn`). Until it's measured, a frame
 * holds a short place, so on a busy machine the whole conversation could
 * still fit when the landing stopped (CI, 2026-12-07).
 */
export const EMAIL_LOADING_ATTR = "data-email-loading";
