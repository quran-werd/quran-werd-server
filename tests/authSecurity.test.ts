/// <reference path="../src/types/express.d.ts" />
import "./helpers/env";
process.env.AUTH_MOCK_GOOGLE = "true";
import test, { before, after, beforeEach, mock } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import jwt from "jsonwebtoken";
import mongoose from "mongoose";
import { OAuth2Client } from "google-auth-library";
import { startTestDb, clearCollections, type TestDb } from "./helpers/testDb";
import { startHttpServer, mockGoogleToken, type TestServer } from "./helpers/http";
import app from "../src/routes";
import { initQuranMaps } from "../src/services/quran.service";
import User from "../src/models/User";
import Memorization from "../src/models/Memorization";
import RevisionPlan from "../src/models/RevisionPlan";
import { verifyGoogleIdToken, isUpstreamAuthError } from "../src/services/googleAuth.service";
import { generateToken, verifyAccessToken } from "../src/services/jwt.service";
import {
  getJwtSecret,
  validateStartupEnv,
} from "../src/config/env";
import { HttpError } from "../src/utils/httpError";

let db: TestDb;
let srv: TestServer;

before(async () => {
  db = await startTestDb();
  await initQuranMaps();
  srv = await startHttpServer(app);
  await Promise.all([User.init(), Memorization.init(), RevisionPlan.init()]);
});
after(async () => {
  await srv.close();
  await db.stop();
  mock.restoreAll();
});
beforeEach(async () => {
  await clearCollections();
  process.env.AUTH_MOCK_GOOGLE = "true";
});

