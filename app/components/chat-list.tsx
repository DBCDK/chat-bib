import DeleteIcon from "../icons/delete.svg";
import BotIcon from "../icons/bot.svg";

import styles from "./home.module.scss";
import {
  DragDropContext,
  Droppable,
  Draggable,
  OnDragEndResponder,
} from "@hello-pangea/dnd";

import { useChatStore } from "../store";

import Locale from "../locales";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { Path } from "../constant";
import { MaskAvatar } from "./mask";
import { Mask } from "../store/mask";
import { useRef, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { showConfirm } from "./ui-lib";
import { useMobileScreen } from "../utils";
import { env } from "../utils/appsettings";
import { ChatItemMenu } from "./chat-item-menu";

// Opens a window from the chat menu ("Redigere", "Hent") for the chat that is
// selected. It gets its own root on the page, like showModal in ui-lib, so
// clicks and keys in it don't reach the sidebar. The window's code is only
// loaded when it is opened.
async function showChatWindow(
  load: () => Promise<(props: { onClose: () => void }) => JSX.Element>,
) {
  const Window = await load();
  const div = document.createElement("div");
  document.body.appendChild(div);
  const root = createRoot(div);
  root.render(
    <Window
      onClose={() => {
        root.unmount();
        div.remove();
      }}
    />,
  );
}

export function ChatItem(props: {
  onClick?: () => void;
  onDelete?: () => void;
  onEdit?: () => void;
  onExport?: () => void;
  title: string;
  count: number;
  hideCount?: boolean;
  time: string;
  selected: boolean;
  id: string;
  index: number;
  narrow?: boolean;
  mask: Mask;
}) {
  const draggableRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (props.selected && draggableRef.current) {
      draggableRef.current?.scrollIntoView({
        block: "center",
      });
    }
  }, [props.selected]);

  const { pathname: currentPath } = useLocation();
  const titleAttr = props.hideCount
    ? props.title
    : `${props.title}\n${Locale.ChatItem.ChatItemCount(props.count)}`;
  return (
    <Draggable draggableId={`${props.id}`} index={props.index}>
      {(provided) => (
        <div
          className={`${styles["chat-item"]} ${
            props.selected &&
            (currentPath === Path.Chat || currentPath === Path.Home) &&
            styles["chat-item-selected"]
          }`}
          onClick={props.onClick}
          ref={(ele) => {
            draggableRef.current = ele;
            provided.innerRef(ele);
          }}
          {...provided.draggableProps}
          {...provided.dragHandleProps}
          title={titleAttr}
        >
          {props.narrow ? (
            <div className={styles["chat-item-narrow"]}>
              <div className={styles["chat-item-avatar"] + " no-dark"}>
                <MaskAvatar
                  avatar={props.mask.avatar}
                  model={props.mask.modelConfig.model}
                />
              </div>
              {!props.hideCount && (
                <div className={styles["chat-item-narrow-count"]}>
                  {props.count}
                </div>
              )}
            </div>
          ) : (
            <>
              <div className={styles["chat-item-title"]}>{props.title}</div>
              <div className={styles["chat-item-info"]}>
                {!props.hideCount && (
                  <div className={styles["chat-item-count"]}>
                    {Locale.ChatItem.ChatItemCount(props.count)}
                  </div>
                )}
                <div className={styles["chat-item-date"]}>{props.time}</div>
              </div>
            </>
          )}

          {env.CHAT_ITEM_MENU ? (
            <ChatItemMenu
              onEdit={() => props.onEdit?.()}
              onExport={() => props.onExport?.()}
              onDelete={() => props.onDelete?.()}
            />
          ) : (
            <div
              className={styles["chat-item-delete"]}
              onClickCapture={(e) => {
                props.onDelete?.();
                e.preventDefault();
                e.stopPropagation();
              }}
            >
              <DeleteIcon />
            </div>
          )}
        </div>
      )}
    </Draggable>
  );
}

export function ChatList(props: { narrow?: boolean }) {
  const [sessions, selectedIndex, selectSession, moveSession] = useChatStore(
    (state) => [
      state.sessions,
      state.currentSessionIndex,
      state.selectSession,
      state.moveSession,
    ],
  );
  const chatStore = useChatStore();
  const navigate = useNavigate();
  const isMobileScreen = useMobileScreen();

  const onDragEnd: OnDragEndResponder = (result) => {
    const { destination, source } = result;
    if (!destination) {
      return;
    }

    if (
      destination.droppableId === source.droppableId &&
      destination.index === source.index
    ) {
      return;
    }

    moveSession(source.index, destination.index);
  };

  return (
    <DragDropContext onDragEnd={onDragEnd}>
      <Droppable droppableId="chat-list">
        {(provided) => (
          <div
            className={styles["chat-list"]}
            ref={provided.innerRef}
            {...provided.droppableProps}
          >
            {sessions.map((item, i) => (
              <ChatItem
                title={item.topic}
                time={new Date(item.lastUpdate).toLocaleString()}
                count={item.messages.length}
                hideCount={
                  !!(item.multiLlmChildren && item.multiLlmChildren.length > 0)
                }
                key={item.id}
                id={item.id}
                index={i}
                selected={i === selectedIndex}
                onClick={() => {
                  navigate(Path.Chat);
                  selectSession(i);
                }}
                onDelete={async () => {
                  const askFirst =
                    env.CONFIRM_DELETE_CHAT || props.narrow || isMobileScreen;
                  if (
                    !askFirst ||
                    (await showConfirm(Locale.Home.DeleteChat))
                  ) {
                    chatStore.deleteSession(i);
                  }
                }}
                onEdit={() => {
                  selectSession(i);
                  showChatWindow(
                    async () => (await import("./chat")).EditMessageModal,
                  );
                }}
                onExport={() => {
                  selectSession(i);
                  showChatWindow(
                    async () => (await import("./exporter")).ExportMessageModal,
                  );
                }}
                narrow={props.narrow}
                mask={item.mask}
              />
            ))}
            {provided.placeholder}
          </div>
        )}
      </Droppable>
    </DragDropContext>
  );
}
