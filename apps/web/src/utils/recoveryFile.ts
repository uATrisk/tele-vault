// Local Recovery File (.tvbackup) Generator & Downloader (Section 7.2)

import {
  VaultHeader,
  ItemManifest,
  packSnapshotPart,
  SnapshotItemRecord,
  encryptManifest,
  deriveSubkey,
  hexToBytes,
} from "@televault/crypto";
import { api } from "../api";

const RECOVERY_DOWNLOAD_KEY = "televault_recovery_file_download_at";

export class RecoveryFileManager {
  public getLastDownloadTime(): number | null {
    try {
      const val = localStorage.getItem(RECOVERY_DOWNLOAD_KEY);
      return val ? parseInt(val, 10) : null;
    } catch {
      return null;
    }
  }

  public recordDownloadTime() {
    try {
      localStorage.setItem(RECOVERY_DOWNLOAD_KEY, String(Date.now()));
    } catch {}
  }

  /**
   * Generates and downloads a .tvbackup container file directly in the browser
   */
  public async downloadRecoveryFile(
    vaultHeader: VaultHeader,
    masterKey: CryptoKey,
    items: ItemManifest[],
  ): Promise<void> {
    const manifestKey = await deriveSubkey(masterKey, "manifest");

    // Pack items into encrypted snapshot records
    const itemRecords: SnapshotItemRecord[] = [];
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      const encryptedManifest = await encryptManifest(
        manifestKey,
        hexToBytes(item.id),
        1,
        item,
      );

      itemRecords.push({
        id: item.id,
        seq: i + 1,
        rev: 1,
        manifestBlob: encryptedManifest,
      });
    }

    const backupBytes = packSnapshotPart(vaultHeader, itemRecords);
    const blob = new Blob([backupBytes as unknown as BlobPart], {
      type: "application/octet-stream",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `televault-backup-${new Date().toISOString().slice(0, 10)}.tvbackup`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);

    this.recordDownloadTime();
  }
}

export const recoveryFileManager = new RecoveryFileManager();
