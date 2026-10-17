import { Module } from '@nestjs/common';
import { AuthModule as NestJSBetterAuthModule } from '@thallesp/nestjs-better-auth';
import { createAuthConfig } from '../../lib/auth/auth.config';
import { AuthService } from './auth.service';
import { AnonymizationService } from './anonymization.service';
import { DataRetentionService } from './data-retention.service';
import { DataExportService } from './data-export.service';
import { ConsentService } from './consent.service';
import { SubprocessorNoticeService } from './subprocessor-notice.service';
import { AuthController } from './auth.controller';
import { SessionCacheSyncService } from './session-cache-sync.service';
import { MailModule } from '../mail/mail.module';
import { MailService } from '../mail/mail.service';
import { PrismaModule } from '../prisma/prisma.module';
import { PrismaService } from '../prisma/prisma.service';

@Module({
  imports: [
    PrismaModule,
    MailModule,
    NestJSBetterAuthModule.forRootAsync({
      isGlobal: true,
      // AppModule registers the auth guard itself (`HttpAuthGuard`). Registered
      // from here it lands after AppModule's own APP_GUARDs — including
      // BusinessAccessGuard, which needs the `request.user` this guard sets.
      // See the comment on that registration.
      //
      // This must sit here, beside `isGlobal`: it is a module "extra" that
      // `forRootAsync` reads from these options before any factory runs. It
      // used to be returned from `useFactory`, where nothing reads it, so the
      // library added a second global `AuthGuard` after all of AppModule's:
      // every staff HTTP request paid for two session lookups, and every
      // socket message without a session (the anonymous order board) was
      // refused with `UNAUTHORIZED`.
      disableGlobalAuthGuard: true,
      imports: [PrismaModule, MailModule],
      useFactory: (prisma: PrismaService, mailService: MailService) => ({
        auth: createAuthConfig(prisma, mailService),
        // No body parsing from the Better Auth module: the handlers need the
        // raw request stream, and main.ts installs its own parsers (raw-body
        // capture for the payment webhooks, JSON/urlencoded for the rest of
        // /api). Replaces the deprecated `disableBodyParser: true`, which
        // resolved to exactly these two flags.
        bodyParser: {
          json: { enabled: false },
          urlencoded: { enabled: false },
        },
        disableTrustedOriginsCors: true,
      }),
      inject: [PrismaService, MailService],
    }),
  ],
  controllers: [AuthController],
  providers: [
    AuthService,
    AnonymizationService,
    DataRetentionService,
    DataExportService,
    ConsentService,
    SubprocessorNoticeService,
    SessionCacheSyncService,
  ],
  exports: [AuthService, AnonymizationService],
})
export class AuthModule {}
