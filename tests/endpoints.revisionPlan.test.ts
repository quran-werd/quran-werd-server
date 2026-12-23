/// <reference path="../src/types/express.d.ts" />
// Integration tests (round-trip with local test MongoDB) for /revision-plan/*.
import "./helpers/env";
process.env.AUTH_MOCK_GOOGLE = "true";
import test, { before, after, beforeEach, mock } from "node:test";
import assert from "node:assert/strict";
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
const signUp = async (googleId: string, ranges: Array<{ surah: number; from: number; to: number }> = [{ surah: 2, from: 1, to: 60 }]): Promise<Session> => {
  const res = await srv.request("POST", "/auth/google", {
    body: { idToken: mockGoogleToken({ googleId, email: `${googleId}@example.com`, name: googleId }) },
  });
  assert.equal(res.status, 200);
  const s = { token: res.body.data.token, userId: res.body.data.user._id };
  if (ranges.length) {
    const add = await srv.request("POST", "/memorizations/ranges", { token: s.token, body: { ranges } });
    assert.equal(add.status, 200);
  }
  return s;
};

const dbPlan = async (userId: string) => RevisionPlan.findOne({ userId }).lean();
const PLAN_KEYS = ["_id", "completedAwrad", "dailyCapacity", "incompleteAwrad", "revisionDays", "userId"];
const stripIds = (awrad: any[]) => awrad.map((w) => ({ order: w.order, surah: w.surah, range: { from: w.range.from, to: w.range.to } }));

test("all revision-plan routes require auth", async () => {
  for (const [method, path] of [
    ["GET", "/revision-plan"],
    ["POST", "/revision-plan/generate"],
    ["PUT", "/revision-plan/capacity"],
    ["GET", "/revision-plan/current"],
    ["POST", "/revision-plan/complete"],
  ] as const) {
    const res = await srv.request(method, path);
    assert.equal(res.status, 401, `${method} ${path}`);
    assert.deepEqual(res.body, { success: false, error: "Unauthorized" });
    const bad = await srv.request(method, path, { token: "bad.token.here" });
    assert.equal(bad.status, 401);
  }
});

test("GET /revision-plan without a plan -> 404", async () => {
  const u = await signUp("rp-1");
  const res = await srv.request("GET", "/revision-plan", { token: u.token });
  assert.equal(res.status, 404);
  assert.deepEqual(res.body, { success: false, error: "Plan not found" });
});

test("POST /revision-plan/generate: creates plan, persists it, GET returns identical data", async () => {
  const u = await signUp("rp-2");
  const res = await srv.request("POST", "/revision-plan/generate", {
    token: u.token,
    body: { dailyCapacity: 2, revisionDays: [6, 1, 1] },
  });
  assert.equal(res.status, 200);
  assert.equal(res.body.message, "Plan generated successfully");
  const plan = res.body.data;
  assert.deepEqual(Object.keys(plan).sort(), PLAN_KEYS);
  assert.equal(plan.userId, u.userId);
  assert.equal(plan.dailyCapacity, 2);
  assert.deepEqual(plan.revisionDays, [1, 6]);
  assert.ok(plan.incompleteAwrad.length >= 2);
  assert.deepEqual(plan.completedAwrad, []);
  for (const w of plan.incompleteAwrad) {
    assert.deepEqual(Object.keys(w).sort(), ["_id", "order", "range", "surah"]);
    assert.equal(typeof w._id, "string");
    assert.equal(typeof w.order, "number");
    assert.equal(typeof w.range.from, "number");
  }

  const stored = await dbPlan(u.userId);
  assert.ok(stored);
  assert.equal(String(stored!._id), plan._id);
  assert.equal(stored!.dailyCapacity, 2);
  assert.deepEqual([...stored!.revisionDays], [1, 6]);
  assert.deepEqual(stripIds(stored!.incompleteAwrad), stripIds(plan.incompleteAwrad));
  assert.deepEqual(stored!.incompleteAwrad.map((w) => String(w._id)), plan.incompleteAwrad.map((w: any) => w._id));

  const get = await srv.request("GET", "/revision-plan", { token: u.token });
  assert.equal(get.status, 200);
  assert.deepEqual(get.body, { success: true, data: plan });
});

