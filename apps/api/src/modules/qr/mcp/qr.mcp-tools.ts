import { Injectable } from '@nestjs/common';
import type {
  McpToolGroup,
  McpToolProvider,
} from 'src/lib/packs/mcp-tools.port';
import { UpiService } from 'src/modules/payment';
import { QrService } from '../qr.service';
import { registerQrTools } from './qr.tools';

/**
 * The QR tools (table codes and the UPI settings / payment QR) (BND-3b), registered under `MCP_TOOL_PROVIDERS` so the core MCP
 * module never imports this pack.
 */
@Injectable()
export class QrMcpTools implements McpToolProvider {
  constructor(
    private readonly qrService: QrService,
    private readonly upiService: UpiService,
  ) {}

  readonly toolGroups: readonly McpToolGroup[] = [
    {
      scope: 'qr',
      register: (server, ctx) =>
        registerQrTools(server, {
          ...ctx,
          qrService: this.qrService,
          upiService: this.upiService,
        }),
    },
  ];
}
