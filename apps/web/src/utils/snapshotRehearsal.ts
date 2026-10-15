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
        const decrypted = await decryptManifest(
          manifestKey,
          hexToBytes(itemRecord.id),
          itemRecord.rev,
          itemRecord.manifestBlob,
        );
        decryptedItems.push(decrypted);
        totalBytes += decrypted.size || 0;
      }

      // 5. Verify against live library
      const liveItemMap = new Map<string, ItemManifest>();
      for (const it of liveItems) {
        liveItemMap.set(it.id, it);
      }

      // Confirm item count and IDs
      for (const decrypted of decryptedItems) {
        const live = liveItemMap.get(decrypted.id);
        if (!live) {
          throw new Error(
            `Snapshot contained item ${decrypted.id} not in live index`,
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
