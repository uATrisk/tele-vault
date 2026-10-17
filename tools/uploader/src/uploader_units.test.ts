import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import { crawlDirectory, isJunkFile } from "./crawler";
import { StateManager } from "./state";
import { CliBudgetGuard } from "./budget";
import { deriveSubkey, createVault, encryptChunk } from "@televault/crypto";

describe("Uploader CLI Unit Tests", () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(
      path.join(os.tmpdir(), "televault-uploader-unit-"),
    );
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  describe("crawler: junk filtering & directory traversal", () => {
    it("correctly identifies junk and OS metadata files", () => {
      expect(isJunkFile(".DS_Store")).toBe(true);
      expect(isJunkFile("Thumbs.db")).toBe(true);
      expect(isJunkFile("desktop.ini")).toBe(true);
      expect(isJunkFile("._photo.jpg")).toBe(true);
      expect(isJunkFile(".Trash")).toBe(true);
      expect(isJunkFile("my_photo.jpg")).toBe(false);
      expect(isJunkFile("family_video.mp4")).toBe(false);
    });

    it("crawls directory tree while cataloging junk and valid media", async () => {
      const subDir = path.join(tempDir, "SubFolder");
      fs.mkdirSync(subDir);

      fs.writeFileSync(
        path.join(tempDir, "photo1.jpg"),
        Buffer.from("photo1-data"),
      );
      fs.writeFileSync(path.join(tempDir, ".DS_Store"), Buffer.from("junk"));
      fs.writeFileSync(
        path.join(subDir, "video1.mp4"),
        Buffer.from("video1-data"),
      );
      fs.writeFileSync(path.join(subDir, "Thumbs.db"), Buffer.from("junk2"));
      fs.writeFileSync(path.join(subDir, "._hidden.mov"), Buffer.from("junk3"));

      const { files, folders, ignored, totalSizeBytes } =
        crawlDirectory(tempDir);

      expect(files.length).toBe(2);
      expect(folders.length).toBe(1); // SubFolder
      expect(ignored.length).toBe(3); // .DS_Store, Thumbs.db, ._hidden.mov
      expect(totalSizeBytes).toBe("photo1-data".length + "video1-data".length);

      const photo = files.find((f) => f.fileName === "photo1.jpg");
      expect(photo).toBeDefined();

      const video = files.find((f) => f.fileName === "video1.mp4");
      expect(video).toBeDefined();
    });
  });

  describe("state: persistence and 0600 permissions", () => {
    it("creates state file with mode 0600 and persists job progress", () => {
      const stateFile = path.join(tempDir, ".state.json");
      const sm = new StateManager(tempDir, "free", stateFile);

      sm.setJob("photo1.jpg", {
        fileIdHex: "abc123def456",
        uploadId: "upl-1",
        size: 1000,
        mtimeMs: 123456789,
        confirmedChunks: [
          { idx: 0, messageId: 101, fileId: "fid-1", size: 1000 },
        ],
        sha256Hex: "abcd",
        totalChunks: 1,
      });

      expect(fs.existsSync(stateFile)).toBe(true);

      if (process.platform !== "win32") {
        const stat = fs.statSync(stateFile);
        const mode = stat.mode & 0o777;
        expect(mode).toBe(0o600);
      }

      // Reload state
      const sm2 = new StateManager(tempDir, "free", stateFile);
      const job = sm2.getJob("photo1.jpg");
      expect(job).toBeDefined();
      expect(job?.confirmedChunks.length).toBe(1);
      expect(job?.confirmedChunks[0].messageId).toBe(101);

      // Complete/remove job
      sm2.removeJob("photo1.jpg");
      const sm3 = new StateManager(tempDir, "free", stateFile);
      expect(sm3.getJob("photo1.jpg")).toBeUndefined();
    });
  });

  describe("budget: daily limits and auto-pause", () => {
    it("respects free vs paid plan thresholds", () => {
      const budgetFree = new CliBudgetGuard("free");
      expect(budgetFree.canProceed()).toBe(true);

      budgetFree.record(84_999, 84_999);
      expect(budgetFree.canProceed()).toBe(true);

      budgetFree.record(2, 2); // 85,001 >= 85,000 pause ratio
      expect(budgetFree.canProceed()).toBe(false);

      // Switch to paid plan
      const budgetPaid = new CliBudgetGuard("paid");
      budgetPaid.record(85_001, 85_001);
      expect(budgetPaid.canProceed()).toBe(true); // Paid limit is 1,000,000 pace
    });
  });

  describe("previews: distinct key derivation", () => {
    it("derives distinct HKDF key label for preview chunks", async () => {
      const { masterKey } = await createVault("test-passphrase");
      const fileId = "0123456789abcdef";

      const fileKey = await deriveSubkey(masterKey, `file/${fileId}`);
      const previewKey = await deriveSubkey(
        masterKey,
        `file/${fileId}/preview`,
      );

      const fileIdBytes = new Uint8Array(16).fill(1);
      const plaintext = new TextEncoder().encode(
        "identical-payload-for-testing",
      );

      const encFile = await encryptChunk(fileKey, fileIdBytes, 0, 1, plaintext);
      const encPreview = await encryptChunk(
        previewKey,
        fileIdBytes,
        0,
        1,
        plaintext,
      );

      // Ciphertexts must differ completely because keys are derived with distinct HKDF info
      expect(Buffer.from(encFile).equals(Buffer.from(encPreview))).toBe(false);
    });
  });
});
