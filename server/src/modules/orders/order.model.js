import mongoose from 'mongoose';
import { ORDER_STATUS } from './domain/orderStateMachine.js';

/**
 * Line items are EMBEDDED and SNAPSHOT the product's sku/name/price at order
 * time. Changing a product's price tomorrow must not change yesterday's invoice,
 * and reading an order never needs a join. (Classic "embed what you read
 * together and what must not change" MongoDB modelling.)
 */
const lineSchema = new mongoose.Schema(
  {
    product: { type: mongoose.Schema.Types.ObjectId, ref: 'Product', required: true },
    sku: { type: String, required: true },
    name: { type: String, required: true },
    unitPrice: { type: Number, required: true, min: 0 },
    quantity: { type: Number, required: true, min: 1 },
    lineTotal: { type: Number, required: true, min: 0 },
  },
  { _id: false },
);

const historySchema = new mongoose.Schema(
  {
    from: { type: String, enum: [...Object.values(ORDER_STATUS), null] },
    to: { type: String, enum: Object.values(ORDER_STATUS), required: true },
    action: String,
    at: { type: Date, default: Date.now },
    by: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    reason: String,
  },
  { _id: false },
);

const orderSchema = new mongoose.Schema(
  {
    orderNumber: { type: String, required: true, unique: true },
    customer: {
      name: { type: String, required: true, maxlength: 120 },
      email: { type: String, required: true, maxlength: 254, lowercase: true },
      phone: { type: String, maxlength: 30 },
    },
    warehouse: { type: mongoose.Schema.Types.ObjectId, ref: 'Warehouse', required: true },
    items: { type: [lineSchema], validate: [(v) => v.length > 0, 'order needs at least one item'] },
    currency: { type: String, required: true },
    subtotal: { type: Number, required: true, min: 0 },
    tax: { type: Number, required: true, min: 0 },
    total: { type: Number, required: true, min: 0 },
    status: { type: String, enum: Object.values(ORDER_STATUS), default: ORDER_STATUS.PENDING },
    statusHistory: [historySchema],
    // Only set while PENDING: unpaid orders are auto-cancelled after this time.
    expiresAt: { type: Date },
    payment: {
      reference: String,
      paidAt: Date,
    },
    notes: { type: String, maxlength: 1000 },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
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

// Supports: list by status newest first, the expiry sweeper, and report date ranges.
orderSchema.index({ status: 1, createdAt: -1 });
orderSchema.index({ status: 1, expiresAt: 1 }, { partialFilterExpression: { status: 'PENDING' } });
orderSchema.index({ createdAt: -1 });
orderSchema.index({ 'customer.email': 1 });

export const Order = mongoose.model('Order', orderSchema);
