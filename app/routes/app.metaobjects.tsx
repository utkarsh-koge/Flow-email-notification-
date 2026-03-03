import { json, type LoaderFunctionArgs, type ActionFunctionArgs } from "@remix-run/node";
import { useLoaderData, useActionData, useSubmit, useNavigation, useSearchParams } from "@remix-run/react";
import { Page, Layout, BlockStack, Card, Text, IndexTable, Button, Badge, Banner, Spinner, Modal, Frame, Toast, TextField, InlineStack } from "@shopify/polaris";
import { authenticate } from "../shopify.server";
import { fetchMetaobjectDefinitions, getMetaobjectWebhookSubscriptions, subscribeToMetaobjectType, unsubscribeFromMetaobjectType } from "app/services/metaobjectWebhookManager.server";
import { useEffect, useState, useCallback, useMemo } from "react";
import { TitleBar } from "@shopify/app-bridge-react";

export const loader = async ({ request }: LoaderFunctionArgs) => {
    const { admin, session } = await authenticate.admin(request);

    const url = new URL(request.url);
    const page = parseInt(url.searchParams.get("page") || "1", 10);
    const searchQuery = (url.searchParams.get("search") || "").toLowerCase();
    const pageSize = 10;

    // Fetch all definitions
    const definitions = await fetchMetaobjectDefinitions(admin);

    // Fetch existing subscriptions to check status
    const subscribedTypes = await getMetaobjectWebhookSubscriptions(admin);

    const allMetaobjects = definitions.map(def => ({
        id: def.id,
        name: def.name,
        type: def.type,
        isSynced: subscribedTypes.has(def.type)
    }));

    let filtered = allMetaobjects;
    if (searchQuery) {
        filtered = filtered.filter(m =>
            (m.name || "").toLowerCase().includes(searchQuery) ||
            (m.type || "").toLowerCase().includes(searchQuery)
        );
    }

    const totalItems = filtered.length;
    const totalPages = Math.ceil(totalItems / pageSize) || 1;
    const skip = (page - 1) * pageSize;
    const paginatedItems = filtered.slice(skip, skip + pageSize);

    return json({
        metaobjects: paginatedItems,
        pagination: { page, totalPages, totalItems, pageSize, searchQuery },
        appUrl: process.env.SHOPIFY_APP_URL
    });
};

export const action = async ({ request }: ActionFunctionArgs) => {
    const { admin, session } = await authenticate.admin(request);
    const formData = await request.formData();

    const metaobjectType = formData.get("type") as string;
    const actionType = formData.get("action");

    if (actionType === "sync" && metaobjectType) {
        const appUrl = process.env.SHOPIFY_APP_URL || "";
        const result = await subscribeToMetaobjectType(admin, session.shop, appUrl, metaobjectType);

        if (!result.success) {
            return json({ status: "error", message: result.errors.join(", ") });
        }

        return json({ status: "success", message: `Successfully synced webhooks for ${metaobjectType}` });
    }

    if (actionType === "unsubscribe" && metaobjectType) {
        const result = await unsubscribeFromMetaobjectType(admin, metaobjectType);

        if (!result.success) {
            return json({ status: "error", message: result.errors.join(", ") });
        }

        return json({ status: "success", message: `Successfully unsubscribed webhooks for ${metaobjectType}` });
    }

    return json({ status: "error", message: "Invalid action" });
};

