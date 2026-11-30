// Disaster recovery snapshot generation and scheduled cron integration

import { TelegramClient } from "./telegram";
import { Env } from "./types";
import { packSnapshotPart } from "@televault/crypto";

export interface SnapshotResult {
  ok: boolean;
  headMessageId?: number;
  partFileId?: string;
  error?: string;
}

/**
 * Builds and pins an encrypted snapshot of the vault to Telegram.
 * Emits version 2 container carrying full item metadata, chunk mappings, and tombstones.
 * Records last_snapshot_at, last_snapshot_seq, last_snapshot_msg_id, and last_snapshot_error in D1 meta.
 */
export async function buildAndPinSnapshot(
  db: D1Database,
  env: Env,
): Promise<SnapshotResult> {
  const tg = new TelegramClient(env);

  try {
    // 1. Load vault header
    const vaultRow = await db
      .prepare("SELECT header FROM vault WHERE id = 1")
      .first<{
        header: string;
      }>();

    if (!vaultRow) {
      const err = "No vault initialized";
      await db
        .prepare(
          "INSERT OR REPLACE INTO meta (key, value) VALUES ('last_snapshot_error', ?)",
        )
        .bind(err)
        .run();
      return { ok: false, error: err };
    }

    const vaultHeader = JSON.parse(vaultRow.header);

    // 2. Fetch all items
    const items = await db
      .prepare(
        "SELECT id, seq, rev, manifest, size_bytes, chunk_count, created_at FROM items ORDER BY seq ASC",
      )
      .all<{
        id: string;
        seq: number;
        rev: number;
        manifest: string;
        size_bytes: number;
        chunk_count: number;
        created_at: number;
      }>();

    // 3. Fetch all chunks
    const chunks = await db
      .prepare(
        "SELECT item_id, idx, message_id, file_id, size FROM chunks ORDER BY item_id, idx ASC",
      )
      .all<{
        item_id: string;
        idx: number;
        message_id: number;
        file_id: string;
        size: number;
      }>();

    // 4. Fetch all tombstones
    const tombstones = await db
      .prepare("SELECT seq, id FROM tombstones ORDER BY seq ASC")
      .all<{ seq: number; id: string }>();

    // 5. Pack binary snapshot part for backwards compatibility
    const itemRecords = (items.results || []).map((i) => ({
      id: i.id,
      seq: i.seq,
      rev: i.rev,
      manifestBlob: new TextEncoder().encode(i.manifest),
    }));

    const snapshotPartBytes = packSnapshotPart(vaultHeader, itemRecords);
    const partFileName = `snapshot_part_0_${Date.now()}.bin`;
    const partUpload = await tg.sendDocument(snapshotPartBytes, partFileName);

    // 6. Current sequence
    const seqRow = await db
      .prepare("SELECT value FROM meta WHERE key = 'seq_counter'")
      .first<{ value: string }>();
    const currentSeq = parseInt(seqRow?.value || "0", 10);

    // 7. Version 2 snapshot container carrying items, chunks, and tombstones
    const nowIso = new Date().toISOString();
    const v2Container = {
      version: 2,
      created_at: nowIso,
      seq: currentSeq,
      vaultHeader,
      items: (items.results || []).map((i) => ({
        id: i.id,
        seq: i.seq,
        rev: i.rev,
        manifest: i.manifest,
        size_bytes: i.size_bytes ?? 0,
        chunk_count: i.chunk_count ?? 1,
        created_at: i.created_at ?? Date.now(),
      })),
      chunks: (chunks.results || []).map((c) => ({
        file_id: c.item_id,
        item_id: c.item_id,
        chunk_index: c.idx,
        message_id: c.message_id,
        size_bytes: c.size,
        telegram_file_id: c.file_id,
      })),
      tombstones: (tombstones.results || []).map((t) => ({
        seq: t.seq,
        id: t.id,
      })),
      parts: [
        {
          fileId: partUpload.fileId,
          size: partUpload.size,
          itemCount: items.results.length,
        },
      ],
    };

    const headJsonBlob = new Blob([JSON.stringify(v2Container, null, 2)], {
      type: "application/json",
    });
    const headUpload = await tg.sendDocument(
      headJsonBlob,
      "snapshot_head.json",
    );

    // 8. Pin head document message (MUST succeed before rotating old snapshot messages)
    const pinnedOk = await tg.pinChatMessage(headUpload.messageId);
    if (!pinnedOk) {
      throw new Error("pinChatMessage failed to pin new snapshot head");
    }

    // 9. Delete previous snapshot head & part messages if tracked
    const prevMetaRows = await db
      .prepare(
        "SELECT key, value FROM meta WHERE key IN ('last_snapshot_msg_id', 'last_snapshot_part_msg_id')",
      )
      .all<{ key: string; value: string }>();
    const prevMap = Object.fromEntries(
      (prevMetaRows.results || []).map((r) => [r.key, r.value]),
    );

    const prevIdsToDelete = [
      prevMap["last_snapshot_msg_id"],
      prevMap["last_snapshot_part_msg_id"],
    ]
      .map((v) => (v ? parseInt(v, 10) : NaN))
      .filter(
        (id) =>
          Number.isInteger(id) &&
          id > 0 &&
          id !== 255 &&
          id !== headUpload.messageId &&
          id !== partUpload.messageId,
      );

    for (const prevId of new Set(prevIdsToDelete)) {
      await tg.deleteMessage(prevId).catch(() => {});
    }

    await db.batch([
      db
        .prepare(
          "INSERT OR REPLACE INTO meta (key, value) VALUES ('last_snapshot_seq', ?)",
        )
        .bind(currentSeq.toString()),
      db
        .prepare(
          "INSERT OR REPLACE INTO meta (key, value) VALUES ('last_snapshot_msg_id', ?)",
        )
        .bind(headUpload.messageId.toString()),
      db
        .prepare(
          "INSERT OR REPLACE INTO meta (key, value) VALUES ('last_snapshot_part_msg_id', ?)",
        )
        .bind(partUpload.messageId.toString()),
      db
        .prepare(
          "INSERT OR REPLACE INTO meta (key, value) VALUES ('last_snapshot_part_file_id', ?)",
        )
        .bind(partUpload.fileId),
      db
        .prepare(
          "INSERT OR REPLACE INTO meta (key, value) VALUES ('last_snapshot_head_file_id', ?)",
        )
        .bind(headUpload.fileId),
      db
        .prepare(
          "INSERT OR REPLACE INTO meta (key, value) VALUES ('last_snapshot_at', ?)",
        )
        .bind(nowIso),
      db.prepare("DELETE FROM meta WHERE key = 'last_snapshot_error'"),
      db.prepare("DELETE FROM meta WHERE key = 'snapshot_dirty'"),
    ]);

    return {
      ok: true,
      headMessageId: headUpload.messageId,
      partFileId: partUpload.fileId,
    };
  } catch (err: any) {
    const rawMsg = err?.message || "Snapshot creation failed";
    const sanitizedError = tg.sanitize(rawMsg);
    try {
      await db
        .prepare(
          "INSERT OR REPLACE INTO meta (key, value) VALUES ('last_snapshot_error', ?)",
        )
        .bind(sanitizedError)
        .run();
    } catch {}
    return { ok: false, error: sanitizedError };
  }
}
