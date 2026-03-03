import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import { json } from "@remix-run/node";
import { useLoaderData, useSubmit, useNavigation } from "@remix-run/react";
import {
    Page,
    Layout,
    Card,
    BlockStack,
    InlineStack,
    Text,
    Button,
    Badge,
    TextField,
    Checkbox,
    Divider,
    Banner,
    Box,
    Icon,
} from "@shopify/polaris";
import { TitleBar } from "@shopify/app-bridge-react";
import { authenticate } from "../shopify.server";
import prisma from "../db.server";
import { useState, useMemo, useCallback } from "react";
import { SearchIcon, CheckCircleIcon } from "@shopify/polaris-icons";

// ── All resource type definitions ──
const RESOURCE_DEFINITIONS: Record<string, { emoji: string }> = {
    "Bulk Operation": { emoji: "⚡" },
    "Cart": { emoji: "🛒" },
    "Channel": { emoji: "📡" },
    "Checkout": { emoji: "💰" },
    "Collection": { emoji: "📁" },
    "Collection Listing": { emoji: "📋" },
    "Collection Publication": { emoji: "🌐" },
    "Company": { emoji: "🏢" },
    "Company Contact": { emoji: "📞" },
    "Company Contact Role": { emoji: "🎖️" },
    "Company Location": { emoji: "📍" },
    "Customer": { emoji: "👤" },
    "Customer Account Settings": { emoji: "🔧" },
    "Customer Group": { emoji: "👥" },
    "Customer Marketing Consent": { emoji: "📧" },
    "Delivery Profile": { emoji: "🚚" },
    "Delivery Promise Settings": { emoji: "🕐" },
    "Discount": { emoji: "🏷️" },
    "Domain": { emoji: "🌍" },
    "Draft Order": { emoji: "📝" },
    "Fulfillment": { emoji: "📦" },
    "Fulfillment Event": { emoji: "🔔" },
    "Fulfillment Hold": { emoji: "⏸️" },
    "Fulfillment Order": { emoji: "📬" },
    "Inventory Item": { emoji: "🗄️" },
    "Inventory Level": { emoji: "📊" },
    "Locale": { emoji: "🌐" },
    "Location": { emoji: "🏪" },
    "Market": { emoji: "🛍️" },
    "Metafield Definition": { emoji: "🏷️" },
    "Metaobject": { emoji: "🧩" },
    "Order": { emoji: "🧾" },
    "Order Transaction": { emoji: "💸" },
    "Payment Terms": { emoji: "📃" },
    "Product": { emoji: "🛍️" },
    "Product Listing": { emoji: "📋" },
    "Product Publication": { emoji: "🌐" },
    "Product Variant": { emoji: "🎨" },
    "Refund": { emoji: "↩️" },
    "Return": { emoji: "📤" },
    "Reverse Delivery": { emoji: "🔁" },
    "Reverse Fulfillment Order": { emoji: "↩️" },
    "Segment": { emoji: "🎯" },
    "Selling Plan Group": { emoji: "📆" },
    "Shop": { emoji: "🏪" },
    "Tender Transaction": { emoji: "💵" },
    "Theme": { emoji: "🎨" },
};

const ALL_RESOURCE_TYPES = Object.keys(RESOURCE_DEFINITIONS).sort();

// ── Normalise resourceTypes coming from Prisma or a form submission ──────────
// PostgreSQL stores resourceTypes as a native String[] array.
// Form submissions send it JSON-encoded; this helper decodes it safely.
function safeParseResourceTypes(raw: unknown): string[] {
    if (raw === null || raw === undefined) return [];

    // Already a string[] (shouldn't happen with SQLite, but guard anyway)
    if (Array.isArray(raw)) {
        return raw.filter((v): v is string => typeof v === "string");
    }

    // Prisma / form sends a JSON-encoded string e.g. '["Order","Product"]'
    if (typeof raw !== "string") return [];

    const trimmed = raw.trim();
    if (!trimmed) return [];

    try {
        const parsed = JSON.parse(trimmed);
        if (Array.isArray(parsed)) return parsed.filter((v): v is string => typeof v === "string");
        return [];
    } catch {
        // Fallback: plain comma-separated string
        return trimmed.split(",").map((s) => s.trim()).filter(Boolean);
    }
}

