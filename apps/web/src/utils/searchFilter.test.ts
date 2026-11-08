import { describe, it, expect } from "vitest";
import { matchItemSearch } from "./searchFilter";
import { ItemManifest } from "@televault/crypto";

function makeItem(partial: Partial<ItemManifest>): ItemManifest {
  return {
    v: 1,
    id: "item-" + Math.random().toString(36).substring(2, 8),
    name: "test.jpg",
    mime: "image/jpeg",
    size: 1024 * 1024, // 1MB
    sha256: "aabbcc",
    chunkSize: 16777216,
    chunks: [],
    takenAt: null,
    uploadedAt: new Date().toISOString(),
    width: null,
    height: null,
    durationMs: null,
    trashed: false,
    albumIds: [],
    ...partial,
  };
}

describe("matchItemSearch", () => {
  it("returns true for empty query", () => {
    const item = makeItem({ name: "vacation.png" });
    expect(matchItemSearch(item, "")).toBe(true);
    expect(matchItemSearch(item, "   ")).toBe(true);
  });

  it("matches standard substring query in file name", () => {
    const item = makeItem({ name: "Family_Vacation_2024.jpg" });
    expect(matchItemSearch(item, "vacation")).toBe(true);
    expect(matchItemSearch(item, "FAMILY")).toBe(true);
    expect(matchItemSearch(item, "work")).toBe(false);
  });

  it("supports is:starred and is:fav directives", () => {
    const starredItem = makeItem({ name: "notes.txt", starred: true });
    const ratedItem = makeItem({ name: "photo.jpg", rating: 4 });
    const normalItem = makeItem({
      name: "budget.xlsx",
      starred: false,
      rating: 0,
    });

    expect(matchItemSearch(starredItem, "is:starred")).toBe(true);
    expect(matchItemSearch(ratedItem, "is:star")).toBe(true);
    expect(matchItemSearch(normalItem, "is:starred")).toBe(false);
  });

  it("supports is:video, is:image, is:doc, is:pdf", () => {
    const photo = makeItem({ name: "pic.png", mime: "image/png" });
    const video = makeItem({ name: "movie.mp4", mime: "video/mp4" });
    const pdf = makeItem({ name: "report.pdf", mime: "application/pdf" });

    expect(matchItemSearch(photo, "is:image")).toBe(true);
    expect(matchItemSearch(photo, "is:photo")).toBe(true);
    expect(matchItemSearch(photo, "is:video")).toBe(false);

    expect(matchItemSearch(video, "is:video")).toBe(true);
    expect(matchItemSearch(pdf, "is:pdf")).toBe(true);
  });

  it("supports ext:<ext> directives", () => {
    const doc = makeItem({ name: "contract.pdf", mime: "application/pdf" });
    expect(matchItemSearch(doc, "ext:pdf")).toBe(true);
    expect(matchItemSearch(doc, "ext:png")).toBe(false);
  });

  it("supports rating filters (exact and >=)", () => {
    const topItem = makeItem({ name: "best.jpg", rating: 5 });
    const midItem = makeItem({ name: "good.jpg", rating: 4 });
    const okItem = makeItem({ name: "ok.jpg", rating: 2 });

    expect(matchItemSearch(topItem, "rating:5")).toBe(true);
    expect(matchItemSearch(midItem, "rating:5")).toBe(false);

    expect(matchItemSearch(topItem, "rating:>=4")).toBe(true);
    expect(matchItemSearch(midItem, "rating:>=4")).toBe(true);
    expect(matchItemSearch(okItem, "rating:>=4")).toBe(false);
  });

  it("supports size filters (e.g. size:>5mb, size:<2mb)", () => {
    const bigFile = makeItem({ name: "clip.mp4", size: 10 * 1024 * 1024 }); // 10MB
    const smallFile = makeItem({ name: "doc.txt", size: 100 * 1024 }); // 100KB

    expect(matchItemSearch(bigFile, "size:>5mb")).toBe(true);
    expect(matchItemSearch(smallFile, "size:>5mb")).toBe(false);

    expect(matchItemSearch(smallFile, "size:<1mb")).toBe(true);
    expect(matchItemSearch(bigFile, "size:<1mb")).toBe(false);
  });

  it("combines multiple tokens with AND logic", () => {
    const target = makeItem({
      name: "Q3_Report_Final.pdf",
      mime: "application/pdf",
      rating: 5,
    });
    const nonTarget = makeItem({
      name: "Q3_Notes.txt",
      mime: "text/plain",
      rating: 5,
    });

    expect(matchItemSearch(target, "report is:pdf rating:5")).toBe(true);
    expect(matchItemSearch(nonTarget, "report is:pdf rating:5")).toBe(false);
  });

  it("supports is:duplicate / is:dup with explicit duplicateIds or name heuristic", () => {
    const dup1 = makeItem({ id: "dup1", name: "IMG_0051 (1).DNG" });
    const original = makeItem({ id: "orig1", name: "IMG_0051.DNG" });

    // With explicit duplicate IDs map
    expect(
      matchItemSearch(dup1, "is:duplicate", {
        duplicateIds: new Set(["dup1"]),
      }),
    ).toBe(true);
    expect(
      matchItemSearch(original, "is:duplicate", {
        duplicateIds: new Set(["dup1"]),
      }),
    ).toBe(false);

    // Heuristic fallback without duplicateIds map
    expect(matchItemSearch(dup1, "is:duplicate")).toBe(true);
    expect(matchItemSearch(original, "is:duplicate")).toBe(false);
    expect(matchItemSearch(dup1, "is:dup")).toBe(true);
  });

  it("supports year and date filters (e.g. year:2026, date:2026-10)", () => {
    const item2026 = makeItem({
      name: "photo1.jpg",
      takenAt: "2026-10-15T10:00:00.000Z",
    });
    const item2025 = makeItem({
      name: "photo2.jpg",
      takenAt: "2025-05-20T10:00:00.000Z",
    });

    expect(matchItemSearch(item2026, "year:2026")).toBe(true);
    expect(matchItemSearch(item2025, "year:2026")).toBe(false);
    expect(matchItemSearch(item2026, "date:2026-10")).toBe(true);
  });
});
