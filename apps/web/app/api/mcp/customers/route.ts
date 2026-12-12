import { NextResponse } from "next/server";
import { Prisma, prisma } from "@repo/db";
import { handleApiError } from "@/lib/errors";
import { getMcpApiSessionOrThrow } from "@/lib/mcp-api-auth";
import { mcpCustomerSelect } from "@/lib/mcp-customers";
import { boundedInteger } from "@/lib/mcp-route-utils";

export async function GET(req: Request) {
  const context = "api:mcp:customers:list";

  try {
    const { organization } = await getMcpApiSessionOrThrow(req.headers);
    const url = new URL(req.url);
    const search = (url.searchParams.get("search") || url.searchParams.get("q"))?.trim();
    const limit = boundedInteger(url.searchParams.get("limit"), 50, 1, 100);
    const offset = boundedInteger(url.searchParams.get("offset"), 0, 0, 10_000);

    const where: Prisma.CustomerWhereInput = {
      organizationId: organization.id,
    };

    if (search) {
      where.OR = [
        { name: { contains: search, mode: "insensitive" } },
        { email: { contains: search, mode: "insensitive" } },
        { phone: { contains: search } },
        { gstin: { contains: search, mode: "insensitive" } },
      ];
    }

    const [customers, total] = await Promise.all([
      prisma.customer.findMany({
        where,
        select: mcpCustomerSelect,
        orderBy: { name: "asc" },
        take: limit,
        skip: offset,
      }),
      prisma.customer.count({ where }),
    ]);

    return NextResponse.json({
      customers,
      total,
      hasMore: offset + customers.length < total,
    });
  } catch (error) {
    return handleApiError(error, context);
  }
}
