import React, { useState } from "react";
import {
  unlockVault,
  unlockVaultWithRecoveryKey,
  VaultHeader,
} from "@televault/crypto";
import { idb } from "../db";
import { Icon } from "./ui/Icon";
import { Button } from "./ui/Button";
import { BrandLogo } from "./ui/BrandLogo";

interface UnlockScreenProps {
  header: VaultHeader;
  onUnlockSuccess: (masterKey: CryptoKey) => void;
  onLogout: () => void;
}

export const UnlockScreen: React.FC<UnlockScreenProps> = ({
  header,
  onUnlockSuccess,
  onLogout,
}) => {
  const [passphrase, setPassphrase] = useState("");
  const [showPassphrase, setShowPassphrase] = useState(false);
  const [isCapsLockOn, setIsCapsLockOn] = useState(false);
  const [recoveryKey, setRecoveryKey] = useState("");
  const [useRecovery, setUseRecovery] = useState(false);
  const [rememberDevice, setRememberDevice] = useState(() => {
    try {
      return localStorage.getItem("tv_remember_device") !== "false";
    } catch {
      return true;
    }
  });
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [failedAttempts, setFailedAttempts] = useState(0);

  const checkCapsLock = (e: React.KeyboardEvent | React.FocusEvent) => {
    if ("getModifierState" in e) {
      setIsCapsLockOn(e.getModifierState("CapsLock"));
    }
  };

  const handleUnlock = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);

    if (failedAttempts >= 3) {
      await new Promise((r) => setTimeout(r, 1500));
    }

    try {
      let masterKey: CryptoKey;

      if (useRecovery) {
        if (!recoveryKey.trim()) return;
        const res = await unlockVaultWithRecoveryKey(
          recoveryKey.trim(),
          header,
          false,
        );
        masterKey = res.masterKey;
      } else {
        if (!passphrase) return;
        const res = await unlockVault(passphrase, header, false);
        masterKey = res.masterKey;
      }

      await idb.saveRememberedKey(masterKey, 30, rememberDevice);
      onUnlockSuccess(masterKey);
    } catch (err: any) {
      setFailedAttempts((prev) => prev + 1);
      setError(
        useRecovery
          ? "Failed to unlock with recovery key: invalid key or corrupted header."
          : "Incorrect passphrase. Please try again.",
      );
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
      <div className="pointer-events-none absolute -bottom-32 -right-20 w-[420px] h-[300px] bg-accent/10 blur-[110px] rounded-full" />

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
          Unlock TeleVault
        </h1>
        <p className="text-text-secondary text-center text-xs leading-relaxed mb-6 max-w-xs mx-auto">
          {useRecovery
            ? "Enter your 52-character recovery key to decrypt your vault."
            : "Enter your master passphrase to decrypt your private storage."}
        </p>

        {error && (
          <div className="mb-5 p-3.5 rounded-xl bg-danger/10 border border-danger/20 flex items-start gap-2.5 text-danger text-xs animate-in fade-in duration-150">
            <Icon name="error" size={18} className="shrink-0 mt-0.5" />
            <span className="leading-relaxed">{error}</span>
          </div>
        )}

        <form onSubmit={handleUnlock} className="space-y-4">
          {!useRecovery ? (
            <div>
              <div className="flex items-center justify-between mb-1.5">
                <label className="block text-xs font-medium text-text-secondary">
                  Master Passphrase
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
                  type={showPassphrase ? "text" : "password"}
                  value={passphrase}
                  onChange={(e) => setPassphrase(e.target.value)}
                  onKeyDown={checkCapsLock}
                  onKeyUp={checkCapsLock}
                  onFocus={checkCapsLock}
                  onBlur={() => setIsCapsLockOn(false)}
                  placeholder="Enter your master passphrase"
                  autoFocus
                  required
                  className="w-full h-11 bg-card/40 hover:bg-card/60 focus:bg-surface border border-divider/70 rounded-xl pl-4 pr-12 text-text-primary placeholder:text-text-secondary/50 focus:outline-none focus:border-accent focus:ring-2 focus:ring-accent/20 text-sm transition-all"
                />
                <button
                  type="button"
                  aria-label={
                    showPassphrase ? "Hide passphrase" : "Show passphrase"
                  }
                  onClick={() => setShowPassphrase(!showPassphrase)}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1.5 text-text-secondary hover:text-text-primary transition-colors cursor-pointer rounded-lg hover:bg-hover"
                >
                  <Icon
                    name={showPassphrase ? "visibility_off" : "visibility"}
                    size={18}
                  />
                </button>
              </div>
            </div>
          ) : (
            <div>
              <label className="block text-xs font-medium text-text-secondary mb-1.5">
                Recovery Key (52 characters)
              </label>
              <textarea
                value={recoveryKey}
                onChange={(e) => setRecoveryKey(e.target.value)}
                placeholder="XXXX-XXXX-XXXX-..."
                rows={3}
                required
                autoFocus
                className="w-full bg-card/40 hover:bg-card/60 focus:bg-surface border border-divider/70 rounded-xl p-3 text-text-primary font-mono placeholder:text-text-secondary/50 focus:outline-none focus:border-accent focus:ring-2 focus:ring-accent/20 text-xs resize-none transition-all"
              />
            </div>
          )}

          <div className="flex items-center justify-between text-xs text-text-secondary pt-0.5">
            <label className="flex items-center gap-2 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={rememberDevice}
                onChange={(e) => {
                  const val = e.target.checked;
                  setRememberDevice(val);
                  try {
                    localStorage.setItem(
                      "tv_remember_device",
                      val ? "true" : "false",
                    );
                  } catch {
                    // ignore
                  }
                }}
                className="rounded border-divider/80 text-accent focus:ring-0 w-4 h-4 cursor-pointer accent-accent"
              />
              <span className="text-xs text-text-secondary">
                Remember this device (stay unlocked across reloads)
              </span>
            </label>
          </div>

          <Button
            type="submit"
            variant="primary"
            size="lg"
            disabled={
              loading ||
              (!useRecovery && !passphrase) ||
              (useRecovery && !recoveryKey)
            }
            className="w-full h-11 text-xs font-semibold mt-2 shadow-[0_2px_12px_rgba(11,87,208,0.2)] hover:shadow-[0_4px_20px_rgba(11,87,208,0.3)] transition-all cursor-pointer"
          >
            {loading ? "Decrypting..." : "Unlock Vault"}
          </Button>
        </form>

        <div className="mt-6 pt-5 border-t border-divider/30 flex justify-between items-center text-xs">
          <button
            type="button"
            onClick={() => {
              setUseRecovery(!useRecovery);
              setError(null);
            }}
            className="text-accent hover:underline cursor-pointer font-medium text-[11px]"
          >
            {useRecovery
              ? "← Back to Passphrase"
              : "Forgot passphrase? Use Recovery Key"}
          </button>

          <button
            type="button"
            onClick={onLogout}
            className="text-text-secondary hover:text-text-primary cursor-pointer text-[11px] transition-colors"
          >
            Disconnect
          </button>
        </div>
      </div>
    </div>
  );
};
