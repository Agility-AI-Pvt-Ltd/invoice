import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@repo/db";
import { ApiErrors, handleApiError } from "@/lib/errors";
import { getMcpApiSessionOrThrow } from "@/lib/mcp-api-auth";
import {
  assertInventoryEnabled,
  getOrgWarehouse,
  getStockableProduct,
  movementInclude,
  quantityNumber,
  serializeMovement,
  toQuantity,
} from "@/lib/mcp-inventory";
import { parseWithSchema, readJsonObject } from "@/lib/mcp-route-utils";

type RouteContext = { params: Promise<{ productId: string }> };

export async function GET(req: Request, { params }: RouteContext) {
  const context = "api:mcp:inventory:stock:get";

  try {
    const { organization } = await getMcpApiSessionOrThrow(req.headers);
    const { productId } = await params;

    const [product, warehouses] = await Promise.all([
      prisma.product.findFirst({
        where: { id: productId, organizationId: organization.id },
        select: { id: true, name: true, sku: true, productKind: true, unit: true },
      }),
      prisma.warehouse.findMany({
        where: { organizationId: organization.id },
        select: {
          id: true,
          name: true,
          code: true,
          isDefault: true,
          inventoryItems: {
            where: { productId },
            select: { quantityOnHand: true, reorderPoint: true, updatedAt: true },
          },
        },
        orderBy: [{ isDefault: "desc" }, { name: "asc" }],
      }),
    ]);
    if (!product) throw ApiErrors.NOT_FOUND(`Product ${productId} not found`);

    const stock = warehouses.map(({ inventoryItems, ...warehouse }) => {
      const item = inventoryItems[0];
      const quantityOnHand = item ? Number(item.quantityOnHand) : 0;
      const reorderPoint = item ? quantityNumber(item.reorderPoint) : null;
      return {
        warehouse,
        quantityOnHand,
        reorderPoint,
        isLowStock: reorderPoint != null && quantityOnHand <= reorderPoint,
        hasStockRecord: Boolean(item),
        updatedAt: item?.updatedAt ?? null,
      };
    });

    return NextResponse.json({
      product,
      stock,
      totalOnHand: stock.reduce((sum, row) => sum + row.quantityOnHand, 0),
      inventoryTrackingEnabled: organization.inventoryTrackingEnabled,
    });
  } catch (error) {
    return handleApiError(error, context);
  }
}

const stockSetSchema = z.object({
  warehouseId: z.string().min(1, "warehouseId is required"),
  quantityOnHand: z.number().min(0, "quantityOnHand cannot be negative"),
  reorderPoint: z.number().min(0, "reorderPoint cannot be negative").nullable().optional(),
  note: z.string().max(500).optional(),
});

/** Set on-hand stock to an absolute quantity and record the difference as a movement. */
export async function PATCH(req: Request, { params }: RouteContext) {
  const context = "api:mcp:inventory:stock:set";

  try {
    const { organization } = await getMcpApiSessionOrThrow(req.headers);
    const { productId } = await params;
    const body = parseWithSchema(stockSetSchema, await readJsonObject(req));
    assertInventoryEnabled(organization);

    const target = toQuantity(body.quantityOnHand);
    const reorderPoint =
      body.reorderPoint === undefined
        ? undefined
        : body.reorderPoint === null
          ? null
          : toQuantity(body.reorderPoint);

    const result = await prisma.$transaction(async (tx) => {
      const product = await getStockableProduct(tx, organization.id, productId);
      const warehouse = await getOrgWarehouse(tx, organization.id, body.warehouseId);

      const current = await tx.inventoryItem.findUnique({
        where: { warehouseId_productId: { warehouseId: warehouse.id, productId } },
      });
      const item = current
        ? await tx.inventoryItem.update({
            where: { id: current.id },
            data: {
              quantityOnHand: target,
              ...(reorderPoint !== undefined ? { reorderPoint } : {}),
            },
          })
        : await tx.inventoryItem.create({
            data: {
              warehouseId: warehouse.id,
              productId,
              quantityOnHand: target,
              reorderPoint: reorderPoint ?? null,
            },
          });

      const previous = current?.quantityOnHand ?? toQuantity(0);
      const change = target.minus(previous);
      const movement = change.isZero()
        ? null
        : await tx.inventoryMovement.create({
            data: {
              organizationId: organization.id,
              warehouseId: warehouse.id,
              productId,
              type: current ? "ADJUSTMENT" : "INITIAL",
              quantity: current ? change : target,
              note: body.note ?? "Stock level set via MCP",
              idempotencyKey: `mcp-stock-set:${randomUUID()}`,
            },
            include: movementInclude,
          });

      return { product, warehouse, item, previous, change, movement };
    });

    return NextResponse.json({
      product: result.product,
      warehouse: result.warehouse,
      quantityOnHand: Number(result.item.quantityOnHand),
      reorderPoint: quantityNumber(result.item.reorderPoint),
      previousQuantityOnHand: Number(result.previous),
      change: Number(result.change),
      movement: result.movement ? serializeMovement(result.movement) : null,
    });
  } catch (error) {
    return handleApiError(error, context);
  }
}
