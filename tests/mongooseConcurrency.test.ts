/// <reference path="../src/types/express.d.ts" />
// Mongoose best practices & concurrency: DB startup config, atomic upserts,
// lost-update prevention, concurrent completion, and resync failure reporting.
import "./helpers/env";
process.env.AUTH_MOCK_GOOGLE = "true";

import test, { before, after, beforeEach, mock } from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import { startTestDb, clearCollections, assertLocalUri, type TestDb } from "./helpers/testDb";
import { startHttpServer, mockGoogleToken, type TestServer } from "./helpers/http";
import app from "../src/routes";
import User from "../src/models/User";
import Memorization from "../src/models/Memorization";
import RevisionPlan from "../src/models/RevisionPlan";
import { initQuranMaps } from "../src/services/quran.service";
import { authenticateWithGoogle } from "../src/services/auth.service";
import { addRanges, getOrCreateMemorization } from "../src/services/memorization.service";
import { completeWerd } from "../src/services/revisionPlan.service";
import { connectDb, getMongoUri, DB_CONNECT_OPTIONS } from "../src/services/mongoose.service";

let db: TestDb;
let srv: TestServer;
let logStub: ReturnType<typeof mock.method>;

before(async () => {
  db = await startTestDb();
  assertLocalUri(db.uri);
  await initQuranMaps();
  logStub = mock.method(console, "log", () => {});
  srv = await startHttpServer(app);
  await Promise.all([User.init(), Memorization.init(), RevisionPlan.init()]);
});
after(async () => {
  await srv.close();
  logStub.mock.restore();
  await db.stop();
});
beforeEach(async () => {
  await clearCollections();
});

type Session = { token: string; userId: string };
const login = async (googleId: string): Promise<Session> => {
  const res = await srv.request("POST", "/auth/google", {
    body: { idToken: mockGoogleToken({ googleId, email: googleId + "@example.com", name: googleId }) },
  });
  assert.equal(res.status, 200);
  return { token: res.body.data.token, userId: res.body.data.user._id };
};
const add = (s: Session, ranges: Array<{ surah: number; from: number; to: number }>) =>
  srv.request("POST", "/memorizations/ranges", { token: s.token, body: { ranges } });

const rawMem = async (userId: string) =>
  Memorization.collection.findOne({ userId: new mongoose.Types.ObjectId(userId) });

// ---------- H2: DB config ----------
test("DB config: missing/blank MONGODB_URI is rejected with a message that has no secrets", async () => {
  const prev = process.env.MONGODB_URI;
  try {
    for (const bad of [undefined, "", "   "]) {
      if (bad === undefined) delete process.env.MONGODB_URI;
      else process.env.MONGODB_URI = bad;
      assert.throws(() => getMongoUri(), /^Error: MONGODB_URI is not set$/);
      await assert.rejects(connectDb(), /MONGODB_URI is not set/);
    }
  } finally {
    if (prev === undefined) delete process.env.MONGODB_URI;
    else process.env.MONGODB_URI = prev;
  }
});

test("DB config: sensible pool and timeout options", () => {
  assert.equal(DB_CONNECT_OPTIONS.serverSelectionTimeoutMS, 10000);
  assert.equal(DB_CONNECT_OPTIONS.socketTimeoutMS, 45000);
  assert.equal(DB_CONNECT_OPTIONS.maxPoolSize, 10);
});

test("DB config: failed connection rejects, logs failure, and never prints the URI credentials", async () => {
  await mongoose.disconnect();
  const errors: string[] = [];
  const errStub = mock.method(console, "error", (...args: unknown[]) => {
    errors.push(args.map(String).join(" "));
  });
  const secret = "sup3rSecretPw";
  try {
    process.env.MONGODB_URI =
      "mongodb://user:" + secret + "@127.0.0.1:1/unreachable?serverSelectionTimeoutMS=500";
    await assert.rejects(connectDb());
    assert.ok(errors.some((e) => /MongoDB connection failed/.test(e)));
    assert.ok(errors.every((e) => !e.includes(secret)));
  } finally {
    delete process.env.MONGODB_URI;
    errStub.mock.restore();
    await mongoose.disconnect();
    await mongoose.connect(db.uri);
  }
});

// ---------- H7: atomic get-or-create ----------
test("concurrent Google logins for the same new user create exactly one User, no E11000", async () => {
  const body = { idToken: mockGoogleToken({ googleId: "race-user", email: "race@example.com", name: "Race" }) };
  const results = await Promise.all(
    Array.from({ length: 8 }, () => srv.request("POST", "/auth/google", { body })),
  );
  for (const r of results) assert.equal(r.status, 200, r.text);
  const ids = new Set(results.map((r) => r.body.data.user._id));
  assert.equal(ids.size, 1);
  assert.equal(await User.countDocuments({ googleId: "race-user" }), 1);

  const direct = await Promise.all(
    Array.from({ length: 8 }, () => authenticateWithGoogle(mockGoogleToken({ googleId: "race-user-2", email: "r2@example.com", name: "R2" }))),
  );
  assert.equal(new Set(direct.map((d) => d!.user._id)).size, 1);
  assert.equal(await User.countDocuments({ googleId: "race-user-2" }), 1);
});

