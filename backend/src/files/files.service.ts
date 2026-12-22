import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { AttachmentOwnerType, Prisma, UserRole } from '@prisma/client';
import { randomUUID } from 'crypto';
import { AuthenticatedUser } from '../common/decorators/current-user.decorator';
import { AuditLoggerService } from '../common/logger/audit-logger.service';
import { PrismaService } from '../prisma/prisma.service';
import { ConfirmUploadDto } from './dto/confirm-upload.dto';
import {
  ALLOWED_MIME_TYPES,
  AllowedMimeType,
  MAX_FILE_SIZE_BYTES,
  MIME_TYPE_EXTENSIONS,
  PresignUploadDto,
} from './dto/presign-upload.dto';
import { QueryFilesDto } from './dto/query-files.dto';
import {
  MinioService,
  PRESIGNED_URL_EXPIRES_IN_SECONDS,
} from './minio.service';

const ATTACHMENT_SELECT = {
  id: true,
  ownerType: true,
  ownerId: true,
  bucket: true,
  objectKey: true,
  mimeType: true,
  sizeBytes: true,
  uploadedBy: true,
  createdAt: true,
} as const;

const SAFE_OBJECT_FILENAME_REGEX = /^[a-zA-Z0-9_-]+\.(jpg|jpeg|png|pdf)$/;

type AccessMode = 'upload' | 'read';

interface BuildingAccessRecord {
  ownerId: string;
  managers: Array<{ managerId: string }>;
}

interface UserIdCardAccessRecord {
  id: string;
  role: UserRole;
  managedBuildings: Array<{
    building: { ownerId: string };
  }>;
  tenantContracts: Array<{
    room: {
      building: BuildingAccessRecord;
    };
  }>;
}

export interface AttachmentResponse {
  id: string;
  ownerType: AttachmentOwnerType;
  ownerId: string;
  bucket: string;
  objectKey: string;
  mimeType: string;
  sizeBytes: number;
  uploadedBy: string;
  createdAt: Date;
}

export interface PresignUploadResponse {
  uploadUrl: string;
  objectKey: string;
  bucket: string;
  expiresIn: number;
}

export interface PresignDownloadResponse {
  downloadUrl: string;
  expiresIn: number;
  attachment: AttachmentResponse;
}

@Injectable()
export class FilesService {
  private readonly logger = new Logger(FilesService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly minioService: MinioService,
    private readonly auditLogger: AuditLoggerService,
  ) {}

  async presignUpload(
    dto: PresignUploadDto,
    actor: AuthenticatedUser,
    requestId: string,
  ): Promise<PresignUploadResponse> {
    const resource = this.formatOwnerResource(dto.ownerType, dto.ownerId);

    if (!this.isAllowedMimeType(dto.mimeType)) {
      this.auditLogger.log({
        userId: actor.id,
        action: 'files.presign_upload',
        resource,
        requestId,
        status: 'FAILURE',
        metadata: { mimeType: dto.mimeType, reason: 'invalid_mime_type' },
      });
      throw new BadRequestException('Unsupported file MIME type');
    }

    if (
      !Number.isInteger(dto.sizeBytes) ||
      dto.sizeBytes <= 0 ||
      dto.sizeBytes > MAX_FILE_SIZE_BYTES
    ) {
      this.auditLogger.log({
        userId: actor.id,
        action: 'files.presign_upload',
        resource,
        requestId,
        status: 'FAILURE',
        metadata: { sizeBytes: dto.sizeBytes, reason: 'invalid_file_size' },
      });
      throw new BadRequestException(
        `File size must be between 1 and ${MAX_FILE_SIZE_BYTES} bytes`,
      );
    }

    await this.assertOwnerAccess(
      dto.ownerType,
      dto.ownerId,
      'upload',
      actor,
      requestId,
      'files.presign_upload',
    );

    const extension = MIME_TYPE_EXTENSIONS[dto.mimeType];
    const objectKey = `${this.getOwnerPrefix(dto.ownerType, dto.ownerId)}${randomUUID()}.${extension}`;
    const bucket = this.minioService.getBucket();
    const uploadUrl = await this.minioService.presignPutObject(
      objectKey,
      dto.mimeType,
      PRESIGNED_URL_EXPIRES_IN_SECONDS,
    );

    this.auditLogger.log({
      userId: actor.id,
      action: 'files.presign_upload',
      resource,
      requestId,
      status: 'SUCCESS',
      metadata: {
        ownerType: dto.ownerType,
        ownerId: dto.ownerId,
        objectKey,
        bucket,
        mimeType: dto.mimeType,
        sizeBytes: dto.sizeBytes,
        expiresIn: PRESIGNED_URL_EXPIRES_IN_SECONDS,
      },
    });

    return {
      uploadUrl,
      objectKey,
      bucket,
      expiresIn: PRESIGNED_URL_EXPIRES_IN_SECONDS,
    };
  }

