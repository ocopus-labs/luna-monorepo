import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import {
  BUSINESS_SETTINGS_FIELD_SECTIONS,
  staffLanguageOf,
} from '@ocopus/domain';
import { UpdateBusinessSettingsDto } from './dto/business-settings.dto';

/** The business default staff language (`settings.language`, i18n PR 5). */
const invalidProps = async (body: Record<string, unknown>) =>
  (
    await validate(plainToInstance(UpdateBusinessSettingsDto, body), {
      whitelist: true,
      forbidNonWhitelisted: true,
    })
  ).map((e) => e.property);

describe('business default staff language', () => {
  it.each(['en', 'hi', 'mr', null])('accepts %p', async (language) => {
    expect(await invalidProps({ language })).toEqual([]);
  });

  it.each(['fr', 'hi-IN', '', 1])('rejects %p', async (language) => {
    expect(await invalidProps({ language })).toEqual(['language']);
  });

  it('is saved with the defaults section (its own version, one row lock)', () => {
    expect(BUSINESS_SETTINGS_FIELD_SECTIONS.language).toBe('defaults');
  });

  it('reads leniently: unknown or missing = English (null)', () => {
    expect(staffLanguageOf({ language: 'mr' })).toBe('mr');
    expect(staffLanguageOf({ language: 'xx' })).toBeNull();
    expect(staffLanguageOf({})).toBeNull();
    expect(staffLanguageOf(null)).toBeNull();
  });
});
