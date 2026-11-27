/**
 * Order totals in INTEGER minor units (paise/cents). Pure function.
 *
 * Tax is computed on the order subtotal (not per line) and rounded half-up
 * once, so the sum is never off by rounding many small numbers.
 * taxRateBps: basis points, 1800 = 18.00 %.
 */
export function computeTotals(lines, taxRateBps) {
  if (!Array.isArray(lines) || lines.length === 0) throw new TypeError('an order needs at least one line');
  if (!Number.isInteger(taxRateBps) || taxRateBps < 0) throw new TypeError('taxRateBps must be a non-negative integer');

  const pricedLines = lines.map((line) => {
    const { unitPrice, quantity } = line;
    if (!Number.isInteger(unitPrice) || unitPrice < 0) throw new TypeError('unitPrice must be a non-negative integer');
    if (!Number.isInteger(quantity) || quantity <= 0) throw new TypeError('quantity must be a positive integer');
    return { ...line, lineTotal: unitPrice * quantity };
  });

  const subtotal = pricedLines.reduce((sum, l) => sum + l.lineTotal, 0);
  const tax = roundHalfUp((subtotal * taxRateBps) / 10_000);
  const total = subtotal + tax;

  if (!Number.isSafeInteger(total)) throw new RangeError('order total exceeds safe integer range');
  return { lines: pricedLines, subtotal, tax, total };
}

function roundHalfUp(value) {
  return Math.floor(value + 0.5);
}

/** Display helper (frontend has its own copy): 123456 -> "1,234.56" */
export function formatMinor(amount, currency = 'INR', locale = 'en-IN') {
  return new Intl.NumberFormat(locale, { style: 'currency', currency }).format(amount / 100);
}
