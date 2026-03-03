/**
 * Metaobject Webhook Manager
 * ──────────────────────────
 * Automatically manages webhook subscriptions for all metaobject types.
 * 
 * Features:
 *  - Fetches all metaobject definitions from the store
 *  - Creates webhooks for CREATE, UPDATE, DELETE events
 *  - Tracks subscriptions in database to avoid duplicates
 *  - Idempotent: safe to run multiple times
 *  - Syncs new metaobject types automatically
 */

import type { AdminApiContext } from "@shopify/shopify-app-remix/server";

// ── Types ──

export interface MetaobjectDefinition {
    id: string;
    name: string;
    type: string;
}

interface WebhookSubscriptionResult {
    webhookSubscription?: {
        id: string;
    };
    userErrors: Array<{
        field: string[];
        message: string;
    }>;
}

type MetaobjectTopic = "METAOBJECTS_CREATE" | "METAOBJECTS_UPDATE" | "METAOBJECTS_DELETE";

export interface SyncResult {
    success: boolean;
    subscriptionsCreated: number;
    subscriptionsSkipped: number;
    errors: string[];
    metaobjectTypes: string[];
}

// ── Constants ──
const METAOBJECT_TOPICS: MetaobjectTopic[] = ["METAOBJECTS_CREATE", "METAOBJECTS_UPDATE", "METAOBJECTS_DELETE"];

// ── Main Functions ──

/**
 * Fetch all metaobject definitions from the store.
 */
export async function fetchMetaobjectDefinitions(
    admin: AdminApiContext
): Promise<MetaobjectDefinition[]> {
    const query = `
        query GetAllMetaobjectTypes {
            metaobjectDefinitions(first: 250, reverse: true) {
                nodes {
                    id
                    type
                    name
                    access {
                        admin
                        storefront
                    }
                }
            }
        }
    `;

    try {
        const response = await admin.graphql(query);
        const data: any = await response.json();

        if (data.errors) {
            console.error(`[MetaobjectWebhookManager] GraphQL errors:`, data.errors);
            return [];
        }

        const definitions = data.data?.metaobjectDefinitions?.nodes || [];

        return definitions;
    } catch (error) {
        console.error(`[MetaobjectWebhookManager] Failed to fetch definitions:`, error);
        return [];
    }
}

/**
 * Get a set of metaobject types that have active webhook subscriptions.
 * A type is considered 'subscribed' if it has at least one webhook topic registered.
 */
export async function getMetaobjectWebhookSubscriptions(
    admin: AdminApiContext
): Promise<Set<string>> {
    const query = `
        query GetMetaobjectWebhooks {
            webhookSubscriptions(first: 250, topics: [METAOBJECTS_CREATE, METAOBJECTS_UPDATE, METAOBJECTS_DELETE]) {
                nodes {
                    topic
                    filter
                }
            }
        }
    `;

    try {
        const response = await admin.graphql(query);
        const data: any = await response.json();

        const subscribedTypes = new Set<string>();

        if (data.data?.webhookSubscriptions?.nodes) {
            for (const sub of data.data.webhookSubscriptions.nodes) {
                // Filter format is usually "type:some_type"
                if (sub.filter && sub.filter.startsWith("type:")) {
                    const type = sub.filter.replace("type:", "");
                    subscribedTypes.add(type);
                }
            }
        }
        return subscribedTypes;
    } catch (error) {
        console.error("[MetaobjectWebhookManager] Failed to fetch subscriptions:", error);
        return new Set();
    }
}

/**
 * Subscribe to webhooks for a specific metaobject type.
 */
export async function subscribeToMetaobjectType(
    admin: AdminApiContext,
    shop: string,
    appUrl: string,
    definitionType: string
): Promise<SyncResult> {
    const result: SyncResult = {
        success: true,
        subscriptionsCreated: 0,
        subscriptionsSkipped: 0,
        errors: [],
        metaobjectTypes: [definitionType],
    };

    if (!appUrl) {
        return {
            ...result,
            success: false,
            errors: ["SHOPIFY_APP_URL is missing. Cannot create webhooks."],
        };
    }

    // Construct a minimal definition object since we only need the type
    const definition: MetaobjectDefinition = {
        id: "", // Not used in syncWebhookForType
        name: "", // Not used
        type: definitionType
    };

    for (const topic of METAOBJECT_TOPICS) {
        const syncResult = await syncWebhookForType(
            admin,
            shop,
            appUrl,
            definition,
            topic
        );

        if (syncResult.created) {
            result.subscriptionsCreated++;
        } else if (syncResult.skipped) {
            result.subscriptionsSkipped++;
        } else if (syncResult.error) {
            result.errors.push(syncResult.error);
            result.success = false;
        }
    }

    return result;
}

/**
 * Unsubscribe from webhooks for a specific metaobject type.
 */
