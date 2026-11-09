import React, { useState, useEffect, useRef, useMemo } from "react";
import { ItemManifest } from "@televault/crypto";
import { Dialog } from "./ui/Dialog";
import { Button } from "./ui/Button";
import { Icon } from "./ui/Icon";
import {
  isInvalidMoveTarget,
  getFolderContents,
  computeDeleteTargetStats,
} from "../utils/folderTree";

// --- 1. Rename Dialog ---
interface RenameDialogProps {
  isOpen: boolean;
  onClose: () => void;
  item: ItemManifest | null;
  onRename: (newName: string) => void;
}

export const RenameDialog: React.FC<RenameDialogProps> = ({
  isOpen,
  onClose,
  item,
  onRename,
}) => {
  const [name, setName] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (item && isOpen) {
      setName(item.name);
      setTimeout(() => {
        if (!inputRef.current) return;
        inputRef.current.focus();
        // Select name without extension
        const dotIndex = item.name.lastIndexOf(".");
        if (dotIndex > 0 && item.kind !== "folder") {
          inputRef.current.setSelectionRange(0, dotIndex);
        } else {
          inputRef.current.select();
        }
      }, 50);
    }
  }, [item, isOpen]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (name.trim()) {
      onRename(name.trim());
      onClose();
    }
  };

  return (
    <Dialog
      isOpen={isOpen}
      onClose={onClose}
      title="Rename"
      actions={
        <>
          <Button variant="text" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            onClick={handleSubmit}
            disabled={!name.trim()}
          >
            OK
          </Button>
        </>
      }
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        <input
          ref={inputRef}
          type="text"
          value={name}
          onChange={(e) => setName(e.target.value)}
          className="w-full h-11 px-3.5 rounded-lg bg-surface text-text-primary border border-divider focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none text-sm"
        />
      </form>
    </Dialog>
  );
};

// --- 2. New Folder Dialog ---
interface NewFolderDialogProps {
  isOpen: boolean;
  onClose: () => void;
  onCreateFolder: (name: string) => void;
}

export const NewFolderDialog: React.FC<NewFolderDialogProps> = ({
  isOpen,
  onClose,
  onCreateFolder,
}) => {
  const [folderName, setFolderName] = useState("Untitled folder");
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (isOpen) {
      setFolderName("Untitled folder");
      setTimeout(() => {
        inputRef.current?.focus();
        inputRef.current?.select();
      }, 50);
    }
  }, [isOpen]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (folderName.trim()) {
      onCreateFolder(folderName.trim());
      onClose();
    }
  };

  return (
    <Dialog
      isOpen={isOpen}
      onClose={onClose}
      title="New folder"
      actions={
        <>
          <Button variant="text" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            onClick={handleSubmit}
            disabled={!folderName.trim()}
          >
            Create
          </Button>
        </>
      }
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        <input
          ref={inputRef}
          type="text"
          value={folderName}
          onChange={(e) => setFolderName(e.target.value)}
          placeholder="Folder name"
          className="w-full h-11 px-3.5 rounded-lg bg-surface text-text-primary border border-divider focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none text-sm"
        />
      </form>
    </Dialog>
  );
};

// --- 3. Move To Dialog ---
interface MoveDialogProps {
  isOpen: boolean;
  onClose: () => void;
  itemsToMove: ItemManifest[];
  allItems: ItemManifest[];
  onMoveConfirm: (targetFolderId: string | null) => void;
  onCreateFolderInTarget: (
    name: string,
    parentId: string | null,
  ) => Promise<string | null>;
}

