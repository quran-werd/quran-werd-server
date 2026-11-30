import test from "node:test";
import assert from "node:assert/strict";
import { composeName, parseNameUpdate } from "../src/utils/profileName";

test("structured parts compose «الاسم بن/بنت الأب»", () => {
  const son = parseNameUpdate({ firstName: " أسامة ", lineage: "bin", fatherName: "أحمد" });
  assert.deepEqual(son, {
    ok: true,
    update: {
      kind: "parts",
      parts: { firstName: "أسامة", lineage: "bin", fatherName: "أحمد" },
      name: "أسامة بن أحمد",
    },
  });
  const daughter = parseNameUpdate({ firstName: "مريم", lineage: "bint", fatherName: "عمران" });
  assert.equal(daughter.ok && daughter.update.name, "مريم بنت عمران");
});

test("father name is optional; lineage defaults to bin", () => {
  const r = parseNameUpdate({ firstName: "أسامة" });
  assert.ok(r.ok);
  assert.equal(r.update.name, "أسامة");
  assert.equal(r.update.kind === "parts" && r.update.parts.lineage, "bin");
});

test("rejects missing first name, bad lineage, and over-long parts", () => {
  assert.equal(parseNameUpdate({ fatherName: "أحمد" }).ok, false);
  assert.equal(parseNameUpdate({ firstName: "   " }).ok, false);
  assert.equal(parseNameUpdate({ firstName: "أسامة", lineage: "ibn" }).ok, false);
  assert.equal(parseNameUpdate({ firstName: "أسامة", fatherName: 5 }).ok, false);
  assert.equal(parseNameUpdate({ firstName: "ا".repeat(31) }).ok, false);
});

test("legacy { name } still works and is validated", () => {
  assert.deepEqual(parseNameUpdate({ name: "  Osama   T " }), {
    ok: true,
    update: { kind: "legacy", name: "Osama T" },
  });
  assert.equal(parseNameUpdate({}).ok, false);
  assert.equal(parseNameUpdate({ name: "" }).ok, false);
  assert.equal(parseNameUpdate({ name: "x".repeat(51) }).ok, false);
});

test("composeName with no father is just the first name", () => {
  assert.equal(composeName({ firstName: "أسامة", lineage: "bint", fatherName: "" }), "أسامة");
});
