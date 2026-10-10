<script lang="ts">
  import {
    ANNOUNCEMENT_TARGET_OPTIONS,
    ANNOUNCEMENT_TYPE_OPTIONS,
    createAnnouncement,
    toPresentedError,
    updateAnnouncement,
    type Announcement,
    type UpdateAnnouncementBody,
  } from '@ocopus/client-core';
  import { Alert, Button, Field, Input, Select, Sheet, Switch, Textarea, toast } from '@ocopus/ui';
  import FormAlert from '$lib/auth/FormAlert.svelte';
  import { browserStaffClient } from '$lib/session/staff';

  /**
   * Create or edit an announcement (pa16, PRD 18 ADM-FR-25). Audience is
   * everyone, business owners, or managers and staff, read from each
   * person's business memberships; plan targeting isn't offered at launch
   * (Q39), and an old plan-targeted announcement keeps its audience
   * read-only. Times are entered in the admin's own timezone, and an edit
   * that doesn't touch a time sends it unchanged.
   */
  interface Props {
    open: boolean;
    announcement: Announcement | null;
    onSaved: () => void | Promise<void>;
  }

  let { open = $bindable(false), announcement, onSaved }: Props = $props();
  const client = browserStaffClient();
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;

  const pad = (n: number) => String(n).padStart(2, '0');
  function toLocalInput(iso: string | null | undefined): string {
    if (!iso) return '';
    const d = new Date(iso);
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }
  const fromLocalInput = (v: string) => (v ? new Date(v).toISOString() : null);

  let title = $state('');
  let content = $state('');
  let type = $state('info');
  let target = $state('all');
  let pinned = $state(false);
  let starts = $state('');
  let ends = $state('');
  let initialStarts = '';
  let initialEnds = '';
  let saving = $state(false);
  let error = $state<string | null>(null);
  let tried = $state(false);

  const planTargeted = $derived(announcement?.target === 'specific_plan');

  $effect(() => {
    if (!open) return;
    const a = announcement;
    title = a?.title ?? '';
    content = a?.content ?? '';
    type = a?.type ?? 'info';
    target = a?.target ?? 'all';
    pinned = a?.isPinned ?? false;
    starts = initialStarts = toLocalInput(a?.publishAt);
    ends = initialEnds = toLocalInput(a?.expiresAt);
    error = null;
    tried = false;
  });

  const titleError = $derived(tried && !title.trim() ? 'Give it a title.' : null);
  const contentError = $derived(tried && !content.trim() ? 'Write the message.' : null);
  const windowError = $derived(
    starts && ends && new Date(ends) <= new Date(starts)
      ? 'The end must be after the start.'
      : null,
  );

  async function save() {
    tried = true;
    if (!title.trim() || !content.trim() || windowError) return;
    saving = true;
    error = null;
    try {
      if (announcement) {
        const body: UpdateAnnouncementBody = {
          title: title.trim(),
          content: content.trim(),
          type: type as UpdateAnnouncementBody['type'],
          isPinned: pinned,
        };
        if (!planTargeted) body.target = target as UpdateAnnouncementBody['target'];
        if (starts !== initialStarts) body.publishAt = fromLocalInput(starts);
        if (ends !== initialEnds) body.expiresAt = fromLocalInput(ends);
        await updateAnnouncement(client, announcement.id, body);
        toast.success('Announcement saved');
      } else {
        await createAnnouncement(client, {
          title: title.trim(),
          content: content.trim(),
          type: type as UpdateAnnouncementBody['type'],
          target: target as UpdateAnnouncementBody['target'],
          isPinned: pinned,
          ...(starts ? { publishAt: fromLocalInput(starts) } : {}),
          ...(ends ? { expiresAt: fromLocalInput(ends) } : {}),
        });
        toast.success('Announcement created', {
          description: 'It’s published; unpublish it from the list to hold it back.',
        });
      }
      open = false;
      await onSaved();
    } catch (failure) {
      error = toPresentedError(failure).message;
    } finally {
      saving = false;
    }
  }
</script>

<Sheet.Root bind:open>
  <Sheet.Content side="right" class="w-[min(34rem,100%-2rem)] gap-6 overflow-y-auto p-6">
    <Sheet.Header class="pr-12">
      <Sheet.Title>{announcement ? 'Edit announcement' : 'New announcement'}</Sheet.Title>
      <Sheet.Description
        >Shown in the app to the people you choose until it ends or they dismiss it.</Sheet.Description
      >
    </Sheet.Header>

    <form
      class="flex flex-col gap-5"
      novalidate
      onsubmit={(e) => {
        e.preventDefault();
        save();
      }}
    >
      <Field.Root required invalid={!!titleError}>
        <Field.Label>Title</Field.Label>
        <Input bind:value={title} maxlength={200} />
        {#if titleError}<Field.Error>{titleError}</Field.Error>{/if}
      </Field.Root>

      <Field.Root required invalid={!!contentError}>
        <Field.Label>Message</Field.Label>
        <Textarea bind:value={content} rows={5} maxlength={5000} />
        {#if contentError}<Field.Error>{contentError}</Field.Error>{/if}
      </Field.Root>

      <div class="grid gap-5 sm:grid-cols-2">
        <Field.Root>
          <Field.Label>Kind</Field.Label>
          <Select options={ANNOUNCEMENT_TYPE_OPTIONS} bind:value={type} />
        </Field.Root>
        <Field.Root>
          <Field.Label>Audience</Field.Label>
          {#if planTargeted}
            <Input value="A plan" disabled />
            <Field.Description
              >Plan targeting isn’t available; the audience stays as it was.</Field.Description
            >
          {:else}
            <Select options={ANNOUNCEMENT_TARGET_OPTIONS} bind:value={target} />
            <Field.Description>Read from each person’s role in their businesses.</Field.Description>
          {/if}
        </Field.Root>
      </div>

      <div class="grid gap-5 sm:grid-cols-2">
        <Field.Root invalid={!!windowError}>
          <Field.Label>Starts</Field.Label>
          <Input type="datetime-local" bind:value={starts} />
          <Field.Description>Empty: now. Your time ({zone}).</Field.Description>
        </Field.Root>
        <Field.Root invalid={!!windowError}>
          <Field.Label>Ends</Field.Label>
          <Input type="datetime-local" bind:value={ends} />
          {#if windowError}
            <Field.Error>{windowError}</Field.Error>
          {:else}
            <Field.Description>Empty: until you unpublish it.</Field.Description>
          {/if}
        </Field.Root>
      </div>

      <Field.Root orientation="horizontal" class="justify-between">
        <div class="flex flex-col gap-0.5">
          <Field.Label>Pin to the top</Field.Label>
          <Field.Description>Pinned announcements show before the rest.</Field.Description>
        </div>
        <Switch bind:checked={pinned} />
      </Field.Root>

      {#if type === 'critical' || type === 'maintenance'}
        <Alert tone="warning" title="Everyone in the audience sees this prominently">
          Critical and maintenance announcements are styled to stand out. Use them only when people
          need to act.
        </Alert>
      {/if}

      <FormAlert message={error} />

      <div class="flex justify-end gap-3 border-t pt-5">
        <Button variant="outline" onclick={() => (open = false)}>Cancel</Button>
        <Button type="submit" loading={saving}>{announcement ? 'Save' : 'Publish'}</Button>
      </div>
    </form>
  </Sheet.Content>
</Sheet.Root>
