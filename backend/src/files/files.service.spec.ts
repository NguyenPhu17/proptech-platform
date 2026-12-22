import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { AttachmentOwnerType, Prisma, UserRole } from '@prisma/client';
import { AuthenticatedUser } from '../common/decorators/current-user.decorator';
import { AuditLoggerService } from '../common/logger/audit-logger.service';
import { PrismaService } from '../prisma/prisma.service';
import { MAX_FILE_SIZE_BYTES } from './dto/presign-upload.dto';
import { FilesService } from './files.service';
import {
  MinioService,
  PRESIGNED_URL_EXPIRES_IN_SECONDS,
} from './minio.service';

describe('FilesService', () => {
  let service: FilesService;
  let prisma: {
    user: { findUnique: jest.Mock };
    contract: { findUnique: jest.Mock };
    ticket: { findUnique: jest.Mock };
    invoice: { findUnique: jest.Mock };
    attachment: {
      create: jest.Mock;
      findUnique: jest.Mock;
      findMany: jest.Mock;
    };
  };
  let minioService: {
    getBucket: jest.Mock;
    headObject: jest.Mock;
    presignPutObject: jest.Mock;
    presignGetObject: jest.Mock;
    deleteObject: jest.Mock;
  };
  let auditLogger: { log: jest.Mock };

  const createdAt = new Date('2026-01-01T00:00:00.000Z');
  const bucket = 'proptech-uploads';

  const ownerActor: AuthenticatedUser = {
    id: 'owner-1',
    email: 'owner@example.com',
    fullName: 'Owner One',
    phone: null,
    telegramChatId: null,
    role: UserRole.OWNER,
    isActive: true,
    createdAt,
  };

  const otherOwnerActor: AuthenticatedUser = {
    ...ownerActor,
    id: 'owner-2',
    email: 'owner2@example.com',
  };

  const managerActor: AuthenticatedUser = {
    id: 'manager-1',
    email: 'manager@example.com',
    fullName: 'Manager One',
    phone: null,
    telegramChatId: null,
    role: UserRole.MANAGER,
    isActive: true,
    createdAt,
  };

  const otherManagerActor: AuthenticatedUser = {
    ...managerActor,
    id: 'manager-2',
    email: 'manager2@example.com',
  };

  const tenantActor: AuthenticatedUser = {
    id: 'tenant-1',
    email: 'tenant@example.com',
    fullName: 'Tenant One',
    phone: null,
    telegramChatId: null,
    role: UserRole.TENANT,
    isActive: true,
    createdAt,
  };

  const otherTenantActor: AuthenticatedUser = {
    ...tenantActor,
    id: 'tenant-2',
    email: 'tenant2@example.com',
  };

  const contractId = '11111111-1111-1111-1111-111111111111';
  const ticketId = '22222222-2222-2222-2222-222222222222';
  const invoiceId = '33333333-3333-3333-3333-333333333333';
  const attachmentId = '44444444-4444-4444-4444-444444444444';

  const ownedBuilding = {
    ownerId: ownerActor.id,
    managers: [{ managerId: managerActor.id }],
  };

  const sampleContract = {
    id: contractId,
    tenantId: tenantActor.id,
    room: { building: ownedBuilding },
  };

  const sampleTicket = {
    id: ticketId,
    createdBy: tenantActor.id,
    room: { building: ownedBuilding },
  };

  const sampleInvoice = {
    id: invoiceId,
    contract: { tenantId: tenantActor.id },
    room: { building: ownedBuilding },
  };

  const sampleAttachment = {
    id: attachmentId,
    ownerType: AttachmentOwnerType.PAYMENT_PROOF,
    ownerId: invoiceId,
    bucket,
    objectKey: `payment_proof/${invoiceId}/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa.png`,
    mimeType: 'image/png',
    sizeBytes: 1024,
    uploadedBy: tenantActor.id,
    createdAt,
  };

  beforeEach(() => {
    prisma = {
      user: { findUnique: jest.fn() },
      contract: { findUnique: jest.fn() },
      ticket: { findUnique: jest.fn() },
      invoice: { findUnique: jest.fn() },
      attachment: {
        create: jest.fn(),
        findUnique: jest.fn(),
        findMany: jest.fn(),
      },
    };
    minioService = {
      getBucket: jest.fn().mockReturnValue(bucket),
      headObject: jest.fn(),
      presignPutObject: jest
        .fn()
        .mockResolvedValue('http://localhost:9000/proptech-uploads/signed-put'),
      presignGetObject: jest
        .fn()
        .mockResolvedValue('http://localhost:9000/proptech-uploads/signed-get'),
      deleteObject: jest.fn().mockResolvedValue(undefined),
    };
    auditLogger = {
      log: jest.fn(),
    };

    service = new FilesService(
      prisma as unknown as PrismaService,
      minioService as unknown as MinioService,
      auditLogger as unknown as AuditLoggerService,
    );
  });

  describe('presignUpload', () => {
    it('returns presigned upload URL and safe server-generated objectKey', async () => {
      prisma.invoice.findUnique.mockResolvedValue(sampleInvoice);

      const result = await service.presignUpload(
        {
          ownerType: AttachmentOwnerType.PAYMENT_PROOF,
          ownerId: invoiceId,
          mimeType: 'image/png',
          sizeBytes: 2048,
          fileName: '../../evil.exe',
        },
        tenantActor,
        'req-1',
      );

      expect(result.bucket).toBe(bucket);
      expect(result.expiresIn).toBe(PRESIGNED_URL_EXPIRES_IN_SECONDS);
      expect(result.uploadUrl).toBe(
        'http://localhost:9000/proptech-uploads/signed-put',
      );
      expect(result.objectKey).toMatch(
        new RegExp(`^payment_proof/${invoiceId}/[0-9a-f-]{36}\\.png$`),
      );
      expect(minioService.presignPutObject).toHaveBeenCalledWith(
        result.objectKey,
        'image/png',
        300,
      );
      expect(auditLogger.log).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: tenantActor.id,
          action: 'files.presign_upload',
          requestId: 'req-1',
          status: 'SUCCESS',
        }),
      );
    });

    it('rejects unsupported mimeType with BadRequestException', async () => {
      await expect(
        service.presignUpload(
          {
            ownerType: AttachmentOwnerType.USER_ID_CARD,
            ownerId: tenantActor.id,
            mimeType: 'application/x-msdownload' as 'image/png',
            sizeBytes: 100,
          },
          tenantActor,
          'req-2',
        ),
      ).rejects.toBeInstanceOf(BadRequestException);

      expect(minioService.presignPutObject).not.toHaveBeenCalled();
      expect(auditLogger.log).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'files.presign_upload',
          status: 'FAILURE',
        }),
      );
    });

    it('rejects sizeBytes <= 0 or > 10MB with BadRequestException', async () => {
      await expect(
        service.presignUpload(
          {
            ownerType: AttachmentOwnerType.USER_ID_CARD,
            ownerId: tenantActor.id,
            mimeType: 'image/jpeg',
            sizeBytes: 0,
          },
          tenantActor,
          'req-3',
        ),
      ).rejects.toBeInstanceOf(BadRequestException);

      await expect(
        service.presignUpload(
          {
            ownerType: AttachmentOwnerType.USER_ID_CARD,
            ownerId: tenantActor.id,
            mimeType: 'image/jpeg',
            sizeBytes: MAX_FILE_SIZE_BYTES + 1,
          },
          tenantActor,
          'req-4',
        ),
      ).rejects.toBeInstanceOf(BadRequestException);

      expect(minioService.presignPutObject).not.toHaveBeenCalled();
    });

    it('returns NotFoundException when owner entity does not exist', async () => {
      prisma.contract.findUnique.mockResolvedValue(null);

      await expect(
        service.presignUpload(
          {
            ownerType: AttachmentOwnerType.CONTRACT,
            ownerId: contractId,
            mimeType: 'application/pdf',
            sizeBytes: 5000,
          },
          ownerActor,
          'req-5',
        ),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('forbids TENANT from uploading CONTRACT attachments', async () => {
      prisma.contract.findUnique.mockResolvedValue(sampleContract);

      await expect(
        service.presignUpload(
          {
            ownerType: AttachmentOwnerType.CONTRACT,
            ownerId: contractId,
            mimeType: 'application/pdf',
            sizeBytes: 5000,
          },
          tenantActor,
          'req-6',
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);

      expect(auditLogger.log).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: tenantActor.id,
          action: 'files.presign_upload',
          status: 'DENIED',
        }),
      );
    });

    it('enforces USER_ID_CARD RBAC for OWNER, MANAGER, and TENANT across buildings and owners', async () => {
      const otherBuilding = {
        ownerId: otherOwnerActor.id,
        managers: [{ managerId: otherManagerActor.id }],
      };

      // OWNER cannot access another OWNER's CCCD
      prisma.user.findUnique.mockResolvedValueOnce({
        id: otherOwnerActor.id,
        role: UserRole.OWNER,
        managedBuildings: [],
        tenantContracts: [],
      });
      await expect(
        service.presignUpload(
          {
            ownerType: AttachmentOwnerType.USER_ID_CARD,
            ownerId: otherOwnerActor.id,
            mimeType: 'image/jpeg',
            sizeBytes: 1000,
          },
          ownerActor,
          'req-7',
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);

      // OWNER can access own CCCD
      prisma.user.findUnique.mockResolvedValueOnce({
        id: ownerActor.id,
        role: UserRole.OWNER,
        managedBuildings: [],
        tenantContracts: [],
      });
      await expect(
        service.presignUpload(
          {
            ownerType: AttachmentOwnerType.USER_ID_CARD,
            ownerId: ownerActor.id,
            mimeType: 'image/jpeg',
            sizeBytes: 1000,
          },
          ownerActor,
          'req-7b',
        ),
      ).resolves.toMatchObject({ bucket, expiresIn: 300 });

      // OWNER can access MANAGER assigned to own building
      prisma.user.findUnique.mockResolvedValueOnce({
        id: managerActor.id,
        role: UserRole.MANAGER,
        managedBuildings: [{ building: { ownerId: ownerActor.id } }],
        tenantContracts: [],
      });
      await expect(
        service.presignUpload(
          {
            ownerType: AttachmentOwnerType.USER_ID_CARD,
            ownerId: managerActor.id,
            mimeType: 'image/jpeg',
            sizeBytes: 1000,
          },
          ownerActor,
          'req-7c',
        ),
      ).resolves.toMatchObject({ bucket, expiresIn: 300 });

      // OWNER cannot access MANAGER assigned only to another OWNER's building
      prisma.user.findUnique.mockResolvedValueOnce({
        id: otherManagerActor.id,
        role: UserRole.MANAGER,
        managedBuildings: [{ building: { ownerId: otherOwnerActor.id } }],
        tenantContracts: [],
      });
      await expect(
        service.presignUpload(
          {
            ownerType: AttachmentOwnerType.USER_ID_CARD,
            ownerId: otherManagerActor.id,
            mimeType: 'image/jpeg',
            sizeBytes: 1000,
          },
          ownerActor,
          'req-7d',
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);

      // OWNER cannot access unassigned MANAGER
      prisma.user.findUnique.mockResolvedValueOnce({
        id: otherManagerActor.id,
        role: UserRole.MANAGER,
        managedBuildings: [],
        tenantContracts: [],
      });
      await expect(
        service.presignUpload(
          {
            ownerType: AttachmentOwnerType.USER_ID_CARD,
            ownerId: otherManagerActor.id,
            mimeType: 'image/jpeg',
            sizeBytes: 1000,
          },
          ownerActor,
          'req-7e',
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);

      // OWNER can access TENANT with contract in own building
      prisma.user.findUnique.mockResolvedValueOnce({
        id: tenantActor.id,
        role: UserRole.TENANT,
        managedBuildings: [],
        tenantContracts: [{ room: { building: ownedBuilding } }],
      });
      await expect(
        service.presignUpload(
          {
            ownerType: AttachmentOwnerType.USER_ID_CARD,
            ownerId: tenantActor.id,
            mimeType: 'image/jpeg',
            sizeBytes: 1000,
          },
          ownerActor,
          'req-7f',
        ),
      ).resolves.toMatchObject({ bucket, expiresIn: 300 });

      // OWNER cannot access TENANT belonging to another OWNER
      prisma.user.findUnique.mockResolvedValueOnce({
        id: otherTenantActor.id,
        role: UserRole.TENANT,
        managedBuildings: [],
        tenantContracts: [{ room: { building: otherBuilding } }],
      });
      await expect(
        service.presignUpload(
          {
            ownerType: AttachmentOwnerType.USER_ID_CARD,
            ownerId: otherTenantActor.id,
            mimeType: 'image/jpeg',
            sizeBytes: 1000,
          },
          ownerActor,
          'req-7g',
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);

      // OWNER cannot access TENANT with no contracts
      prisma.user.findUnique.mockResolvedValueOnce({
        id: otherTenantActor.id,
        role: UserRole.TENANT,
        managedBuildings: [],
        tenantContracts: [],
      });
      await expect(
        service.presignUpload(
          {
            ownerType: AttachmentOwnerType.USER_ID_CARD,
            ownerId: otherTenantActor.id,
            mimeType: 'image/jpeg',
            sizeBytes: 1000,
          },
          ownerActor,
          'req-7h',
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);

      // MANAGER cannot access another MANAGER's CCCD
      prisma.user.findUnique.mockResolvedValueOnce({
        id: otherManagerActor.id,
        role: UserRole.MANAGER,
        managedBuildings: [],
        tenantContracts: [],
      });
      await expect(
        service.presignUpload(
          {
            ownerType: AttachmentOwnerType.USER_ID_CARD,
            ownerId: otherManagerActor.id,
            mimeType: 'image/jpeg',
            sizeBytes: 1000,
          },
          managerActor,
          'req-8',
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);

      // MANAGER cannot access OWNER's CCCD
      prisma.user.findUnique.mockResolvedValueOnce({
        id: ownerActor.id,
        role: UserRole.OWNER,
        managedBuildings: [],
        tenantContracts: [],
      });
      await expect(
        service.presignUpload(
          {
            ownerType: AttachmentOwnerType.USER_ID_CARD,
            ownerId: ownerActor.id,
            mimeType: 'image/jpeg',
            sizeBytes: 1000,
          },
          managerActor,
          'req-8b',
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);

      // MANAGER can access own CCCD
      prisma.user.findUnique.mockResolvedValueOnce({
        id: managerActor.id,
        role: UserRole.MANAGER,
        managedBuildings: [{ building: { ownerId: ownerActor.id } }],
        tenantContracts: [],
      });
      await expect(
        service.presignUpload(
          {
            ownerType: AttachmentOwnerType.USER_ID_CARD,
            ownerId: managerActor.id,
            mimeType: 'image/jpeg',
            sizeBytes: 1000,
          },
          managerActor,
          'req-8c',
        ),
      ).resolves.toMatchObject({ bucket, expiresIn: 300 });

      // MANAGER cannot access TENANT from another building
      prisma.user.findUnique.mockResolvedValueOnce({
        id: otherTenantActor.id,
        role: UserRole.TENANT,
        managedBuildings: [],
        tenantContracts: [{ room: { building: otherBuilding } }],
      });
      await expect(
        service.presignUpload(
          {
            ownerType: AttachmentOwnerType.USER_ID_CARD,
            ownerId: otherTenantActor.id,
            mimeType: 'image/jpeg',
            sizeBytes: 1000,
          },
          managerActor,
          'req-8d',
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);

      // MANAGER cannot access TENANT with no contracts
      prisma.user.findUnique.mockResolvedValueOnce({
        id: otherTenantActor.id,
        role: UserRole.TENANT,
        managedBuildings: [],
        tenantContracts: [],
      });
      await expect(
        service.presignUpload(
          {
            ownerType: AttachmentOwnerType.USER_ID_CARD,
            ownerId: otherTenantActor.id,
            mimeType: 'image/jpeg',
            sizeBytes: 1000,
          },
          managerActor,
          'req-8e',
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);

      // MANAGER can access TENANT with contract in managed building
      prisma.user.findUnique.mockResolvedValueOnce({
        id: tenantActor.id,
        role: UserRole.TENANT,
        managedBuildings: [],
        tenantContracts: [{ room: { building: ownedBuilding } }],
      });
      await expect(
        service.presignUpload(
          {
            ownerType: AttachmentOwnerType.USER_ID_CARD,
            ownerId: tenantActor.id,
            mimeType: 'image/jpeg',
            sizeBytes: 1000,
          },
          managerActor,
          'req-10',
        ),
      ).resolves.toMatchObject({ bucket, expiresIn: 300 });

      // TENANT cannot access another TENANT's CCCD
      prisma.user.findUnique.mockResolvedValueOnce({
        id: otherTenantActor.id,
        role: UserRole.TENANT,
        managedBuildings: [],
        tenantContracts: [],
      });
      await expect(
        service.presignUpload(
          {
            ownerType: AttachmentOwnerType.USER_ID_CARD,
            ownerId: otherTenantActor.id,
            mimeType: 'image/jpeg',
            sizeBytes: 1000,
          },
          tenantActor,
          'req-9',
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);

      // TENANT can access own CCCD
      prisma.user.findUnique.mockResolvedValueOnce({
        id: tenantActor.id,
        role: UserRole.TENANT,
        managedBuildings: [],
        tenantContracts: [],
      });
      await expect(
        service.presignUpload(
          {
            ownerType: AttachmentOwnerType.USER_ID_CARD,
            ownerId: tenantActor.id,
            mimeType: 'image/jpeg',
            sizeBytes: 1000,
          },
          tenantActor,
          'req-9b',
        ),
      ).resolves.toMatchObject({ bucket, expiresIn: 300 });
    });

    it('allows ticket creator and building staff to upload TICKET attachments', async () => {
      prisma.ticket.findUnique.mockResolvedValue(sampleTicket);

      await expect(
        service.presignUpload(
          {
            ownerType: AttachmentOwnerType.TICKET,
            ownerId: ticketId,
            mimeType: 'image/png',
            sizeBytes: 512,
          },
          tenantActor,
          'req-11',
        ),
      ).resolves.toMatchObject({ bucket, expiresIn: 300 });

      await expect(
        service.presignUpload(
          {
            ownerType: AttachmentOwnerType.TICKET,
            ownerId: ticketId,
            mimeType: 'image/png',
            sizeBytes: 512,
          },
          otherTenantActor,
          'req-12',
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });
  });

  describe('confirmUpload', () => {
    const validKey = `payment_proof/${invoiceId}/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa.png`;

    it('saves metadata when object exists in MinIO and matches constraints', async () => {
      prisma.invoice.findUnique.mockResolvedValue(sampleInvoice);
      minioService.headObject.mockResolvedValue({
        contentType: 'image/png',
        contentLength: 1024,
      });
      prisma.attachment.create.mockResolvedValue(sampleAttachment);

      const result = await service.confirmUpload(
        {
          ownerType: AttachmentOwnerType.PAYMENT_PROOF,
          ownerId: invoiceId,
          objectKey: validKey,
          mimeType: 'image/png',
          sizeBytes: 1024,
        },
        tenantActor,
        'req-13',
      );

      expect(minioService.headObject).toHaveBeenCalledWith(validKey);
      expect(prisma.attachment.create).toHaveBeenCalledWith({
        data: {
          ownerType: AttachmentOwnerType.PAYMENT_PROOF,
          ownerId: invoiceId,
          bucket,
          objectKey: validKey,
          mimeType: 'image/png',
          sizeBytes: 1024,
          uploadedBy: tenantActor.id,
        },
        select: expect.any(Object),
      });
      expect(result).toEqual(sampleAttachment);
      expect(auditLogger.log).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: tenantActor.id,
          action: 'files.confirm',
          resource: `files/${attachmentId}`,
          status: 'SUCCESS',
        }),
      );
    });

    it('throws NotFoundException when object does not exist in MinIO', async () => {
      prisma.invoice.findUnique.mockResolvedValue(sampleInvoice);
      minioService.headObject.mockResolvedValue(null);

      await expect(
        service.confirmUpload(
          {
            ownerType: AttachmentOwnerType.PAYMENT_PROOF,
            ownerId: invoiceId,
            objectKey: validKey,
            mimeType: 'image/png',
            sizeBytes: 1024,
          },
          tenantActor,
          'req-14',
        ),
      ).rejects.toBeInstanceOf(NotFoundException);

      expect(prisma.attachment.create).not.toHaveBeenCalled();
      expect(minioService.deleteObject).not.toHaveBeenCalled();
    });

    it('rejects objectKey that does not match ownerType/ownerId prefix', async () => {
      prisma.invoice.findUnique.mockResolvedValue(sampleInvoice);

      await expect(
        service.confirmUpload(
          {
            ownerType: AttachmentOwnerType.PAYMENT_PROOF,
            ownerId: invoiceId,
            objectKey: `contract/${contractId}/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa.png`,
            mimeType: 'image/png',
            sizeBytes: 1024,
          },
          tenantActor,
          'req-15',
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);

      expect(minioService.headObject).not.toHaveBeenCalled();
      expect(auditLogger.log).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'files.confirm',
          status: 'DENIED',
        }),
      );
    });

    it('rejects path traversal objectKey with BadRequestException', async () => {
      prisma.invoice.findUnique.mockResolvedValue(sampleInvoice);

      await expect(
        service.confirmUpload(
          {
            ownerType: AttachmentOwnerType.PAYMENT_PROOF,
            ownerId: invoiceId,
            objectKey: `payment_proof/${invoiceId}/../secret.png`,
            mimeType: 'image/png',
            sizeBytes: 1024,
          },
          tenantActor,
          'req-16',
        ),
      ).rejects.toBeInstanceOf(BadRequestException);

      expect(minioService.headObject).not.toHaveBeenCalled();
    });

    it('rejects and deletes stored object exceeding 10MB, <= 0 bytes, invalid MIME, or mismatched MIME', async () => {
      prisma.invoice.findUnique.mockResolvedValue(sampleInvoice);

      minioService.headObject.mockResolvedValueOnce({
        contentType: 'image/png',
        contentLength: MAX_FILE_SIZE_BYTES + 1,
      });
      await expect(
        service.confirmUpload(
          {
            ownerType: AttachmentOwnerType.PAYMENT_PROOF,
            ownerId: invoiceId,
            objectKey: validKey,
            mimeType: 'image/png',
            sizeBytes: 1024,
          },
          tenantActor,
          'req-17',
        ),
      ).rejects.toBeInstanceOf(BadRequestException);

      minioService.headObject.mockResolvedValueOnce({
        contentType: 'image/png',
        contentLength: 0,
      });
      await expect(
        service.confirmUpload(
          {
            ownerType: AttachmentOwnerType.PAYMENT_PROOF,
            ownerId: invoiceId,
            objectKey: validKey,
            mimeType: 'image/png',
            sizeBytes: 1024,
          },
          tenantActor,
          'req-17b',
        ),
      ).rejects.toBeInstanceOf(BadRequestException);

      minioService.headObject.mockResolvedValueOnce({
        contentType: 'application/x-msdownload',
        contentLength: 1024,
      });
      await expect(
        service.confirmUpload(
          {
            ownerType: AttachmentOwnerType.PAYMENT_PROOF,
            ownerId: invoiceId,
            objectKey: validKey,
            mimeType: 'image/png',
            sizeBytes: 1024,
          },
          tenantActor,
          'req-17c',
        ),
      ).rejects.toBeInstanceOf(BadRequestException);

      minioService.headObject.mockResolvedValueOnce({
        contentType: 'application/pdf',
        contentLength: 1024,
      });
      await expect(
        service.confirmUpload(
          {
            ownerType: AttachmentOwnerType.PAYMENT_PROOF,
            ownerId: invoiceId,
            objectKey: validKey,
            mimeType: 'image/png',
            sizeBytes: 1024,
          },
          tenantActor,
          'req-18',
        ),
      ).rejects.toBeInstanceOf(BadRequestException);

      expect(minioService.deleteObject).toHaveBeenCalledTimes(4);
      expect(minioService.deleteObject).toHaveBeenCalledWith(validKey);
    });

    it('logs warning and preserves BadRequestException when cleanup deleteObject fails', async () => {
      prisma.invoice.findUnique.mockResolvedValue(sampleInvoice);
      minioService.headObject.mockResolvedValueOnce({
        contentType: 'application/pdf',
        contentLength: 1024,
      });
      minioService.deleteObject.mockRejectedValueOnce(new Error('MinIO down'));
      const warnSpy = jest
        .spyOn(
          (service as unknown as { logger: { warn: jest.Mock } }).logger,
          'warn',
        )
        .mockImplementation();

      await expect(
        service.confirmUpload(
          {
            ownerType: AttachmentOwnerType.PAYMENT_PROOF,
            ownerId: invoiceId,
            objectKey: validKey,
            mimeType: 'image/png',
            sizeBytes: 1024,
          },
          tenantActor,
          'req-18b',
        ),
      ).rejects.toBeInstanceOf(BadRequestException);

      expect(minioService.deleteObject).toHaveBeenCalledWith(validKey);
      expect(warnSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'files.confirm.cleanup_rejected_object',
          objectKey: validKey,
          status: 'FAILURE',
          error: 'MinIO down',
        }),
      );
      warnSpy.mockRestore();
    });

    it('throws ConflictException when objectKey already exists (P2002) without deleting object', async () => {
      prisma.invoice.findUnique.mockResolvedValue(sampleInvoice);
      minioService.headObject.mockResolvedValue({
        contentType: 'image/png',
        contentLength: 1024,
      });
      prisma.attachment.create.mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
          code: 'P2002',
          clientVersion: '6.19.3',
        }),
      );

      await expect(
        service.confirmUpload(
          {
            ownerType: AttachmentOwnerType.PAYMENT_PROOF,
            ownerId: invoiceId,
            objectKey: validKey,
            mimeType: 'image/png',
            sizeBytes: 1024,
          },
          tenantActor,
          'req-19',
        ),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(minioService.deleteObject).not.toHaveBeenCalled();
    });
  });

  describe('presignDownload', () => {
    it('allows OWNER, assigned MANAGER, and owning TENANT to download', async () => {
      prisma.attachment.findUnique.mockResolvedValue(sampleAttachment);
      prisma.invoice.findUnique.mockResolvedValue(sampleInvoice);

      for (const actor of [ownerActor, managerActor, tenantActor]) {
        const result = await service.presignDownload(
          attachmentId,
          actor,
          'req-20',
        );
        expect(result).toEqual({
          downloadUrl: 'http://localhost:9000/proptech-uploads/signed-get',
          expiresIn: 300,
          attachment: sampleAttachment,
        });
      }
    });

    it('forbids unrelated TENANT and unassigned MANAGER with ForbiddenException', async () => {
      prisma.attachment.findUnique.mockResolvedValue(sampleAttachment);
      prisma.invoice.findUnique.mockResolvedValue(sampleInvoice);

      await expect(
        service.presignDownload(attachmentId, otherTenantActor, 'req-21'),
      ).rejects.toBeInstanceOf(ForbiddenException);

      await expect(
        service.presignDownload(attachmentId, otherManagerActor, 'req-22'),
      ).rejects.toBeInstanceOf(ForbiddenException);

      expect(minioService.presignGetObject).not.toHaveBeenCalled();
      expect(auditLogger.log).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'files.presign_download',
          status: 'DENIED',
        }),
      );
    });

    it('throws NotFoundException when attachment does not exist', async () => {
      prisma.attachment.findUnique.mockResolvedValue(null);

      await expect(
        service.presignDownload(attachmentId, ownerActor, 'req-23'),
      ).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('findAll', () => {
    it('lists attachments ordered by createdAt desc when authorized', async () => {
      prisma.contract.findUnique.mockResolvedValue(sampleContract);
      prisma.attachment.findMany.mockResolvedValue([sampleAttachment]);

      const result = await service.findAll(
        {
          ownerType: AttachmentOwnerType.CONTRACT,
          ownerId: contractId,
        },
        tenantActor,
        'req-24',
      );

      expect(prisma.attachment.findMany).toHaveBeenCalledWith({
        where: {
          ownerType: AttachmentOwnerType.CONTRACT,
          ownerId: contractId,
        },
        select: expect.any(Object),
        orderBy: { createdAt: 'desc' },
      });
      expect(result).toEqual([sampleAttachment]);
    });

    it('forbids unrelated TENANT from listing CONTRACT attachments', async () => {
      prisma.contract.findUnique.mockResolvedValue(sampleContract);

      await expect(
        service.findAll(
          {
            ownerType: AttachmentOwnerType.CONTRACT,
            ownerId: contractId,
          },
          otherTenantActor,
          'req-25',
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);

      expect(prisma.attachment.findMany).not.toHaveBeenCalled();
    });
  });
});
