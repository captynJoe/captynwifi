import type { Prisma } from "@prisma/client";
import { buildRadiusProjection } from "./radiusProjection.js";
import { applyRadiusProjectionRows, hasOtherActiveEntitlement } from "./radiusSqlApply.js";

// Writes a package's RADIUS rows for its current state: active until
// expiresAt, or removed (unless another active package shares the login).
export async function applyEntitlementRadius(
  tx: Prisma.TransactionClient,
  entitlement: {
    id: string;
    customerPhone: string;
    username: string;
    cleartextSecret: string;
    deviceMac: string | null;
    status: string;
    expiresAt: Date;
    rateLimit: string | null;
    deviceLimit: number;
    projection: { id: string } | null;
  },
  at = new Date()
) {
  const isActive = entitlement.status === "active" && entitlement.expiresAt > at;
  if (!isActive) {
    const keepRows = await hasOtherActiveEntitlement(tx, entitlement.username, entitlement.id, at);
    if (!keepRows) {
      await tx.$executeRaw`DELETE FROM radcheck WHERE username = ${entitlement.username}`;
      await tx.$executeRaw`DELETE FROM radreply WHERE username = ${entitlement.username}`;
    }
    if (entitlement.projection) {
      await tx.wifiRadiusProjection.update({
        where: { id: entitlement.projection.id },
        data: { status: "applied", lastError: null, appliedAt: at }
      });
    }
    return entitlement.projection;
  }

  const durationSeconds = Math.max(60, Math.round((entitlement.expiresAt.getTime() - at.getTime()) / 1000));
  const projection = buildRadiusProjection({
    entitlementId: entitlement.id,
    phone: entitlement.customerPhone,
    username: entitlement.username,
    password: entitlement.cleartextSecret,
    deviceMac: entitlement.deviceMac,
    expiresAt: entitlement.expiresAt,
    durationSeconds,
    rateLimit: entitlement.rateLimit,
    deviceLimit: entitlement.deviceLimit
  });

  await applyRadiusProjectionRows(tx, projection.username, projection.checkItems, projection.replyItems);
  if (entitlement.projection) {
    return tx.wifiRadiusProjection.update({
      where: { id: entitlement.projection.id },
      data: {
        username: projection.username,
        checkItems: projection.checkItems,
        replyItems: projection.replyItems,
        status: "applied",
        lastError: null,
        appliedAt: at
      }
    });
  }

  return tx.wifiRadiusProjection.create({
    data: {
      entitlementId: entitlement.id,
      username: projection.username,
      checkItems: projection.checkItems,
      replyItems: projection.replyItems,
      status: "applied",
      appliedAt: at
    }
  });
}
