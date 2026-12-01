import React, {
  useState,
  useRef,
  useEffect,
  useCallback,
  useMemo,
} from "react";

interface VideoPlayerProps {
  src: string;
  poster?: string;
  fileName?: string;
  autoPlay?: boolean;
  loop?: boolean;
  className?: string;
  onEnded?: () => void;
  onDownload?: () => void;
}

const SPEED_OPTIONS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];

function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${m}:${s.toString().padStart(2, "0")}`;
}

export const VideoPlayer: React.FC<VideoPlayerProps> = ({
  src,
  poster,
  fileName,
  autoPlay = true,
  loop: initialLoop = true,
  className = "",
  onEnded,
  onDownload,
}) => {
  const videoRef = useRef<HTMLVideoElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const progressBarRef = useRef<HTMLDivElement>(null);
  const hideControlsTimerRef = useRef<any>(null);

  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [bufferedPercent, setBufferedPercent] = useState(0);
  const [videoAspect, setVideoAspect] = useState<number | null>(null);

  const [volume, setVolume] = useState<number>(() => {
    try {
      const saved = localStorage.getItem("televault_player_volume");
      return saved !== null ? parseFloat(saved) : 1;
    } catch {
      return 1;
    }
  });
  const [isMuted, setIsMuted] = useState(false);
  const [playbackSpeed, setPlaybackSpeed] = useState(1);
  const [isLooping, setIsLooping] = useState(initialLoop);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [showControls, setShowControls] = useState(true);
  const [showSpeedMenu, setShowSpeedMenu] = useState(false);
  const [hoverTime, setHoverTime] = useState<number | null>(null);
  const [hoverPosition, setHoverPosition] = useState<number>(0);
  const [isScrubbing, setIsScrubbing] = useState(false);
  const [centerAnimation, setCenterAnimation] = useState<
    "play" | "pause" | null
  >(null);
  const [seekRipple, setSeekRipple] = useState<{
    direction: "forward" | "backward";
    text: string;
  } | null>(null);
  const seekTimerRef = useRef<any>(null);
  const [playbackError, setPlaybackError] = useState<string | null>(null);

  useEffect(() => {
    setPlaybackError(null);
    setBufferedPercent(0);
    setCurrentTime(0);
    setDuration(0);
  }, [src]);

  // Sync volume state
  useEffect(() => {
    if (videoRef.current) {
      videoRef.current.volume = volume;
      videoRef.current.muted = isMuted;
    }
    try {
      localStorage.setItem("televault_player_volume", String(volume));
    } catch {}
  }, [volume, isMuted]);

  // Sync playback speed
  useEffect(() => {
    if (videoRef.current) {
      videoRef.current.playbackRate = playbackSpeed;
    }
  }, [playbackSpeed]);

  // Sync loop
  useEffect(() => {
    if (videoRef.current) {
      videoRef.current.loop = isLooping;
    }
  }, [isLooping]);

  // Fullscreen change listener
  useEffect(() => {
    const handleFsChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener("fullscreenchange", handleFsChange);
    return () =>
      document.removeEventListener("fullscreenchange", handleFsChange);
  }, []);

  // Controls auto-hide timer
  const resetHideTimer = useCallback(() => {
    setShowControls(true);
    if (hideControlsTimerRef.current) {
      clearTimeout(hideControlsTimerRef.current);
    }
    if (isPlaying) {
      hideControlsTimerRef.current = setTimeout(() => {
        if (!showSpeedMenu && !isScrubbing) {
          setShowControls(false);
        }
      }, 2500);
    }
  }, [isPlaying, showSpeedMenu, isScrubbing]);

  const togglePlayPause = useCallback(() => {
    const v = videoRef.current;
    if (!v) return;

    if (v.paused) {
      v.play()
        .then(() => {
          setIsPlaying(true);
          setCenterAnimation("play");
          setTimeout(() => setCenterAnimation(null), 400);
        })
        .catch(() => {});
    } else {
      v.pause();
      setIsPlaying(false);
      setCenterAnimation("pause");
      setTimeout(() => setCenterAnimation(null), 400);
    }
    resetHideTimer();
  }, [resetHideTimer]);

  const seekBy = useCallback(
    (offsetSec: number) => {
      const v = videoRef.current;
      if (!v) return;
      const target = Math.max(
        0,
        Math.min(v.duration || 0, v.currentTime + offsetSec),
      );
      v.currentTime = target;
      setCurrentTime(target);
      setSeekRipple({
        direction: offsetSec > 0 ? "forward" : "backward",
        text:
          offsetSec > 0
            ? `+${Math.abs(offsetSec)}s`
            : `-${Math.abs(offsetSec)}s`,
      });
      if (seekTimerRef.current) clearTimeout(seekTimerRef.current);
      seekTimerRef.current = setTimeout(() => {
        setSeekRipple(null);
      }, 650);
      resetHideTimer();
    },
    [resetHideTimer],
  );

  const toggleMute = useCallback(() => {
    setIsMuted((prev) => !prev);
    resetHideTimer();
  }, [resetHideTimer]);

  const toggleFullscreen = useCallback(async () => {
    if (!containerRef.current) return;
    try {
      if (!document.fullscreenElement) {
        await containerRef.current.requestFullscreen();
      } else {
        await document.exitFullscreen();
      }
    } catch {}
    resetHideTimer();
  }, [resetHideTimer]);

  // Scrubber calculation
  const handleScrubberMove = useCallback((clientX: number) => {
    const bar = progressBarRef.current;
    if (!bar) return;
    const rect = bar.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const dur = videoRef.current?.duration || 0;
    setHoverPosition(ratio * 100);
    setHoverTime(ratio * dur);
    return ratio * dur;
  }, []);

  const handleScrubberPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.stopPropagation();
    e.preventDefault();
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {}
    setIsScrubbing(true);
    const targetTime = handleScrubberMove(e.clientX);
    if (targetTime !== undefined && videoRef.current) {
      videoRef.current.currentTime = targetTime;
      setCurrentTime(targetTime);
    }
  };

  const handleScrubberPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const t = handleScrubberMove(e.clientX);
    if (isScrubbing && t !== undefined && videoRef.current) {
      videoRef.current.currentTime = t;
      setCurrentTime(t);
    }
  };

  const handleScrubberPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isScrubbing) return;
    setIsScrubbing(false);
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {}
  };

  // Keyboard navigation local to video
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName?.toLowerCase();
      if (tag === "input" || tag === "textarea") return;

      if (e.key === " " || e.key === "k" || e.key === "K") {
        e.preventDefault();
        e.stopPropagation();
        togglePlayPause();
      } else if (e.key === "ArrowLeft" || e.key === "j" || e.key === "J") {
        if (e.key === "ArrowLeft" && e.shiftKey) return;
        e.preventDefault();
        e.stopPropagation();
        seekBy(-5);
      } else if (e.key === "ArrowRight" || e.key === "l" || e.key === "L") {
        if (e.key === "ArrowRight" && e.shiftKey) return;
        e.preventDefault();
        e.stopPropagation();
        seekBy(5);
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        e.stopPropagation();
        setVolume((v) => Math.min(1, Math.round((v + 0.1) * 10) / 10));
        setIsMuted(false);
        resetHideTimer();
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        e.stopPropagation();
        setVolume((v) => Math.max(0, Math.round((v - 0.1) * 10) / 10));
        resetHideTimer();
      } else if (e.key === "m" || e.key === "M") {
        e.preventDefault();
        e.stopPropagation();
        toggleMute();
      } else if (e.key === "f" || e.key === "F") {
        e.preventDefault();
        e.stopPropagation();
        toggleFullscreen();
      }
    };

    window.addEventListener("keydown", handleKeyDown, true);
    return () => window.removeEventListener("keydown", handleKeyDown, true);
  }, [togglePlayPause, seekBy, toggleMute, toggleFullscreen, resetHideTimer]);

  const progressPercent = useMemo(() => {
    if (!duration || duration <= 0) return 0;
    return Math.min(100, (currentTime / duration) * 100);
  }, [currentTime, duration]);

  // Compute container dimensions: Theater sizing in modal, 100vw/100vh in fullscreen
  const containerStyle = useMemo<React.CSSProperties>(() => {
    if (isFullscreen) {
      return {
        width: "100vw",
        height: "100vh",
        maxWidth: "100vw",
        maxHeight: "100vh",
        borderRadius: 0,
      };
    }

    const aspect = videoAspect || 16 / 9;
    if (aspect >= 1) {
      // Landscape or square: fill width up to 960px, constrained by 75vh height
      return {
        width: `min(92vw, min(960px, calc(75vh * ${aspect})))`,
        aspectRatio: `${aspect}`,
        maxHeight: "75vh",
      };
    } else {
      // Portrait (e.g. mobile 9:16): fill height up to 75vh, constrained by 92vw width
      return {
        height: `min(75vh, calc(92vw / ${aspect}))`,
        aspectRatio: `${aspect}`,
        maxWidth: "92vw",
      };
    }
  }, [isFullscreen, videoAspect]);

  return (
    <div
      ref={containerRef}
      onPointerDown={(e) => e.stopPropagation()}
      onTouchStart={(e) => e.stopPropagation()}
      onMouseMove={resetHideTimer}
      onClick={resetHideTimer}
      style={containerStyle}
      className={`relative shadow-2xl bg-black overflow-hidden select-none group flex items-center justify-center ring-1 ring-white/10 ${
        isFullscreen ? "rounded-none fixed inset-0 z-[9999]" : "rounded-2xl"
      } ${className}`}
    >
      {/* Video Element: Fills container at proper scale */}
      <video
        ref={videoRef}
        src={src}
        poster={poster}
        autoPlay={autoPlay}
        playsInline
        className="w-full h-full object-contain cursor-pointer"
        onClick={togglePlayPause}
        onTimeUpdate={() => {
          if (videoRef.current && !isScrubbing) {
            setCurrentTime(videoRef.current.currentTime);
          }
        }}
        onProgress={() => {
          const v = videoRef.current;
          if (v && v.buffered.length > 0 && v.duration > 0) {
            const bufEnd = v.buffered.end(v.buffered.length - 1);
            setBufferedPercent(Math.min(100, (bufEnd / v.duration) * 100));
          }
        }}
        onLoadedMetadata={() => {
          const v = videoRef.current;
          if (v) {
            setDuration(v.duration);
            if (v.videoWidth && v.videoHeight) {
              setVideoAspect(v.videoWidth / v.videoHeight);
            }
            v.volume = volume;
            v.muted = isMuted;
            v.playbackRate = playbackSpeed;
            if (autoPlay) {
              v.play()
                .then(() => setIsPlaying(true))
                .catch(() => setIsPlaying(false));
            }
          }
        }}
        onPlay={() => setIsPlaying(true)}
        onPause={() => setIsPlaying(false)}
        onError={(e) => {
          const err = (e.target as HTMLVideoElement).error;
          let msg = "Video playback is not supported directly in this browser.";
          if (err?.code === MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED) {
            msg =
              "This video codec (e.g. QuickTime HEVC) is not supported by your browser's video decoder.";
          }
          setPlaybackError(msg);
        }}
        onEnded={() => {
          setIsPlaying(false);
          onEnded?.();
        }}
      />

      {/* Codec Error Fallback */}
      {playbackError && (
        <div className="absolute inset-0 z-40 flex flex-col items-center justify-center p-6 bg-black/85 backdrop-blur-md text-center max-w-sm mx-auto my-auto rounded-2xl border border-white/10 shadow-2xl space-y-3">
          <div className="w-12 h-12 rounded-full bg-amber-500/15 text-amber-400 flex items-center justify-center border border-amber-500/25">
            <svg
              className="w-6 h-6 stroke-current fill-none stroke-2"
              viewBox="0 0 24 24"
            >
              <circle cx="12" cy="12" r="10" />
              <line x1="12" y1="8" x2="12" y2="12" />
              <line x1="12" y1="16" x2="12.01" y2="16" />
            </svg>
          </div>
          <h4 className="text-sm font-semibold text-white">
            Browser Playback Notice
          </h4>
          <p className="text-xs text-white/70 leading-relaxed">
            {playbackError}
          </p>
          {onDownload ? (
            <button
              type="button"
              onClick={onDownload}
              className="px-4 py-2 rounded-lg bg-white/15 hover:bg-white/25 text-white text-xs font-medium transition-colors border border-white/15 cursor-pointer inline-flex items-center gap-1.5"
            >
              <span>Download {fileName || "original file"}</span>
            </button>
          ) : (
            <a
              href={src}
              download={fileName || true}
              className="px-4 py-2 rounded-lg bg-white/15 hover:bg-white/25 text-white text-xs font-medium transition-colors border border-white/15 cursor-pointer inline-flex items-center gap-1.5"
            >
              <span>Download file to view locally</span>
            </a>
          )}
        </div>
      )}

      {/* Center Play/Pause Ripple Indicator */}
      {centerAnimation && (
        <div className="absolute pointer-events-none inset-0 flex items-center justify-center">
          <div className="w-16 h-16 rounded-full bg-black/60 backdrop-blur-md text-white flex items-center justify-center border border-white/15 shadow-2xl animate-ping">
            {centerAnimation === "play" ? (
              <svg className="w-7 h-7 fill-current ml-0.5" viewBox="0 0 24 24">
                <path d="M8 5v14l11-7z" />
              </svg>
            ) : (
              <svg className="w-7 h-7 fill-current" viewBox="0 0 24 24">
                <path d="M6 19h4V5H6v14zm8-14v14h4V5h-4z" />
              </svg>
            )}
          </div>
        </div>
      )}

      {/* Seeking Ripple Overlay Feedback Badge (Arrow Keys Seeking) */}
      {seekRipple && (
        <div
          className={`absolute top-1/2 -translate-y-1/2 pointer-events-none z-30 flex flex-col items-center justify-center w-20 h-20 rounded-full bg-black/75 backdrop-blur-md border border-white/20 text-white shadow-2xl transition-all duration-150 animate-in fade-in zoom-in-95 ${
            seekRipple.direction === "forward" ? "right-12" : "left-12"
          }`}
        >
          {seekRipple.direction === "forward" ? (
            <svg
              className="w-6 h-6 fill-current mb-0.5 animate-pulse"
              viewBox="0 0 24 24"
            >
              <path d="M4 18l8.5-6L4 6v12zm9-12v12l8.5-6L13 6z" />
            </svg>
          ) : (
            <svg
              className="w-6 h-6 fill-current mb-0.5 animate-pulse"
              viewBox="0 0 24 24"
            >
              <path d="M11 18V6l-8.5 6 8.5 6zm.5-6l8.5 6V6l-8.5 6z" />
            </svg>
          )}
          <span className="text-[11px] font-mono font-bold tracking-wider">
            {seekRipple.text}
          </span>
        </div>
      )}

      {/* Center Play Button when paused */}
      {!isPlaying && (
        <button
          type="button"
          aria-label="Play video"
          onClick={togglePlayPause}
          className="absolute z-20 w-16 h-16 rounded-full bg-white/15 hover:bg-white/25 active:scale-95 backdrop-blur-md border border-white/25 text-white flex items-center justify-center shadow-2xl transition-all hover:scale-105 focus:outline-none"
        >
          <svg className="w-7 h-7 fill-current ml-0.5" viewBox="0 0 24 24">
            <path d="M8 5v14l11-7z" />
          </svg>
        </button>
      )}

      {/* Bottom Control Bar */}
      <div
        className={`absolute bottom-0 inset-x-0 z-30 flex flex-col pt-12 pb-3.5 px-4 bg-gradient-to-t from-black/95 via-black/50 to-transparent transition-opacity duration-200 ${
          showControls || !isPlaying || showSpeedMenu
            ? "opacity-100 pointer-events-auto"
            : "opacity-0 pointer-events-none"
        }`}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Progress / Scrubber Bar */}
        <div
          ref={progressBarRef}
          onPointerDown={handleScrubberPointerDown}
          onPointerMove={handleScrubberPointerMove}
          onPointerUp={handleScrubberPointerUp}
          onPointerCancel={handleScrubberPointerUp}
          onMouseLeave={() => {
            if (!isScrubbing) setHoverTime(null);
          }}
          className="relative group/bar h-5 w-full mb-2.5 cursor-pointer flex items-center touch-none"
        >
          {/* Track Container: Centered vertically in h-5 */}
          <div className="relative w-full h-1 group-hover/bar:h-1.5 bg-white/20 rounded-full transition-all">
            {/* Buffered */}
            <div
              className="absolute left-0 top-0 bottom-0 bg-white/25 rounded-full transition-all pointer-events-none"
              style={{ width: `${bufferedPercent}%` }}
            />
            {/* Played */}
            <div
              className="absolute left-0 top-0 bottom-0 bg-indigo-500 rounded-full pointer-events-none"
              style={{ width: `${progressPercent}%` }}
            />
            {/* Scrubber Knob: Perfectly centered horizontally at progressPercent and vertically on track */}
            <div
              className={`absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-3.5 h-3.5 bg-white rounded-full shadow-lg ring-2 ring-indigo-500 pointer-events-none transition-transform duration-75 ${
                isScrubbing
                  ? "scale-125"
                  : "scale-100 group-hover/bar:scale-110"
              }`}
              style={{
                left: `${progressPercent}%`,
              }}
            />
          </div>

          {/* Hover Tooltip Timestamp */}
          {hoverTime !== null && (
            <div
              className="absolute -top-7 -translate-x-1/2 px-2 py-0.5 rounded text-[11px] font-mono bg-neutral-900/95 text-white border border-white/10 pointer-events-none shadow-md backdrop-blur-sm whitespace-nowrap z-20"
              style={{
                left: `clamp(24px, ${hoverPosition}%, calc(100% - 24px))`,
              }}
            >
              {formatTime(hoverTime)}
            </div>
          )}
        </div>

        {/* Action Controls Row */}
        <div className="flex items-center justify-between text-white text-xs gap-2">
          {/* Left Actions: Play/Pause, Rewind, Forward, Volume, Time */}
          <div className="flex items-center gap-2 shrink-0">
            {/* Play/Pause Button */}
            <button
              type="button"
              aria-label={isPlaying ? "Pause" : "Play"}
              onClick={togglePlayPause}
              className="p-1.5 rounded-lg hover:bg-white/15 text-white transition-colors focus:outline-none"
            >
              {isPlaying ? (
                <svg className="w-4 h-4 fill-current" viewBox="0 0 24 24">
                  <path d="M6 19h4V5H6v14zm8-14v14h4V5h-4z" />
                </svg>
              ) : (
                <svg className="w-4 h-4 fill-current" viewBox="0 0 24 24">
                  <path d="M8 5v14l11-7z" />
                </svg>
              )}
            </button>

            {/* Rewind -5s (Double Chevron Left) */}
            <button
              type="button"
              aria-label="Rewind 5 seconds"
              title="Rewind 5s (Left Arrow)"
              onClick={() => seekBy(-5)}
              className="p-1.5 rounded-lg hover:bg-white/15 text-white/80 hover:text-white transition-colors focus:outline-none"
            >
              <svg
                className="w-4 h-4 stroke-current fill-none stroke-2"
                viewBox="0 0 24 24"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <polyline points="11 17 6 12 11 7" />
                <polyline points="18 17 13 12 18 7" />
              </svg>
            </button>

            {/* Forward +5s (Double Chevron Right) */}
            <button
              type="button"
              aria-label="Forward 5 seconds"
              title="Forward 5s (Right Arrow)"
              onClick={() => seekBy(5)}
              className="p-1.5 rounded-lg hover:bg-white/15 text-white/80 hover:text-white transition-colors focus:outline-none"
            >
              <svg
                className="w-4 h-4 stroke-current fill-none stroke-2"
                viewBox="0 0 24 24"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <polyline points="13 17 18 12 13 7" />
                <polyline points="6 17 11 12 6 7" />
              </svg>
            </button>

            {/* Volume Control */}
            <div className="flex items-center gap-1 group/vol">
              <button
                type="button"
                aria-label={isMuted || volume === 0 ? "Unmute" : "Mute"}
                onClick={toggleMute}
                className="p-1.5 rounded-lg hover:bg-white/15 text-white/80 hover:text-white transition-colors focus:outline-none"
              >
                {isMuted || volume === 0 ? (
                  <svg
                    className="w-4 h-4 stroke-current fill-none stroke-2"
                    viewBox="0 0 24 24"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <polygon
                      points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"
                      fill="currentColor"
                      stroke="none"
                    />
                    <line x1="23" y1="9" x2="17" y2="15" />
                    <line x1="17" y1="9" x2="23" y2="15" />
                  </svg>
                ) : volume < 0.5 ? (
                  <svg
                    className="w-4 h-4 stroke-current fill-none stroke-2"
                    viewBox="0 0 24 24"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <polygon
                      points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"
                      fill="currentColor"
                      stroke="none"
                    />
                    <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
                  </svg>
                ) : (
                  <svg
                    className="w-4 h-4 stroke-current fill-none stroke-2"
                    viewBox="0 0 24 24"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <polygon
                      points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"
                      fill="currentColor"
                      stroke="none"
                    />
                    <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
                    <path d="M19.07 4.93a10 10 0 0 1 0 14.14" />
                  </svg>
                )}
              </button>
              {/* Custom styled volume slider */}
              <div className="relative w-16 h-4 flex items-center cursor-pointer">
                <input
                  type="range"
                  min="0"
                  max="1"
                  step="0.05"
                  value={isMuted ? 0 : volume}
                  onChange={(e) => {
                    const val = parseFloat(e.target.value);
                    setVolume(val);
                    setIsMuted(val === 0);
                    resetHideTimer();
                  }}
                  className="w-full h-1 bg-white/20 rounded-full appearance-none cursor-pointer accent-indigo-400 opacity-60 hover:opacity-100 transition-opacity"
                />
              </div>
            </div>

            {/* Time Stamp (whitespace-nowrap prevents line wrap) */}
            <span className="text-[11px] font-mono text-white/70 tracking-tight whitespace-nowrap shrink-0 ml-1">
              {formatTime(currentTime)} / {formatTime(duration)}
            </span>
          </div>

          {/* Right Actions: Speed, Loop, Fullscreen */}
          <div className="flex items-center gap-1.5 shrink-0">
            {/* Speed Selector Menu */}
            <div className="relative">
              <button
                type="button"
                aria-label="Playback speed"
                onClick={() => setShowSpeedMenu((prev) => !prev)}
                className="px-2 py-0.5 rounded-md bg-white/10 hover:bg-white/15 text-[11px] font-mono font-medium text-white/90 hover:text-white transition-colors focus:outline-none flex items-center gap-0.5 border border-white/5 whitespace-nowrap"
              >
                <span>{playbackSpeed}x</span>
                <svg
                  className="w-2.5 h-2.5 fill-current opacity-60"
                  viewBox="0 0 20 20"
                >
                  <path d="M5.293 7.293a1 1 0 011.414 0L10 10.586l3.293-3.293a1 1 0 111.414 1.414l-4 4a1 1 0 01-1.414 0l-4-4a1 1 0 010-1.414z" />
                </svg>
              </button>

              {/* Speed Popover Dropdown */}
              {showSpeedMenu && (
                <div className="absolute bottom-8 right-0 bg-neutral-900/95 backdrop-blur-xl border border-white/10 rounded-xl p-1 shadow-2xl flex flex-col gap-0.5 z-40 min-w-[95px] ring-1 ring-black/50">
                  <div className="px-2 py-1 text-[9px] font-semibold text-white/40 uppercase tracking-wider">
                    Speed
                  </div>
                  {SPEED_OPTIONS.map((speed) => (
                    <button
                      key={speed}
                      type="button"
                      onClick={() => {
                        setPlaybackSpeed(speed);
                        setShowSpeedMenu(false);
                        resetHideTimer();
                      }}
                      className={`px-2 py-1 text-xs rounded-lg text-left flex items-center justify-between transition-colors ${
                        playbackSpeed === speed
                          ? "bg-indigo-600/80 text-white font-medium"
                          : "text-white/80 hover:bg-white/10"
                      }`}
                    >
                      <span>{speed === 1 ? "1x (Normal)" : `${speed}x`}</span>
                      {playbackSpeed === speed && (
                        <svg
                          className="w-3 h-3 fill-current text-indigo-300"
                          viewBox="0 0 20 20"
                        >
                          <path
                            fillRule="evenodd"
                            d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z"
                            clipRule="evenodd"
                          />
                        </svg>
                      )}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* Loop Toggle */}
            <button
              type="button"
              aria-label={isLooping ? "Disable loop" : "Enable loop"}
              title={isLooping ? "Loop enabled" : "Loop disabled"}
              onClick={() => {
                setIsLooping((l) => !l);
                resetHideTimer();
              }}
              className={`p-1.5 rounded-lg transition-colors focus:outline-none flex items-center gap-1 ${
                isLooping
                  ? "text-indigo-400 bg-indigo-500/15"
                  : "text-white/70 hover:text-white hover:bg-white/10"
              }`}
            >
              <svg
                className="w-3.5 h-3.5 stroke-current fill-none stroke-2"
                viewBox="0 0 24 24"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <polyline points="17 1 21 5 17 9" />
                <path d="M3 11V9a4 4 0 0 1 4-4h14" />
                <polyline points="7 23 3 19 7 15" />
                <path d="M21 13v2a4 4 0 0 1-4 4H3" />
              </svg>
              {isLooping && (
                <span className="w-1 h-1 rounded-full bg-indigo-400" />
              )}
            </button>

            {/* Fullscreen Button */}
            <button
              type="button"
              aria-label={isFullscreen ? "Exit fullscreen" : "Enter fullscreen"}
              title="Fullscreen (F)"
              onClick={toggleFullscreen}
              className="p-1.5 rounded-lg hover:bg-white/10 text-white/80 hover:text-white transition-colors focus:outline-none"
            >
              {isFullscreen ? (
                <svg
                  className="w-3.5 h-3.5 stroke-current fill-none stroke-2"
                  viewBox="0 0 24 24"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <polyline points="4 14 10 14 10 20" />
                  <polyline points="20 10 14 10 14 4" />
                  <line x1="14" y1="10" x2="21" y2="3" />
                  <line x1="3" y1="21" x2="10" y2="14" />
                </svg>
              ) : (
                <svg
                  className="w-3.5 h-3.5 stroke-current fill-none stroke-2"
                  viewBox="0 0 24 24"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <polyline points="15 3 21 3 21 9" />
                  <polyline points="9 21 3 21 3 15" />
                  <line x1="21" y1="3" x2="14" y2="10" />
                  <line x1="3" y1="21" x2="10" y2="14" />
                </svg>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