  async confirmUpload(
    dto: ConfirmUploadDto,
    actor: AuthenticatedUser,
    requestId: string,
  ): Promise<AttachmentResponse> {
    const resource = this.formatOwnerResource(dto.ownerType, dto.ownerId);

    if (!this.isAllowedMimeType(dto.mimeType)) {
      this.auditLogger.log({
        userId: actor.id,
        action: 'files.confirm',
        resource,
        requestId,
        status: 'FAILURE',
        metadata: { mimeType: dto.mimeType, reason: 'invalid_mime_type' },
      });
      throw new BadRequestException('Unsupported file MIME type');
    }

    await this.assertOwnerAccess(
      dto.ownerType,
      dto.ownerId,
      'upload',
      actor,
      requestId,
      'files.confirm',
    );

    this.assertValidObjectKey(
      dto.objectKey,
      dto.ownerType,
      dto.ownerId,
      actor,
      requestId,
    );

    const objectMeta = await this.minioService.headObject(dto.objectKey);
    if (!objectMeta) {
      this.auditLogger.log({
        userId: actor.id,
        action: 'files.confirm',
        resource,
        requestId,
        status: 'FAILURE',
        metadata: {
          objectKey: dto.objectKey,
          reason: 'object_not_found_in_storage',
        },
      });
      throw new NotFoundException('Uploaded file not found in storage');
    }

    const actualSize = objectMeta.contentLength;
    if (
      actualSize === undefined ||
      !Number.isInteger(actualSize) ||
      actualSize <= 0 ||
      actualSize > MAX_FILE_SIZE_BYTES
    ) {
      await this.cleanupRejectedObject(
        dto.objectKey,
        'invalid_stored_file_size',
        actor,
        resource,
        requestId,
      );
      this.auditLogger.log({
        userId: actor.id,
        action: 'files.confirm',
        resource,
        requestId,
        status: 'FAILURE',
        metadata: {
          objectKey: dto.objectKey,
          actualSize,
          reason: 'invalid_stored_file_size',
        },
      });
      throw new BadRequestException(
        `Uploaded file size must be between 1 and ${MAX_FILE_SIZE_BYTES} bytes`,
      );
    }

    const actualMimeType = this.normalizeMimeType(objectMeta.contentType);
    if (!actualMimeType || !this.isAllowedMimeType(actualMimeType)) {
      await this.cleanupRejectedObject(
        dto.objectKey,
        'invalid_stored_mime_type',
        actor,
        resource,
        requestId,
      );
      this.auditLogger.log({
        userId: actor.id,
        action: 'files.confirm',
        resource,
        requestId,
        status: 'FAILURE',
        metadata: {
          objectKey: dto.objectKey,
          actualMimeType,
          reason: 'invalid_stored_mime_type',
        },
      });
      throw new BadRequestException('Uploaded file has an unsupported MIME type');
    }

    if (actualMimeType !== dto.mimeType) {
      await this.cleanupRejectedObject(
        dto.objectKey,
        'mime_type_mismatch',
        actor,
        resource,
        requestId,
      );
      this.auditLogger.log({
        userId: actor.id,
        action: 'files.confirm',
        resource,
        requestId,
        status: 'FAILURE',
        metadata: {
          objectKey: dto.objectKey,
          declaredMimeType: dto.mimeType,
          actualMimeType,
          reason: 'mime_type_mismatch',
        },
      });
      throw new BadRequestException(
        'Uploaded file MIME type does not match declared mimeType',
      );
    }

    const bucket = this.minioService.getBucket();

    try {
      const attachment = await this.prisma.attachment.create({
        data: {
          ownerType: dto.ownerType,
          ownerId: dto.ownerId,
          bucket,
          objectKey: dto.objectKey,
          mimeType: actualMimeType,
          sizeBytes: actualSize,
          uploadedBy: actor.id,
        },
        select: ATTACHMENT_SELECT,
      });

      this.auditLogger.log({
        userId: actor.id,
        action: 'files.confirm',
        resource: `files/${attachment.id}`,
        requestId,
        status: 'SUCCESS',
        metadata: {
          ownerType: attachment.ownerType,
          ownerId: attachment.ownerId,
          bucket: attachment.bucket,
          objectKey: attachment.objectKey,
          mimeType: attachment.mimeType,
          sizeBytes: attachment.sizeBytes,
        },
      });

      return attachment;
    } catch (error: unknown) {
      if (this.isPrismaErrorCode(error, 'P2002')) {
        this.auditLogger.log({
          userId: actor.id,
          action: 'files.confirm',
          resource,
          requestId,
          status: 'FAILURE',
          metadata: {
            objectKey: dto.objectKey,
            reason: 'duplicate_object_key',
          },
        });
        throw new ConflictException(
          'Attachment with this objectKey already exists',
        );
      }
      throw error;
    }
  }

