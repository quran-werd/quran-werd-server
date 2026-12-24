import dotenv from "dotenv";

dotenv.config();

const MIN_PRODUCTION_JWT_SECRET_LENGTH = 32;

export const isProduction = (): boolean =>
  process.env.NODE_ENV === "production";

export const isMockGoogleEnabled = (): boolean =>
  process.env.AUTH_MOCK_GOOGLE === "true";

/** Returns the configured Google client id, or null when missing/blank. */
export const getGoogleClientId = (): string | null => {
  const value = process.env.GOOGLE_CLIENT_ID;
  return typeof value === "string" && value.trim() ? value.trim() : null;
};

/**
 * Returns the JWT signing secret. Throws when it is missing/blank, and in
 * production also when it is shorter than 32 characters.
 * JWT_SECRET_KEY is accepted as a legacy fallback name.
 */
export const getJwtSecret = (): string => {
  const secret = process.env.JWT_SECRET || process.env.JWT_SECRET_KEY || "";
  if (!secret.trim()) {
    throw new Error("JWT_SECRET is not set");
  }
  if (isProduction() && secret.length < MIN_PRODUCTION_JWT_SECRET_LENGTH) {
    throw new Error(
      `JWT_SECRET must be at least ${MIN_PRODUCTION_JWT_SECRET_LENGTH} characters in production`
    );
  }
  return secret;
};

/**
 * Startup guard: throws (so the process refuses to start) when the
 * configuration is unsafe or incomplete.
 */
export const validateStartupEnv = (): void => {
  getJwtSecret();

  if (isProduction()) {
    if (isMockGoogleEnabled()) {
      throw new Error("AUTH_MOCK_GOOGLE must not be enabled in production");
    }
    if (!getGoogleClientId()) {
      throw new Error("GOOGLE_CLIENT_ID is not set");
    }
  }
};