test("POST /revision-plan/generate: invalid input -> 400", async () => {
  const u = await signUp("rp-3");
  for (const body of [{}, { dailyCapacity: "2" }, { dailyCapacity: null }]) {
    const res = await srv.request("POST", "/revision-plan/generate", { token: u.token, body });
    assert.equal(res.status, 400);
    assert.deepEqual(res.body, { success: false, error: "dailyCapacity is required" });
  }
  for (const dailyCapacity of [0, -1, 2.5]) {
    const res = await srv.request("POST", "/revision-plan/generate", { token: u.token, body: { dailyCapacity } });
    assert.equal(res.status, 400, String(dailyCapacity));
    assert.deepEqual(res.body, { success: false, error: "dailyCapacity must be a positive integer" });
  }
  for (const revisionDays of [[], [7], "1,2", [1.5]]) {
    const res = await srv.request("POST", "/revision-plan/generate", { token: u.token, body: { dailyCapacity: 1, revisionDays } });
    assert.equal(res.status, 400, JSON.stringify(revisionDays));
    assert.match(res.body.error, /^revisionDays/);
  }
  const noMemo = await signUp("rp-3-empty", []);
  const res = await srv.request("POST", "/revision-plan/generate", { token: noMemo.token, body: { dailyCapacity: 1 } });
  assert.equal(res.status, 400);
  assert.deepEqual(res.body, { success: false, error: "No memorized ranges found" });
  assert.equal(await RevisionPlan.countDocuments(), 0);
});

test("POST /revision-plan/generate again replaces the plan and clears completed awrad", async () => {
  const u = await signUp("rp-4");
  const first = (await srv.request("POST", "/revision-plan/generate", { token: u.token, body: { dailyCapacity: 1 } })).body.data;
  await srv.request("POST", "/revision-plan/complete", { token: u.token, body: { werdId: first.incompleteAwrad[0]._id } });
  const second = await srv.request("POST", "/revision-plan/generate", { token: u.token, body: { dailyCapacity: 3 } });
  assert.equal(second.status, 200);
  assert.equal(second.body.data._id, first._id);
  assert.equal(second.body.data.dailyCapacity, 3);
  assert.deepEqual(second.body.data.completedAwrad, []);
  assert.deepEqual(second.body.data.revisionDays, [0, 1, 2, 3, 4, 5, 6]);
  const stored = await dbPlan(u.userId);
  assert.equal(stored!.completedAwrad.length, 0);
  assert.equal(stored!.dailyCapacity, 3);
  assert.equal(await RevisionPlan.countDocuments({ userId: u.userId }), 1);
  const get = await srv.request("GET", "/revision-plan", { token: u.token });
  assert.deepEqual(get.body.data, second.body.data);
});

test("PUT /revision-plan/capacity: updates settings, keeps completed, persists, GET matches", async () => {
  const u = await signUp("rp-5");
  const plan = (await srv.request("POST", "/revision-plan/generate", { token: u.token, body: { dailyCapacity: 1 } })).body.data;
  const done = await srv.request("POST", "/revision-plan/complete", { token: u.token, body: { werdId: plan.incompleteAwrad[0]._id } });
  assert.equal(done.status, 200);

  const res = await srv.request("PUT", "/revision-plan/capacity", {
    token: u.token,
    body: { dailyCapacity: 4, revisionDays: [5, 2] },
  });
  assert.equal(res.status, 200);
  assert.equal(res.body.message, "Capacity updated and plan regenerated");
  assert.deepEqual(Object.keys(res.body.data).sort(), PLAN_KEYS);
  assert.equal(res.body.data.dailyCapacity, 4);
  assert.deepEqual(res.body.data.revisionDays, [2, 5]);
  assert.equal(res.body.data.completedAwrad.length, 1);
  assert.equal(res.body.data.completedAwrad[0]._id, done.body.data.werd._id);
  assert.ok(res.body.data.incompleteAwrad.length < plan.incompleteAwrad.length - 1);

  const stored = await dbPlan(u.userId);
  assert.equal(stored!.dailyCapacity, 4);
  assert.deepEqual([...stored!.revisionDays], [2, 5]);
  assert.equal(stored!.completedAwrad.length, 1);
  assert.deepEqual(stripIds(stored!.incompleteAwrad), stripIds(res.body.data.incompleteAwrad));

  const get = await srv.request("GET", "/revision-plan", { token: u.token });
  assert.deepEqual(get.body.data, res.body.data);
});

test("PUT /revision-plan/capacity: errors (no plan 404, bad input)", async () => {
  const u = await signUp("rp-6");
  const none = await srv.request("PUT", "/revision-plan/capacity", { token: u.token, body: { dailyCapacity: 2 } });
  assert.equal(none.status, 404);
  assert.deepEqual(none.body, { success: false, error: "Plan not found" });

  await srv.request("POST", "/revision-plan/generate", { token: u.token, body: { dailyCapacity: 1 } });
  const missing = await srv.request("PUT", "/revision-plan/capacity", { token: u.token, body: {} });
  assert.equal(missing.status, 400);
  assert.deepEqual(missing.body, { success: false, error: "dailyCapacity is required" });
  const badDays = await srv.request("PUT", "/revision-plan/capacity", { token: u.token, body: { dailyCapacity: 2, revisionDays: [9] } });
  assert.equal(badDays.status, 400);
  for (const body of [{}, { dailyCapacity: "3" }, { dailyCapacity: null }, { dailyCapacity: -1 }, { dailyCapacity: 1.5 }]) {
    const res = await srv.request("PUT", "/revision-plan/capacity", { token: u.token, body });
    assert.equal(res.status, 400, JSON.stringify(body));
    assert.equal(res.body.success, false);
  }
  const badCap = await srv.request("PUT", "/revision-plan/capacity", { token: u.token, body: { dailyCapacity: 0 } });
  assert.equal(badCap.status, 400);
  assert.deepEqual(badCap.body, { success: false, error: "dailyCapacity must be a positive integer" });
  const stored = await dbPlan(u.userId);
  assert.equal(stored!.dailyCapacity, 1);
});

