import React, { useState } from "react";
import { api } from "../api";
import { Icon } from "./ui/Icon";
import { Button } from "./ui/Button";
import { BrandLogo } from "./ui/BrandLogo";

interface LoginScreenProps {
  onLoginSuccess: () => void;
}

export const LoginScreen: React.FC<LoginScreenProps> = ({ onLoginSuccess }) => {
  const [token, setToken] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [isCapsLockOn, setIsCapsLockOn] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const checkCapsLock = (e: React.KeyboardEvent | React.FocusEvent) => {
    if ("getModifierState" in e) {
      setIsCapsLockOn(e.getModifierState("CapsLock"));
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token.trim()) return;

    setLoading(true);
    setError(null);

    try {
      const res = await api.login(token.trim());
      if (res.ok) {
        onLoginSuccess();
      } else {
        setError(
          res.error ||
            "Invalid access token. Please check your token and try again.",
        );
      }
    } catch (err: any) {
      setError(err.message || "Network error while attempting to log in.");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="relative min-h-screen w-full bg-page flex flex-col justify-center items-center px-4 select-none overflow-hidden">
      {/* Dynamic Atmospheric Background */}
      <div className="pointer-events-none absolute inset-0 z-0 bg-[radial-gradient(ellipse_80%_60%_at_50%_-10%,rgba(11,87,208,0.14),transparent_60%)] dark:bg-[radial-gradient(ellipse_80%_60%_at_50%_-10%,rgba(168,199,250,0.09),transparent_60%)]" />
      <div className="pointer-events-none absolute inset-0 z-0 opacity-45 dark:opacity-20 [background-image:radial-gradient(rgba(11,87,208,0.22)_1px,transparent_1px)] [background-size:24px_24px]" />
      <div className="pointer-events-none absolute -top-32 left-1/2 -translate-x-1/2 w-[540px] h-[320px] bg-accent/15 blur-[100px] rounded-full" />
      <div className="pointer-events-none absolute -bottom-32 -left-20 w-[420px] h-[300px] bg-accent/10 blur-[110px] rounded-full" />

      {/* Main Glass Card */}
      <div className="relative z-10 max-w-[420px] w-full bg-surface/90 backdrop-blur-2xl border border-divider/50 rounded-3xl p-8 sm:p-9 shadow-[0_24px_64px_-12px_rgba(11,87,208,0.09),0_4px_16px_rgba(0,0,0,0.04)] dark:shadow-[0_24px_64px_rgba(0,0,0,0.45),0_0_0_1px_rgba(255,255,255,0.06)] animate-in zoom-in-95 duration-200">
        {/* Subtle Card Accent Highlight */}
        <div className="absolute top-0 left-8 right-8 h-[1px] bg-gradient-to-r from-transparent via-accent/40 to-transparent" />

        {/* Brand Icon with Illuminated Aura */}
        <div className="flex justify-center mb-6">
          <div className="relative p-3.5 rounded-2xl bg-gradient-to-b from-accent/12 to-accent/4 border border-accent/25 shadow-xs transition-transform duration-300 hover:scale-105">
            <BrandLogo size={52} />
          </div>
        </div>

        <h1 className="text-2xl font-semibold text-center text-text-primary mb-1.5 tracking-tight">
          TeleVault
        </h1>
        <p className="text-text-secondary text-center text-xs leading-relaxed mb-6 max-w-xs mx-auto">
          Enter your private Access Password to connect to your encrypted cloud
          vault.
        </p>

        {error && (
          <div className="mb-5 p-3.5 rounded-xl bg-danger/10 border border-danger/20 flex items-start gap-2.5 text-danger text-xs animate-in fade-in duration-150">
            <Icon name="error" size={18} className="shrink-0 mt-0.5" />
            <span className="leading-relaxed">{error}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <div className="flex items-center justify-between mb-1.5">
              <label className="block text-xs font-medium text-text-secondary">
                Access Password
              </label>
              {isCapsLockOn && (
                <span className="inline-flex items-center gap-1 text-[11px] font-medium text-amber-600 dark:text-amber-400 animate-in fade-in duration-150">
                  <Icon name="caps_lock" size={13} />
                  Caps Lock is on
                </span>
              )}
            </div>
            <div className="relative">
              <input
                type={showPassword ? "text" : "password"}
                value={token}
                onChange={(e) => setToken(e.target.value)}
                onKeyDown={checkCapsLock}
                onKeyUp={checkCapsLock}
                onFocus={checkCapsLock}
                onBlur={() => setIsCapsLockOn(false)}
                placeholder="Enter your access password"
                required
                autoFocus
                className="w-full h-11 bg-card/40 hover:bg-card/60 focus:bg-surface border border-divider/70 rounded-xl pl-4 pr-12 text-text-primary placeholder:text-text-secondary/50 focus:outline-none focus:border-accent focus:ring-2 focus:ring-accent/20 text-sm transition-all"
              />
              <button
                type="button"
                aria-label={showPassword ? "Hide password" : "Show password"}
                onClick={() => setShowPassword(!showPassword)}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1.5 text-text-secondary hover:text-text-primary transition-colors cursor-pointer rounded-lg hover:bg-hover"
              >
                <Icon
                  name={showPassword ? "visibility_off" : "visibility"}
                  size={18}
                />
              </button>
            </div>
          </div>

          <Button
            type="submit"
            variant="primary"
            size="lg"
            disabled={loading || !token.trim()}
            className="w-full h-11 text-xs font-semibold mt-2 shadow-[0_2px_12px_rgba(11,87,208,0.2)] hover:shadow-[0_4px_20px_rgba(11,87,208,0.3)] transition-all cursor-pointer"
          >
            {loading ? "Connecting..." : "Connect to Vault"}
          </Button>
        </form>

        {/* Security Assurance Badge */}
        <div className="mt-7 pt-4 border-t border-divider/30 flex items-center justify-center gap-1.5 text-[11px] text-text-secondary/70">
          <Icon name="shield" size={14} className="text-accent/80" />
          <span>Zero-Knowledge AES-256-GCM Architecture</span>
        </div>
      </div>
    </div>
  );
};
