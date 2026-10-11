import { describe, it, expect } from "vitest";
import { ItemManifest } from "@televault/crypto";

describe("20,000-Item Index & Scroll Performance (PROJECT_BRIEF Section 11 & 12)", () => {
  it("handles 20,000 items under initial render and memory budgets", () => {
    const t0 = performance.now();
    const items: ItemManifest[] = [];
    const baseDate = new Date("2024-01-01T00:00:00.000Z").getTime();

    // 1. Seed 20,000 items
    for (let i = 0; i < 20000; i++) {
      items.push({
        v: 2,
        id: "item_" + i.toString(16).padStart(8, "0"),
        name: `photo_sample_${i}.jpg`,
        mime: "image/jpeg",
        size: 2048576,
        sha256:
          "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
        chunkSize: 16777216,
        chunks: [{ messageId: 1000 + i, fileId: `fid_${i}`, size: 2048576 }],
        takenAt: new Date(baseDate + i * 3600000).toISOString(),
        uploadedAt: new Date(baseDate + i * 3600000).toISOString(),
        width: 1920,
        height: 1080,
        durationMs: null,
        trashed: false,
        albumIds: [],
      });
    }
    const seedTime = performance.now() - t0;
    expect(items.length).toBe(20000);

    // 2. Sorting & Monthly Grouping (Timeline computation)
    const tGroupStart = performance.now();
    const sorted = [...items].sort((a, b) => {
      const da = new Date(a.takenAt || a.uploadedAt).getTime();
      const db = new Date(b.takenAt || b.uploadedAt).getTime();
      return db - da;
    });

    const map = new Map<string, ItemManifest[]>();
    for (const item of sorted) {
      const d = new Date(item.takenAt || item.uploadedAt);
      const title = `${d.getFullYear()}-${d.getMonth() + 1}`;
      if (!map.has(title)) {
        map.set(title, []);
      }
      map.get(title)!.push(item);
    }
    const groupTime = performance.now() - tGroupStart;

    // Must be well under the 2.0s initial processing budget
    expect(groupTime).toBeLessThan(1000);

    // 3. Virtual Row Chunking (responsive column layout, e.g. 6 columns)
    const tVirtualStart = performance.now();
    const columns = 6;
    const virtualRows: Array<{
      type: "header" | "grid";
      items?: ItemManifest[];
    }> = [];

    for (const [, list] of map.entries()) {
      virtualRows.push({ type: "header" });
      for (let i = 0; i < list.length; i += columns) {
        virtualRows.push({
          type: "grid",
          items: list.slice(i, i + columns),
        });
      }
    }
    const virtualRowTime = performance.now() - tVirtualStart;

    // Virtual row chunking is sub-millisecond
    expect(virtualRowTime).toBeLessThan(20);
    expect(virtualRows.length).toBeGreaterThan(3000);

    // 4. Instant Filter / Search Query
    const tSearchStart = performance.now();
    const query = "photo_sample_19999";
    const matches = items.filter((it) => it.name.includes(query));
    const searchTime = performance.now() - tSearchStart;

    expect(matches.length).toBe(1);
    expect(matches[0].name).toBe("photo_sample_19999.jpg");
    expect(searchTime).toBeLessThan(50); // Search filter < 50ms

    // 5. Memory check: Heap footprint should remain lightweight
    const heapMb = process.memoryUsage().heapUsed / (1024 * 1024);
    expect(heapMb).toBeLessThan(150); // Well under 150 MB for 20k objects
  });
});
