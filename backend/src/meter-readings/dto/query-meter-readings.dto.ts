import { IsOptional, IsString, IsUUID, Matches } from 'class-validator';
import { BILLING_MONTH_REGEX } from './create-meter-reading.dto';

export class QueryMeterReadingsDto {
  @IsOptional()
  @IsUUID()
  buildingId?: string;

  @IsOptional()
  @IsUUID()
  roomId?: string;

  @IsOptional()
  @IsString()
  @Matches(BILLING_MONTH_REGEX, {
    message: 'billingMonth must be in YYYY-MM format',
  })
  billingMonth?: string;
}
