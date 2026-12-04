import type { RequestMessage } from "../client/api";
import { imageTokensFromUrl } from "./gemma-image-tokens";
import { textTokens } from "./message-content";

const GEMMA_CONTEXT_TOKENS = 32768;
// Leave room for the model to think and answer. Shorter requests leave more room.
const GEMMA_REPLY_RESERVE = 4096;
const GEMMA_GATEWAY_RESERVE = 256;
const GEMMA_INPUT_TOKEN_BUDGET =
  GEMMA_CONTEXT_TOKENS - GEMMA_REPLY_RESERVE - GEMMA_GATEWAY_RESERVE;

function requestTokens(messages: Pick<RequestMessage, "content">[]): number {
  let tokens = 0;
  for (const message of messages) {
    if (typeof message.content === "string") {
      tokens += textTokens(message.content);
      continue;
    }
    for (const part of message.content) {
      // Count a picture by its real size like the attach check does.
      if (part.type === "image_url")
        tokens += imageTokensFromUrl(part.image_url?.url ?? "");
      else tokens += textTokens(part.text ?? "");
    }
  }
  return tokens;
}

// Check the final messages, after adding the file text and joining the system
// prompts.
export function gemmaRequestFits(
  messages: Pick<RequestMessage, "content">[],
): boolean {
  return requestTokens(messages) <= GEMMA_INPUT_TOKEN_BUDGET;
}
