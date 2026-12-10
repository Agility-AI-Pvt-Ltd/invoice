import { NextResponse } from "next/server";
import { prisma } from "@repo/db";
import { getOrCreateDefaultWarehouse } from "@/lib/domain/inventory";
import { handleApiError } from "@/lib/errors";
import { getMcpApiSessionOrThrow } from "@/lib/mcp-api-auth";
import { boundedInteger } from "@/lib/mcp-route-utils";

export async function GET(req: Request) {
  const context = "api:mcp:inventory:warehouses";

  try {
    const { organization } = await getMcpApiSessionOrThrow(req.headers);
    const url = new URL(req.url);
    const limit = boundedInteger(url.searchParams.get("limit"), 50, 1, 100);
    const offset = boundedInteger(url.searchParams.get("offset"), 0, 0, 10_000);
    const where = { organizationId: organization.id };

    // The dashboard creates the default warehouse on first use; do the same so
    // a tracking-enabled org always has a warehouse to put stock in.
    if (organization.inventoryTrackingEnabled && (await prisma.warehouse.count({ where })) === 0) {
      await getOrCreateDefaultWarehouse(prisma, organization.id);
    }

    const [warehouses, total] = await Promise.all([
      prisma.warehouse.findMany({
        where,
        select: {
          id: true,
          name: true,
          code: true,
          isDefault: true,
          createdAt: true,
          _count: { select: { inventoryItems: true } },
        },
        orderBy: [{ isDefault: "desc" }, { name: "asc" }],
        take: limit,
        skip: offset,
      }),
      prisma.warehouse.count({ where }),
    ]);

    return NextResponse.json({
      warehouses: warehouses.map(({ _count, ...warehouse }) => ({
        ...warehouse,
        productCount: _count.inventoryItems,
      })),
      total,
      hasMore: offset + warehouses.length < total,
      inventoryTrackingEnabled: organization.inventoryTrackingEnabled,
    });
  } catch (error) {
    return handleApiError(error, context);
  }
}
