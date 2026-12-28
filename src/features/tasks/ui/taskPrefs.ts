import { localStore } from "../../../shared/lib/localStore";
import { parseTaskPrefs, TASK_PREFS_KEY } from "../model/taskPrefs";

/** The task form's Archive checkbox, as last left. */
export const taskPrefs = localStore(TASK_PREFS_KEY, parseTaskPrefs);
