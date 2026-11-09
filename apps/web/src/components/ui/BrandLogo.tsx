import React from "react";

interface BrandLogoProps {
  size?: number | string;
  className?: string;
  alt?: string;
}

export const BrandLogo: React.FC<BrandLogoProps> = ({
  size = 32,
  className = "",
  alt = "TeleVault Logo",
}) => {
  const pixelSize = typeof size === "number" ? `${size}px` : size;
  const numSize =
    typeof size === "number" ? size : parseInt(String(size), 10) || 32;

  return (
    <img
      src="/icon-192.png"
      srcSet="/favicon-48x48.png 48w, /icon-192.png 192w"
      sizes={`${numSize}px`}
      alt={alt}
      aria-label={alt}
      role="img"
      width={numSize}
      height={numSize}
      style={{ width: pixelSize, height: pixelSize }}
      className={`shrink-0 object-contain select-none ${className}`}
      draggable={false}
      loading="eager"
      decoding="async"
      onError={(e) => {
        const target = e.currentTarget;
        if (!target.src.includes("favicon")) {
          target.src = "/favicon-48x48.png";
        }
      }}
    />
  );
};