  async presignDownload(
    id: string,
    actor: AuthenticatedUser,
    requestId: string,
  ): Promise<PresignDownloadResponse> {
    const attachment = await this.prisma.attachment.findUnique({
      where: { id },
      select: ATTACHMENT_SELECT,
    });

    if (!attachment) {
      throw new NotFoundException('Attachment not found');
    }

    await this.assertOwnerAccess(
      attachment.ownerType,
      attachment.ownerId,
      'read',
      actor,
      requestId,
      'files.presign_download',
      `files/${attachment.id}`,
    );

    const downloadUrl = await this.minioService.presignGetObject(
      attachment.objectKey,
      PRESIGNED_URL_EXPIRES_IN_SECONDS,
    );

    this.auditLogger.log({
      userId: actor.id,
      action: 'files.presign_download',
      resource: `files/${attachment.id}`,
      requestId,
      status: 'SUCCESS',
      metadata: {
        ownerType: attachment.ownerType,
        ownerId: attachment.ownerId,
        objectKey: attachment.objectKey,
        expiresIn: PRESIGNED_URL_EXPIRES_IN_SECONDS,
      },
    });

    return {
      downloadUrl,
      expiresIn: PRESIGNED_URL_EXPIRES_IN_SECONDS,
      attachment,
    };
  }

  async findAll(
    query: QueryFilesDto,
    actor: AuthenticatedUser,
    requestId: string,
  ): Promise<AttachmentResponse[]> {
    await this.assertOwnerAccess(
      query.ownerType,
      query.ownerId,
      'read',
      actor,
      requestId,
      'files.list',
    );

    return this.prisma.attachment.findMany({
      where: {
        ownerType: query.ownerType,
        ownerId: query.ownerId,
      },
      select: ATTACHMENT_SELECT,
      orderBy: { createdAt: 'desc' },
    });
  }

