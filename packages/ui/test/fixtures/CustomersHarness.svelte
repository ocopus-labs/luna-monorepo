<script lang="ts">
  import ConsentRow from '../../src/customers/ConsentRow.svelte';
</script>

<ul aria-label="Consent states">
  <li><ConsentRow channel="Email" state="granted" detail="since 3 Oct 2026 · by Asha" /></li>
  <li><ConsentRow channel="Email" state="withdrawn" /></li>
  <li><ConsentRow channel="Email" state="unsubscribed" detail="unsubscribe link" /></li>
  <li><ConsentRow channel="Email" state="none" /></li>
  <li><ConsentRow channel="Email" state="granted" compact /></li>
</ul>
