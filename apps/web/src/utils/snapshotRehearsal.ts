// Snapshot Rehearsal & Integrity Verification (Section 6.4)

import {
  ItemManifest,
  deriveSubkey,
  unpackSnapshotPart,
  decryptManifest,
  hexToBytes,
} from "@televault/crypto";
import { api } from "../api";
import { budgetGuard } from "./budgetGuard";

export interface SnapshotRehearsalResult {
  passed: boolean;
  timestamp: string;
  itemCount: number;
  totalBytes: number;
  headMessageId?: number;
  error?: string;
}

const REHEARSAL_STORAGE_KEY = "televault_snapshot_rehearsal_result";

export class SnapshotRehearsalManager {
  public getLastRehearsal(): SnapshotRehearsalResult | null {
    try {
      const data = localStorage.getItem(REHEARSAL_STORAGE_KEY);
      return data ? JSON.parse(data) : null;
    } catch {
      return null;
    }
  }

  public saveRehearsal(result: SnapshotRehearsalResult) {
    try {
      localStorage.setItem(REHEARSAL_STORAGE_KEY, JSON.stringify(result));
    } catch {}
  }

  public async runRehearsal(
    masterKey: CryptoKey,
    liveItems: ItemManifest[],
  ): Promise<SnapshotRehearsalResult> {
    try {
      // 1. Create fresh snapshot on server
      const snapRes = await api.createSnapshot();
      budgetGuard.recordRequest(1);

      if (!snapRes.ok || !snapRes.partFileId) {
        throw new Error("Failed to create snapshot");
      }

      // 2. Read snapshot part back from Telegram via Worker
      const partBytes = await api.downloadChunk(snapRes.partFileId);
      budgetGuard.recordRequest(1);

      // 3. Unpack container
      const unpacked = unpackSnapshotPart(partBytes);
      const manifestKey = await deriveSubkey(masterKey, "manifest");

      // 4. Decrypt item manifests
      const decryptedItems: ItemManifest[] = [];
      let totalBytes = 0;

      for (const itemRecord of unpacked.items) {
        let manifestBytes = itemRecord.manifestBlob;
        const manifestText = new TextDecoder()
          .decode(itemRecord.manifestBlob)
          .trim();
        if (
          manifestText.length >= 56 &&
          manifestText.length % 2 === 0 &&
          /^[0-9a-fA-F]+$/.test(manifestText)
        ) {
          manifestBytes = hexToBytes(manifestText);
        }
        const decrypted = await decryptManifest(
          manifestKey,
          hexToBytes(itemRecord.id),
          itemRecord.rev,
          manifestBytes,
        );
        decryptedItems.push(decrypted);
        totalBytes += decrypted.size || 0;
      }

      // 5. Verify against live library
      const liveItemMap = new Map<string, ItemManifest>();
      for (const it of liveItems) {
        liveItemMap.set(it.id, it);
      }
      const snapshotIdSet = new Set<string>();

      // Confirm snapshot items exist in live index and no live item is missing from snapshot
      for (const decrypted of decryptedItems) {
        snapshotIdSet.add(decrypted.id);
        const live = liveItemMap.get(decrypted.id);
        if (!live) {
          throw new Error(
            `Snapshot contained item ${decrypted.id} not in live index`,
          );
        }
      }

      for (const live of liveItems) {
        if (!snapshotIdSet.has(live.id)) {
          throw new Error(
            `Live item ${live.id} (${live.name}) is missing from snapshot`,
          );
        }
      }

      const result: SnapshotRehearsalResult = {
        passed: true,
        timestamp: new Date().toISOString(),
        itemCount: decryptedItems.length,
        totalBytes,
        headMessageId: snapRes.headMessageId,
      };

      this.saveRehearsal(result);
      return result;
    } catch (err: any) {
      const result: SnapshotRehearsalResult = {
        passed: false,
        timestamp: new Date().toISOString(),
        itemCount: 0,
        totalBytes: 0,
        error: err.message || "Rehearsal failed",
      };
      this.saveRehearsal(result);
      return result;
    }
  }
}

export const snapshotRehearsalManager = new SnapshotRehearsalManager();
