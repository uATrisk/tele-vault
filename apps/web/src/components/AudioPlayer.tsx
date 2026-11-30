import React, { useState, useRef, useEffect } from "react";
import { Icon } from "./ui/Icon";
import { formatBytes } from "../utils/folderTree";

interface AudioPlayerProps {
  src: string;
  name: string;
  size: number;
  autoPlay?: boolean;
}

export const AudioPlayer: React.FC<AudioPlayerProps> = ({
  src,
  name,
  size,
  autoPlay = true,
}) => {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolume] = useState(1);
  const [isMuted, setIsMuted] = useState(false);
  const [playbackRate, setPlaybackRate] = useState(1);
  const [isLooping, setIsLooping] = useState(false);
  const [seekRipple, setSeekRipple] = useState<{
    direction: "forward" | "backward";
    text: string;
  } | null>(null);
  const seekTimerRef = useRef<any>(null);

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;

    const handleTimeUpdate = () => setCurrentTime(audio.currentTime);
    const handleLoadedMetadata = () => {
      setDuration(audio.duration || 0);
      if (autoPlay) {
        audio
          .play()
          .then(() => setIsPlaying(true))
          .catch(() => setIsPlaying(false));
      }
    };
    const handleEnded = () => {
      if (!audio.loop) {
        setIsPlaying(false);
      }
    };

    audio.addEventListener("timeupdate", handleTimeUpdate);
    audio.addEventListener("loadedmetadata", handleLoadedMetadata);
    audio.addEventListener("ended", handleEnded);

    return () => {
      audio.removeEventListener("timeupdate", handleTimeUpdate);
      audio.removeEventListener("loadedmetadata", handleLoadedMetadata);
      audio.removeEventListener("ended", handleEnded);
    };
  }, [src, autoPlay]);

  const togglePlay = () => {
    const audio = audioRef.current;
    if (!audio) return;
    if (isPlaying) {
      audio.pause();
      setIsPlaying(false);
    } else {
      audio
        .play()
        .then(() => setIsPlaying(true))
        .catch(() => {});
    }
  };

  const handleSeek = (e: React.ChangeEvent<HTMLInputElement>) => {
    const targetTime = parseFloat(e.target.value);
    const audio = audioRef.current;
    if (audio) {
      audio.currentTime = targetTime;
      setCurrentTime(targetTime);
    }
  };

  const skipSeconds = (seconds: number) => {
    const audio = audioRef.current;
    if (!audio) return;
    const newTime = Math.max(
      0,
      Math.min(duration, audio.currentTime + seconds),
    );
    audio.currentTime = newTime;
    setCurrentTime(newTime);
    setSeekRipple({
      direction: seconds > 0 ? "forward" : "backward",
      text: seconds > 0 ? `+${Math.abs(seconds)}s` : `-${Math.abs(seconds)}s`,
    });
    if (seekTimerRef.current) clearTimeout(seekTimerRef.current);
    seekTimerRef.current = setTimeout(() => setSeekRipple(null), 650);
  };

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName?.toLowerCase();
      if (tag === "input" || tag === "textarea") return;

      if (e.key === " " || e.key === "k" || e.key === "K") {
        e.preventDefault();
        e.stopPropagation();
        togglePlay();
      } else if (e.key === "ArrowLeft" || e.key === "j" || e.key === "J") {
        e.preventDefault();
        e.stopPropagation();
        skipSeconds(-5);
      } else if (e.key === "ArrowRight" || e.key === "l" || e.key === "L") {
        e.preventDefault();
        e.stopPropagation();
        skipSeconds(5);
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        e.stopPropagation();
        const audio = audioRef.current;
        if (audio) {
          const nextVol = Math.min(1, Math.round((volume + 0.1) * 10) / 10);
          audio.volume = nextVol;
          audio.muted = false;
          setVolume(nextVol);
          setIsMuted(false);
        }
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        e.stopPropagation();
        const audio = audioRef.current;
        if (audio) {
          const nextVol = Math.max(0, Math.round((volume - 0.1) * 10) / 10);
          audio.volume = nextVol;
          setVolume(nextVol);
        }
      } else if (e.key === "m" || e.key === "M") {
        e.preventDefault();
        e.stopPropagation();
        toggleMute();
      }
    };

    window.addEventListener("keydown", handleKeyDown, true);
    return () => window.removeEventListener("keydown", handleKeyDown, true);
  }, [togglePlay, skipSeconds, volume, isMuted]);

  const toggleMute = () => {
    const audio = audioRef.current;
    if (!audio) return;
    audio.muted = !isMuted;
    setIsMuted(!isMuted);
  };

  const handleVolumeChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const newVol = parseFloat(e.target.value);
    const audio = audioRef.current;
    if (audio) {
      audio.volume = newVol;
      audio.muted = false;
      setVolume(newVol);
      setIsMuted(false);
    }
  };

  const handleRateCycle = () => {
    const rates = [1, 1.25, 1.5, 2, 0.75];
    const nextRate = rates[(rates.indexOf(playbackRate) + 1) % rates.length];
    const audio = audioRef.current;
    if (audio) {
      audio.playbackRate = nextRate;
      setPlaybackRate(nextRate);
    }
  };

  const toggleLoop = () => {
    const audio = audioRef.current;
    if (!audio) return;
    audio.loop = !isLooping;
    setIsLooping(!isLooping);
  };

  const formatTime = (secs: number) => {
    if (isNaN(secs) || secs < 0) return "0:00";
    const m = Math.floor(secs / 60);
    const s = Math.floor(secs % 60);
    return `${m}:${s.toString().padStart(2, "0")}`;
  };

  return (
    <div
      data-testid="audio-player"
      className="relative flex flex-col items-center justify-center w-full max-w-lg p-6 sm:p-8 rounded-3xl bg-[#18191A]/95 text-white border border-white/10 shadow-2xl backdrop-blur-xl animate-in fade-in zoom-in-95 duration-200"
    >
      <audio ref={audioRef} src={src} preload="metadata" />

      {/* Seeking Ripple Overlay Feedback Badge */}
      {seekRipple && (
        <div
          className={`absolute top-1/2 -translate-y-1/2 pointer-events-none z-30 flex flex-col items-center justify-center w-20 h-20 rounded-full bg-black/80 backdrop-blur-md border border-white/20 text-white shadow-2xl transition-all duration-150 animate-in fade-in zoom-in-95 ${
            seekRipple.direction === "forward" ? "right-8" : "left-8"
          }`}
        >
          <Icon
            name={
              seekRipple.direction === "forward"
                ? "chevron_right"
                : "chevron_left"
            }
            size={24}
            className="text-amber-400 mb-0.5 animate-pulse"
          />
          <span className="text-[11px] font-mono font-bold tracking-wider">
            {seekRipple.text}
          </span>
        </div>
      )}

      {/* Visual Audio Disc Art */}
      <div className="relative w-36 h-36 sm:w-44 sm:h-44 rounded-full bg-gradient-to-tr from-[#9334E6]/25 to-[#4285F4]/20 border border-white/15 flex items-center justify-center mb-6 shadow-inner">
        <div
          className={`w-24 h-24 sm:w-28 sm:h-28 rounded-full bg-[#121314] border border-white/10 flex items-center justify-center shadow-lg transition-transform duration-700 ${
            isPlaying ? "scale-105" : "scale-100"
          }`}
        >
          <Icon
            name="audio"
            size={40}
            className={`${isPlaying ? "text-[#D7AEFB] animate-pulse" : "text-white/60"}`}
          />
        </div>
      </div>

      {/* Track Info */}
      <h3
        title={name}
        className="text-base sm:text-lg font-semibold text-white/95 text-center truncate max-w-full tracking-tight mb-1"
      >
        {name}
      </h3>
      <p className="text-xs text-white/50 font-mono mb-6">
        {formatBytes(size)} • Audio Track
      </p>

      {/* Timeline Scrubber */}
      <div className="w-full space-y-2 mb-6">
        <input
          type="range"
          min={0}
          max={duration || 100}
          value={currentTime}
          onChange={handleSeek}
          className="w-full h-1.5 bg-white/20 rounded-lg appearance-none cursor-pointer accent-[#A8C7FA] hover:bg-white/30 transition-colors"
          aria-label="Seek time"
        />
        <div className="flex justify-between text-xs text-white/60 font-mono">
          <span>{formatTime(currentTime)}</span>
          <span>{formatTime(duration)}</span>
        </div>
      </div>

      {/* Primary Playback Controls */}
      <div className="flex items-center justify-center gap-4 sm:gap-6 mb-6">
        {/* Skip -10s */}
        <button
          type="button"
          onClick={() => skipSeconds(-10)}
          className="p-2.5 rounded-full text-white/70 hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
          aria-label="Rewind 10 seconds"
          title="Rewind 10s"
        >
          <Icon name="refresh" size={20} className="-scale-x-100" />
        </button>

        {/* Play / Pause Primary Button */}
        <button
          type="button"
          onClick={togglePlay}
          data-testid="audio-play-pause-btn"
          className="w-14 h-14 rounded-full bg-accent text-white flex items-center justify-center shadow-lg hover:scale-105 active:scale-95 transition-all cursor-pointer"
          aria-label={isPlaying ? "Pause" : "Play"}
        >
          <Icon name={isPlaying ? "pause" : "play_arrow"} size={28} />
        </button>

        {/* Skip +10s */}
        <button
          type="button"
          onClick={() => skipSeconds(10)}
          className="p-2.5 rounded-full text-white/70 hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
          aria-label="Fast forward 10 seconds"
          title="Fast forward 10s"
        >
          <Icon name="refresh" size={20} />
        </button>
      </div>

      {/* Secondary Controls: Speed, Volume, Loop */}
      <div className="flex items-center justify-between w-full pt-4 border-t border-white/10 text-xs text-white/70">
        {/* Playback speed */}
        <button
          type="button"
          onClick={handleRateCycle}
          className="px-2.5 py-1 rounded-lg bg-white/10 hover:bg-white/20 text-white/90 font-mono font-medium transition-colors cursor-pointer"
          title="Playback speed"
        >
          {playbackRate}x
        </button>

        {/* Volume & Mute */}
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={toggleMute}
            className="p-1 rounded-full text-white/70 hover:text-white transition-colors cursor-pointer"
            aria-label={isMuted ? "Unmute" : "Mute"}
          >
            <Icon
              name={isMuted || volume === 0 ? "volume_off" : "volume_up"}
              size={18}
            />
          </button>
          <input
            type="range"
            min={0}
            max={1}
            step={0.05}
            value={isMuted ? 0 : volume}
            onChange={handleVolumeChange}
            className="w-16 sm:w-20 h-1 bg-white/20 rounded-lg appearance-none cursor-pointer accent-[#A8C7FA]"
            aria-label="Volume slider"
          />
        </div>

        {/* Loop toggle */}
        <button
          type="button"
          onClick={toggleLoop}
          className={`p-1.5 rounded-lg transition-colors cursor-pointer ${
            isLooping
              ? "bg-accent/20 text-[#A8C7FA]"
              : "text-white/60 hover:text-white"
          }`}
          title={isLooping ? "Looping enabled" : "Loop"}
          aria-label="Toggle loop"
        >
          <Icon name="schedule" size={16} />
        </button>
      </div>
    </div>
  );
};
