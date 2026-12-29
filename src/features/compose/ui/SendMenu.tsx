import { useRef, useState } from "react";
import { accelLabel } from "../../../shared/lib/platform";
import { ArchiveIcon, ChevronIcon } from "../../../shared/ui/icons";
import { Menu, type MenuAnchor, MenuItem } from "../../../shared/ui/Menu";

/** The arrow joined to a reply's Send button, with Send and archive in its menu. */
export function SendMenu({
  disabled,
  onSendAndArchive,
}: {
  disabled: boolean;
  onSendAndArchive: () => void;
}) {
  const [anchor, setAnchor] = useState<MenuAnchor | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const [trigger, setTrigger] = useState<Element | null>(null);
  const close = () => {
    // Back to the button, unless focus has gone elsewhere already.
    if (document.activeElement?.closest("[data-menu=send]")) button.current?.focus();
    setAnchor(null);
  };
  return (
    <>
      <button
        ref={button}
        type="button"
        aria-label="More ways to send"
        aria-haspopup="menu"
        aria-expanded={anchor !== null}
        title="More ways to send"
        disabled={disabled}
        onClick={(e) => {
          if (anchor) return close();
          const both = e.currentTarget.parentElement!.getBoundingClientRect();
          setTrigger(e.currentTarget);
          setAnchor({ x: both.left, y: both.bottom + 4, above: both.top - 4 });
        }}
        className="flex h-7 w-6 items-center justify-center rounded-r-md border-l border-white/35 bg-accent text-white hover:brightness-110 disabled:opacity-60"
      >
        <ChevronIcon size={13} className="rotate-90" />
      </button>
      {anchor && (
        <Menu
          anchor={anchor}
          trigger={trigger}
          onClose={close}
          label="More ways to send"
          kind="send"
        >
          <MenuItem
            icon={ArchiveIcon}
            hint={accelLabel("Shift+Cmd+Enter")}
            onSelect={() => {
              close();
              onSendAndArchive();
            }}
          >
            Send and archive
          </MenuItem>
        </Menu>
      )}
    </>
  );
}