// ── Loader: read saved resourceTypes for this shop's session ──────────────────
export const loader = async ({ request }: LoaderFunctionArgs) => {
    const { session } = await authenticate.admin(request);
    const shop = session.shop;

    // Find one offline session (isOnline = false) for this shop to read resourceTypes.
    // We always upsert against the offline session row.
    const sessionRow = await prisma.session.findFirst({
        where: { shop, isOnline: false },
        select: { resourceTypes: true },
    });

    // PostgreSQL/Prisma returns resourceTypes as a native string[] array
    const savedResourceTypes: string[] = safeParseResourceTypes(sessionRow?.resourceTypes);

    return json({ savedResourceTypes, shop });
};

// ── Action: save selected resource types ─────────────────────────────────────
export const action = async ({ request }: ActionFunctionArgs) => {
    const { session } = await authenticate.admin(request);
    const shop = session.shop;

    const formData = await request.formData();
    // The client sends: JSON.stringify(["Order", "Product", ...])
    const raw = formData.get("resourceTypes");
    const resourceTypes: string[] = safeParseResourceTypes(raw);

    // PostgreSQL native String[] — pass the array directly (no JSON.stringify).
    await prisma.session.updateMany({
        where: { shop, isOnline: false },
        data: { resourceTypes: resourceTypes },
    });

    return json({ success: true, resourceTypes });
};

