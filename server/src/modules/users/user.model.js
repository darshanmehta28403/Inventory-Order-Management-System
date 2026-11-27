import mongoose from 'mongoose';

export const ROLES = Object.freeze(['ADMIN', 'MANAGER', 'STAFF']);

const userSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 100 },
    email: { type: String, required: true, unique: true, lowercase: true, trim: true, maxlength: 254 },
    // select:false -> the hash is never returned by a query unless explicitly requested.
    passwordHash: { type: String, required: true, select: false },
    role: { type: String, enum: ROLES, default: 'STAFF' },
    isActive: { type: Boolean, default: true },
    lastLoginAt: Date,
  },
  {
    timestamps: true,
    toJSON: {
      transform(_doc, ret) {
        ret.id = ret._id.toString();
        delete ret._id;
        delete ret.__v;
        delete ret.passwordHash;
        return ret;
      },
    },
  },
);

export const User = mongoose.model('User', userSchema);
