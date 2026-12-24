import jwt from "jsonwebtoken";
import { getJwtSecret } from "../config/env";

// Throws at startup when the secret is missing (or too short in production).
const jwtSecretKey = getJwtSecret();

export type JWTPayload = {
  user_id: string;
  /** tokenVersion at issuing time; missing on tokens issued before logout support (= 0). */
  tv?: number;
  iat?: number;
};

export const generateToken = (user_id: string, tokenVersion = 0): string => {
  const payload: Omit<JWTPayload, "iat"> = { user_id, tv: tokenVersion };
  return jwt.sign(payload, jwtSecretKey, {
    algorithm: "HS256",
    expiresIn: "7d",
  });
};

export const verifyAccessToken = (token: string): JWTPayload | null => {
  try {
    // Only HS256 is accepted. No issuer/audience is required, so tokens
    // issued before this change keep working.
    const payload = jwt.verify(token, jwtSecretKey, { algorithms: ["HS256"] });
    return typeof payload === "object" ? (payload as JWTPayload) : null;
  } catch {
    return null;
  }
};
