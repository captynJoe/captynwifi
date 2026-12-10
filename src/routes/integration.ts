import { Router } from "express";
import type { WifiEntitlementStatus } from "@prisma/client";
import { z } from "zod";
import { createLinkCode } from "../services/linkCode.js";
import { prisma } from "../prisma.js";
import { formatDarajaMsisdn } from "../services/mpesa.js";
import { issueVoucher } from "../services/voucherIssuance.js";
import { normalizeKenyaPhone } from "../lib/phone.js";

const MAX_BULK_VOUCHER_RECIPIENTS = 200;
const MAX_LIST_TAKE = 200;

function toJsonSafe<T>(value: T): T {
  return JSON.parse(
    JSON.stringify(value, (_key, nestedValue) => (typeof nestedValue === "bigint" ? nestedValue.toString() : nestedValue))
  );
}
function sendData(res: import("express").Response, data: unknown) {
  return res.json({ data: toJsonSafe(data) });
}

export const integrationRouter = Router();

// Housing resident app "Get free WiFi": Housing vouches for the tenant's
// phone and house and gets a one-time code to type on the WiFi portal.
const linkCodeSchema = z.object({
  phone: z.string().trim().min(7),
  buildingId: z.string().trim().min(1),
  houseNumber: z.string().trim().min(1),
  tenancyId: z.string().trim().min(1)
});

integrationRouter.post("/housing/link-codes", async (req, res, next) => {
  try {
    const parsed = linkCodeSchema.parse(req.body);
    const phone = formatDarajaMsisdn(parsed.phone);
    if (!phone) return res.status(400).json({ error: "The tenant's phone number isn't a valid Kenyan number." });
    const record = await createLinkCode(prisma, { ...parsed, phone });
    return res.status(201).json({ data: { code: record.code, expiresAt: record.expiresAt } });
  } catch (error) {
    return next(error);
  }
});

const bulkVoucherSchema = z.object({
  planId: z.string().trim().min(1),
  phones: z.array(z.string().trim().min(1)).min(1).max(MAX_BULK_VOUCHER_RECIPIENTS),
  deviceMac: z.string().trim().optional().nullable()
});

const revokeSchema = z.object({
  status: z.enum(["revoked", "suspended"]).default("revoked")
});

/**
 * Admin-proxy surface for Housing's building-scoped Wi-Fi Department view.
 * Guarded by the same shared integration token as the rest of this router
 * (see server.ts mount) — no per-caller identity, matching the existing
 * housing<->wifi integration pattern.
 */

integrationRouter.get("/housing/sites/:siteId/plans", async (req, res, next) => {
  try {
    const siteId = req.params.siteId?.trim();
    if (!siteId) return res.status(400).json({ error: "siteId is required" });

    const data = await prisma.wifiPlan.findMany({
      where: { siteId, enabled: true },
      orderBy: { durationSeconds: "asc" }
    });
    return sendData(res, data);
  } catch (error) {
    return next(error);
  }
});

integrationRouter.get("/housing/sites/:siteId/entitlements", async (req, res, next) => {
  try {
    const siteId = req.params.siteId?.trim();
    if (!siteId) return res.status(400).json({ error: "siteId is required" });

    const phone = typeof req.query.phone === "string" ? normalizeKenyaPhone(req.query.phone) : undefined;
    const status = typeof req.query.status === "string" ? req.query.status : undefined;
    const take = Math.min(MAX_LIST_TAKE, Math.max(1, Number(req.query.take) || MAX_LIST_TAKE));

    const data = await prisma.wifiEntitlement.findMany({
      where: {
        siteId,
        ...(phone ? { customerPhone: phone } : {}),
        ...(status ? { status: status as WifiEntitlementStatus } : {})
      },
      orderBy: { createdAt: "desc" },
      take,
      include: { plan: true, projection: true }
    });
    return sendData(res, data);
  } catch (error) {
    return next(error);
  }
});

integrationRouter.get("/housing/sites/:siteId/sessions", async (req, res, next) => {
  try {
    const siteId = req.params.siteId?.trim();
    if (!siteId) return res.status(400).json({ error: "siteId is required" });

    const siteEntitlements = await prisma.wifiEntitlement.findMany({
      where: { siteId },
      select: { username: true }
    });
    const usernames = [...new Set(siteEntitlements.map((item) => item.username))];
    if (!usernames.length) return sendData(res, []);

    const data = await prisma.wifiAccountingSession.findMany({
      where: { username: { in: usernames } },
      orderBy: { updatedAt: "desc" },
      take: MAX_LIST_TAKE
    });
    return sendData(res, data);
  } catch (error) {
    return next(error);
  }
});

