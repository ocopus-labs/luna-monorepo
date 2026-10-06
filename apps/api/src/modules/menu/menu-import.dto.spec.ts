import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { MenuImportDto, SeedMenuTemplateDto } from './dto/menu-import.dto';
import { BulkCreateTablesDto } from 'src/modules/table/dto/bulk-create-tables.dto';
import { MENU_TEMPLATES } from './config/menu-templates';

/** Bodies that were inline object types: invisible to OpenAPI, unvalidated. */
const errors = async (cls: new () => object, body: unknown) =>
  (
    await validate(plainToInstance(cls, body) as object, {
      whitelist: true,
      forbidNonWhitelisted: true,
    })
  ).map((e) => e.property);

describe('contract DTOs for formerly inline bodies', () => {
  it('BulkCreateTablesDto: count 1-50, capacity 1-50', async () => {
    expect(await errors(BulkCreateTablesDto, { count: 10 })).toEqual([]);
    expect(
      await errors(BulkCreateTablesDto, { count: 10, defaultCapacity: 6 }),
    ).toEqual([]);
    expect(await errors(BulkCreateTablesDto, { count: 0 })).toEqual(['count']);
    expect(await errors(BulkCreateTablesDto, { count: 51 })).toEqual(['count']);
    expect(
      await errors(BulkCreateTablesDto, { count: 2, defaultCapacity: 0 }),
    ).toEqual(['defaultCapacity']);
  });

  it('SeedMenuTemplateDto: only known templates', async () => {
    const known = Object.keys(MENU_TEMPLATES)[0];
    expect(await errors(SeedMenuTemplateDto, { template: known })).toEqual([]);
    expect(await errors(SeedMenuTemplateDto, { template: 'nope' })).toEqual([
      'template',
    ]);
  });

  it('MenuImportDto: validates each item', async () => {
    const item = { name: 'Dosa', price: 80, category: 'Breakfast' };
    expect(await errors(MenuImportDto, { items: [item] })).toEqual([]);
    expect(await errors(MenuImportDto, { items: [] })).toEqual(['items']);
    expect(
      await errors(MenuImportDto, { items: [{ ...item, price: -1 }] }),
    ).toEqual(['items']);
    expect(
      await errors(MenuImportDto, { items: [{ ...item, extra: true }] }),
    ).toEqual(['items']);
  });
});
