import React from "react";

interface BrandLogoProps {
  size?: number | string;
  className?: string;
}

export const BrandLogo: React.FC<BrandLogoProps> = ({
  size = 32,
  className = "",
}) => {
  const pixelSize = typeof size === "number" ? `${size}px` : size;
  return (
    <img
      src="/icon-192.png"
      alt="TeleVault Logo"
      aria-label="TeleVault Logo"
      role="img"
      width={typeof size === "number" ? size : undefined}
      height={typeof size === "number" ? size : undefined}
      style={{ width: pixelSize, height: pixelSize }}
      className={`shrink-0 object-contain select-none ${className}`}
      draggable={false}
    />
  );
};
