import { FileAttachment } from "../client/api";
import { nanoid } from "nanoid";
import {
  saveFileBlob,
  saveFileImages,
  saveFileTexts,
  deleteFileBlob,
} from "./file-store";
import type { PageText } from "./docx-pages";
import { imageTokensFromUrl } from "./gemma-image-tokens";

// The model reads Word and PDF pages as pictures and text files as text.

// PDF and Word files with more pages than this are refused. One message also
// has room for about this many pages and pictures in all.
const MAX_PAGES = 80;
// A text file with more characters than this is refused.
const MAX_TEXT_LENGTH = 80000;
// The file itself is kept in IndexedDB, not localStorage, so big files still
// work after a reload without filling up the small chat history.
const MAX_FILE_SIZE = 150 * 1024 * 1024;
const PREVIEW_WIDTH = 200;

// Use a larger picture for the model so it can read small print and tables.
const PAGE_IMAGE_WIDTH = 1000;

// Page pictures are sent again with later messages, so keep each JPEG small.
const MAX_FILE_IMAGE_SIZE = 256 * 1024;

type PagePictures = {
  // Starts with page one. There can be fewer pictures than pages.
  images: string[];
  // The Word viewer uses these words for search. The browser handles PDF search.
  texts?: PageText[];
  preview: string;
  // Total pages in the document, including any we couldn't draw.
  pageCount: number;
};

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

// Ends every message about the limit so the pupil sees the number.
export const ATTACH_LIMIT = `Du kan højst vedhæfte ${MAX_PAGES} sider og billeder i alt.`;

// What the pupil sees when a text file is too long to be sent in full.
export function tooLong(name: string) {
  return `Teksten i ${name} er for lang. Gør den kortere og prøv igen.`;
}

function canvasToJpeg(canvas: HTMLCanvasElement): string {
  // A detailed scan can still be too large at the lowest quality.
  let image = "";
  for (const quality of [0.7, 0.6, 0.5, 0.4, 0.3]) {
    image = canvas.toDataURL("image/jpeg", quality);
    if (image.length <= MAX_FILE_IMAGE_SIZE) break;
  }
  // A canvas that is too large can return "data:," instead of a picture.
  return image.startsWith("data:image/") ? image : "";
}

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
    // Free the canvas even if drawing fails. Large pages can use up an iPad's
    // memory.
    canvas.width = 0;
  }
}

async function extractPdf(file: File): Promise<PagePictures> {
  // Use the legacy build of PDF.js for school iPads that run older Safari versions.
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  // Serve the matching worker from public. Bundling it breaks the build.
  pdfjs.GlobalWorkerOptions.workerSrc = "/pdf.worker.min.mjs";

  const data = await file.arrayBuffer();
  const images: string[] = [];
  let preview = "";
  let totalPages = 0;
  // Each worker holds the whole PDF until we destroy its loading task.
  const loading = pdfjs.getDocument({
    data,
    // Some scanned pages need the image decoders that come with this worker.
    wasmUrl: "/pdfjs-wasm/",
    // Some fonts need the matching character maps, especially in Chinese, Japanese
    // and Korean PDFs.
    cMapUrl: "/pdfjs-cmaps/",
    cMapPacked: true,
  });
  try {
    const pdf = await loading.promise;
    totalPages = pdf.numPages;
    // A file with too many pages is refused. So do not draw any of them.
    const pageCount = totalPages > MAX_PAGES ? 0 : totalPages;
    for (let page = 1; page <= pageCount; page += 1) {
      let pdfPage;
      try {
        pdfPage = await pdf.getPage(page);
        const image = await renderPdfPage(pdfPage, PAGE_IMAGE_WIDTH);
        // Stop at the first missing picture so page numbers still match the PDF.
        if (!image) break;
        images.push(image);
        if (page === 1) {
          try {
            preview = await renderPdfPage(pdfPage);
          } catch {
            // The model can still read the page if the small preview fails.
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

async function extractDocx(file: File): Promise<PagePictures> {
  const { docxToPageImages } = await import("./docx-pages");
  return docxToPageImages(
    file,
    MAX_PAGES,
    PAGE_IMAGE_WIDTH,
    PREVIEW_WIDTH,
    canvasToJpeg,
  );
}

// Keep the original file in IndexedDB so the pupil can reopen it from the chat.
export async function fileToAttachment(file: File): Promise<FileAttachment> {
  if (file.size > MAX_FILE_SIZE) {
    throw new Error("Filen er for stor (maks 150 MB).");
  }
  const mime = file.type || "application/octet-stream";
  const ext = (file.name.split(".").pop() || "").toLowerCase();
  const isPdf = ext === "pdf" || mime === "application/pdf";
  const isWord = ext === "docx" || mime === DOCX_MIME;
  const isText = TEXT_EXTENSIONS.includes(ext) || mime.startsWith("text/");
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
      if (result && result.pageCount > MAX_PAGES) {
        throw new Error(`${file.name} har for mange sider. ${ATTACH_LIMIT}`);
      }
      if (!result?.images.length) {
        throw new Error(
          `${isPdf ? "Pdf" : "Word"}-filen kunne ikke læses. Er den beskyttet med en adgangskode?`,
        );
      }
      const { images, texts, preview, pageCount } = result;
      // The model must get every page. So refuse a file where a page could not
      // be drawn.
      if (images.length < pageCount) {
        throw new Error(
          `Kun ${images.length} af ${pageCount} sider i ${file.name} kunne læses. Filen blev ikke vedhæftet.`,
        );
      }
      // Load the page pictures when sending a request so they stay out of chat
      // history.
      await saveFileImages(id, images);
      if (texts) await saveFileTexts(id, texts);
      return {
        name: file.name,
        mime: isPdf ? "application/pdf" : DOCX_MIME,
        id,
        preview,
        imageCount: images.length,
        imageTokens: images.map(imageTokensFromUrl),
        pageCount,
      };
    }

    // A text file is sent in full or not at all. So read just enough to see
    // if it is too long and not a file that can be 150 MB. One character takes
    // at most 4 bytes.
    const text = await file.slice(0, 4 * (MAX_TEXT_LENGTH + 1)).text();
    if (!text.trim()) throw new Error("Filen indeholder ingen læsbar tekst.");
    if (text.length > MAX_TEXT_LENGTH) throw new Error(tooLong(file.name));
    return { name: file.name, mime, id, text };
  } catch (error) {
    await deleteFileBlob(id);
    throw error;
  }
}
