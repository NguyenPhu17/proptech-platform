import { IsNumber, IsString, IsUUID, Matches, Max, Min } from 'class-validator';

const MAX_METER_VALUE = 9999999999.99;
export const BILLING_MONTH_REGEX = /^\d{4}-(0[1-9]|1[0-2])$/;

export class CreateMeterReadingDto {
  @IsUUID()
  roomId!: string;

  @IsString()
  @Matches(BILLING_MONTH_REGEX, {
    message: 'billingMonth must be in YYYY-MM format',
  })
  billingMonth!: string;

  @IsNumber({ maxDecimalPlaces: 2, allowNaN: false, allowInfinity: false })
  @Min(0)
  @Max(MAX_METER_VALUE)
  electricPrev!: number;

  @IsNumber({ maxDecimalPlaces: 2, allowNaN: false, allowInfinity: false })
  @Min(0)
  @Max(MAX_METER_VALUE)
  electricCurr!: number;

  @IsNumber({ maxDecimalPlaces: 2, allowNaN: false, allowInfinity: false })
  @Min(0)
  @Max(MAX_METER_VALUE)
  waterPrev!: number;

  @IsNumber({ maxDecimalPlaces: 2, allowNaN: false, allowInfinity: false })
  @Min(0)
  @Max(MAX_METER_VALUE)
  waterCurr!: number;
}