integrationRouter.get("/housing/sites/:siteId/entitlements/:entitlementId/usage", async (req, res, next) => {
  try {
    const siteId = req.params.siteId?.trim();
    const entitlementId = req.params.entitlementId?.trim();
    if (!siteId || !entitlementId) {
      return res.status(400).json({ error: "siteId and entitlementId are required" });
    }

    const entitlement = await prisma.wifiEntitlement.findFirst({
      where: { id: entitlementId, siteId },
      include: { plan: true }
    });
    if (!entitlement) return res.status(404).json({ error: "Entitlement not found for this site" });

    const sessions = await prisma.wifiAccountingSession.findMany({
      where: { username: entitlement.username },
      orderBy: { updatedAt: "desc" },
      take: MAX_LIST_TAKE
    });

    const totalInputOctets = sessions.reduce((sum, item) => sum + (item.inputOctets ?? 0n), 0n);
    const totalOutputOctets = sessions.reduce((sum, item) => sum + (item.outputOctets ?? 0n), 0n);

    return sendData(res, {
      entitlement: {
        id: entitlement.id,
        status: entitlement.status,
        startsAt: entitlement.startsAt,
        expiresAt: entitlement.expiresAt,
        plan: entitlement.plan
      },
      totalInputOctets,
      totalOutputOctets,
      sessionCount: sessions.length
    });
  } catch (error) {
    return next(error);
  }
});

integrationRouter.post("/housing/sites/:siteId/vouchers/bulk", async (req, res, next) => {
  try {
    const siteId = req.params.siteId?.trim();
    if (!siteId) return res.status(400).json({ error: "siteId is required" });

    const data = bulkVoucherSchema.parse(req.body);
    const plan = await prisma.wifiPlan.findFirst({ where: { id: data.planId, siteId } });
    if (!plan) return res.status(404).json({ error: "Package not found for this site" });

    const uniquePhones = [...new Set(data.phones.map((phone) => normalizeKenyaPhone(phone)).filter(Boolean))];

    const results: Array<
      | { phone: string; status: "created"; code: string; expiresAt: Date }
      | { phone: string; status: "failed"; error: string }
    > = [];

    for (const phone of uniquePhones) {
      try {
        const issued = await issueVoucher(plan, { customerPhone: phone, deviceMac: data.deviceMac ?? null, issuedBy: { id: "captyn-housing", name: "CAPTYN Housing" }, startOnFirstUse: false });
        results.push({ phone, status: "created", code: issued.code, expiresAt: issued.expiresAt });
      } catch (error) {
        results.push({ phone, status: "failed", error: error instanceof Error ? error.message : "Voucher creation failed" });
      }
    }

    const created = results.filter((item) => item.status === "created").length;
    return res.status(201).json({
      data: { results, summary: { created, failed: results.length - created } }
    });
  } catch (error) {
    return next(error);
  }
});

// Scoped to the building's site like the rest of this surface, so the shared
// token can't revoke a walk-in customer's access on another site.
integrationRouter.post("/housing/sites/:siteId/entitlements/:id/revoke", async (req, res, next) => {
  try {
    const siteId = req.params.siteId?.trim();
    const id = req.params.id?.trim();
    if (!siteId || !id) return res.status(400).json({ error: "siteId and entitlement id are required" });
    const data = revokeSchema.parse(req.body ?? {});

    const entitlement = await prisma.wifiEntitlement.findFirst({ where: { id, siteId }, include: { projection: true } });
    if (!entitlement) return res.status(404).json({ error: "Entitlement not found for this site" });

    const updated = await prisma.$transaction(async (tx) => {
      const result = await tx.wifiEntitlement.update({ where: { id }, data: { status: data.status } });
      if (entitlement.projection) {
        // Reset to "pending" so the RADIUS SQL worker's next tick sees this
        // entitlement is no longer active and deletes its radcheck/radreply
        // rows (see radiusSqlWorker.ts's applyProjection). This blocks future
        // re-authentication; it does not force-drop an already-connected
        // session (that needs MikroTik CoA, which this service doesn't do).
        await tx.wifiRadiusProjection.update({
          where: { id: entitlement.projection.id },
          data: { status: "pending", lastError: null }
        });
      }
      return result;
    });

    return sendData(res, updated);
  } catch (error) {
    return next(error);
  }
});