test("GET /revision-plan/current: no-plan, active, completed today, finished", async () => {
  const u = await signUp("rp-7", [{ surah: 2, from: 1, to: 30 }]);
  const none = await srv.request("GET", "/revision-plan/current", { token: u.token });
  assert.equal(none.status, 200);
  assert.deepEqual(none.body.data, {
    revisionDays: [0, 1, 2, 3, 4, 5, 6],
    current: null,
    next: null,
    planStatus: "no-plan",
  });

  const plan = (await srv.request("POST", "/revision-plan/generate", { token: u.token, body: { dailyCapacity: 1, revisionDays: [1, 4] } })).body.data;
  assert.ok(plan.incompleteAwrad.length >= 3);
  const active = await srv.request("GET", "/revision-plan/current", { token: u.token });
  assert.equal(active.status, 200);
  assert.deepEqual(Object.keys(active.body.data).sort(), ["current", "next", "planStatus", "revisionDays"]);
  assert.equal(active.body.data.planStatus, "active");
  assert.deepEqual(active.body.data.revisionDays, [1, 4]);
  assert.deepEqual(active.body.data.current, { werd: plan.incompleteAwrad[0], isCompleted: false });
  assert.deepEqual(active.body.data.next, plan.incompleteAwrad[1]);

  const done = await srv.request("POST", "/revision-plan/complete", { token: u.token, body: { werdId: plan.incompleteAwrad[0]._id } });
  const afterDone = await srv.request("GET", "/revision-plan/current", { token: u.token });
  assert.equal(afterDone.body.data.current.isCompleted, true);
  assert.deepEqual(afterDone.body.data.current.werd, done.body.data.werd);
  assert.deepEqual(afterDone.body.data.next, plan.incompleteAwrad[1]);

  let guard = 0;
  for (;;) {
    const p = (await srv.request("GET", "/revision-plan", { token: u.token })).body.data;
    if (p.incompleteAwrad.length === 0 || guard++ > 50) break;
    await srv.request("POST", "/revision-plan/complete", { token: u.token, body: { werdId: p.incompleteAwrad[0]._id } });
  }
  const finished = await srv.request("GET", "/revision-plan/current", { token: u.token });
  assert.equal(finished.body.data.planStatus, "finished");
  assert.equal(finished.body.data.next, null);
});

test("POST /revision-plan/complete: completes front werd, persists, GET reflects it", async () => {
  const u = await signUp("rp-8");
  const plan = (await srv.request("POST", "/revision-plan/generate", { token: u.token, body: { dailyCapacity: 1 } })).body.data;
  const front = plan.incompleteAwrad[0];
  const res = await srv.request("POST", "/revision-plan/complete", { token: u.token, body: { werdId: front._id } });
  assert.equal(res.status, 200);
  assert.equal(res.body.message, "Werd marked as completed");
  assert.deepEqual(Object.keys(res.body.data).sort(), ["alreadyCompleted", "status", "werd"]);
  assert.equal(res.body.data.status, "completed");
  assert.equal(res.body.data.alreadyCompleted, false);
  assert.deepEqual(Object.keys(res.body.data.werd).sort(), ["_id", "completedAt", "order", "range", "surah"]);
  assert.equal(res.body.data.werd.order, front.order);
  assert.deepEqual(res.body.data.werd.range, front.range);

  const stored = await dbPlan(u.userId);
  assert.equal(stored!.completedAwrad.length, 1);
  assert.equal(String(stored!.completedAwrad[0]._id), res.body.data.werd._id);
  assert.equal(stored!.completedAwrad[0].completedAt.toISOString(), res.body.data.werd.completedAt);
  assert.equal(stored!.incompleteAwrad.length, plan.incompleteAwrad.length - 1);
  assert.equal(String(stored!.incompleteAwrad[0]._id), plan.incompleteAwrad[1]._id);

  const get = await srv.request("GET", "/revision-plan", { token: u.token });
  assert.deepEqual(get.body.data.completedAwrad, [res.body.data.werd]);
  assert.deepEqual(get.body.data.incompleteAwrad, plan.incompleteAwrad.slice(1));
});

