import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { InventoryMovementType, Prisma, prisma } from "@repo/db";
import { ApiErrors, handleApiError } from "@/lib/errors";
import { getMcpApiSessionOrThrow } from "@/lib/mcp-api-auth";
import {
  MCP_MOVEMENT_TYPES,
  applyStockDelta,
  assertInventoryEnabled,
  getOrgWarehouse,
  getStockableProduct,
  movementInclude,
  movementTypeWhere,
  serializeMovement,
  toQuantity,
} from "@/lib/mcp-inventory";
import {
  boundedInteger,
  isUniqueConstraintError,
  parseWithSchema,
  readJsonObject,
} from "@/lib/mcp-route-utils";

export async function GET(req: Request) {
  const context = "api:mcp:inventory:movements:list";

  try {
    const { organization } = await getMcpApiSessionOrThrow(req.headers);
    const url = new URL(req.url);
    const productId = url.searchParams.get("productId");
    const warehouseId = url.searchParams.get("warehouseId");
    const type = url.searchParams.get("type")?.trim().toUpperCase();
    const limit = boundedInteger(url.searchParams.get("limit"), 50, 1, 100);
    const offset = boundedInteger(url.searchParams.get("offset"), 0, 0, 10_000);

    const where: Prisma.InventoryMovementWhereInput = {
      organizationId: organization.id,
      ...(type ? movementTypeWhere(type) : {}),
    };
    if (productId) where.productId = productId;
    if (warehouseId) where.warehouseId = warehouseId;

    const [movements, total] = await Promise.all([
      prisma.inventoryMovement.findMany({
        where,
        include: movementInclude,
        orderBy: { createdAt: "desc" },
        take: limit,
        skip: offset,
      }),
      prisma.inventoryMovement.count({ where }),
    ]);

    return NextResponse.json({
      movements: movements.map(serializeMovement),
      total,
      hasMore: offset + movements.length < total,
      inventoryTrackingEnabled: organization.inventoryTrackingEnabled,
    });
  } catch (error) {
    return handleApiError(error, context);
  }
}

const movementBodySchema = z.object({
  productId: z.string().min(1, "productId is required"),
  warehouseId: z.string().min(1, "warehouseId is required"),
  type: z.string().min(1, "type is required"),
  quantity: z.number(),
  note: z.string().max(500).optional(),
  idempotencyKey: z.string().min(1).max(200).optional(),
});

/**
 * Record a stock movement and update on-hand stock.
 * SALE removes `quantity`; SALE_REVERSAL and INITIAL add it; ADJUSTMENT applies
 * a signed `quantity` (negative removes). Transfers go through /transfers.
 */
export async function POST(req: Request) {
  const context = "api:mcp:inventory:movements:create";

  try {
    const { organization } = await getMcpApiSessionOrThrow(req.headers);
    const body = parseWithSchema(movementBodySchema, await readJsonObject(req));
    const type = body.type.trim().toUpperCase();

    if (type === "TRANSFER_OUT" || type === "TRANSFER_IN") {
      throw ApiErrors.BAD_REQUEST(
        "Transfers move stock between two warehouses; use POST /api/mcp/inventory/transfers (inventory_transfer_create) instead",
      );
    }
    if (!(Object.values(InventoryMovementType) as string[]).includes(type)) {
      throw ApiErrors.BAD_REQUEST(
        `Unknown movement type "${body.type}". Use one of: ${MCP_MOVEMENT_TYPES.filter((t) => !t.startsWith("TRANSFER_")).join(", ")}`,
      );
    }
    const movementType = type as InventoryMovementType;
    assertInventoryEnabled(organization);

    const quantity = toQuantity(body.quantity);
    if (movementType === "ADJUSTMENT") {
      if (quantity.isZero()) throw ApiErrors.BAD_REQUEST("quantity must not be 0 for an ADJUSTMENT");
    } else if (quantity.lte(0)) {
      throw ApiErrors.BAD_REQUEST(`quantity must be greater than 0 for ${movementType}`);
    }
    const delta = movementType === "SALE" ? quantity.negated() : quantity;

    // Namespace caller keys per organization: the column is globally unique.
    const idempotencyKey = body.idempotencyKey
      ? `mcp:${organization.id}:${body.idempotencyKey}`
      : `mcp-movement:${randomUUID()}`;

    const findExisting = () =>
      prisma.inventoryMovement.findUnique({
        where: { idempotencyKey },
        include: movementInclude,
      });

    const duplicateResponse = async (
      existing: NonNullable<Awaited<ReturnType<typeof findExisting>>>,
    ) => {
      const item = await prisma.inventoryItem.findUnique({
        where: {
          warehouseId_productId: { warehouseId: existing.warehouseId, productId: existing.productId },
        },
        select: { quantityOnHand: true },
      });
      return NextResponse.json({
        movement: serializeMovement(existing),
        quantityOnHand: item ? Number(item.quantityOnHand) : null,
        duplicate: true,
      });
    };

    if (body.idempotencyKey) {
      const existing = await findExisting();
      if (existing) return duplicateResponse(existing);
    }

    let result;
    try {
      result = await prisma.$transaction(async (tx) => {
        await getStockableProduct(tx, organization.id, body.productId);
        const warehouse = await getOrgWarehouse(tx, organization.id, body.warehouseId);
        const item = await applyStockDelta(tx, {
          warehouseId: warehouse.id,
          productId: body.productId,
          delta,
        });
        const movement = await tx.inventoryMovement.create({
          data: {
            organizationId: organization.id,
            warehouseId: warehouse.id,
            productId: body.productId,
            type: movementType,
            quantity,
            note: body.note ?? null,
            idempotencyKey,
          },
          include: movementInclude,
        });
        return { item, movement };
      });
    } catch (err) {
      // A concurrent request with the same idempotency key won the race.
      if (body.idempotencyKey && isUniqueConstraintError(err)) {
        const existing = await findExisting();
        if (existing) return duplicateResponse(existing);
      }
      throw err;
    }

    return NextResponse.json(
      {
        movement: serializeMovement(result.movement),
        quantityOnHand: Number(result.item.quantityOnHand),
        duplicate: false,
      },
      { status: 201 },
    );
  } catch (error) {
    return handleApiError(error, context);
  }
}
