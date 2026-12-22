import { AttachmentOwnerType } from '@prisma/client';
import { IsEnum, IsUUID } from 'class-validator';

export class QueryFilesDto {
  @IsEnum(AttachmentOwnerType)
  ownerType!: AttachmentOwnerType;

  @IsUUID()
  ownerId!: string;
}
