// Upload of material to an assistant in "Byg din egen assistent" (SkoleGPT).
// Images, pdf and text files can be clicked or dropped in, like the attach
// button in the chat, and are saved on mask.files. In the chat, the text of
// pdf and text files is sent with the system prompt, after the line shown by
// UploadPromptLabel (getRequestContextPrompts), and the images go with the
// newest user message (withUploadedImages), both in app/store/chat.ts.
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
import { env } from "../utils/appsettings";
import Locale from "../locales";
import { Updater } from "../typing";

// the same file types as the attach button in the chat
const UPLOAD_ACCEPT =
  "image/png, image/jpeg, image/webp, image/heic, image/heif," + FILE_ACCEPT;
// at most this many images, as in a chat message
const MAX_IMAGES = 3;
// images are made this small, as in the chat
const IMAGE_MAX_BYTES = 256 * 1024;

// Images are kept as a small picture; pdf and text files are saved and their
// text is read out once (fileToAttachment).
async function toAttachment(file: File): Promise<FileAttachment> {
  if (isImageFile(file)) {
    const url = await compressImage(file, IMAGE_MAX_BYTES);
    return { name: file.name, mime: file.type, url, preview: url };
  }
  return fileToAttachment(file);
}

function isImage(file: FileAttachment) {
  return file.mime.startsWith("image/");
}

// Short label for an uploaded file, e.g. "PDF" or "TXT" (same as in the chat).
function fileTypeLabel(file: FileAttachment): string {
  if (file.mime === "application/pdf") return "PDF";
  const ext = (file.name.split(".").pop() || "").toUpperCase();
  return ext.slice(0, 4) || "FIL";
}

// Same check as getRequestContextPrompts, so the label shows only when the
// files are actually sent.
export function hasUploadedFiles(mask: Mask) {
  return !!env.MASK_GUIDED_EDITOR && (mask.files?.length ?? 0) > 0;
}

// "Svar ud fra det uploadede materiale": sent after the system prompt when
// there are uploaded files, so it is shown as a label in the system prompt
// field.
export function UploadPromptLabel() {
  return (
    <div className={styles["system-prompt-upload"]}>
      {Locale.Mask.Config.UploadPrompt}
    </div>
  );
}

// The uploaded files as small cards, with a remove button.
function FileList(props: {
  files: FileAttachment[];
  readonly?: boolean;
  onRemove: (index: number) => void;
}) {
  return (
    <div className={chatStyle["attach-list"]}>
      {props.files.map((file, index) => (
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
              onClick={() => props.onRemove(index)}
            >
              <PlusIcon />
            </button>
          )}
        </div>
      ))}
    </div>
  );
}

// The upload field and the list of the assistant's files. A fragment, so the
// parts sit directly in the field like the other fields.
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
      let imageCount = files.filter(isImage).length;
      for (const file of picked) {
        if (isImageFile(file)) {
          if (imageCount >= MAX_IMAGES) {
            showToast(`Du kan højst uploade ${MAX_IMAGES} billeder.`);
            continue;
          }
          imageCount += 1;
        }
        const attachment = await toAttachment(file);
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

  // the saved file is kept (no deleteFileBlob): chats started from this
  // assistant may still use it
  function removeFile(index: number) {
    props.updateMask((mask) => {
      mask.files = (mask.files ?? []).filter((_, i) => i !== index);
    });
  }

  return (
    <>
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
        <FileList
          files={files}
          readonly={props.readonly}
          onRemove={removeFile}
        />
      )}
    </>
  );
}
