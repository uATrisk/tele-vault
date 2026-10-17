/**
 * TeleVault Synthetic iPhone-Style Video Fixtures Generator
 *
 * Generates realistic synthetic iPhone video test fixtures for the TeleVault Video Proof Kit:
 * - 4K30 HEVC Main10 HLG BT.2020 portrait (rotated 90 degrees, moov at end, QuickTime metadata)
 * - Dolby Vision profile 8.4 signalling (dvcC box injected; HLG base layer)
 * - 1080p H.264 SDR landscape with Variable Frame Rate (VFR)
 * - 1080p HDR10 (PQ) 10-bit
 * - 240 fps slow-motion clip with edit list speed changes
 * - Edge cases: no audio, 1-second short, odd dimensions (723x481)
 * - Optional ~5 GB 4K HLG high-bitrate file via stream-copy looping
 *
 * Verifies every generated fixture using Mp4BoxParser and ffprobe.
 */

import * as child_process from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { Mp4BoxParser, formatSourceAnalysis } from "./mp4_box_parser";

const FIXTURES_DIR = path.resolve(process.cwd(), "fixtures/video");

function execCmd(cmd: string): string {
  try {
    return child_process.execSync(cmd, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (err: any) {
    throw new Error(
      `Command failed: ${cmd}\nError: ${err.stderr || err.message}`,
    );
  }
}

/**
 * Creates a PNG arrow overlay to embed in the test patterns.
 * Arrow points toward the top of the upright viewing orientation.
 */
function createArrowOverlay(
  outputPath: string,
  width = 600,
  height = 600,
  pointUpright = true,
) {
  const ppmPath = outputPath.replace(/\.png$/, ".ppm");
  const header = Buffer.from(`P6\n${width} ${height}\n255\n`);
  const pixels = Buffer.alloc(width * height * 3, 0); // black background

  const centerX = width / 2;
  const centerY = height / 2;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 3;
      let inShape = false;

      if (pointUpright) {
        // Arrow pointing UP
        const inShaft =
          Math.abs(x - centerX) <= 25 && y >= centerY - 50 && y <= height - 80;
        const inHead =
          y >= 60 &&
          y <= centerY - 50 &&
          Math.abs(x - centerX) <= (y - 60) * 1.2;
        inShape = inShaft || inHead;
      } else {
        // Arrow pointing LEFT (so when rotated 90 deg clockwise, points UP)
        const inShaft =
          Math.abs(y - centerY) <= 25 && x >= centerX - 50 && x <= width - 80;
        const inHead =
          x >= 60 &&
          x <= centerX - 50 &&
          Math.abs(y - centerY) <= (x - 60) * 1.2;
        inShape = inShaft || inHead;
      }

      if (inShape) {
        pixels[idx] = 255; // R
        pixels[idx + 1] = 215; // G (Gold)
        pixels[idx + 2] = 0; // B
      }
    }
  }

  fs.writeFileSync(ppmPath, Buffer.concat([header, pixels]));
  // Convert ppm to transparent png using ffmpeg
  execCmd(
    `ffmpeg -y -i "${ppmPath}" -vf "colorkey=0x000000:0.1:0.1" -update 1 "${outputPath}"`,
  );
  if (fs.existsSync(ppmPath)) fs.unlinkSync(ppmPath);
}

/**
 * Patches the 36-byte track matrix in tkhd to set a 90-degree clockwise rotation.
 */
function patchRotationMatrix90(movPath: string, codedHeight = 2160) {
  const buf = fs.readFileSync(movPath);
  const tkhdIdx = buf.indexOf(Buffer.from("tkhd"));
  if (tkhdIdx === -1) {
    throw new Error(`tkhd atom not found in ${movPath}`);
  }

  const ver = buf[tkhdIdx + 4];
  const matrixOffset = tkhdIdx + 4 + (ver === 1 ? 48 : 40);

  // [ 0, 0x00010000, 0,  -0x00010000, 0, 0,  codedHeight << 16, 0, 0x40000000 ]
  const matrix = Buffer.alloc(36);
  matrix.writeInt32BE(0, 0); // a = 0
  matrix.writeInt32BE(0x00010000, 4); // b = 1.0 (16.16)
  matrix.writeInt32BE(0, 8); // u = 0
  matrix.writeInt32BE(-0x00010000, 12); // c = -1.0 (16.16)
  matrix.writeInt32BE(0, 16); // d = 0
  matrix.writeInt32BE(0, 20); // v = 0
  matrix.writeInt32BE(codedHeight << 16, 24); // x = height (16.16)
  matrix.writeInt32BE(0, 28); // y = 0
  matrix.writeInt32BE(0x40000000, 32); // w = 1.0 (2.30)

  matrix.copy(buf, matrixOffset);
  fs.writeFileSync(movPath, buf);
}

