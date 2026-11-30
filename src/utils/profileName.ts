/**
 * Structured profile name: «الاسم الأول» + «بن/بنت» + «اسم الأب».
 *
 * The legacy single `name` field is kept and always filled, so older app
 * builds (and anything else reading `name`) keep working. When the structured
 * parts are saved, `name` is composed from them; when a legacy client saves a
 * plain `name`, the parts are cleared so they never contradict it.
 */

export const MAX_NAME_LENGTH = 50;
export const MAX_NAME_PART_LENGTH = 30;

export const LINEAGES = ["bin", "bint"] as const;
export type Lineage = (typeof LINEAGES)[number];

const LINEAGE_WORD: Record<Lineage, string> = { bin: "بن", bint: "بنت" };

export interface NameParts {
  firstName: string;
  lineage: Lineage;
  fatherName: string;
}

export type NameUpdate =
  | { kind: "parts"; parts: NameParts; name: string }
  | { kind: "legacy"; name: string };

export type NameUpdateResult =
  | { ok: true; update: NameUpdate }
  | { ok: false; error: string };

export function composeName(parts: NameParts): string {
  if (!parts.fatherName) {
    return parts.firstName;
  }
  return `${parts.firstName} ${LINEAGE_WORD[parts.lineage]} ${parts.fatherName}`;
}

// Collapse inner whitespace runs so "  أسامة   " and "أسامة" are the same name.
function clean(value: string): string {
  return value.trim().replace(/\s+/g, " ");
}

/** Validates a PATCH /auth/me body. */
export function parseNameUpdate(body: unknown): NameUpdateResult {
  const input = (body ?? {}) as Record<string, unknown>;
  const hasParts =
    input.firstName !== undefined ||
    input.fatherName !== undefined ||
    input.lineage !== undefined;

  if (!hasParts) {
    if (typeof input.name !== "string") {
      return { ok: false, error: "name is required" };
    }
    const name = clean(input.name);
    if (!name) {
      return { ok: false, error: "name cannot be empty" };
    }
    if (name.length > MAX_NAME_LENGTH) {
      return {
        ok: false,
        error: `name must be at most ${MAX_NAME_LENGTH} characters`,
      };
    }
    return { ok: true, update: { kind: "legacy", name } };
  }

  if (typeof input.firstName !== "string" || !clean(input.firstName)) {
    return { ok: false, error: "firstName is required" };
  }
  if (input.fatherName !== undefined && typeof input.fatherName !== "string") {
    return { ok: false, error: "fatherName must be a string" };
  }
  const lineage = input.lineage ?? "bin";
  if (!LINEAGES.includes(lineage as Lineage)) {
    return { ok: false, error: `lineage must be one of: ${LINEAGES.join(", ")}` };
  }

  const firstName = clean(input.firstName);
  const fatherName = clean((input.fatherName as string | undefined) ?? "");
  if (
    firstName.length > MAX_NAME_PART_LENGTH ||
    fatherName.length > MAX_NAME_PART_LENGTH
  ) {
    return {
      ok: false,
      error: `firstName and fatherName must be at most ${MAX_NAME_PART_LENGTH} characters`,
    };
  }

  const parts: NameParts = { firstName, lineage: lineage as Lineage, fatherName };
  return { ok: true, update: { kind: "parts", parts, name: composeName(parts) } };
}
