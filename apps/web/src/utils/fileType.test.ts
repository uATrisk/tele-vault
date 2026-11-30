import { describe, it, expect } from "vitest";
import { getFileTypeMeta, isTextFile } from "./fileType";

describe("fileType utility", () => {
  it("identifies folders", () => {
    const meta = getFileTypeMeta("", "folder", "Projects");
    expect(meta.category).toBe("folder");
    expect(meta.previewable).toBe(false);
  });

  it("identifies images as previewable", () => {
    const meta = getFileTypeMeta("image/jpeg", "file", "photo.jpg");
    expect(meta.category).toBe("image");
    expect(meta.previewable).toBe(true);
  });

  it("identifies videos as previewable", () => {
    const meta = getFileTypeMeta("video/mp4", "file", "clip.mp4");
    expect(meta.category).toBe("video");
    expect(meta.previewable).toBe(true);
  });

  it("identifies audio files as previewable", () => {
    const metaMp3 = getFileTypeMeta("audio/mpeg", "file", "song.mp3");
    expect(metaMp3.category).toBe("audio");
    expect(metaMp3.previewable).toBe(true);

    const metaFlac = getFileTypeMeta("", "file", "track.flac");
    expect(metaFlac.category).toBe("audio");
    expect(metaFlac.previewable).toBe(true);
  });

  it("identifies PDFs as previewable", () => {
    const meta = getFileTypeMeta("application/pdf", "file", "statement.pdf");
    expect(meta.category).toBe("pdf");
    expect(meta.previewable).toBe(true);
  });

  it("identifies text & code documents as previewable", () => {
    expect(isTextFile("text/plain", "notes.txt")).toBe(true);
    expect(isTextFile("text/markdown", "README.md")).toBe(true);
    expect(isTextFile("application/json", "config.json")).toBe(true);
    expect(isTextFile("", "script.py")).toBe(true);
    expect(isTextFile("", "index.ts")).toBe(true);
    expect(isTextFile("", "styles.css")).toBe(true);

    const metaTxt = getFileTypeMeta("text/plain", "file", "notes.txt");
    expect(metaTxt.category).toBe("doc");
    expect(metaTxt.previewable).toBe(true);
  });

  it("keeps binary office documents and untrusted HTML non-previewable", () => {
    expect(
      isTextFile(
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "document.docx",
      ),
    ).toBe(false);
    expect(isTextFile("application/vnd.ms-excel", "sheet.xlsx")).toBe(false);
    expect(isTextFile("text/html", "malicious.html")).toBe(false);
    expect(isTextFile("", "page.htm")).toBe(false);
    expect(isTextFile("application/xhtml+xml", "app.xhtml")).toBe(false);

    const metaDocx = getFileTypeMeta("", "file", "document.docx");
    expect(metaDocx.category).toBe("doc");
    expect(metaDocx.previewable).toBe(false);

    const metaHtml = getFileTypeMeta("text/html", "file", "malicious.html");
    expect(metaHtml.previewable).toBe(false);
  });
});
