import { localStore } from "../../../shared/lib/localStore";
import { parseFormPrefs } from "../../emailForms/model/emailForm";

/** The task form's Archive checkbox, as last left; on at first (owner,
 *  2026-12-27). */
export const taskPrefs = localStore("prefs.tasks", parseFormPrefs(true));
