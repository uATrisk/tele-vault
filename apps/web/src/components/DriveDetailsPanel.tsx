import React, { useState, useEffect, useMemo } from "react";
import { ItemManifest } from "@televault/crypto";
import { Icon } from "./ui/Icon";
import { IconButton } from "./ui/IconButton";
import { getFileTypeMeta } from "../utils/fileType";
import {
  formatBytes,
  formatDriveDate,
  getBreadcrumbs,
} from "../utils/folderTree";
import { api } from "../api";
import { idb } from "../db";
import { decryptThumbnail, hexToBytes } from "@televault/crypto";
import { parseExifFromBuffer, ExifData } from "../utils/exifParser";
import { getCompanionItem, isLivePhotoItem } from "../utils/repairThumbnails";
import { toast } from "./ui/Toaster";
import { copyToClipboard } from "../lib/utils";

interface DriveDetailsPanelProps {
  isOpen: boolean;
  onClose: () => void;
  selectedItems: ItemManifest[];
  currentFolder: ItemManifest | null;
  allItems: ItemManifest[];
  thumbKey: CryptoKey | null;
  masterKey?: CryptoKey | null;
}

export const DriveDetailsPanel: React.FC<DriveDetailsPanelProps> = ({
  isOpen,
  onClose,
  selectedItems,
  currentFolder,
  allItems,
  thumbKey,
  masterKey,
}) => {
  const [thumbUrl, setThumbUrl] = useState<string | null>(null);
  const [exifData, setExifData] = useState<ExifData | null>(null);
  const [copiedSha, setCopiedSha] = useState(false);

  // If exactly one item selected, show that; otherwise if 0, show current folder
  const activeItem = selectedItems.length === 1 ? selectedItems[0] : null;
  const isMulti = selectedItems.length > 1;

  const companionItem = useMemo(() => {
    if (!activeItem) return null;
    return getCompanionItem(activeItem, allItems);
  }, [activeItem, allItems]);

  const isLive = Boolean(
    activeItem && (companionItem || isLivePhotoItem(activeItem, allItems)),
  );

  const folderStats = useMemo(() => {
    if (!activeItem || activeItem.kind !== "folder") return null;
    let count = 0;
    let totalBytes = 0;
    const directChildren = allItems.filter(
      (i) => (i.parentId ?? null) === activeItem.id && !i.trashed,
    );
    const queue = [activeItem.id];
    const visited = new Set<string>(queue);
    while (queue.length > 0) {
      const parentId = queue.shift()!;
      for (const item of allItems) {
        if (!item.trashed && (item.parentId ?? null) === parentId) {
          if (item.kind === "folder") {
            if (!visited.has(item.id)) {
              visited.add(item.id);
              queue.push(item.id);
            }
          } else {
            count++;
            totalBytes += item.size || 0;
          }
        }
      }
    }
    return {
      directItems: directChildren.length,
      totalFiles: count,
      totalBytes,
    };
  }, [activeItem, allItems]);

  useEffect(() => {
    let active = true;
    let url: string | null = null;

    async function loadThumb() {
      setThumbUrl(null);
      setExifData(null);
      if (!activeItem || !thumbKey) return;
      const meta = getFileTypeMeta(
        activeItem.mime,
        activeItem.kind,
        activeItem.name,
      );
      if (!meta.previewable) return;

      try {
        const cached = await idb.getCachedThumb(activeItem.id);
        if (cached && active) {
          const u8 = new Uint8Array(cached as any);
          const isJpeg = u8.length >= 2 && u8[0] === 0xff && u8[1] === 0xd8;
          const parsed = parseExifFromBuffer(u8);
          if (parsed && active) setExifData(parsed);
          const blob = new Blob([cached as BlobPart], {
            type: isJpeg ? "image/jpeg" : "image/webp",
          });
          url = URL.createObjectURL(blob);
          setThumbUrl(url);
          return;
        }

        const thumbs = await api.getThumbs([activeItem.id]);
        if (!thumbs[activeItem.id] || !active) return;
        const cipherBytes = hexToBytes(thumbs[activeItem.id]);
        const plainBytes = await decryptThumbnail(
          thumbKey,
          hexToBytes(activeItem.id),
          cipherBytes,
        );
        const u8 = new Uint8Array(plainBytes);
        const isJpeg = u8.length >= 2 && u8[0] === 0xff && u8[1] === 0xd8;
        const parsed = parseExifFromBuffer(u8);
        if (parsed && active) setExifData(parsed);

        const blob = new Blob([plainBytes as BlobPart], {
          type: isJpeg ? "image/jpeg" : "image/webp",
        });
        url = URL.createObjectURL(blob);
        if (active) setThumbUrl(url);
        idb.setCachedThumb(activeItem.id, plainBytes).catch(() => {});
      } catch {}
    }

    loadThumb();

    return () => {
      active = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [activeItem?.id, thumbKey]);

  if (!isOpen) return null;

  return (
    <aside className="w-80 lg:w-96 h-full bg-surface border-l border-divider/40 flex flex-col shrink-0 select-none overflow-y-auto animate-in slide-in-from-right-4 duration-150">
      {/* Header */}
      <div className="flex items-center justify-between h-14 px-4 border-b border-divider/30">
        <div className="flex items-center gap-2 overflow-hidden">
          <span className="font-medium text-text-primary truncate">
            {isMulti
              ? `${selectedItems.length} items selected`
              : activeItem
                ? activeItem.name
                : currentFolder
                  ? currentFolder.name
                  : "My Drive"}
          </span>
        </div>
        <IconButton
          size="sm"
          aria-label="Close details panel"
          onClick={onClose}
        >
          <Icon name="close" size={18} />
        </IconButton>
      </div>

      <div className="p-4 space-y-6 text-sm">
        {/* Multi-selection summary */}
        {isMulti && (
          <div className="space-y-3">
            <div className="p-4 rounded-xl bg-card text-center space-y-1">
              <div className="text-2xl font-bold text-text-primary">
                {selectedItems.length}
              </div>
              <div className="text-xs text-text-secondary">Selected items</div>
            </div>
            <div className="flex justify-between py-2 border-b border-divider/30 text-xs">
              <span className="text-text-secondary">Combined size</span>
              <span className="font-medium text-text-primary">
                {formatBytes(selectedItems.reduce((acc, i) => acc + i.size, 0))}
              </span>
            </div>
          </div>
        )}

        {/* Single item details */}
        {activeItem && (
          <>
            {/* Preview Area */}
            <div className="w-full aspect-video bg-card rounded-xl overflow-hidden flex items-center justify-center border border-divider/30">
              {thumbUrl ? (
                <img
                  src={thumbUrl}
                  alt={activeItem.name}
                  className="w-full h-full object-cover"
                />
              ) : (
                <Icon
                  name={
                    getFileTypeMeta(
                      activeItem.mime,
                      activeItem.kind,
                      activeItem.name,
                    ).icon
                  }
                  size={48}
                  className={
                    getFileTypeMeta(
                      activeItem.mime,
                      activeItem.kind,
                      activeItem.name,
                    ).color
                  }
                />
              )}
            </div>

            {/* Properties List */}
            <div className="space-y-3 text-xs">
              <h3 className="text-sm font-semibold text-text-primary">
                File details
              </h3>

              <div className="flex justify-between py-1.5 border-b border-divider/30">
                <span className="text-text-secondary">Type</span>
                <span className="font-medium text-text-primary">
                  {
                    getFileTypeMeta(
                      activeItem.mime,
                      activeItem.kind,
                      activeItem.name,
                    ).label
                  }
                </span>
              </div>

              {activeItem.kind === "folder" && folderStats ? (
                <>
                  <div className="flex justify-between py-1.5 border-b border-divider/30">
                    <span className="text-text-secondary">Contains</span>
                    <span className="font-medium text-text-primary">
                      {folderStats.directItems}{" "}
                      {folderStats.directItems === 1 ? "item" : "items"}
                    </span>
                  </div>
                  <div className="flex justify-between py-1.5 border-b border-divider/30">
                    <span className="text-text-secondary">Folder size</span>
                    <span className="font-medium text-text-primary">
                      {formatBytes(folderStats.totalBytes)}
                    </span>
                  </div>
                </>
              ) : (
                <div className="flex justify-between py-1.5 border-b border-divider/30">
                  <span className="text-text-secondary">Size</span>
                  <span className="font-medium text-text-primary">
                    {formatBytes(activeItem.size)}
                  </span>
                </div>
              )}

              <div className="flex justify-between py-1.5 border-b border-divider/30">
                <span className="text-text-secondary">Location</span>
                <span className="font-medium text-text-primary truncate max-w-[180px]">
                  {getBreadcrumbs(allItems, activeItem.parentId ?? null)
                    .map((c) => c.name)
                    .join(" / ") || "My Drive"}
                </span>
              </div>

              {activeItem.takenAt && (
                <div className="flex justify-between py-1.5 border-b border-divider/30">
                  <span className="text-text-secondary">Created / Taken</span>
                  <span className="font-medium text-text-primary">
                    {formatDriveDate(activeItem.takenAt)}
                  </span>
                </div>
              )}

              <div className="flex justify-between py-1.5 border-b border-divider/30">
                <span className="text-text-secondary">Uploaded</span>
                <span className="font-medium text-text-primary">
                  {formatDriveDate(activeItem.uploadedAt)}
                </span>
              </div>

              {activeItem.trashed && (
                <div className="flex justify-between py-1.5 border-b border-divider/30 text-amber-600 dark:text-amber-400">
                  <span>Status</span>
                  <span className="font-medium">
                    {activeItem.trashedAt
                      ? `In Trash (since ${formatDriveDate(activeItem.trashedAt)})`
                      : "In Trash"}
                  </span>
                </div>
              )}

              {activeItem.width && activeItem.height && (
                <div className="flex justify-between py-1.5 border-b border-divider/30">
                  <span className="text-text-secondary">Dimensions</span>
                  <span className="font-medium text-text-primary">
                    {activeItem.width} × {activeItem.height} px
                  </span>
                </div>
              )}

              {activeItem.durationMs && (
                <div className="flex justify-between py-1.5 border-b border-divider/30">
                  <span className="text-text-secondary">Duration</span>
                  <span className="font-medium text-text-primary">
                    {Math.floor(activeItem.durationMs / 1000)}s
                  </span>
                </div>
              )}
            </div>

            {/* Zero-Knowledge & Encryption Section */}
            <div className="p-3.5 rounded-xl bg-accent/5 border border-accent/20 space-y-1.5">
              <div className="flex items-center gap-2 text-accent font-medium text-xs">
                <Icon name="shield" size={16} />
                <span>Private Vault Storage</span>
              </div>
              <p className="text-[11px] text-text-secondary leading-normal">
                End-to-end encrypted with AES-256-GCM. Stored as{" "}
                <strong className="text-text-primary">
                  {activeItem.chunks?.length || 0} encrypted part(s)
                </strong>{" "}
                in Telegram.
              </p>
            </div>

            {/* Live Photo Companion Link */}
            {isLive && (
              <div className="p-3.5 rounded-xl bg-card border border-divider/40 space-y-1.5">
                <div className="flex items-center gap-2 text-text-primary font-medium text-xs">
                  <span className="flex items-center justify-center w-4 h-4 rounded-full bg-accent/20 text-accent">
                    <Icon name="play_arrow" size={10} />
                  </span>
                  <span>Apple Live Photo</span>
                </div>
                <p className="text-[11px] text-text-secondary leading-normal">
                  {companionItem ? (
                    <>
                      Paired with{" "}
                      <span className="font-mono text-text-primary">
                        {companionItem.name}
                      </span>
                    </>
                  ) : (
                    "Interactive motion clip attached"
                  )}
                </p>
              </div>
            )}

            {/* Camera & Optical EXIF Section */}
            {exifData &&
              (exifData.make ||
                exifData.model ||
                exifData.lensModel ||
                exifData.fNumber ||
                exifData.exposureTime ||
                exifData.iso ||
                exifData.focalLength) && (
                <div className="p-3.5 rounded-xl bg-card border border-divider/40 space-y-2">
                  <div className="flex items-center gap-2 text-text-primary font-medium text-xs">
                    <Icon name="info" size={14} className="text-accent" />
                    <span>Camera & Optics</span>
                  </div>
                  <div className="grid grid-cols-2 gap-2 pt-1 text-[11px]">
                    {(exifData.make || exifData.model) && (
                      <div className="col-span-2">
                        <span className="text-text-secondary block text-[10px] uppercase tracking-wider">
                          Camera
                        </span>
                        <span className="font-medium text-text-primary">
                          {[exifData.make, exifData.model]
                            .filter(Boolean)
                            .join(" ")}
                        </span>
                      </div>
                    )}
                    {exifData.lensModel && (
                      <div className="col-span-2">
                        <span className="text-text-secondary block text-[10px] uppercase tracking-wider">
                          Lens
                        </span>
                        <span className="font-medium text-text-primary truncate block">
                          {exifData.lensModel}
                        </span>
                      </div>
                    )}
                    {exifData.focalLength && (
                      <div>
                        <span className="text-text-secondary block text-[10px] uppercase tracking-wider">
                          Focal Length
                        </span>
                        <span className="font-medium text-text-primary">
                          {exifData.focalLength} mm
                        </span>
                      </div>
                    )}
                    {exifData.fNumber && (
                      <div>
                        <span className="text-text-secondary block text-[10px] uppercase tracking-wider">
                          Aperture
                        </span>
                        <span className="font-medium text-text-primary">
                          ƒ/{exifData.fNumber}
                        </span>
                      </div>
                    )}
                    {exifData.exposureTime && (
                      <div>
                        <span className="text-text-secondary block text-[10px] uppercase tracking-wider">
                          Shutter
                        </span>
                        <span className="font-medium text-text-primary">
                          {exifData.exposureTime.endsWith("s")
                            ? exifData.exposureTime
                            : `${exifData.exposureTime}s`}
                        </span>
                      </div>
                    )}
                    {exifData.iso && (
                      <div>
                        <span className="text-text-secondary block text-[10px] uppercase tracking-wider">
                          ISO
                        </span>
                        <span className="font-medium text-text-primary">
                          {exifData.iso}
                        </span>
                      </div>
                    )}
                  </div>
                </div>
              )}

            {/* GPS Location & Maps Section */}
            {exifData &&
              typeof exifData.latitude === "number" &&
              typeof exifData.longitude === "number" && (
                <div className="p-3.5 rounded-xl bg-card border border-divider/40 space-y-2.5">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2 text-text-primary font-medium text-xs">
                      <Icon
                        name="location_on"
                        size={14}
                        className="text-rose-500 dark:text-rose-400"
                      />
                      <span>Location</span>
                    </div>
                    {exifData.altitude !== undefined && (
                      <span className="text-[10px] text-text-secondary font-mono">
                        {exifData.altitude}m alt
                      </span>
                    )}
                  </div>

                  {/* Embedded OpenStreetMap Preview Tile */}
                  <div className="relative w-full h-28 rounded-lg overflow-hidden border border-divider/40 bg-surface select-none">
                    <iframe
                      title="Location preview"
                      width="100%"
                      height="100%"
                      loading="lazy"
                      className="border-0 pointer-events-none opacity-90"
                      src={`https://www.openstreetmap.org/export/embed.html?bbox=${exifData.longitude - 0.008}%2C${exifData.latitude - 0.005}%2C${exifData.longitude + 0.008}%2C${exifData.latitude + 0.005}&layer=mapnik&marker=${exifData.latitude}%2C${exifData.longitude}`}
                    />
                  </div>

                  <div className="text-xs font-mono text-text-primary bg-surface/80 px-2.5 py-1.5 rounded-lg border border-divider/30 flex items-center justify-between">
                    <span>
                      {exifData.latitude.toFixed(6)}°,{" "}
                      {exifData.longitude.toFixed(6)}°
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        navigator.clipboard?.writeText(
                          `${exifData.latitude!.toFixed(6)}, ${exifData.longitude!.toFixed(6)}`,
                        );
                        toast.success("Coordinates copied to clipboard");
                      }}
                      className="text-[10px] text-accent hover:underline font-sans cursor-pointer"
                    >
                      Copy
                    </button>
                  </div>

                  <div className="flex items-center gap-2 pt-0.5">
                    <a
                      href={`https://www.google.com/maps?q=${exifData.latitude},${exifData.longitude}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="flex-1 inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-surface-secondary/80 hover:bg-surface-secondary text-text-primary text-[11px] font-medium border border-divider/40 transition-colors"
                    >
                      <span>Google Maps</span>
                      <Icon
                        name="open_in_new"
                        size={12}
                        className="text-text-secondary"
                      />
                    </a>
                    <a
                      href={`https://maps.apple.com/?q=${exifData.latitude},${exifData.longitude}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="flex-1 inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-surface-secondary/80 hover:bg-surface-secondary text-text-primary text-[11px] font-medium border border-divider/40 transition-colors"
                    >
                      <span>Apple Maps</span>
                      <Icon
                        name="open_in_new"
                        size={12}
                        className="text-text-secondary"
                      />
                    </a>
                  </div>
                </div>
              )}

            {/* SHA-256 Fingerprint */}
            {activeItem.sha256 && (
              <div className="p-3.5 rounded-xl bg-card border border-divider/40 space-y-1.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="text-text-secondary font-medium text-[11px]">
                    SHA-256 Fingerprint
                  </span>
                  <button
                    type="button"
                    onClick={async () => {
                      if (!activeItem.sha256) return;
                      if (await copyToClipboard(activeItem.sha256)) {
                        setCopiedSha(true);
                        setTimeout(() => setCopiedSha(false), 2000);
                      } else {
                        toast.error("Failed to copy SHA-256 to clipboard");
                      }
                    }}
                    className="inline-flex items-center gap-1 text-[11px] text-accent hover:underline cursor-pointer"
                  >
                    <Icon name={copiedSha ? "check" : "copy"} size={12} />
                    <span>{copiedSha ? "Copied" : "Copy"}</span>
                  </button>
                </div>
                <div className="font-mono text-[10px] text-text-secondary break-all bg-surface/50 p-1.5 rounded border border-divider/30 select-all">
                  {activeItem.sha256}
                </div>
              </div>
            )}
          </>
        )}

        {/* Current Folder Details (when nothing selected) */}
        {!activeItem && !isMulti && (
          <div className="space-y-3 text-xs">
            <h3 className="text-sm font-semibold text-text-primary">
              Folder details
            </h3>
            <div className="flex justify-between py-1.5 border-b border-divider/30">
              <span className="text-text-secondary">Location</span>
              <span className="font-medium text-text-primary">
                {currentFolder ? currentFolder.name : "My Drive (Root)"}
              </span>
            </div>
            <div className="p-3.5 rounded-xl bg-card border border-divider/30 text-xs text-text-secondary space-y-1">
              <div className="font-medium text-text-primary">
                Folder information
              </div>
              <p>
                Select a file or folder to view its encryption parts, metadata,
                and preview.
              </p>
            </div>
          </div>
        )}
      </div>
    </aside>
  );
};
