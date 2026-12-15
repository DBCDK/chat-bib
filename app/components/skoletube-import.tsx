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

// A saved assistant is used again only when every shared part is the same.
// Settings only count when the assistant does not use the pupil's own. A
// setting the saved one lacks is filled from the pupil's own, as a chat does.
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
    !!saved.syncGlobalConfig === !!mask.syncGlobalConfig &&
    (mask.syncGlobalConfig ||
      settings.every((key) => savedSettings[key] === mask.modelConfig[key]))
  );
}

// Opens the assistant that /callback fetched from SkoleTube. The pupil sees
// the name and can read the instructions first. Nothing is saved before the
// pupil says OK. Returns true while the saved data is read again after OK.
export function useSkoletubeImport() {
  const navigate = useNavigate();
  const [reading, setReading] = useState(false);

  useEffect(() => {
    // Only SkoleGPT has this. The other apps run none of it.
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
        // Without settings in the file the pupil's own settings are used.
        syncGlobalConfig: assistent.syncGlobalConfig ?? !assistent.modelConfig,
      } as Mask;

      // The template is put around every message the pupil writes, so it is
      // shown with the instructions.
      const template = mask.syncGlobalConfig ? "" : mask.modelConfig.template;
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

      // Another tab may have saved while the popup was open. Read the saved
      // data again so this tab does not save its old copy over it. The loading
      // screen is shown during the read. Anything written in this tab during
      // the read would be lost when it ends.
      setReading(true);
      await Promise.all([
        useMaskStore.persist.rehydrate(),
        useChatStore.persist.rehydrate(),
      ]);
      if (
        !useMaskStore.persist.hasHydrated() ||
        !useChatStore.persist.hasHydrated()
      ) {
        // After a failed read this tab saves nothing until the page is loaded
        // again. Load it again and ask the pupil once more. The loading screen
        // stays until the new page is there.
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
      // The chat is named after the assistant, like one opened from a link.
      chatStore.updateCurrentSession((session) => {
        session.topic = saved.name;
      });
      navigate(Path.Chat);
    })();
  }, [navigate]);

  return reading;
}
