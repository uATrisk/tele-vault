import React from "react";

interface BrandLogoProps {
  size?: number | string;
  className?: string;
}

export const BrandLogo: React.FC<BrandLogoProps> = ({
  size = 32,
  className = "",
}) => {
  const pixelSize =
    typeof size === "number" ? size : parseInt(String(size), 10) || 32;

  return (
    <svg
      width={pixelSize}
      height={pixelSize}
      viewBox="0 0 48 48"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={`shrink-0 select-none ${className}`}
      aria-label="TeleVault Logo"
      role="img"
    >
      <defs>
        <linearGradient
          id="televault-logo-bg"
          x1="4"
          y1="4"
          x2="44"
          y2="44"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" stopColor="#2BB8F6" />
          <stop offset="50%" stopColor="#0B87D8" />
          <stop offset="100%" stopColor="#0B57D0" />
        </linearGradient>
        <linearGradient
          id="televault-logo-shackle"
          x1="18"
          y1="13"
          x2="30"
          y2="22"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" stopColor="#FFFFFF" />
          <stop offset="100%" stopColor="#D9ECFF" />
        </linearGradient>
        <filter
          id="televault-logo-shadow"
          x="-15%"
          y="-15%"
          width="130%"
          height="130%"
        >
          <feDropShadow
            dx="0"
            dy="1.5"
            stdDeviation="2"
            floodColor="#083E8C"
            floodOpacity="0.3"
          />
        </filter>
      </defs>

      {/* Rounded squircle icon container */}
      <rect
        x="4"
        y="4"
        width="40"
        height="40"
        rx="12"
        fill="url(#televault-logo-bg)"
      />

      {/* Subtle glass reflection highlight on top edge */}
      <path
        d="M6 16C6 10.4772 10.4772 6 16 6H32C37.5228 6 42 10.4772 42 16C37 18 29 19 24 19C19 19 11 18 6 16Z"
        fill="white"
        fillOpacity="0.18"
      />

      {/* Vault Dial / Wheel Ring */}
      <circle
        cx="24"
        cy="25.5"
        r="11.5"
        stroke="white"
        strokeOpacity="0.35"
        strokeWidth="1.75"
        strokeDasharray="4 2.5"
      />

      {/* Vault Lock Element */}
      <g filter="url(#televault-logo-shadow)">
        {/* Shackle */}
        <path
          d="M19.5 22V18.5C19.5 16.0147 21.5147 14 24 14C26.4853 14 28.5 16.0147 28.5 18.5V22"
          stroke="url(#televault-logo-shackle)"
          strokeWidth="2.5"
          strokeLinecap="round"
        />

        {/* Lock Body */}
        <rect
          x="16.5"
          y="21"
          width="15"
          height="12"
          rx="3"
          fill="white"
        />

        {/* Keyhole dot & slit */}
        <circle cx="24" cy="25.5" r="1.3" fill="#0B57D0" />
        <path
          d="M23.3 26.5H24.7L25.1 29.5H22.9L23.3 26.5Z"
          fill="#0B57D0"
        />
      </g>
    </svg>
  );
};
