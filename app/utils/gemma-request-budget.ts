import type { RequestMessage } from "../client/api";
import { imageCost, textTokens } from "./message-content";

const GEMMA_CONTEXT_TOKENS = 32768;
// Room kept free for the answer and its thinking. The answer can be longer
// than this when the request is small.
const GEMMA_REPLY_RESERVE = 4096;
const GEMMA_GATEWAY_RESERVE = 256;
const GEMMA_INPUT_TOKEN_BUDGET =
  GEMMA_CONTEXT_TOKENS - GEMMA_REPLY_RESERVE - GEMMA_GATEWAY_RESERVE;

// Rough token count for a whole request. Text is estimated and each picture is
// added at its own cost. The estimate runs a little high on real text so the
// check stops before the model reaches its real limit.
function requestTokens(messages: Pick<RequestMessage, "content">[]): number {
  let tokens = 0;
  for (const message of messages) {
    if (typeof message.content === "string") {
      tokens += textTokens(message.content);
      continue;
    }
    for (const part of message.content) {
      if (part.type === "image_url")
        tokens += imageCost(part.image_url?.tokens);
      else tokens += textTokens(part.text ?? "");
    }
  }
  return tokens;
}

// Tells if a request fits the model context. The client asks this about the
// final messages. By then file text is folded in and system prompts are
// merged.
export function gemmaRequestFits(
  messages: Pick<RequestMessage, "content">[],
): boolean {
  return requestTokens(messages) <= GEMMA_INPUT_TOKEN_BUDGET;
}