const withEnv = (vars: Record<string, string | undefined>, fn: () => void) => {
  const saved: Record<string, string | undefined> = {};
  for (const k of Object.keys(vars)) saved[k] = process.env[k];
  for (const [k, v] of Object.entries(vars)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  try {
    fn();
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
};

const realMode = async <T>(fn: () => Promise<T>): Promise<T> => {
  const saved = process.env.AUTH_MOCK_GOOGLE;
  delete process.env.AUTH_MOCK_GOOGLE;
  try {
    return await fn();
  } finally {
    if (saved !== undefined) process.env.AUTH_MOCK_GOOGLE = saved;
  }
};

const stubVerify = (impl: () => Promise<unknown>) =>
  mock.method(OAuth2Client.prototype, "verifyIdToken", impl);

// ======================= C2: Google verification =======================
test("google real: audience passed to verifyIdToken is the configured client id", async () => {
  const stub = stubVerify(async () => ({
    getPayload: () => ({ sub: "s", email: "e@example.com", email_verified: true }),
  }));
  try {
    await realMode(() => verifyGoogleIdToken("tok"));
    const args = stub.mock.calls[0].arguments[0] as { audience?: string };
    assert.equal(args.audience, "test-google-client-id");
  } finally {
    stub.mock.restore();
  }
});

test("google real: missing GOOGLE_CLIENT_ID fails with 500 config error and never calls Google", async () => {
  const stub = stubVerify(async () => ({ getPayload: () => ({}) }));
  try {
    for (const value of [undefined, "", "   "]) {
      const saved = process.env.GOOGLE_CLIENT_ID;
      if (value === undefined) delete process.env.GOOGLE_CLIENT_ID;
      else process.env.GOOGLE_CLIENT_ID = value;
      try {
        await assert.rejects(realMode(() => verifyGoogleIdToken("tok")), (err: unknown) => {
          assert.ok(err instanceof HttpError);
          assert.equal((err as HttpError).status, 500);
          return true;
        });
      } finally {
        process.env.GOOGLE_CLIENT_ID = saved;
      }
    }
    assert.equal(stub.mock.callCount(), 0);
  } finally {
    stub.mock.restore();
  }
});

test("POST /auth/google: missing GOOGLE_CLIENT_ID -> 500 JSON, nothing persisted", async () => {
  const savedMock = process.env.AUTH_MOCK_GOOGLE;
  const savedId = process.env.GOOGLE_CLIENT_ID;
  delete process.env.AUTH_MOCK_GOOGLE;
  delete process.env.GOOGLE_CLIENT_ID;
  const errStub = mock.method(console, "error", () => {});
  try {
    const res = await srv.request("POST", "/auth/google", { body: { idToken: "real-token" } });
    assert.equal(res.status, 500);
    assert.deepEqual(res.body, { success: false, error: "Authentication is not configured" });
    assert.equal(await User.countDocuments(), 0);
  } finally {
    errStub.mock.restore();
    process.env.AUTH_MOCK_GOOGLE = savedMock;
    process.env.GOOGLE_CLIENT_ID = savedId;
  }
});

test("google real: email_verified false or missing -> rejected (null)", async () => {
  for (const email_verified of [false, undefined, "true", 1]) {
    const stub = stubVerify(async () => ({
      getPayload: () => ({ sub: "s", email: "e@example.com", email_verified }),
    }));
    try {
      assert.equal(await realMode(() => verifyGoogleIdToken("tok")), null, String(email_verified));
    } finally {
      stub.mock.restore();
    }
  }
});

test("POST /auth/google: unverified email -> 401 and no user created", async () => {
  const stub = stubVerify(async () => ({
    getPayload: () => ({ sub: "s-unv", email: "u@example.com", email_verified: false }),
  }));
  try {
    const res = await realMode(() =>
      srv.request("POST", "/auth/google", { body: { idToken: "tok" } }),
    );
    assert.equal(res.status, 401);
    assert.deepEqual(res.body, { success: false, error: "Invalid Google token" });
    assert.equal(await User.countDocuments(), 0);
  } finally {
    stub.mock.restore();
  }
});

test("google real: invalid/expired/wrong-audience errors -> null (401)", async () => {
  for (const message of ["Wrong recipient, payload audience != requiredAudience", "Token used too late", "Invalid token signature"]) {
    const stub = stubVerify(async () => {
      throw new Error(message);
    });
    try {
      assert.equal(await realMode(() => verifyGoogleIdToken("tok")), null);
    } finally {
      stub.mock.restore();
    }
  }
});

test("isUpstreamAuthError distinguishes network/5xx failures from token errors", () => {
  assert.equal(isUpstreamAuthError(Object.assign(new Error("x"), { code: "ECONNRESET" })), true);
  assert.equal(isUpstreamAuthError(Object.assign(new Error("x"), { code: "ETIMEDOUT" })), true);
  assert.equal(isUpstreamAuthError(Object.assign(new Error("x"), { code: "ENOTFOUND" })), true);
  assert.equal(isUpstreamAuthError(Object.assign(new Error("x"), { code: "EAI_AGAIN" })), true);
  assert.equal(isUpstreamAuthError(new TypeError("fetch failed")), true);
  assert.equal(isUpstreamAuthError(Object.assign(new Error("x"), { response: { status: 503 } })), true);
  assert.equal(isUpstreamAuthError(Object.assign(new Error("outer"), { cause: { code: "ECONNRESET" } })), true);
  assert.equal(isUpstreamAuthError(new Error("Wrong recipient")), false);
  assert.equal(isUpstreamAuthError(Object.assign(new Error("x"), { response: { status: 400 } })), false);
});

test("POST /auth/google: Google network failure / 5xx -> 503 plain sentence", async () => {
  const failures = [
    Object.assign(new Error("connect ECONNRESET"), { code: "ECONNRESET" }),
    new TypeError("fetch failed"),
    Object.assign(new Error("request failed"), { response: { status: 502 } }),
  ];
  for (const failure of failures) {
    const stub = stubVerify(async () => {
      throw failure;
    });
    try {
      const res = await realMode(() =>
        srv.request("POST", "/auth/google", { body: { idToken: "tok" } }),
      );
      assert.equal(res.status, 503, failure.message);
      assert.deepEqual(res.body, {
        success: false,
        error: "Authentication service is temporarily unavailable",
      });
    } finally {
      stub.mock.restore();
    }
  }
  assert.equal(await User.countDocuments(), 0);
});

test("POST /auth/google: invalid real token -> 401", async () => {
  const stub = stubVerify(async () => {
    throw new Error("Invalid token signature");
  });
  try {
    const res = await realMode(() =>
      srv.request("POST", "/auth/google", { body: { idToken: "bad" } }),
    );
    assert.equal(res.status, 401);
    assert.deepEqual(res.body, { success: false, error: "Invalid Google token" });
  } finally {
    stub.mock.restore();
  }
});

// ======================= C3: mock mode =======================
test("mock auth: non-string, empty or blank googleId/email are rejected", async () => {
  const bad = [
    { googleId: { $ne: null }, email: "a@example.com" },
    { googleId: 123, email: "a@example.com" },
    { googleId: "", email: "a@example.com" },
    { googleId: "   ", email: "a@example.com" },
    { googleId: "g", email: { x: 1 } },
    { googleId: "g", email: "  " },
  ];
  for (const payload of bad) {
    assert.equal(await verifyGoogleIdToken(mockGoogleToken(payload)), null, JSON.stringify(payload));
  }
  assert.deepEqual(
    await verifyGoogleIdToken(mockGoogleToken({ googleId: " g1 ", email: " a@example.com " })),
    { googleId: "g1", email: "a@example.com", name: "a@example.com" },
  );
});

test("mock auth: blocked when NODE_ENV=production even if AUTH_MOCK_GOOGLE=true", async () => {
  const token = mockGoogleToken({ googleId: "g-prod", email: "p@example.com" });
  const stub = stubVerify(async () => {
    throw new Error("Invalid token signature");
  });
  const saved = process.env.NODE_ENV;
  process.env.NODE_ENV = "production";
  try {
    assert.equal(await verifyGoogleIdToken(token), null);
    assert.equal(stub.mock.callCount(), 1); // went to real verification, not mock
  } finally {
    process.env.NODE_ENV = saved;
    stub.mock.restore();
  }
});

test("startup guard: production refuses AUTH_MOCK_GOOGLE=true and missing GOOGLE_CLIENT_ID", () => {
  withEnv({ NODE_ENV: "production", AUTH_MOCK_GOOGLE: "true", JWT_SECRET: "x".repeat(40), GOOGLE_CLIENT_ID: "id" }, () => {
    assert.throws(() => validateStartupEnv(), /AUTH_MOCK_GOOGLE/);
  });
  withEnv({ NODE_ENV: "production", AUTH_MOCK_GOOGLE: undefined, JWT_SECRET: "x".repeat(40), GOOGLE_CLIENT_ID: undefined }, () => {
    assert.throws(() => validateStartupEnv(), /GOOGLE_CLIENT_ID/);
  });
  withEnv({ NODE_ENV: "production", AUTH_MOCK_GOOGLE: undefined, JWT_SECRET: "x".repeat(40), GOOGLE_CLIENT_ID: "id" }, () => {
    assert.doesNotThrow(() => validateStartupEnv());
  });
  // Non-production: mock allowed, client id not required at startup.
  withEnv({ NODE_ENV: "development", AUTH_MOCK_GOOGLE: "true", JWT_SECRET: "short", GOOGLE_CLIENT_ID: undefined }, () => {
    assert.doesNotThrow(() => validateStartupEnv());
  });
});

// ======================= H3: JWT =======================
test("JWT secret: missing/blank throws; short secret throws only in production", () => {
  withEnv({ JWT_SECRET: undefined, JWT_SECRET_KEY: undefined, NODE_ENV: "test" }, () => {
    assert.throws(() => getJwtSecret(), /JWT_SECRET is not set/);
  });
  withEnv({ JWT_SECRET: "   ", JWT_SECRET_KEY: undefined, NODE_ENV: "test" }, () => {
    assert.throws(() => getJwtSecret(), /JWT_SECRET is not set/);
  });
  withEnv({ JWT_SECRET: "short-secret", NODE_ENV: "production" }, () => {
    assert.throws(() => getJwtSecret(), /at least 32/);
  });
  withEnv({ JWT_SECRET: "short-secret", NODE_ENV: "test" }, () => {
    assert.equal(getJwtSecret(), "short-secret");
  });
  withEnv({ JWT_SECRET: "y".repeat(32), NODE_ENV: "production" }, () => {
    assert.equal(getJwtSecret(), "y".repeat(32));
  });
});

test("jwt.service refuses to load without JWT_SECRET (subprocess)", () => {
  const run = (env: Record<string, string>) =>
    spawnSync(
      process.execPath,
      ["--require", "ts-node/register", "-e", "require('./src/services/jwt.service')"],
      {
        cwd: process.cwd(),
        env: { ...process.env, JWT_SECRET: "", JWT_SECRET_KEY: "", DOTENV_CONFIG_PATH: "/nonexistent-qw-env", ...env },
        encoding: "utf8",
      },
    );
  const missing = run({ NODE_ENV: "test" });
  assert.notEqual(missing.status, 0);
  assert.match(missing.stderr, /JWT_SECRET is not set/);

  const weak = run({ NODE_ENV: "production", JWT_SECRET: "too-short" });
  assert.notEqual(weak.status, 0);
  assert.match(weak.stderr, /at least 32/);

  const ok = run({ NODE_ENV: "production", JWT_SECRET: "z".repeat(48) });
  assert.equal(ok.status, 0, ok.stderr);
});

test("JWT: signed with HS256; alg=none and other algorithms are rejected", () => {
  const token = generateToken("user-1");
  assert.equal((jwt.decode(token, { complete: true }) as any).header.alg, "HS256");
  assert.equal(verifyAccessToken(token)?.user_id, "user-1");

  const none = jwt.sign({ user_id: "user-1" }, "", { algorithm: "none" });
  assert.equal(verifyAccessToken(none), null);

  const hs512 = jwt.sign({ user_id: "user-1" }, process.env.JWT_SECRET!, { algorithm: "HS512" });
  assert.equal(verifyAccessToken(hs512), null);
});

test("JWT: existing HS256 tokens without iss/aud (and without tv) are still accepted", async () => {
  const user = await User.create({ name: "Legacy", email: "legacy@example.com", googleId: "legacy" });
  const legacy = jwt.sign({ user_id: user.id }, process.env.JWT_SECRET!, { algorithm: "HS256", expiresIn: "7d" });
  assert.equal(verifyAccessToken(legacy)?.user_id, user.id);
  const res = await srv.request("GET", "/auth/me", { token: legacy });
  assert.equal(res.status, 200);
  assert.equal(res.body.data._id, user.id);
});

// ======================= H6: DELETE /auth/me =======================
const signUp = async (googleId: string) => {
  const res = await srv.request("POST", "/auth/google", {
    body: { idToken: mockGoogleToken({ googleId, email: googleId + "@example.com", name: googleId }) },
  });
  assert.equal(res.status, 200);
  return res.body.data as { token: string; user: { _id: string } };
};

const seedData = async (token: string) => {
  assert.equal((await srv.request("POST", "/memorizations/ranges", { token, body: { ranges: [{ surah: 2, from: 1, to: 20 }] } })).status, 200);
  assert.equal((await srv.request("POST", "/revision-plan/generate", { token, body: { dailyCapacity: 1 } })).status, 200);
};

test("DELETE /auth/me requires auth", async () => {
  const res = await srv.request("DELETE", "/auth/me");
  assert.equal(res.status, 401);
  assert.deepEqual(res.body, { success: false, error: "Unauthorized" });
});

test("DELETE /auth/me deletes the user and all owned data, keeps other users, old token -> 401", async () => {
  const a = await signUp("del-a");
  const b = await signUp("del-b");
  await seedData(a.token);
  await seedData(b.token);
  const aId = new mongoose.Types.ObjectId(a.user._id);
  assert.equal(await Memorization.countDocuments({ userId: aId }), 1);
  assert.equal(await RevisionPlan.countDocuments({ userId: aId }), 1);

  const res = await srv.request("DELETE", "/auth/me", { token: a.token });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { success: true, data: null, message: "Account deleted successfully" });

  assert.equal(await User.countDocuments({ _id: aId }), 0);
  assert.equal(await Memorization.countDocuments({ userId: aId }), 0);
  assert.equal(await RevisionPlan.countDocuments({ userId: aId }), 0);

  // Isolation: user B untouched.
  const bId = new mongoose.Types.ObjectId(b.user._id);
  assert.equal(await User.countDocuments({ _id: bId }), 1);
  assert.equal(await Memorization.countDocuments({ userId: bId }), 1);
  assert.equal(await RevisionPlan.countDocuments({ userId: bId }), 1);
  assert.equal((await srv.request("GET", "/auth/me", { token: b.token })).status, 200);

  // Old token of deleted user is rejected everywhere.
  for (const [method, path] of [
    ["GET", "/auth/me"],
    ["DELETE", "/auth/me"],
    ["GET", "/memorizations"],
    ["GET", "/revision-plan"],
    ["POST", "/auth/logout"],
  ] as const) {
    const r = await srv.request(method, path, { token: a.token });
    assert.equal(r.status, 401, method + " " + path);
  }

  // Signing in again with the same Google account creates a fresh account.
  const again = await signUp("del-a");
  assert.notEqual(again.user._id, a.user._id);
  const mem = await srv.request("GET", "/memorizations", { token: again.token });
  assert.deepEqual(mem.body.data.ranges, {});
});

test("DELETE /auth/me works for a user with no memorizations or plan", async () => {
  const u = await signUp("del-empty");
  const res = await srv.request("DELETE", "/auth/me", { token: u.token });
  assert.equal(res.status, 200);
  assert.equal(await User.countDocuments(), 0);
});
