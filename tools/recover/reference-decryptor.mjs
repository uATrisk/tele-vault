#!/usr/bin/env node
// Minimal Standalone Reference Decryptor for TeleVault (Section 7.1 - Invariant I6)
// Written strictly from docs/CRYPTO.md with ZERO external dependencies (Node.js built-ins only).
// Total lines: <200.

import fs from "node:fs";
import crypto from "node:crypto";

function hexToBytes(hex) {
  return Buffer.from(hex, "hex");
}

function u32be(n) {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n, 0);
  return b;
}

// 1. KDF: Derive Key Encryption Key (KEK) via PBKDF2-HMAC-SHA256
function deriveKek(passphrase, saltHex, iterations) {
  return crypto.pbkdf2Sync(
    passphrase.normalize("NFKC"),
    hexToBytes(saltHex),
    iterations,
    32,
    "sha256",
  );
}

// 2. AES-256-GCM Decrypt
function decryptGcm(key, iv, ciphertextWithTag, aad = Buffer.alloc(0)) {
  const tag = ciphertextWithTag.subarray(ciphertextWithTag.length - 16);
  const data = ciphertextWithTag.subarray(0, ciphertextWithTag.length - 16);
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);
  if (aad.length > 0) decipher.setAAD(aad);
  return Buffer.concat([decipher.update(data), decipher.final()]);
}

// 3. Subkey Derivation: HKDF-SHA256
function deriveSubkey(masterKey, infoString) {
  const salt = Buffer.from("tv1", "utf8");
  return crypto.hkdfSync(
    "sha256",
    masterKey,
    salt,
    Buffer.from(infoString, "utf8"),
    32,
  );
}

// 4. Unpack Snapshot Container
export function unpackSnapshot(snapshotBuf) {
  if (snapshotBuf.subarray(0, 8).toString("utf8") !== "TV1SNAP\0") {
    throw new Error("Invalid TV1SNAP magic");
  }
  let offset = 8;
  const version = snapshotBuf.readUInt32BE(offset);
  offset += 4;
  if (version !== 1) throw new Error("Unsupported version");
  const headerLen = snapshotBuf.readUInt32BE(offset);
  offset += 4;
  const headerJson = snapshotBuf
    .subarray(offset, offset + headerLen)
    .toString("utf8");
  offset += headerLen;
  const vaultHeader = JSON.parse(headerJson);
  const itemCount = snapshotBuf.readUInt32BE(offset);
  offset += 4;
  const items = [];
  for (let i = 0; i < itemCount; i++) {
    const idLen = snapshotBuf.readUInt32BE(offset);
    offset += 4;
    const id = snapshotBuf.subarray(offset, offset + idLen).toString("utf8");
    offset += idLen;
    const seq = snapshotBuf.readUInt32BE(offset);
    offset += 4;
    const rev = snapshotBuf.readUInt32BE(offset);
    offset += 4;
    const blobLen = snapshotBuf.readUInt32BE(offset);
    offset += 4;
    const manifestBlob = snapshotBuf.subarray(offset, offset + blobLen);
    offset += blobLen;
    items.push({ id, seq, rev, manifestBlob });
  }
  return { vaultHeader, items };
}

// 5. Decrypt Manifest
export function decryptItemManifest(manifestKey, itemId, rev, manifestBlob) {
  let bytes = Buffer.isBuffer(manifestBlob)
    ? manifestBlob
    : Buffer.from(manifestBlob);
  if (bytes.length >= 56 && bytes.length % 2 === 0) {
    const asText = bytes.toString("utf8").trim();
    if (/^[0-9a-fA-F]+$/.test(asText)) bytes = Buffer.from(asText, "hex");
  }
  const iv = bytes.subarray(0, 12);
  const ciphertextWithTag = bytes.subarray(12);
  const aad = Buffer.concat([
    Buffer.from("tv1/manifest", "utf8"),
    hexToBytes(itemId),
    u32be(rev),
  ]);
  const plaintext = decryptGcm(manifestKey, iv, ciphertextWithTag, aad);
  return JSON.parse(plaintext.toString("utf8"));
}

// 6. Decrypt Chunk
export function decryptItemChunk(
  fileKey,
  fileId,
  chunkIndex,
  totalChunks,
  chunkBlob,
) {
  const iv = chunkBlob.subarray(0, 12);
  const ciphertextWithTag = chunkBlob.subarray(12);
  const aad = Buffer.concat([
    Buffer.from("tv1/chunk", "utf8"),
    hexToBytes(fileId),
    u32be(chunkIndex),
    u32be(totalChunks),
  ]);
  return decryptGcm(fileKey, iv, ciphertextWithTag, aad);
}

// 7. Full Reference Decryptor CLI
export function referenceDecrypt(backupFilePath, passphrase, outputDir) {
  const buf = fs.readFileSync(backupFilePath);
  const { vaultHeader, items } = unpackSnapshot(buf);

  // Unwrap Master Key
  const kek = deriveKek(
    passphrase,
    vaultHeader.kdf.salt,
    vaultHeader.kdf.iterations,
  );
  const masterKey = decryptGcm(
    kek,
    hexToBytes(vaultHeader.iv),
    hexToBytes(vaultHeader.wrappedMK),
    Buffer.from("tv1/vault", "utf8"),
  );

  const manifestKey = deriveSubkey(masterKey, "manifest");
  fs.mkdirSync(outputDir, { recursive: true });

  const decryptedManifests = [];
  for (const it of items) {
    const manifest = decryptItemManifest(
      manifestKey,
      it.id,
      it.rev,
      it.manifestBlob,
    );
    decryptedManifests.push(manifest);
  }

  return {
    vaultHeader,
    manifests: decryptedManifests,
    masterKey,
  };
}

if (process.argv[1] && process.argv[1].endsWith("reference-decryptor.mjs")) {
  const [, , backupFile, passphrase, outDir] = process.argv;
  if (!backupFile || !passphrase) {
    console.log(
      "Usage: node reference-decryptor.mjs <backup.tvbackup> <passphrase> [outDir]",
    );
    process.exit(1);
  }
  const result = referenceDecrypt(
    backupFile,
    passphrase,
    outDir || "./recovered-ref",
  );
  console.log(
    `Successfully verified and decrypted ${result.manifests.length} manifests using reference decryptor.`,
  );
}
