import { Injectable } from '@nestjs/common';
import {
  HealthIndicatorResult,
  HealthIndicatorService,
} from '@nestjs/terminus';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { withTimeout } from './with-timeout';

@Injectable()
export class PrismaHealthIndicator {
  constructor(
    private readonly prisma: PrismaService,
    private readonly healthIndicatorService: HealthIndicatorService,
  ) {}

  /**
   * Terminus 12 treats a thrown error as a broken indicator, not an unhealthy
   * one, so a failed ping is reported as a `down` result instead.
   */
  async isHealthy(
    key: string,
    timeoutMs = 2000,
  ): Promise<HealthIndicatorResult> {
    const indicator = this.healthIndicatorService.check(key);
    try {
      await withTimeout(
        this.prisma.$queryRaw`SELECT 1`,
        timeoutMs,
        'Database ping',
      );
      return indicator.up();
    } catch (error) {
      return indicator.down({ message: (error as Error).message });
    }
  }
}
