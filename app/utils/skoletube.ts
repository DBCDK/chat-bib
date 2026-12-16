import { MessageRole, ROLES } from "../typing";

// Use the same file format when sharing and opening an assistant.
type SkoletubeAssistent = {
  name: string;
  avatar?: string;
  lang?: string;
  hideContext?: boolean;
  hideSystemPrompt?: boolean;
  syncGlobalConfig?: boolean;
  context: { role: MessageRole; content: string }[];
  modelConfig?: Record<string, string | number | boolean>;
};

export type SkoletubeImport =
  | { assistent: SkoletubeAssistent }
  | { error: "too_long" | "unsupported" | "import_failed" };

// The callback saves the result in sessionStorage for this tab.
export const SKOLETUBE_HANDOVER = "skoletube-assistent";

const isFlag = (value: unknown) => typeof value === "boolean";
const isText = (max: number) => (value: unknown) =>
  typeof value === "string" && value.length <= max;
const isNumber = (min: number, max: number) => (value: unknown) =>
  typeof value === "number" && value >= min && value <= max;

const FIELDS = {
  // Some avatar codes are longer than /api/assistent allows.
  avatar: isText(64),
  lang: isText(10),
  hideContext: isFlag,
  hideSystemPrompt: isFlag,
  syncGlobalConfig: isFlag,
};
export const SETTINGS = {
  model: isText(100),
  temperature: isNumber(0, 2),
  top_p: isNumber(0, 1),
  // Allow the same range as the assistant editor.
  max_tokens: isNumber(0, 512000),
  presence_penalty: isNumber(-2, 2),
  frequency_penalty: isNumber(-2, 2),
  sendMemory: isFlag,
  historyMessageCount: isNumber(0, 64),
  compressMessageLengthThreshold: isNumber(0, 100000),
  enableInjectSystemPrompts: isFlag,
  template: isText(2000),
};

// Skip unknown fields. Reject the file if a known field has an invalid value.
function pick(raw: any, parts: Record<string, (value: unknown) => boolean>) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const picked: Record<string, any> = {};
  for (const [key, isValid] of Object.entries(parts)) {
    if (raw[key] === undefined) continue;
    if (!isValid(raw[key])) return null;
    picked[key] = raw[key];
  }
  return picked;
}

// Check the same limits on upload and download.
export function checkAssistent(raw: any): SkoletubeImport {
  const fields = pick(raw, FIELDS);
  const settings = pick(raw?.modelConfig ?? {}, SETTINGS);
  if (
    !fields ||
    !settings ||
    typeof raw.name !== "string" ||
    !raw.name.trim() ||
    !Array.isArray(raw.context) ||
    raw.context.some(
      (message: any) =>
        !ROLES.includes(message?.role) || typeof message.content !== "string",
    )
  ) {
    return { error: "unsupported" };
  }

  const assistent: SkoletubeAssistent = {
    name: raw.name,
    ...fields,
    context: raw.context.map(({ role, content }: any) => ({ role, content })),
    ...(raw.modelConfig && { modelConfig: settings }),
  };
  // Cutting a prompt short could change how the assistant works.
  if (
    assistent.name.length > 100 ||
    assistent.context.length > 20 ||
    assistent.context.some((message) => message.content.length > 20000) ||
    JSON.stringify(assistent).length > 100_000
  ) {
    return { error: "too_long" };
  }
  return { assistent };
}
