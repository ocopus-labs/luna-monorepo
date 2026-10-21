// The analytics question (AnalyticsPrompt.astro); see src/scripts/site.ts.
{
  const strip = document.getElementById('analytics-prompt');
  if (strip) {
    strip.hidden = false;
    strip.onclick = (e) => {
      const b = e.target.closest('[data-choice]');
      if (!b) return;
      const granted = b.dataset.choice == 'allow';
      try {
        localStorage['luna:analytics'] = JSON.stringify({
          v: document.documentElement.dataset.phV,
          granted,
          id: granted ? crypto.randomUUID() : undefined,
        });
      } catch {}
      strip.hidden = true;
      document.getElementById('main')?.focus({ preventScroll: true });
    };
  }
}
