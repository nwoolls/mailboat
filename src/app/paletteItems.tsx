import type { Command, CommandId } from "../features/commands/model/commands";
import type { Selection } from "../features/mailbox/model/views";
import type { Destination } from "../features/palette/model/destinations";
import type { PaletteItem } from "../features/palette/ui/CommandPalette";
import { InboxIcon, LabelIcon, SettingsIcon } from "../shared/ui/icons";
import { commandIcon } from "./commandIcons";
import { accelLabel } from "../shared/lib/platform";
import { CATEGORY_KEYS } from "../features/mailbox/model/shortcuts";

/** Where each command sits in the palette. */
const GROUPS: Partial<Record<CommandId, string>> = {
  new: "Mail",
  search: "Mail",
  sync: "Mail",
  sidebar: "View",
  reader: "View",
  shortcuts: "View",
  summarize: "AI",
  replyAi: "AI",
  translate: "AI",
};

/**
 * Everything the palette offers right now: the app's commands that can
 * run (the same list, names and keys as the menu bar and right-click
 * menu), the screensavers, Settings, and every view to go to. Each says
 * the key that does the same.
 */
export function paletteItems(p: {
  commands: Command[];
  run: (id: CommandId) => void;
  openSettings: () => void;
  /** The screensavers to offer: only while the list is empty, where they play. */
  screensavers: { id: string; label: string }[];
  /** Starts one by id, or the chosen one (Settings → Toybox) with null. */
  startScreensaver: (id: string | null) => void;
  destinations: Destination[];
  goTo: (s: Selection) => void;
  /** The Inbox's other categories, while its tabs show. */
  categories?: { id: string; title: string; run: () => void }[];
}): PaletteItem[] {
  const items: PaletteItem[] = p.commands
    // The palette is open already, and views are listed below by name.
    .filter((c) => c.enabled && c.id !== "palette" && !c.id.startsWith("go:"))
    .map((c) => ({
      id: c.id,
      group: GROUPS[c.id] ?? "Conversation",
      title: c.title,
      shortcut: c.key,
      icon: commandIcon(c),
      run: () => p.run(c.id),
    }));
  if (p.screensavers.length) {
    items.push({
      id: "screensaver",
      group: "Screensaver",
      title: "Start screensaver",
      run: () => p.startScreensaver(null),
    });
    for (const s of p.screensavers)
      items.push({
        id: `screensaver:${s.id}`,
        group: "Screensaver",
        title: `Start screensaver: ${s.label}`,
        run: () => p.startScreensaver(s.id),
      });
  }
  items.push({
    id: "settings",
    group: "View",
    title: "Settings",
    shortcut: accelLabel("Cmd+,"),
    icon: SettingsIcon,
    run: p.openSettings,
  });
  for (const c of p.categories ?? [])
    items.push({
      id: `category:${c.id}`,
      group: "Go to",
      title: `Go to ${c.title}`,
      detail: "Inbox",
      shortcut: CATEGORY_KEYS,
      icon: InboxIcon,
      run: c.run,
    });
  for (const d of p.destinations)
    items.push({
      id: `go:${d.key}`,
      group: "Go to",
      title: d.title,
      detail: d.detail,
      icon: d.selection.view.kind === "userLabel" ? LabelIcon : InboxIcon,
      run: () => p.goTo(d.selection),
    });
  return items;
}
