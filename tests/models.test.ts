/// <reference path="../src/types/express.d.ts" />
import test, { before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import { startTestDb, clearCollections, assertLocalUri, type TestDb } from "./helpers/testDb";
import User from "../src/models/User";
import Memorization, { buildRangeId } from "../src/models/Memorization";
import RevisionPlan from "../src/models/RevisionPlan";

let db: TestDb;

before(async () => {
  db = await startTestDb();
  assertLocalUri(db.uri);
  await Promise.all([User.init(), Memorization.init(), RevisionPlan.init()]);
});

after(async () => {
  await db.stop();
});

beforeEach(async () => {
  await clearCollections();
});

const oid = () => new mongoose.Types.ObjectId();
const isValidationError = (err: unknown) => err instanceof mongoose.Error.ValidationError;
const isDuplicate = (err: unknown) => (err as { code?: number }).code === 11000;

// ---------- testDb safety ----------
test("assertLocalUri accepts localhost URIs and refuses everything else", () => {
  assertLocalUri("mongodb://127.0.0.1:27017/x");
  assertLocalUri("mongodb://localhost/x");
  assertLocalUri("mongodb://user:pass@localhost:27017/x");
  assert.throws(() => assertLocalUri("mongodb+srv://cluster.example.net/x"), /Refusing/);
  assert.throws(() => assertLocalUri("mongodb://db.example.com:27017/x"), /non-localhost/);
  assert.throws(() => assertLocalUri("mongodb://localhost:27017,evil.com:27017/x"), /non-localhost/);
});

// ---------- User ----------
test("User: requires name, email and googleId", async () => {
  await assert.rejects(new User({}).validate(), (err: unknown) => {
    assert.ok(isValidationError(err));
    const errors = (err as mongoose.Error.ValidationError).errors;
    assert.ok(errors.name && errors.email && errors.googleId);
    return true;
  });
});

test("User: structured name fields are optional and timestamps are set", async () => {
  const u = await User.create({ name: "Osama", email: "a@example.com", googleId: "g1" });
  assert.equal(u.firstName, undefined);
  assert.equal(u.fatherName, undefined);
  assert.equal(u.lineage, undefined);
  assert.ok(u.createdAt instanceof Date);
  assert.ok(u.updatedAt instanceof Date);
});

test("User: firstName and fatherName are trimmed and limited to 30 chars", async () => {
  const u = await User.create({
    name: "x",
    email: "b@example.com",
    googleId: "g2",
    firstName: "  أسامة  ",
    fatherName: " محمد ",
    lineage: "bin",
  });
  assert.equal(u.firstName, "أسامة");
  assert.equal(u.fatherName, "محمد");

  const long = "a".repeat(31);
  await assert.rejects(
    new User({ name: "x", email: "c@example.com", googleId: "g3", firstName: long }).validate(),
    isValidationError,
  );
  await assert.rejects(
    new User({ name: "x", email: "c@example.com", googleId: "g3", fatherName: long }).validate(),
    isValidationError,
  );
  await new User({
    name: "x",
    email: "c@example.com",
    googleId: "g3",
    firstName: "a".repeat(30),
    fatherName: "b".repeat(30),
  }).validate();
});

test("User: lineage only allows bin or bint", async () => {
  await new User({ name: "x", email: "d@example.com", googleId: "g4", lineage: "bint" }).validate();
  await assert.rejects(
    new User({ name: "x", email: "d@example.com", googleId: "g4", lineage: "ibn" as never }).validate(),
    isValidationError,
  );
});

test("User: googleId and email are unique", async () => {
  await User.create({ name: "a", email: "same@example.com", googleId: "same" });
  await assert.rejects(User.create({ name: "b", email: "other@example.com", googleId: "same" }), isDuplicate);
  await assert.rejects(User.create({ name: "b", email: "same@example.com", googleId: "other" }), isDuplicate);
  const indexes = await User.collection.indexes();
  assert.ok(indexes.some((i) => i.key.googleId === 1 && i.unique));
  assert.ok(indexes.some((i) => i.key.email === 1 && i.unique));
});

// ---------- Memorization ----------
test("Memorization: userId is required, ranges default to empty, timestamps set", async () => {
  await assert.rejects(new Memorization({}).validate(), isValidationError);
  const m = await Memorization.create({ userId: oid() });
  assert.equal((m.ranges as Map<string, unknown>).size, 0);
  assert.ok((m as unknown as { createdAt: Date }).createdAt instanceof Date);
});

test("Memorization: userId is unique", async () => {
  const userId = oid();
  await Memorization.create({ userId });
  await assert.rejects(Memorization.create({ userId }), isDuplicate);
});

test("Memorization: ranges are stored per surah with rangeId/from/to and no subdocument _id", async () => {
  const m = await Memorization.create({
    userId: oid(),
    ranges: { "2": [{ rangeId: buildRangeId(2, 1, 5), from: 1, to: 5 }] },
  });
  const raw = await Memorization.collection.findOne({ _id: m._id as any });
  assert.deepEqual(raw!.ranges["2"], [{ rangeId: "2:1:5", from: 1, to: 5 }]);
});

test("Memorization: a range without rangeId fails validation", async () => {
  await assert.rejects(
    new Memorization({ userId: oid(), ranges: { "2": [{ from: 1, to: 5 }] } }).validate(),
    isValidationError,
  );
});

test("buildRangeId formats surah:from:to", () => {
  assert.equal(buildRangeId(2, 1, 5), "2:1:5");
  assert.equal(buildRangeId(114, 6, 6), "114:6:6");
});

// ---------- RevisionPlan ----------
test("RevisionPlan: userId and dailyCapacity are required", async () => {
  await assert.rejects(new RevisionPlan({}).validate(), (err: unknown) => {
    const errors = (err as mongoose.Error.ValidationError).errors;
    assert.ok(errors.userId && errors.dailyCapacity);
    return true;
  });
});

test("RevisionPlan: defaults (all 7 revision days, empty awrad) and timestamps", async () => {
  const p = await RevisionPlan.create({ userId: oid(), dailyCapacity: 2 });
  assert.deepEqual([...p.revisionDays], [0, 1, 2, 3, 4, 5, 6]);
  assert.equal(p.incompleteAwrad.length, 0);
  assert.equal(p.completedAwrad.length, 0);
  assert.ok((p as unknown as { createdAt: Date }).createdAt instanceof Date);
});

test("RevisionPlan: userId is unique", async () => {
  const userId = oid();
  await RevisionPlan.create({ userId, dailyCapacity: 1 });
  await assert.rejects(RevisionPlan.create({ userId, dailyCapacity: 3 }), isDuplicate);
});

test("RevisionPlan: awrad structure (order, surah, range, _id) and completedAt required", async () => {
  const p = await RevisionPlan.create({
    userId: oid(),
    dailyCapacity: 1,
    incompleteAwrad: [{ order: 1, surah: 2, range: { from: 1, to: 5 } }],
    completedAwrad: [{ order: 0, surah: 1, range: { from: 1, to: 7 }, completedAt: new Date() }],
  });
  assert.ok(p.incompleteAwrad[0]._id);
  assert.deepEqual(
    { order: p.incompleteAwrad[0].order, surah: p.incompleteAwrad[0].surah, range: { from: p.incompleteAwrad[0].range.from, to: p.incompleteAwrad[0].range.to } },
    { order: 1, surah: 2, range: { from: 1, to: 5 } },
  );
  assert.ok(p.completedAwrad[0].completedAt instanceof Date);

  await assert.rejects(
    new RevisionPlan({
      userId: oid(),
      dailyCapacity: 1,
      completedAwrad: [{ order: 1, surah: 1, range: { from: 1, to: 7 } }],
    }).validate(),
    isValidationError,
  );
  await assert.rejects(
    new RevisionPlan({
      userId: oid(),
      dailyCapacity: 1,
      incompleteAwrad: [{ surah: 1, range: { from: 1, to: 7 } }],
    }).validate(),
    isValidationError,
  );
});
