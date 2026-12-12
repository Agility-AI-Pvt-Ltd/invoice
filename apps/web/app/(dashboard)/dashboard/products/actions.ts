"use server";

import { prisma } from "@repo/db";
import { requireAuth } from "@/lib/auth";
import { revalidatePath } from "next/cache";
import { logger } from "@/lib/logger";
import {
  normalizeOptionalText,
  normalizeTaxRate,
  productConflictMessage,
  toStoredProductPrice,
} from "@/lib/domain/products";

/**
 * Normalizes optional string fields from FormData.
 * Returns null if empty, to avoid unique constraint issues with "" in Postgres.
 */
function normalize(val: FormDataEntryValue | null): string | null {
  return normalizeOptionalText(val);
}

export async function addProduct(formData: FormData) {
  const context = "action:product:add";
  try {
    const user = await requireAuth();
    const organizationId = user.ownedOrgs[0]?.id;
    if (!organizationId) throw new Error("No organization found");

    const name = normalize(formData.get("name"))!;
    const price = toStoredProductPrice(formData.get("price") as string);
    const hsnCode = normalize(formData.get("hsnCode"));
    const taxRate = normalizeTaxRate(formData.get("taxRate") as string);
    const sku = normalize(formData.get("sku"));
    const productKind = (formData.get("productKind") as "GOOD" | "SERVICE") || "SERVICE";

    await prisma.product.create({
      data: {
        organizationId,
        name,
        price,
        hsnCode,
        taxRate,
        sku,
        productKind,
      },
    });

    revalidatePath("/dashboard/products");
    return { success: true };
  } catch (err: any) {
    logger.error(context, "Failed to add product", err);
    const conflict = productConflictMessage(err);
    if (conflict) return { error: conflict };
    return { error: err.message || "An unexpected error occurred." };
  }
}

export async function updateProduct(id: string, formData: FormData) {
  const context = "action:product:update";
  try {
    const user = await requireAuth();
    const organizationId = user.ownedOrgs[0]?.id;
    if (!organizationId) throw new Error("No organization found");

    const name = normalize(formData.get("name"))!;
    const price = toStoredProductPrice(formData.get("price") as string);
    const hsnCode = normalize(formData.get("hsnCode"));
    const taxRate = normalizeTaxRate(formData.get("taxRate") as string);
    const sku = normalize(formData.get("sku"));
    const productKind = (formData.get("productKind") as "GOOD" | "SERVICE") || "SERVICE";

    await prisma.product.update({
      where: { id, organizationId },
      data: {
        name,
        price,
        hsnCode,
        taxRate,
        sku,
        productKind,
      },
    });

    revalidatePath("/dashboard/products");
    return { success: true };
  } catch (err: any) {
    logger.error(context, "Failed to update product", err, { productId: id });
    const conflict = productConflictMessage(err);
    if (conflict) return { error: conflict };
    return { error: err.message || "An unexpected error occurred." };
  }
}

export async function deleteProduct(id: string) {
  const context = "action:product:delete";
  try {
    const user = await requireAuth();
    const organizationId = user.ownedOrgs[0]?.id;
    if (!organizationId) throw new Error("No organization found");
    
    await prisma.product.delete({
      where: { id, organizationId }
    });

    revalidatePath("/dashboard/products");
    return { success: true };
  } catch (err: any) {
    logger.error(context, "Failed to delete product", err, { productId: id });
    return { error: err.message || "An unexpected error occurred." };
  }
}
