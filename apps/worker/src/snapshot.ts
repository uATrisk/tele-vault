// Disaster recovery snapshot generation and scheduled cron integration

import { TelegramClient } from './telegram';
import { Env } from './types';
import { packSnapshotPart } from '@televault/crypto';

export interface SnapshotResult {
  ok: boolean;
  headMessageId?: number;
  partFileId?: string;
  error?: string;
}

/**
 * Builds and pins an encrypted snapshot of the vault to Telegram.
 * Records last_snapshot_at, last_snapshot_seq, last_snapshot_msg_id, and last_snapshot_error in D1 meta.
 */
export async function buildAndPinSnapshot(
  db: D1Database,
  env: Env
): Promise<SnapshotResult> {
  const tg = new TelegramClient(env);

  try {
    // 1. Load vault header
    const vaultRow = await db.prepare('SELECT header FROM vault WHERE id = 1').first<{
      header: string;
    }>();

    if (!vaultRow) {
      const err = 'No vault initialized';
      await db
        .prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('last_snapshot_error', ?)")
        .bind(err)
        .run();
      return { ok: false, error: err };
    }

    const vaultHeader = JSON.parse(vaultRow.header);

    // 2. Fetch all items
    const items = await db
      .prepare('SELECT id, seq, rev, manifest FROM items ORDER BY seq ASC')
      .all<{ id: string; seq: number; rev: number; manifest: string }>();

    const itemRecords = (items.results || []).map((i) => ({
      id: i.id,
      seq: i.seq,
      rev: i.rev,
      manifestBlob: new TextEncoder().encode(i.manifest)
    }));

    // 3. Pack snapshot part
    const snapshotPartBytes = packSnapshotPart(vaultHeader, itemRecords);
    const partFileName = `snapshot_part_0_${Date.now()}.bin`;
    const partUpload = await tg.sendDocument(snapshotPartBytes, partFileName);

    // 4. Head document JSON
    const seqRow = await db
      .prepare("SELECT value FROM meta WHERE key = 'seq_counter'")
      .first<{ value: string }>();
    const currentSeq = parseInt(seqRow?.value || '0', 10);

    const headDoc = {
      v: 1,
      createdAt: Date.now(),
      seq: currentSeq,
      totalItems: items.results.length,
      parts: [
        {
          fileId: partUpload.fileId,
          size: partUpload.size,
          itemCount: items.results.length
        }
      ]
    };

    const headJsonBlob = new Blob([JSON.stringify(headDoc, null, 2)], {
      type: 'application/json'
    });
    const headUpload = await tg.sendDocument(headJsonBlob, 'snapshot_head.json');

    // 5. Pin head document message
    await tg.pinChatMessage(headUpload.messageId);

    // 6. Delete previous snapshot messages if tracked
    const prevHeadMsgId = await db
      .prepare("SELECT value FROM meta WHERE key = 'last_snapshot_msg_id'")
      .first<{ value: string }>();

    if (prevHeadMsgId?.value) {
      await tg.deleteMessage(parseInt(prevHeadMsgId.value, 10)).catch(() => {});
    }

    const nowIso = new Date().toISOString();
    await db.batch([
      db
        .prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('last_snapshot_seq', ?)")
        .bind(currentSeq.toString()),
      db
        .prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('last_snapshot_msg_id', ?)")
        .bind(headUpload.messageId.toString()),
      db
        .prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('last_snapshot_at', ?)")
        .bind(nowIso),
      db.prepare("DELETE FROM meta WHERE key = 'last_snapshot_error'")
    ]);

    return {
      ok: true,
      headMessageId: headUpload.messageId,
      partFileId: partUpload.fileId
    };
  } catch (err: any) {
    const rawMsg = err?.message || 'Snapshot creation failed';
    const sanitizedError = tg.sanitize(rawMsg);
    try {
      await db
        .prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('last_snapshot_error', ?)")
        .bind(sanitizedError)
        .run();
    } catch {}
    return { ok: false, error: sanitizedError };
  }
}
