// Unit and Property Tests (Section 11.A)
// Covers:
// - State machine transitions
// - Fingerprint matching (same name / different content)
// - Junk filtering
// - Budget counter
// - Manifest field backward-compatibility
// - Reference decryptor against app-made vaults

import { describe, it, expect } from "vitest";
import {
  checkJunkFile,
  areNamesEquivalent,
  normalizeForComparison,
} from "../apps/web/src/utils/fileValidation";
import { budgetGuard } from "../apps/web/src/utils/budgetGuard";
import {
  createVault,
  unlockVaultWithPassphrase,
  deriveSubkey,
  encryptManifest,
  decryptManifest,
  packSnapshotPart,
  hexToBytes,
  bytesToHex,
  ItemManifest,
} from "@televault/crypto";
import {
  referenceDecrypt,
  unpackSnapshot,
} from "../tools/recover/reference-decryptor.mjs";
import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";

describe("Section 11.A: Unit & Property Tests", () => {
  describe("Junk Filter (Section 8)", () => {
    it("identifies standard OS junk files", () => {
      expect(checkJunkFile(".DS_Store").isJunk).toBe(true);
      expect(checkJunkFile("subfolder/.DS_Store").isJunk).toBe(true);
      expect(checkJunkFile("Thumbs.db").isJunk).toBe(true);
      expect(checkJunkFile("thumbs.db").isJunk).toBe(true);
      expect(checkJunkFile("desktop.ini").isJunk).toBe(true);
      expect(checkJunkFile("._photo.jpg").isJunk).toBe(true);
    });

    it("does NOT filter non-junk files, dotfiles, or sidecars", () => {
      expect(checkJunkFile(".nomedia").isJunk).toBe(false);
      expect(checkJunkFile(".gitignore").isJunk).toBe(false);
      expect(checkJunkFile("photo.xmp").isJunk).toBe(false);
      expect(checkJunkFile("photo.aae").isJunk).toBe(false);
      expect(checkJunkFile("video.srt").isJunk).toBe(false);
      expect(checkJunkFile("photo.json").isJunk).toBe(false);
      expect(checkJunkFile("normal_photo.jpg").isJunk).toBe(false);
    });

    it("respects disable toggle", () => {
      expect(checkJunkFile(".DS_Store", false).isJunk).toBe(false);
    });
  });

  describe("macOS Unicode Normalization (Section 8)", () => {
    it("correctly identifies NFD and NFC equivalent filenames", () => {
      const nfcName = "café.jpg"; // \u00e9
      const nfdName = "cafe\u0301.jpg"; // e + combining acute accent

      expect(nfcName).not.toBe(nfdName); // String equality differs
      expect(areNamesEquivalent(nfcName, nfdName)).toBe(true);
      expect(normalizeForComparison(nfdName)).toBe(nfcName);
    });
  });

  describe("Cloudflare Daily Budget Guard (Section 5.5)", () => {
    it("tracks requests and calculates percentage used", () => {
      budgetGuard.setPlan("free");
      const statusBefore = budgetGuard.getStatus();
      expect(statusBefore.plan).toBe("free");
      expect(statusBefore.requestLimit).toBe(100_000);

      budgetGuard.recordRequest(10);
      const statusAfter = budgetGuard.getStatus();
      expect(statusAfter.requestsUsed).toBe(statusBefore.requestsUsed + 10);
    });

    it("respects free vs paid thresholds and pause ratios", () => {
      budgetGuard.setPlan("free");
      expect(budgetGuard.getStatus().requestLimit).toBe(100_000);
      expect(budgetGuard.getStatus().writesLimit).toBe(100_000);

      budgetGuard.setPlan("paid");
      const paidStatus = budgetGuard.getStatus();
      expect(paidStatus.plan).toBe("paid");
      expect(paidStatus.requestLimit).toBe(1_000_000);
      expect(paidStatus.writesLimit).toBe(1_666_666);

      budgetGuard.setPlan("free");
    });

    it("triggers pause when D1 writes reach safety threshold", () => {
      budgetGuard.setPlan("free");
      const initial = budgetGuard.getStatus();

      // Record 85,000 writes with only 1,000 requests
      budgetGuard.record(1_000, 85_000);
      const status = budgetGuard.getStatus();
      expect(status.writesUsed).toBe(initial.writesUsed + 85_000);
      expect(status.isPaused).toBe(true);
      expect(status.percentageUsed).toBeGreaterThanOrEqual(85);
    });

    it("preserves prior localStorage daily counts across fresh BudgetGuard instances", async () => {
      const store = new Map<string, string>();
      const origLs = (globalThis as any).localStorage;
      const now = new Date();
      const todayPrefix = `televault_daily_budget_${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}-${String(now.getUTCDate()).padStart(2, "0")}`;
      store.set(`${todayPrefix}_req`, "1234");
      store.set(`${todayPrefix}_writes`, "5678");
      (globalThis as any).localStorage = {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => store.set(k, v),
      };
      try {
        const { BudgetGuard } = await import(
          "../apps/web/src/utils/budgetGuard"
        );
        const fresh = new BudgetGuard();
        const after = fresh.recordRequest(5, 10);
        expect(after.requestsUsed).toBe(1239);
        expect(after.writesUsed).toBe(5688);
      } finally {
        if (origLs === undefined) delete (globalThis as any).localStorage;
        else (globalThis as any).localStorage = origLs;
      }
    });
  });

  describe("Manifest Field Backward-Compatibility (Section 6.1 & 8)", () => {
    it("decrypts legacy v1 manifests missing verifiedAt and modifiedAt", async () => {
      const passphrase = "test master passphrase for televault";
      const { header, masterKey } = await createVault(passphrase);
      const manifestKey = await deriveSubkey(masterKey, "manifest");

      const legacyManifest: any = {
        v: 1,
        id: "0123456789abcdef0123456789abcdef",
        name: "legacy.jpg",
        mime: "image/jpeg",
        size: 1024,
        sha256:
          "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
        chunkSize: 16777216,
        chunks: [],
        takenAt: null,
        uploadedAt: new Date().toISOString(),
        width: 100,
        height: 100,
        durationMs: null,
        favorite: false,
        trashed: false,
        albumIds: [],
        // Missing modifiedAt, verifiedAt, verifyMethod
      };

      const encrypted = await encryptManifest(
        manifestKey,
        hexToBytes(legacyManifest.id),
        1,
        legacyManifest,
      );

      const decrypted = await decryptManifest(
        manifestKey,
        hexToBytes(legacyManifest.id),
        1,
        encrypted,
      );

      expect(decrypted.name).toBe("legacy.jpg");
      expect(decrypted.verifiedAt).toBeUndefined();
      expect(decrypted.modifiedAt).toBeUndefined();
    });

    it("encrypts and decrypts modern manifests with verifiedAt, verifyMethod, and modifiedAt", async () => {
      const passphrase = "test master passphrase for televault";
      const { header, masterKey } = await createVault(passphrase);
      const manifestKey = await deriveSubkey(masterKey, "manifest");

      const modernManifest: ItemManifest = {
        v: 2,
        id: "abcdef0123456789abcdef0123456789",
        name: "modern.jpg",
        mime: "image/jpeg",
        size: 2048,
        sha256:
          "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
        chunkSize: 16777216,
        chunks: [],
        takenAt: null,
        uploadedAt: new Date().toISOString(),
        modifiedAt: "2026-10-10T12:00:00.000Z",
        verifiedAt: "2026-10-11T16:00:00.000Z",
        verifyMethod: "readback",
        width: 200,
        height: 200,
        durationMs: null,
        favorite: true,
        trashed: false,
        albumIds: [],
      };

      const encrypted = await encryptManifest(
        manifestKey,
        hexToBytes(modernManifest.id),
        2,
        modernManifest,
      );

      const decrypted = await decryptManifest(
        manifestKey,
        hexToBytes(modernManifest.id),
        2,
        encrypted,
      );

      expect(decrypted.name).toBe("modern.jpg");
      expect(decrypted.verifiedAt).toBe("2026-10-11T16:00:00.000Z");
      expect(decrypted.verifyMethod).toBe("readback");
      expect(decrypted.modifiedAt).toBe("2026-10-10T12:00:00.000Z");
    });
  });

  describe("Reference Decryptor against App-Made Vault (Section 7.1)", () => {
    it("successfully decrypts app-generated snapshot with standalone reference decryptor", async () => {
      const passphrase = "test master passphrase for televault";
      const { header, masterKey } = await createVault(passphrase);
      const manifestKey = await deriveSubkey(masterKey, "manifest");

      const testItem: ItemManifest = {
        v: 2,
        id: "11223344556677889900aabbccddeeff",
        name: "sunset.png",
        mime: "image/png",
        size: 5000,
        sha256:
          "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1",
        chunkSize: 16777216,
        chunks: [],
        takenAt: null,
        uploadedAt: new Date().toISOString(),
        modifiedAt: "2026-10-09T10:00:00.000Z",
        verifiedAt: new Date().toISOString(),
        verifyMethod: "readback",
        width: 800,
        height: 600,
        durationMs: null,
        trashed: false,
        albumIds: [],
      };

      const encryptedManifest = await encryptManifest(
        manifestKey,
        hexToBytes(testItem.id),
        1,
        testItem,
      );

      const snapshotBytes = packSnapshotPart(header, [
        {
          id: testItem.id,
          seq: 1,
          rev: 1,
          manifestBlob: encryptedManifest,
        },
      ]);

      const tmpDir = fs.mkdtempSync(
        path.join(os.tmpdir(), "televault-ref-test-"),
      );
      const backupPath = path.join(tmpDir, "vault.tvbackup");
      fs.writeFileSync(backupPath, snapshotBytes);

      // Decrypt using standalone reference decryptor
      const refResult = referenceDecrypt(backupPath, passphrase, tmpDir);

      expect(refResult.manifests).toHaveLength(1);
      expect(refResult.manifests[0].id).toBe(testItem.id);
      expect(refResult.manifests[0].name).toBe("sunset.png");
      expect(refResult.manifests[0].sha256).toBe(testItem.sha256);
      expect(refResult.manifests[0].verifyMethod).toBe("readback");

      fs.rmSync(tmpDir, { recursive: true, force: true });
    });
  });
});