// ── Component ─────────────────────────────────────────────────────────────────
export default function NotificationSettingsPage() {
    const { savedResourceTypes } = useLoaderData<typeof loader>();
    const submit = useSubmit();
    const navigation = useNavigation();
    const isSaving = navigation.state === "submitting";

    const [selected, setSelected] = useState<Set<string>>(
        new Set(savedResourceTypes)
    );
    const [search, setSearch] = useState("");

    const isDirty = useMemo(() => {
        if (selected.size !== savedResourceTypes.length) return true;
        for (const rt of savedResourceTypes) {
            if (!selected.has(rt)) return true;
        }
        return false;
    }, [selected, savedResourceTypes]);

    const filtered = useMemo(() => {
        if (!search.trim()) return ALL_RESOURCE_TYPES;
        const q = search.toLowerCase();
        return ALL_RESOURCE_TYPES.filter((rt) => rt.toLowerCase().includes(q));
    }, [search]);

    const toggle = useCallback((rt: string) => {
        setSelected((prev) => {
            const next = new Set(prev);
            if (next.has(rt)) next.delete(rt);
            else next.add(rt);
            return next;
        });
    }, []);

    const selectAll = useCallback(() => {
        setSelected(new Set(ALL_RESOURCE_TYPES));
    }, []);

    const deselectAll = useCallback(() => {
        setSelected(new Set());
    }, []);

    const handleSave = useCallback(() => {
        const formData = new FormData();
        formData.append("resourceTypes", JSON.stringify(Array.from(selected)));
        submit(formData, { method: "post" });
    }, [selected, submit]);

    return (
        <Page>
            <TitleBar title="Notification Settings" />
            <Layout>
                <Layout.Section>
                    <BlockStack gap="500">
                        {/* Header Banner */}
                        <Banner tone="info">
                            <p>
                                Select the resource types below that should trigger email notifications via Shopify Flow.
                                If a resource type is <strong>not selected</strong>, no email will be sent and no log entry will be stored
                                in the metaobject for that resource type.
                            </p>
                        </Banner>

                        {/* Summary Card */}
                        <Card>
                            <BlockStack gap="400">
                                <InlineStack align="space-between" blockAlign="center">
                                    <BlockStack gap="100">
                                        <Text as="h2" variant="headingMd">
                                            📬 Email Notification Filters
                                        </Text>
                                        <Text as="p" variant="bodySm" tone="subdued">
                                            Only enabled resource types will send emails and be logged.
                                        </Text>
                                    </BlockStack>
                                    <InlineStack gap="200" blockAlign="center">
                                        <Badge tone={selected.size > 0 ? "success" : "critical"}>
                                            {`${selected.size} / ${ALL_RESOURCE_TYPES.length} enabled`}
                                        </Badge>
                                        {isDirty && (
                                            <Badge tone="warning">Unsaved changes</Badge>
                                        )}
                                    </InlineStack>
                                </InlineStack>

                                <Divider />

                                {/* Search & Bulk Actions */}
                                <InlineStack align="space-between" blockAlign="center">
                                    <div style={{ flex: 1, maxWidth: "380px" }}>
                                        <TextField
                                            label=""
                                            labelHidden
                                            placeholder="Search resource types..."
                                            value={search}
                                            onChange={setSearch}
                                            autoComplete="off"
                                            prefix={<Icon source={SearchIcon} />}
                                            clearButton
                                            onClearButtonClick={() => setSearch("")}
                                        />
                                    </div>
                                    <InlineStack gap="200">
                                        <Button size="slim" onClick={selectAll}>
                                            Select All
                                        </Button>
                                        <Button size="slim" onClick={deselectAll}>
                                            Deselect All
                                        </Button>
                                    </InlineStack>
                                </InlineStack>

                                {/* Resource Type Grid */}
                                <div
                                    style={{
                                        display: "grid",
                                        gridTemplateColumns: "repeat(auto-fill, minmax(220px, 1fr))",
                                        gap: "8px",
                                        maxHeight: "520px",
                                        overflowY: "auto",
                                        padding: "4px 2px",
                                    }}
                                >
                                    {filtered.map((rt) => {
                                        const isEnabled = selected.has(rt);
                                        const def = RESOURCE_DEFINITIONS[rt];
                                        return (
                                            <Box
                                                key={rt}
                                                padding="300"
                                                background={isEnabled ? "bg-surface-success" : "bg-surface-secondary"}
                                                borderRadius="200"
                                            >
                                                <InlineStack gap="200" blockAlign="center">
                                                    <Checkbox
                                                        label=""
                                                        labelHidden
                                                        checked={isEnabled}
                                                        onChange={() => toggle(rt)}
                                                        id={`rt-checkbox-${rt.replace(/\s+/g, "-")}`}
                                                    />
                                                    <button
                                                        onClick={() => toggle(rt)}
                                                        style={{
                                                            background: "none",
                                                            border: "none",
                                                            padding: 0,
                                                            cursor: "pointer",
                                                            display: "flex",
                                                            alignItems: "center",
                                                            gap: "6px",
                                                            fontSize: "13px",
                                                            fontWeight: isEnabled ? "600" : "400",
                                                            color: "inherit",
                                                            textAlign: "left",
                                                        }}
                                                    >
                                                        <span>{def?.emoji ?? "🔔"}</span>
                                                        <span>{rt}</span>
                                                    </button>
                                                </InlineStack>
                                            </Box>
                                        );
                                    })}
                                    {filtered.length === 0 && (
                                        <Box padding="400">
                                            <Text as="p" tone="subdued" alignment="center">
                                                No resource types match "{search}"
                                            </Text>
                                        </Box>
                                    )}
                                </div>

                                <Divider />

                                {/* Save Button */}
                                <InlineStack align="end" gap="300">
                                    {!isDirty && savedResourceTypes.length > 0 && (
                                        <InlineStack gap="100" blockAlign="center">
                                            <Icon source={CheckCircleIcon} tone="success" />
                                            <Text as="span" tone="success" variant="bodySm">
                                                Settings saved
                                            </Text>
                                        </InlineStack>
                                    )}
                                    <Button
                                        variant="primary"
                                        tone="success"
                                        loading={isSaving}
                                        disabled={!isDirty}
                                        onClick={handleSave}
                                    >
                                        Save Settings
                                    </Button>
                                </InlineStack>
                            </BlockStack>
                        </Card>
                    </BlockStack>
                </Layout.Section>

                {/* Sidebar: currently enabled list */}
                <Layout.Section variant="oneThird">
                    <Card>
                        <BlockStack gap="300">
                            <Text as="h2" variant="headingMd">
                                ✅ Currently Enabled ({selected.size})
                            </Text>
                            <Divider />
                            {selected.size === 0 ? (
                                <Box padding="200">
                                    <Text as="p" tone="critical" variant="bodySm">
                                        ⚠️ No resource types enabled. No emails will be sent.
                                    </Text>
                                </Box>
                            ) : (
                                <div
                                    style={{
                                        display: "flex",
                                        flexDirection: "column",
                                        gap: "6px",
                                        maxHeight: "500px",
                                        overflowY: "auto",
                                    }}
                                >
                                    {Array.from(selected).sort().map((rt) => (
                                        <InlineStack key={rt} gap="200" blockAlign="center">
                                            <span style={{ fontSize: "13px" }}>
                                                {RESOURCE_DEFINITIONS[rt]?.emoji ?? "🔔"}
                                            </span>
                                            <Text as="span" variant="bodySm">
                                                {rt}
                                            </Text>
                                        </InlineStack>
                                    ))}
                                </div>
                            )}
                        </BlockStack>
                    </Card>
                </Layout.Section>
            </Layout>
        </Page>
    );
}
