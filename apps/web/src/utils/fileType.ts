import { IconName } from "../components/ui/Icon";

export type FileCategory =
  | "folder"
  | "image"
  | "video"
  | "pdf"
  | "doc"
  | "audio"
  | "archive"
  | "generic";

export interface FileTypeMeta {
  category: FileCategory;
  icon: IconName;
  color: string;
  label: string;
  previewable: boolean;
}

function isUntrustedHtmlFile(lowerMime: string, lowerName: string): boolean {
  return (
    lowerMime === "text/html" ||
    lowerMime === "application/xhtml+xml" ||
    /\.(html?|xhtml)$/i.test(lowerName)
  );
}

export function isTextFile(mime?: string, name?: string): boolean {
  const lowerMime = (mime || "").toLowerCase();
  const lowerName = (name || "").toLowerCase();
  if (isUntrustedHtmlFile(lowerMime, lowerName)) return false;
  if (lowerMime.startsWith("text/")) return true;
  if (
    lowerMime === "application/json" ||
    lowerMime === "application/javascript" ||
    lowerMime === "application/typescript" ||
    lowerMime === "application/xml"
  ) {
    return true;
  }
  return /\.(txt|md|markdown|json|csv|tsv|log|js|jsx|ts|tsx|css|scss|py|rs|go|c|cpp|h|java|sh|bash|zsh|yaml|yml|xml|sql|env|ini|conf|toml)$/i.test(
    lowerName,
  );
}

export function getFileTypeMeta(
  mime: string,
  kind?: string,
  name?: string,
): FileTypeMeta {
  if (kind === "folder") {
    return {
      category: "folder",
      icon: "folder",
      color: "text-[#444746] dark:text-[#C4C7C5]",
      label: "Folder",
      previewable: false,
    };
  }

  const lowerMime = (mime || "").toLowerCase();
  const lowerName = (name || "").toLowerCase();

  const isImageExt =
    /\.(png|jpe?g|gif|webp|bmp|svg|heic|ico|tiff|dng|raw|cr2|nef|arw)$/i.test(
      lowerName,
    );
  if (lowerMime.startsWith("image/") || isImageExt) {
    return {
      category: "image",
      icon: "image",
      color: "text-[#EA4335] dark:text-[#F28B82]",
      label: "Image",
      previewable: true,
    };
  }

  const isVideoExt = /\.(mp4|webm|mkv|mov|avi|wmv|flv|m4v)$/i.test(lowerName);
  if (lowerMime.startsWith("video/") || isVideoExt) {
    return {
      category: "video",
      icon: "video",
      color: "text-[#EA4335] dark:text-[#F28B82]",
      label: "Video",
      previewable: true,
    };
  }

  if (lowerMime === "application/pdf" || lowerName.endsWith(".pdf")) {
    return {
      category: "pdf",
      icon: "pdf",
      color: "text-[#EA4335] dark:text-[#F28B82]",
      label: "PDF",
      previewable: true,
    };
  }

  const isAudioExt = /\.(mp3|wav|ogg|m4a|flac|aac|wma|opus)$/i.test(lowerName);
  if (lowerMime.startsWith("audio/") || isAudioExt) {
    return {
      category: "audio",
      icon: "audio",
      color: "text-[#9334E6] dark:text-[#D7AEFB]",
      label: "Audio",
      previewable: true,
    };
  }

  if (
    lowerMime.includes("zip") ||
    lowerMime.includes("tar") ||
    lowerMime.includes("compressed") ||
    /\.(zip|tar|gz|rar|7z|bz2|xz)$/i.test(lowerName)
  ) {
    return {
      category: "archive",
      icon: "archive",
      color: "text-[#F29900] dark:text-[#FDD663]",
      label: "Archive",
      previewable: false,
    };
  }

  if (
    lowerMime.includes("spreadsheet") ||
    lowerMime.includes("excel") ||
    /\.(xls|xlsx|csv|tsv)$/i.test(lowerName)
  ) {
    return {
      category: "doc",
      icon: "doc",
      color: "text-[#0F9D58] dark:text-[#81C995]",
      label: "Spreadsheet",
      previewable: false,
    };
  }

  if (
    !isUntrustedHtmlFile(lowerMime, lowerName) &&
    (lowerMime.includes("text/") ||
      lowerMime.includes("word") ||
      lowerMime.includes("document") ||
      lowerMime.includes("presentation") ||
      lowerMime.includes("powerpoint") ||
      /\.(txt|md|doc|docx|ppt|pptx|rtf|json|xml)$/i.test(lowerName))
  ) {
    const isText = isTextFile(lowerMime, lowerName);
    return {
      category: "doc",
      icon: "doc",
      color: "text-[#1A73E8] dark:text-[#8AB4F8]",
      label: isText ? "Document" : "Office Document",
      previewable: isText,
    };
  }

  return {
    category: "generic",
    icon: "file",
    color: "text-[#5F6368] dark:text-[#9AA0A6]",
    label: "File",
    previewable: false,
  };
}
