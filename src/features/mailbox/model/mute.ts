import { APP_NAME } from "../../../shared/lib/brand";

/**
 * The label a muted conversation carries in Gmail, as Rust names it
 * (`mail_core::mute::LABEL`): the app's name, since Gmail keeps "Muted"
 * for itself. Its rows show a crossed-out bell in place of its chip.
 */
export const MUTE_LABEL = `${APP_NAME}: Muted`;

/** Whether a label is the mute label. */
export const isMuteLabel = (label: { name: string; kind?: string }) =>
  label.name === MUTE_LABEL && (label.kind === undefined || label.kind === "user");
