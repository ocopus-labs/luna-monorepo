import { RequestMethod } from '@nestjs/common';
import {
  METHOD_METADATA,
  PATH_METADATA,
  ROUTE_ARGS_METADATA,
} from '@nestjs/common/constants';
import { RouteParamtypes } from '@nestjs/common/enums/route-paramtypes.enum';
import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import { AuthController } from './auth.controller';
import { DownloadDataExportDto } from './dto/data-export.dto';

/**
 * The staff export download (compliance PR-4 follow-up): the emailed token
 * goes in a POST body, never the query string, so request logs can't hold it.
 */
describe('staff data-export download route', () => {
  const handler = AuthController.prototype.downloadExport;

  it('is a POST and reads the token from the body, not the query', () => {
    expect(Reflect.getMetadata(METHOD_METADATA, handler)).toBe(
      RequestMethod.POST,
    );
    expect(Reflect.getMetadata(PATH_METADATA, handler)).toBe(
      'me/export/:id/download',
    );
    const args = Reflect.getMetadata(
      ROUTE_ARGS_METADATA,
      AuthController,
      'downloadExport',
    ) as Record<string, unknown>;
    const kinds = Object.keys(args).map((k) => Number(k.split(':')[0]));
    expect(kinds).toContain(RouteParamtypes.BODY);
    expect(kinds).not.toContain(RouteParamtypes.QUERY);
  });

  it('requires a token of 1–128 characters', async () => {
    const errs = async (token: unknown) =>
      (await validate(plainToInstance(DownloadDataExportDto, { token })))
        .length;
    expect(await errs('a'.repeat(43))).toBe(0);
    expect(await errs('')).toBeGreaterThan(0);
    expect(await errs('a'.repeat(129))).toBeGreaterThan(0);
    expect(await errs(undefined)).toBeGreaterThan(0);
  });
});
