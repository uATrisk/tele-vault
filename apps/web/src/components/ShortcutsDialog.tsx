import React from "react";
import { Dialog } from "./ui/Dialog";
import { Button } from "./ui/Button";

interface ShortcutsDialogProps {
  isOpen: boolean;
  onClose: () => void;
}

export const ShortcutsDialog: React.FC<ShortcutsDialogProps> = ({
  isOpen,
  onClose,
}) => {
  const shortcuts = [
    { key: "Ctrl / Cmd + K", desc: "Open command palette" },
    { key: "Shift + N", desc: "Create new folder" },
    { key: "↑ / ↓ / ← / →", desc: "Navigate files and folders" },
    { key: "Shift + Arrows", desc: "Expand selection range" },
    { key: "Home / End", desc: "Jump to first / last item" },
    { key: "1 – 5", desc: "Rate selected item(s) 1 to 5 stars" },
    { key: "0", desc: "Clear rating on selected item(s)" },
    { key: "s", desc: "Star / unstar selected item(s)" },
    { key: "d", desc: "Download selected file or ZIP" },
    { key: "/", desc: "Focus search bar" },
    { key: "Esc", desc: "Clear selection or close modal" },
    { key: "Enter / Space", desc: "Open folder or preview file" },
    { key: "Delete / Backspace", desc: "Move selected item(s) to trash" },
    { key: "Ctrl / Cmd + A", desc: "Select all items in current view" },
    { key: "F2", desc: "Rename selected item" },
    { key: "Space / k", desc: "Play / pause video or audio" },
    { key: "j / l", desc: "Seek ±5s in video or audio" },
    { key: "← / →", desc: "Previous / next file in preview" },
    { key: "+ / - / z", desc: "Zoom in / out / toggle in preview" },
    { key: "f", desc: "Toggle full-screen theater mode" },
    { key: "i", desc: "Toggle file details drawer in preview" },
    { key: "?", desc: "Show this keyboard shortcuts dialog" },
  ];

  return (
    <Dialog
      isOpen={isOpen}
      onClose={onClose}
      title="Keyboard Shortcuts"
      actions={
        <Button variant="primary" onClick={onClose}>
          Got it
        </Button>
      }
    >
      <div className="space-y-3 py-1">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          {shortcuts.map((s) => (
            <div
              key={s.key}
              className="flex items-center justify-between p-2.5 rounded-xl bg-card border border-divider/30 text-xs"
            >
              <span className="text-text-secondary">{s.desc}</span>
              <kbd className="px-2 py-1 rounded bg-surface border border-divider/60 font-mono font-semibold text-text-primary text-[11px] shadow-sm">
                {s.key}
              </kbd>
            </div>
          ))}
        </div>
      </div>
    </Dialog>
  );
};
