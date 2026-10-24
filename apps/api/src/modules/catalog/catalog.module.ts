import { Module } from '@nestjs/common';

/**
 * The relational catalog (foundations plan §3). CAT-1 adds the tables and the
 * tenant-scoping helper (`CatalogScope`) only; the explode/assemble library
 * and the row reader/writer arrive in CAT-2..CAT-4, and until then the menu
 * module's JSON (`menu_items.categories`) stays the only source of truth.
 */
@Module({})
export class CatalogModule {}