  private async assertOwnerAccess(
    ownerType: AttachmentOwnerType,
    ownerId: string,
    mode: AccessMode,
    actor: AuthenticatedUser,
    requestId: string,
    action: string,
    resourceOverride?: string,
  ): Promise<void> {
    const resource =
      resourceOverride ?? this.formatOwnerResource(ownerType, ownerId);

    switch (ownerType) {
      case AttachmentOwnerType.USER_ID_CARD: {
        const targetUser = await this.prisma.user.findUnique({
          where: { id: ownerId },
          select: {
            id: true,
            role: true,
            managedBuildings: {
              select: {
                building: {
                  select: { ownerId: true },
                },
              },
            },
            tenantContracts: {
              select: {
                room: {
                  select: {
                    building: {
                      select: {
                        ownerId: true,
                        managers: { select: { managerId: true } },
                      },
                    },
                  },
                },
              },
            },
          },
        });
        if (!targetUser) {
          throw new NotFoundException('User not found');
        }
        const allowed = this.canAccessUserIdCard(targetUser, actor);
        if (!allowed) {
          this.logDenied(actor, action, resource, requestId, {
            ownerType,
            ownerId,
            mode,
            targetRole: targetUser.role,
          });
          throw new ForbiddenException(
            'You do not have permission to access files for this user',
          );
        }
        return;
      }

      case AttachmentOwnerType.CONTRACT: {
        const contract = await this.prisma.contract.findUnique({
          where: { id: ownerId },
          select: {
            id: true,
            tenantId: true,
            room: {
              select: {
                building: {
                  select: {
                    ownerId: true,
                    managers: { select: { managerId: true } },
                  },
                },
              },
            },
          },
        });
        if (!contract) {
          throw new NotFoundException('Contract not found');
        }
        const hasStaffAccess = this.hasBuildingAccess(
          contract.room.building,
          actor,
        );
        const allowed =
          mode === 'upload'
            ? hasStaffAccess
            : hasStaffAccess ||
              (actor.role === UserRole.TENANT &&
                contract.tenantId === actor.id);

        if (!allowed) {
          this.logDenied(actor, action, resource, requestId, {
            ownerType,
            ownerId,
            mode,
          });
          throw new ForbiddenException(
            'You do not have permission to access files for this contract',
          );
        }
        return;
      }

      case AttachmentOwnerType.TICKET: {
        const ticket = await this.prisma.ticket.findUnique({
          where: { id: ownerId },
          select: {
            id: true,
            createdBy: true,
            room: {
              select: {
                building: {
                  select: {
                    ownerId: true,
                    managers: { select: { managerId: true } },
                  },
                },
              },
            },
          },
        });
        if (!ticket) {
          throw new NotFoundException('Ticket not found');
        }
        const allowed =
          this.hasBuildingAccess(ticket.room.building, actor) ||
          (actor.role === UserRole.TENANT && ticket.createdBy === actor.id);

        if (!allowed) {
          this.logDenied(actor, action, resource, requestId, {
            ownerType,
            ownerId,
            mode,
          });
          throw new ForbiddenException(
            'You do not have permission to access files for this ticket',
          );
        }
        return;
      }

      case AttachmentOwnerType.PAYMENT_PROOF: {
        const invoice = await this.prisma.invoice.findUnique({
          where: { id: ownerId },
          select: {
            id: true,
            contract: {
              select: {
                tenantId: true,
              },
            },
            room: {
              select: {
                building: {
                  select: {
                    ownerId: true,
                    managers: { select: { managerId: true } },
                  },
                },
              },
            },
          },
        });
        if (!invoice) {
          throw new NotFoundException('Invoice not found');
        }
        const allowed =
          this.hasBuildingAccess(invoice.room.building, actor) ||
          (actor.role === UserRole.TENANT &&
            invoice.contract.tenantId === actor.id);

        if (!allowed) {
          this.logDenied(actor, action, resource, requestId, {
            ownerType,
            ownerId,
            mode,
          });
          throw new ForbiddenException(
            'You do not have permission to access files for this invoice',
          );
        }
        return;
      }
    }
  }

  private canAccessUserIdCard(
    targetUser: UserIdCardAccessRecord,
    actor: AuthenticatedUser,
  ): boolean {
    if (targetUser.id === actor.id) {
      return true;
    }

    if (actor.role === UserRole.TENANT) {
      return false;
    }

    if (actor.role === UserRole.OWNER) {
      if (targetUser.role === UserRole.MANAGER) {
        return targetUser.managedBuildings.some(
          (entry) => entry.building.ownerId === actor.id,
        );
      }

      if (targetUser.role === UserRole.TENANT) {
        return targetUser.tenantContracts.some((contract) =>
          this.hasBuildingAccess(contract.room.building, actor),
        );
      }

      return false;
    }

    if (actor.role === UserRole.MANAGER) {
      if (targetUser.role !== UserRole.TENANT) {
        return false;
      }

      return targetUser.tenantContracts.some((contract) =>
        this.hasBuildingAccess(contract.room.building, actor),
      );
    }

    return false;
  }

