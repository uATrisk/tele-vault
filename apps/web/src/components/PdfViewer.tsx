import React from "react";
import { Icon } from "./ui/Icon";
import { formatBytes } from "../utils/folderTree";

interface PdfViewerProps {
  blobUrl: string;
  name: string;
  size: number;
}

export const PdfViewer: React.FC<PdfViewerProps> = ({
  blobUrl,
  name,
  size,
}) => {
  return (
    <div
      data-testid="pdf-viewer"
      className="flex flex-col w-full max-w-5xl h-[82vh] rounded-2xl bg-[#1E1F20] border border-white/10 shadow-2xl overflow-hidden backdrop-blur-md animate-in fade-in duration-150"
    >
      {/* Header Bar */}
      <div className="flex items-center justify-between px-4 py-2.5 bg-[#131314] border-b border-white/10 shrink-0">
        <div className="flex items-center gap-2 overflow-hidden">
          <Icon name="pdf" size={18} className="text-[#F28B82] shrink-0" />
          <span
            title={name}
            className="text-xs font-semibold text-white truncate max-w-sm"
          >
            {name}
          </span>
          <span className="text-[11px] font-mono text-white/50 shrink-0">
            ({formatBytes(size)})
          </span>
        </div>

        <a
          href={blobUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/15 text-white text-xs font-medium transition-colors cursor-pointer"
          title="Open in new browser tab"
        >
          <Icon name="open_in_new" size={14} />
          <span>Open in tab</span>
        </a>
      </div>

      {/* Embedded PDF Viewer */}
      <div className="flex-1 w-full h-full bg-[#2A2B2D]">
        <iframe
          src={blobUrl}
          className="w-full h-full border-none bg-white"
          title={name}
        />
      </div>
    </div>
  );
};