export async function unsubscribeFromMetaobjectType(
    admin: AdminApiContext,
    definitionType: string
): Promise<SyncResult> {
    const result: SyncResult = {
        success: true,
        subscriptionsCreated: 0,
        subscriptionsSkipped: 0,
        errors: [],
        metaobjectTypes: [definitionType],
    };

    try {
        // 1. Fetch all metaobject webhooks with IDs to find the ones for this type
        const query = `
            query GetMetaobjectWebhooksToUnsubscribe {
                 webhookSubscriptions(first: 250, topics: [METAOBJECTS_CREATE, METAOBJECTS_UPDATE, METAOBJECTS_DELETE]) {
                    nodes {
                        id
                        filter
                    }
                }
            }
        `;

        const response = await admin.graphql(query);
        const data: any = await response.json();

        const idsToDelete: string[] = [];

        if (data.data?.webhookSubscriptions?.nodes) {
            for (const sub of data.data.webhookSubscriptions.nodes) {
                if (sub.filter === `type:${definitionType}`) {
                    idsToDelete.push(sub.id);
                }
            }
        }

        // 2. Delete them
        for (const id of idsToDelete) {
            const deleteResult = await deleteWebhookSubscription(admin, id);
            if (deleteResult.userErrors && deleteResult.userErrors.length > 0) {
                result.errors.push(`Failed to delete ${id}: ${deleteResult.userErrors.map(e => e.message).join(', ')}`);
                result.success = false;
            }
        }

    } catch (error) {
        console.error(`[MetaobjectWebhookManager] Failed to unsubscribe:`, error);
        result.success = false;
        result.errors.push(error instanceof Error ? error.message : String(error));
    }

    return result;
}

/**
 * Sync a webhook subscription for a specific metaobject type and topic.
 * Returns whether it was created, skipped, or had an error.
 */
async function syncWebhookForType(
    admin: AdminApiContext,
    shop: string,
    appUrl: string,
    definition: MetaobjectDefinition,
    topic: MetaobjectTopic
    // Returns structured result to handle errors
): Promise<{ created?: boolean; skipped?: boolean; error?: string }> {
    try {
        const filter = `type:${definition.type}`;
        const callbackUrl = `${appUrl.replace("http://", "https://")}/webhooks/shopify`;

        // Attempt to create the webhook subscription directly
        // We rely on Shopify's idempotency (or error message) to handle duplicates

        const creationResult = await createWebhookSubscription(
            admin,
            topic,
            callbackUrl,
            filter
        );

        const subscriptionId = creationResult.id;

        // Handle specific error: Address already taken (implies webhook exists on Shopify)
        if (!subscriptionId && creationResult.userErrors.some(e =>
            e.message.toLowerCase().includes("address for this topic has already been taken")
        )) {
            // Silently skip to reduce log spam
            return { skipped: true };
        }

        if (!subscriptionId) {
            const errorMsg = creationResult.userErrors.map(e => e.message).join(", ") || "Unknown error";
            return { error: `Failed to create ${topic}: ${errorMsg}` };
        }
        return { created: true };
    } catch (error) {
        const errorMessage = error instanceof Error ? error.message : String(error);
        console.error(
            `[MetaobjectWebhookManager] ❌ Error syncing ${topic} for ${definition.type}:`,
            errorMessage
        );
        return { error: errorMessage };
    }
}

/**
 * Create a webhook subscription via GraphQL API.
 * Returns the subscription ID and potential user errors.
 */
async function createWebhookSubscription(
    admin: AdminApiContext,
    topic: MetaobjectTopic,
    callbackUrl: string,
    filter: string
): Promise<{ id: string | null; userErrors: Array<{ field: string[]; message: string }> }> {
    const mutation = `
        mutation CreateMetaobjectWebhook($topic: WebhookSubscriptionTopic!, $webhookSubscription: WebhookSubscriptionInput!) {
            webhookSubscriptionCreate(
                topic: $topic
                webhookSubscription: $webhookSubscription
            ) {
                webhookSubscription {
                    id
                    endpoint {
                        ... on WebhookHttpEndpoint {
                            callbackUrl
                        }
                    }
                }
                userErrors {
                    field
                    message
                }
            }
        }
    `;

    try {
        const response = await admin.graphql(mutation, {
            variables: {
                topic,
                webhookSubscription: {
                    callbackUrl,
                    format: "JSON",
                    filter,
                },
            },
        });

        const data: any = await response.json();

        if (data.errors) {
            console.error(`[MetaobjectWebhookManager] GraphQL errors:`, JSON.stringify(data.errors, null, 2));
            return {
                id: null,
                userErrors: data.errors.map((e: any) => ({ field: ["graphql"], message: e.message }))
            };
        }

        const result: WebhookSubscriptionResult = data.data?.webhookSubscriptionCreate;

        // We return userErrors to the caller to handle specific cases (like already exists)
        return {
            id: result.webhookSubscription?.id || null,
            userErrors: result.userErrors || [],
        };
    } catch (error) {
        console.error(`[MetaobjectWebhookManager] Failed to create webhook:`, error);
        return {
            id: null,
            userErrors: [{ field: ["system"], message: error instanceof Error ? error.message : String(error) }]
        };
    }
}

/**
 * Delete a webhook subscription.
 */
async function deleteWebhookSubscription(
    admin: AdminApiContext,
    id: string
): Promise<{ deletedWebhookSubscriptionId: string | null; userErrors: Array<{ field: string[]; message: string }> }> {
    const mutation = `
        mutation webhookSubscriptionDelete($id: ID!) {
            webhookSubscriptionDelete(id: $id) {
                userErrors {
                    field
                    message
                }
                deletedWebhookSubscriptionId
            }
        }
    `;

    try {
        const response = await admin.graphql(mutation, {
            variables: { id },
        });
        const data: any = await response.json();

        return data.data?.webhookSubscriptionDelete || { deletedWebhookSubscriptionId: null, userErrors: [] };
    } catch (error) {
        console.error(`[MetaobjectWebhookManager] Failed to delete webhook ${id}:`, error);
        return { deletedWebhookSubscriptionId: null, userErrors: [{ field: [], message: String(error) }] };
    }
}
