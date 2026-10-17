import { describe, it, expect } from "vitest";

describe("Section 6.3: Ready-to-Wipe 5-Point Strict Checklist Verification", () => {
  interface FileCheckResult {
    path: string;
    status: "verified" | "missing" | "unverified" | "unreadable";
  }

  interface SnapshotRehearsalResult {
    passed: boolean;
    timestamp: string;
    itemCount: number;
    totalBytes: number;
    error?: string;
  }

  interface SampleDownloadResult {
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

  function evaluateReadyToWipe(params: {
    vaultItems: Array<{ id: string; createdAt: number }>;
    latestCheckResults: FileCheckResult[] | null;
    rehearsal: SnapshotRehearsalResult | null;
    lastRecoveryDownload: number | null;
    savedRecoveryKey: boolean;
    hasSecondCopy: boolean;
    tgAutoDelete: boolean;
    twoSeparatePlaces: boolean;
    sampleTest: SampleDownloadResult | null;
  }) {
    const lastUploadTime =
      params.vaultItems.length > 0
        ? Math.max(...params.vaultItems.map((i) => i.createdAt || 0))
        : 0;

    // Check 1: 0 missing, 0 unreadable, 0 unverified in Check my files
    const check1Passed =
      params.latestCheckResults !== null &&
      params.latestCheckResults.length > 0 &&
      params.latestCheckResults.every((r) => r.status === "verified");

    // Check 2: Fresh snapshot exists & restore rehearsal passed (newer than latest upload)
    const rehearsalTime = params.rehearsal
      ? new Date(params.rehearsal.timestamp).getTime()
      : 0;
    const isRehearsalFresh = rehearsalTime >= lastUploadTime;
    const check2Passed = Boolean(
      params.rehearsal && params.rehearsal.passed && isRehearsalFresh,
    );

    // Check 3: Local recovery file downloaded after last upload
    const isRecoveryFresh = Boolean(
      params.lastRecoveryDownload &&
      params.lastRecoveryDownload >= lastUploadTime,
    );
    const check3Passed = isRecoveryFresh;

    // Check 4: Owner ticked mandatory safety acknowledgements
    const check4Passed =
      params.savedRecoveryKey &&
      params.hasSecondCopy &&
      params.tgAutoDelete &&
      params.twoSeparatePlaces;

    // Check 5: Sample download test passed (newer than latest upload)
    const sampleTestTime = params.sampleTest
      ? new Date(params.sampleTest.timestamp).getTime()
      : 0;
    const isSampleFresh = sampleTestTime >= lastUploadTime;
    const check5Passed = Boolean(
      params.sampleTest &&
      params.sampleTest.passed &&
      params.sampleTest.testedItems.length > 0 &&
      isSampleFresh,
    );

    const allChecksPass =
      check1Passed &&
      check2Passed &&
      check3Passed &&
      check4Passed &&
      check5Passed;

    return {
      check1Passed,
      check2Passed,
      check3Passed,
      check4Passed,
      check5Passed,
      allChecksPass,
    };
  }

  const baseHealthyParams = {
    vaultItems: [{ id: "file_1", createdAt: 1000 }],
    latestCheckResults: [
      { path: "photo.jpg", status: "verified" as const },
      { path: "video.mp4", status: "verified" as const },
    ],
    rehearsal: {
      passed: true,
      timestamp: new Date(2000).toISOString(),
      itemCount: 2,
      totalBytes: 5000,
    },
    lastRecoveryDownload: 2500,
    savedRecoveryKey: true,
    hasSecondCopy: true,
    tgAutoDelete: true,
    twoSeparatePlaces: true,
    sampleTest: {
      passed: true,
      timestamp: new Date(3000).toISOString(),
      testedItems: [
        { id: "file_1", name: "video.mp4", size: 5000, passed: true },
      ],
    },
  };

  it("turns GREEN (allChecksPass = true) only when all 5 checks strictly pass", () => {
    const res = evaluateReadyToWipe(baseHealthyParams);
    expect(res.check1Passed).toBe(true);
    expect(res.check2Passed).toBe(true);
    expect(res.check3Passed).toBe(true);
    expect(res.check4Passed).toBe(true);
    expect(res.check5Passed).toBe(true);
    expect(res.allChecksPass).toBe(true);
  });

  it("Check 1 turns RED if 'Check my files' is not run, or has missing/unverified items", () => {
    // Unrun
    let res = evaluateReadyToWipe({
      ...baseHealthyParams,
      latestCheckResults: null,
    });
    expect(res.check1Passed).toBe(false);
    expect(res.allChecksPass).toBe(false);

    // Missing item
    res = evaluateReadyToWipe({
      ...baseHealthyParams,
      latestCheckResults: [
        { path: "photo.jpg", status: "verified" },
        { path: "video.mp4", status: "missing" },
      ],
    });
    expect(res.check1Passed).toBe(false);
    expect(res.allChecksPass).toBe(false);

    // Unverified item
    res = evaluateReadyToWipe({
      ...baseHealthyParams,
      latestCheckResults: [
        { path: "photo.jpg", status: "verified" },
        { path: "video.mp4", status: "unverified" },
      ],
    });
    expect(res.check1Passed).toBe(false);
    expect(res.allChecksPass).toBe(false);
  });

  it("Check 2 turns RED if rehearsal failed, missing, or older than last upload", () => {
    // Missing rehearsal
    let res = evaluateReadyToWipe({ ...baseHealthyParams, rehearsal: null });
    expect(res.check2Passed).toBe(false);
    expect(res.allChecksPass).toBe(false);

    // Failed rehearsal
    res = evaluateReadyToWipe({
      ...baseHealthyParams,
      rehearsal: {
        ...baseHealthyParams.rehearsal,
        passed: false,
        error: "Snapshot decrypt failed",
      },
    });
    expect(res.check2Passed).toBe(false);
    expect(res.allChecksPass).toBe(false);

    // Outdated rehearsal (snapshot taken at t=500, but new item uploaded at t=1000)
    res = evaluateReadyToWipe({
      ...baseHealthyParams,
      rehearsal: {
        ...baseHealthyParams.rehearsal,
        timestamp: new Date(500).toISOString(),
      },
    });
    expect(res.check2Passed).toBe(false);
    expect(res.allChecksPass).toBe(false);
  });

  it("Check 3 turns RED if recovery file (.tvbackup) was not downloaded or is older than last upload", () => {
    // Not downloaded
    let res = evaluateReadyToWipe({
      ...baseHealthyParams,
      lastRecoveryDownload: null,
    });
    expect(res.check3Passed).toBe(false);
    expect(res.allChecksPass).toBe(false);

    // Outdated download (downloaded at t=800, but item uploaded at t=1000)
    res = evaluateReadyToWipe({
      ...baseHealthyParams,
      lastRecoveryDownload: 800,
    });
    expect(res.check3Passed).toBe(false);
    expect(res.allChecksPass).toBe(false);
  });

  it("Check 4 turns RED if any of the mandatory safety checkboxes are unticked", () => {
    let res = evaluateReadyToWipe({
      ...baseHealthyParams,
      tgAutoDelete: false,
    });
    expect(res.check4Passed).toBe(false);
    expect(res.allChecksPass).toBe(false);

    res = evaluateReadyToWipe({
      ...baseHealthyParams,
      twoSeparatePlaces: false,
    });
    expect(res.check4Passed).toBe(false);
    expect(res.allChecksPass).toBe(false);

    res = evaluateReadyToWipe({
      ...baseHealthyParams,
      savedRecoveryKey: false,
    });
    expect(res.check4Passed).toBe(false);
    expect(res.allChecksPass).toBe(false);

    res = evaluateReadyToWipe({ ...baseHealthyParams, hasSecondCopy: false });
    expect(res.check4Passed).toBe(false);
    expect(res.allChecksPass).toBe(false);
  });

  it("Check 5 turns RED if sample download test failed or is older than last upload", () => {
    // Missing test
    let res = evaluateReadyToWipe({ ...baseHealthyParams, sampleTest: null });
    expect(res.check5Passed).toBe(false);
    expect(res.allChecksPass).toBe(false);

    // Failed hash check on sample
    res = evaluateReadyToWipe({
      ...baseHealthyParams,
      sampleTest: {
        passed: false,
        timestamp: new Date(3000).toISOString(),
        testedItems: [
          { id: "file_1", name: "video.mp4", size: 5000, passed: false },
        ],
        error: "Hash mismatch",
      },
    });
    expect(res.check5Passed).toBe(false);
    expect(res.allChecksPass).toBe(false);

    // Outdated sample test (run before upload)
    res = evaluateReadyToWipe({
      ...baseHealthyParams,
      sampleTest: {
        ...baseHealthyParams.sampleTest,
        timestamp: new Date(500).toISOString(),
      },
    });
    expect(res.check5Passed).toBe(false);
    expect(res.allChecksPass).toBe(false);
  });
});
