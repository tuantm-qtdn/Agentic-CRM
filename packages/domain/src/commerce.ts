import type { Tx } from '@crm/db';
import { pickProducts } from './products';

/** Agent tool tra sản phẩm: chỉ hàng đang bán, `stock` là số có thể bán (null = không quản tồn). */
export async function searchProducts(tx: Tx, query: string, limit = 5) {
  const rows = await pickProducts(tx, { query, limit });
  return rows.map((r) => ({ id: r.id, sku: r.sku, name: r.name, unit: r.unit, priceVnd: r.priceVnd, stock: r.stock }));
}