export default function MetaobjectWebhooks() {
    const { metaobjects, pagination } = useLoaderData<typeof loader>();
    const actionData = useActionData<typeof action>();
    const submit = useSubmit();
    const navigation = useNavigation();
    const [, setSearchParams] = useSearchParams();

    const [mounted, setMounted] = useState(false);
    const [modalOpen, setModalOpen] = useState(false);
    const [selectedType, setSelectedType] = useState<string | null>(null);
    const [actionType, setActionType] = useState<'sync' | 'unsubscribe' | null>(null);

    useEffect(() => {
        setMounted(true);
    }, []);

    const isLoading = navigation.state !== "idle";
    const submittingType = isLoading ? navigation.formData?.get("type") : null;
    const submittingAction = isLoading ? navigation.formData?.get("action") : null;

    const [toastActive, setToastActive] = useState(false);
    const toggleToast = () => setToastActive((active) => !active);

    useEffect(() => {
        if (actionData?.status === "success") {
            setToastActive(true);
            setModalOpen(false);
        }
    }, [actionData]);

    const openModal = (type: string, action: 'sync' | 'unsubscribe') => {
        setSelectedType(type);
        setActionType(action);
        setModalOpen(true);
    };

    const closeModal = () => {
        setModalOpen(false);
        setSelectedType(null);
        setActionType(null);
    };

    const handleConfirm = () => {
        if (selectedType && actionType) {
            submit({ action: actionType, type: selectedType }, { method: "post" });
        }
    };

    const resourceName = {
        singular: 'Metaobject Definition',
        plural: 'Metaobject Definitions',
    };

    const [searchInputValue, setSearchInputValue] = useState(pagination.searchQuery);

    const updateParams = useCallback((newParams: Record<string, string>) => {
        setSearchParams((prev) => {
            const next = new URLSearchParams(prev);
            Object.entries(newParams).forEach(([key, value]) => {
                if (!value && key === 'search') next.delete(key);
                else next.set(key, value);
            });
            return next;
        });
    }, [setSearchParams]);

    useEffect(() => {
        const handler = setTimeout(() => {
            if (searchInputValue !== pagination.searchQuery) {
                updateParams({ search: searchInputValue, page: "1" });
            }
        }, 400); // 400ms debounce
        return () => clearTimeout(handler);
    }, [searchInputValue, pagination.searchQuery, updateParams]);

    const hasNext = pagination.page < pagination.totalPages;
    const hasPrevious = pagination.page > 1;

    const toastMarkup = toastActive ? (
        <Toast content={actionData?.message || "Success"} onDismiss={toggleToast} duration={2000} />
    ) : null;

    return (
        <Frame>
            <Page>
                <TitleBar title="Metaobject Webhooks" />

                <BlockStack gap="500">
                    {actionData?.status === "error" && (
                        <Banner tone="critical" title="Error">
                            <p>{actionData.message}</p>
                        </Banner>
                    )}

                    <Layout>
                        <Layout.Section>
                            {mounted ? (
                                <Card>
                                    <BlockStack gap="400">
                                        <InlineStack align="space-between" blockAlign="center">
                                            <Text variant="headingMd" as="h2">
                                                Available Metaobjects
                                            </Text>
                                            <Badge tone="info">{`${pagination.totalItems} total definitions`}</Badge>
                                        </InlineStack>

                                        <TextField
                                            label=""
                                            labelHidden
                                            placeholder="Search metaobjects by name or type..."
                                            value={searchInputValue}
                                            onChange={setSearchInputValue}
                                            autoComplete="off"
                                            clearButton
                                            onClearButtonClick={() => setSearchInputValue("")}
                                            prefix="🔍"
                                        />

                                        {metaobjects.length === 0 ? (
                                            <div style={{ padding: '2rem', textAlign: 'center', color: 'gray' }}>
                                                <Text as="p" variant="bodyMd">
                                                    No metaobjects found matching your search.
                                                </Text>
                                            </div>
                                        ) : (
                                            <div style={{
                                                opacity: isLoading ? 0.6 : 1,
                                                pointerEvents: isLoading ? "none" : "auto",
                                                transition: "opacity 0.2s ease-in-out"
                                            }}>
                                                <IndexTable
                                                    resourceName={resourceName}
                                                    itemCount={metaobjects.length}
                                                    headings={[
                                                        { title: 'Name' },
                                                        { title: 'Type' },
                                                        { title: 'Status' },
                                                        { title: 'Action' },
                                                    ]}
                                                    selectable={false}
                                                    pagination={{
                                                        hasNext,
                                                        hasPrevious,
                                                        onNext: () => updateParams({ page: String(pagination.page + 1) }),
                                                        onPrevious: () => updateParams({ page: String(pagination.page - 1) }),
                                                        label: `Page ${pagination.page} of ${pagination.totalPages}`
                                                    }}
                                                >
                                                    {metaobjects.map(({ id, name, type, isSynced }, index) => (
                                                        <IndexTable.Row key={id} id={id} position={index}>
                                                            <IndexTable.Cell>
                                                                <div className="meta-cell">
                                                                    <Text variant="bodyMd" fontWeight="bold" as="span">
                                                                        {name}
                                                                    </Text>
                                                                </div>
                                                            </IndexTable.Cell>
                                                            <IndexTable.Cell>
                                                                <div className="meta-cell">
                                                                    {type}
                                                                </div>
                                                            </IndexTable.Cell>
                                                            <IndexTable.Cell>
                                                                {isSynced ? (
                                                                    <Badge tone="success" progress="complete">Synced</Badge>
                                                                ) : (
                                                                    <Badge tone="warning">Not Synced</Badge>
                                                                )}
                                                            </IndexTable.Cell>
                                                            <IndexTable.Cell>
                                                                <div style={{ display: 'flex', gap: '8px', flexWrap: "wrap" }}>
                                                                    {!isSynced && (
                                                                        <Button
                                                                            variant="primary"
                                                                            disabled={isLoading}
                                                                            loading={isLoading && submittingType === type && submittingAction === 'sync'}
                                                                            onClick={() => openModal(type, 'sync')}
                                                                        >
                                                                            Subscribe
                                                                        </Button>
                                                                    )}
                                                                    {isSynced && (
                                                                        <Button
                                                                            tone="critical"
                                                                            disabled={isLoading}
                                                                            loading={isLoading && submittingType === type && submittingAction === 'unsubscribe'}
                                                                            onClick={() => openModal(type, 'unsubscribe')}
                                                                        >
                                                                            Unsubscribe
                                                                        </Button>
                                                                    )}
                                                                </div>
                                                            </IndexTable.Cell>
                                                        </IndexTable.Row>
                                                    ))}
                                                </IndexTable>
                                            </div>
                                        )}
                                    </BlockStack>
                                </Card>
                            ) : (
                                <div style={{ display: 'flex', justifyContent: 'center', padding: '2rem' }}>
                                    <Spinner accessibilityLabel="Loading metaobjects" size="large" />
                                </div>
                            )}
                        </Layout.Section>
                    </Layout>
                    <Modal
                        open={modalOpen}
                        onClose={closeModal}
                        title={actionType === 'sync' ? "Confirm Subscription" : "Confirm Unsubscription"}
                        primaryAction={{
                            content: actionType === 'sync' ? "Subscribe" : "Unsubscribe",
                            onAction: handleConfirm,
                            destructive: actionType === 'unsubscribe',
                            loading: isLoading
                        }}
                        secondaryActions={[
                            {
                                content: "Cancel",
                                onAction: closeModal,
                            },
                        ]}
                    >
                        <Modal.Section>
                            <BlockStack gap="400">
                                <Text as="p" variant="bodyMd">
                                    {actionType === 'sync'
                                        ? "Do you want to subscribe?"
                                        : "Do you want to unsubscribe?"
                                    }
                                </Text>
                            </BlockStack>
                        </Modal.Section>
                    </Modal>
                </BlockStack>
                {toastMarkup}
            </Page>
        </Frame>
    );
}
