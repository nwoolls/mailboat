import type { Command, CommandId } from "../features/commands/model/commands";
import {
  AiIcon,
  ArchiveIcon,
  TranslateIcon,
  BlockIcon,
  CalendarIcon,
  ComposeIcon,
  ForwardIcon,
  type IconProps,
  ImportantIcon,
  LabelIcon,
  MarkReadIcon,
  MarkUnreadIcon,
  MoveToIcon,
  MutedIcon,
  NotificationIcon,
  PopOutIcon,
  PrintIcon,
  ReaderToggleIcon,
  ReplyAllIcon,
  ReplyIcon,
  RulesIcon,
  SearchIcon,
  SentIcon,
  SidebarToggleIcon,
  SourceIcon,
  SpamIcon,
  StarIcon,
  SyncIcon,
  TaskIcon,
  TemplateIcon,
  TrashIcon,
} from "../shared/ui/icons";

/** Each command's icon, wherever it's listed (palette, right-click menu). */
const COMMAND_ICONS: Partial<Record<CommandId, (props: IconProps) => React.ReactNode>> = {
  reply: ReplyIcon,
  replyAll: ReplyAllIcon,
  forward: ForwardIcon,
  createTask: TaskIcon,
  createEvent: CalendarIcon,
  replyAi: AiIcon,
  sendAgain: SentIcon,
  summarize: AiIcon,
  translate: TranslateIcon,
  archive: ArchiveIcon,
  trash: TrashIcon,
  read: MarkReadIcon,
  star: StarIcon,
  important: ImportantIcon,
  spam: SpamIcon,
  move: MoveToIcon,
  labels: LabelIcon,
  mute: MutedIcon,
  filterLike: RulesIcon,
  saveAsTemplate: TemplateIcon,
  block: BlockIcon,
  openWindow: PopOutIcon,
  find: SearchIcon,
  original: SourceIcon,
  print: PrintIcon,
  new: ComposeIcon,
  search: SearchIcon,
  sync: SyncIcon,
  sidebar: SidebarToggleIcon,
  reader: ReaderToggleIcon,
};

/**
 * A command's icon for what it will do now: Mark as read an open envelope,
 * Mark as unread a closed one, as Gmail shows them.
 */
export function commandIcon(c: Pick<Command, "id" | "action">) {
  if (c.id === "read" && c.action?.kind === "read" && !c.action.read) return MarkUnreadIcon;
  if (c.id === "mute" && c.action?.kind === "mute" && !c.action.muted) return NotificationIcon;
  return COMMAND_ICONS[c.id];
}
