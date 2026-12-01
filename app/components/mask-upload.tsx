// The upload field in the SkoleGPT edit assistant window: click or drop
// files, a warning against personal data, and the list of the assistant's
// files. The same files as the attach button in the chat (images, pdf and
// text files), saved on mask.files.
import { useState } from "react";
import styles from "./mask-upload.module.scss";
import chatStyle from "./chat.module.scss";
import LoadingButtonIcon from "../icons/loading.svg";
import AttachIcon from "../icons/attach.svg";
import PlusIcon from "../icons/plus.svg";
import WarningIcon from "../icons/warning-filled.svg";
import { Mask } from "../store/mask";
import { FileAttachment } from "../client/api";
import { showToast } from "./ui-lib";
import {
  fileToAttachment,
  isImageFile,
  FILE_ACCEPT,
} from "../utils/attachment";
import { compressImage } from "../utils/chat";
import Locale from "../locales";
import { Updater } from "../typing";

// the same file types as the attach button in the chat
const UPLOAD_ACCEPT =
  "image/png, image/jpeg, image/webp, image/heic, image/heif," + FILE_ACCEPT;
// at most this many images, as in a chat message
const MAX_IMAGES = 3;

// Images are made small (like in the chat) and kept as a picture on the
// assistant. Pdf and text files are saved and their text read out once
// (fileToAttachment).
async function toAttachment(file: File): Promise<FileAttachment> {
  if (isImageFile(file)) {
    const url = await compressImage(file, 256 * 1024);
    return { name: file.name, mime: file.type, url, preview: url };
  }
  return fileToAttachment(file);
}

// Short label for an uploaded file, e.g. "PDF" or "TXT" (same as in the chat).
function fileTypeLabel(file: { mime: string; name: string }): string {
  if (file.mime === "application/pdf") return "PDF";
  const ext = (file.name.split(".").pop() || "").toUpperCase();
  return ext.slice(0, 4) || "FIL";
}

export function MaskUpload(props: {
  mask: Mask;
  updateMask: Updater<Mask>;
  readonly?: boolean;
}) {
  const files = props.mask.files ?? [];
  const [uploading, setUploading] = useState(false);

  async function addFiles(picked: File[]) {
    if (props.readonly || picked.length === 0) return;
    setUploading(true);
    try {
      let images = files.filter((file) => file.mime.startsWith("image/"));
      for (const file of picked) {
        if (isImageFile(file) && images.length >= MAX_IMAGES) {
          showToast(`Du kan højst uploade ${MAX_IMAGES} billeder.`);
          continue;
        }
        const attachment = await toAttachment(file);
        if (isImageFile(file)) images = [...images, attachment];
        props.updateMask((mask) => {
          mask.files = [...(mask.files ?? []), attachment];
        });
      }
    } catch (e: any) {
      showToast(e?.message || "Kunne ikke uploade filen.");
    } finally {
      setUploading(false);
    }
  }

  function pickFiles() {
    const fileInput = document.createElement("input");
    fileInput.type = "file";
    fileInput.accept = UPLOAD_ACCEPT;
    fileInput.multiple = true;
    fileInput.onchange = (event: any) =>
      addFiles(Array.from(event.target.files || []));
    fileInput.click();
  }

  // a fragment, so the parts sit directly in the field like the other fields
  return (
    <>
      {/* like the attach button in the chat: click or drop files here */}
      <button
        type="button"
        className={styles["upload-field"]}
        disabled={props.readonly || uploading}
        onClick={pickFiles}
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          addFiles(Array.from(e.dataTransfer?.files || []));
        }}
      >
        {uploading ? (
          <LoadingButtonIcon className={styles["upload-plus"]} />
        ) : (
          <AttachIcon className={styles["upload-plus"]} />
        )}
        <span className={styles["upload-hint"]}>
          {Locale.Mask.Config.UploadHint}
        </span>
        {/* spans, as a button can't hold a div */}
        <span className={styles["upload-warning"]}>
          <WarningIcon />
          <span>{Locale.Mask.Config.UploadWarning}</span>
        </span>
      </button>
      {files.length > 0 && (
        <div className={chatStyle["attach-list"]}>
          {files.map((file, index) => (
            <div className={chatStyle["attach-item"]} key={file.id ?? index}>
              <div
                className={chatStyle["attach-item-file"]}
                style={{ cursor: "default" }}
                title={file.name}
              >
                {file.preview ? (
                  <>
                    <img
                      className={chatStyle["attach-item-file-preview"]}
                      src={file.preview}
                      alt=""
                    />
                    <span className={chatStyle["attach-item-file-badge"]}>
                      {fileTypeLabel(file)}
                    </span>
                  </>
                ) : (
                  <span className={chatStyle["attach-item-file-label"]}>
                    {fileTypeLabel(file)}
                  </span>
                )}
              </div>
              {!props.readonly && (
                <button
                  type="button"
                  className={chatStyle["attach-remove"]}
                  title="Fjern"
                  // the saved file is kept (no deleteFileBlob): chats
                  // started from this assistant may still use it
                  onClick={() =>
                    props.updateMask((mask) => {
                      mask.files = (mask.files ?? []).filter(
                        (_, i) => i !== index,
                      );
                    })
                  }
                >
                  <PlusIcon />
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </>
  );
}
