import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  Res,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import {
  ApiBody,
  ApiConsumes,
  ApiOkResponse,
  ApiPayloadTooLargeResponse,
  ApiProduces,
} from '@nestjs/swagger';
import { Session } from '@thallesp/nestjs-better-auth';
import { USER_ROLES } from '@ocopus/domain';
import { BusinessRoles, UserSession } from 'src/lib/common';
import { resolveClientIp } from 'src/lib/common/utils/client-ip.util';
import {
  ImportApplyFormDto,
  ImportBatchResponseDto,
  ImportDryRunResponseDto,
  ImportEntityQueryDto,
  ImportImagesStatusDto,
  ImportInspectFormDto,
  ImportInspectResponseDto,
  ImportRunFormDto,
  ImportTemplateDto,
  ImportTemplatesResponseDto,
  SaveImportTemplateDto,
} from './dto/bulk-import.dto';
import {
  assertImportFeature,
  assertImportWritable,
  featureOnFor,
  type BusinessFeatureState,
} from './import-access';
import { ImportFileInterceptor } from './import-file.interceptor';
import { importTemplateWorkbook } from './import-template-file';
import { ImportTemplatesService } from './import-templates.service';
import {
  BulkImportService,
  type ImportCaller,
  type UploadedImportFile,
} from './bulk-import.service';

/** Owners and managers import (franchise HQ and platform support too). STAFF never. */
export const IMPORTERS = [
  USER_ROLES.SUPER_ADMIN,
  USER_ROLES.FRANCHISE_OWNER,
  USER_ROLES.RESTAURANT_OWNER,
  USER_ROLES.MANAGER,
] as const;

type ImportRequest = Request & {
  businessUser?: { role?: string; business?: BusinessFeatureState };
};

/**
 * RX-16: bulk spreadsheet import (retail-erp-plan §6 lane C). XLSX or CSV
 * up to 10 MB / 25,000 rows, parsed on the server for each call (the
 * client keeps the file): inspect → dry run (nothing written) → apply in
 * batches of 500 rows, resumable through the run id. Items, opening stock,
 * suppliers (+ opening payables) and customers (+ opening receivables,
 * onto the opening balances draft).
 */
@Controller('business/:businessId/imports')
@BusinessRoles(...IMPORTERS)
export class BulkImportController {
  constructor(
    private readonly imports: BulkImportService,
    private readonly templateStore: ImportTemplatesService,
  ) {}

  private caller(
    businessId: string,
    session: UserSession,
    req: ImportRequest,
    entity?: ImportRunFormDto['entity'],
  ): ImportCaller {
    const featureOn = featureOnFor(req.businessUser?.business);
    if (entity)
      assertImportFeature(entity, featureOn, req.businessUser?.business);
    return {
      businessId,
      featureOn,
      actor: {
        userId: session.user.id,
        name: session.user.name ?? '',
        role: req.businessUser?.role ?? null,
        ipAddress: resolveClientIp(req) ?? undefined,
        userAgent: req.headers['user-agent'],
      },
    };
  }

  /** Read the file's headers and guess the mapping (nothing written). */
  @Post('inspect')
  @HttpCode(HttpStatus.OK)
  @UseInterceptors(ImportFileInterceptor)
  @ApiConsumes('multipart/form-data')
  @ApiBody({ type: ImportInspectFormDto })
  @ApiOkResponse({ type: ImportInspectResponseDto })
  @ApiPayloadTooLargeResponse({ description: 'IMPORT_TOO_LARGE' })
  inspect(
    @Param('businessId') businessId: string,
    @UploadedFile() file: UploadedImportFile | undefined,
    @Body() body: ImportInspectFormDto,
    @Session() session: UserSession,
    @Req() req: ImportRequest,
  ): Promise<ImportInspectResponseDto> {
    return this.imports.inspect(
      this.caller(businessId, session, req, body.entity),
      { file, entity: body.entity, preset: body.preset },
    );
  }

