import React, { useState } from "react";
import { ItemManifest } from "@televault/crypto";
import { Icon } from "./ui/Icon";
import { Checkbox } from "./ui/Checkbox";
import { getFileTypeMeta } from "../utils/fileType";
import {
  formatBytes,
  formatDriveDate,
  formatRecordedAndUploadedDates,
} from "../utils/folderTree";
import { isLivePhotoItem } from "../utils/repairThumbnails";
import { UploadQueueItem } from "../upload/uploader";
import { StarRatingButton } from "./StarRatingButton";

export type SortField = "name" | "modified" | "size";
export type SortOrder = "asc" | "desc";

interface DriveListViewProps {
  items: ItemManifest[];
  allItems?: ItemManifest[];
  uploadingItems?: UploadQueueItem[];
  onCancelUpload?: (id: string) => void;
  selectedIds: Set<string>;
  onToggleSelect: (id: string, e?: React.MouseEvent) => void;
  onSelectAll: () => void;
  onClearSelection: () => void;
  onOpenItem: (item: ItemManifest) => void;
  onDownload: (item: ItemManifest) => void;
  onRename: (item: ItemManifest) => void;
  onToggleStar: (item: ItemManifest) => void;
  onRateItem?: (item: ItemManifest, rating: number) => void;
  onTrash: (item: ItemManifest) => void;
  isTrashView?: boolean;
  onRestoreItem?: (item: ItemManifest) => void;
  onDeleteForeverItem?: (item: ItemManifest) => void;
  onDropMove?: (targetFolderId: string, droppedItemIds: string[]) => void;
  sortField: SortField;
  sortOrder: SortOrder;
  onSortChange: (field: SortField) => void;
}

