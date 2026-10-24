import { Module } from '@nestjs/common';
import { QrController } from './qr.controller';
import { QrService } from './qr.service';
import { PublicQrController } from './public-qr.controller';
import { PrismaModule } from 'src/modules/prisma';
import { UpiModule } from 'src/modules/payment';
import { MCP_TOOL_PROVIDERS } from 'src/lib/packs/mcp-tools.port';
import { QrMcpTools } from './mcp/qr.mcp-tools';

@Module({
  // BND-3b: UPI settings and the payment QR are commerce's (UpiModule).
  imports: [PrismaModule, UpiModule],
  controllers: [QrController, PublicQrController],
  providers: [
    QrService,
    // BND-3b: the assistant's QR tools, found by the core MCP module.
    QrMcpTools,
    { provide: MCP_TOOL_PROVIDERS, useExisting: QrMcpTools },
  ],
  exports: [QrService],
})
export class QrModule {}
