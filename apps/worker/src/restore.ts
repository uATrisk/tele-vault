// TeleVault Disaster Recovery: Restore D1 from Telegram Pinned Snapshot (v1 and v2)

import { bytesToHex, unpackSnapshotPart, VaultHeader } from "@televault/crypto";

export interface RestoreResult {
  ok: boolean;
  version: number;
  vaultHeader: VaultHeader;
  itemsRestored: number;
  chunksRestored: number;
  requiresRepair?: boolean;
  snapshotMsgId?: number;
}

async function batchExecute(
  d1Db: D1Database,
  statements: D1PreparedStatement[],
  chunkSize = 100,
): Promise<void> {
  for (let i = 0; i < statements.length; i += chunkSize) {
    await d1Db.batch(statements.slice(i, i + chunkSize));
  }
}

function decodeManifestBlob(blob: Uint8Array): string {
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(blob);
    // Binary encrypted blobs (e.g. legacy v1 raw AES-GCM bytes) contain control bytes
    // and would be corrupted if treated as UTF-8 text; encode those safely as hex.
    if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(text)) {
      return bytesToHex(blob);
    }
    return text;
  } catch {
    return bytesToHex(blob);
  }
}

async function wipeTablesForForceRestore(d1Db: D1Database): Promise<void> {
  await d1Db.batch([
    d1Db.prepare("DELETE FROM pending_chunks"),
    d1Db.prepare("DELETE FROM chunks"),
    d1Db.prepare("DELETE FROM thumbs"),
    d1Db.prepare("DELETE FROM items"),
    d1Db.prepare("DELETE FROM tombstones"),
  ]);
}

function buildMetaStatements(
  d1Db: D1Database,
  maxSeq: number,
  createdAtIso: string,
  pinnedMsgId?: number,
): D1PreparedStatement[] {
  const stmts: D1PreparedStatement[] = [
    d1Db
      .prepare(
        "INSERT OR REPLACE INTO meta (key, value) VALUES ('seq_counter', ?)",
      )
      .bind(maxSeq.toString()),
    d1Db
      .prepare(
        "INSERT OR REPLACE INTO meta (key, value) VALUES ('last_snapshot_seq', ?)",
      )
      .bind(maxSeq.toString()),
    d1Db
      .prepare(
        "INSERT OR REPLACE INTO meta (key, value) VALUES ('last_snapshot_at', ?)",
      )
      .bind(createdAtIso),
    d1Db.prepare("DELETE FROM meta WHERE key = 'last_snapshot_error'"),
    d1Db.prepare("DELETE FROM meta WHERE key = 'snapshot_dirty'"),
    d1Db.prepare("DELETE FROM meta WHERE key = 'last_snapshot_part_msg_id'"),
  ];
  if (typeof pinnedMsgId === "number" && Number.isInteger(pinnedMsgId) && pinnedMsgId > 0) {
    stmts.push(
      d1Db
        .prepare(
          "INSERT OR REPLACE INTO meta (key, value) VALUES ('last_snapshot_msg_id', ?)",
        )
        .bind(pinnedMsgId.toString()),
    );
  }
  return stmts;
}

