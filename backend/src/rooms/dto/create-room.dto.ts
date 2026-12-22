import { RoomStatus } from '@prisma/client';
import { Transform } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsPositive,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

const MAX_AREA_SQM = 999999.99;
const MAX_BASE_RENT = 999999999999.99;
const ALLOWED_CREATE_ROOM_STATUSES: readonly RoomStatus[] = [
  RoomStatus.VACANT,
  RoomStatus.MAINTENANCE,
];

export class CreateRoomDto {
  @IsUUID()
  buildingId!: string;

  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @IsNotEmpty()
  @MaxLength(50)
  code!: string;

  @IsInt()
  floor!: number;

  @IsNumber({ maxDecimalPlaces: 2, allowNaN: false, allowInfinity: false })
  @IsPositive()
  @Max(MAX_AREA_SQM)
  areaSqm!: number;

  @IsNumber({ maxDecimalPlaces: 2, allowNaN: false, allowInfinity: false })
  @Min(0)
  @Max(MAX_BASE_RENT)
  baseRent!: number;

  @IsOptional()
  @IsIn(ALLOWED_CREATE_ROOM_STATUSES, {
    message:
      'status must be VACANT or MAINTENANCE; OCCUPIED is only set when creating an ACTIVE contract',
  })
  status?: RoomStatus;
}
