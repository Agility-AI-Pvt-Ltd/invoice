import { NextResponse } from "next/server";
import { prisma } from "@repo/db";
import { logApiAction } from "@/lib/api-utils";
import { productConflictMessage } from "@/lib/domain/products";
import { ApiErrors, handleApiError } from "@/lib/errors";
import { getMcpApiSessionOrThrow } from "@/lib/mcp-api-auth";
import { mcpProductSelect, parseMcpProductBody, serializeMcpProduct } from "@/lib/mcp-products";
import { readJsonObject } from "@/lib/mcp-route-utils";

type RouteContext = { params: Promise<{ id: string }> };

export async function GET(req: Request, { params }: RouteContext) {
  const context = "api:mcp:products:get";

  try {
    const { organization } = await getMcpApiSessionOrThrow(req.headers);
    const { id } = await params;

    const product = await prisma.product.findFirst({
      where: { id, organizationId: organization.id },
      select: {
        ...mcpProductSelect,
        inventoryItems: {
          select: {
            id: true,
            quantityOnHand: true,
            reorderPoint: true,
            updatedAt: true,
            warehouse: { select: { id: true, name: true, code: true, isDefault: true } },
          },
          orderBy: { warehouse: { name: "asc" } },
        },
      },
    });
    if (!product) throw ApiErrors.NOT_FOUND(`Product ${id} not found`);

    const { inventoryItems, ...rest } = product;
    const stock = inventoryItems.map((item) => ({
      id: item.id,
      warehouse: item.warehouse,
      quantityOnHand: Number(item.quantityOnHand),
      reorderPoint: item.reorderPoint == null ? null : Number(item.reorderPoint),
      updatedAt: item.updatedAt,
    }));

    return NextResponse.json({
      product: {
        ...serializeMcpProduct(rest),
        stock,
        totalOnHand: stock.reduce((sum, row) => sum + row.quantityOnHand, 0),
      },
      inventoryTrackingEnabled: organization.inventoryTrackingEnabled,
    });
  } catch (error) {
    return handleApiError(error, context);
  }
}

export async function PATCH(req: Request, { params }: RouteContext) {
  const context = "api:mcp:products:update";

  try {
    const { organization } = await getMcpApiSessionOrThrow(req.headers);
    const { id } = await params;
    const body = await readJsonObject(req);

    const existing = await prisma.product.findFirst({
      where: { id, organizationId: organization.id },
      select: { id: true },
    });
    if (!existing) throw ApiErrors.NOT_FOUND(`Product ${id} not found`);

    const { data, ignoredFields } = await parseMcpProductBody(body, organization.id);
    if (Object.keys(data).length === 0) {
      throw ApiErrors.BAD_REQUEST(
        ignoredFields.length
          ? `No storable fields to update (${ignoredFields.join(", ")} are not stored on products)`
          : "No fields to update",
      );
    }

    let product;
    try {
      product = await prisma.product.update({
        where: { id, organizationId: organization.id },
        data,
        select: mcpProductSelect,
      });
    } catch (err) {
      const conflict = productConflictMessage(err);
      if (conflict) throw ApiErrors.CONFLICT(conflict);
      throw err;
    }

    await logApiAction(prisma, organization.id, "Product", product.id, "UPDATED", {
      fields: Object.keys(data),
      source: "mcp",
    });

    return NextResponse.json({
      product: serializeMcpProduct(product),
      ...(ignoredFields.length ? { ignoredFields } : {}),
    });
  } catch (error) {
    return handleApiError(error, context);
  }
}
