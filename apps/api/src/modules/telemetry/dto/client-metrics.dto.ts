import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsNumber,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';
import {
  CLIENT_METRICS,
  CLIENT_METRIC_BATCH_MAX,
  CLIENT_METRIC_BOOTS,
  CLIENT_METRIC_MAX_VALUE,
  CLIENT_METRIC_MEMORY,
  CLIENT_METRIC_SHELLS,
  type ClientMetricBoot,
  type ClientMetricMemory,
  type ClientMetricName,
  type ClientMetricShell,
} from '@ocopus/domain';

/** One read-layer metric: a known name and a number (read-layer-brief §10.3). */
export class ClientMetricDto {
  @IsIn(CLIENT_METRICS)
  name!: ClientMetricName;

  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(0)
  @Max(CLIENT_METRIC_MAX_VALUE)
  value!: number;
}

/**
 * A batch of client metrics (BE-READ-04). Enum tags and numbers only: no
 * free text, no ids, no URLs, so nothing personal or business-specific can
 * ride along. Unknown fields are stripped by the global validation pipe.
 */
export class ClientMetricsBatchDto {
  @IsIn(CLIENT_METRIC_SHELLS)
  shell!: ClientMetricShell;

  @IsIn(CLIENT_METRIC_BOOTS)
  boot!: ClientMetricBoot;

  @IsIn(CLIENT_METRIC_MEMORY)
  memory!: ClientMetricMemory;

  @IsArray()
  @ArrayMaxSize(CLIENT_METRIC_BATCH_MAX)
  @ValidateNested({ each: true })
  @Type(() => ClientMetricDto)
  metrics!: ClientMetricDto[];
}
