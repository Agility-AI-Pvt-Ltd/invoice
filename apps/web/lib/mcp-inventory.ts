import { InventoryMovementType, Prisma } from "@repo/db";
import { ApiErrors } from "./errors";

/**
 * Shared rules for the MCP inventory routes.
 *
 * The InventoryMovementType enum has no transfer values, so a warehouse
 * transfer is stored as two ADJUSTMENT movements whose idempotency keys are
 * `transfer:{transferId}:out` and `transfer:{transferId}:in`. The API reports
 * them as TRANSFER_OUT / TRANSFER_IN.
 *
 * Quantity sign convention: SALE, SALE_REVERSAL and INITIAL store a positive
 * quantity and the type says the direction (as the invoice-payment flow does);
 * ADJUSTMENT stores the signed change to on-hand stock.
 */

export const TRANSFER_KEY_PREFIX = "transfer:";
const TRANSFER_TYPES = ["TRANSFER_OUT", "TRANSFER_IN"] as const;
export const MCP_MOVEMENT_TYPES = [...Object.values(InventoryMovementType), ...TRANSFER_TYPES] as const;
export type McpMovementType = InventoryMovementType | (typeof TRANSFER_TYPES)[number];

/** Movement quantities are Decimal(14, 4). */
export function toQuantity(value: number): Prisma.Decimal {
  return new Prisma.Decimal(String(value)).toDecimalPlaces(4);
}

export function quantityNumber(value: Prisma.Decimal | null): number | null {
  return value == null ? null : Number(value);
}

export function assertInventoryEnabled(org: { inventoryTrackingEnabled: boolean }) {
  if (!org.inventoryTrackingEnabled) {
    throw ApiErrors.UNPROCESSABLE_ENTITY(
      'Inventory tracking is not enabled for this organization. Turn on "Track inventory (stock)" under Settings → Business.',
    );
  }
}

/** A warehouse of the organization, or a 404 that says it is not available. */
export async function getOrgWarehouse(
  db: Prisma.TransactionClient,
  organizationId: string,
  warehouseId: string,
) {
  const warehouse = await db.warehouse.findFirst({
    where: { id: warehouseId, organizationId },
    select: { id: true, name: true, code: true, isDefault: true },
  });
  if (!warehouse) throw ApiErrors.NOT_FOUND(`Warehouse ${warehouseId} is not available`);
  return warehouse;
}

/** A product of the organization that can hold stock (productKind GOOD). */
export async function getStockableProduct(
  db: Prisma.TransactionClient,
  organizationId: string,
  productId: string,
) {
  const product = await db.product.findFirst({
    where: { id: productId, organizationId },
    select: { id: true, name: true, sku: true, productKind: true, unit: true },
  });
  if (!product) throw ApiErrors.NOT_FOUND(`Product ${productId} not found`);
  if (product.productKind !== "GOOD") {
    throw ApiErrors.UNPROCESSABLE_ENTITY(
      `Only physical goods (productKind GOOD) have stock; "${product.name}" is a ${product.productKind}`,
    );
  }
  return product;
}

/** Atomically add `delta` (may be negative) to on-hand stock, creating the row if needed. */
export function applyStockDelta(
  db: Prisma.TransactionClient,
  params: { warehouseId: string; productId: string; delta: Prisma.Decimal },
) {
  return db.inventoryItem.upsert({
    where: {
      warehouseId_productId: { warehouseId: params.warehouseId, productId: params.productId },
    },
    create: {
      warehouseId: params.warehouseId,
      productId: params.productId,
      quantityOnHand: params.delta,
    },
    update: { quantityOnHand: { increment: params.delta } },
  });
}

/** Where-clause for a movement type filter, mapping TRANSFER_OUT / TRANSFER_IN onto stored rows. */
export function movementTypeWhere(type: string): Prisma.InventoryMovementWhereInput {
  if (type === "TRANSFER_OUT" || type === "TRANSFER_IN") {
    return {
      type: "ADJUSTMENT",
      idempotencyKey: {
        startsWith: TRANSFER_KEY_PREFIX,
        endsWith: type === "TRANSFER_OUT" ? ":out" : ":in",
      },
    };
  }
  if (type === "ADJUSTMENT") {
    return { type: "ADJUSTMENT", NOT: { idempotencyKey: { startsWith: TRANSFER_KEY_PREFIX } } };
  }
  if ((Object.values(InventoryMovementType) as string[]).includes(type)) {
    return { type: type as InventoryMovementType };
  }
  throw ApiErrors.BAD_REQUEST(`Unknown movement type "${type}". Use one of: ${MCP_MOVEMENT_TYPES.join(", ")}`);
}

export const movementInclude = {
  product: { select: { id: true, name: true, sku: true } },
  warehouse: { select: { id: true, name: true } },
} satisfies Prisma.InventoryMovementInclude;

type MovementRow = Prisma.InventoryMovementGetPayload<{ include: typeof movementInclude }>;

/**
 * Movement as returned to MCP: `type` includes TRANSFER_OUT / TRANSFER_IN,
 * `quantity` is always positive and `quantityChange` is the signed effect on stock.
 */
export function serializeMovement(movement: MovementRow) {
  const stored = Number(movement.quantity);
  let type: McpMovementType = movement.type;
  let quantityChange: number;
  let transferId: string | null = null;

  if (movement.type === "ADJUSTMENT" && movement.idempotencyKey.startsWith(TRANSFER_KEY_PREFIX)) {
    const [, id, direction] = movement.idempotencyKey.split(":");
    transferId = id ?? null;
    type = direction === "out" ? "TRANSFER_OUT" : "TRANSFER_IN";
    quantityChange = stored;
  } else if (movement.type === "ADJUSTMENT") {
    quantityChange = stored;
  } else if (movement.type === "SALE") {
    quantityChange = -stored;
  } else {
    quantityChange = stored;
  }

  return {
    id: movement.id,
    type,
    quantity: Math.abs(stored),
    quantityChange,
    product: movement.product,
    warehouse: movement.warehouse,
    note: movement.note,
    invoiceId: movement.invoiceId,
    transferId,
    idempotencyKey: movement.idempotencyKey,
    createdAt: movement.createdAt,
  };
}