test("returning Google login keeps the chosen name and structured fields, syncs only email", async () => {
  const s = await login("ret-1");
  await User.updateOne(
    { _id: s.userId },
    { $set: { name: "Chosen bin Father", firstName: "Chosen", fatherName: "Father", lineage: "bin" } },
  );
  const res = await srv.request("POST", "/auth/google", {
    body: { idToken: mockGoogleToken({ googleId: "ret-1", email: "new-mail@example.com", name: "Google Name" }) },
  });
  assert.equal(res.status, 200);
  const u = await User.findById(s.userId).lean();
  assert.equal(u!.name, "Chosen bin Father");
  assert.equal(u!.firstName, "Chosen");
  assert.equal(u!.fatherName, "Father");
  assert.equal(u!.lineage, "bin");
  assert.equal(u!.email, "new-mail@example.com");
});

test("concurrent GET/POST /memorizations for a brand-new user: no E11000, single doc", async () => {
  const s = await login("race-mem");
  assert.equal(await Memorization.countDocuments({ userId: s.userId }), 0);
  const results = await Promise.all([
    srv.request("GET", "/memorizations", { token: s.token }),
    add(s, [{ surah: 2, from: 1, to: 5 }]),
    srv.request("GET", "/memorizations", { token: s.token }),
    add(s, [{ surah: 3, from: 1, to: 5 }]),
    srv.request("GET", "/memorizations", { token: s.token }),
    getOrCreateMemorization(s.userId).then(() => ({ status: 200, text: "" })),
  ]);
  for (const r of results) assert.equal(r.status, 200, r.text);
  assert.equal(await Memorization.countDocuments({ userId: s.userId }), 1);
  const stored = await rawMem(s.userId);
  assert.deepEqual(Object.keys(stored!.ranges ?? {}).sort(), ["2", "3"]);
});

// ---------- H7: lost updates ----------
test("two concurrent POST /memorizations/ranges adding different surahs: both survive", async () => {
  for (let round = 0; round < 5; round++) {
    await clearCollections();
    const s = await login("race-add-" + round);
    await add(s, [{ surah: 1, from: 1, to: 7 }]);
    const [a, b] = await Promise.all([
      add(s, [{ surah: 2, from: 1, to: 5 }]),
      add(s, [{ surah: 3, from: 1, to: 5 }]),
    ]);
    assert.equal(a.status, 200, a.text);
    assert.equal(b.status, 200, b.text);
    const stored = await rawMem(s.userId);
    assert.deepEqual(Object.keys(stored!.ranges ?? {}).sort(), ["1", "2", "3"], "round " + round);
  }
});

test("concurrent add and delete on different surahs: both changes survive", async () => {
  const s = await login("race-del");
  await add(s, [{ surah: 2, from: 1, to: 10 }, { surah: 4, from: 1, to: 10 }]);
  const [a, d] = await Promise.all([
    add(s, [{ surah: 3, from: 1, to: 5 }]),
    srv.request("DELETE", "/memorizations/range/2/1/10", { token: s.token }),
  ]);
  assert.equal(a.status, 200, a.text);
  assert.equal(d.status, 200, d.text);
  const stored = await rawMem(s.userId);
  assert.deepEqual(Object.keys(stored!.ranges ?? {}).sort(), ["3", "4"]);
});

test("service-level: stale read is retried instead of overwriting a concurrent write", async () => {
  const s = await login("race-stale");
  await add(s, [{ surah: 1, from: 1, to: 7 }]);
  // Force the interleaving deterministically: pause the first writer right
  // after it has read the document, let the second writer commit, then resume.
  const original = Memorization.findOneAndUpdate.bind(Memorization);
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  let firstCall = true;
  const stub = mock.method(Memorization, "findOneAndUpdate", function (this: unknown, ...args: unknown[]) {
    if (firstCall && (args[1] as any)?.$set?.ranges) {
      firstCall = false;
      return gate.then(() => (original as any)(...args));
    }
    return (original as any)(...args);
  } as any);
  try {
    const slow = addRanges(s.userId, [{ surah: 2, from: 1, to: 5 }]);
    await new Promise((r) => setTimeout(r, 50));
    await addRanges(s.userId, [{ surah: 3, from: 1, to: 5 }]);
    release();
    await slow;
  } finally {
    stub.mock.restore();
  }
  const stored = await rawMem(s.userId);
  assert.deepEqual(Object.keys(stored!.ranges ?? {}).sort(), ["1", "2", "3"]);
});

