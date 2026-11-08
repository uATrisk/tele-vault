import React, { useState } from "react";
import { Icon } from "./ui/Icon";
import { Tooltip } from "./ui/Tooltip";
import { Menu, MenuItemProps } from "./ui/Menu";
import NumberFlow from "@number-flow/react";
import { formatBytes } from "../utils/folderTree";

export interface MultiSelectActionDockProps {
  selectedCount: number;
  selectedTotalBytes?: number;
  onClearSelection: () => void;
  onDownloadZip: () => void;
  onToggleStar?: () => void;
  isStarred?: boolean;
  onRate?: (rating: number) => void;
  onMoveTo?: () => void;
  onTrash?: () => void;
  onRestore?: () => void;
  onDeleteForever?: () => void;
  onOpenDetails?: () => void;
  isTrashView?: boolean;
}

export const MultiSelectActionDock: React.FC<MultiSelectActionDockProps> = ({
  selectedCount,
  selectedTotalBytes,
  onClearSelection,
  onDownloadZip,
  onToggleStar,
  isStarred = false,
  onRate,
  onMoveTo,
  onTrash,
  onRestore,
  onDeleteForever,
  onOpenDetails,
  isTrashView = false,
}) => {
  const [ratingMenuAnchor, setRatingMenuAnchor] = useState<{
    x: number;
    y: number;
  } | null>(null);

  if (selectedCount < 1) return null;

  const ratingMenuItems: MenuItemProps[] = [
    {
      label: "Rate 5 Stars",
      icon: "star_filled",
      onClick: () => onRate?.(5),
    },
    {
      label: "Rate 4 Stars",
      icon: "star",
      onClick: () => onRate?.(4),
    },
    {
      label: "Rate 3 Stars",
      icon: "star",
      onClick: () => onRate?.(3),
    },
    {
      label: "Rate 2 Stars",
      icon: "star",
      onClick: () => onRate?.(2),
    },
    {
      label: "Rate 1 Star",
      icon: "star",
      onClick: () => onRate?.(1),
    },
    {
      label: "Clear Rating",
      icon: "star",
      onClick: () => onRate?.(0),
    },
  ];

  return (
    <div
      role="toolbar"
      aria-label="Multi-select batch actions"
      className="fixed bottom-6 left-1/2 -translate-x-1/2 z-40 flex items-center gap-1.5 px-3.5 py-2 rounded-2xl bg-neutral-900/95 dark:bg-black/95 text-white shadow-2xl border border-white/20 backdrop-blur-xl animate-in fade-in slide-in-from-bottom-4 duration-200 select-none"
    >
      {/* Count & Clear Selection */}
      <div className="flex items-center gap-2 pr-2 border-r border-white/15">
        <button
          type="button"
          onClick={onClearSelection}
          className="p-1 rounded-full hover:bg-white/15 text-white/70 hover:text-white transition-colors cursor-pointer"
          title="Clear selection (Esc)"
          aria-label="Clear selection"
        >
          <Icon name="close" size={16} />
        </button>
        <span className="text-xs font-semibold tracking-tight text-white flex items-center gap-1.5 whitespace-nowrap">
          <span className="flex items-center gap-1">
            <NumberFlow value={selectedCount} />
            <span className="text-white/80 font-normal">selected</span>
          </span>
          {selectedTotalBytes !== undefined && selectedTotalBytes > 0 && (
            <>
              <span className="text-white/30">•</span>
              <span className="text-[11px] font-mono text-amber-300 font-medium">
                {formatBytes(selectedTotalBytes)}
              </span>
            </>
          )}
        </span>
      </div>

      {/* Actions */}
      <div className="flex items-center gap-1 pl-1">
        {!isTrashView ? (
          <>
            {/* Download as ZIP or Direct File */}
            <Tooltip
              text={
                selectedCount === 1
                  ? "Download selected file"
                  : "Download selection as ZIP"
              }
            >
              <button
                type="button"
                onClick={onDownloadZip}
                className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium text-white/90 hover:text-white hover:bg-white/15 transition-colors cursor-pointer"
                aria-label={
                  selectedCount === 1
                    ? "Download selected file"
                    : "Download selection as ZIP"
                }
              >
                <Icon
                  name={selectedCount === 1 ? "download" : "archive"}
                  size={16}
                  className="text-amber-400"
                />
                <span className="hidden sm:inline">
                  {selectedCount === 1 ? "Download" : "Download ZIP"}
                </span>
              </button>
            </Tooltip>

            {/* Star / Favorite */}
            {onToggleStar && (
              <div className="flex items-center">
                <Tooltip text={isStarred ? "Unstar all" : "Star all (s)"}>
                  <button
                    type="button"
                    onClick={onToggleStar}
                    className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-l-lg text-xs font-medium transition-colors cursor-pointer ${
                      isStarred
                        ? "text-amber-400 bg-white/15"
                        : "text-white/90 hover:text-white hover:bg-white/15"
                    }`}
                    aria-label={isStarred ? "Unstar all" : "Star all"}
                  >
                    <Icon
                      name={isStarred ? "star_filled" : "star"}
                      size={16}
                      className={isStarred ? "text-amber-400" : "text-white/80"}
                    />
                    <span className="hidden sm:inline">Star</span>
                  </button>
                </Tooltip>
                {onRate && (
                  <button
                    type="button"
                    onClick={(e) => {
                      const rect = e.currentTarget.getBoundingClientRect();
                      setRatingMenuAnchor({ x: rect.left, y: rect.top - 8 });
                    }}
                    className="p-1.5 rounded-r-lg hover:bg-white/15 text-white/70 hover:text-white border-l border-white/10 transition-colors cursor-pointer"
                    title="Rate with stars"
                    aria-label="Rating menu"
                  >
                    <Icon name="chevron_down" size={13} />
                  </button>
                )}
              </div>
            )}

            {/* Move to folder */}
            {onMoveTo && (
              <Tooltip text="Move items to folder">
                <button
                  type="button"
                  onClick={onMoveTo}
                  className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium text-white/90 hover:text-white hover:bg-white/15 transition-colors cursor-pointer"
                  aria-label="Move items to folder"
                >
                  <Icon
                    name="drive_file_move"
                    size={16}
                    className="text-sky-400"
                  />
                  <span className="hidden md:inline">Move</span>
                </button>
              </Tooltip>
            )}

            {/* Move to Trash */}
            {onTrash && (
              <Tooltip text="Move to trash (Del)">
                <button
                  type="button"
                  onClick={onTrash}
                  className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium text-red-400 hover:text-red-300 hover:bg-red-500/20 transition-colors cursor-pointer"
                  aria-label="Move selection to trash"
                >
                  <Icon name="trash" size={16} />
                  <span className="hidden md:inline">Trash</span>
                </button>
              </Tooltip>
            )}
          </>
        ) : (
          <>
            {/* Trash View Actions: Restore & Delete Forever */}
            {onRestore && (
              <Tooltip text="Restore items from trash">
                <button
                  type="button"
                  onClick={onRestore}
                  className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium text-emerald-400 hover:text-emerald-300 hover:bg-emerald-500/20 transition-colors cursor-pointer"
                  aria-label="Restore items from trash"
                >
                  <Icon name="restore_from_trash" size={16} />
                  <span>Restore</span>
                </button>
              </Tooltip>
            )}
            {onDeleteForever && (
              <Tooltip text="Delete permanently">
                <button
                  type="button"
                  onClick={onDeleteForever}
                  className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium text-red-400 hover:text-red-300 hover:bg-red-500/20 transition-colors cursor-pointer"
                  aria-label="Delete permanently"
                >
                  <Icon name="delete_forever" size={16} />
                  <span>Delete Forever</span>
                </button>
              </Tooltip>
            )}
          </>
        )}

        {/* Details Toggle */}
        {onOpenDetails && (
          <Tooltip text="Inspect selection details">
            <button
              type="button"
              onClick={onOpenDetails}
              className="p-1.5 rounded-lg text-white/70 hover:text-white hover:bg-white/15 transition-colors cursor-pointer"
              aria-label="Inspect selection details"
            >
              <Icon name="info" size={16} />
            </button>
          </Tooltip>
        )}
      </div>

      {/* Star Rating Dropdown Menu */}
      {ratingMenuAnchor && (
        <Menu
          isOpen={Boolean(ratingMenuAnchor)}
          onClose={() => setRatingMenuAnchor(null)}
          items={ratingMenuItems}
          anchorPoint={ratingMenuAnchor}
        />
      )}
    </div>
  );
};
