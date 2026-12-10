import { Decimal } from "decimal.js";
import { toStoredAmount } from "@/lib/money";

/**
 * Field rules shared by the dashboard product actions and the MCP product API,
 * so both store products the same way.
 */

/** Trim optional text; empty becomes null to avoid unique-constraint clashes on "" in Postgres. */
export function normalizeOptionalText(val: unknown): string | null {
  const s = val == null ? "" : String(val).trim();
  return s === "" ? null : s;
}

/** Convert a rupee price from user input into DB storage units (rupees or paise). */
export function toStoredProductPrice(rupees: number | string | null | undefined): number {
  return toStoredAmount(rupees === "" || rupees == null ? "0" : rupees);
}

/** Normalize a GST rate to two decimal places, as stored in Product.taxRate. */
export function normalizeTaxRate(value: number | string | null | undefined): string {
  const raw = value === "" || value == null ? "0" : String(value);
  return new Decimal(raw).toDecimalPlaces(2).toString();
}

/** Friendly message for a Prisma unique-constraint error on Product, or null if it is another error. */
export function productConflictMessage(err: unknown): string | null {
  const e = err as { code?: string; meta?: { target?: string | string[] } } | null;
  if (e?.code !== "P2002") return null;
  const field = e.meta?.target?.includes("sku") ? "SKU" : "field";
  return `A product with this ${field} already exists in your catalog.`;
}
