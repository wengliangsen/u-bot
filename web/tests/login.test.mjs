import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ApiError } from "../src/api/client.ts";
import {
  LOGIN_USERNAME_MAX_LENGTH,
  classifyLoginErrorField,
  formatLoginError,
  validateLoginCredentials,
} from "../src/lib/login.ts";
import {
  DEFAULT_PALETTE,
  PALETTE_IDS,
  PALETTE_OPTIONS,
  PALETTE_STORAGE_KEY,
  applyPalette,
  initPalette,
  isPaletteId,
  resolvePalette,
} from "../src/lib/palette.ts";

describe("validateLoginCredentials", () => {
  it("trims valid username while preserving exact password characters", () => {
    assert.deepEqual(validateLoginCredentials("  operator  ", " secret pass "), {
      ok: true,
      username: "operator",
      password: " secret pass ",
    });

    const maxUser = "a".repeat(LOGIN_USERNAME_MAX_LENGTH);
    assert.deepEqual(validateLoginCredentials(` ${maxUser} `, "pw"), {
      ok: true,
      username: maxUser,
      password: "pw",
    });
  });

  it("rejects empty or whitespace-only usernames", () => {
    for (const raw of ["", "   ", "\t\n"]) {
      const result = validateLoginCredentials(raw, "password123");
      assert.equal(result.ok, false);
      assert.equal(result.field, "username");
      assert.match(result.error, /用户名/);
    }
  });

  it("rejects usernames exceeding 64 characters after trimming", () => {
    const result = validateLoginCredentials("x".repeat(LOGIN_USERNAME_MAX_LENGTH + 1), "pw");
    assert.equal(result.ok, false);
    assert.equal(result.field, "username");
    assert.match(result.error, /64/);
  });

  it("rejects empty passwords", () => {
    const result = validateLoginCredentials("admin", "");
    assert.equal(result.ok, false);
    assert.equal(result.field, "password");
    assert.match(result.error, /密码/);
  });

  it("rejects NUL control bytes in username or password with field attribution", () => {
    const badUser = validateLoginCredentials("ad\u0000min", "pw");
    assert.equal(badUser.ok, false);
    assert.equal(badUser.field, "username");
    assert.match(badUser.error, /非法/);

    const badPass = validateLoginCredentials("admin", "p\u0000w");
    assert.equal(badPass.ok, false);
    assert.equal(badPass.field, "password");
    assert.match(badPass.error, /非法/);
  });
});

describe("formatLoginError & classifyLoginErrorField", () => {
  it("formats ApiError with error_code and message and classifies 4xx vs 5xx/network", () => {
    const err = new ApiError(401, "INVALID_CREDENTIALS", "Invalid username or password");
    assert.equal(formatLoginError(err), "[INVALID_CREDENTIALS] Invalid username or password");
    assert.equal(classifyLoginErrorField(err), "credentials");
    assert.equal(
      classifyLoginErrorField(new ApiError(503, "SERVICE_UNAVAILABLE", "Unavailable")),
      "network",
    );
  });

  it("returns backend unreachable fallback for non-ApiError failures", () => {
    assert.equal(formatLoginError(new TypeError("fetch failed")), "无法连接到 u-bot 后端服务");
    assert.equal(formatLoginError("unexpected"), "无法连接到 u-bot 后端服务");
    assert.equal(classifyLoginErrorField(new TypeError("fetch failed")), "network");
  });
});

describe("palette contract for LoginPage inheritance", () => {
  it("uses ubot.palette storage key and exposes all 4 palettes with emerald default", () => {
    assert.equal(PALETTE_STORAGE_KEY, "ubot.palette");
    assert.equal(DEFAULT_PALETTE, "emerald");
    assert.deepEqual([...PALETTE_IDS], ["emerald", "dragon", "fig", "lemon"]);
    assert.deepEqual(
      PALETTE_OPTIONS.map((item) => item.id),
      ["emerald", "dragon", "fig", "lemon"],
    );
  });

  it("resolves valid palette ids and falls back to emerald for unknown values", () => {
    assert.equal(isPaletteId("dragon"), true);
    assert.equal(isPaletteId("unknown"), false);
    assert.equal(resolvePalette("fig"), "fig");
    assert.equal(resolvePalette("lemon"), "lemon");
    assert.equal(resolvePalette(null), "emerald");
    assert.equal(resolvePalette("invalid"), "emerald");
  });

  it("safely runs initPalette and applyPalette outside browser DOM without throwing", () => {
    assert.equal(initPalette(), "emerald");
    assert.equal(applyPalette("dragon"), "dragon");
  });
});
