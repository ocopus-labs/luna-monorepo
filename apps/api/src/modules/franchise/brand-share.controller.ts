import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Req,
  Res,
  UploadedFile,
  UseInterceptors,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import {
  ApiBody,
  ApiConsumes,
  ApiOkResponse,
  ApiPayloadTooLargeResponse,
  ApiProduces,
} from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { Session } from '@thallesp/nestjs-better-auth';
import { UserSession } from 'src/lib/common';
import {
  BrandImportApplyFormDto,
  BrandImportBatchResponseDto,
  BrandImportInspectFormDto,
  BrandImportRunFormDto,
  BrandItemsImportService,
  ImportDryRunResponseDto,
  ImportFileInterceptor,
  ImportInspectResponseDto,
  importTemplateWorkbook,
  type UploadedImportFile,
} from 'src/modules/bulk-import';
import { BrandShareService } from './brand-share.service';
import {
  MatchOutletItemsApplyDto,
  MatchOutletItemsDto,
  ShareItemsApplyDto,
  ShareItemsDto,
  ShareResponseDto,
} from './dto/brand-share.dto';

const VALIDATE = new ValidationPipe({ transform: true, whitelist: true });

const caller = (franchiseId: string, session: UserSession) => ({
  franchiseId,
  userId: session.user.id,
});

/**
 * ML-5 "Share with all locations" (VE-1), on the brand catalog's path
 * (`/franchise/:franchiseId/catalog/…`): share an outlet's items with every
 * location, link outlets' own items to brand items, and import a sheet into
 * the brand catalog. Franchise owners only (checked in the services: there
 * is no `:businessId`, so the business guards don't apply); writes behind
 * the RX-36 gate. Previews write nothing.
 */
@Controller('franchise/:franchiseId/catalog')
export class BrandShareController {
  constructor(
    private readonly sharing: BrandShareService,
    private readonly imports: BrandItemsImportService,
  ) {}

  private static ctx(req: Request) {
    return { ipAddress: req.ip, userAgent: req.headers['user-agent'] };
  }

  /** What sharing these items would create and link (nothing written). */
  @Post('share/preview')
  @HttpCode(HttpStatus.OK)
  @UsePipes(VALIDATE)
  @ApiOkResponse({ type: ShareResponseDto })
  previewShare(
    @Param('franchiseId') franchiseId: string,
    @Body() dto: ShareItemsDto,
    @Session() session: UserSession,
  ) {
    return this.sharing.previewShare(caller(franchiseId, session), dto);
  }

  /** Share: brand copies made, every outlet's same product linked, one transaction. */
  @Post('share')
  @HttpCode(HttpStatus.OK)
  @UsePipes(VALIDATE)
  @ApiOkResponse({ type: ShareResponseDto })
  shareItems(
    @Param('franchiseId') franchiseId: string,
    @Body() dto: ShareItemsApplyDto,
    @Session() session: UserSession,
    @Req() req: Request,
  ) {
    return this.sharing.share(
      caller(franchiseId, session),
      dto,
      BrandShareController.ctx(req),
    );
  }

  /** Which outlet items are the same product as a brand item (nothing written). */
  @Post('match/preview')
  @HttpCode(HttpStatus.OK)
  @UsePipes(VALIDATE)
  @ApiOkResponse({ type: ShareResponseDto })
  previewMatch(
    @Param('franchiseId') franchiseId: string,
    @Body() dto: MatchOutletItemsDto,
    @Session() session: UserSession,
  ) {
    return this.sharing.previewMatch(caller(franchiseId, session), dto);
  }

  /** Link them (100 per call; `remaining` says how many are left). */
  @Post('match')
  @HttpCode(HttpStatus.OK)
  @UsePipes(VALIDATE)
  @ApiOkResponse({ type: ShareResponseDto })
  matchItems(
    @Param('franchiseId') franchiseId: string,
    @Body() dto: MatchOutletItemsApplyDto,
    @Session() session: UserSession,
    @Req() req: Request,
  ) {
    return this.sharing.match(
      caller(franchiseId, session),
      dto,
      BrandShareController.ctx(req),
    );
  }

  // ── Brand import (items) ──

  /** The Luna items template (XLSX). */
  @Get('import/template')
  @ApiProduces(
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  )
  @ApiOkResponse({ schema: { type: 'string', format: 'binary' } })
  async template(
    @Param('franchiseId') franchiseId: string,
    @Session() session: UserSession,
    @Res() res: Response,
  ): Promise<void> {
    await this.sharing.importAccess(caller(franchiseId, session), false);
    const buffer = await importTemplateWorkbook('items');
    res.set({
      'Content-Type':
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': 'attachment; filename="luna-items-template.xlsx"',
      'Cache-Control': 'no-store',
    });
    res.send(buffer);
  }

  /** Read the file's headers and guess the mapping (nothing written). */
  @Post('import/inspect')
  @HttpCode(HttpStatus.OK)
  @UseInterceptors(ImportFileInterceptor)
  @UsePipes(VALIDATE)
  @ApiConsumes('multipart/form-data')
  @ApiBody({ type: BrandImportInspectFormDto })
  @ApiOkResponse({ type: ImportInspectResponseDto })
  @ApiPayloadTooLargeResponse({ description: 'IMPORT_TOO_LARGE' })
  async inspect(
    @Param('franchiseId') franchiseId: string,
    @UploadedFile() file: UploadedImportFile | undefined,
    @Body() body: BrandImportInspectFormDto,
    @Session() session: UserSession,
  ): Promise<ImportInspectResponseDto> {
    const brand = await this.sharing.importAccess(
      caller(franchiseId, session),
      false,
    );
    return this.imports.inspect(file, body.preset, brand.currency);
  }

  /** Plan every row against the brand catalog. Writes nothing. */
  @Post('import/dry-run')
  @HttpCode(HttpStatus.OK)
  @UseInterceptors(ImportFileInterceptor)
  @UsePipes(VALIDATE)
  @ApiConsumes('multipart/form-data')
  @ApiBody({ type: BrandImportRunFormDto })
  @ApiOkResponse({ type: ImportDryRunResponseDto })
  @ApiPayloadTooLargeResponse({ description: 'IMPORT_TOO_LARGE' })
  async dryRun(
    @Param('franchiseId') franchiseId: string,
    @UploadedFile() file: UploadedImportFile | undefined,
    @Body() body: BrandImportRunFormDto,
    @Session() session: UserSession,
  ): Promise<ImportDryRunResponseDto> {
    const brand = await this.sharing.importAccess(
      caller(franchiseId, session),
      false,
    );
    return this.imports.dryRun(franchiseId, file, body.mapping, brand.currency);
  }

  /** Write the next batch (500 rows) to the brand catalog. */
  @Post('import/apply')
  @HttpCode(HttpStatus.OK)
  @UseInterceptors(ImportFileInterceptor)
  @UsePipes(VALIDATE)
  @ApiConsumes('multipart/form-data')
  @ApiBody({ type: BrandImportApplyFormDto })
  @ApiOkResponse({ type: BrandImportBatchResponseDto })
  @ApiPayloadTooLargeResponse({ description: 'IMPORT_TOO_LARGE' })
  async apply(
    @Param('franchiseId') franchiseId: string,
    @UploadedFile() file: UploadedImportFile | undefined,
    @Body() body: BrandImportApplyFormDto,
    @Session() session: UserSession,
  ): Promise<BrandImportBatchResponseDto> {
    await this.sharing.importAccess(caller(franchiseId, session), true);
    return this.imports.applyBatch(
      franchiseId,
      file,
      body.mapping,
      body.from ?? 0,
    );
  }
}
