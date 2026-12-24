/// <reference path="../src/types/express.d.ts" />
import "./helpers/env";
import test, { before, after, mock } from "node:test";
import assert from "node:assert/strict";
import jwt from "jsonwebtoken";
import mongoose from "mongoose";
import { OAuth2Client } from "google-auth-library";
import { generateToken, verifyAccessToken } from "../src/services/jwt.service";
import { verifyGoogleIdToken } from "../src/services/googleAuth.service";
import {
  initQuranMaps,
  AYAH_MAP,
  SURAH_MAP,
  PAGE_MAP,
} from "../src/services/quran.service";
import { connectDb } from "../src/services/mongoose.service";
import { SURAH_AYAH_COUNTS } from "../src/utils/quranMetadata";
import { startTestDb, assertLocalUri, type TestDb } from "./helpers/testDb";
import { mockGoogleToken } from "./helpers/http";

const SECRET = process.env.JWT_SECRET!;

// ---------- jwt.service ----------
test("jwt: generated token verifies and carries user_id, iat and a 7-day expiry", () => {
  const token = generateToken("user-123");
  const payload = verifyAccessToken(token);
  assert.ok(payload);
  assert.equal(payload!.user_id, "user-123");
  assert.equal(typeof payload!.iat, "number");
  const decoded = jwt.decode(token) as { exp: number; iat: number };
  assert.equal(decoded.exp - decoded.iat, 7 * 24 * 3600);
  assert.equal((jwt.decode(token, { complete: true }) as any).header.alg, "HS256");
});

test("jwt: token signed with another secret is rejected", () => {
  const foreign = jwt.sign({ user_id: "x" }, "some-other-secret");
  assert.equal(verifyAccessToken(foreign), null);
});

test("jwt: tampered token is rejected", () => {
  const token = generateToken("user-123");
  const [h, p, s] = token.split(".");
  const forgedPayload = Buffer.from(JSON.stringify({ user_id: "attacker" })).toString("base64url");
  assert.equal(verifyAccessToken(`${h}.${forgedPayload}.${s}`), null);
  const flipped = s.slice(0, -2) + (s.endsWith("AA") ? "BB" : "AA");
  assert.equal(verifyAccessToken(`${h}.${p}.${flipped}`), null);
});

test("jwt: expired token is rejected", () => {
  const expired = jwt.sign({ user_id: "x" }, SECRET, { expiresIn: -10 });
  assert.equal(verifyAccessToken(expired), null);
});

test("jwt: garbage and empty strings are rejected", () => {
  for (const bad of ["", "abc", "a.b.c", "null", "Bearer x"]) {
    assert.equal(verifyAccessToken(bad), null);
  }
});

test("jwt: unsigned (alg=none) token is rejected", () => {
  const none = jwt.sign({ user_id: "x" }, "", { algorithm: "none" });
  assert.equal(verifyAccessToken(none), null);
});

// ---------- googleAuth.service ----------
const savedMockFlag = process.env.AUTH_MOCK_GOOGLE;
after(() => {
  if (savedMockFlag === undefined) delete process.env.AUTH_MOCK_GOOGLE;
  else process.env.AUTH_MOCK_GOOGLE = savedMockFlag;
  mock.restoreAll();
});

test("google mock: valid mock token returns the payload (name falls back to email)", async () => {
  process.env.AUTH_MOCK_GOOGLE = "true";
  assert.deepEqual(
    await verifyGoogleIdToken(mockGoogleToken({ googleId: "g1", email: "a@example.com", name: "Ali" })),
    { googleId: "g1", email: "a@example.com", name: "Ali" },
  );
  assert.deepEqual(
    await verifyGoogleIdToken(mockGoogleToken({ googleId: "g2", email: "b@example.com" })),
    { googleId: "g2", email: "b@example.com", name: "b@example.com" },
  );
});

test("google mock: invalid base64/JSON or missing googleId/email returns null", async () => {
  process.env.AUTH_MOCK_GOOGLE = "true";
  assert.equal(await verifyGoogleIdToken("mock:%%%not-json%%%"), null);
  assert.equal(await verifyGoogleIdToken("mock:" + Buffer.from("[1,2]").toString("base64")), null);
  assert.equal(await verifyGoogleIdToken(mockGoogleToken({ email: "a@example.com" })), null);
  assert.equal(await verifyGoogleIdToken(mockGoogleToken({ googleId: "g1" })), null);
  assert.equal(await verifyGoogleIdToken("mock:"), null);
});

test("google mock: mock tokens are NOT accepted when AUTH_MOCK_GOOGLE is not 'true'", async () => {
  const token = mockGoogleToken({ googleId: "g1", email: "a@example.com" });
  const stub = mock.method(OAuth2Client.prototype, "verifyIdToken", async () => {
    throw new Error("invalid token");
  });
  try {
    for (const flag of [undefined, "false", "1", "TRUE"]) {
      if (flag === undefined) delete process.env.AUTH_MOCK_GOOGLE;
      else process.env.AUTH_MOCK_GOOGLE = flag;
      assert.equal(await verifyGoogleIdToken(token), null, `flag=${flag}`);
    }
    assert.equal(stub.mock.callCount(), 4);
  } finally {
    stub.mock.restore();
  }
});

