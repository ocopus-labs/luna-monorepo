<script lang="ts">
  import Avatar from '../../src/avatar/Avatar.svelte';
  import CopyButton from '../../src/copy-button/CopyButton.svelte';
  import QrCode from '../../src/qr-code/QrCode.svelte';

  let { src = null }: { src?: string | null } = $props();
</script>

<main>
  <QrCode
    value="otpauth://totp/Ocopus:a%40b.in?secret=JBSWY3DPEHPK3PXP"
    label="Authenticator QR code"
  />
  <p>JBSW Y3DP EHPK 3PXP</p>
  <CopyButton value="JBSWY3DPEHPK3PXP" label="Copy key" aria-label="Copy key for setup" />
  <Avatar name="asha rao" {src} />
  <Avatar name="Bina" alt="Bina" size="lg" />
</main>
