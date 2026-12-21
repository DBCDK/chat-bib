import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { DEFAULT_INPUT_TEMPLATE, Path } from "../constant";
import Locale from "../locales";
import { useAppConfig, useChatStore } from "../store";
import { createMessage } from "../store/chat";
import { createEmptyMask, Mask, useMaskStore } from "../store/mask";
import { env } from "../utils/appsettings";
import { isSameAssistent } from "../utils/assistent-from-url";
import {
  SETTINGS,
  SKOLETUBE_HANDOVER,
  SkoletubeImport,
} from "../utils/skoletube";
import { showConfirm, showToast } from "./ui-lib";

const ERRORS = {
  import_failed:
    "Assistenten kunne ikke hentes fra SkoleTube. Gå tilbage til SkoleTube og prøv igen.",
  too_long: "Assistenten fra SkoleTube er for lang til at blive åbnet.",
  unsupported:
    "Assistenten fra SkoleTube indeholder noget, SkoleGPT ikke kan bruge, for eksempel et billede eller en fil.",
};

// Before comparing, fill in missing values from the student's settings.
function isSame(saved: Mask, mask: Mask) {
  const settings = Object.keys(SETTINGS) as (keyof Mask["modelConfig"])[];
  const savedSettings = {
    ...useAppConfig.getState().modelConfig,
    ...saved.modelConfig,
  };
  return (
    isSameAssistent(saved, mask) &&
    saved.avatar === mask.avatar &&
    saved.lang === mask.lang &&
    !!saved.hideContext === !!mask.hideContext &&
    !!saved.hideSystemPrompt === !!mask.hideSystemPrompt &&
    !!saved.lockSystemPrompt === !!mask.lockSystemPrompt &&
    !!saved.syncGlobalConfig === !!mask.syncGlobalConfig &&
    (mask.syncGlobalConfig ||
      settings.every((key) => savedSettings[key] === mask.modelConfig[key]))
  );
}

// Ask the student before adding the assistant to their list.
export function useSkoletubeImport() {
  const navigate = useNavigate();
  const [reading, setReading] = useState(false);

  useEffect(() => {
    if (!env.ENABLE_SKOLETUBE_SHARING) return;
    const handover = sessionStorage.getItem(SKOLETUBE_HANDOVER);
    if (!handover) return;
    sessionStorage.removeItem(SKOLETUBE_HANDOVER);

    (async () => {
      const result: SkoletubeImport = JSON.parse(handover);
      if ("error" in result) {
        showToast(ERRORS[result.error], undefined, 9000);
        return;
      }
      const { assistent } = result;

      const empty = createEmptyMask();
      const mask = {
        ...empty,
        ...assistent,
        context: assistent.context.map((message) => createMessage(message)),
        modelConfig: { ...empty.modelConfig, ...assistent.modelConfig },
        // If the sync flag is missing, use the file's settings when present.
        syncGlobalConfig: assistent.syncGlobalConfig ?? !assistent.modelConfig,
        lockSystemPrompt: assistent.hideSystemPrompt,
      } as Mask;

      // Show custom templates because they change what the student sends.
      const template = mask.syncGlobalConfig ? "" : mask.modelConfig.template;
      // The editor treats the first message as the system prompt for any role.
      const instructions = assistent.context
        .filter(
          (message, index) =>
            !mask.hideSystemPrompt || (index > 0 && message.role !== "system"),
        )
        .map((message) => message.content);
      if (template?.trim() && template !== DEFAULT_INPUT_TEMPLATE) {
        instructions.push(
          `${Locale.Settings.InputTemplate.Title}: ${template}`,
        );
      }
      const confirmed = await showConfirm(
        <>
          <p>
            Vil du åbne assistenten “{mask.name}” fra SkoleTube? Den bliver gemt
            under Assistenter.
          </p>
          {mask.hideSystemPrompt && <p>Systemprompten er skjult.</p>}
          {instructions.length > 0 && (
            <details>
              <summary>Vis instruktioner</summary>
              <div style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
                {instructions.join("\n\n")}
              </div>
            </details>
          )}
        </>,
      );
      if (!confirmed) return;

      // Another tab may have saved changes while the popup was open.
      // Pause edits here while we read the latest chats and assistants.
      setReading(true);
      await Promise.all([
        useMaskStore.persist.rehydrate(),
        useChatStore.persist.rehydrate(),
      ]);
      if (
        !useMaskStore.persist.hasHydrated() ||
        !useChatStore.persist.hasHydrated()
      ) {
        // A failed read blocks saving until the page reloads. Keep the file
        // so the student can try again.
        sessionStorage.setItem(SKOLETUBE_HANDOVER, handover);
        location.reload();
        return;
      }
      setReading(false);

      const maskStore = useMaskStore.getState();
      const saved =
        maskStore.getAll().find((m) => !m.builtin && isSame(m, mask)) ??
        maskStore.create(mask);
      const chatStore = useChatStore.getState();
      chatStore.newSession(saved);
      chatStore.updateCurrentSession((session) => {
        session.topic = saved.name;
      });
      navigate(Path.Chat);
    })();
  }, [navigate]);

  return reading;
}
