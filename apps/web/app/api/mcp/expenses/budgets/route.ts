import { NextResponse } from "next/server";
import { handleApiError } from "@/lib/errors";
import { computeExpenseBudgetRows } from "@/lib/expenses/summary";
import { getMcpApiSessionOrThrow } from "@/lib/mcp-api-auth";

/** Same payload as GET /api/expenses/budgets: { budgets: [{ id, category, limit, actual }] }. */
export async function GET(req: Request) {
  const context = "api:mcp:expenses:budgets";

  try {
    const { organization } = await getMcpApiSessionOrThrow(req.headers);
    const budgets = await computeExpenseBudgetRows(organization.id);
    return NextResponse.json({ budgets });
  } catch (error) {
    return handleApiError(error, context);
  }
}
