import { describe, it, expect } from "vitest";
import {
  validatePurgeArgs,
  validateTTY,
  validateConfirmationInput,
} from "./purge";

describe("SEC-06: Purge Script Safety Guards", () => {
  describe("Argument validation (flag --yes-delete-everything)", () => {
    it("rejects execution when --yes-delete-everything is missing", () => {
      const res = validatePurgeArgs(["node", "scripts/purge.ts"]);
      expect(res.ok).toBe(false);
      expect(res.error).toContain("--yes-delete-everything");
    });

    it("rejects execution with wrong flags", () => {
      const res = validatePurgeArgs([
        "node",
        "scripts/purge.ts",
        "--yes",
        "--force",
      ]);
      expect(res.ok).toBe(false);
      expect(res.error).toContain("--yes-delete-everything");
    });

    it("permits execution when --yes-delete-everything is present", () => {
      const res = validatePurgeArgs([
        "node",
        "scripts/purge.ts",
        "--yes-delete-everything",
      ]);
      expect(res.ok).toBe(true);
      expect(res.error).toBeUndefined();
    });
  });

  describe("Interactive TTY validation", () => {
    it("refuses to run when not in an interactive TTY environment (CI or piped)", () => {
      const res = validateTTY(false);
      expect(res.ok).toBe(false);
      expect(res.error).toContain("non-interactive environment");
    });

    it("permits execution when TTY is available", () => {
      const res = validateTTY(true);
      expect(res.ok).toBe(true);
      expect(res.error).toBeUndefined();
    });
  });

  describe("Interactive Confirmation Input validation", () => {
    const chatId = "-1001234567890";
    const chatTitle = "My Test Vault Channel";

    it("rejects empty or whitespace confirmation", () => {
      expect(validateConfirmationInput("", chatId, chatTitle)).toBe(false);
      expect(validateConfirmationInput("   ", chatId, chatTitle)).toBe(false);
    });

    it("rejects generic confirmation words like yes, y, true", () => {
      expect(validateConfirmationInput("yes", chatId, chatTitle)).toBe(false);
      expect(validateConfirmationInput("y", chatId, chatTitle)).toBe(false);
      expect(validateConfirmationInput("CONFIRM", chatId, chatTitle)).toBe(
        false,
      );
    });

    it("accepts exact Telegram chat ID", () => {
      expect(
        validateConfirmationInput("-1001234567890", chatId, chatTitle),
      ).toBe(true);
      expect(
        validateConfirmationInput("  -1001234567890  ", chatId, chatTitle),
      ).toBe(true);
    });

    it("accepts exact channel title (case-insensitive)", () => {
      expect(
        validateConfirmationInput("My Test Vault Channel", chatId, chatTitle),
      ).toBe(true);
      expect(
        validateConfirmationInput("my test vault channel", chatId, chatTitle),
      ).toBe(true);
      expect(
        validateConfirmationInput(
          "  My Test Vault Channel  ",
          chatId,
          chatTitle,
        ),
      ).toBe(true);
    });

    it("rejects partial matches or wrong channel IDs", () => {
      expect(
        validateConfirmationInput("-100123456789", chatId, chatTitle),
      ).toBe(false);
      expect(validateConfirmationInput("Test Vault", chatId, chatTitle)).toBe(
        false,
      );
    });
  });
});
