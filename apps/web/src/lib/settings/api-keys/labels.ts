/** A scope slug as people read it (`cash-drawer` → "Cash drawer", `destructive` → "Destructive actions"). */
export function scopeLabel(scope: string): string {
  if (scope === 'destructive') return 'Destructive actions';
  const words = scope.replace(/[-_]/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}
