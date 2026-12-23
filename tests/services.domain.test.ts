/// <reference path="../src/types/express.d.ts" />
import "./helpers/env";
import test, { before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import { startTestDb, clearCollections, type TestDb } from "./helpers/testDb";
import { mockGoogleToken } from "./helpers/http";
import User from "../src/models/User";
import Memorization from "../src/models/Memorization";
import RevisionPlan from "../src/models/RevisionPlan";
import { initQuranMaps } from "../src/services/quran.service";
import { verifyAccessToken } from "../src/services/jwt.service";
import {
  toPublicUser,
  authenticateWithGoogle,
  getUserById,
  updateUserName,
} from "../src/services/auth.service";
import { parseNameUpdate } from "../src/utils/profileName";
import * as Memo from "../src/services/memorization.service";
import * as Plan from "../src/services/revisionPlan.service";

let db: TestDb;
const oid = () => new mongoose.Types.ObjectId().toString();

before(async () => {
  process.env.AUTH_MOCK_GOOGLE = "true";
  db = await startTestDb();
  await initQuranMaps();
  await Promise.all([User.init(), Memorization.init(), RevisionPlan.init()]);
});
after(async () => {
  await db.stop();
});
beforeEach(async () => {
  await clearCollections();
});

const nameUpdate = (body: unknown) => {
  const parsed = parseNameUpdate(body);
  assert.ok(parsed.ok);
  return (parsed as { ok: true; update: import("../src/utils/profileName").NameUpdate }).update;
};

// ======================= auth.service =======================
test("toPublicUser exposes only public fields and null for missing name parts", async () => {
  const u = await User.create({ name: "Ali", email: "ali@example.com", googleId: "g-ali" });
  const pub = toPublicUser(u);
  assert.deepEqual(Object.keys(pub).sort(), [
    "_id", "createdAt", "email", "fatherName", "firstName", "lineage", "name",
  ]);
  assert.equal(pub._id, u.id);
  assert.equal(pub.firstName, null);
  assert.equal(pub.fatherName, null);
  assert.equal(pub.lineage, null);
  assert.equal(pub.createdAt, u.createdAt.toISOString());
  assert.equal((pub as Record<string, unknown>).googleId, undefined);
});

test("authenticateWithGoogle creates a new user and returns a JWT for it", async () => {
  const res = await authenticateWithGoogle(
    mockGoogleToken({ googleId: "g-new", email: "new@example.com", name: "New User" }),
  );
  assert.ok(res);
  assert.equal(res!.user.email, "new@example.com");
  assert.equal(res!.user.name, "New User");
  assert.equal(verifyAccessToken(res!.token)?.user_id, res!.user._id);
  const stored = await User.findOne({ googleId: "g-new" });
  assert.ok(stored);
  assert.equal(stored!.email, "new@example.com");
  assert.equal(await User.countDocuments(), 1);
});

test("authenticateWithGoogle returns the same user for a returning login", async () => {
  const token = mockGoogleToken({ googleId: "g-r", email: "r@example.com", name: "R" });
  const first = await authenticateWithGoogle(token);
  const second = await authenticateWithGoogle(token);
  assert.equal(first!.user._id, second!.user._id);
  assert.equal(await User.countDocuments(), 1);
});

test("authenticateWithGoogle syncs a changed email but keeps the chosen name", async () => {
  await authenticateWithGoogle(mockGoogleToken({ googleId: "g-e", email: "old@example.com", name: "Google Name" }));
  const u = await User.findOne({ googleId: "g-e" });
  await updateUserName(u!.id, nameUpdate({ firstName: "أسامة", lineage: "bin", fatherName: "محمد" }));
  const res = await authenticateWithGoogle(
    mockGoogleToken({ googleId: "g-e", email: "changed@example.com", name: "Google Name 2" }),
  );
  assert.equal(res!.user.email, "changed@example.com");
  assert.equal(res!.user.name, "أسامة بن محمد");
  const stored = await User.findById(u!.id);
  assert.equal(stored!.email, "changed@example.com");
  assert.equal(stored!.firstName, "أسامة");
});

test("authenticateWithGoogle returns null for an invalid token and creates nothing", async () => {
  assert.equal(await authenticateWithGoogle("mock:garbage%%%"), null);
  assert.equal(await authenticateWithGoogle("not-a-token"), null);
  assert.equal(await User.countDocuments(), 0);
});

test("getUserById returns the public user, null when missing", async () => {
  const u = await User.create({ name: "A", email: "x@example.com", googleId: "gx" });
  assert.equal((await getUserById(u.id))!.email, "x@example.com");
  assert.equal(await getUserById(oid()), null);
});

test("updateUserName saves structured parts and composes name (persisted)", async () => {
  const u = await User.create({ name: "Old", email: "p@example.com", googleId: "gp" });
  const res = await updateUserName(u.id, nameUpdate({ firstName: "شهد", lineage: "bint", fatherName: "أحمد" }));
  assert.equal(res!.name, "شهد بنت أحمد");
  assert.equal(res!.firstName, "شهد");
  assert.equal(res!.lineage, "bint");
  assert.equal(res!.fatherName, "أحمد");
  const stored = await User.findById(u.id);
  assert.equal(stored!.name, "شهد بنت أحمد");
  assert.equal(stored!.lineage, "bint");
});

test("updateUserName with first name only composes just the first name", async () => {
  const u = await User.create({ name: "Old", email: "p2@example.com", googleId: "gp2" });
  const res = await updateUserName(u.id, nameUpdate({ firstName: "أسامة" }));
  assert.equal(res!.name, "أسامة");
  assert.equal(res!.lineage, "bin");
  assert.equal(res!.fatherName, "");
});

test("updateUserName legacy plain name clears the structured parts", async () => {
  const u = await User.create({ name: "Old", email: "p3@example.com", googleId: "gp3" });
  await updateUserName(u.id, nameUpdate({ firstName: "أسامة", fatherName: "محمد" }));
  const res = await updateUserName(u.id, nameUpdate({ name: "Legacy Name" }));
  assert.equal(res!.name, "Legacy Name");
  assert.equal(res!.firstName, null);
  const raw = await User.collection.findOne({ _id: u._id as any });
  assert.equal(raw!.firstName, undefined);
  assert.equal(raw!.fatherName, undefined);
  assert.equal(raw!.lineage, undefined);
});

test("updateUserName returns null for unknown user; schema rejects over-long part", async () => {
  assert.equal(await updateUserName(oid(), nameUpdate({ name: "X" })), null);
  const u = await User.create({ name: "Old", email: "p4@example.com", googleId: "gp4" });
  await assert.rejects(
    updateUserName(u.id, {
      kind: "parts",
      parts: { firstName: "a".repeat(31), lineage: "bin", fatherName: "" },
      name: "a".repeat(31),
    }),
  );
});

// ======================= memorization.service =======================
test("getOrCreateMemorization creates once and reuses", async () => {
  const userId = oid();
  const a = await Memo.getOrCreateMemorization(userId);
  const b = await Memo.getOrCreateMemorization(userId);
  assert.equal(a.id, b.id);
  assert.equal(await Memorization.countDocuments(), 1);
});

test("getMemorizations for a new user is empty and creates the doc", async () => {
  const userId = oid();
  assert.deepEqual(await Memo.getMemorizations(userId), { ranges: {} });
  assert.equal(await Memorization.countDocuments({ userId }), 1);
});

test("addRanges adds, merges overlapping/adjacent ranges, and reports merged/changed", async () => {
  const userId = oid();
  const first = await Memo.addRanges(userId, [{ surah: 2, from: 1, to: 5 }]);
  assert.equal(first.changed, true);
  assert.deepEqual(first.results, [{ surah: 2, from: 1, to: 5, merged: false }]);
  assert.deepEqual(first.ranges, { "2": [{ rangeId: "2:1:5", from: 1, to: 5 }] });

  const disjoint = await Memo.addRanges(userId, [{ surah: 2, from: 10, to: 12 }]);
  assert.equal(disjoint.results[0].merged, false);
  assert.equal(disjoint.ranges["2"].length, 2);

  const merged = await Memo.addRanges(userId, [{ surah: 2, from: 6, to: 9 }]);
  assert.equal(merged.results[0].merged, true);
  assert.equal(merged.changed, true);
  assert.deepEqual(merged.ranges["2"], [{ rangeId: "2:1:12", from: 1, to: 12 }]);

  const stored = await Memorization.findOne({ userId });
  assert.deepEqual((stored!.ranges as Map<string, unknown[]>).get("2")!.map((r: any) => ({ rangeId: r.rangeId, from: r.from, to: r.to })), [
    { rangeId: "2:1:12", from: 1, to: 12 },
  ]);
});

test("addRanges with an already-memorized range is a no-op (changed=false)", async () => {
  const userId = oid();
  await Memo.addRanges(userId, [{ surah: 3, from: 1, to: 20 }]);
  const again = await Memo.addRanges(userId, [{ surah: 3, from: 5, to: 10 }]);
  assert.equal(again.changed, false);
  assert.equal(again.results[0].merged, true);
  assert.deepEqual(again.ranges["3"], [{ rangeId: "3:1:20", from: 1, to: 20 }]);
});

test("addRanges handles several ranges across surahs in one call", async () => {
  const userId = oid();
  const res = await Memo.addRanges(userId, [
    { surah: 114, from: 1, to: 6 },
    { surah: 1, from: 1, to: 7 },
    { surah: 2, from: 1, to: 5 },
    { surah: 2, from: 4, to: 10 },
  ]);
  assert.equal(res.changed, true);
  assert.deepEqual(res.results.map((r) => r.merged), [false, false, false, true]);
  assert.deepEqual(Object.keys(res.ranges).sort(), ["1", "114", "2"]);
  assert.deepEqual(res.ranges["2"], [{ rangeId: "2:1:10", from: 1, to: 10 }]);
});

test("addRanges rejects invalid ranges without saving", async () => {
  const userId = oid();
  await assert.rejects(Memo.addRanges(userId, [{ surah: 1, from: 1, to: 8 }]), /exceeds total ayahs/);
  await assert.rejects(Memo.addRanges(userId, [{ surah: 115, from: 1, to: 1 }]), /Invalid surah/);
  await assert.rejects(Memo.addRanges(userId, [{ surah: 2, from: 5, to: 4 }]), /less than or equal/);
  await assert.rejects(Memo.addRanges(userId, [{ surah: 2, from: 0, to: 4 }]), /from must be >= 1/);
  await assert.rejects(Memo.addRanges(userId, [{ surah: 2.5, from: 1, to: 4 }]), /Invalid surah/);
  assert.equal(await Memorization.countDocuments(), 0);
});

test("deleteRange trims, splits, removes whole ranges and drops empty surahs", async () => {
  const userId = oid();
  await Memo.addRanges(userId, [{ surah: 2, from: 1, to: 20 }, { surah: 1, from: 1, to: 7 }]);

  const split = await Memo.deleteRange(userId, 2, 5, 10);
  assert.equal(split.changed, true);
  assert.deepEqual(split.ranges["2"], [
    { rangeId: "2:1:4", from: 1, to: 4 },
    { rangeId: "2:11:20", from: 11, to: 20 },
  ]);
  assert.deepEqual(split.results, [{ surah: 2, from: 5, to: 10 }]);

  const all = await Memo.deleteRange(userId, 1, 1, 7);
  assert.equal(all.changed, true);
  assert.equal(all.ranges["1"], undefined);

  const stored = await Memorization.findOne({ userId });
  const obj = Object.fromEntries((stored!.ranges as Map<string, unknown>).entries());
  assert.deepEqual(Object.keys(obj), ["2"]);
});

test("deleteRange that removes nothing is a no-op (changed=false)", async () => {
  const userId = oid();
  await Memo.addRanges(userId, [{ surah: 2, from: 1, to: 5 }]);
  const res = await Memo.deleteRange(userId, 2, 10, 12);
  assert.equal(res.changed, false);
  assert.deepEqual(res.ranges["2"], [{ rangeId: "2:1:5", from: 1, to: 5 }]);
  const none = await Memo.deleteRange(oid(), 2, 1, 2);
  assert.equal(none.changed, false);
  await assert.rejects(Memo.deleteRange(userId, 2, 1, 999), /exceeds/);
});

test("legacy memorization docs without rangeId are normalized on read and can be saved", async () => {
  const userId = new mongoose.Types.ObjectId();
  await Memorization.collection.insertOne({
    userId,
    ranges: { "2": [{ from: 1, to: 5 }, { from: 4, to: 8 }, { from: 20, to: 22 }], "999x": [{ from: 1, to: 2 }] },
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  const got = await Memo.getMemorizations(userId.toString());
  assert.deepEqual(got.ranges, {
    "2": [
      { rangeId: "2:1:8", from: 1, to: 8 },
      { rangeId: "2:20:22", from: 20, to: 22 },
    ],
  });
  const added = await Memo.addRanges(userId.toString(), [{ surah: 2, from: 9, to: 9 }]);
  assert.deepEqual(added.ranges["2"][0], { rangeId: "2:1:9", from: 1, to: 9 });
  const deleted = await Memo.deleteRange(userId.toString(), 2, 21, 21);
  assert.equal(deleted.changed, true);
});

test("getAllRangesFlat flattens and sorts by surah then from", () => {
  assert.deepEqual(
    Memo.getAllRangesFlat({
      "3": [{ rangeId: "3:5:6", from: 5, to: 6 }],
      "2": [
        { rangeId: "2:10:12", from: 10, to: 12 },
        { rangeId: "2:1:2", from: 1, to: 2 },
      ],
    }),
    [
      { surah: 2, from: 1, to: 2 },
      { surah: 2, from: 10, to: 12 },
      { surah: 3, from: 5, to: 6 },
    ],
  );
  assert.deepEqual(Memo.getAllRangesFlat({}), []);
});

test("memorizations are isolated per user", async () => {
  const a = oid();
  const b = oid();
  await Memo.addRanges(a, [{ surah: 2, from: 1, to: 5 }]);
  assert.deepEqual(await Memo.getMemorizations(b), { ranges: {} });
});

// ======================= revisionPlan.service =======================
const withMemo = async (ranges: Memo.RangeInput[]) => {
  const userId = oid();
  await Memo.addRanges(userId, ranges);
  return userId;
};

test("getPlan returns null without a plan", async () => {
  assert.equal(await Plan.getPlan(oid()), null);
});

test("generatePlan builds a plan from memorizations and persists it", async () => {
  const userId = await withMemo([{ surah: 2, from: 1, to: 286 }]);
  const plan = await Plan.generatePlan(userId, 2, [5, 1, 1]);
  assert.equal(plan.userId, userId);
  assert.equal(plan.dailyCapacity, 2);
  assert.deepEqual(plan.revisionDays, [1, 5]);
  assert.ok(plan.incompleteAwrad.length > 1);
  assert.deepEqual(plan.completedAwrad, []);
  for (const w of plan.incompleteAwrad) {
    assert.equal(typeof w._id, "string");
    assert.ok(w._id.length > 0);
  }
  const stored = await RevisionPlan.findOne({ userId });
  assert.equal(stored!.dailyCapacity, 2);
  assert.equal(stored!.incompleteAwrad.length, plan.incompleteAwrad.length);
  assert.deepEqual(await Plan.getPlan(userId), plan);
});

test("generatePlan defaults revisionDays to all days and keeps stored days on regenerate", async () => {
  const userId = await withMemo([{ surah: 1, from: 1, to: 7 }]);
  const p1 = await Plan.generatePlan(userId, 1);
  assert.deepEqual(p1.revisionDays, [0, 1, 2, 3, 4, 5, 6]);
  await Plan.generatePlan(userId, 1, [2]);
  const p3 = await Plan.generatePlan(userId, 1);
  assert.deepEqual(p3.revisionDays, [2]);
  assert.equal(await RevisionPlan.countDocuments({ userId }), 1);
});

test("generatePlan resets completed awrad when regenerating", async () => {
  const userId = await withMemo([{ surah: 2, from: 1, to: 60 }]);
  const plan = await Plan.generatePlan(userId, 1);
  await Plan.completeWerd(userId, plan.incompleteAwrad[0]._id);
  assert.equal((await Plan.getPlan(userId))!.completedAwrad.length, 1);
  const regen = await Plan.generatePlan(userId, 1);
  assert.deepEqual(regen.completedAwrad, []);
  assert.equal(regen.incompleteAwrad.length, plan.incompleteAwrad.length);
});

test("generatePlan validates capacity, revisionDays and requires memorizations", async () => {
  const empty = oid();
  await assert.rejects(Plan.generatePlan(empty, 1), /No memorized ranges/);
  const userId = await withMemo([{ surah: 1, from: 1, to: 7 }]);
  for (const bad of [0, -1, 1.5, NaN]) {
    await assert.rejects(Plan.generatePlan(userId, bad), /positive integer/);
  }
  await assert.rejects(Plan.generatePlan(userId, 1, []), /revisionDays/);
  await assert.rejects(Plan.generatePlan(userId, 1, [7]), /revisionDays/);
});

test("updateCapacity regenerates remaining awrad, keeps completed, and 404s without plan", async () => {
  await assert.rejects(Plan.updateCapacity(oid(), 2), /Plan not found/);
  const userId = await withMemo([{ surah: 2, from: 1, to: 286 }]);
  const plan = await Plan.generatePlan(userId, 1);
  await Plan.completeWerd(userId, plan.incompleteAwrad[0]._id);
  const before = (await Plan.getPlan(userId))!;
  const updated = await Plan.updateCapacity(userId, 5, [6, 0]);
  assert.equal(updated.dailyCapacity, 5);
  assert.deepEqual(updated.revisionDays, [0, 6]);
  assert.equal(updated.completedAwrad.length, 1);
  assert.deepEqual(updated.completedAwrad[0]._id, before.completedAwrad[0]._id);
  assert.ok(updated.incompleteAwrad.length < before.incompleteAwrad.length);
  assert.equal(updated.incompleteAwrad[0].range.from, before.completedAwrad[0].range.to + 1);
  const stored = await RevisionPlan.findOne({ userId });
  assert.equal(stored!.dailyCapacity, 5);
  await assert.rejects(Plan.updateCapacity(userId, 0), /positive integer/);
  await assert.rejects(Plan.updateCapacity(userId, 2, "x"), /revisionDays/);
});

test("updateCapacity after everything is completed starts a new cycle", async () => {
  const userId = await withMemo([{ surah: 1, from: 1, to: 7 }]);
  const plan = await Plan.generatePlan(userId, 1);
  await Plan.completeWerd(userId, plan.incompleteAwrad[0]._id);
  assert.equal((await Plan.getPlan(userId))!.incompleteAwrad.length, 0);
  const updated = await Plan.updateCapacity(userId, 1);
  assert.equal(updated.completedAwrad.length, 0);
  assert.equal(updated.incompleteAwrad.length, 1);
});

test("getCurrentAndNextWerd: no plan, active, after completion today, finished", async () => {
  const none = await Plan.getCurrentAndNextWerd(oid());
  assert.deepEqual(none, {
    revisionDays: [0, 1, 2, 3, 4, 5, 6],
    current: null,
    next: null,
    planStatus: "no-plan",
  });

  const userId = await withMemo([{ surah: 2, from: 1, to: 40 }]);
  const plan = await Plan.generatePlan(userId, 1, [1, 3]);
  const active = await Plan.getCurrentAndNextWerd(userId);
  assert.equal(active.planStatus, "active");
  assert.deepEqual(active.revisionDays, [1, 3]);
  assert.equal(active.current!.werd._id, plan.incompleteAwrad[0]._id);
  assert.equal(active.current!.isCompleted, false);
  assert.equal(active.next!._id, plan.incompleteAwrad[1]._id);

  const done = await Plan.completeWerd(userId, plan.incompleteAwrad[0]._id);
  const afterDone = await Plan.getCurrentAndNextWerd(userId);
  assert.equal(afterDone.current!.isCompleted, true);
  assert.equal(afterDone.current!.werd._id, done.werd._id);
  assert.equal(afterDone.next!._id, plan.incompleteAwrad[1]._id);

  let guard = 0;
  while ((await Plan.getPlan(userId))!.incompleteAwrad.length > 0 && guard++ < 100) {
    const front = (await Plan.getPlan(userId))!.incompleteAwrad[0];
    await Plan.completeWerd(userId, front._id);
  }
  const finished = await Plan.getCurrentAndNextWerd(userId);
  assert.equal(finished.planStatus, "finished");
  assert.equal(finished.current!.isCompleted, true);
  assert.equal(finished.next, null);
});

test("getCurrentAndNextWerd: completion from a previous day shows the next incomplete werd", async () => {
  const userId = await withMemo([{ surah: 2, from: 1, to: 40 }]);
  const plan = await Plan.generatePlan(userId, 1);
  await Plan.completeWerd(userId, plan.incompleteAwrad[0]._id);
  const yesterday = new Date(Date.now() - 26 * 3600 * 1000);
  await RevisionPlan.updateOne(
    { userId },
    { $set: { "completedAwrad.0.completedAt": yesterday } },
  );
  const cur = await Plan.getCurrentAndNextWerd(userId);
  assert.equal(cur.current!.isCompleted, false);
  assert.equal(cur.current!.werd._id, plan.incompleteAwrad[1]._id);
});

test("completeWerd moves the front werd to completed and persists", async () => {
  const userId = await withMemo([{ surah: 2, from: 1, to: 40 }]);
  const plan = await Plan.generatePlan(userId, 1);
  const front = plan.incompleteAwrad[0];
  const res = await Plan.completeWerd(userId, front._id);
  assert.equal(res.alreadyCompleted, false);
  assert.equal(res.werd.order, front.order);
  assert.deepEqual(res.werd.range, front.range);
  assert.ok(!Number.isNaN(Date.parse(res.werd.completedAt)));
  const stored = await RevisionPlan.findOne({ userId });
  assert.equal(stored!.completedAwrad.length, 1);
  assert.equal(stored!.incompleteAwrad.length, plan.incompleteAwrad.length - 1);
});

test("completeWerd: retry with original id is idempotent; invalid ids rejected", async () => {
  await assert.rejects(Plan.completeWerd(oid(), oid()), /Plan not found/);
  const userId = await withMemo([{ surah: 2, from: 1, to: 40 }]);
  const plan = await Plan.generatePlan(userId, 1);
  await assert.rejects(Plan.completeWerd(userId, plan.incompleteAwrad[1]._id), /Werd not found/);
  await assert.rejects(Plan.completeWerd(userId, "not-an-id"), /Werd not found/);
  const done = await Plan.completeWerd(userId, plan.incompleteAwrad[0]._id);
  // Retry with the id returned by the completion response is idempotent.
  assert.equal(done.werd._id, plan.incompleteAwrad[0]._id);
  const retry = await Plan.completeWerd(userId, done.werd._id);
  assert.equal(retry.alreadyCompleted, true);
  const retryOriginal = await Plan.completeWerd(userId, plan.incompleteAwrad[0]._id);
  assert.equal(retryOriginal.alreadyCompleted, true);
  assert.equal((await Plan.getPlan(userId))!.completedAwrad.length, 1);
});

test("resync after memorization add rebuilds incomplete awrad and keeps completed", async () => {
  assert.equal(await Plan.resyncIncompleteAfterMemorizationAdd(oid()), false);
  const userId = await withMemo([{ surah: 1, from: 1, to: 7 }]);
  const plan = await Plan.generatePlan(userId, 1);
  await Memo.addRanges(userId, [{ surah: 114, from: 1, to: 6 }]);
  assert.equal(await Plan.resyncIncompleteAfterMemorizationAdd(userId), true);
  const after = (await Plan.getPlan(userId))!;
  assert.deepEqual(after.incompleteAwrad.map((w) => w.surah), [1, 114]);
  assert.equal(plan.incompleteAwrad.length, 1);
});

test("resync after memorization delete only rebuilds when the deleted range overlaps incomplete awrad", async () => {
  assert.equal(await Plan.resyncIncompleteAfterMemorizationDelete(oid(), 1, 1, 7), false);
  const userId = await withMemo([{ surah: 2, from: 1, to: 40 }, { surah: 114, from: 1, to: 6 }]);
  await Plan.generatePlan(userId, 1);
  assert.equal(await Plan.resyncIncompleteAfterMemorizationDelete(userId, 50, 1, 3), false);
  await Memo.deleteRange(userId, 114, 1, 6);
  assert.equal(await Plan.resyncIncompleteAfterMemorizationDelete(userId, 114, 1, 6), true);
  const after = (await Plan.getPlan(userId))!;
  assert.ok(after.incompleteAwrad.every((w) => w.surah !== 114));
});

test("legacy plan without revisionDays is read as every day", async () => {
  const userId = new mongoose.Types.ObjectId();
  await RevisionPlan.collection.insertOne({
    userId,
    dailyCapacity: 1,
    incompleteAwrad: [],
    completedAwrad: [],
  });
  const plan = await Plan.getPlan(userId.toString());
  assert.deepEqual(plan!.revisionDays, [0, 1, 2, 3, 4, 5, 6]);
});
