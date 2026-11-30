// Automated Recovery Drills (Section 7.4 - Invariant I6)
// Tests:
// (a) Restore from pinned snapshot in channel
// (b) npm run recover from channel directly
// (c) npm run recover from .tvbackup file
// (d) Standalone reference decryptor (<200 lines)
// (e) Telegram Desktop export mode (result.json + files folder)
// All must reproduce byte-identical files for folders, small files, and multi-chunk video.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import * as nodeCrypto from "node:crypto";
import { MockTelegramServer } from "../tools/mock-telegram/src/index";
import {
  createVault,
  deriveSubkey,
  encryptManifest,
  encryptChunk,
  packSnapshotPart,
  hexToBytes,
  bytesToHex,
  ItemManifest,
  calculateChunkCount,
  CHUNK_PLAIN,
} from "@televault/crypto";
import { runRecovery } from "../tools/recover/src/index";
import {
  referenceDecrypt,
  decryptItemChunk,
} from "../tools/recover/reference-decryptor.mjs";

describe("Section 7.4: Automated Recovery Drills", () => {
  let mockTg: MockTelegramServer;
  let mockPort: number;
  let tmpDir: string;
  const PASSPHRASE = "battery staple horse correct purple sunset";
  const CHAT_ID = "-1001234567890";
  const BOT_TOKEN = "test_bot_token_recovery_drill";

  // Test data library
  const filesToRestore: Array<{
    name: string;
    folderPath: string; // e.g. "vacations/summer"
    content: Buffer;
    modifiedAt: string;
  }> = [];

  let testHeader: any;
  let testMasterKey: CryptoKey;
  let backupFilePath: string;
  let exportDirPath: string;

  beforeAll(async () => {
    // 1. Start Mock Telegram server
    mockTg = new MockTelegramServer();
    mockPort = await mockTg.start(0);

    tmpDir = fs.mkdtempSync(
      path.join(os.tmpdir(), "televault-recovery-drills-"),
    );

    // 2. Prepare test dataset:
    // (a) Several small files
    filesToRestore.push({
      name: "passport.pdf",
      folderPath: "documents",
      content: Buffer.from(
        "%PDF-1.4 ... Fake Passport Test Bytes ... 123456789",
      ),
      modifiedAt: "2026-05-10T10:00:00.000Z",
    });
    filesToRestore.push({
      name: "beach.jpg",
      folderPath: "vacations/summer",
      content: Buffer.from("JPEG_IMAGE_TEST_PAYLOAD_" + "A".repeat(10000)),
      modifiedAt: "2026-06-15T14:30:00.000Z",
    });
    filesToRestore.push({
      name: "notes.txt",
      folderPath: "", // root
      content: Buffer.from("Secret recovery checklist notes"),
      modifiedAt: "2026-07-20T08:00:00.000Z",
    });
    // (b) Zero-byte file
    filesToRestore.push({
      name: "empty.dat",
      folderPath: "documents",
      content: Buffer.alloc(0),
      modifiedAt: "2026-08-01T00:00:00.000Z",
    });
    // (c) Multi-chunk video (18 MiB = 2 chunks)
    const multiChunkSize = 18 * 1024 * 1024; // 18 MiB
    const videoBuffer = Buffer.alloc(multiChunkSize);
    for (let i = 0; i < multiChunkSize; i += 4096) {
      videoBuffer.writeUInt32BE(i, i);
    }
    filesToRestore.push({
      name: "family-video.mp4",
      folderPath: "vacations/summer",
      content: videoBuffer,
      modifiedAt: "2026-09-01T18:00:00.000Z",
    });

    // 3. Create encrypted vault and upload chunks to Mock Telegram
    const { header, masterKey } = await createVault(PASSPHRASE);
    testHeader = header;
    testMasterKey = masterKey;

    const manifestKey = await deriveSubkey(masterKey, "manifest");
    const snapshotItemRecords: any[] = [];
    const exportMessages: any[] = [];
    exportDirPath = path.join(tmpDir, "telegram-desktop-export");
    const exportFilesDir = path.join(exportDirPath, "files");
    fs.mkdirSync(exportFilesDir, { recursive: true });

    let messageIdCounter = 100;
    let folderIdCounter = 1;

    // Create folder manifests with valid 16-byte hex IDs
    const folderMap = new Map<string, string>(); // path -> id
    const docFolderId = nodeCrypto.randomBytes(16).toString("hex");
    const vacFolderId = nodeCrypto.randomBytes(16).toString("hex");
    const summerFolderId = nodeCrypto.randomBytes(16).toString("hex");

    folderMap.set("documents", docFolderId);
    folderMap.set("vacations", vacFolderId);
    folderMap.set("vacations/summer", summerFolderId);

    const folderManifests: ItemManifest[] = [
      {
        v: 2,
        id: docFolderId,
        kind: "folder",
        parentId: null,
        name: "documents",
        mime: "",
        size: 0,
        sha256: "",
        chunkSize: CHUNK_PLAIN,
        chunks: [],
        takenAt: null,
        uploadedAt: new Date().toISOString(),
        width: null,
        height: null,
        durationMs: null,
        trashed: false,
        albumIds: [],
      },
      {
        v: 2,
        id: vacFolderId,
        kind: "folder",
        parentId: null,
        name: "vacations",
        mime: "",
        size: 0,
        sha256: "",
        chunkSize: CHUNK_PLAIN,
        chunks: [],
        takenAt: null,
        uploadedAt: new Date().toISOString(),
        width: null,
        height: null,
        durationMs: null,
        trashed: false,
        albumIds: [],
      },
      {
        v: 2,
        id: summerFolderId,
        kind: "folder",
        parentId: vacFolderId,
        name: "summer",
        mime: "",
        size: 0,
        sha256: "",
        chunkSize: CHUNK_PLAIN,
        chunks: [],
        takenAt: null,
        uploadedAt: new Date().toISOString(),
        width: null,
        height: null,
        durationMs: null,
        trashed: false,
        albumIds: [],
      },
    ];

    for (let i = 0; i < folderManifests.length; i++) {
      const f = folderManifests[i];
      const enc = await encryptManifest(manifestKey, hexToBytes(f.id), 1, f);
      snapshotItemRecords.push({
        id: f.id,
        seq: i + 1,
        rev: 1,
        manifestBlob: enc,
      });
    }

    // Encrypt and upload files
    let seq = folderManifests.length + 1;
    for (const file of filesToRestore) {
      const fileId = nodeCrypto.randomBytes(16).toString("hex");
      const fileKey = await deriveSubkey(masterKey, `file/${fileId}`);
      const sha256 = nodeCrypto
        .createHash("sha256")
        .update(file.content)
        .digest("hex");
      const totalChunks =
        file.content.length === 0
          ? 0
          : calculateChunkCount(file.content.length, CHUNK_PLAIN);
      const chunkInfos: any[] = [];

      for (let c = 0; c < totalChunks; c++) {
        const start = c * CHUNK_PLAIN;
        const end = Math.min(start + CHUNK_PLAIN, file.content.length);
        const slice = file.content.subarray(start, end);

        const encChunk = await encryptChunk(
          fileKey,
          hexToBytes(fileId),
          c,
          totalChunks,
          new Uint8Array(slice),
        );

        const msgId = messageIdCounter++;
        const fileUniqueId = `file_${msgId}`;

        // Store in Mock Telegram
        mockTg.files.set(fileUniqueId, {
          file_id: fileUniqueId,
          file_path: `documents/${fileUniqueId}.bin`,
          file_size: encChunk.length,
          data: Buffer.from(encChunk),
        });

        // Store in Telegram Desktop Export folder
        const exportRelPath = `files/${fileUniqueId}.bin`;
        fs.writeFileSync(path.join(exportDirPath, exportRelPath), encChunk);
        exportMessages.push({
          id: msgId,
          type: "message",
          date: "2026-10-10T12:00:00",
          file: exportRelPath,
          mime_type: "application/octet-stream",
        });

        chunkInfos.push({
          messageId: msgId,
          fileId: fileUniqueId,
          size: encChunk.length,
        });
      }

      const parentId = file.folderPath
        ? folderMap.get(file.folderPath) || null
        : null;
      const manifest: ItemManifest = {
        v: 2,
        id: fileId,
        kind: "file",
        parentId,
        name: file.name,
        mime: "application/octet-stream",
        size: file.content.length,
        sha256,
        chunkSize: CHUNK_PLAIN,
        chunks: chunkInfos,
        takenAt: null,
        uploadedAt: new Date().toISOString(),
        modifiedAt: file.modifiedAt,
        width: null,
        height: null,
        durationMs: null,
        trashed: false,
        albumIds: [],
      };

      const encManifest = await encryptManifest(
        manifestKey,
        hexToBytes(fileId),
        1,
        manifest,
      );
      snapshotItemRecords.push({
        id: fileId,
        seq: seq++,
        rev: 1,
        manifestBlob: encManifest,
      });
    }

    // 4. Pack snapshot container and pin in mock Telegram & write .tvbackup
    const snapshotBytes = packSnapshotPart(header, snapshotItemRecords);
    backupFilePath = path.join(tmpDir, "vault.tvbackup");
    fs.writeFileSync(backupFilePath, snapshotBytes);

    // Save snapshot container in mock Telegram
    const snapMsgId = messageIdCounter++;
    const snapFileId = "pinned_snapshot_container";
    mockTg.files.set(snapFileId, {
      file_id: snapFileId,
      file_path: `documents/${snapFileId}.bin`,
      file_size: snapshotBytes.length,
      data: Buffer.from(snapshotBytes),
    });

    // Pin snapshot in mock Telegram chat
    const chat = mockTg.chats.get(parseInt(CHAT_ID, 10))!;
    chat.pinned_message = {
      message_id: snapMsgId,
      document: {
        file_id: snapFileId,
        file_name: "snapshot.bin",
      },
    };

    // Save snapshot container in Telegram Desktop Export folder
    const exportSnapPath = `files/${snapFileId}.bin`;
    fs.writeFileSync(path.join(exportDirPath, exportSnapPath), snapshotBytes);
    exportMessages.push({
      id: snapMsgId,
      type: "message",
      date: "2026-10-10T12:00:00",
      file: exportSnapPath,
      mime_type: "application/octet-stream",
    });

    // Write result.json for Telegram Desktop Export
    fs.writeFileSync(
      path.join(exportDirPath, "result.json"),
      JSON.stringify({
        name: "TeleVault Private Channel",
        type: "private_channel",
        id: parseInt(CHAT_ID, 10),
        messages: exportMessages,
      }),
    );
  });

  afterAll(async () => {
    await mockTg?.stop();
    if (tmpDir && fs.existsSync(tmpDir)) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  function verifyRestoredFiles(restoredBaseDir: string) {
    for (const f of filesToRestore) {
      const restoredPath = f.folderPath
        ? path.join(restoredBaseDir, f.folderPath, f.name)
        : path.join(restoredBaseDir, f.name);

      expect(
        fs.existsSync(restoredPath),
        `File ${f.name} must exist at ${restoredPath}`,
      ).toBe(true);
      const restoredBytes = fs.readFileSync(restoredPath);

      // Invariant I4: Stored bytes are IDENTICAL to source bytes
      expect(restoredBytes.length).toBe(f.content.length);
      expect(
        nodeCrypto.createHash("sha256").update(restoredBytes).digest("hex"),
      ).toBe(nodeCrypto.createHash("sha256").update(f.content).digest("hex"));

      // Verify modified date was restored
      if (f.modifiedAt) {
        const stats = fs.statSync(restoredPath);
        const expectedTime = new Date(f.modifiedAt).getTime();
        expect(Math.abs(stats.mtime.getTime() - expectedTime)).toBeLessThan(
          2000,
        );
      }
    }
  }

  it("Drill (b): npm run recover from mock channel directly", async () => {
    const outDir = path.join(tmpDir, "recovered-b-channel");
    const res = await runRecovery({
      botToken: BOT_TOKEN,
      chatId: CHAT_ID,
      passphrase: PASSPHRASE,
      outputDir: outDir,
      apiBase: `http://127.0.0.1:${mockPort}`,
    });

    expect(res.restoredCount).toBe(filesToRestore.length);
    expect(res.failedCount).toBe(0);
    verifyRestoredFiles(outDir);
  });

  it("Drill (c): npm run recover from .tvbackup local recovery file", async () => {
    const outDir = path.join(tmpDir, "recovered-c-tvbackup");
    const res = await runRecovery({
      backupFile: backupFilePath,
      passphrase: PASSPHRASE,
      outputDir: outDir,
      apiBase: `http://127.0.0.1:${mockPort}`,
      botToken: BOT_TOKEN,
      chatId: CHAT_ID,
    });

    expect(res.restoredCount).toBe(filesToRestore.length);
    expect(res.failedCount).toBe(0);
    verifyRestoredFiles(outDir);
  });

  it("Drill (d): Reference decryptor (<200 lines) decrypts .tvbackup manifests and chunks", async () => {
    const outDir = path.join(tmpDir, "recovered-d-reference");
    const ref = referenceDecrypt(backupFilePath, PASSPHRASE, outDir);

    expect(ref.manifests.length).toBe(filesToRestore.length + 3); // 5 files + 3 folders

    // Verify reference decryptor decrypts a chunk byte-for-byte using decryptItemChunk
    const videoManifest = ref.manifests.find(
      (m: any) => m.name === "family-video.mp4",
    );
    expect(videoManifest).toBeDefined();
    expect(videoManifest.chunks.length).toBe(2);

    const chunk0Info = videoManifest.chunks[0];
    const chunk0Stored = mockTg.files.get(chunk0Info.fileId)!;
    const fileKey = nodeCrypto.hkdfSync(
      "sha256",
      ref.masterKey,
      Buffer.from("tv1", "utf8"),
      Buffer.from(`file/${videoManifest.id}`, "utf8"),
      32,
    );

    const plainChunk0 = decryptItemChunk(
      fileKey,
      videoManifest.id,
      0,
      2,
      chunk0Stored.data,
    );

    const originalVideo = filesToRestore.find(
      (f) => f.name === "family-video.mp4",
    )!;
    expect(plainChunk0.length).toBe(CHUNK_PLAIN);
    expect(
      Buffer.compare(
        plainChunk0,
        originalVideo.content.subarray(0, CHUNK_PLAIN),
      ),
    ).toBe(0);
  });

  it("Drill (e): Telegram Desktop export mode (result.json + files folder)", async () => {
    const outDir = path.join(tmpDir, "recovered-e-export");
    const res = await runRecovery({
      exportDir: exportDirPath,
      passphrase: PASSPHRASE,
      outputDir: outDir,
    });

    expect(res.restoredCount).toBe(filesToRestore.length);
    expect(res.failedCount).toBe(0);
    verifyRestoredFiles(outDir);
  });

  it("Drill (f): Multi-part v1 JSON snapshot head, hex-manifest referenceDecrypt, and partial file cleanup on chunk error", async () => {
    const mKey = await deriveSubkey(testMasterKey, "manifest");
    const idBytes = nodeCrypto.randomBytes(16);
    const idHex = idBytes.toString("hex");
    const content = Buffer.from("hex-manifest recovery check");
    const sha256 = nodeCrypto.createHash("sha256").update(content).digest("hex");
    const fileKey = await deriveSubkey(testMasterKey, `file/${idHex}`);
    const encChunk = await encryptChunk(fileKey, idBytes, 0, 1, content);
    const hexChunkFid = "drill_f_hex_chunk_0";
    mockTg.files.set(hexChunkFid, {
      file_id: hexChunkFid,
      file_path: `documents/${hexChunkFid}.bin`,
      file_size: encChunk.length,
      data: Buffer.from(encChunk),
    });

    const hexManifest: ItemManifest = {
      v: 2,
      id: idHex,
      kind: "file",
      parentId: null,
      name: "hex_item.txt",
      mime: "text/plain",
      size: content.length,
      sha256,
      chunkSize: CHUNK_PLAIN,
      chunks: [{ messageId: 8001, fileId: hexChunkFid, size: content.length }],
      takenAt: null,
      uploadedAt: new Date().toISOString(),
      width: null,
      height: null,
      durationMs: null,
      trashed: false,
      albumIds: [],
    };
    const encManifest = await encryptManifest(mKey, idBytes, 1, hexManifest);
    const hexManifestBlob = new TextEncoder().encode(bytesToHex(encManifest));

    // 1. Verify hex-encoded manifestBlob works in reference-decryptor (<200 lines)
    const hexBackupPath = path.join(tmpDir, "hex_manifest.tvbackup");
    fs.writeFileSync(
      hexBackupPath,
      packSnapshotPart(testHeader, [{ id: idHex, seq: 1, rev: 1, manifestBlob: hexManifestBlob }]),
    );
    const refOut = path.join(tmpDir, "recovered-ref-hex");
    const refRes = referenceDecrypt(hexBackupPath, PASSPHRASE, refOut);
    expect(refRes.manifests).toHaveLength(1);
    expect(refRes.manifests[0].name).toBe("hex_item.txt");

    // 2. Verify multi-part JSON snapshot head (2 parts) via pinned Telegram message
    const part2IdBytes = nodeCrypto.randomBytes(16);
    const part2Id = part2IdBytes.toString("hex");
    const part2Content = Buffer.from("second part payload bytes");
    const part2FileKey = await deriveSubkey(testMasterKey, `file/${part2Id}`);
    const part2EncChunk = await encryptChunk(part2FileKey, part2IdBytes, 0, 1, part2Content);
    const part2Fid = "drill_f_part2_chunk_0";
    mockTg.files.set(part2Fid, {
      file_id: part2Fid,
      file_path: `documents/${part2Fid}.bin`,
      file_size: part2EncChunk.length,
      data: Buffer.from(part2EncChunk),
    });

    const part2Manifest: ItemManifest = {
      v: 2,
      id: part2Id,
      kind: "file",
      parentId: null,
      name: "part2_file.txt",
      mime: "text/plain",
      size: part2Content.length,
      sha256: nodeCrypto.createHash("sha256").update(part2Content).digest("hex"),
      chunkSize: CHUNK_PLAIN,
      chunks: [{ messageId: 8002, fileId: part2Fid, size: part2Content.length }],
      takenAt: null,
      uploadedAt: new Date().toISOString(),
      width: null,
      height: null,
      durationMs: null,
      trashed: false,
      albumIds: [],
    };
    const part2EncManifest = await encryptManifest(mKey, part2IdBytes, 1, part2Manifest);

    const p1Bytes = packSnapshotPart(testHeader, [{ id: idHex, seq: 1, rev: 1, manifestBlob: hexManifestBlob }]);
    const p2Bytes = packSnapshotPart(testHeader, [{ id: part2Id, seq: 2, rev: 1, manifestBlob: part2EncManifest }]);
    const p1Fid = "drill_f_snap_part_0";
    const p2Fid = "drill_f_snap_part_1";
    mockTg.files.set(p1Fid, {
      file_id: p1Fid,
      file_path: `documents/${p1Fid}.bin`,
      file_size: p1Bytes.length,
      data: Buffer.from(p1Bytes),
    });
    mockTg.files.set(p2Fid, {
      file_id: p2Fid,
      file_path: `documents/${p2Fid}.bin`,
      file_size: p2Bytes.length,
      data: Buffer.from(p2Bytes),
    });

    const headJson = {
      version: 1,
      vaultHeader: testHeader,
      parts: [
        { fileId: p1Fid, size: p1Bytes.length },
        { fileId: p2Fid, size: p2Bytes.length },
      ],
    };
    const headBuf = Buffer.from(JSON.stringify(headJson));
    const headFid = "drill_f_snap_head";
    mockTg.files.set(headFid, {
      file_id: headFid,
      file_path: `documents/${headFid}.json`,
      file_size: headBuf.length,
      data: headBuf,
    });
    const chat = mockTg.chats.get(parseInt(CHAT_ID, 10))!;
    chat.pinned_message = {
      message_id: 8010,
      document: { file_id: headFid, file_name: "snapshot_head.json" },
    };

    const multiOut = path.join(tmpDir, "recovered-multipart");
    const multiRes = await runRecovery({
      botToken: BOT_TOKEN,
      chatId: CHAT_ID,
      passphrase: PASSPHRASE,
      outputDir: multiOut,
      apiBase: `http://127.0.0.1:${mockPort}`,
    });
    expect(multiRes.restoredCount).toBe(2);
    expect(multiRes.failedCount).toBe(0);
    expect(fs.readFileSync(path.join(multiOut, "hex_item.txt")).toString()).toBe(
      "hex-manifest recovery check",
    );
    expect(fs.readFileSync(path.join(multiOut, "part2_file.txt")).toString()).toBe(
      "second part payload bytes",
    );

    // 3. Verify partial target file is unlinked if chunk 1 fails after chunk 0 was written to disk
    const failIdBytes = nodeCrypto.randomBytes(16);
    const failId = failIdBytes.toString("hex");
    const failFileKey = await deriveSubkey(testMasterKey, `file/${failId}`);
    const failChunk0Enc = await encryptChunk(
      failFileKey,
      failIdBytes,
      0,
      2,
      Buffer.from("first-chunk-written-before-failure"),
    );
    const failChunk0Fid = "drill_f_fail_chunk_0";
    mockTg.files.set(failChunk0Fid, {
      file_id: failChunk0Fid,
      file_path: `documents/${failChunk0Fid}.bin`,
      file_size: failChunk0Enc.length,
      data: Buffer.from(failChunk0Enc),
    });
    const failManifest: ItemManifest = {
      v: 2,
      id: failId,
      kind: "file",
      parentId: null,
      name: "broken_half.bin",
      mime: "application/octet-stream",
      size: 64,
      sha256: "00".repeat(32),
      chunkSize: CHUNK_PLAIN,
      chunks: [
        { messageId: 8003, fileId: failChunk0Fid, size: 34 },
        { messageId: 999999, fileId: "missing_chunk_file_id", size: 30 },
      ],
      takenAt: null,
      uploadedAt: new Date().toISOString(),
      width: null,
      height: null,
      durationMs: null,
      trashed: false,
      albumIds: [],
    };
    const failEncManifest = await encryptManifest(mKey, failIdBytes, 1, failManifest);
    const failSnap = packSnapshotPart(testHeader, [{ id: failId, seq: 3, rev: 1, manifestBlob: failEncManifest }]);
    const failSnapPath = path.join(tmpDir, "fail_partial.tvbackup");
    fs.writeFileSync(failSnapPath, failSnap);

    const failOut = path.join(tmpDir, "recovered-partial-cleanup");
    const failRes = await runRecovery({
      backupFile: failSnapPath,
      passphrase: PASSPHRASE,
      outputDir: failOut,
      botToken: BOT_TOKEN,
      chatId: CHAT_ID,
      apiBase: `http://127.0.0.1:${mockPort}`,
    });
    expect(failRes.failedCount).toBe(1);
    expect(fs.existsSync(path.join(failOut, "broken_half.bin"))).toBe(false);
  });
});
