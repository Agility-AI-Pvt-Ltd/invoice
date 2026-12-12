import { NextResponse } from "next/server";
import { prisma } from "@repo/db";
import { logApiAction } from "@/lib/api-utils";
import { ApiErrors, handleApiError } from "@/lib/errors";
import { getMcpApiSessionOrThrow } from "@/lib/mcp-api-auth";
import { mcpCustomerSelect, parseMcpCustomerUpdate } from "@/lib/mcp-customers";
import { readJsonObject } from "@/lib/mcp-route-utils";

type RouteContext = { params: Promise<{ id: string }> };

export async function GET(req: Request, { params }: RouteContext) {
  const context = "api:mcp:customers:get";

  try {
    const { organization } = await getMcpApiSessionOrThrow(req.headers);
    const { id } = await params;

    const customer = await prisma.customer.findFirst({
      where: { id, organizationId: organization.id },
      select: mcpCustomerSelect,
    });
    if (!customer) throw ApiErrors.NOT_FOUND(`Customer ${id} not found`);

    return NextResponse.json({ customer });
  } catch (error) {
    return handleApiError(error, context);
  }
}

export async function PATCH(req: Request, { params }: RouteContext) {
  const context = "api:mcp:customers:update";

  try {
    const { organization } = await getMcpApiSessionOrThrow(req.headers);
    const { id } = await params;
    const data = parseMcpCustomerUpdate(await readJsonObject(req));

    const existing = await prisma.customer.findFirst({
      where: { id, organizationId: organization.id },
      select: { id: true },
    });
    if (!existing) throw ApiErrors.NOT_FOUND(`Customer ${id} not found`);

    // Same duplicate-name rule as POST /api/customers.
    if (data.name) {
      const duplicate = await prisma.customer.findFirst({
        where: {
          organizationId: organization.id,
          id: { not: id },
          name: { equals: data.name, mode: "insensitive" },
        },
        select: { id: true },
      });
      if (duplicate) throw ApiErrors.CONFLICT(`Customer "${data.name}" already exists`);
    }

    const customer = await prisma.customer.update({
      where: { id, organizationId: organization.id },
      data,
      select: mcpCustomerSelect,
    });

    await logApiAction(prisma, organization.id, "Customer", customer.id, "UPDATED", {
      fields: Object.keys(data),
      source: "mcp",
    });

    return NextResponse.json({ customer });
  } catch (error) {
    return handleApiError(error, context);
  }
}
