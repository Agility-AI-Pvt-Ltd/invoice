import { z } from "zod";
import { Prisma, prisma, type ProductKind } from "@repo/db";
import { ApiErrors } from "./errors";
import { toRupees } from "./money";
import {
  normalizeOptionalText,
  normalizeTaxRate,
  toStoredProductPrice,
} from "./domain/products";
import { parseWithSchema } from "./mcp-route-utils";

/** Fields the MCP product tools may send. All optional; create checks `name` separately. */
const mcpProductBodySchema = z.object({
  name: z.string().trim().min(1, "Name is required").max(255, "Name too long"),
  productKind: z.enum(["GOOD", "SERVICE"]),
  price: z.number().min(0, "Price cannot be negative"),
  description: z.string().max(2000).nullable(),
  sku: z.string().max(100).nullable(),
  hsnCode: z.string().max(8, "HSN/SAC code is at most 8 characters").nullable(),
  taxRate: z.number().min(0).max(100),
  unit: z.string().max(50).nullable(),
  categoryId: z.string().nullable(),
  costPrice: z.number().nullable(),
  mrp: z.number().nullable(),
  imageUrls: z.array(z.string().min(1)).max(20).nullable(),
}).partial();

/** Accepted by the MCP tools but not stored: the Product model has no such columns. */
const UNSUPPORTED_PRODUCT_FIELDS = ["costPrice", "mrp"] as const;

type ProductWriteFields = {
  name?: string;
  productKind?: ProductKind;
  price?: number;
  description?: string | null;
  sku?: string | null;
  hsnCode?: string | null;
  taxRate?: string;
  unit?: string | null;
  categoryId?: string | null;
  imageUrls?: Prisma.InputJsonValue | Prisma.NullableJsonNullValueInput;
};

/**
 * Validate an MCP product body and convert it to Product columns, using the
 * same price/tax/text rules as the dashboard product actions.
 */
export async function parseMcpProductBody(
  body: Record<string, unknown>,
  organizationId: string,
): Promise<{ data: ProductWriteFields; ignoredFields: string[] }> {
  const input = parseWithSchema(mcpProductBodySchema, body);
  const data: ProductWriteFields = {};

  if (input.name !== undefined) data.name = input.name;
  if (input.productKind !== undefined) data.productKind = input.productKind;
  if (input.price !== undefined) data.price = toStoredProductPrice(input.price);
  if (input.description !== undefined) data.description = normalizeOptionalText(input.description);
  if (input.sku !== undefined) data.sku = normalizeOptionalText(input.sku);
  if (input.hsnCode !== undefined) data.hsnCode = normalizeOptionalText(input.hsnCode);
  if (input.taxRate !== undefined) data.taxRate = normalizeTaxRate(input.taxRate);
  if (input.unit !== undefined) data.unit = normalizeOptionalText(input.unit);
  if (input.imageUrls !== undefined) {
    data.imageUrls = input.imageUrls === null ? Prisma.DbNull : input.imageUrls;
  }

  if (input.categoryId !== undefined) {
    const categoryId = normalizeOptionalText(input.categoryId);
    if (categoryId) {
      const category = await prisma.productCategory.findFirst({
        where: { id: categoryId, organizationId },
        select: { id: true },
      });
      if (!category) throw ApiErrors.BAD_REQUEST(`Product category ${categoryId} not found`);
    }
    data.categoryId = categoryId;
  }

  const ignoredFields = UNSUPPORTED_PRODUCT_FIELDS.filter((field) => input[field] != null);
  return { data, ignoredFields };
}

export const mcpProductSelect = {
  id: true,
  name: true,
  description: true,
  productKind: true,
  price: true,
  hsnCode: true,
  taxRate: true,
  unit: true,
  sku: true,
  imageUrls: true,
  createdAt: true,
  updatedAt: true,
  category: { select: { id: true, name: true, slug: true } },
} satisfies Prisma.ProductSelect;

type McpProductRow = Prisma.ProductGetPayload<{ select: typeof mcpProductSelect }>;

/** Product as returned to MCP: `price` in stored units (like the list route) plus `priceRupees`. */
export function serializeMcpProduct(product: McpProductRow) {
  return {
    ...product,
    taxRate: Number(product.taxRate),
    priceRupees: toRupees(product.price),
  };
}
