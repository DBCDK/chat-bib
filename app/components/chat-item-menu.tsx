// SkoleGPT (CHAT_ITEM_MENU): a "⋯" button on a chat in the sidebar. It shows
// when the mouse is over the chat and opens a menu: "Redigere" (edit the chat),
// "Hent" (export it as an image) and "Slet" (delete it).
import { CSSProperties, useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import styles from "./chat-item-menu.module.scss";
import { IconButton } from "./button";
import MoreIcon from "../icons/more.svg";
import PencilIcon from "../icons/pencil.svg";
import ExportIcon from "../icons/export-line.svg";
import TrashIcon from "../icons/trash.svg";

// about the size of the menu, to keep it on the screen
const MENU_WIDTH = 220;
const MENU_HEIGHT = 150;

function menuPosition(button: DOMRect, chat: DOMRect): CSSProperties {
  return {
    left: Math.min(chat.right + 8, window.innerWidth - MENU_WIDTH - 8),
    top: Math.min(button.top, window.innerHeight - MENU_HEIGHT - 8),
  };
}

function useChatItemMenu() {
  const anchorRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  // where the menu is on the screen; null when it is closed
  const [position, setPosition] = useState<CSSProperties | null>(null);
  const open = position !== null;

  const close = useCallback(() => setPosition(null), []);

  // opens the menu beside the chat, or closes it
  const toggle = () => {
    if (open) return close();
    const anchor = anchorRef.current!;
    const chat = anchor.parentElement!; // the chat's box
    setPosition(
      menuPosition(
        anchor.getBoundingClientRect(),
        chat.getBoundingClientRect(),
      ),
    );
  };

  // while open: closes on a click outside or Escape
  useEffect(() => {
    if (!open) return;
    const onClickOutside = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        !menuRef.current?.contains(target) &&
        !anchorRef.current?.contains(target)
      ) {
        close();
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    document.addEventListener("mousedown", onClickOutside);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onClickOutside);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open, close]);

  return { anchorRef, menuRef, position, open, toggle, close };
}

export function ChatItemMenu(props: {
  onEdit: () => void;
  onExport: () => void;
  onDelete: () => void;
}) {
  const { anchorRef, menuRef, position, open, toggle, close } =
    useChatItemMenu();

  const choices = [
    { label: "Redigere", Icon: PencilIcon, onChoose: props.onEdit },
    { label: "Hent", Icon: ExportIcon, onChoose: props.onExport },
    {
      label: "Slet",
      Icon: TrashIcon,
      onChoose: props.onDelete,
      className: styles["menu-item-delete"],
    },
  ];

  return (
    <div
      ref={anchorRef}
      className={`${styles["menu-anchor"]} ${open ? styles["menu-open"] : ""}`}
      // don't also open the chat. React passes clicks in the menu on to here
      // too, even though the menu is in document.body
      onClick={(e) => e.stopPropagation()}
    >
      <IconButton
        icon={<MoreIcon />}
        title="Flere valg"
        className={styles["menu-button"]}
        onClick={toggle}
      />
      {position &&
        // in document.body, so the chat's box and the list of chats, which
        // cut off what sticks out of them, don't hide the menu
        createPortal(
          <div ref={menuRef} className={styles["menu"]} style={position}>
            {choices.map(({ label, Icon, onChoose, className = "" }) => (
              <div
                key={label}
                // no-dark: the icon keeps the color of the text in dark mode
                className={`${styles["menu-item"]} ${className} clickable no-dark`}
                onClick={() => {
                  close();
                  onChoose();
                }}
              >
                <Icon />
                <span>{label}</span>
              </div>
            ))}
          </div>,
          document.body,
        )}
    </div>
  );
}
