import { OAuth2Client } from "google-auth-library";
import { HttpError } from "../utils/httpError";
import {
  getGoogleClientId,
  isMockGoogleEnabled,
  isProduction,
} from "../config/env";

const client = new OAuth2Client();

export type GoogleUserPayload = {
  googleId: string;
  email: string;
  name: string;
};

// Dev-only bypass so /auth/google can be tested (e.g. from Postman) without a
// real Google ID token. Requires AUTH_MOCK_GOOGLE=true *and* the token itself
// to carry the "mock:" prefix, so a real Google token is never affected even
// if the flag is left on by accident. Never set AUTH_MOCK_GOOGLE in production.
//
// The payload after "mock:" is base64-encoded JSON, not raw JSON — a raw
// JSON payload contains literal double quotes, which break when Postman
// substitutes {{idToken}} straight into the surrounding JSON request body
// (no escaping happens on variable substitution).
const MOCK_PREFIX = "mock:";

const nonEmptyString = (value: unknown): string | null =>
  typeof value === "string" && value.trim() ? value.trim() : null;

const verifyMockIdToken = (idToken: string): GoogleUserPayload | null => {
  // Defense in depth: the startup guard already refuses this combination.
  if (isProduction()) {
    return null;
  }
  try {
    const decoded = Buffer.from(
      idToken.slice(MOCK_PREFIX.length),
      "base64"
    ).toString("utf8");
    const payload = JSON.parse(decoded);
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      return null;
    }
    const googleId = nonEmptyString(payload.googleId);
    const email = nonEmptyString(payload.email);
    if (!googleId || !email) {
      return null;
    }
    return {
      googleId,
      email,
      name: nonEmptyString(payload.name) ?? email,
    };
  } catch {
    return null;
  }
};

const NETWORK_ERROR_CODES = new Set([
  "ECONNRESET",
  "ECONNREFUSED",
  "ETIMEDOUT",
  "ENOTFOUND",
  "EAI_AGAIN",
  "ENETUNREACH",
  "EHOSTUNREACH",
  "EPIPE",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_SOCKET",
]);

/**
 * True when the failure is an upstream/network problem (Google unreachable,
 * timeout, JWKS fetch failure, Google 5xx) rather than a bad token.
 */
export const isUpstreamAuthError = (error: unknown): boolean => {
  if (!error || typeof error !== "object") return false;
  const e = error as {
    code?: unknown;
    status?: unknown;
    message?: unknown;
    response?: { status?: unknown };
    cause?: unknown;
  };

  const status =
    typeof e.response?.status === "number"
      ? e.response.status
      : typeof e.status === "number"
      ? e.status
      : typeof e.code === "number"
      ? e.code
      : undefined;
  if (status !== undefined && status >= 500) return true;

  if (typeof e.code === "string" && NETWORK_ERROR_CODES.has(e.code)) return true;

  const message = typeof e.message === "string" ? e.message.toLowerCase() : "";
  if (
    message.includes("fetch failed") ||
    message.includes("network") ||
    message.includes("timeout") ||
    message.includes("socket hang up")
  ) {
    return true;
  }

  if (e.cause && e.cause !== error) return isUpstreamAuthError(e.cause);
  return false;
};

export const verifyGoogleIdToken = async (
  idToken: string
): Promise<GoogleUserPayload | null> => {
  if (
    isMockGoogleEnabled() &&
    !isProduction() &&
    idToken.startsWith(MOCK_PREFIX)
  ) {
    return verifyMockIdToken(idToken);
  }

  // Never call verifyIdToken without an audience: that would skip the check
  // that the token was issued for this app.
  const audience = getGoogleClientId();
  if (!audience) {
    throw new HttpError(500, "Authentication is not configured");
  }

  let payload;
  try {
    const ticket = await client.verifyIdToken({ idToken, audience });
    payload = ticket.getPayload();
  } catch (error) {
    if (isUpstreamAuthError(error)) {
      throw new HttpError(
        503,
        "Authentication service is temporarily unavailable"
      );
    }
    return null;
  }

  if (!payload?.sub || !payload.email) {
    return null;
  }
  if (payload.email_verified !== true) {
    return null;
  }

  return {
    googleId: payload.sub,
    email: payload.email,
    name: payload.name || payload.email,
  };
};
