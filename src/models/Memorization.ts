import mongoose, { Document, Schema } from "mongoose";

export type Range = {
  rangeId: string;
  from: number;
  to: number;
};

export const buildRangeId = (
  surah: number,
  from: number,
  to: number,
): string => `${surah}:${from}:${to}`;

export interface IMemorization extends Document {
  userId: mongoose.Types.ObjectId;
  ranges: Map<string, Range[]> | Record<string, Range[]>;
}

const RangeSchema = new Schema(
  {
    rangeId: { type: String, required: true },
    from: { type: Number, required: true, min: 1 },
    to: { type: Number, required: true, min: 1 },
  },
  { _id: false },
);

const MemorizationSchema: Schema<IMemorization> = new Schema(
  {
    userId: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
      unique: true,
    },
    ranges: {
      type: Map,
      of: [RangeSchema],
      default: {},
    },
  },
  {
    timestamps: true,
  }
);

const Memorization = mongoose.model<IMemorization>(
  "Memorization",
  MemorizationSchema
);
export default Memorization;