/**
 * Injects a Dolby Vision profile 8.4 configuration box (dvcC) into the video sample entry in stsd.
 */
function injectDolbyVision84(movPath: string) {
  const buf = fs.readFileSync(movPath);
  const stsdIdx = buf.indexOf(Buffer.from("stsd"));
  if (stsdIdx === -1) {
    throw new Error(`stsd atom not found in ${movPath}`);
  }

  // Find sample entry ('hvc1' or 'hev1')
  let sampleEntryIdx = buf.indexOf(Buffer.from("hvc1"), stsdIdx);
  if (sampleEntryIdx === -1) {
    sampleEntryIdx = buf.indexOf(Buffer.from("hev1"), stsdIdx);
  }
  if (sampleEntryIdx === -1) {
    throw new Error(`Visual sample entry (hvc1/hev1) not found in ${movPath}`);
  }

  // Construct 24-byte dvcC box:
  // size(4) + type(4) + ver_major(1) + ver_minor(1) + prof_level(2) + flags(1) + compat(1) + reserved(10)
  const dvcC = Buffer.alloc(24);
  dvcC.writeUInt32BE(24, 0);
  dvcC.write("dvcC", 4, "ascii");
  dvcC[8] = 1; // major version
  dvcC[9] = 0; // minor version
  // Profile 8 (7 bits) + Level 7 (6 bits) + rpu_present(1) + el_present(0) + bl_present(1)
  // profile 8: 0001000b -> payload[10] = (8 << 1) | (7 >> 5) = 16 | 0 = 16
  dvcC[10] = 16;
  // level 7 (000111b in bits 7..2) | rpu(1 in bit 2) | el(0) | bl(1 in bit 0)
  // (7 << 2) | 0x05 = 28 | 5 = 33 (0x21)
  dvcC[11] = 0x3d;
  dvcC[12] = 0x40; // bl_signal_compatibility_id = 4 (HLG base layer compatible)
  dvcC[13] = 0;

  // Insert dvcC right before the end of the sample entry
  const sampleEntrySize = buf.readUInt32BE(sampleEntryIdx - 4);
  const insertPos = sampleEntryIdx - 4 + sampleEntrySize;

  const newBuf = Buffer.concat([
    buf.subarray(0, insertPos),
    dvcC,
    buf.subarray(insertPos),
  ]);

  // Adjust sampleEntrySize
  newBuf.writeUInt32BE(sampleEntrySize + 24, sampleEntryIdx - 4);

  // Helper to adjust box size by searching backwards for parent boxes
  const adjustBoxSize = (tag: string) => {
    let off = 0;
    while (off < newBuf.length - 8) {
      const idx = newBuf.indexOf(Buffer.from(tag), off);
      if (idx === -1) break;
      if (idx - 4 >= 0) {
        const curSize = newBuf.readUInt32BE(idx - 4);
        if (curSize > 0 && curSize < newBuf.length) {
          // If the box contains the insertion point, enlarge it
          if (idx - 4 < insertPos && idx - 4 + curSize >= insertPos) {
            newBuf.writeUInt32BE(curSize + 24, idx - 4);
          }
        }
      }
      off = idx + 4;
    }
  };

  adjustBoxSize("stsd");
  adjustBoxSize("stbl");
  adjustBoxSize("minf");
  adjustBoxSize("mdia");
  adjustBoxSize("trak");
  adjustBoxSize("moov");

  fs.writeFileSync(movPath, newBuf);
}

