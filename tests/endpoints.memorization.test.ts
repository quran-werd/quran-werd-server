/// <reference path="../src/types/express.d.ts" />
// Integration tests (round-trip with local test MongoDB) for /memorizations/*.
import "./helpers/env";
process.env.AUTH_MOCK_GOOGLE = "true";
import test, { before, after, beforeEach, mock } from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import { startTestDb, clearCollections, type TestDb } from "./helpers/testDb";
import { startHttpServer, mockGoogleToken, type TestServer } from "./helpers/http";
import app from "../src/routes";
import User from "../src/models/User";
import Memorization from "../src/models/Memorization";
import RevisionPlan from "../src/models/RevisionPlan";
import { initQuranMaps } from "../src/services/quran.service";

let db: TestDb;
let srv: TestServer;
let logStub: ReturnType<typeof mock.method>;

before(async () => {
  db = await startTestDb();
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
const signUp = async (googleId: string): Promise<Session> => {
  const res = await srv.request("POST", "/auth/google", {
    body: { idToken: mockGoogleToken({ googleId, email: `${googleId}@example.com`, name: googleId }) },
  });
  assert.equal(res.status, 200);
  return { token: res.body.data.token, userId: res.body.data.user._id };
};

const dbRanges = async (userId: string) => {
  const raw = await Memorization.collection.findOne({ userId: new mongoose.Types.ObjectId(userId) });
  if (!raw) return null;
  const out: Record<string, Array<{ rangeId: string; from: number; to: number }>> = {};
  for (const [k, v] of Object.entries(raw.ranges ?? {})) {
    out[k] = (v as any[]).map((r) => ({ rangeId: r.rangeId, from: r.from, to: r.to }));
  }
  return out;
};

const UNAUTH = { success: false, error: "Unauthorized" };

test("all memorization routes require auth", async () => {
  for (const [method, path] of [
    ["GET", "/memorizations"],
    ["POST", "/memorizations/ranges"],
    ["DELETE", "/memorizations/range/2/1/5"],
  ] as const) {
    const none = await srv.request(method, path, { body: method === "POST" ? { ranges: [] } : undefined });
    assert.equal(none.status, 401, `${method} ${path}`);
    assert.deepEqual(none.body, UNAUTH);
    const bad = await srv.request(method, path, { token: "invalid" });
    assert.equal(bad.status, 401);
  }
  assert.equal(await Memorization.countDocuments(), 0);
});

test("GET /memorizations: new user gets empty ranges (doc created)", async () => {
  const u = await signUp("m-1");
  const res = await srv.request("GET", "/memorizations", { token: u.token });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { success: true, data: { ranges: {} } });
  assert.deepEqual(await dbRanges(u.userId), {});
});

test("POST /memorizations/ranges: adds range, persists it, GET returns the same", async () => {
  const u = await signUp("m-2");
  const res = await srv.request("POST", "/memorizations/ranges", {
    token: u.token,
    body: { ranges: [{ surah: 2, from: 1, to: 5 }] },
  });
  assert.equal(res.status, 200);
  assert.equal(res.body.success, true);
  assert.equal(res.body.message, "Ranges added successfully");
  assert.deepEqual(Object.keys(res.body.data).sort(), ["changed", "planRegenerated", "ranges", "results"]);
  assert.deepEqual(res.body.data.ranges, { "2": [{ rangeId: "2:1:5", from: 1, to: 5 }] });
  assert.deepEqual(res.body.data.results, [{ surah: 2, from: 1, to: 5, merged: false }]);
  assert.equal(res.body.data.changed, true);
  assert.equal(res.body.data.planRegenerated, false);

  assert.deepEqual(await dbRanges(u.userId), { "2": [{ rangeId: "2:1:5", from: 1, to: 5 }] });
  const get = await srv.request("GET", "/memorizations", { token: u.token });
  assert.deepEqual(get.body.data.ranges, res.body.data.ranges);
});

test("POST /memorizations/ranges: merging and idempotent re-add", async () => {
  const u = await signUp("m-3");
  await srv.request("POST", "/memorizations/ranges", { token: u.token, body: { ranges: [{ surah: 2, from: 1, to: 5 }] } });
  const merged = await srv.request("POST", "/memorizations/ranges", {
    token: u.token,
    body: { ranges: [{ surah: 2, from: 6, to: 10 }, { surah: 114, from: 1, to: 6 }] },
  });
  assert.equal(merged.status, 200);
  assert.deepEqual(merged.body.data.results.map((r: any) => r.merged), [true, false]);
  assert.deepEqual(merged.body.data.ranges, {
    "2": [{ rangeId: "2:1:10", from: 1, to: 10 }],
    "114": [{ rangeId: "114:1:6", from: 1, to: 6 }],
  });

  const again = await srv.request("POST", "/memorizations/ranges", {
    token: u.token,
    body: { ranges: [{ surah: 2, from: 3, to: 4 }] },
  });
  assert.equal(again.body.data.changed, false);
  assert.deepEqual(await dbRanges(u.userId), merged.body.data.ranges);
  const get = await srv.request("GET", "/memorizations", { token: u.token });
  assert.deepEqual(get.body.data.ranges, merged.body.data.ranges);
});

test("POST /memorizations/ranges: invalid bodies -> 400, nothing saved", async () => {
  const u = await signUp("m-4");
  const cases: Array<[unknown, RegExp]> = [
    [{}, /^ranges must be a non-empty array$/],
    [{ ranges: [] }, /^ranges must be a non-empty array$/],
    [{ ranges: "2:1:5" }, /^ranges must be a non-empty array$/],
    [{ ranges: [{ surah: "2", from: 1, to: 5 }] }, /^ranges\[0\]: surah, from, and to must be numbers$/],
    [{ ranges: [{ surah: 2, from: 1 }] }, /^ranges\[0\]/],
    [{ ranges: [{ surah: 115, from: 1, to: 1 }] }, /Invalid surah number/],
    [{ ranges: [{ surah: 0, from: 1, to: 1 }] }, /Invalid surah number/],
    [{ ranges: [{ surah: 1, from: 1, to: 8 }] }, /exceeds total ayahs/],
    [{ ranges: [{ surah: 2, from: 5, to: 4 }] }, /less than or equal/],
    [{ ranges: [{ surah: 2, from: 0, to: 4 }] }, /from must be >= 1/],
    [{ ranges: [{ surah: 2, from: 1.5, to: 4 }] }, /from must be >= 1/],
  ];
  for (const [body, pattern] of cases) {
    const res = await srv.request("POST", "/memorizations/ranges", { token: u.token, body });
    assert.equal(res.status, 400, JSON.stringify(body));
    assert.equal(res.body.success, false);
    assert.match(res.body.error, pattern, JSON.stringify(body));
  }
  assert.deepEqual((await dbRanges(u.userId)) ?? {}, {});
});

test("POST /memorizations/ranges: one invalid range rejects the whole batch", async () => {
  const u = await signUp("m-5");
  const res = await srv.request("POST", "/memorizations/ranges", {
    token: u.token,
    body: { ranges: [{ surah: 2, from: 1, to: 5 }, { surah: 1, from: 1, to: 99 }] },
  });
  assert.equal(res.status, 400);
  assert.match(res.body.error, /ranges\[1\]/);
  assert.deepEqual((await dbRanges(u.userId)) ?? {}, {});
});

test("DELETE /memorizations/range/:surah/:from/:to: splits range, persists, GET matches", async () => {
  const u = await signUp("m-6");
  await srv.request("POST", "/memorizations/ranges", {
    token: u.token,
    body: { ranges: [{ surah: 2, from: 1, to: 20 }, { surah: 1, from: 1, to: 7 }] },
  });
  const res = await srv.request("DELETE", "/memorizations/range/2/5/10", { token: u.token });
  assert.equal(res.status, 200);
  assert.equal(res.body.message, "Range deleted successfully");
  assert.deepEqual(Object.keys(res.body.data).sort(), ["changed", "planRegenerated", "ranges", "results"]);
  assert.deepEqual(res.body.data.results, [{ surah: 2, from: 5, to: 10 }]);
  assert.equal(res.body.data.changed, true);
  const expected = {
    "2": [
      { rangeId: "2:1:4", from: 1, to: 4 },
      { rangeId: "2:11:20", from: 11, to: 20 },
    ],
    "1": [{ rangeId: "1:1:7", from: 1, to: 7 }],
  };
  assert.deepEqual(res.body.data.ranges, expected);
  assert.deepEqual(await dbRanges(u.userId), expected);

  const delSurah = await srv.request("DELETE", "/memorizations/range/1/1/7", { token: u.token });
  assert.equal(delSurah.body.data.changed, true);
  assert.equal(delSurah.body.data.ranges["1"], undefined);
  const stored = await dbRanges(u.userId);
  assert.equal(stored!["1"], undefined);

  const get = await srv.request("GET", "/memorizations", { token: u.token });
  assert.deepEqual(get.body.data.ranges, delSurah.body.data.ranges);
});

test("DELETE /memorizations/range: no-op delete returns changed=false; invalid params -> 400", async () => {
  const u = await signUp("m-7");
  await srv.request("POST", "/memorizations/ranges", { token: u.token, body: { ranges: [{ surah: 2, from: 1, to: 5 }] } });
  const noop = await srv.request("DELETE", "/memorizations/range/2/50/55", { token: u.token });
  assert.equal(noop.status, 200);
  assert.equal(noop.body.data.changed, false);
  assert.equal(noop.body.data.planRegenerated, false);

  for (const path of ["/memorizations/range/abc/1/5", "/memorizations/range/2/x/5", "/memorizations/range/2/1/y"]) {
    const res = await srv.request("DELETE", path, { token: u.token });
    assert.equal(res.status, 400, path);
    assert.deepEqual(res.body, { success: false, error: "Invalid range parameters" });
  }
  for (const [path, pattern] of [
    ["/memorizations/range/115/1/5", /Invalid surah number/],
    ["/memorizations/range/2/5/1", /less than or equal/],
    ["/memorizations/range/1/1/8", /exceeds total ayahs/],
    ["/memorizations/range/2/0/3", /from must be >= 1/],
  ] as const) {
    const res = await srv.request("DELETE", path, { token: u.token });
    assert.equal(res.status, 400, path);
    assert.match(res.body.error, pattern);
  }
  assert.deepEqual(await dbRanges(u.userId), { "2": [{ rangeId: "2:1:5", from: 1, to: 5 }] });
});

test("legacy memorization doc without rangeId: GET normalizes it and add/delete succeed", async () => {
  const u = await signUp("m-8");
  await Memorization.collection.insertOne({
    userId: new mongoose.Types.ObjectId(u.userId),
    ranges: { "2": [{ from: 1, to: 5 }, { from: 6, to: 8 }] },
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  const get = await srv.request("GET", "/memorizations", { token: u.token });
  assert.equal(get.status, 200);
  assert.deepEqual(get.body.data.ranges, { "2": [{ rangeId: "2:1:8", from: 1, to: 8 }] });

  const add = await srv.request("POST", "/memorizations/ranges", { token: u.token, body: { ranges: [{ surah: 3, from: 1, to: 3 }] } });
  assert.equal(add.status, 200);
  const del = await srv.request("DELETE", "/memorizations/range/2/2/3", { token: u.token });
  assert.equal(del.status, 200);
  assert.deepEqual(await dbRanges(u.userId), {
    "2": [
      { rangeId: "2:1:1", from: 1, to: 1 },
      { rangeId: "2:4:8", from: 4, to: 8 },
    ],
    "3": [{ rangeId: "3:1:3", from: 1, to: 3 }],
  });
});

test("user isolation: user B cannot see or change user A's memorizations", async () => {
  const a = await signUp("iso-mem-a");
  const b = await signUp("iso-mem-b");
  await srv.request("POST", "/memorizations/ranges", { token: a.token, body: { ranges: [{ surah: 2, from: 1, to: 10 }] } });

  const bGet = await srv.request("GET", "/memorizations", { token: b.token });
  assert.deepEqual(bGet.body.data.ranges, {});

  await srv.request("POST", "/memorizations/ranges", { token: b.token, body: { ranges: [{ surah: 5, from: 1, to: 3 }] } });
  await srv.request("DELETE", "/memorizations/range/2/1/10", { token: b.token });

  assert.deepEqual(await dbRanges(a.userId), { "2": [{ rangeId: "2:1:10", from: 1, to: 10 }] });
  assert.deepEqual(await dbRanges(b.userId), { "5": [{ rangeId: "5:1:3", from: 1, to: 3 }] });
  const aGet = await srv.request("GET", "/memorizations", { token: a.token });
  assert.deepEqual(aGet.body.data.ranges, { "2": [{ rangeId: "2:1:10", from: 1, to: 10 }] });
});

test("adding/deleting memorizations resyncs an existing revision plan (planRegenerated)", async () => {
  const u = await signUp("m-9");
  await srv.request("POST", "/memorizations/ranges", { token: u.token, body: { ranges: [{ surah: 1, from: 1, to: 7 }] } });
  const gen = await srv.request("POST", "/revision-plan/generate", { token: u.token, body: { dailyCapacity: 1 } });
  assert.equal(gen.status, 200);

  const add = await srv.request("POST", "/memorizations/ranges", { token: u.token, body: { ranges: [{ surah: 114, from: 1, to: 6 }] } });
  assert.equal(add.body.data.planRegenerated, true);
  let plan = await RevisionPlan.findOne({ userId: u.userId }).lean();
  assert.deepEqual(plan!.incompleteAwrad.map((w) => w.surah), [1, 114]);
  let planGet = await srv.request("GET", "/revision-plan", { token: u.token });
  assert.deepEqual(planGet.body.data.incompleteAwrad.map((w: any) => w.surah), [1, 114]);

  const noop = await srv.request("POST", "/memorizations/ranges", { token: u.token, body: { ranges: [{ surah: 114, from: 2, to: 3 }] } });
  assert.equal(noop.body.data.planRegenerated, false);

  const del = await srv.request("DELETE", "/memorizations/range/114/1/6", { token: u.token });
  assert.equal(del.body.data.changed, true);
  assert.equal(del.body.data.planRegenerated, true);
  plan = await RevisionPlan.findOne({ userId: u.userId }).lean();
  assert.deepEqual(plan!.incompleteAwrad.map((w) => w.surah), [1]);
  planGet = await srv.request("GET", "/revision-plan", { token: u.token });
  assert.deepEqual(planGet.body.data.incompleteAwrad.map((w: any) => w.surah), [1]);
});

test("POST /memorizations/ranges: null / non-object entries -> 400 and the server stays alive", async () => {
  const u = await signUp("m-bad-entries");
  for (const ranges of [[null], [123], ["2:1:5"], [[]], [true], [undefined], [{ surah: 2, from: 1, to: 5 }, null]]) {
    const res = await srv.request("POST", "/memorizations/ranges", { token: u.token, body: { ranges } });
    assert.equal(res.status, 400, JSON.stringify(ranges));
    assert.equal(res.body.success, false);
    assert.match(res.body.error, /^ranges\[\d+\]/);
  }
  const empty = await srv.request("POST", "/memorizations/ranges", { token: u.token, body: { ranges: [{}] } });
  assert.equal(empty.status, 400);
  assert.deepEqual(empty.body, { success: false, error: "ranges[0]: surah, from, and to must be numbers" });
  assert.deepEqual((await dbRanges(u.userId)) ?? {}, {});

  // Server still alive and working.
  assert.equal((await srv.request("GET", "/")).status, 200);
  const ok = await srv.request("POST", "/memorizations/ranges", { token: u.token, body: { ranges: [{ surah: 2, from: 1, to: 5 }] } });
  assert.equal(ok.status, 200);
  assert.deepEqual(await dbRanges(u.userId), { "2": [{ rangeId: "2:1:5", from: 1, to: 5 }] });
});
