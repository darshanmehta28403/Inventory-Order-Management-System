import mongoose from 'mongoose';

/**
 * Low-stock alerts are written by the background worker (not the request path)
 * and auto-resolved when stock is received above the reorder level.
 * The partial unique index guarantees at most ONE open alert per
 * (product, warehouse), so a burst of orders cannot create duplicate alerts
 * even if several jobs run concurrently - the upsert just updates it.
 */
const alertSchema = new mongoose.Schema(
  {
    type: { type: String, enum: ['LOW_STOCK'], default: 'LOW_STOCK' },
    product: { type: mongoose.Schema.Types.ObjectId, ref: 'Product', required: true },
    warehouse: { type: mongoose.Schema.Types.ObjectId, ref: 'Warehouse', required: true },
    available: { type: Number, required: true },
    reorderLevel: { type: Number, required: true },
    resolved: { type: Boolean, default: false },
    resolvedAt: Date,
    lastTriggeredAt: { type: Date, default: Date.now },
  },
  {
    timestamps: true,
    toJSON: {
      transform(_doc, ret) {
        ret.id = ret._id.toString();
        delete ret._id;
        delete ret.__v;
        return ret;
      },
    },
  },
);

alertSchema.index(
  { product: 1, warehouse: 1, type: 1 },
  { unique: true, partialFilterExpression: { resolved: false } },
);

export const Alert = mongoose.model('Alert', alertSchema);
