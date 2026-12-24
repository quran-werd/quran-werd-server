import mongoose, { Document, Schema } from "mongoose";

export interface IUser extends Document {
  name: string;
  firstName?: string;
  fatherName?: string;
  lineage?: "bin" | "bint";
  email: string;
  googleId: string;
  /** Incremented on logout; tokens carrying an older tv are rejected. */
  tokenVersion: number;
  createdAt: Date;
  updatedAt: Date;
}

const UserSchema: Schema<IUser> = new Schema(
  {
    name: {
      type: String,
      required: true,
      trim: true,
    },
    // Optional structured name (set from the profile screen). `name` stays
    // the display name and is composed from these when they are saved.
    firstName: { type: String, trim: true, maxlength: 30 },
    fatherName: { type: String, trim: true, maxlength: 30 },
    lineage: { type: String, enum: ["bin", "bint"] },
    email: {
      type: String,
      required: true,
      unique: true,
      trim: true,
      lowercase: true,
    },
    googleId: {
      type: String,
      required: true,
      unique: true,
    },
    tokenVersion: {
      type: Number,
      default: 0,
      min: 0,
    },
  },
  {
    timestamps: true,
  }
);

const User = mongoose.model<IUser>("User", UserSchema);
export default User;
