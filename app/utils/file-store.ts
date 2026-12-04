import { delMany, get, promisifyRequest, type UseStore } from "idb-keyval";
import { createBrowserStore } from "./indexeddb-store";
import type { PageText } from "./docx-pages";

// Store attachment files separately. Chats refer to the files by ID.
const DELETED = ":deleted";
let filesStore: UseStore | undefined;
const files = () =>
  (filesStore ??= createBrowserStore("chatbib-files", "files"));
let deletedAtStart: unknown;
let wiping = false;

export function setFileDeletionTime(deleted: unknown): void {
  deletedAtStart = deleted;
}
export function stopFileSaves(): void {
  wiping = true;
}

// Store page pictures separately so each update to a reply doesn't save them again.
const imagesKey = (id: string) => id + ":images";
// The Word viewer uses the saved words to make each page searchable.
const textsKey = (id: string) => id + ":texts";

async function saveGuarded(
  key: IDBValidKey,
  value: Blob | string[] | PageText[],
): Promise<void> {
  try {
    if (wiping) throw new Error("Data was deleted");
    await files()("readwrite", (store) => {
      const finished = promisifyRequest(store.transaction);
      const deleted = store.get(DELETED);
      // Check the deletion marker in the same transaction as the save.
      // Another tab must not clear the files between this check and the save.
      deleted.onsuccess = () => {
        if (
          wiping ||
          (deleted.result !== undefined && deleted.result !== deletedAtStart)
        ) {
          wiping = true;
          store.transaction.abort();
          return;
        }
        try {
          store.put(value, key);
        } catch {
          store.transaction.abort();
        }
      };
      return finished;
    });
  } catch {
    throw new Error("Filen kunne ikke gemmes. Prøv igen.");
  }
}

export function saveFileBlob(id: string, blob: Blob): Promise<void> {
  return saveGuarded(id, blob);
}

export function saveFileImages(id: string, images: string[]): Promise<void> {
  return saveGuarded(imagesKey(id), images);
}

// The words are only used for search. So a failed save is ignored and the file
// stays attached. A save that is refused because the data was deleted still
// stops the upload.
export async function saveFileTexts(
  id: string,
  texts: PageText[],
): Promise<void> {
  try {
    await saveGuarded(textsKey(id), texts);
  } catch (error) {
    if (wiping) throw error;
  }
}

export async function loadFileBlob(id: string): Promise<Blob | null> {
  try {
    const value = await get(id, files());
    return value instanceof Blob ? value : null;
  } catch {
    return null;
  }
}

export async function loadFileImages(id: string): Promise<string[] | null> {
  try {
    const value = await get(imagesKey(id), files());
    return Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

export async function loadFileTexts(id: string): Promise<PageText[] | null> {
  try {
    const value = await get(textsKey(id), files());
    return Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

export async function deleteFileBlob(id: string): Promise<void> {
  if (wiping) return;
  try {
    // Delete the original file, its page pictures and its search text together.
    await delMany([id, imagesKey(id), textsKey(id)], files());
  } catch {
    // Allow removal from the chat even if deleting the saved file fails.
  }
}

export async function clearFileBlobs(
  deletedAt: string | number,
  superseded: () => boolean = () => false,
): Promise<void> {
  wiping = true;
  if (!window.indexedDB) return;
  try {
    await files()("readwrite", (store) => {
      const finished = promisifyRequest(store.transaction);
      // Check inside the transaction so a delayed deletion cannot remove newer
      // files or replace the newer deletion marker.
      if (superseded()) return finished;
      try {
        store.clear();
        store.put(deletedAt, DELETED);
      } catch {
        store.transaction.abort();
      }
      return finished;
    });
  } catch (error) {
    if (error instanceof Error && error.name === "TimeoutError") throw error;
    throw new Error("The attached files were not deleted");
  }
}
