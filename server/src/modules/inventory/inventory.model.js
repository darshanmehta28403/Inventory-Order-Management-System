import mongoose from 'mongoose';

const toJSON = {
  virtuals: true,
  transform(_doc, ret) {
    ret.id = ret._id.toString();
    delete ret._id;
    delete ret.__v;
    return ret;
  },
};

/**
 * One document per (product, warehouse).
 *
 *   onHand    = units physically in the warehouse
 *   reserved  = units promised to PENDING/CONFIRMED orders, not yet shipped
 *   available = onHand - reserved   (what can still be sold)
 *
 * Invariants (enforced by CONDITIONAL atomic updates in inventory.service, not
 * by read-then-write code):  onHand >= 0,  reserved >= 0,  reserved <= onHand.
 */
const inventorySchema = new mongoose.Schema(
  {
    product: { type: mongoose.Schema.Types.ObjectId, ref: 'Product', required: true },
    warehouse: { type: mongoose.Schema.Types.ObjectId, ref: 'Warehouse', required: true },
    onHand: { type: Number, required: true, min: 0, default: 0 },
    reserved: { type: Number, required: true, min: 0, default: 0 },
  },
  { timestamps: true, toJSON, toObject: toJSON },
);

inventorySchema.virtual('available').get(function available() {
  return this.onHand - this.reserved;
});
inventorySchema.index({ product: 1, warehouse: 1 }, { unique: true });
inventorySchema.index({ warehouse: 1 });

export const Inventory = mongoose.model('Inventory', inventorySchema);

export const MOVEMENT_TYPES = Object.freeze({
  RECEIPT: 'RECEIPT', // goods in            onHand +
  ADJUSTMENT: 'ADJUSTMENT', // stock count fix  onHand +/-
  RESERVATION: 'RESERVATION', // order placed  reserved +
  RELEASE: 'RELEASE', // order cancelled/expired reserved -
  SHIPMENT: 'SHIPMENT', // order shipped     onHand -, reserved -
});

/**
 * Append-only ledger (never updated or deleted). Current stock is a cached
 * projection; the ledger is the audit trail that explains every unit, and the
 * source for movement reports. Written in the SAME transaction as the
 * inventory change, so the two can never disagree.
 */
const stockMovementSchema = new mongoose.Schema(
  {
    product: { type: mongoose.Schema.Types.ObjectId, ref: 'Product', required: true },
    warehouse: { type: mongoose.Schema.Types.ObjectId, ref: 'Warehouse', required: true },
    type: { type: String, enum: Object.values(MOVEMENT_TYPES), required: true },
    onHandDelta: { type: Number, required: true, default: 0 },
    reservedDelta: { type: Number, required: true, default: 0 },
    reason: { type: String, maxlength: 300 },
    refType: { type: String, enum: ['ORDER', 'MANUAL'], required: true },
    refId: { type: mongoose.Schema.Types.ObjectId },
    actor: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: { createdAt: true, updatedAt: false }, toJSON, toObject: toJSON },
);

stockMovementSchema.index({ product: 1, warehouse: 1, createdAt: -1 });
stockMovementSchema.index({ refType: 1, refId: 1 });

export const StockMovement = mongoose.model('StockMovement', stockMovementSchema);
