<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import { Button, Icon, Section } from '@ocopus/ui';
  import { currentHelpLinks } from '$lib/shell/help-links';

  /**
   * "Questions? Talk to us" at the foot of Settings › Plan & billing (CQ-10,
   * QA R-8): the marketing contact page and, when one is configured, the
   * support email.
   */
  const links = currentHelpLinks();
  const contact = links.find((l) => l.id === 'contact');
  const email = links.find((l) => l.id === 'email');
</script>

<Section title={m.billing_help_title()} description={m.billing_help_body()} id="billing-help">
  <div class="flex flex-wrap gap-2">
    {#if contact}
      <Button variant="outline" href={contact.href} target="_blank" rel="noopener noreferrer">
        <Icon name="chat" />
        {m.shell_help_contact()}
        <span class="sr-only">{m.ui_sidebar_new_tab()}</span>
      </Button>
    {/if}
    {#if email}
      <Button variant="ghost" href={email.href}>
        <Icon name="mail" />
        {m.shell_help_email()}
      </Button>
    {/if}
  </div>
</Section>
