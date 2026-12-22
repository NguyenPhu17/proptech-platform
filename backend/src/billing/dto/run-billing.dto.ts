import {
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  Min,
} from 'class-validator';
import { BILLING_MONTH_REGEX } from '../../meter-readings/dto/create-meter-reading.dto';

const MAX_SERVICE_FEE = 999999999999.99;

export class RunBillingDto {
  @IsString()
  @Matches(BILLING_MONTH_REGEX, {
    message: 'billingMonth must be in YYYY-MM format',
  })
  billingMonth!: string;

  @IsOptional()
  @IsUUID()
  buildingId?: string;

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2, allowNaN: false, allowInfinity: false })
  @Min(0)
  @Max(MAX_SERVICE_FEE)
  serviceFee?: number;
}
