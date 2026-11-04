/** Response shapes of the AI providers console (pa17). No secret is ever returned. */

export class AiProviderViewDto {
  slug: string;
  label: string;
  modalities: string[];
  enabled: boolean;
  /** NO_KEY | GATEWAY_UNCONFIGURED | HEALTHY | DEGRADED | ERROR */
  status: string;
  /** The env var that holds the key (its name, never its value). */
  envVar: string;
  hasKey: boolean;
  keyUrl: string;
  notes?: string;
  lastError: string | null;
  lastCheckAt: Date | null;
  modelCount: number;
  fallbackOrder: number;
}

export class AiGatewayStatusDto {
  configured: boolean;
  authenticated: boolean;
  accountEnv: string;
  gatewayEnv: string;
  tokenEnv: string;
}

export class AiProviderListDto {
  providers: AiProviderViewDto[];
  gateway: AiGatewayStatusDto;
}

export class AiProviderMutationDto {
  provider: AiProviderViewDto;
}

export class AiProviderTestDto {
  ok: boolean;
  status: string;
  error?: string;
}

export class AiModelDto {
  id: string;
  providerSlug: string;
  modelId: string;
  label: string;
  /** text | transcription | speech */
  modality: string;
  isFree: boolean;
  contextWindow: number | null;
  supportsTools: boolean;
  enabled: boolean;
  isDefault: boolean;
  createdAt: Date;
  updatedAt: Date;
  /**
   * Why the assistant is not using this model right now (no
   * zero-data-retention endpoint, or a recent failure), or null.
   */
  issue: string | null;
}

export class AiModelListDto {
  models: AiModelDto[];
}

export class AiModelMutationDto {
  model: AiModelDto;
}

export class AiSyncCountsDto {
  synced: number;
  skipped: number;
}

export class AiModelSyncDto {
  openrouter: AiSyncCountsDto;
  total: number;
}
