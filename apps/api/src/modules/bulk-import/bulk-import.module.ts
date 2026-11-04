import { Module } from '@nestjs/common';
import { CatalogModule } from 'src/modules/catalog';
import { CustomerModule } from 'src/modules/customer';
import { InventoryModule } from 'src/modules/inventory';
import { LedgerModule } from 'src/modules/ledger';
import { PurchaseOrderModule } from 'src/modules/purchase-order';
import { BulkImportController } from './bulk-import.controller';
import { BulkImportService } from './bulk-import.service';
import { CustomersImporter } from './customers.importer';
import { ItemsImporter } from './items.importer';
import { StockImporter } from './stock.importer';
import { SuppliersImporter } from './suppliers.importer';

/** RX-16: bulk spreadsheet import (items, opening stock, suppliers, customers). */
@Module({
  imports: [
    CatalogModule,
    InventoryModule,
    PurchaseOrderModule,
    CustomerModule,
    LedgerModule,
  ],
  controllers: [BulkImportController],
  providers: [
    BulkImportService,
    ItemsImporter,
    StockImporter,
    SuppliersImporter,
    CustomersImporter,
  ],
})
export class BulkImportModule {}
