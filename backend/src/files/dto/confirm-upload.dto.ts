import { AttachmentOwnerType } from '@prisma/client';
import { Transform } from 'class-transformer';
import {
  IsEnum,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import {
  ALLOWED_MIME_TYPES,
  AllowedMimeType,
  MAX_FILE_SIZE_BYTES,
} from './presign-upload.dto';

export class ConfirmUploadDto {
  @IsEnum(AttachmentOwnerType)
  ownerType!: AttachmentOwnerType;

  @IsUUID()
  ownerId!: string;

  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @IsNotEmpty()
  @MaxLength(512)
  objectKey!: string;

  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim().toLowerCase() : value,
  )
  @IsIn(ALLOWED_MIME_TYPES)
  mimeType!: AllowedMimeType;

  @IsInt()
  @Min(1)
  @Max(MAX_FILE_SIZE_BYTES)
  sizeBytes!: number;
}
