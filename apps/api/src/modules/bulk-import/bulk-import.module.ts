import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { MediaModule } from 'src/modules/media';
import { MenuModule } from 'src/modules/menu';
import { CatalogModule } from 'src/modules/catalog';
import { CustomerModule } from 'src/modules/customer';
import { InventoryModule } from 'src/modules/inventory';
import { LedgerModule } from 'src/modules/ledger';
import { PurchaseOrderModule } from 'src/modules/purchase-order';
import { BulkImportController } from './bulk-import.controller';
import { BulkImportService } from './bulk-import.service';
import { BrandItemsImportService } from './brand-items.import';
import { CustomersImporter } from './customers.importer';
import { ImportImagesProcessor } from './import-images.processor';
import { ImportTemplatesService } from './import-templates.service';
import {
  IMPORT_IMAGES_QUEUE,
  IMPORT_IMAGE_JOB_OPTIONS,
  ImportImagesService,
} from './import-images.service';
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
    MediaModule,
    MenuModule,
    BullModule.registerQueue({
      name: IMPORT_IMAGES_QUEUE,
      defaultJobOptions: IMPORT_IMAGE_JOB_OPTIONS,
    }),
  ],
  controllers: [BulkImportController],
  providers: [
    BulkImportService,
    ItemsImporter,
    StockImporter,
    SuppliersImporter,
    CustomersImporter,
    ImportImagesService,
    ImportTemplatesService,
    ImportImagesProcessor,
    // ML-5: brand-level items import (HQ routes in the franchise module).
    BrandItemsImportService,
  ],
  exports: [BrandItemsImportService],
})
export class BulkImportModule {}
