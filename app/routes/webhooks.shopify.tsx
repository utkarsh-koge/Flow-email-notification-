import type { ActionFunctionArgs } from "@remix-run/node";
import { authenticate } from "../shopify.server";
import { resolveTopicInfo } from "app/services/topicMapper.server";
import { resolveWebhookActor } from "app/services/webhookActorResolver.server";
import { extractMinimalPayload } from "app/utils/extractMinimalPayload";
import { generateEmailHtml } from "app/utils/emailTemplate";
import prisma from "../db.server";

// ── Normalise resourceTypes coming from Prisma (PostgreSQL String[] column) ──
// PostgreSQL stores String[] as a native array; Prisma returns it as string[].
// This helper normalises all edge-cases (null, non-string, legacy strings) safely.
function safeParseResourceTypes(raw: unknown): string[] {
    if (raw === null || raw === undefined) return [];

    // Already an array (Prisma returned a parsed value)
    if (Array.isArray(raw)) {
        return raw.filter((v): v is string => typeof v === "string");
    }

    // Must be a string from here on
    if (typeof raw !== "string") return [];

    const trimmed = raw.trim();
    if (!trimmed) return [];

    try {
        const parsed = JSON.parse(trimmed);
        if (Array.isArray(parsed)) return parsed.filter((v): v is string => typeof v === "string");
        return [];
    } catch {
        // Fallback: plain comma-separated string (legacy format)
        return trimmed.split(",").map((s) => s.trim()).filter(Boolean);
    }
}

// ─────────────────────────────────────────────────────────────────────────────
// ACTION  — respond immediately to Shopify, process in background
// ─────────────────────────────────────────────────────────────────────────────

export const action = async ({ request }: ActionFunctionArgs) => {
    const { topic, shop, payload, admin } = await authenticate.webhook(request);

    console.log(`[Webhook] topic=${topic}  shop=${shop}`);

    // Fire-and-forget — respond 200 immediately
    processWebhook({ topic, shop, payload, admin }).catch((err) => {
        console.error("[Webhook] Unhandled error:", err);
    });

    return new Response(null, { status: 200 });
};

// ─────────────────────────────────────────────────────────────────────────────
// CORE PROCESSING  (simple 4-step flow)
//
//  1. Resolve topicInfo → get resourceType. If unknown, STOP.
//  2. Check DB session → is resourceType enabled? If not, STOP.
//  3. Resolve who made the change (changedBy) via Events API.
//  4. Build email HTML and trigger Shopify Flow. Done.
// ─────────────────────────────────────────────────────────────────────────────

async function processWebhook({
    topic,
    shop,
    payload,
    admin,
}: {
    topic: string;
    shop: string;
    payload: Record<string, unknown>;
    admin: any;
}) {
    // ── STEP 1: Resolve resourceType from topic ────────────────────────────
    const topicInfo = resolveTopicInfo(topic);

    if (!topicInfo) {
        console.log(`[Webhook] Unknown topic "${topic}" — ignoring.`);
        return;
    }

    const { resourceType, eventAction } = topicInfo;
    console.log(`[Webhook] resourceType="${resourceType}"  eventAction="${eventAction}"`);

    // ── STEP 2: Check if this resourceType is enabled in DB ────────────────
    const sessionRow = await prisma.session.findFirst({
        where: { shop, isOnline: false },
        select: { resourceTypes: true },
    }).catch(() => null);

    const enabledTypes = safeParseResourceTypes(sessionRow?.resourceTypes);

    if (!enabledTypes.includes(resourceType)) {
        console.log(`[Webhook] "${resourceType}" not enabled — ignoring.`);
        return;
    }

    console.log(`[Webhook] "${resourceType}" is enabled — triggering Flow.`);

    // ── STEP 3: Trigger Shopify Flow ───────────────────────────────────────
    if (!admin) {
        console.error("[Webhook] No admin client available — cannot trigger Flow.");
        return;
    }

    const timestamp =
        (payload?.updated_at as string | undefined) ||
        (payload?.created_at as string | undefined) ||
        new Date().toISOString();

    const createdAt = formatTimestamp(timestamp);

    // ── STEP 3: Resolve who triggered this event ───────────────────────────
    let changedBy = "Don't Know";
    try {
        changedBy = await resolveWebhookActor({ admin, topic, timestamp });
        console.log(`[Webhook] changedBy="${changedBy}"`);
    } catch (actorErr) {
        console.warn(`[Webhook] Could not resolve actor — defaulting to "Don't Know":`, actorErr);
    }

    // ── STEP 4: Build email and trigger Shopify Flow ───────────────────────
    let minimalPayload: Record<string, unknown> = {};
    try {
        minimalPayload = extractMinimalPayload(resourceType, payload);
    } catch {
        // Use empty payload if extraction fails
    }

    let emailBody = "";
    try {
        emailBody = generateEmailHtml({
            resourceType,
            eventType: eventAction.toLowerCase(),
            createdAt,
            changedBy,
            payload: minimalPayload,
        });
    } catch {
        // Use empty body if generation fails
    }

    try {
        const res = await admin.graphql(
            `#graphql
            mutation flowTriggerReceive($handle: String!, $payload: JSON!) {
                flowTriggerReceive(handle: $handle, payload: $payload) {
                    userErrors { field message }
                }
            }`,
            {
                variables: {
                    handle: "order-email-trigger",
                    payload: {
                        resourceType,
                        eventType: eventAction.toLowerCase(),
                        createdAt,
                        emailBody,
                    },
                },
            }
        );

        const json = await res.json();
        const errors = json.data?.flowTriggerReceive?.userErrors ?? [];

        if (errors.length > 0) {
            errors.forEach((e: { field: string; message: string }) =>
                console.error(`[Webhook] Flow error: field="${e.field}" message="${e.message}"`)
            );
        } else {
            console.log(`[Webhook] ✅ Flow triggered for "${resourceType}" changedBy="${changedBy}" — email queued.`);
        }
    } catch (err) {
        console.error("[Webhook] Failed to trigger Flow:", err);
    }
}

// ── Helpers ────────────────────────────────────────────────────────────────

function formatTimestamp(timestamp: string): string {
    const d = new Date(timestamp);
    const hh = String(d.getHours()).padStart(2, "0");
    const mm = String(d.getMinutes()).padStart(2, "0");
    const ss = String(d.getSeconds()).padStart(2, "0");
    const dd = String(d.getDate()).padStart(2, "0");
    const mo = String(d.getMonth() + 1).padStart(2, "0");
    const yyyy = d.getFullYear();
    return `${hh}:${mm}:${ss} ${dd}-${mo}-${yyyy}`;
}