import type { z } from "zod";
import { ApiErrors } from "./errors";

/** Parse a query-string integer and clamp it to [min, max]. */
export function boundedInteger(value: string | null, fallback: number, min: number, max: number) {
  if (value === null || value.trim() === "") return fallback;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(Math.max(Math.trunc(parsed), min), max);
}

/** Read the request body as a JSON object or throw a 400. */
export async function readJsonObject(req: Request): Promise<Record<string, unknown>> {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    throw ApiErrors.BAD_REQUEST("Request body must be valid JSON");
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw ApiErrors.BAD_REQUEST("Request body must be a JSON object");
  }
  return body as Record<string, unknown>;
}

/** Validate a body with a zod schema, turning issues into one 400 message. */
export function parseWithSchema<T extends z.ZodType>(schema: T, body: unknown): z.infer<T> {
  const result = schema.safeParse(body);
  if (!result.success) {
    const message = result.error.issues
      .map((issue) => (issue.path.length ? `${issue.path.join(".")}: ${issue.message}` : issue.message))
      .join("; ");
    throw ApiErrors.BAD_REQUEST(message || "Invalid request body");
  }
  return result.data;
}

/** True when Prisma rejected a write because of a unique constraint. */
export function isUniqueConstraintError(err: unknown): err is { code: "P2002"; meta?: { target?: unknown } } {
  return (err as { code?: unknown } | null)?.code === "P2002";
}
