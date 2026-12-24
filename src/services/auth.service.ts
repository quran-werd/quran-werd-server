import User from "../models/User";
import Memorization from "../models/Memorization";
import RevisionPlan from "../models/RevisionPlan";
import { verifyGoogleIdToken } from "./googleAuth.service";
import { generateToken } from "./jwt.service";
import type { IUser } from "../models/User";
import type { NameUpdate } from "../utils/profileName";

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

  let user = await User.findOne({ googleId: googleUser.googleId });

  if (!user) {
    user = await User.create({
      googleId: googleUser.googleId,
      email: googleUser.email,
      name: googleUser.name,
    });
  } else if (user.email !== googleUser.email) {
    // Keep the name the user chose in the app; only sync the email.
    user.email = googleUser.email;
    await user.save();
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
