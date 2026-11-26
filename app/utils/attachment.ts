import { FileAttachment } from "../client/api";
import { nanoid } from "nanoid";
import { saveFileBlob, saveFileImages, deleteFileBlob } from "./file-store";
import { imageTokensFromUrl } from "./gemma-image-tokens";

// A PDF or Word file is sent as one picture per page. A text file is sent as
// text. Single pictures go through processFiles in chat.tsx.

const MAX_PAGES = 80;
const MAX_TEXT_LENGTH = 80000;
// The file itself is kept in IndexedDB, not localStorage, so big files still
// work after a reload without filling up the small chat history.
const MAX_FILE_SIZE = 150 * 1024 * 1024;
// how wide (in px) the first-page preview picture is
const PREVIEW_WIDTH = 200;

// How wide a page is drawn when the picture goes to the model. This is set by
// what it takes to read small print and a table.
const PAGE_IMAGE_WIDTH = 1000;

// How big the picture of one page may be. It is the same limit as for a
// picture the pupil attaches so a scanned worksheet stays readable. Pictures
// are sent again with later messages and this keeps each request small.
const MAX_FILE_IMAGE_SIZE = 256 * 1024;

type PagePictures = {
  // one picture for each page from the first page on
  images: string[];
  preview: string;
  // how many pages the file has
  pageCount: number;
  warning?: string;
};

// The MIME type of a .docx file. Word and Google Docs both make this kind of
// file.
export const DOCX_MIME =
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

const TEXT_EXTENSIONS = [
  "txt",
  "text",
  "md",
  "markdown",
  "csv",
  "tsv",
  "json",
  "xml",
  "html",
  "htm",
  "log",
];

// The file types the attach button allows, on top of images.
export const FILE_ACCEPT =
  "application/pdf,.pdf,.docx," +
  DOCX_MIME +
  ",.txt,.text,.md,.markdown,.csv,.tsv,.json,.xml,.html,.htm,.log";

export function isImageFile(file: File): boolean {
  return file.type.startsWith("image/");
}

// Cuts a long text and tells the model on a first line that the rest is gone.
function limitFileText(text: string): string {
  if (text.length <= MAX_TEXT_LENGTH) return text;
  let end = MAX_TEXT_LENGTH;
  // Do not cut between the two halves of a character like an emoji.
  const last = text.charCodeAt(end - 1);
  const next = text.charCodeAt(end);
  if (last >= 0xd800 && last <= 0xdbff && next >= 0xdc00 && next <= 0xdfff)
    end -= 1;
  return (
    "Kun begyndelsen af filen blev læst. Resten er ikke med.\n\n" +
    text.slice(0, end)
  );
}

// Turns a drawn page into a jpeg picture. Returns "" when the page could not
// be drawn.
function canvasToJpeg(canvas: HTMLCanvasElement): string {
  // A scanned page is a photo and makes a big picture. Lower the quality
  // until it is small enough. The token cost is the same at any quality. A
  // page with a lot of detail can still be over the limit at 0.3.
  let image = "";
  for (const quality of [0.7, 0.6, 0.5, 0.4, 0.3]) {
    image = canvas.toDataURL("image/jpeg", quality);
    if (image.length <= MAX_FILE_IMAGE_SIZE) break;
  }
  // The browser returns "data:," for a page that is too big to draw.
  return image.startsWith("data:image/") ? image : "";
}

// Draws a pdf page and returns it as a jpeg picture. The small default size is
// for the preview. A bigger one is asked for when the page goes to the model.
async function renderPdfPage(
  page: any,
  width = PREVIEW_WIDTH,
): Promise<string> {
  const scale = width / page.getViewport({ scale: 1 }).width;
  const viewport = page.getViewport({ scale });
  const canvas = document.createElement("canvas");
  canvas.width = viewport.width;
  canvas.height = viewport.height;
  try {
    const context = canvas.getContext("2d");
    if (!context) return "";
    await page.render({ canvasContext: context, viewport }).promise;
    return canvasToJpeg(canvas);
  } finally {
    // Free the canvas memory also when drawing fails. iPads run out fast.
    canvas.width = 0;
  }
}

