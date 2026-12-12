import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@repo/db";
import { ApiErrors, handleApiError } from "@/lib/errors";
import { getMcpApiSessionOrThrow } from "@/lib/mcp-api-auth";
import {
  TRANSFER_KEY_PREFIX,
  applyStockDelta,
  assertInventoryEnabled,
  getOrgWarehouse,
  getStockableProduct,
  movementInclude,
  serializeMovement,
  toQuantity,
} from "@/lib/mcp-inventory";
import { parseWithSchema, readJsonObject } from "@/lib/mcp-route-utils";

const transferBodySchema = z.object({
  fromWarehouseId: z.string().min(1, "fromWarehouseId is required"),
  toWarehouseId: z.string().min(1, "toWarehouseId is required"),
  productId: z.string().min(1, "productId is required"),
  quantity: z.number(),
  note: z.string().max(500).optional(),
});

/**
 * Move stock between two warehouses of the organization. Recorded as a paired
 * TRANSFER_OUT / TRANSFER_IN movement (stored as ADJUSTMENT rows, see lib/mcp-inventory).
 */
export async function POST(req: Request) {
  const context = "api:mcp:inventory:transfers:create";

  try {
    const { organization } = await getMcpApiSessionOrThrow(req.headers);
    const body = parseWithSchema(transferBodySchema, await readJsonObject(req));

    if (body.fromWarehouseId === body.toWarehouseId) {
      throw ApiErrors.BAD_REQUEST("Source and destination warehouses must be different");
    }
    const quantity = toQuantity(body.quantity);
    if (quantity.lte(0)) throw ApiErrors.BAD_REQUEST("quantity must be greater than 0");
    assertInventoryEnabled(organization);

    const transferId = randomUUID();
    const note = body.note?.trim() || null;

    const result = await prisma.$transaction(async (tx) => {
      const product = await getStockableProduct(tx, organization.id, body.productId);
      const from = await getOrgWarehouse(tx, organization.id, body.fromWarehouseId);
      const to = await getOrgWarehouse(tx, organization.id, body.toWarehouseId);

      // Conditional decrement so concurrent transfers cannot overdraw the source.
      const debited = await tx.inventoryItem.updateMany({
        where: { warehouseId: from.id, productId: product.id, quantityOnHand: { gte: quantity } },
        data: { quantityOnHand: { decrement: quantity } },
      });
      if (debited.count === 0) {
        const source = await tx.inventoryItem.findUnique({
          where: { warehouseId_productId: { warehouseId: from.id, productId: product.id } },
          select: { quantityOnHand: true },
        });
        const available = source ? Number(source.quantityOnHand) : 0;
        throw ApiErrors.UNPROCESSABLE_ENTITY(
          `Insufficient stock in ${from.name}: ${available} available, ${Number(quantity)} requested`,
          { available, requested: Number(quantity) },
        );
      }
      const toItem = await applyStockDelta(tx, {
        warehouseId: to.id,
        productId: product.id,
        delta: quantity,
      });
      const fromItem = await tx.inventoryItem.findUniqueOrThrow({
        where: { warehouseId_productId: { warehouseId: from.id, productId: product.id } },
      });

      const out = await tx.inventoryMovement.create({
        data: {
          organizationId: organization.id,
          warehouseId: from.id,
          productId: product.id,
          type: "ADJUSTMENT",
          quantity: quantity.negated(),
          note: note ? `Transfer to ${to.name}: ${note}` : `Transfer to ${to.name}`,
          idempotencyKey: `${TRANSFER_KEY_PREFIX}${transferId}:out`,
        },
        include: movementInclude,
      });
      const inbound = await tx.inventoryMovement.create({
        data: {
          organizationId: organization.id,
          warehouseId: to.id,
          productId: product.id,
          type: "ADJUSTMENT",
          quantity,
          note: note ? `Transfer from ${from.name}: ${note}` : `Transfer from ${from.name}`,
          idempotencyKey: `${TRANSFER_KEY_PREFIX}${transferId}:in`,
        },
        include: movementInclude,
      });

      return { product, from, to, fromItem, toItem, movements: [out, inbound] };
    });

    return NextResponse.json(
      {
        transferId,
        product: result.product,
        quantity: Number(quantity),
        from: { ...result.from, quantityOnHand: Number(result.fromItem.quantityOnHand) },
        to: { ...result.to, quantityOnHand: Number(result.toItem.quantityOnHand) },
        note,
        movements: result.movements.map(serializeMovement),
      },
      { status: 201 },
    );
  } catch (error) {
    return handleApiError(error, context);
  }
}