export const DriveListView: React.FC<DriveListViewProps> = ({
  items,
  allItems,
  uploadingItems,
  onCancelUpload,
  selectedIds,
  onToggleSelect,
  onSelectAll,
  onClearSelection,
  onOpenItem,
  onDownload,
  onRename,
  onToggleStar,
  onRateItem,
  onTrash,
  isTrashView,
  onRestoreItem,
  onDeleteForeverItem,
  onDropMove,
  sortField,
  sortOrder,
  onSortChange,
}) => {
  const [dragOverFolderId, setDragOverFolderId] = useState<string | null>(null);
  const allSelected =
    items.length > 0 && items.every((i) => selectedIds.has(i.id));

  const renderSortIndicator = (field: SortField) => {
    if (sortField !== field) {
      return (
        <span className="opacity-0 group-hover/col:opacity-40 transition-opacity">
          <Icon name="chevron_down" size={14} className="inline-block" />
        </span>
      );
    }
    return (
      <span className="text-accent inline-flex items-center">
        <Icon
          name="chevron_down"
          size={14}
          className={`inline-block transition-transform duration-150 ${sortOrder === "asc" ? "rotate-180" : ""}`}
        />
      </span>
    );
  };

  return (
    <div className="w-full select-none overflow-x-auto">
      <table className="w-full text-left border-collapse text-sm">
        {/* Sticky Table Header */}
        <thead className="sticky top-0 z-10 bg-surface border-b border-divider/60 text-text-secondary text-xs font-medium">
          <tr>
            <th className="w-12 px-3 py-3 text-center">
              <Checkbox
                checked={allSelected}
                onChange={() =>
                  allSelected ? onClearSelection() : onSelectAll()
                }
                ariaLabel="Select all files"
              />
            </th>
            <th
              className={`px-4 py-3 cursor-pointer group/col transition-colors select-none ${
                sortField === "name"
                  ? "text-accent font-semibold"
                  : "hover:text-text-primary"
              }`}
              onClick={() => onSortChange("name")}
            >
              <div className="flex items-center gap-1.5">
                <span>Name</span>
                {renderSortIndicator("name")}
              </div>
            </th>
            <th
              className={`px-4 py-3 cursor-pointer group/col transition-colors select-none w-44 hidden sm:table-cell ${
                sortField === "modified"
                  ? "text-accent font-semibold"
                  : "hover:text-text-primary"
              }`}
              onClick={() => onSortChange("modified")}
            >
              <div className="flex items-center gap-1.5">
                <span>{isTrashView ? "Trashed date" : "Last modified"}</span>
                {renderSortIndicator("modified")}
              </div>
            </th>
            <th
              className={`px-4 py-3 cursor-pointer group/col transition-colors select-none w-32 hidden md:table-cell ${
                sortField === "size"
                  ? "text-accent font-semibold"
                  : "hover:text-text-primary"
              }`}
              onClick={() => onSortChange("size")}
            >
              <div className="flex items-center gap-1.5">
                <span>File size</span>
                {renderSortIndicator("size")}
              </div>
            </th>
            <th className="w-24 px-3 py-3 text-right"></th>
          </tr>
        </thead>

        {/* Table Body */}
        <tbody className="divide-y divide-divider/30">
          {uploadingItems &&
            uploadingItems.map((u) => {
              const uName = u.file?.name || u.name;
              const uType = u.file?.type || "";
              const meta = getFileTypeMeta(uType, "file", uName);
              return (
                <tr
                  key={u.id}
                  className="h-12 bg-accent/[0.04] text-text-primary animate-in fade-in duration-150"
                >
                  <td className="px-3 py-2 text-center">
                    <Icon
                      name="upload"
                      size={16}
                      className="text-accent animate-pulse mx-auto"
                    />
                  </td>
                  <td className="px-4 py-2 font-medium">
                    <div className="flex items-center gap-2.5 overflow-hidden">
                      <Icon
                        name={meta.icon}
                        size={18}
                        className={`${meta.color} shrink-0`}
                      />
                      <span className="truncate max-w-[220px]" title={u.name}>
                        {u.name}
                      </span>
                      <span className="px-2 py-0.5 rounded-full text-[10px] font-medium bg-accent/15 text-accent shrink-0">
                        {u.subStatus === "encrypting"
                          ? "Encrypting..."
                          : `Uploading ${u.progress}%`}
                      </span>
                    </div>
                  </td>
                  <td className="px-4 py-2 text-text-secondary text-xs hidden sm:table-cell">
                    {u.subStatus === "encrypting"
                      ? "Client AES-256-GCM encryption"
                      : "Streaming chunks to Telegram"}
                  </td>
                  <td className="px-4 py-2 text-text-secondary text-xs hidden md:table-cell">
                    <div className="flex flex-col gap-1 w-24">
                      <span className="font-mono text-[11px]">
                        {formatBytes(u.bytesUploaded)}
                      </span>
                      <div className="w-full h-1 bg-divider/40 rounded-full overflow-hidden">
                        <div
                          className="h-full bg-accent rounded-full transition-all duration-150"
                          style={{ width: `${Math.max(5, u.progress)}%` }}
                        />
                      </div>
                    </div>
                  </td>
                  <td className="px-3 py-2 text-right">
                    {onCancelUpload && (
                      <button
                        type="button"
                        onClick={() => onCancelUpload(u.id)}
                        className="p-1 rounded-full text-text-secondary hover:text-danger hover:bg-danger/10 transition-colors"
                        title="Cancel upload"
                      >
                        <Icon name="close" size={16} />
                      </button>
                    )}
                  </td>
                </tr>
              );
            })}
          {items.map((item) => {
            const isSelected = selectedIds.has(item.id);
            const meta = getFileTypeMeta(item.mime, item.kind, item.name);
            const isStarred = item.starred || item.favorite;

            return (
              <tr
                key={item.id}
                data-item-id={item.id}
                data-filename={item.name}
                role="row"
                tabIndex={0}
                onClick={(e) => {
                  if (
                    (e.target as HTMLElement).closest(
                      'button, input, [role="checkbox"], [role="menuitem"]',
                    )
                  ) {
                    return;
                  }
                  if (
                    selectedIds.size > 0 ||
                    e.shiftKey ||
                    e.metaKey ||
                    e.ctrlKey
                  ) {
                    onToggleSelect(item.id, e);
                  } else {
                    onOpenItem(item);
                  }
                }}
                onDoubleClick={() => onOpenItem(item)}
                draggable={!isTrashView && item.kind !== "folder"}
                onDragStart={(e) => {
                  const ids = isSelected ? Array.from(selectedIds) : [item.id];
                  e.dataTransfer.setData(
                    "application/json",
                    JSON.stringify({ itemIds: ids }),
                  );
                  e.dataTransfer.effectAllowed = "move";
                }}
                onDragOver={(e) => {
                  if (item.kind === "folder" && !isTrashView) {
                    e.preventDefault();
                    setDragOverFolderId(item.id);
                  }
                }}
                onDragLeave={() => {
                  if (dragOverFolderId === item.id) {
                    setDragOverFolderId(null);
                  }
                }}
                onDrop={(e) => {
                  if (item.kind === "folder" && !isTrashView) {
                    e.preventDefault();
                    setDragOverFolderId(null);
                    const data = e.dataTransfer.getData("application/json");
                    if (data) {
                      try {
                        const parsed = JSON.parse(data);
                        if (Array.isArray(parsed.itemIds)) {
                          onDropMove?.(item.id, parsed.itemIds);
                        }
                      } catch {}
                    }
                  }
                }}
                className={`group h-12 cursor-pointer transition-colors ${
                  dragOverFolderId === item.id
                    ? "bg-accent/15 ring-2 ring-inset ring-accent"
                    : isSelected
                      ? "bg-selected text-text-on-selected"
                      : "hover:bg-hover text-text-primary"
                }`}
              >
                {/* Checkbox column */}
                <td
                  data-selection-checkbox="true"
                  className="px-3 py-2 text-center"
                  onClick={(e) => {
                    e.stopPropagation();
                    onToggleSelect(item.id, {
                      isCheckbox: true,
                      shiftKey: e.shiftKey,
                      ctrlKey: e.ctrlKey,
                      metaKey: e.metaKey,
                    } as any);
                  }}
                >
                  <div
                    className={`transition-opacity ${isSelected ? "opacity-100" : "opacity-100 sm:opacity-0 sm:group-hover:opacity-100"}`}
                  >
                    <Checkbox
                      checked={isSelected}
                      onChange={(e) => {
                        onToggleSelect(item.id, {
                          isCheckbox: true,
                          shiftKey: (e as any)?.shiftKey,
                        } as any);
                      }}
                      ariaLabel={`Select ${item.name}`}
                    />
                  </div>
                </td>

                {/* Name column */}
                <td className="px-4 py-2 font-medium">
                  <div className="flex items-center gap-3 overflow-hidden">
                    <Icon name={meta.icon} size={20} className={meta.color} />
                    <span className="truncate max-w-xs sm:max-w-md lg:max-w-lg">
                      {item.name}
                    </span>
                    {isLivePhotoItem(item, allItems || items) && (
                      <span
                        title="Apple Live Photo"
                        className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-amber-500/15 text-amber-600 dark:text-amber-300 text-[10px] font-medium border border-amber-500/30 shrink-0 select-none"
                      >
                        <Icon name="live_photo" size={10} />
                        LIVE
                      </span>
                    )}
                    {(item.starred ||
                      item.favorite ||
                      (item.rating && item.rating > 0)) && (
                      <span
                        title={item.rating ? `${item.rating} Stars` : "Starred"}
                        className="inline-flex items-center gap-0.5 text-amber-500 shrink-0"
                      >
                        <Icon name="star_filled" size={14} />
                        {item.rating && item.rating > 0 && (
                          <span className="text-[10px] font-bold font-mono text-amber-600 dark:text-amber-400">
                            {item.rating}
                          </span>
                        )}
                      </span>
                    )}
                  </div>
                </td>

                {/* Last modified / Trashed column */}
                <td className="px-4 py-2 text-text-secondary text-xs hidden sm:table-cell">
                  {isTrashView
                    ? item.trashedAt
                      ? `Trashed ${formatDriveDate(item.trashedAt)}`
                      : "In Trash"
                    : formatRecordedAndUploadedDates(item) ||
                      (item.uploadedAt
                        ? formatDriveDate(item.uploadedAt)
                        : "—")}
                </td>

                {/* File size column */}
                <td className="px-4 py-2 text-text-secondary text-xs hidden md:table-cell">
                  {item.kind === "folder" ? "—" : formatBytes(item.size)}
                </td>

                {/* Quick actions on hover */}
                <td className="px-3 py-2 text-right">
                  <div
                    className="flex items-center justify-end gap-1 opacity-0 group-hover:opacity-100 transition-opacity"
                    onClick={(e) => e.stopPropagation()}
                  >
                    {isTrashView || item.trashed ? (
                      <>
                        {onRestoreItem && (
                          <button
                            type="button"
                            aria-label="Restore from trash"
                            onClick={() => onRestoreItem(item)}
                            className="p-1.5 rounded-full text-text-secondary hover:text-text-primary hover:bg-black/10 dark:hover:bg-white/10"
                            title="Restore from trash"
                          >
                            <Icon name="restore_from_trash" size={16} />
                          </button>
                        )}
                        {onDeleteForeverItem && (
                          <button
                            type="button"
                            aria-label="Delete permanently"
                            onClick={() => onDeleteForeverItem(item)}
                            className="p-1.5 rounded-full text-text-secondary hover:text-danger hover:bg-black/10 dark:hover:bg-white/10"
                            title="Delete permanently"
                          >
                            <Icon name="delete_forever" size={16} />
                          </button>
                        )}
                      </>
                    ) : (
                      <>
                        {item.kind !== "folder" && (
                          <button
                            type="button"
                            aria-label="Download"
                            onClick={() => onDownload(item)}
                            className="p-1.5 rounded-full text-text-secondary hover:text-text-primary hover:bg-black/10 dark:hover:bg-white/10"
                            title="Download"
                          >
                            <Icon name="download" size={16} />
                          </button>
                        )}
                        <button
                          type="button"
                          aria-label="Rename"
                          onClick={() => onRename(item)}
                          className="p-1.5 rounded-full text-text-secondary hover:text-text-primary hover:bg-black/10 dark:hover:bg-white/10"
                          title="Rename"
                        >
                          <Icon name="edit" size={16} />
                        </button>
                        <StarRatingButton
                          item={item}
                          onToggleStar={() => onToggleStar(item)}
                          onRate={(rating) => onRateItem?.(item, rating)}
                          size="sm"
                        />
                        <button
                          type="button"
                          aria-label="Move to trash"
                          onClick={() => onTrash(item)}
                          className="p-1.5 rounded-full text-text-secondary hover:text-danger hover:bg-black/10 dark:hover:bg-white/10"
                          title="Move to trash"
                        >
                          <Icon name="trash" size={16} />
                        </button>
                      </>
                    )}
                  </div>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
};
