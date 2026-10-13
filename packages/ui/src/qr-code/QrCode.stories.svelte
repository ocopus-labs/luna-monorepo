<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf';
  import QrCode from './QrCode.svelte';

  const { Story } = defineMeta({ title: 'Data/QrCode', component: QrCode, tags: ['autodocs'] });
</script>

<Story
  name="Authenticator key"
  args={{
    value: 'otpauth://totp/Luna:asha%40example.in?secret=JBSWY3DPEHPK3PXP&issuer=Luna',
    label: 'QR code for your authenticator app',
  }}
/>

<Story name="Small" args={{ value: 'https://example.in', label: 'QR code', size: 120 }} />
