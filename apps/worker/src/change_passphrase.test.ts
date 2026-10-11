import { describe, it, expect, beforeEach } from "vitest";
import worker from "./index";
import { createMockD1Database } from "./test-d1";
import { Env } from "./types";
import { signSession, SESSION_COOKIE_NAME } from "./auth";
import {
  createVault,
  unlockVault,
  unlockVaultWithRecoveryKey,
  changeVaultPassphrase,
} from "@televault/crypto";

describe("BUG-01: Change Passphrase Workflow & Verification", () => {
  let env: Env;
  let authCookie: string;
  const TEST_ITERS = 10_000;

  beforeEach(async () => {
    env = {
      DB: createMockD1Database(":memory:"),
      TELEGRAM_BOT_TOKEN: "123456789:ABCdefGhIJKlmNoPQRsTUVwxyZ",
      TELEGRAM_CHAT_ID: "-1001234567890",
      ACCESS_TOKEN: "test_access_token_min_32_chars_long_xyz",
      SESSION_SECRET: "test_session_secret_min_32_characters_hmac",
      ENVIRONMENT: "dev",
      TELEGRAM_API_BASE: "http://127.0.0.1:8788",
    };

    const signed = await signSession(`uid_${Date.now()}`, env.SESSION_SECRET);
    authCookie = `${SESSION_COOKIE_NAME}=${signed}`;
  });

  it("requires correct current passphrase, updates vault via API, unlocks with new passphrase, and preserves recovery key", async () => {
    const oldPassphrase = "initial-secure-passphrase-alpha";
    const newPassphrase = "updated-secure-passphrase-beta";
    const wrongOldPassphrase = "wrong-initial-passphrase";

    // 1. Create vault
    const { header: initialHeader, recoveryKeyStr } = await createVault(
      oldPassphrase,
      TEST_ITERS,
    );

    // 2. Initialize vault in D1 via PUT /api/vault
    const initRes = await worker.fetch(
      new Request("http://localhost/api/vault", {
        method: "PUT",
        headers: {
          Host: "localhost",
          Cookie: authCookie,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ header: initialHeader }),
      }),
      env,
    );
    expect(initRes.status).toBe(200);

    // 3. Attempting to change passphrase with wrong current passphrase fails
    await expect(
      changeVaultPassphrase(
        wrongOldPassphrase,
        newPassphrase,
        initialHeader,
        TEST_ITERS,
      ),
    ).rejects.toThrow(/Failed to unlock vault: invalid passphrase/);

    // 4. Changing passphrase with correct current passphrase succeeds
    const { header: rewrappedHeader, masterKey: newMK } =
      await changeVaultPassphrase(
        oldPassphrase,
        newPassphrase,
        initialHeader,
        TEST_ITERS,
      );
    expect(rewrappedHeader.rev).toBe(2);
    expect(newMK.extractable).toBe(false);

    // 5. Submit rewrap to Worker
    const rewrapRes = await worker.fetch(
      new Request("http://localhost/api/vault/rewrap", {
        method: "POST",
        headers: {
          Host: "localhost",
          Cookie: authCookie,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ header: rewrappedHeader, expectedRev: 1 }),
      }),
      env,
    );
    expect(rewrapRes.status).toBe(200);
    const rewrapData = (await rewrapRes.json()) as any;
    expect(rewrapData.rev).toBe(2);

    // 6. Fetch updated vault header from API
    const getRes = await worker.fetch(
      new Request("http://localhost/api/vault", {
        headers: { Host: "localhost", Cookie: authCookie },
      }),
      env,
    );
    expect(getRes.status).toBe(200);
    const getData = (await getRes.json()) as any;
    const serverHeader = getData.header;
    expect(serverHeader.rev).toBe(2);

    // 7. Old passphrase FAILS to unlock the updated vault
    await expect(unlockVault(oldPassphrase, serverHeader)).rejects.toThrow(
      /Failed to unlock vault/,
    );

    // 8. New passphrase SUCCEEDS to unlock the updated vault
    const { masterKey: unlockedNew } = await unlockVault(
      newPassphrase,
      serverHeader,
    );
    expect(unlockedNew).toBeDefined();

    // 9. Recovery key STILL decrypts and unlocks the master key after passphrase change!
    const { masterKey: unlockedRK } = await unlockVaultWithRecoveryKey(
      recoveryKeyStr,
      serverHeader,
    );
    expect(unlockedRK).toBeDefined();
  });
});
