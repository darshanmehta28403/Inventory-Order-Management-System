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

const productSchema = new mongoose.Schema(
  {
    sku: { type: String, required: true, unique: true, uppercase: true, trim: true, maxlength: 40 },
    name: { type: String, required: true, trim: true, maxlength: 200 },
    description: { type: String, trim: true, maxlength: 2000, default: '' },
    category: { type: String, trim: true, maxlength: 80, default: 'General', index: true },
    /**
     * Money is stored as an INTEGER in minor units (paise / cents).
     * 0.1 + 0.2 !== 0.3 in floating point; integers make totals exact.
     */
    unitPrice: {
      type: Number,
      required: true,
      min: 0,
      validate: { validator: Number.isInteger, message: 'unitPrice must be an integer (minor units)' },
    },
    /** When available stock (onHand - reserved) drops to/below this, a low-stock alert fires. */
    reorderLevel: { type: Number, min: 0, default: 10 },
    // Soft delete: orders reference products, so rows are deactivated, never removed.
    isActive: { type: Boolean, default: true, index: true },
  },
  { timestamps: true, toJSON, toObject: toJSON },
);

// Search uses an escaped, case-insensitive regex on sku/name. Fine for a back-office
// catalog of thousands of SKUs; at larger scale switch to a text index or Atlas Search.

export const Product = mongoose.model('Product', productSchema);

const warehouseSchema = new mongoose.Schema(
  {
    code: { type: String, required: true, unique: true, uppercase: true, trim: true, maxlength: 20 },
    name: { type: String, required: true, trim: true, maxlength: 120 },
    location: { type: String, trim: true, maxlength: 200, default: '' },
    isActive: { type: Boolean, default: true },
  },
  { timestamps: true, toJSON, toObject: toJSON },
);

export const Warehouse = mongoose.model('Warehouse', warehouseSchema);
