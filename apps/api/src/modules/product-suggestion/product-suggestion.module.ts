import { Module } from '@nestjs/common';
import { MediaModule } from 'src/modules/media';
import { ProductSuggestionController } from './product-suggestion.controller';
import { ProductSuggestionService } from './product-suggestion.service';

@Module({
  imports: [MediaModule],
  controllers: [ProductSuggestionController],
  providers: [ProductSuggestionService],
})
export class ProductSuggestionModule {}
