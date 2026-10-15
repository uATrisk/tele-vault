// Sample Download Verification Drill (Check 5 of Ready to Wipe - Section 6.3)

import {
  ItemManifest,
  deriveSubkey,
  decryptChunk,
  hexToBytes,
  createIncrementalSha256,
} from "@televault/crypto";
import { api } from "../api";
import { budgetGuard } from "./budgetGuard";

export interface SampleDownloadResult {
  passed: boolean;
  timestamp: string;
  testedItems: Array<{
    id: string;
    name: string;
    size: number;
    passed: boolean;
  }>;
  error?: string;
}

const SAMPLE_TEST_KEY = "televault_sample_download_result";

export class SampleDownloadTestManager {
  public getLastTestResult(): SampleDownloadResult | null {
    try {
      const data = localStorage.getItem(SAMPLE_TEST_KEY);
      return data ? JSON.parse(data) : null;
    } catch {
      return null;
    }
  }

  public async runSampleTest(
    items: ItemManifest[],
    masterKey: CryptoKey,
    onProgress?: (current: number, total: number, itemName: string) => void,
  ): Promise<SampleDownloadResult> {
    const fileItems = items.filter(
      (i) => i.kind !== "folder" && i.chunks && i.chunks.length > 0,
    );
    if (fileItems.length === 0) {
      const res: SampleDownloadResult = {
        passed: true,
        timestamp: new Date().toISOString(),
        testedItems: [],
      };
      localStorage.setItem(SAMPLE_TEST_KEY, JSON.stringify(res));
      return res;
    }

    // Pick largest item
    const sortedBySize = [...fileItems].sort((a, b) => b.size - a.size);
    const largestItem = sortedBySize[0];

    // Pick 2 random items (other than largest)
    const remaining = fileItems.filter((i) => i.id !== largestItem.id);
    const picked: ItemManifest[] = [largestItem];

    if (remaining.length > 0) {
      const idx1 = Math.floor(Math.random() * remaining.length);
      picked.push(remaining[idx1]);
      const remaining2 = remaining.filter((_, i) => i !== idx1);
      if (remaining2.length > 0) {
        const idx2 = Math.floor(Math.random() * remaining2.length);
        picked.push(remaining2[idx2]);
      }
    }

    const testedItems: SampleDownloadResult["testedItems"] = [];

    for (let pIdx = 0; pIdx < picked.length; pIdx++) {
      const item = picked[pIdx];
      onProgress?.(pIdx, picked.length, item.name);

      const fileKey = await deriveSubkey(masterKey, `file/${item.id}`);
      const hasher = createIncrementalSha256();
      const totalChunks = item.chunks.length;

      for (let cIdx = 0; cIdx < totalChunks; cIdx++) {
        const c = item.chunks[cIdx];
        const ciphertext = await api.downloadChunk(c.fileId);
        budgetGuard.recordRequest(1);

        const decrypted = await decryptChunk(
          fileKey,
          hexToBytes(item.id),
          cIdx,
          totalChunks,
          ciphertext,
        );

        hasher.update(decrypted);
      }

      const downloadedSha256 = hasher.digestHex();
      const matches =
        downloadedSha256.toLowerCase() === item.sha256.toLowerCase();

      testedItems.push({
        id: item.id,
        name: item.name,
        size: item.size,
        passed: matches,
      });

      if (!matches) {
        const failedResult: SampleDownloadResult = {
          passed: false,
          timestamp: new Date().toISOString(),
          testedItems,
          error: `Sample download verification failed on ${item.name}: hash mismatch`,
        };
        localStorage.setItem(SAMPLE_TEST_KEY, JSON.stringify(failedResult));
        return failedResult;
      }
    }

    onProgress?.(picked.length, picked.length, "Complete");

    const successResult: SampleDownloadResult = {
      passed: true,
      timestamp: new Date().toISOString(),
      testedItems,
    };
    localStorage.setItem(SAMPLE_TEST_KEY, JSON.stringify(successResult));
    return successResult;
  }
}

export const sampleDownloadTestManager = new SampleDownloadTestManager();