  /** Plan every row against the business: what will be created, updated, skipped. Writes nothing. */
  @Post('dry-run')
  @HttpCode(HttpStatus.OK)
  @UseInterceptors(ImportFileInterceptor)
  @ApiConsumes('multipart/form-data')
  @ApiBody({ type: ImportRunFormDto })
  @ApiOkResponse({ type: ImportDryRunResponseDto })
  @ApiPayloadTooLargeResponse({ description: 'IMPORT_TOO_LARGE' })
  dryRun(
    @Param('businessId') businessId: string,
    @UploadedFile() file: UploadedImportFile | undefined,
    @Body() body: ImportRunFormDto,
    @Session() session: UserSession,
    @Req() req: ImportRequest,
  ): Promise<ImportDryRunResponseDto> {
    return this.imports.dryRun(
      this.caller(businessId, session, req, body.entity),
      { file, entity: body.entity, mapping: body.mapping, asOf: body.asOf },
    );
  }

  /** Write the next batch (500 rows) of a run; the first batch starts the run. */
  @Post('apply')
  @HttpCode(HttpStatus.OK)
  @UseInterceptors(ImportFileInterceptor)
  @ApiConsumes('multipart/form-data')
  @ApiBody({ type: ImportApplyFormDto })
  @ApiOkResponse({ type: ImportBatchResponseDto })
  @ApiPayloadTooLargeResponse({ description: 'IMPORT_TOO_LARGE' })
  apply(
    @Param('businessId') businessId: string,
    @UploadedFile() file: UploadedImportFile | undefined,
    @Body() body: ImportApplyFormDto,
    @Session() session: UserSession,
    @Req() req: ImportRequest,
  ): Promise<ImportBatchResponseDto> {
    assertImportWritable(req.businessUser?.business);
    return this.imports.applyBatch(
      this.caller(businessId, session, req, body.entity),
      { ...body, file },
    );
  }

  /** The photos a run is fetching (the Done step polls until none is pending). */
  @Get('runs/:runId/images')
  @ApiOkResponse({ type: ImportImagesStatusDto })
  images(
    @Param('businessId') businessId: string,
    @Param('runId', new ParseUUIDPipe()) runId: string,
  ): Promise<ImportImagesStatusDto> {
    return this.imports.images({ businessId, runId });
  }

  /** The Luna template for a kind of import (XLSX). */
  @Get('template')
  @ApiProduces(
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  )
  @ApiOkResponse({ schema: { type: 'string', format: 'binary' } })
  async template(
    @Query() query: ImportEntityQueryDto,
    @Res() res: Response,
  ): Promise<void> {
    const buffer = await importTemplateWorkbook(query.entity);
    res.set({
      'Content-Type':
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': `attachment; filename="luna-${query.entity}-template.xlsx"`,
      'Cache-Control': 'no-store',
    });
    res.send(buffer);
  }

  @Get('templates')
  @ApiOkResponse({ type: ImportTemplatesResponseDto })
  async templates(
    @Param('businessId') businessId: string,
    @Query() query: ImportEntityQueryDto,
  ): Promise<ImportTemplatesResponseDto> {
    return {
      templates: await this.templateStore.list({
        businessId,
        entity: query.entity,
      }),
    };
  }

  /** Save (or replace, by name) a column mapping for the next file. */
  @Post('templates')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: ImportTemplateDto })
  saveTemplate(
    @Param('businessId') businessId: string,
    @Body() body: SaveImportTemplateDto,
    @Session() session: UserSession,
  ): Promise<ImportTemplateDto> {
    return this.templateStore.save({
      ...body,
      businessId,
      userId: session.user.id,
    });
  }

  @Delete('templates/:templateId')
  @HttpCode(HttpStatus.NO_CONTENT)
  async deleteTemplate(
    @Param('businessId') businessId: string,
    @Param('templateId', new ParseUUIDPipe()) templateId: string,
  ): Promise<void> {
    await this.templateStore.remove({ businessId, id: templateId });
  }
}
