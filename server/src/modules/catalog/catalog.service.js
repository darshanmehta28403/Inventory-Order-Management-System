import { Product, Warehouse } from './product.model.js';
import { NotFoundError } from '../../lib/errors.js';
import { cached, invalidate, CacheNamespaces } from '../../lib/cache.js';
import { escapeRegex } from '../../lib/schemas.js';

const CACHE_TTL_SECONDS = 60;

/**
 * Product catalog reads are frequent and change rarely -> good cache candidate.
 * Stock levels are NOT cached here: they change on every order and are served
 * by the inventory module straight from MongoDB.
 */
export async function listProducts({ page, limit, search, category, includeInactive }) {
  const filter = {};
  if (!includeInactive) filter.isActive = true;
  if (category) filter.category = category;
  if (search) {
    const rx = new RegExp(escapeRegex(search), 'i');
    filter.$or = [{ sku: rx }, { name: rx }];
  }

  const cacheKey = JSON.stringify({ page, limit, search, category, includeInactive });
  return cached(CacheNamespaces.PRODUCTS, cacheKey, CACHE_TTL_SECONDS, async () => {
    const [docs, total] = await Promise.all([
      Product.find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit),
      Product.countDocuments(filter),
    ]);
    return { data: docs.map((d) => d.toJSON()), meta: { page, limit, total } };
  });
}

export async function getProduct(id) {
  const product = await cached(CacheNamespaces.PRODUCTS, `id:${id}`, CACHE_TTL_SECONDS, async () =>
    (await Product.findById(id))?.toJSON() ?? null,
  );
  if (!product) throw new NotFoundError('Product', id);
  return product;
}

export async function createProduct(input) {
  const product = await Product.create(input);
  await invalidate(CacheNamespaces.PRODUCTS);
  return product.toJSON();
}

export async function updateProduct(id, changes) {
  const product = await Product.findByIdAndUpdate(id, { $set: changes }, { new: true, runValidators: true });
  if (!product) throw new NotFoundError('Product', id);
  await invalidate(CacheNamespaces.PRODUCTS, CacheNamespaces.REPORTS);
  return product.toJSON();
}

export async function deactivateProduct(id) {
  return updateProduct(id, { isActive: false });
}

export async function listWarehouses() {
  return cached(CacheNamespaces.WAREHOUSES, 'all', CACHE_TTL_SECONDS, async () =>
    (await Warehouse.find({ isActive: true }).sort({ code: 1 })).map((w) => w.toJSON()),
  );
}

export async function createWarehouse(input) {
  const warehouse = await Warehouse.create(input);
  await invalidate(CacheNamespaces.WAREHOUSES);
  return warehouse.toJSON();
}
