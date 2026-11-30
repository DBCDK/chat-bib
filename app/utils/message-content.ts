import type {
  FileAttachment,
  MultimodalContent,
  RequestMessage,
} from "../client/api";
import { MessageRole } from "../typing";

export function getMessageTextContent(message: RequestMessage) {
  if (typeof message.content === "string") {
    return message.content;
  }
  for (const c of message.content) {
    if (c.type === "text") {
      return c.text ?? "";
    }
  }
  return "";
}

export function getMessageImages(message: RequestMessage): string[] {
  if (typeof message.content === "string") {
    return [];
  }
  const urls: string[] = [];
  for (const c of message.content) {
    if (c.type === "image_url") {
      urls.push(c.image_url?.url ?? "");
    }
  }
  return urls;
}

// The file names of the images in a message. Same order as getMessageImages.
// A pasted image or one from an older chat has no name and gives an empty
// string. Used for the hover text and the preview title.
export function getMessageImageNames(message: RequestMessage): string[] {
  if (typeof message.content === "string") {
    return [];
  }
  const names: string[] = [];
  for (const c of message.content) {
    if (c.type === "image_url") {
      names.push(c.image_url?.name ?? "");
    }
  }
  return names;
}

// The files attached to a message that are not images.
export function getMessageFiles(message: RequestMessage): FileAttachment[] {
  if (typeof message.content === "string") {
    return [];
  }
  const files: FileAttachment[] = [];
  for (const c of message.content) {
    if (c.type === "file" && c.file) {
      files.push(c.file);
    }
  }
  return files;
}

// Titles and summaries skip page pictures. Leave those files out so the model
// doesn't get a warning about running out of room.
export function withoutPageFiles<T extends RequestMessage>(messages: T[]): T[] {
  return messages.map((message) => {
    if (typeof message.content === "string") return message;
    const content = message.content.filter(
      (part) => !(part.type === "file" && part.file?.pageCount),
    );
    return content.length === message.content.length
      ? message
      : ({ ...message, content } as T);
  });
}

// Only files and pictures use this budget. The pupil's own words are counted
// separately.
export const MATERIAL_TOKEN_BUDGET = 22000;
// Use this estimate when a picture has no saved token count.
const IMAGE_TOKENS = 300;

// ASCII letters usually share tokens. Count other characters more generously.
export function textTokens(text: string): number {
  let tokens = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    const letter = (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
    tokens += code > 127 ? 1.2 : letter ? 0.25 : 1;
  }
  return tokens;
}

export function imageCost(tokens?: number): number {
  return typeof tokens === "number" && Number.isFinite(tokens) && tokens > 0
    ? tokens
    : IMAGE_TOKENS;
}

function filePart(
  file: FileAttachment,
  name: string,
  text: string,
  sent: number,
): string {
  if (file.pageCount) {
    const availability =
      sent < file.pageCount
        ? `Kun de første ${sent} af ${file.pageCount} sider er med. Resten er ikke tilgængelig.\n`
        : "";
    return (
      `Uploadet materiale "${name}":\n${availability}` +
      "Sidetallene nedenfor følger rækkefølgen i filen. Brug dem, når du henviser til dokumentets sider.\n"
    );
  }
  const note =
    text.length < (file.text?.length ?? 0)
      ? "Der er ikke plads til hele filen her, så kun begyndelsen er med. Sig det, hvis du bliver spurgt om resten.\n"
      : "";
  return `Uploadet materiale "${name}":\n${note}${text}`;
}

