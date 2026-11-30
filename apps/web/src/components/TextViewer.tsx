import React, { useState, useEffect } from "react";
import { Icon } from "./ui/Icon";
import { formatBytes } from "../utils/folderTree";
import { copyToClipboard } from "../lib/utils";

interface TextViewerProps {
  blob?: Blob | null;
  blobUrl: string;
  name: string;
  size: number;
}

export const TextViewer: React.FC<TextViewerProps> = ({
  blob,
  blobUrl,
  name,
  size,
}) => {
  const [content, setContent] = useState<string>("");
  const [isLoading, setIsLoading] = useState(true);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setIsLoading(true);
    setError(null);

    const loadText = blob
      ? blob.text()
      : fetch(blobUrl).then((res) => {
          if (!res.ok) throw new Error(`Failed to load document (${res.status})`);
          return res.text();
        });

    loadText
      .then((text) => {
        if (active) {
          setContent(text);
          setIsLoading(false);
        }
      })
      .catch((err) => {
        if (active) {
          setError(err.message || "Failed to load text content");
          setIsLoading(false);
        }
      });

    return () => {
      active = false;
    };
  }, [blob, blobUrl]);

  const handleCopy = async () => {
    const ok = await copyToClipboard(content);
    if (ok) {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }
  };

  const lines = content.split("\n");

  return (
    <div
      data-testid="text-viewer"
      className="flex flex-col w-full max-w-4xl h-[75vh] rounded-2xl bg-[#1E1F20] text-[#E3E3E3] border border-white/10 shadow-2xl overflow-hidden backdrop-blur-md animate-in fade-in duration-150"
    >
      {/* Header Bar */}
      <div className="flex items-center justify-between px-4 py-3 bg-[#131314] border-b border-white/10 shrink-0">
        <div className="flex items-center gap-2.5 overflow-hidden">
          <Icon name="doc" size={18} className="text-[#8AB4F8] shrink-0" />
          <span
            title={name}
            className="text-xs font-semibold text-white truncate max-w-sm"
          >
            {name}
          </span>
          <span className="text-[11px] font-mono text-white/50 shrink-0">
            ({formatBytes(size)} • {lines.length} lines)
          </span>
        </div>

        <button
          type="button"
          onClick={handleCopy}
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/15 text-white text-xs font-medium transition-colors cursor-pointer"
          title="Copy full content"
        >
          <Icon
            name={copied ? "check" : "copy"}
            size={14}
            className={copied ? "text-emerald-400" : ""}
          />
          <span>{copied ? "Copied" : "Copy"}</span>
        </button>
      </div>

      {/* Main Content Area */}
      {isLoading ? (
        <div className="flex-1 flex items-center justify-center text-xs font-mono text-white/50">
          Loading document text...
        </div>
      ) : error ? (
        <div className="flex-1 flex items-center justify-center text-xs font-mono text-red-400 p-4 text-center">
          {error}
        </div>
      ) : (
        <div className="flex-1 overflow-auto p-4 font-mono text-xs leading-relaxed select-text">
          <div className="flex min-w-full">
            {/* Line numbers */}
            <div className="select-none text-right pr-4 text-white/30 font-mono shrink-0 border-r border-white/10 mr-4">
              {lines.map((_, idx) => (
                <div key={idx}>{idx + 1}</div>
              ))}
            </div>
            {/* Text lines */}
            <pre className="flex-1 text-[#E3E3E3] font-mono whitespace-pre overflow-x-auto m-0">
              {content}
            </pre>
          </div>
        </div>
      )}
    </div>
  );
};
