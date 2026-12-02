import { describe, it, expect } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { getCliFlagValue } from "./cli-utils";
import { extractLatestChannelChat } from "./find-channel-id";
import { writeSetupEnvFiles } from "./setup";

describe("Automated setup and channel discovery helpers", () => {
  it("parses space-separated and equals-separated CLI flags", () => {
    const argv = ["--bot-token", "123:ABC", "--channel-id=-100999", "--json"];
    expect(getCliFlagValue(argv, "--bot-token")).toBe("123:ABC");
    expect(getCliFlagValue(argv, "--channel-id")).toBe("-100999");
    expect(getCliFlagValue(argv, "--missing")).toBeUndefined();
    expect(getCliFlagValue(["--bot-token", "--json"], "--bot-token")).toBeUndefined();
  });

  it("extracts latest channel chat from channel_post or my_chat_member updates", () => {
    expect(
      extractLatestChannelChat([
        { update_id: 1, message: { chat: { id: 42, type: "private" } } },
        {
          update_id: 2,
          my_chat_member: {
            chat: { id: -100111, title: "Vault Channel", type: "channel" },
          },
        },
        {
          update_id: 3,
          channel_post: {
            chat: { id: -100222, title: "Private Vault", type: "channel" },
          },
        },
      ]),
    ).toEqual({ id: -100222, title: "Private Vault", type: "channel" });

    expect(
      extractLatestChannelChat([
        {
          update_id: 4,
          my_chat_member: {
            chat: { id: -100333, title: "Admin Added", type: "channel" },
          },
        },
      ]),
    ).toEqual({ id: -100333, title: "Admin Added", type: "channel" });
  });

  it("writes .dev.vars and apps/worker/.dev.vars non-interactively with generated secrets", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "televault-setup-"));
    try {
      const res = writeSetupEnvFiles(tmpDir, " 123:TOKEN ", " -100777888 ");
      expect(res.accessToken.startsWith("tv_")).toBe(true);
      expect(res.envFiles).toHaveLength(2);

      const rootVars = fs.readFileSync(path.join(tmpDir, ".dev.vars"), "utf8");
      const workerVars = fs.readFileSync(
        path.join(tmpDir, "apps/worker/.dev.vars"),
        "utf8",
      );
      expect(rootVars).toBe(workerVars);
      expect(rootVars).toContain("TELEGRAM_BOT_TOKEN=123:TOKEN");
      expect(rootVars).toContain("TELEGRAM_CHAT_ID=-100777888");
      expect(rootVars).toContain(`ACCESS_TOKEN=${res.accessToken}`);
      expect(rootVars).toMatch(/SESSION_SECRET=[0-9a-f]{64}/);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