// ---------- H7: concurrent complete ----------
test("two concurrent POST /revision-plan/complete for the same werdId: completed once, false + true", async () => {
  for (let round = 0; round < 5; round++) {
    await clearCollections();
    const s = await login("race-complete-" + round);
    await add(s, [{ surah: 2, from: 1, to: 60 }]);
    const gen = await srv.request("POST", "/revision-plan/generate", { token: s.token, body: { dailyCapacity: 2 } });
    assert.equal(gen.status, 200);
    const werdId = gen.body.data.incompleteAwrad[0]._id;
    const incompleteBefore = gen.body.data.incompleteAwrad.length;

    const [a, b] = await Promise.all([
      srv.request("POST", "/revision-plan/complete", { token: s.token, body: { werdId } }),
      srv.request("POST", "/revision-plan/complete", { token: s.token, body: { werdId } }),
    ]);
    assert.equal(a.status, 200, a.text);
    assert.equal(b.status, 200, b.text);
    assert.deepEqual(
      [a.body.data.alreadyCompleted, b.body.data.alreadyCompleted].sort(),
      [false, true],
      "round " + round,
    );
    assert.equal(a.body.data.werd._id, werdId);
    assert.equal(b.body.data.werd._id, werdId);

    const stored = await RevisionPlan.findOne({ userId: s.userId }).lean();
    assert.equal(stored!.completedAwrad.filter((w) => String(w._id) === werdId).length, 1);
    assert.equal(stored!.completedAwrad.length, 1);
    assert.equal(stored!.incompleteAwrad.filter((w) => String(w._id) === werdId).length, 0);
    assert.equal(stored!.incompleteAwrad.length, incompleteBefore - 1);
  }
});

test("completeWerd: concurrent completion at service level is idempotent", async () => {
  const s = await login("race-complete-svc");
  await add(s, [{ surah: 2, from: 1, to: 60 }]);
  const gen = await srv.request("POST", "/revision-plan/generate", { token: s.token, body: { dailyCapacity: 2 } });
  const werdId = gen.body.data.incompleteAwrad[0]._id;
  const results = await Promise.all([
    completeWerd(s.userId, werdId),
    completeWerd(s.userId, werdId),
    completeWerd(s.userId, werdId),
  ]);
  assert.equal(results.filter((r) => !r.alreadyCompleted).length, 1);
  const stored = await RevisionPlan.findOne({ userId: s.userId }).lean();
  assert.equal(stored!.completedAwrad.length, 1);
});

test("completeWerd: unknown werd still 404, sequential retry still idempotent", async () => {
  const s = await login("complete-seq");
  await add(s, [{ surah: 2, from: 1, to: 60 }]);
  const gen = await srv.request("POST", "/revision-plan/generate", { token: s.token, body: { dailyCapacity: 2 } });
  const werdId = gen.body.data.incompleteAwrad[0]._id;
  const first = await srv.request("POST", "/revision-plan/complete", { token: s.token, body: { werdId } });
  assert.equal(first.body.data.alreadyCompleted, false);
  const again = await srv.request("POST", "/revision-plan/complete", { token: s.token, body: { werdId } });
  assert.equal(again.status, 200);
  assert.equal(again.body.data.alreadyCompleted, true);
  const unknown = await srv.request("POST", "/revision-plan/complete", {
    token: s.token,
    body: { werdId: new mongoose.Types.ObjectId().toString() },
  });
  assert.equal(unknown.status, 404);
});

// ---------- H7: resync failure ----------
test("failed plan resync after add/delete: ranges saved, 200 with planRegenerated false and planSyncFailed true, error logged", async () => {
  const s = await login("resync-fail");
  await add(s, [{ surah: 2, from: 1, to: 60 }]);
  const gen = await srv.request("POST", "/revision-plan/generate", { token: s.token, body: { dailyCapacity: 2 } });
  assert.equal(gen.status, 200);

  const errors: string[] = [];
  const errStub = mock.method(console, "error", (...args: unknown[]) => {
    errors.push(args.map(String).join(" "));
  });
  const saveStub = mock.method(RevisionPlan.prototype, "save", async () => {
    throw new Error("simulated resync failure");
  });
  try {
    const a = await add(s, [{ surah: 3, from: 1, to: 10 }]);
    assert.equal(a.status, 200, a.text);
assert.equal(a.body.data.changed, true);
    assert.equal(a.body.data.planRegenerated, false);
    assert.equal(a.body.data.planSyncFailed, true);
    assert.deepEqual(Object.keys(a.body.data.ranges).sort(), ["2", "3"]);

    const d = await srv.request("DELETE", "/memorizations/range/2/1/10", { token: s.token });
    assert.equal(d.status, 200, d.text);
assert.equal(d.body.data.changed, true);
    assert.equal(d.body.data.planRegenerated, false);
    assert.equal(d.body.data.planSyncFailed, true);
  } finally {
    saveStub.mock.restore();
    errStub.mock.restore();
  }
  assert.equal(errors.filter((e) => /resync .* failed/.test(e)).length, 2);
  const stored = await rawMem(s.userId);
  assert.deepEqual(Object.keys(stored!.ranges ?? {}).sort(), ["2", "3"]);

  // Success path keeps the exact old shape (no planSyncFailed key).
  const ok = await add(s, [{ surah: 4, from: 1, to: 10 }]);
  assert.equal(ok.status, 200);
  assert.equal(ok.body.data.planRegenerated, true);
  assert.deepEqual(Object.keys(ok.body.data).sort(), ["changed", "planRegenerated", "ranges", "results"]);
});
