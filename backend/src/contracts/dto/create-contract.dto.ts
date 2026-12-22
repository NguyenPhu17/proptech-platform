import {
  IsDateString,
  IsNumber,
  IsUUID,
  Max,
  Min,
} from 'class-validator';

const MAX_CONTRACT_AMOUNT = 999999999999.99;

export class CreateContractDto {
  @IsUUID()
  roomId!: string;

  @IsUUID()
  tenantId!: string;

  @IsDateString({ strict: true })
  startDate!: string;

  @IsDateString({ strict: true })
  endDate!: string;

  @IsNumber({ maxDecimalPlaces: 2, allowNaN: false, allowInfinity: false })
  @Min(0)
  @Max(MAX_CONTRACT_AMOUNT)
  depositAmount!: number;

  @IsNumber({ maxDecimalPlaces: 2, allowNaN: false, allowInfinity: false })
  @Min(0)
  @Max(MAX_CONTRACT_AMOUNT)
  monthlyRent!: number;
}
