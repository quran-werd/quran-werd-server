import User from "../models/User";
import Memorization from "../models/Memorization";
import RevisionPlan from "../models/RevisionPlan";
import { verifyGoogleIdToken } from "./googleAuth.service";
import { generateToken } from "./jwt.service";
import type { IUser } from "../models/User";
import type { NameUpdate } from "../utils/profileName";

const isDuplicateKeyError = (error: unknown): boolean =>
  typeof error === "object" &&
  error !== null &&
  (error as { code?: number }).code === 11000;

export const toPublicUser = (user: IUser) => ({
  _id: user._id.toString(),
  name: user.name,
  firstName: user.firstName ?? null,
  fatherName: user.fatherName ?? null,
  lineage: user.lineage ?? null,
  email: user.email,
  createdAt: user.createdAt.toISOString(),
});

export const authenticateWithGoogle = async (idToken: string) => {
  const googleUser = await verifyGoogleIdToken(idToken);
  if (!googleUser) {
    return null;
  }

  // Atomic get-or-create: concurrent first logins for the same googleId
  // cannot race into a duplicate-key error. Existing users are returned
  // untouched here (only the email is synced below, as before).
  let user: IUser | null;
  try {
    user = await User.findOneAndUpdate<IUser>(
      { googleId: googleUser.googleId },
      {
        $setOnInsert: {
          googleId: googleUser.googleId,
          email: googleUser.email,
          name: googleUser.name,
        },
      },
      {
        upsert: true,
        returnDocument: "after",
        setDefaultsOnInsert: true,
        runValidators: true,
      }
    );
  } catch (error) {
    if (!isDuplicateKeyError(error)) throw error;
    // Lost the insert race (or the email belongs to another account).
    user = await User.findOne({ googleId: googleUser.googleId });
    if (!user) throw error;
  }

  if (user && user.email !== googleUser.email) {
    // Keep the name the user chose in the app; only sync the email.
    user.email = googleUser.email;
    await user.save();
  }
  if (!user) {
    throw new Error("Failed to load user");
  }

  const token = generateToken(user._id.toString(), user.tokenVersion ?? 0);

  return {
    token,
    user: toPublicUser(user),
  };
};

export const getUserById = async (userId: string) => {
  const user = await User.findById(userId);
  return user ? toPublicUser(user) : null;
};

export const updateUserName = async (userId: string, update: NameUpdate) => {
  const change =
    update.kind === "parts"
      ? {
          $set: {
            name: update.name,
            firstName: update.parts.firstName,
            lineage: update.parts.lineage,
            fatherName: update.parts.fatherName,
          },
        }
      : {
          // A plain name from an older app replaces the parts entirely.
          $set: { name: update.name },
          $unset: { firstName: 1, fatherName: 1, lineage: 1 },
        };
  const user = await User.findByIdAndUpdate(userId, change, {
    returnDocument: 'after',
    runValidators: true,
  });
  return user ? toPublicUser(user) : null;
};

/** Invalidates every token issued to this user so far (logout). */
export const invalidateUserTokens = async (userId: string): Promise<void> => {
  await User.findByIdAndUpdate(userId, { $inc: { tokenVersion: 1 } });
};

/**
 * Deletes the user and all data owned by that user. Dependent documents are
 * removed first so a failure never leaves data without its owner. Safe to
 * call on a standalone MongoDB (no transaction needed).
 */
export const deleteUserAccount = async (userId: string): Promise<void> => {
  await Memorization.deleteMany({ userId });
  await RevisionPlan.deleteMany({ userId });
  await User.deleteOne({ _id: userId });
};