async function extractPdf(file: File): Promise<PagePictures> {
  // This is the legacy build of pdf.js. The normal build needs Safari 26.2 or
  // newer and many school iPads cannot get that. The legacy build brings the
  // newer JavaScript it needs along.
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  // pdf.js needs a worker file. It is loaded from /public unchanged because
  // bundling it breaks the build. It is a copy of
  // node_modules/pdfjs-dist/legacy/build/pdf.worker.min.mjs.
  pdfjs.GlobalWorkerOptions.workerSrc = "/pdf.worker.min.mjs";

  const data = await file.arrayBuffer();
  const images: string[] = [];
  let preview = "";
  let totalPages = 0;
  // Each PDF gets its own pdf.js worker that holds the whole file. The worker
  // only stops when the loading task is destroyed. So that is done no matter
  // how the reading ends.
  const loading = pdfjs.getDocument({
    data,
    // pdf.js needs these helper files to read black and white scans (CCITT
    // and JBIG2 pictures) and JPEG 2000 pictures. Without them such a page is
    // drawn as a blank white page. They are copied as they are from
    // node_modules/pdfjs-dist/wasm and must be the same version as
    // pdf.worker.min.mjs.
    wasmUrl: "/pdfjs-wasm/",
    // Some fonts need these character maps to draw their text. Chinese and
    // Japanese and Korean ones often do. Without them the text is missing from
    // the page picture. They are copied from node_modules/pdfjs-dist/cmaps and
    // must be the same version as pdf.worker.min.mjs.
    cMapUrl: "/pdfjs-cmaps/",
    cMapPacked: true,
  });
  try {
    const pdf = await loading.promise;
    totalPages = pdf.numPages;
    const pageCount = Math.min(totalPages, MAX_PAGES);
    for (let page = 1; page <= pageCount; page += 1) {
      let pdfPage;
      try {
        pdfPage = await pdf.getPage(page);
        const image = await renderPdfPage(pdfPage, PAGE_IMAGE_WIDTH);
        // Stop at the first unreadable page so no page is skipped in between.
        if (!image) break;
        images.push(image);
        if (page === 1) {
          try {
            preview = await renderPdfPage(pdfPage);
          } catch {
            // The file can still be read without a preview picture.
          }
        }
      } catch {
        break;
      } finally {
        pdfPage?.cleanup();
      }
    }
  } finally {
    await loading.destroy();
  }
  return { images, preview, pageCount: totalPages };
}

// Reads a Word document. A browser cannot show one. So its pages are drawn
// here the way Word would lay them out. See docx-pages.ts.
async function extractDocx(file: File): Promise<PagePictures> {
  const { docxToPageImages } = await import("./docx-pages");
  const { images, preview, pageCount, incomplete } = await docxToPageImages(
    file,
    MAX_PAGES,
    PAGE_IMAGE_WIDTH,
    PREVIEW_WIDTH,
    canvasToJpeg,
  );
  return {
    images,
    preview,
    pageCount,
    warning: incomplete
      ? `${file.name}: Diagrammer og tegnede figurer i Word-filen kan mangle. Vedhæft filen som PDF, hvis de er vigtige.`
      : undefined,
  };
}

// Makes an attachment from a non-image file: the file is saved in IndexedDB
// under an id (so the viewer can open it later), plus what we send to the
// model and a small preview picture.
export async function fileToAttachment(file: File): Promise<FileAttachment> {
  if (file.size > MAX_FILE_SIZE) {
    throw new Error("Filen er for stor (maks 150 MB).");
  }
  const mime = file.type || "application/octet-stream";
  const ext = (file.name.split(".").pop() || "").toLowerCase();
  const isPdf = ext === "pdf" || mime === "application/pdf";
  const isWord = ext === "docx" || mime === DOCX_MIME;
  const isText = TEXT_EXTENSIONS.includes(ext) || mime.startsWith("text/");
  // A .doc file is the old Word format from before 2007 and a browser cannot
  // read it. Tell the pupil what to do and not just that it is not supported.
  if (ext === "doc") {
    throw new Error(
      "Gamle .doc filer kan ikke læses. Gem filen som .docx og prøv igen.",
    );
  }
  if (!isPdf && !isWord && !isText) {
    throw new Error("Filtypen understøttes ikke.");
  }

  // Save the file in IndexedDB and keep only this id in the chat history.
  const id = nanoid();
  try {
    await saveFileBlob(id, file);

    if (isPdf || isWord) {
      const result = await (isPdf ? extractPdf(file) : extractDocx(file)).catch(
        () => null,
      );
      // A file with no page that could be drawn gives the model nothing. So
      // it is not attached.
      if (!result?.images.length) {
        throw new Error(
          `${isPdf ? "Pdf" : "Word"}-filen kunne ikke læses. Er den beskyttet med en adgangskode?`,
        );
      }
      const { images, preview, warning, pageCount } = result;
      // The pictures are kept next to the file instead of in the chat. See
      // withFilePictures in the chat store.
      await saveFileImages(id, images);
      return {
        name: file.name,
        mime: isPdf ? "application/pdf" : DOCX_MIME,
        id,
        preview,
        warning,
        imageCount: images.length,
        imageTokens: images.map(imageTokensFromUrl),
        pageCount,
      };
    }

    // Only the start of a text file is used. So only read that much and not a
    // file that can be 150 MB. One character takes at most 4 bytes.
    const rawText = await file.slice(0, 4 * (MAX_TEXT_LENGTH + 1)).text();
    if (!rawText.trim())
      throw new Error("Filen indeholder ingen læsbar tekst.");
    const text = limitFileText(rawText);
    const warning =
      rawText.length > MAX_TEXT_LENGTH
        ? file.name + " er for lang. Kun begyndelsen blev læst."
        : undefined;
    return { name: file.name, mime, id, text, warning };
  } catch (error) {
    await deleteFileBlob(id);
    throw error;
  }
}
