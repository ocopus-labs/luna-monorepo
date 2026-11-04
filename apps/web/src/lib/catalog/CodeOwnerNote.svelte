<script lang="ts">
  import { Button, Field } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import { itemHref, type CodeOwner } from './scan-to-add';

  /**
   * Scan to add: a barcode field's code already belongs to another item (or
   * one of its variants). Says which, with a link to it; the save is held
   * back until the code changes (the server refuses it anyway, CAT-33).
   */
  interface Props {
    owner: CodeOwner;
    /** The catalog's base path (`/{type}/{slug}/menu`). */
    base: string;
  }
  let { owner, base }: Props = $props();

  const variant = $derived(
    owner.variantId ? (owner.item.variants.find((v) => v.id === owner.variantId) ?? null) : null,
  );
  const variantName = $derived(variant ? Object.values(variant.values).join(' / ') : '');
</script>

<Field.Error>
  <span
    >{variantName
      ? m.catalog_scan_code_used_by_variant({ name: owner.item.name, variant: variantName })
      : m.catalog_scan_code_used_by({ name: owner.item.name })}</span
  >
  <Button variant="link" size="sm" class="h-auto p-0" href={itemHref(base, owner)} target="_blank"
    >{m.catalog_scan_code_open_owner()}</Button
  >
</Field.Error>