  private hasBuildingAccess(
    building: BuildingAccessRecord,
    actor: AuthenticatedUser,
  ): boolean {
    if (actor.role === UserRole.OWNER) {
      return building.ownerId === actor.id;
    }

    if (actor.role === UserRole.MANAGER) {
      return building.managers.some((entry) => entry.managerId === actor.id);
    }

    return false;
  }

  private assertValidObjectKey(
    objectKey: string,
    ownerType: AttachmentOwnerType,
    ownerId: string,
    actor: AuthenticatedUser,
    requestId: string,
  ): void {
    const resource = this.formatOwnerResource(ownerType, ownerId);
    const expectedPrefix = this.getOwnerPrefix(ownerType, ownerId);

    if (
      objectKey.includes('..') ||
      objectKey.includes('\\') ||
      objectKey.includes('\0')
    ) {
      this.auditLogger.log({
        userId: actor.id,
        action: 'files.confirm',
        resource,
        requestId,
        status: 'FAILURE',
        metadata: { objectKey, reason: 'unsafe_object_key' },
      });
      throw new BadRequestException('Invalid objectKey format');
    }

    if (!objectKey.startsWith(expectedPrefix)) {
      this.auditLogger.log({
        userId: actor.id,
        action: 'files.confirm',
        resource,
        requestId,
        status: 'DENIED',
        metadata: { objectKey, expectedPrefix, reason: 'object_key_prefix_mismatch' },
      });
      throw new ForbiddenException(
        'objectKey does not match the specified owner resource',
      );
    }

    const fileNamePart = objectKey.slice(expectedPrefix.length);
    if (!SAFE_OBJECT_FILENAME_REGEX.test(fileNamePart)) {
      this.auditLogger.log({
        userId: actor.id,
        action: 'files.confirm',
        resource,
        requestId,
        status: 'FAILURE',
        metadata: { objectKey, reason: 'invalid_object_filename' },
      });
      throw new BadRequestException('Invalid objectKey format');
    }
  }

  private getOwnerPrefix(
    ownerType: AttachmentOwnerType,
    ownerId: string,
  ): string {
    return `${ownerType.toLowerCase()}/${ownerId}/`;
  }

  private formatOwnerResource(
    ownerType: AttachmentOwnerType,
    ownerId: string,
  ): string {
    return `${ownerType.toLowerCase()}/${ownerId}`;
  }

  private isAllowedMimeType(mimeType: string): mimeType is AllowedMimeType {
    return (ALLOWED_MIME_TYPES as readonly string[]).includes(mimeType);
  }

  private normalizeMimeType(contentType?: string): string | undefined {
    if (!contentType) {
      return undefined;
    }
    return contentType.split(';')[0].trim().toLowerCase();
  }

  private async cleanupRejectedObject(
    objectKey: string,
    reason: string,
    actor: AuthenticatedUser,
    resource: string,
    requestId: string,
  ): Promise<void> {
    try {
      await this.minioService.deleteObject(objectKey);
    } catch (error: unknown) {
      this.logger.warn({
        action: 'files.confirm.cleanup_rejected_object',
        userId: actor.id,
        resource,
        requestId,
        objectKey,
        reason,
        status: 'FAILURE',
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private logDenied(
    actor: AuthenticatedUser,
    action: string,
    resource: string,
    requestId: string,
    metadata: Record<string, unknown>,
  ): void {
    this.auditLogger.log({
      userId: actor.id,
      action,
      resource,
      requestId,
      status: 'DENIED',
      metadata: {
        actorRole: actor.role,
        ...metadata,
      },
    });
  }

  private isPrismaErrorCode(error: unknown, code: string): boolean {
    return (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === code
    );
  }
}
