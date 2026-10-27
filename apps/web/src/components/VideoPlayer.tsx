import React, {
  useState,
  useRef,
  useEffect,
  useCallback,
  useMemo,
} from "react";

interface VideoPlayerProps {
  src: string;
  autoPlay?: boolean;
  loop?: boolean;
  badgeText?: string | null;
  className?: string;
  onEnded?: () => void;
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
  autoPlay = true,
  loop: initialLoop = true,
  badgeText,
  className = "",
  onEnded,
}) => {
  const videoRef = useRef<HTMLVideoElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const progressBarRef = useRef<HTMLDivElement>(null);
  const hideControlsTimerRef = useRef<any>(null);

  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [bufferedPercent, setBufferedPercent] = useState(0);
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
  const [centerAnimation, setCenterAnimation] = useState<"play" | "pause" | null>(null);

  // Sync volume state to video element and localStorage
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
    return () => document.removeEventListener("fullscreenchange", handleFsChange);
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
          setTimeout(() => setCenterAnimation(null), 500);
        })
        .catch(() => {});
    } else {
      v.pause();
      setIsPlaying(false);
      setCenterAnimation("pause");
      setTimeout(() => setCenterAnimation(null), 500);
    }
    resetHideTimer();
  }, [resetHideTimer]);

  const seekBy = useCallback(
    (offsetSec: number) => {
      const v = videoRef.current;
      if (!v) return;
      const target = Math.max(0, Math.min(v.duration || 0, v.currentTime + offsetSec));
      v.currentTime = target;
      setCurrentTime(target);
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

  const handleScrubberMouseDown = (e: React.MouseEvent) => {
    e.stopPropagation();
    setIsScrubbing(true);
    const targetTime = handleScrubberMove(e.clientX);
    if (targetTime !== undefined && videoRef.current) {
      videoRef.current.currentTime = targetTime;
      setCurrentTime(targetTime);
    }

    const onMouseMove = (moveEvt: MouseEvent) => {
      const t = handleScrubberMove(moveEvt.clientX);
      if (t !== undefined && videoRef.current) {
        videoRef.current.currentTime = t;
        setCurrentTime(t);
      }
    };

    const onMouseUp = () => {
      setIsScrubbing(false);
      window.removeEventListener("mousemove", onMouseMove);
      window.removeEventListener("mouseup", onMouseUp);
    };

    window.addEventListener("mousemove", onMouseMove);
    window.addEventListener("mouseup", onMouseUp);
  };

  // Keyboard navigation local to video
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      // Ignore if user is in an input or textarea
      const tag = (e.target as HTMLElement)?.tagName?.toLowerCase();
      if (tag === "input" || tag === "textarea") return;

      if (e.key === " " || e.key === "k" || e.key === "K") {
        e.preventDefault();
        e.stopPropagation();
        togglePlayPause();
      } else if (e.key === "ArrowLeft" || e.key === "j" || e.key === "J") {
        e.preventDefault();
        e.stopPropagation();
        seekBy(-5);
      } else if (e.key === "ArrowRight" || e.key === "l" || e.key === "L") {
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

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [togglePlayPause, seekBy, toggleMute, toggleFullscreen, resetHideTimer]);

  const progressPercent = useMemo(() => {
    if (!duration || duration <= 0) return 0;
    return Math.min(100, (currentTime / duration) * 100);
  }, [currentTime, duration]);

  return (
    <div
      ref={containerRef}
      onPointerDown={(e) => e.stopPropagation()}
      onTouchStart={(e) => e.stopPropagation()}
      onMouseMove={resetHideTimer}
      onClick={resetHideTimer}
      className={`relative w-full max-w-4xl max-h-[80vh] aspect-video object-contain rounded-xl shadow-2xl bg-black overflow-hidden select-none group flex items-center justify-center ${className}`}
    >
      {/* Video Element */}
      <video
        ref={videoRef}
        src={src}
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
        onEnded={() => {
          setIsPlaying(false);
          onEnded?.();
        }}
      />

      {/* Center Play/Pause Indicator Animation */}
      {centerAnimation && (
        <div className="absolute pointer-events-none inset-0 flex items-center justify-center">
          <div className="w-16 h-16 rounded-full bg-black/70 backdrop-blur-sm text-white flex items-center justify-center animate-ping">
            {centerAnimation === "play" ? (
              <svg className="w-8 h-8 fill-current ml-1" viewBox="0 0 24 24">
                <path d="M8 5v14l11-7z" />
              </svg>
            ) : (
              <svg className="w-8 h-8 fill-current" viewBox="0 0 24 24">
                <path d="M6 19h4V5H6v14zm8-14v14h4V5h-4z" />
              </svg>
            )}
          </div>
        </div>
      )}

      {/* Top Bar (Badge) */}
      {badgeText && (
        <div
          className={`absolute top-3 left-3 z-30 transition-opacity duration-300 pointer-events-none ${
            showControls ? "opacity-100" : "opacity-0"
          }`}
        >
          <span className="px-2.5 py-1 text-xs font-medium rounded-md bg-black/60 backdrop-blur-md text-white/90 border border-white/10 flex items-center gap-1.5 shadow">
            <span className="w-1.5 h-1.5 rounded-full bg-indigo-400 animate-pulse" />
            {badgeText}
          </span>
        </div>
      )}

      {/* Big Center Play Button when paused */}
      {!isPlaying && (
        <button
          type="button"
          aria-label="Play video"
          onClick={togglePlayPause}
          className="absolute z-20 w-16 h-16 rounded-full bg-indigo-600/90 hover:bg-indigo-500 text-white flex items-center justify-center shadow-xl transition-transform hover:scale-110 active:scale-95 focus:outline-none"
        >
          <svg className="w-8 h-8 fill-current ml-1" viewBox="0 0 24 24">
            <path d="M8 5v14l11-7z" />
          </svg>
        </button>
      )}

      {/* Bottom Control Bar */}
      <div
        className={`absolute bottom-0 inset-x-0 z-30 flex flex-col pt-12 pb-3 px-4 bg-gradient-to-t from-black/95 via-black/60 to-transparent transition-opacity duration-300 ${
          showControls || !isPlaying || showSpeedMenu ? "opacity-100 pointer-events-auto" : "opacity-0 pointer-events-none"
        }`}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Progress / Scrubber Bar */}
        <div
          ref={progressBarRef}
          onMouseDown={handleScrubberMouseDown}
          onMouseMove={(e) => handleScrubberMove(e.clientX)}
          onMouseLeave={() => setHoverTime(null)}
          className="relative group/bar h-2 w-full mb-3 cursor-pointer flex items-center"
        >
          {/* Background Track */}
          <div className="absolute inset-x-0 h-1 group-hover/bar:h-2 bg-white/20 rounded-full transition-all">
            {/* Buffered */}
            <div
              className="absolute left-0 top-0 bottom-0 bg-white/30 rounded-full transition-all"
              style={{ width: `${bufferedPercent}%` }}
            />
            {/* Played */}
            <div
              className="absolute left-0 top-0 bottom-0 bg-indigo-500 rounded-full relative"
              style={{ width: `${progressPercent}%` }}
            >
              {/* Scrubber Knob */}
              <div className="absolute right-0 top-1/2 -translate-y-1/2 translate-x-1/2 w-3.5 h-3.5 bg-white rounded-full shadow-md scale-0 group-hover/bar:scale-100 transition-transform" />
            </div>
          </div>

          {/* Hover Tooltip Timestamp */}
          {hoverTime !== null && (
            <div
              className="absolute -top-7 -translate-x-1/2 px-1.5 py-0.5 rounded text-[11px] font-mono bg-black/80 text-white border border-white/10 pointer-events-none shadow"
              style={{ left: `${hoverPosition}%` }}
            >
              {formatTime(hoverTime)}
            </div>
          )}
        </div>

        {/* Action Controls Row */}
        <div className="flex items-center justify-between text-white text-sm">
          {/* Left Actions: Play/Pause, -5s, +5s, Volume, Time */}
          <div className="flex items-center gap-3">
            {/* Play/Pause Button */}
            <button
              type="button"
              aria-label={isPlaying ? "Pause" : "Play"}
              onClick={togglePlayPause}
              className="p-1.5 rounded-lg hover:bg-white/15 text-white transition-colors focus:outline-none"
            >
              {isPlaying ? (
                <svg className="w-5 h-5 fill-current" viewBox="0 0 24 24">
                  <path d="M6 19h4V5H6v14zm8-14v14h4V5h-4z" />
                </svg>
              ) : (
                <svg className="w-5 h-5 fill-current" viewBox="0 0 24 24">
                  <path d="M8 5v14l11-7z" />
                </svg>
              )}
            </button>

            {/* Rewind -5s */}
            <button
              type="button"
              aria-label="Rewind 5 seconds"
              title="Rewind 5s (Left Arrow)"
              onClick={() => seekBy(-5)}
              className="p-1.5 rounded-lg hover:bg-white/15 text-white/90 hover:text-white transition-colors focus:outline-none"
            >
              <svg className="w-5 h-5 fill-current" viewBox="0 0 24 24">
                <path d="M12 5V1L7 6l5 5V7c3.31 0 6 2.69 6 6s-2.69 6-6 6-6-2.69-6-6H4c0 4.42 3.58 8 8 8s8-3.58 8-8-3.58-8-8-8zm-1.1 11h-.85v-3.26l-1.01.31v-.66l1.77-.63h.09V16zm4.28-1.53c0 .54-.14.95-.41 1.22-.27.27-.66.41-1.17.41-.48 0-.87-.14-1.15-.41-.28-.27-.42-.68-.42-1.22V13.4c0-.53.14-.94.42-1.22.28-.28.67-.42 1.15-.42.5 0 .89.14 1.17.42.27.28.41.69.41 1.22v1.07zm-.83-.16v-.75c0-.33-.07-.58-.2-.74-.13-.16-.33-.24-.59-.24-.26 0-.46.08-.59.24-.13.16-.2.41-.2.74v.75c0 .34.07.59.2.75.13.16.33.24.59.24.26 0 .46-.08.59-.24.13-.16.2-.41.2-.75z" />
              </svg>
            </button>

            {/* Forward +5s */}
            <button
              type="button"
              aria-label="Forward 5 seconds"
              title="Forward 5s (Right Arrow)"
              onClick={() => seekBy(5)}
              className="p-1.5 rounded-lg hover:bg-white/15 text-white/90 hover:text-white transition-colors focus:outline-none"
            >
              <svg className="w-5 h-5 fill-current" viewBox="0 0 24 24">
                <path d="M12 5V1l5 5-5 5V7c-3.31 0-6 2.69-6 6s2.69 6 6 6 6-2.69 6-6h2c0 4.42-3.58 8-8 8s-8-3.58-8-8 3.58-8 8-8zm-1.1 11h-.85v-3.26l-1.01.31v-.66l1.77-.63h.09V16zm4.28-1.53c0 .54-.14.95-.41 1.22-.27.27-.66.41-1.17.41-.48 0-.87-.14-1.15-.41-.28-.27-.42-.68-.42-1.22V13.4c0-.53.14-.94.42-1.22.28-.28.67-.42 1.15-.42.5 0 .89.14 1.17.42.27.28.41.69.41 1.22v1.07zm-.83-.16v-.75c0-.33-.07-.58-.2-.74-.13-.16-.33-.24-.59-.24-.26 0-.46.08-.59.24-.13.16-.2.41-.2.74v.75c0 .34.07.59.2.75.13.16.33.24.59.24.26 0 .46-.08.59-.24.13-.16.2-.41.2-.75z" />
              </svg>
            </button>

            {/* Volume Control */}
            <div className="flex items-center gap-1.5 group/vol">
              <button
                type="button"
                aria-label={isMuted || volume === 0 ? "Unmute" : "Mute"}
                onClick={toggleMute}
                className="p-1.5 rounded-lg hover:bg-white/15 text-white/90 hover:text-white transition-colors focus:outline-none"
              >
                {isMuted || volume === 0 ? (
                  <svg className="w-5 h-5 fill-current" viewBox="0 0 24 24">
                    <path d="M16.5 12c0-1.77-1.02-3.29-2.5-4.03v2.21l2.45 2.45c.03-.2.05-.41.05-.63zm2.5 0c0 .94-.2 1.82-.54 2.64l1.51 1.51C20.63 14.91 21 13.5 21 12c0-4.28-2.99-7.86-7-8.77v2.06c2.89.86 5 3.54 5 6.71zM4.27 3L3 4.27 7.73 9H3v6h4l5 5v-6.73l4.25 4.25c-.67.52-1.42.93-2.25 1.18v2.06c1.38-.31 2.63-.95 3.69-1.81L19.73 21 21 19.73l-9-9L4.27 3zM12 4L9.91 6.09 12 8.18V4z" />
                  </svg>
                ) : volume < 0.5 ? (
                  <svg className="w-5 h-5 fill-current" viewBox="0 0 24 24">
                    <path d="M7 9v6h4l5 5V4L11 9H7zm11.5 3c0-1.77-1.02-3.29-2.5-4.03v8.05c1.48-.73 2.5-2.25 2.5-4.02z" />
                  </svg>
                ) : (
                  <svg className="w-5 h-5 fill-current" viewBox="0 0 24 24">
                    <path d="M3 9v6h4l5 5V4L7 9H3zm13.5 3c0-1.77-1.02-3.29-2.5-4.03v8.05c1.48-.73 2.5-2.25 2.5-4.02zM14 3.23v2.06c2.89.86 5 3.54 5 6.71s-2.11 5.85-5 6.71v2.06c4.01-.91 7-4.49 7-8.77s-2.99-7.86-7-8.77z" />
                  </svg>
                )}
              </button>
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
                className="w-16 h-1 bg-white/30 rounded-lg appearance-none cursor-pointer accent-indigo-500 opacity-70 group-hover/vol:opacity-100 transition-opacity"
              />
            </div>

            {/* Time Stamp */}
            <span className="text-xs font-mono text-white/80 tracking-tight ml-1">
              {formatTime(currentTime)} / {formatTime(duration)}
            </span>
          </div>

          {/* Right Actions: Speed, Loop, Fullscreen */}
          <div className="flex items-center gap-2">
            {/* Speed Selector Menu */}
            <div className="relative">
              <button
                type="button"
                aria-label="Playback speed"
                onClick={() => setShowSpeedMenu((prev) => !prev)}
                className="px-2 py-1 rounded-md bg-white/10 hover:bg-white/20 text-xs font-mono font-medium text-white transition-colors focus:outline-none flex items-center gap-1"
              >
                <span>{playbackSpeed}x</span>
                <svg className="w-3 h-3 fill-current opacity-70" viewBox="0 0 20 20">
                  <path d="M5.293 7.293a1 1 0 011.414 0L10 10.586l3.293-3.293a1 1 0 111.414 1.414l-4 4a1 1 0 01-1.414 0l-4-4a1 1 0 010-1.414z" />
                </svg>
              </button>

              {/* Speed Popover Dropdown */}
              {showSpeedMenu && (
                <div className="absolute bottom-9 right-0 bg-neutral-900/95 backdrop-blur-md border border-white/10 rounded-lg p-1.5 shadow-2xl flex flex-col gap-0.5 z-40 min-w-[90px]">
                  <div className="px-2 py-1 text-[10px] font-semibold text-white/40 uppercase tracking-wider">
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
                      className={`px-2 py-1 text-xs rounded text-left flex items-center justify-between transition-colors ${
                        playbackSpeed === speed
                          ? "bg-indigo-600 text-white font-medium"
                          : "text-white/80 hover:bg-white/10"
                      }`}
                    >
                      <span>{speed === 1 ? "1x (Normal)" : `${speed}x`}</span>
                      {playbackSpeed === speed && (
                        <svg className="w-3.5 h-3.5 fill-current" viewBox="0 0 20 20">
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
              className={`p-1.5 rounded-lg transition-colors focus:outline-none ${
                isLooping
                  ? "bg-indigo-600/60 text-white"
                  : "text-white/70 hover:text-white hover:bg-white/15"
              }`}
            >
              <svg className="w-5 h-5 fill-current" viewBox="0 0 24 24">
                <path d="M7 7h10v3l4-4-4-4v3H5v6h2V7zm10 10H7v-3l-4 4 4 4v-3h12v-6h-2v4z" />
              </svg>
            </button>

            {/* Fullscreen Button */}
            <button
              type="button"
              aria-label={isFullscreen ? "Exit fullscreen" : "Enter fullscreen"}
              title="Fullscreen (F)"
              onClick={toggleFullscreen}
              className="p-1.5 rounded-lg hover:bg-white/15 text-white/90 hover:text-white transition-colors focus:outline-none"
            >
              {isFullscreen ? (
                <svg className="w-5 h-5 fill-current" viewBox="0 0 24 24">
                  <path d="M5 16h3v3h2v-5H5v2zm3-8H5v2h5V5H8v3zm6 11h2v-3h3v-2h-5v5zm2-14v3h3v2h-5V5h2z" />
                </svg>
              ) : (
                <svg className="w-5 h-5 fill-current" viewBox="0 0 24 24">
                  <path d="M7 14H5v5h5v-2H7v-3zm-2-4h2V7h3V5H5v5zm12 7h-3v2h5v-5h-2v3zM14 5v2h3v3h2V5h-5z" />
                </svg>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
