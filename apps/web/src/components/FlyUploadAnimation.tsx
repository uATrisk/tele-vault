import React, { useEffect, useState } from "react";
import { motion, AnimatePresence } from "motion/react";
import { Icon } from "./ui/Icon";

export interface FlyAnimationPayload {
  id: string;
  count: number;
  firstFileName: string;
  mime?: string;
  originX?: number;
  originY?: number;
}

interface FlyUploadAnimationProps {
  payload: FlyAnimationPayload | null;
  onComplete: () => void;
}

export const FlyUploadAnimation: React.FC<FlyUploadAnimationProps> = ({
  payload,
  onComplete,
}) => {
  const [targetCoords, setTargetCoords] = useState<{ x: number; y: number }>({
    x: typeof window !== "undefined" ? window.innerWidth - 80 : 0,
    y: 32,
  });

  const prefersReducedMotion =
    typeof window !== "undefined" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  useEffect(() => {
    if (!payload) return;

    // Locate header upload icon
    const targetEl = document.getElementById("header-upload-btn");
    if (targetEl) {
      const rect = targetEl.getBoundingClientRect();
      setTargetCoords({
        x: rect.left + rect.width / 2,
        y: rect.top + rect.height / 2,
      });
    }

    if (prefersReducedMotion) {
      // Reduced motion: Trigger button pulse directly without flying
      if (targetEl) {
        targetEl.animate(
          [
            { transform: "scale(1)" },
            { transform: "scale(1.15)" },
            { transform: "scale(1)" },
          ],
          { duration: 300, easing: "ease-out" },
        );
      }
      const t = setTimeout(() => {
        onComplete();
      }, 300);
      return () => clearTimeout(t);
    }
  }, [payload, prefersReducedMotion, onComplete]);

  if (!payload || prefersReducedMotion) return null;

  const startX = payload.originX ?? window.innerWidth / 2;
  const startY = payload.originY ?? window.innerHeight / 2;

  const isPhoto =
    payload.mime?.startsWith("image/") ||
    /\.(jpg|jpeg|png|webp|heic|heif|gif)$/i.test(payload.firstFileName);
  const isVideo =
    payload.mime?.startsWith("video/") ||
    /\.(mp4|mov|webm|mkv)$/i.test(payload.firstFileName);

  const iconName = isPhoto ? "image" : isVideo ? "video" : "doc";

  return (
    <AnimatePresence>
      <div
        className="fixed inset-0 pointer-events-none z-50 overflow-hidden"
        aria-hidden="true"
      >
        <motion.div
          key={payload.id}
          initial={{
            x: startX - 70,
            y: startY - 30,
            scale: 1,
            opacity: 1,
          }}
          animate={{
            x: targetCoords.x - 20,
            y: targetCoords.y - 20,
            scale: 0.15,
            opacity: 0.2,
          }}
          transition={{
            duration: 0.5,
            ease: [0.16, 1, 0.3, 1], // Smooth snappy macOS-style ease
          }}
          onAnimationComplete={() => {
            // Header icon bounce
            const targetEl = document.getElementById("header-upload-btn");
            if (targetEl) {
              targetEl.animate(
                [
                  { transform: "scale(1)" },
                  { transform: "scale(1.3)" },
                  { transform: "scale(0.9)" },
                  { transform: "scale(1.08)" },
                  { transform: "scale(1)" },
                ],
                { duration: 400, easing: "cubic-bezier(0.175, 0.885, 0.32, 1.275)" },
              );
            }
            onComplete();
          }}
          className="relative will-change-transform"
        >
          {/* Stacked card effect when uploading multiple items */}
          {payload.count > 1 && (
            <div className="absolute inset-0 rounded-2xl bg-surface-secondary shadow-md border border-divider/40 transform rotate-3 scale-95 opacity-60" />
          )}

          {/* Main card */}
          <div className="relative flex items-center gap-2.5 px-3.5 py-2.5 rounded-2xl bg-surface text-text-primary shadow-2xl border border-divider/50 backdrop-blur-md max-w-[200px]">
            <div className="w-8 h-8 rounded-xl bg-accent/15 text-accent flex items-center justify-center shrink-0">
              <Icon name={iconName} size={18} />
            </div>
            <div className="min-w-0 pr-1">
              <div className="text-xs font-semibold truncate">
                {payload.count > 1
                  ? `${payload.count} files`
                  : payload.firstFileName}
              </div>
              <div className="text-[10px] text-text-secondary truncate">
                Uploading to vault
              </div>
            </div>
            {payload.count > 1 && (
              <span className="shrink-0 px-1.5 py-0.5 rounded-full text-[10px] font-bold bg-accent text-white">
                +{payload.count}
              </span>
            )}
          </div>
        </motion.div>
      </div>
    </AnimatePresence>
  );
};