// Keep pages in order and cut text only at the end.
function fitFile(
  file: FileAttachment,
  name: string,
  pictureCosts: number[],
  room: number,
  countPart: (text: string, images: number) => number,
): { text: string; images: number } | undefined {
  if (room <= 0) return;
  if (file.pageCount) {
    let images = pictureCosts.length - 1;
    while (
      images > 0 &&
      (pictureCosts[images] > room ||
        countPart(filePart(file, name, "", images), images) > room)
    ) {
      images -= 1;
    }
    return images > 0 ? { text: "", images } : undefined;
  }
  const original = file.text ?? "";

  function candidate(end: number) {
    // Keep both halves of an emoji together.
    if (end < original.length) {
      const last = original.charCodeAt(end - 1);
      if (last >= 0xd800 && last <= 0xdbff) end -= 1;
    }
    let text = original.slice(0, end);
    if (end < original.length) {
      const paragraphEnd = text.lastIndexOf("\n\n");
      if (paragraphEnd > text.length * 0.9) text = text.slice(0, paragraphEnd);
    }
    return {
      text,
      images: 0,
      cost: countPart(filePart(file, name, text, 0), 0),
    };
  }

  const whole = candidate(original.length);
  if (whole.cost <= room) return whole;
  let low = 0;
  let high = original.length - 1;
  let fit: ReturnType<typeof candidate> | undefined;
  // Include the note about missing text when checking how much fits.
  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    const next = candidate(mid);
    if (next.cost <= room) {
      if (next.text) fit = next;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return fit;
}

// Use the same rules as a real request so the upload warning matches what the
// model gets. Empty picture URLs are enough to check the size.
export type AttachmentCoverage = {
  remaining: number;
  files: { images: number; included: boolean }[];
};

export function getAttachmentCoverage(
  files: FileAttachment[],
  pictureCount: number | number[],
): AttachmentCoverage {
  const costs = Array.isArray(pictureCount)
    ? pictureCount.map(imageCost)
    : Array(pictureCount).fill(IMAGE_TOKENS);
  const content: MultimodalContent[] = costs.map((tokens) => ({
    type: "image_url",
    image_url: { url: "", tokens },
  }));
  for (const file of files) {
    content.push({
      type: "file",
      file: {
        ...file,
        // Older chats can have pictures without a saved count.
        images: Array(file.imageCount ?? file.images?.length ?? 0).fill(""),
      },
    });
  }
  const budget = { remaining: MATERIAL_TOKEN_BUDGET };
  const coverage: AttachmentCoverage["files"] = [];
  getMessageContentForApi(
    { role: MessageRole.User, content },
    true,
    new Set(),
    budget,
    coverage,
  );
  return { remaining: budget.remaining, files: coverage };
}

export function isAttachmentBudgetFull(
  files: FileAttachment[],
  pictureCount: number | number[],
): boolean {
  if (files.length === 0) {
    const costs = Array.isArray(pictureCount)
      ? pictureCount.map(imageCost)
      : Array(pictureCount).fill(IMAGE_TOKENS);
    return (
      costs.reduce((total, cost) => total + cost, 0) >= MATERIAL_TOKEN_BUDGET
    );
  }
  return getAttachmentCoverage(files, pictureCount).remaining <= 0;
}

// Pass the same set and budget to each message so a file is counted once per
// request.
export function getMessageContentForApi(
  message: RequestMessage,
  keepImages = true,
  seenFileTexts?: Set<string>,
  budget?: { remaining: number },
  coverage?: AttachmentCoverage["files"],
): string | MultimodalContent[] {
  if (typeof message.content === "string") {
    return message.content;
  }
  let text = getMessageTextContent(message);
  const materialParts: string[] = [];
  let materialCost = 0;
  let pictureCost = 0;
  let firstCaption = "";
  const filePictures: MultimodalContent[] = [];
  let tried = 0;
  // Give pictures the pupil attached directly room before the files in this
  // message.
  const ownParts = keepImages
    ? message.content.filter((part) => part.type === "image_url")
    : [];
  const ownPictures = ownParts.map((part) => part.image_url?.url ?? "");
  const own = ownPictures.length;
  let ownSent = 0;
  for (const part of ownParts) {
    const cost = imageCost(part.image_url?.tokens);
    if (budget && cost > budget.remaining) break;
    ownSent += 1;
    if (budget) budget.remaining -= cost;
  }
  for (const f of getMessageFiles(message)) {
    const covered = { images: 0, included: false };
    coverage?.push(covered);
    if (!f.text && !f.pageCount) continue;
    // Requests that skip pictures also skip these files. They don't need a warning
    // about space.
    if (f.pageCount && !keepImages) continue;
    let name = f.name;
    if (seenFileTexts) {
      // A pinned message can appear twice. Use the file ID so two scans with the
      // same name are still counted separately.
      const seenKey = `${f.name}\n${f.id ?? f.text}`;
      if (seenFileTexts.has(seenKey)) continue;
      seenFileTexts.add(seenKey);
      // Number files with the same name so the model can tell their pages apart.
      const sameName = Array.from(seenFileTexts).filter((k) =>
        k.startsWith(`${f.name}\n`),
      ).length;
      if (sameName > 1) name = `${f.name} (${sameName})`;
    }
    tried += 1;
    const pictures = (f.pageCount && f.images) || [];
    let fileText = f.pageCount ? "" : f.text ?? "";
    let sendPictures = pictures.length;
    // Name the file only on its first page. Repeating a long name uses up space.
    const captions = pictures.map(
      (_, i) => `Side ${i + 1}${i === 0 ? ` fra "${name}"` : ""}:`,
    );
    const pictureCosts = [0];
    for (let i = 0; i < pictures.length; i += 1) {
      const cost = imageCost(f.imageTokens?.[i]) + textTokens(captions[i]);
      pictureCosts.push(pictureCosts[i] + cost);
    }
    const previous = materialParts.join("\n\n");
    const countPart = (part: string, images: number) => {
      // Match Python when trimming spaces. It keeps U+FEFF.
      const combined = previous ? `${previous}\n\n${part}` : part;
      let end = combined.length;
      while (
        end > 0 &&
        /[\p{White_Space}\u001c-\u001f]/u.test(combined[end - 1])
      )
        end -= 1;
      const joined = combined.slice(0, end);
      // Without a picture between them, the server joins the text and the first
      // caption.
      const caption = firstCaption || (images > 0 ? captions[0] : "");
      const mergeCaption = ownSent === 0 && caption;
      return (
        textTokens(joined + (mergeCaption || "")) +
        pictureCost +
        pictureCosts[images] -
        (mergeCaption ? textTokens(caption) : 0) -
        materialCost
      );
    };
    if (budget) {
      const fit = fitFile(f, name, pictureCosts, budget.remaining, countPart);
      if (!fit) continue;
      fileText = fit.text;
      sendPictures = fit.images;
    }
    // Count a file with no text or pictures as missing.
    if (!fileText && sendPictures === 0) continue;
    const part = filePart(f, name, fileText, sendPictures);
    const cost = countPart(part, sendPictures);
    if (budget) budget.remaining -= cost;
    materialCost += cost;
    pictureCost += pictureCosts[sendPictures];
    if (!firstCaption && sendPictures > 0) firstCaption = captions[0];
    materialParts.push(part);
    covered.images = sendPictures;
    covered.included = true;
    for (let n = 1; n <= sendPictures; n += 1) {
      filePictures.push(
        { type: "text", text: captions[n - 1] },
        { type: "image_url", image_url: { url: pictures[n - 1] } },
      );
    }
  }
  const materials = materialParts.join("\n\n");
  if (materials) {
    text = text ? `${text}\n\n${materials}` : materials;
  }
  if (ownSent < own) {
    text += `\n\n(${own - ownSent} af billederne i denne besked er ikke sendt med igen.)`;
  }
  // Tell the model if it didn't get all the files in this message.
  const leftOutFiles = tried - materialParts.length;
  if (leftOutFiles > 0) {
    text += `\n\n(${leftOutFiles} af filerne i denne besked er ikke sendt med, fordi der ikke er plads.)`;
  }
  // send only the picture. The file name is just for the screen
  const images = ownPictures.slice(0, ownSent).map((url) => ({
    type: "image_url" as const,
    image_url: { url },
  }));
  const parts = [...images, ...filePictures];
  if (parts.length === 0) {
    return text;
  }
  return [{ type: "text", text }, ...parts];
}

// Start with the newest message so its files get room first. Keep the original
// order when building the result.
export function foldContentsForApi(
  messages: RequestMessage[],
  keepImages: boolean,
): (string | MultimodalContent[])[] {
  const seenFileTexts = new Set<string>();
  const budget = { remaining: MATERIAL_TOKEN_BUDGET };
  const contents = new Array<string | MultimodalContent[]>(messages.length);
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    contents[i] = getMessageContentForApi(
      messages[i],
      keepImages,
      seenFileTexts,
      budget,
    );
  }
  return contents;
}
