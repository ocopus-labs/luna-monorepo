import type { FilingPreset } from '@ocopus/client-core';
import { m } from '@ocopus/i18n/messages';

/** A filing preset's name in the UI language (call at render time). */
const PRESET_LABELS: Record<FilingPreset, () => string> = {
  last_month: m.finance_export_preset_last_month,
  this_month: m.finance_export_preset_this_month,
  this_quarter: m.finance_export_preset_this_quarter,
  last_quarter: m.finance_export_preset_last_quarter,
  this_fy: m.finance_export_preset_this_fy,
};

export const filingPresetLabel = (id: FilingPreset): string => PRESET_LABELS[id]();
