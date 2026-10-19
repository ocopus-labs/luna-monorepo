<script lang="ts">
  import {
    fetchSuppliers,
    purchasingKeys,
    type PolicyClient,
    type Supplier,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import { Button, Combobox, Icon } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import SupplierFormDialog from './SupplierFormDialog.svelte';

  /**
   * Active suppliers, searched on the server (INV-FR-22), with an inline
   * "New supplier" for managers that selects the one just created. An
   * archived supplier already on a PO stays shown (INV-FR-19).
   */
  interface Props {
    value: string;
    businessId: string;
    client: PolicyClient;
    /** Show "New supplier". */
    canCreate: boolean;
    /** The PO's current supplier, so its name shows even if archived. */
    current?: { id: string; name: string } | null;
    id?: string;
    'aria-describedby'?: string;
  }
  let {
    value = $bindable(''),
    businessId,
    client,
    canCreate,
    current = null,
    id,
    'aria-describedby': describedBy,
  }: Props = $props();

  let q = $state('');
  let creating = $state(false);
  let picked = $state<{ id: string; name: string } | null>(null);

  const list = createQuery(() => ({
    queryKey: purchasingKeys.suppliers(businessId, { q, status: 'active', limit: 30 }),
    queryFn: () => fetchSuppliers(client, businessId, { q, status: 'active', limit: 30 }),
    placeholderData: (prev: Awaited<ReturnType<typeof fetchSuppliers>> | undefined) => prev,
  }));

  const options = $derived.by(() => {
    const rows = (list.data?.suppliers ?? []).map((s: Supplier) => ({
      value: s.id,
      label: s.name,
      hint: s.contactPerson ?? undefined,
    }));
    for (const extra of [picked, current]) {
      if (extra && extra.id === value && !rows.some((r) => r.value === extra.id))
        rows.unshift({ value: extra.id, label: extra.name, hint: undefined });
    }
    return rows;
  });
  // The combobox reads its label once, on mount: a supplier preset by the URL
  // (`?supplier=`) only has a label after the list loads, so mount it again then.
  // Latched: once it has mounted with its label, typing a new search (which
  // may leave the picked supplier out of the list) must not remount it.
  const presetPending = !!value;
  let labelled = $state(!presetPending);
  $effect(() => {
    if (!labelled && options.some((o) => o.value === value)) labelled = true;
  });
</script>

<div class="flex items-start gap-2">
  {#key labelled}
    <Combobox
      bind:value
      {options}
      {id}
      aria-describedby={describedBy}
      placeholder={m.inv_search_suppliers()}
      emptyText={list.isError
        ? m.inv_supplier_search_error()
        : list.isPending
          ? m.inv_searching()
          : q
            ? m.inv_no_supplier_called({ q })
            : m.inv_no_suppliers_yet()}
      onSearch={(text) => (q = text.trim())}
      class="min-w-0 flex-1"
    />
  {/key}
  {#if canCreate}
    <Button variant="outline" onclick={() => (creating = true)} class="shrink-0"
      ><Icon name="plus" size={16} />{m.inv_new_supplier()}</Button
    >
  {/if}
</div>

{#if canCreate}
  <SupplierFormDialog
    bind:open={creating}
    {businessId}
    {client}
    initialName={q}
    onSaved={(s) => {
      picked = { id: s.id, name: s.name };
      value = s.id;
    }}
  />
{/if}
