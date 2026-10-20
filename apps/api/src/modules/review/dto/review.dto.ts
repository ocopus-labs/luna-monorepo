import {
  IsString,
  IsOptional,
  IsInt,
  Min,
  Max,
  MaxLength,
} from 'class-validator';
import { Type } from 'class-transformer';

export class SubmitReviewDto {
  @IsString()
  @MaxLength(200)
  menuItemId: string;

  @IsString()
  @MaxLength(200)
  orderId: string;

  @IsInt()
  @Min(1)
  @Max(5)
  rating: number;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  comment?: string;
}

/**
 * The staff Reviews page's filters (QA: the nav entry 404'd): a page of the
 * newest first, optionally only one star rating.
 */
export class StaffReviewListQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(100_000)
  skip?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  take?: number;

  /** Only reviews with this many stars (1–5). */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(5)
  rating?: number;
}

export class DishReviewRowDto {
  id: string;
  menuItemId: string;
  menuItemName: string;
  rating: number;
  comment: string | null;
  createdAt: Date;
  /** First name and last initial ("Asha K."), or "Customer". */
  authorName: string;
}

export class DishReviewListResponseDto {
  total: number;
  reviews: DishReviewRowDto[];
}

/** A guest's rating of their visit, from the order tracker (`orders.feedback`). */
export class VisitFeedbackRowDto {
  orderId: string;
  orderNumber: string;
  /** The call number the guest saw, when the order has one. */
  dailyNumber: number | null;
  orderType: string;
  tableNumber: string | null;
  rating: number;
  comment: string | null;
  /** When the guest sent it (else the order's last update). */
  submittedAt: string;
}

export class VisitFeedbackListResponseDto {
  total: number;
  /** Average stars over every rated visit (not just this page); null when none. */
  average: number | null;
  items: VisitFeedbackRowDto[];
}
