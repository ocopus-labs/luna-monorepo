<script lang="ts">
  import AssistantHome from '$lib/assistant/AssistantHome.svelte';
  import SessionsPanel from '$lib/assistant/SessionsPanel.svelte';
</script>

<!-- 375: the conversations list is this screen and a thread is a push
     screen; 1280: the layout's column lists them and this is a new chat. -->
<SessionsPanel class="flex-1 lg:hidden" />
<div class="hidden min-h-0 flex-1 flex-col lg:flex">
  <AssistantHome />
</div>
