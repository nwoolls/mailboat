import { localStore } from "../../../shared/lib/localStore";
import { parseFormPrefs } from "../../emailForms/model/emailForm";

/** The event form's Archive checkbox, as last left; off at first, since an
 *  email about something that's still to happen is often wanted until then
 *  (owner, 2026-12-27). */
export const eventPrefs = localStore("prefs.events", parseFormPrefs(false));