export const MoveDialog: React.FC<MoveDialogProps> = ({
  isOpen,
  onClose,
  itemsToMove,
  allItems,
  onMoveConfirm,
  onCreateFolderInTarget,
}) => {
  const [browseFolderId, setBrowseFolderId] = useState<string | null>(null);
  const [folderSearch, setFolderSearch] = useState("");
  const [isCreatingSubfolder, setIsCreatingSubfolder] = useState(false);
  const [newSubfolderName, setNewSubfolderName] = useState("Untitled folder");

  const allFolders = useMemo(() => {
    return allItems.filter((i) => i.kind === "folder" && !i.trashed);
  }, [allItems]);

  const folderPathMap = useMemo(() => {
    const map = new Map<string, string>();
    const getPath = (
      fId: string | null,
      visited = new Set<string>(),
    ): string => {
      if (!fId) return "My Drive";
      const cached = map.get(fId);
      if (cached) return cached;
      if (visited.has(fId) || visited.size > 30) return "My Drive";
      visited.add(fId);
      const f = allItems.find((i) => i.id === fId);
      if (!f) return "My Drive";
      const parentPath = getPath(f.parentId || null, visited);
      const p = `${parentPath} / ${f.name}`;
      map.set(fId, p);
      return p;
    };
    for (const f of allFolders) {
      map.set(f.id, getPath(f.id));
    }
    return map;
  }, [allFolders, allItems]);

  const searchFilteredFolders = useMemo(() => {
    const q = folderSearch.trim().toLowerCase();
    if (!q) return null;
    return allFolders.filter((f) => {
      const isInvalid = itemsToMove.some(
        (i) => i.kind === "folder" && isInvalidMoveTarget(allItems, i.id, f.id),
      );
      if (isInvalid) return false;
      const path = folderPathMap.get(f.id) || f.name;
      return path.toLowerCase().includes(q) || f.name.toLowerCase().includes(q);
    });
  }, [allFolders, folderSearch, itemsToMove, allItems, folderPathMap]);

  const contents = getFolderContents(allItems, browseFolderId);
  const currentBrowseFolder = allItems.find((i) => i.id === browseFolderId);

  // Check if current browsing folder is invalid for any moving item
  const hasInvalidItem = itemsToMove.some(
    (i) =>
      i.kind === "folder" &&
      isInvalidMoveTarget(allItems, i.id, browseFolderId),
  );

  const handleCreateSubfolder = async () => {
    if (!newSubfolderName.trim()) return;
    const newId = await onCreateFolderInTarget(
      newSubfolderName.trim(),
      browseFolderId,
    );
    if (newId) {
      setBrowseFolderId(newId);
      setIsCreatingSubfolder(false);
    }
  };

  return (
    <Dialog
      isOpen={isOpen}
      onClose={onClose}
      title={`Move ${itemsToMove.length} item(s)`}
      maxWidth="md"
      actions={
        <>
          <Button variant="text" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            disabled={hasInvalidItem}
            onClick={() => {
              onMoveConfirm(browseFolderId);
              onClose();
            }}
          >
            Move here
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        {/* Quick Folder Search */}
        <div className="relative flex items-center">
          <Icon
            name="search"
            size={15}
            className="absolute left-3 text-text-secondary pointer-events-none"
          />
          <input
            type="text"
            value={folderSearch}
            onChange={(e) => setFolderSearch(e.target.value)}
            placeholder="Search folders..."
            className="w-full pl-8 pr-7 py-1.5 bg-card border border-divider/40 rounded-lg text-xs text-text-primary placeholder:text-text-secondary/70 focus:outline-none focus:ring-1 focus:ring-accent"
          />
          {folderSearch && (
            <button
              type="button"
              onClick={() => setFolderSearch("")}
              className="absolute right-2 text-text-secondary hover:text-text-primary text-xs cursor-pointer"
            >
              <Icon name="close" size={14} />
            </button>
          )}
        </div>

        {/* Breadcrumb row */}
        {!searchFilteredFolders && (
          <div className="flex items-center gap-1.5 p-2 rounded-lg bg-card text-xs font-medium overflow-x-auto">
            <button
              type="button"
              onClick={() => setBrowseFolderId(null)}
              className="hover:underline text-text-primary cursor-pointer shrink-0"
            >
              My Drive
            </button>
            {browseFolderId && (
              <>
                <Icon
                  name="chevron_right"
                  size={14}
                  className="text-text-secondary shrink-0"
                />
                <span className="truncate text-text-primary font-semibold">
                  {currentBrowseFolder?.name || "Folder"}
                </span>
              </>
            )}
          </div>
        )}

        {/* Folder List Picker */}
        <div className="h-56 overflow-y-auto border border-divider/40 rounded-xl divide-y divide-divider/20 text-sm">
          {searchFilteredFolders ? (
            searchFilteredFolders.length === 0 ? (
              <div className="p-8 text-center text-xs text-text-secondary">
                No matching folders found
              </div>
            ) : (
              searchFilteredFolders.map((folder) => {
                const path = folderPathMap.get(folder.id) || folder.name;
                const isCurrent = browseFolderId === folder.id;
                return (
                  <button
                    key={folder.id}
                    type="button"
                    onClick={() => {
                      setBrowseFolderId(folder.id);
                      setFolderSearch("");
                    }}
                    className={`flex flex-col items-start w-full p-2.5 text-left transition-colors cursor-pointer ${
                      isCurrent
                        ? "bg-accent/10 text-accent font-semibold"
                        : "hover:bg-hover text-text-primary"
                    }`}
                  >
                    <div className="flex items-center gap-2">
                      <Icon
                        name="folder"
                        size={18}
                        className={
                          isCurrent
                            ? "text-accent"
                            : "text-[#5F6368] dark:text-[#9AA0A6]"
                        }
                      />
                      <span className="font-medium text-xs">{folder.name}</span>
                    </div>
                    <span className="text-[10px] text-text-secondary font-mono truncate max-w-full pl-6">
                      {path}
                    </span>
                  </button>
                );
              })
            )
          ) : (
            <>
              {browseFolderId && (
                <button
                  type="button"
                  onClick={() =>
                    setBrowseFolderId(currentBrowseFolder?.parentId ?? null)
                  }
                  className="flex items-center gap-3 w-full p-2.5 hover:bg-hover text-text-secondary text-left font-medium cursor-pointer"
                >
                  <Icon name="arrow_back" size={18} />
                  <span>Back</span>
                </button>
              )}

              {contents.folders.length === 0 ? (
                <div className="p-8 text-center text-xs text-text-secondary">
                  No folders inside this location
                </div>
              ) : (
                contents.folders.map((folder) => {
                  const isDisabled = itemsToMove.some(
                    (m) =>
                      m.kind === "folder" &&
                      isInvalidMoveTarget(allItems, m.id, folder.id),
                  );

                  return (
                    <button
                      key={folder.id}
                      type="button"
                      disabled={isDisabled}
                      onClick={() => setBrowseFolderId(folder.id)}
                      className={`flex items-center justify-between w-full p-3 text-left transition-colors ${
                        isDisabled
                          ? "opacity-40 cursor-not-allowed bg-card"
                          : "hover:bg-hover text-text-primary cursor-pointer"
                      }`}
                    >
                      <div className="flex items-center gap-3 overflow-hidden">
                        <Icon
                          name="folder"
                          size={20}
                          className="text-[#5F6368] dark:text-[#9AA0A6]"
                        />
                        <span className="truncate">{folder.name}</span>
                      </div>
                      <Icon
                        name="chevron_right"
                        size={16}
                        className="text-text-secondary"
                      />
                    </button>
                  );
                })
              )}
            </>
          )}
        </div>

        {/* Inline New Folder creation */}
        {isCreatingSubfolder ? (
          <div className="flex items-center gap-2 pt-2">
            <input
              type="text"
              value={newSubfolderName}
              onChange={(e) => setNewSubfolderName(e.target.value)}
              className="flex-1 h-9 px-3 rounded-lg bg-surface border border-divider text-sm"
              autoFocus
            />
            <Button size="sm" variant="tonal" onClick={handleCreateSubfolder}>
              Create
            </Button>
            <Button
              size="sm"
              variant="text"
              onClick={() => setIsCreatingSubfolder(false)}
            >
              Cancel
            </Button>
          </div>
        ) : (
          <Button
            size="sm"
            variant="text"
            icon={<Icon name="add" size={16} />}
            onClick={() => {
              setNewSubfolderName("Untitled folder");
              setIsCreatingSubfolder(true);
            }}
          >
            New folder
          </Button>
        )}
      </div>
    </Dialog>
  );
};

// --- 4. Confirm Empty Trash / Delete Forever Dialog ---
interface ConfirmDeleteDialogProps {
  isOpen: boolean;
  onClose: () => void;
  targets: ItemManifest[];
  allItems: ItemManifest[];
  isEmptyTrash?: boolean;
  onConfirm: () => Promise<void> | void;
  isDeleting?: boolean;
  deleteProgress?: { current: number; total: number } | null;
  failedDeletes?: Array<{ messageId: number; error: string }> | null;
}

export const ConfirmDeleteDialog: React.FC<ConfirmDeleteDialogProps> = ({
  isOpen,
  onClose,
  targets,
  allItems,
  isEmptyTrash = false,
  onConfirm,
  isDeleting = false,
  deleteProgress = null,
  failedDeletes = null,
}) => {
  const stats = React.useMemo(() => {
    return computeDeleteTargetStats(targets, allItems, isEmptyTrash);
  }, [targets, allItems, isEmptyTrash]);

  const current = deleteProgress?.current ?? 0;
  const total = deleteProgress?.total ?? Math.max(1, stats.toDelete.length);
  const pct = Math.round((current / total) * 100);

  const isSingle =
    stats.toDelete.length === 1 &&
    Boolean(stats.targetName || stats.toDelete[0]?.name);
  const singleName = stats.targetName || stats.toDelete[0]?.name;

  return (
    <Dialog
      isOpen={isOpen}
      onClose={isDeleting ? () => {} : onClose}
      title="Delete forever?"
      actions={
        <>
          <button
            type="button"
            onClick={onClose}
            disabled={isDeleting}
            className="px-4 h-9 rounded-full text-sm font-medium text-accent hover:bg-accent/8 active:bg-accent/15 transition-colors cursor-pointer disabled:opacity-40"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={isDeleting || stats.toDelete.length === 0}
            onClick={() => onConfirm()}
            className="px-5 h-9 rounded-full text-sm font-medium bg-red-600 hover:bg-red-700 active:bg-red-800 text-white transition-colors cursor-pointer disabled:opacity-40 shadow-none flex items-center gap-2"
          >
            {isDeleting ? (
              <>
                <Icon name="spinner" size={15} className="animate-spin" />
                <span>Deleting ({current}/{total})...</span>
              </>
            ) : (
              "Delete forever"
            )}
          </button>
        </>
      }
    >
      <div className="space-y-3">
        <p className="text-[14px] text-text-secondary leading-relaxed">
          {isSingle ? (
            <>
              <span className="text-text-primary font-medium">"{singleName}"</span>{" "}
              will be deleted forever and you won't be able to restore it.
            </>
          ) : (
            `${stats.deleteDescription.replace(/\.$/, "")} and you won't be able to restore them.`
          )}
        </p>

        {isDeleting && (
          <div className="pt-2 animate-in fade-in duration-150">
            <div className="flex items-center justify-between text-xs text-text-secondary mb-1.5 font-medium">
              <span>Deleting files...</span>
              <span>{pct}%</span>
            </div>
            <div className="w-full h-1.5 bg-divider/40 rounded-full overflow-hidden">
              <div
                className="h-full bg-red-600 transition-all duration-200"
                style={{ width: `${Math.max(5, pct)}%` }}
              />
            </div>
          </div>
        )}
      </div>
    </Dialog>
  );
};