test("google real: valid ticket payload is mapped to googleId/email/name", async () => {
  delete process.env.AUTH_MOCK_GOOGLE;
  const stub = mock.method(OAuth2Client.prototype, "verifyIdToken", async () => ({
    getPayload: () => ({ sub: "sub-1", email: "real@example.com", email_verified: true, name: "Real Name" }),
  }));
  try {
    assert.deepEqual(await verifyGoogleIdToken("real-token"), {
      googleId: "sub-1",
      email: "real@example.com",
      name: "Real Name",
    });
    const args = stub.mock.calls[0].arguments[0] as { idToken: string };
    assert.equal(args.idToken, "real-token");
  } finally {
    stub.mock.restore();
  }
});

test("google real: missing name falls back to email", async () => {
  const stub = mock.method(OAuth2Client.prototype, "verifyIdToken", async () => ({
    getPayload: () => ({ sub: "sub-2", email: "n@example.com", email_verified: true }),
  }));
  try {
    assert.deepEqual(await verifyGoogleIdToken("t"), {
      googleId: "sub-2",
      email: "n@example.com",
      name: "n@example.com",
    });
  } finally {
    stub.mock.restore();
  }
});

test("google real: null/incomplete payload returns null", async () => {
  for (const payload of [undefined, {}, { sub: "s" }, { email: "e@example.com" }]) {
    const stub = mock.method(OAuth2Client.prototype, "verifyIdToken", async () => ({
      getPayload: () => payload,
    }));
    try {
      assert.equal(await verifyGoogleIdToken("t"), null);
    } finally {
      stub.mock.restore();
    }
  }
});

test("google real: verification error returns null (no throw)", async () => {
  const stub = mock.method(OAuth2Client.prototype, "verifyIdToken", async () => {
    throw new Error("Wrong recipient");
  });
  try {
    assert.equal(await verifyGoogleIdToken("t"), null);
  } finally {
    stub.mock.restore();
  }
});

// ---------- quran.service (offline cache) ----------
before(async () => {
  await initQuranMaps();
});

test("quran maps: loaded from committed cache with 114 surahs, 6236 ayat, 604 pages", async () => {
  await initQuranMaps(); // idempotent
  assert.equal(Object.keys(SURAH_MAP).length, 114);
  assert.equal(Object.keys(AYAH_MAP).length, 6236);
  assert.equal(Object.keys(PAGE_MAP).length, 604);
});

test("quran maps: surah metadata matches ayah counts and page boundaries", () => {
  for (let s = 1; s <= 114; s++) {
    const meta = SURAH_MAP[s];
    assert.equal(meta.surah, s);
    assert.equal(meta.ayahCount, SURAH_AYAH_COUNTS[s], `surah ${s}`);
    assert.ok(meta.type === "meccan" || meta.type === "medinan");
    assert.ok(meta.startPage >= 1 && meta.endPage <= 604 && meta.startPage <= meta.endPage);
    assert.equal(AYAH_MAP[`${s}:1`].page, meta.startPage);
    assert.equal(AYAH_MAP[`${s}:${meta.ayahCount}`].page, meta.endPage);
  }
  assert.equal(SURAH_MAP[1].startPage, 1);
  assert.equal(SURAH_MAP[114].endPage, 604);
});

test("quran maps: ayah pages never go backwards and every page is covered", () => {
  const seen = new Set<number>();
  for (let s = 1; s <= 114; s++) {
    let prev = 0;
    for (let a = 1; a <= SURAH_AYAH_COUNTS[s]; a++) {
      const m = AYAH_MAP[`${s}:${a}`];
      assert.ok(m, `${s}:${a}`);
      assert.equal(m.surah, s);
      assert.equal(m.ayah, a);
      assert.ok(m.page >= prev);
      prev = m.page;
      seen.add(m.page);
    }
  }
  assert.equal(seen.size, 604);
  for (let p = 1; p <= 604; p++) {
    const ranges = PAGE_MAP[p];
    assert.ok(ranges.length >= 1);
    for (const r of ranges) assert.ok(r.start <= r.end);
  }
  assert.deepEqual(PAGE_MAP[604].map((r) => r.surah), [112, 113, 114]);
});

// ---------- mongoose.service ----------
test("mongoose.service: connectDb connects to the local test DB", async () => {
  const db: TestDb = await startTestDb();
  try {
    assertLocalUri(db.uri);
    await mongoose.disconnect();
    process.env.MONGODB_URI = db.uri;
    await connectDb();
    const deadline = Date.now() + 10000;
    while (mongoose.connection.readyState !== 1 && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 50));
    }
    assert.equal(mongoose.connection.readyState, 1);
    assert.equal(await mongoose.connection.db!.admin().ping().then((r) => r.ok), 1);
  } finally {
    delete process.env.MONGODB_URI;
    await db.stop();
  }
});

test("mongoose.service: connectDb with an unreachable local port logs and rejects", async () => {
  await mongoose.disconnect();
  const errors: unknown[][] = [];
  const stub = mock.method(console, "error", (...args: unknown[]) => {
    errors.push(args);
  });
  const logStub = mock.method(console, "log", () => {});
  try {
    process.env.MONGODB_URI = "mongodb://127.0.0.1:1/unreachable?serverSelectionTimeoutMS=500";
    await assert.rejects(connectDb());
    const deadline = Date.now() + 10000;
    while (errors.length === 0 && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 50));
    }
    assert.ok(errors.length >= 1);
    assert.match(String(errors[0][0]), /MongoDB connection failed/);
  } finally {
    delete process.env.MONGODB_URI;
    stub.mock.restore();
    logStub.mock.restore();
    await mongoose.disconnect();
  }
});