test("POST /revision-plan/complete: retry semantics and errors", async () => {
  const u = await signUp("rp-9");
  const noPlan = await srv.request("POST", "/revision-plan/complete", { token: u.token, body: { werdId: "abc" } });
  assert.equal(noPlan.status, 404);
  assert.deepEqual(noPlan.body, { success: false, error: "Plan not found" });

  const plan = (await srv.request("POST", "/revision-plan/generate", { token: u.token, body: { dailyCapacity: 1 } })).body.data;
  for (const body of [{}, { werdId: 5 }, { werdId: "" }]) {
    const res = await srv.request("POST", "/revision-plan/complete", { token: u.token, body });
    assert.equal(res.status, 400);
    assert.deepEqual(res.body, { success: false, error: "werdId is required" });
  }
  const notFront = await srv.request("POST", "/revision-plan/complete", { token: u.token, body: { werdId: plan.incompleteAwrad[1]._id } });
  assert.equal(notFront.status, 404);
  assert.deepEqual(notFront.body, { success: false, error: "Werd not found" });

  const front = plan.incompleteAwrad[0];
  const done = await srv.request("POST", "/revision-plan/complete", { token: u.token, body: { werdId: front._id } });
  const retryWithCompletedId = await srv.request("POST", "/revision-plan/complete", { token: u.token, body: { werdId: done.body.data.werd._id } });
  assert.equal(retryWithCompletedId.status, 200);
  assert.equal(retryWithCompletedId.body.data.alreadyCompleted, true);
  assert.equal(retryWithCompletedId.body.message, "Werd already completed");

  // Retrying with the ORIGINAL werd id is idempotent too.
  assert.equal(done.body.data.werd._id, front._id);
  const retryWithOriginalId = await srv.request("POST", "/revision-plan/complete", { token: u.token, body: { werdId: front._id } });
  assert.equal(retryWithOriginalId.status, 200);
  assert.equal(retryWithOriginalId.body.data.alreadyCompleted, true);
  assert.deepEqual(retryWithOriginalId.body.data.werd, done.body.data.werd);

  const stored = await dbPlan(u.userId);
  assert.equal(stored!.completedAwrad.length, 1);
  assert.equal(String(stored!.completedAwrad[0]._id), front._id);

  // An earlier completed werd can also be retried after later ones are done.
  const second = (await srv.request("GET", "/revision-plan", { token: u.token })).body.data.incompleteAwrad[0];
  await srv.request("POST", "/revision-plan/complete", { token: u.token, body: { werdId: second._id } });
  const retryFirst = await srv.request("POST", "/revision-plan/complete", { token: u.token, body: { werdId: front._id } });
  assert.equal(retryFirst.status, 200);
  assert.equal(retryFirst.body.data.alreadyCompleted, true);
  assert.equal((await dbPlan(u.userId))!.completedAwrad.length, 2);

  // GET endpoints still return the persisted state.
  const current = await srv.request("GET", "/revision-plan/current", { token: u.token });
  assert.equal(current.status, 200);
  assert.equal(current.body.data.current.isCompleted, true);
  assert.equal(current.body.data.current.werd._id, second._id);
});

test("user isolation: user B cannot see or modify user A's plan", async () => {
  const a = await signUp("iso-rp-a");
  const b = await signUp("iso-rp-b");
  const planA = (await srv.request("POST", "/revision-plan/generate", { token: a.token, body: { dailyCapacity: 1 } })).body.data;

  const bGet = await srv.request("GET", "/revision-plan", { token: b.token });
  assert.equal(bGet.status, 404);
  const bComplete = await srv.request("POST", "/revision-plan/complete", { token: b.token, body: { werdId: planA.incompleteAwrad[0]._id } });
  assert.equal(bComplete.status, 404);
  const bCap = await srv.request("PUT", "/revision-plan/capacity", { token: b.token, body: { dailyCapacity: 9 } });
  assert.equal(bCap.status, 404);

  await srv.request("POST", "/revision-plan/generate", { token: b.token, body: { dailyCapacity: 5 } });
  const bTryCompleteA = await srv.request("POST", "/revision-plan/complete", { token: b.token, body: { werdId: planA.incompleteAwrad[0]._id } });
  assert.equal(bTryCompleteA.status, 404);

  const storedA = await dbPlan(a.userId);
  assert.equal(storedA!.dailyCapacity, 1);
  assert.equal(storedA!.completedAwrad.length, 0);
  assert.equal(storedA!.incompleteAwrad.length, planA.incompleteAwrad.length);
  const aGet = await srv.request("GET", "/revision-plan", { token: a.token });
  assert.deepEqual(aGet.body.data, planA);
});
