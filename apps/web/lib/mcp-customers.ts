import type { Prisma } from "@repo/db";
import { createCustomerSchema } from "./validation-schemas";
import { ApiErrors } from "./errors";
import { parseWithSchema } from "./mcp-route-utils";

export const mcpCustomerSelect = {
  id: true,
  name: true,
  email: true,
  phone: true,
  gstin: true,
  stateCode: true,
  address: true,
  isRegistered: true,
  description: true,
  createdAt: true,
  updatedAt: true,
  _count: { select: { invoices: true } },
} satisfies Prisma.CustomerSelect;

const UPDATABLE_FIELDS = [
  "name",
  "email",
  "phone",
  "gstin",
  "stateCode",
  "address",
  "isRegistered",
] as const;
const CLEARABLE_FIELDS = new Set(["email", "phone", "gstin", "address"]);

type CustomerUpdateData = Partial<{
  name: string;
  email: string | null;
  phone: string | null;
  gstin: string | null;
  stateCode: string;
  address: string | null;
  isRegistered: boolean;
}>;

/**
 * Validate a partial customer update with the same rules as POST /api/customers
 * (createCustomerSchema). Only fields present in the body are changed; an empty
 * string clears an optional field, as the dashboard form does.
 */
export function parseMcpCustomerUpdate(body: Record<string, unknown>): CustomerUpdateData {
  const present: Record<string, unknown> = {};
  for (const field of UPDATABLE_FIELDS) {
    if (!(field in body) || body[field] === undefined) continue;
    let value = body[field];
    if (typeof value === "string") value = value.trim();
    if (CLEARABLE_FIELDS.has(field) && (value === "" || value === null)) value = null;
    if (field === "gstin" && typeof value === "string") value = value.toUpperCase();
    present[field] = value;
  }

  if (Object.keys(present).length === 0) {
    throw ApiErrors.BAD_REQUEST(`No fields to update. Updatable fields: ${UPDATABLE_FIELDS.join(", ")}`);
  }

  // Validate against the create schema, filling required fields with placeholders
  // only so the partial body can be checked field by field.
  const parsed = parseWithSchema(createCustomerSchema, {
    name: "placeholder",
    stateCode: "00",
    ...present,
  });

  const data: CustomerUpdateData = {};
  for (const field of Object.keys(present) as (keyof CustomerUpdateData)[]) {
    (data as Record<string, unknown>)[field] = parsed[field] ?? null;
  }
  return data;
}
