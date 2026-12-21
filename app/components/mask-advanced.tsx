// "Avancerede indstillinger" in "Byg din egen assistent" (SkoleGPT,
// MASK_GUIDED_EDITOR): a fold-out section under the system prompt with the
// prompts with a role and the model settings.
import styles from "./mask-advanced.module.scss";
import { ContextPrompts } from "./mask";
import { ModelConfigList } from "./model-config";
import { List } from "./ui-lib";
import { Mask } from "../store/mask";
import { ChatMessage, createMessage, ModelConfig } from "../store";
import { MessageRole, Updater } from "../typing";
import Locale from "../locales";

// model settings SkoleGPT doesn't show in the assistant builder. They keep
// their value and are still shown on the Settings page
const HIDDEN_SETTINGS: (keyof ModelConfig)[] = [
  "frequency_penalty",
  "template",
  "compressMessageLengthThreshold",
  "sendMemory",
];

export function MaskAdvancedSettings(props: {
  mask: Mask;
  updateMask: Updater<Mask>;
  // from MaskConfig: saves the model settings on the assistant
  updateConfig: (updater: (config: ModelConfig) => void) => void;
  extraListItems?: JSX.Element;
}) {
  // The system prompt has its own field above, so the list starts after it.
  // It is put back first when the list changes.
  function updateContext(updater: (context: ChatMessage[]) => void) {
    const [systemPrompt, ...rest] = props.mask.context;
    updater(rest);
    props.updateMask(
      (mask) =>
        (mask.context = [
          systemPrompt ??
            createMessage({ role: MessageRole.System, content: "" }),
          ...rest,
        ]),
    );
  }

  return (
    <details className={styles["advanced"]}>
      <summary>{Locale.Mask.Config.Advanced}</summary>
      {/* the prompts with a role (system, user, assistant), as in the
          advanced view of the other apps */}
      <ContextPrompts
        hidden={props.mask.lockSystemPrompt}
        context={props.mask.context.slice(1)}
        updateContext={updateContext}
      />
      <List>
        <ModelConfigList
          modelConfig={{ ...props.mask.modelConfig }}
          updateConfig={props.updateConfig}
          hide={HIDDEN_SETTINGS}
        />
        {props.extraListItems}
      </List>
    </details>
  );
}