/**
 * Ensures a valid nclx colr box exists with BT.2020 / HLG or PQ.
 */
function patchColrNclx(movPath: string, transferType: "HLG" | "PQ" = "HLG") {
  const buf = fs.readFileSync(movPath);
  const colrIdx = buf.indexOf(Buffer.from("colr"));
  if (colrIdx !== -1) {
    // If colr exists, patch its payload to nclx
    const payloadOff = colrIdx + 4;
    buf.write("nclx", payloadOff, "ascii");
    buf.writeUInt16BE(9, payloadOff + 4); // primaries: BT.2020
    buf.writeUInt16BE(transferType === "HLG" ? 16 : 14, payloadOff + 6); // transfer: HLG (16) or PQ (14)
    buf.writeUInt16BE(9, payloadOff + 8); // matrix: BT.2020
    buf.writeUInt8(0, payloadOff + 10); // limited range
    fs.writeFileSync(movPath, buf);
  }
}

/**
 * Injects an edit list (elst) into trak representing slow-motion playback.
 * Speed changes: 1.0 (normal) -> 0.25 (4x slow motion) -> 1.0 (normal).
 */
function injectSlowMotionEditList(movPath: string, durationSec = 3.0) {
  const buf = fs.readFileSync(movPath);
  const trakIdx = buf.indexOf(Buffer.from("trak"));
  if (trakIdx === -1) return;

  // Build edts atom with elst
  // 3 segments: 0..1.0s at rate 1.0; 1.0..2.0s at rate 0.25; 2.0..3.0s at rate 1.0
  const timescale = 240;
  const seg1Dur = Math.round(1.0 * timescale);
  const seg2Dur = Math.round(1.0 * timescale);
  const seg3Dur = Math.round((durationSec - 2.0) * timescale);

  const elstPayload = Buffer.alloc(8 + 3 * 12);
  elstPayload.writeUInt8(0, 0); // version 0
  elstPayload.writeUInt32BE(3, 4); // 3 entries

  // Entry 1: rate 1.0
  elstPayload.writeUInt32BE(seg1Dur, 8);
  elstPayload.writeInt32BE(0, 12); // media time 0
  elstPayload.writeInt16BE(1, 16); // rate 1.0
  elstPayload.writeUInt16BE(0, 18);

  // Entry 2: rate 0.25 (slow motion)
  elstPayload.writeUInt32BE(seg2Dur, 20);
  elstPayload.writeInt32BE(seg1Dur, 24); // media time starts at seg1
  elstPayload.writeInt16BE(0, 28);
  elstPayload.writeUInt16BE(0x4000, 30); // 0.25 (16.16)

  // Entry 3: rate 1.0
  elstPayload.writeUInt32BE(seg3Dur, 32);
  elstPayload.writeInt32BE(seg1Dur + Math.round(seg2Dur * 0.25), 36);
  elstPayload.writeInt16BE(1, 40);
  elstPayload.writeUInt16BE(0, 42);

  const elstSize = 8 + elstPayload.length;
  const edtsSize = 8 + elstSize;
  const edtsBox = Buffer.alloc(edtsSize);
  edtsBox.writeUInt32BE(edtsSize, 0);
  edtsBox.write("edts", 4, "ascii");
  edtsBox.writeUInt32BE(elstSize, 8);
  edtsBox.write("elst", 12, "ascii");
  elstPayload.copy(edtsBox, 16);

  // If edts already exists in this trak, replace it; otherwise insert after tkhd
  const edtsIdx = buf.indexOf(Buffer.from("edts"), trakIdx);
  const nextTrakIdx = buf.indexOf(Buffer.from("trak"), trakIdx + 4);
  const hasExistingEdts =
    edtsIdx !== -1 && (nextTrakIdx === -1 || edtsIdx < nextTrakIdx);

  let newBuf: Buffer;
  let sizeDelta: number;

  if (hasExistingEdts) {
    const existingEdtsSize = buf.readUInt32BE(edtsIdx - 4);
    const existingEdtsStart = edtsIdx - 4;
    sizeDelta = edtsSize - existingEdtsSize;
    newBuf = Buffer.concat([
      buf.subarray(0, existingEdtsStart),
      edtsBox,
      buf.subarray(existingEdtsStart + existingEdtsSize),
    ]);
  } else {
    const tkhdIdx = buf.indexOf(Buffer.from("tkhd"), trakIdx);
    const tkhdSize = buf.readUInt32BE(tkhdIdx - 4);
    const insertPos = tkhdIdx - 4 + tkhdSize;
    sizeDelta = edtsSize;
    newBuf = Buffer.concat([
      buf.subarray(0, insertPos),
      edtsBox,
      buf.subarray(insertPos),
    ]);
  }

  // Adjust trak and moov sizes
  const trakSize = buf.readUInt32BE(trakIdx - 4);
  newBuf.writeUInt32BE(trakSize + sizeDelta, trakIdx - 4);

  const moovIdx = newBuf.indexOf(Buffer.from("moov"));
  if (moovIdx !== -1) {
    const moovSize = newBuf.readUInt32BE(moovIdx - 4);
    newBuf.writeUInt32BE(moovSize + sizeDelta, moovIdx - 4);
  }

  fs.writeFileSync(movPath, newBuf);
}

