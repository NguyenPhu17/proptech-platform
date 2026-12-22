import { IsEnum, IsOptional, IsString, IsUUID, Matches } from 'class-validator';
import { InvoiceStatus } from '@prisma/client';
import { BILLING_MONTH_REGEX } from '../../meter-readings/dto/create-meter-reading.dto';

export class QueryInvoicesDto {
  @IsOptional()
  @IsUUID()
  buildingId?: string;

  @IsOptional()
  @IsUUID()
  roomId?: string;

  @IsOptional()
  @IsUUID()
  contractId?: string;

  @IsOptional()
  @IsString()
  @Matches(BILLING_MONTH_REGEX, {
    message: 'billingMonth must be in YYYY-MM format',
  })
  billingMonth?: string;

  @IsOptional()
  @IsEnum(InvoiceStatus)
  status?: InvoiceStatus;
}