export async function restoreFromTelegram(
  botToken: string,
  chatId: string,
  d1Db: D1Database,
  telegramApiBase = "https://api.telegram.org",
  options?: { force?: boolean },
): Promise<RestoreResult> {
  const baseUrl = telegramApiBase.replace(/\/+$/, "");

  // 1. getChat to find pinned_message
  const chatRes = await fetch(
    `${baseUrl}/bot${botToken}/getChat?chat_id=${encodeURIComponent(chatId)}`,
  );
  const chatData = (await chatRes.json().catch(() => null)) as any;

  if (!chatRes.ok || !chatData?.ok || !chatData.result?.pinned_message) {
    throw new Error(
      "No pinned message found in channel or failed to access channel",
    );
  }

  const pinnedMsg = chatData.result.pinned_message;
  if (!pinnedMsg.document?.file_id) {
    throw new Error("Pinned message does not contain a document");
  }

  // 2. Download pinned snapshot document as raw bytes (supports JSON head or direct TV1SNAP\0 binary)
  const headFileRes = await fetch(
    `${baseUrl}/bot${botToken}/getFile?file_id=${encodeURIComponent(pinnedMsg.document.file_id)}`,
  );
  const headFileData = (await headFileRes.json().catch(() => null)) as any;
  if (!headFileRes.ok || !headFileData?.ok || !headFileData.result?.file_path) {
    throw new Error("Failed to resolve snapshot head file path");
  }

  const headDownloadRes = await fetch(
    `${baseUrl}/file/bot${botToken}/${String(headFileData.result.file_path).replace(/^\/+/, "")}`,
  );
  if (!headDownloadRes.ok) {
    throw new Error(
      `Failed to download snapshot document (HTTP ${headDownloadRes.status})`,
    );
  }

  const headBytes = new Uint8Array(await headDownloadRes.arrayBuffer());
  const isBinaryV1 =
    headBytes.length >= 8 &&
    new TextDecoder().decode(headBytes.subarray(0, 8)) === "TV1SNAP\0";

  let headDoc: any = null;
  if (!isBinaryV1) {
    try {
      headDoc = JSON.parse(new TextDecoder().decode(headBytes));
    } catch {
      throw new Error("Pinned snapshot document is neither valid JSON nor TV1SNAP binary");
    }
  }

  // ─────────────────────────────────────────────────────────────
  // A. Snapshot Version 2 Container (Contains Items + Chunks + Tombstones)
  // ─────────────────────────────────────────────────────────────
  if (headDoc?.version === 2) {
    const vaultHeader: VaultHeader = headDoc.vaultHeader;
    if (!vaultHeader || typeof vaultHeader.rev !== "number") {
      throw new Error("Version 2 snapshot container missing vaultHeader");
    }

    if (options?.force) {
      await wipeTablesForForceRestore(d1Db);
    }

    // Insert vault header
    await d1Db
      .prepare(
        "INSERT OR REPLACE INTO vault (id, header, rev, created_at) VALUES (1, ?, ?, ?)",
      )
      .bind(JSON.stringify(vaultHeader), vaultHeader.rev, vaultHeader.createdAt)
      .run();

    // Insert items (chunked to respect D1 batch limits)
    const itemStatements: D1PreparedStatement[] = [];
    for (const item of headDoc.items || []) {
      itemStatements.push(
        d1Db
          .prepare(
            "INSERT OR REPLACE INTO items (id, seq, rev, manifest, size_bytes, chunk_count, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
          )
          .bind(
            item.id,
            item.seq,
            item.rev,
            item.manifest,
            item.size_bytes ?? 0,
            item.chunk_count ?? 1,
            item.created_at ?? Date.now(),
          ),
      );
    }
    if (itemStatements.length > 0) {
      await batchExecute(d1Db, itemStatements);
    }

    // Insert chunks (chunked to respect D1 batch limits)
    const chunkStatements: D1PreparedStatement[] = [];
    for (const chunk of headDoc.chunks || []) {
      const itemId = chunk.item_id || chunk.file_id;
      const idx = chunk.chunk_index ?? chunk.idx ?? 0;
      const messageId = chunk.message_id;
      const fileId = chunk.telegram_file_id || chunk.file_id;
      const size = chunk.size_bytes ?? chunk.size ?? 0;

      chunkStatements.push(
        d1Db
          .prepare(
            "INSERT OR REPLACE INTO chunks (item_id, idx, message_id, file_id, size) VALUES (?, ?, ?, ?, ?)",
          )
          .bind(itemId, idx, messageId, fileId, size),
      );
    }
    if (chunkStatements.length > 0) {
      await batchExecute(d1Db, chunkStatements);
    }

    // Insert tombstones (chunked to respect D1 batch limits)
    const tombStatements: D1PreparedStatement[] = [];
    for (const tomb of headDoc.tombstones || []) {
      tombStatements.push(
        d1Db
          .prepare("INSERT OR REPLACE INTO tombstones (seq, id) VALUES (?, ?)")
          .bind(tomb.seq, tomb.id),
      );
    }
    if (tombStatements.length > 0) {
      await batchExecute(d1Db, tombStatements);
    }

    // Update seq counter and snapshot metadata
    const maxSeq = headDoc.seq || 0;
    await batchExecute(
      d1Db,
      buildMetaStatements(
        d1Db,
        maxSeq,
        headDoc.created_at || new Date().toISOString(),
        pinnedMsg.message_id,
      ),
    );

    return {
      ok: true,
      version: 2,
      vaultHeader,
      itemsRestored: (headDoc.items || []).length,
      chunksRestored: (headDoc.chunks || []).length,
      requiresRepair: false,
      snapshotMsgId: pinnedMsg.message_id,
    };
  }

  // ─────────────────────────────────────────────────────────────
  // B. Snapshot Version 1 Fallback (Parts-based or direct TV1SNAP\0 binary)
  // ─────────────────────────────────────────────────────────────
  let restoredVaultHeader: VaultHeader | null = null;
  let totalRestored = 0;
  let maxSeq = headDoc?.seq || 0;
  const unpackedParts: Array<{ vaultHeader: VaultHeader; items: any[] }> = [];

  if (isBinaryV1) {
    const { vaultHeader, items } = unpackSnapshotPart(headBytes);
    restoredVaultHeader = vaultHeader;
    unpackedParts.push({ vaultHeader, items });
  } else {
    if (!headDoc?.parts || headDoc.parts.length === 0) {
      throw new Error("Snapshot head document has no parts");
    }

    for (const part of headDoc.parts) {
      const partFileRes = await fetch(
        `${baseUrl}/bot${botToken}/getFile?file_id=${encodeURIComponent(part.fileId)}`,
      );
      const partFileData = (await partFileRes.json().catch(() => null)) as any;
      if (!partFileRes.ok || !partFileData?.ok || !partFileData.result?.file_path) {
        throw new Error(`Failed to resolve snapshot part file path (${part.fileId})`);
      }
      const partDownloadRes = await fetch(
        `${baseUrl}/file/bot${botToken}/${String(partFileData.result.file_path).replace(/^\/+/, "")}`,
      );
      if (!partDownloadRes.ok) {
        throw new Error(
          `Failed to download snapshot part (${part.fileId}): HTTP ${partDownloadRes.status}`,
        );
      }
      const partBytes = new Uint8Array(await partDownloadRes.arrayBuffer());

      const { vaultHeader, items } = unpackSnapshotPart(partBytes);
      restoredVaultHeader = vaultHeader;
      unpackedParts.push({ vaultHeader, items });
    }
  }

  if (options?.force && restoredVaultHeader) {
    await wipeTablesForForceRestore(d1Db);
  }

  for (const { vaultHeader, items } of unpackedParts) {
    await d1Db
      .prepare(
        "INSERT OR REPLACE INTO vault (id, header, rev, created_at) VALUES (1, ?, ?, ?)",
      )
      .bind(JSON.stringify(vaultHeader), vaultHeader.rev, vaultHeader.createdAt)
      .run();

    const statements: D1PreparedStatement[] = [];
    for (const item of items) {
      if (item.seq > maxSeq) maxSeq = item.seq;
      const manifestStr = decodeManifestBlob(item.manifestBlob);
      statements.push(
        d1Db
          .prepare(
            "INSERT OR REPLACE INTO items (id, seq, rev, manifest, size_bytes, chunk_count, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
          )
          .bind(item.id, item.seq, item.rev, manifestStr, 0, 1, Date.now()),
      );
    }

    if (statements.length > 0) {
      await batchExecute(d1Db, statements);
      totalRestored += items.length;
    }
  }

  await batchExecute(
    d1Db,
    buildMetaStatements(
      d1Db,
      maxSeq,
      headDoc?.created_at || new Date().toISOString(),
      pinnedMsg.message_id,
    ),
  );

  return {
    ok: true,
    version: 1,
    vaultHeader: restoredVaultHeader!,
    itemsRestored: totalRestored,
    chunksRestored: 0,
    requiresRepair: true,
    snapshotMsgId: pinnedMsg.message_id,
  };
}