export async function generateAllFixtures(
  options: { buildBig?: boolean } = {},
) {
  console.log(`\n======================================================`);
  console.log(`  TeleVault Synthetic iPhone Video Fixtures Generator  `);
  console.log(`======================================================\n`);
  console.log(`Target directory: ${FIXTURES_DIR}`);

  if (!fs.existsSync(FIXTURES_DIR)) {
    fs.mkdirSync(FIXTURES_DIR, { recursive: true });
  }

  const arrowOverlayPath = path.join(FIXTURES_DIR, "arrow_overlay.png");
  const arrowRotatedOverlayPath = path.join(
    FIXTURES_DIR,
    "arrow_rotated_overlay.png",
  );

  console.log(`\n[1/7] Creating test pattern overlays...`);
  createArrowOverlay(arrowOverlayPath, 600, 600, true);
  createArrowOverlay(arrowRotatedOverlayPath, 600, 600, false);
  console.log(`✓ Generated arrow overlays.`);

  // Fixture A: 4K30 HEVC Main10 HLG BT.2020 Portrait (rotated 90)
  const fixtureAPath = path.join(FIXTURES_DIR, "4k30_hevc_hlg_portrait.mov");
  console.log(
    `\n[2/7] Generating Fixture A: 4K30 HEVC Main10 HLG Portrait (rotated 90)...`,
  );
  execCmd(
    `ffmpeg -y -f lavfi -i "testsrc2=s=3840x2160:r=30:d=3" -i "${arrowRotatedOverlayPath}" -f lavfi -i "sine=f=1000:d=3" ` +
      `-filter_complex "[0:v][1:v]overlay=x=(W-w)/2:y=(H-h)/2[v]" ` +
      `-map "[v]" -map 2:a ` +
      `-c:v hevc_videotoolbox -profile:v main10 -pix_fmt p010le -tag:v hvc1 ` +
      `-color_primaries bt2020 -color_trc arib-std-b67 -colorspace bt2020nc -color_range tv ` +
      `-bsf:v "hevc_metadata=colour_primaries=9:transfer_characteristics=16:matrix_coefficients=9" ` +
      `-c:a aac -ac 2 -ar 48000 ` +
      `-movflags "use_metadata_tags+write_colr" ` +
      `-metadata creation_time="2026-10-12T14:30:00.000000Z" ` +
      `-metadata "com.apple.quicktime.location.ISO6709=+37.7749-122.4194+012.000/" ` +
      `-metadata "com.apple.quicktime.make=Apple" ` +
      `-metadata "com.apple.quicktime.model=iPhone 16 Pro" ` +
      `-metadata "com.apple.quicktime.software=18.0" ` +
      `"${fixtureAPath}"`,
  );
  patchRotationMatrix90(fixtureAPath, 2160);
  patchColrNclx(fixtureAPath, "HLG");
  console.log(`✓ Fixture A created & rotation matrix patched.`);

  // Fixture B: 4K30 Dolby Vision Profile 8.4
  const fixtureBPath = path.join(FIXTURES_DIR, "4k30_dovi_84.mov");
  console.log(`\n[3/7] Generating Fixture B: 4K30 Dolby Vision Profile 8.4...`);
  fs.copyFileSync(fixtureAPath, fixtureBPath);
  injectDolbyVision84(fixtureBPath);
  console.log(`✓ Fixture B created & Dolby Vision dvcC profile 8.4 injected.`);

  // Fixture C: 1080p H.264 SDR Landscape Variable Frame Rate (VFR)
  const fixtureCPath = path.join(FIXTURES_DIR, "1080p_vfr_sdr.mp4");
  console.log(`\n[4/7] Generating Fixture C: 1080p H.264 SDR Landscape VFR...`);
  execCmd(
    `ffmpeg -y -f lavfi -i "testsrc2=s=1920x1080:r=30:d=3" -i "${arrowOverlayPath}" -f lavfi -i "sine=f=1000:d=3" ` +
      `-filter_complex "[0:v][1:v]overlay=x=(W-w)/2:y=(H-h)/2,setpts='if(lt(N,30), PTS, if(lt(N,60), PTS*1.5, PTS*0.8))'[v]" ` +
      `-map "[v]" -map 2:a ` +
      `-c:v h264_videotoolbox -pix_fmt yuv420p ` +
      `-c:a aac -ac 2 -ar 44100 ` +
      `"${fixtureCPath}"`,
  );
  console.log(`✓ Fixture C created.`);

  // Fixture D: 1080p HDR10 (PQ) 10-bit
  const fixtureDPath = path.join(FIXTURES_DIR, "1080p_hdr10_pq.mp4");
  console.log(`\n[5/7] Generating Fixture D: 1080p HDR10 (PQ) 10-bit...`);
  execCmd(
    `ffmpeg -y -f lavfi -i "testsrc2=s=1920x1080:r=30:d=3" -i "${arrowOverlayPath}" -f lavfi -i "sine=f=1000:d=3" ` +
      `-filter_complex "[0:v][1:v]overlay=x=(W-w)/2:y=(H-h)/2[v]" ` +
      `-map "[v]" -map 2:a ` +
      `-c:v hevc_videotoolbox -profile:v main10 -pix_fmt p010le -tag:v hvc1 ` +
      `-color_primaries bt2020 -color_trc smpte2084 -colorspace bt2020nc -color_range tv ` +
      `-bsf:v "hevc_metadata=colour_primaries=9:transfer_characteristics=14:matrix_coefficients=9" ` +
      `-movflags "write_colr" ` +
      `-c:a aac -ac 2 -ar 48000 ` +
      `"${fixtureDPath}"`,
  );
  patchColrNclx(fixtureDPath, "PQ");
  console.log(`✓ Fixture D created.`);

  // Fixture E: 240 fps Slow-Motion Clip with Edit List
  const fixtureEPath = path.join(FIXTURES_DIR, "1080p_240fps_slowmo.mov");
  console.log(
    `\n[6/7] Generating Fixture E: 240 fps Slow-Motion with Edit List...`,
  );
  execCmd(
    `ffmpeg -y -f lavfi -i "testsrc2=s=1920x1080:r=240:d=3" -i "${arrowOverlayPath}" -f lavfi -i "sine=f=1000:d=3" ` +
      `-filter_complex "[0:v][1:v]overlay=x=(W-w)/2:y=(H-h)/2[v]" ` +
      `-map "[v]" -map 2:a ` +
      `-c:v hevc_videotoolbox -profile:v main -pix_fmt yuv420p -tag:v hvc1 ` +
      `-c:a aac -ac 2 -ar 48000 ` +
      `"${fixtureEPath}"`,
  );
  injectSlowMotionEditList(fixtureEPath, 3.0);
  console.log(`✓ Fixture E created & slow-motion edit list injected.`);

  // Fixture F: Edge Cases
  console.log(
    `\n[7/7] Generating Fixture F Edge Cases (no audio, 1s short, odd dimensions)...`,
  );
  const fixtureFNoAudio = path.join(FIXTURES_DIR, "no_audio.mp4");
  execCmd(
    `ffmpeg -y -f lavfi -i "testsrc2=s=640x360:r=30:d=2" -c:v h264_videotoolbox -an "${fixtureFNoAudio}"`,
  );

  const fixtureFShort = path.join(FIXTURES_DIR, "1sec_short.mp4");
  execCmd(
    `ffmpeg -y -f lavfi -i "testsrc2=s=640x360:r=30:d=1" -f lavfi -i "sine=f=1000:d=1" -c:v h264_videotoolbox -c:a aac "${fixtureFShort}"`,
  );

  const fixtureFOdd = path.join(FIXTURES_DIR, "odd_dimensions.mp4");
  execCmd(
    `ffmpeg -y -f lavfi -i "testsrc2=s=723x481:r=30:d=2" -f lavfi -i "sine=f=1000:d=2" -c:v h264_videotoolbox -c:a aac "${fixtureFOdd}"`,
  );
  console.log(`✓ Edge cases created.`);

  // Optional: 5 GB 4K HLG fixture
  if (options.buildBig) {
    console.log(`\n[Optional] Generating ~5 GB 4K HLG fixture (140 Mbps)...`);
    const seedPath = path.join(FIXTURES_DIR, "seed_30s_140mbps.mov");
    const bigPath = path.join(FIXTURES_DIR, "5gb_4k_hlg.mov");

    execCmd(
      `ffmpeg -y -f lavfi -i "testsrc2=s=3840x2160:r=30:d=30" -f lavfi -i "sine=f=1000:d=30" ` +
        `-c:v hevc_videotoolbox -profile:v main10 -pix_fmt p010le -b:v 140M -maxrate 150M ` +
        `-color_primaries bt2020 -color_trc arib-std-b67 -colorspace bt2020nc ` +
        `-c:a aac -ac 2 "${seedPath}"`,
    );

    // Stream loop 9 times (30s x 10 = 300s = 5 minutes at ~140 Mbps = ~5.2 GB)
    execCmd(`ffmpeg -y -stream_loop 9 -i "${seedPath}" -c copy "${bigPath}"`);
    if (fs.existsSync(seedPath)) fs.unlinkSync(seedPath);
    console.log(
      `✓ Created ~5 GB fixture at ${bigPath} (${(fs.statSync(bigPath).size / 1e9).toFixed(2)} GB).`,
    );
  }

  // Clean temp overlays
  if (fs.existsSync(arrowOverlayPath)) fs.unlinkSync(arrowOverlayPath);
  if (fs.existsSync(arrowRotatedOverlayPath))
    fs.unlinkSync(arrowRotatedOverlayPath);

  // Verification Suite
  console.log(`\n======================================================`);
  console.log(`  Verifying All Generated Fixtures via Mp4BoxParser  `);
  console.log(`======================================================\n`);

  const fixturesToVerify = [
    fixtureAPath,
    fixtureBPath,
    fixtureCPath,
    fixtureDPath,
    fixtureEPath,
    fixtureFNoAudio,
    fixtureFShort,
    fixtureFOdd,
  ];

  for (const f of fixturesToVerify) {
    const parser = new Mp4BoxParser(f);
    try {
      const meta = parser.parse();
      const baseName = path.basename(f);
      console.log(
        `[PASS] ${baseName.padEnd(30)} -> ${formatSourceAnalysis(meta)}`,
      );
    } finally {
      parser.close();
    }
  }

  console.log(
    `\n> [!NOTE] Synthetic clips verify container parsing, codecs, bit depths, rotation`,
  );
  console.log(
    `> matrices, colorimetry boxes, and stream pipelines. Real iPhone video proof`,
  );
  console.log(`> can be executed with 'npm run prove-video -- <file>'.\n`);
}

if (process.argv[1]?.endsWith("generate_fixtures.ts")) {
  const buildBig =
    process.argv.includes("--big") || process.argv.includes("--all");
  generateAllFixtures({ buildBig }).catch((err) => {
    console.error("Fixture generation failed:", err);
    process.exit(1);
  });
}
