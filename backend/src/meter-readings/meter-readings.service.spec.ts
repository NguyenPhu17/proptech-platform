import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, RoomStatus, UserRole } from '@prisma/client';
import { validate } from 'class-validator';
import { AuthenticatedUser } from '../common/decorators/current-user.decorator';
import { AuditLoggerService } from '../common/logger/audit-logger.service';
import { PrismaService } from '../prisma/prisma.service';
import { CreateMeterReadingDto } from './dto/create-meter-reading.dto';
import { QueryMeterReadingsDto } from './dto/query-meter-readings.dto';
import { MeterReadingsService } from './meter-readings.service';

describe('MeterReadingsService', () => {
  let service: MeterReadingsService;
  let prisma: {
    building: {
      findUnique: jest.Mock;
    };
    room: {
      findUnique: jest.Mock;
    };
    meterReading: {
      create: jest.Mock;
      findMany: jest.Mock;
      findUnique: jest.Mock;
    };
  };
  let auditLogger: { log: jest.Mock };

  const createdAt = new Date('2026-01-01T00:00:00.000Z');
  const recordedAt = new Date('2026-12-01T09:00:00.000Z');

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
    phone: '0901234567',
    telegramChatId: null,
    role: UserRole.MANAGER,
    isActive: true,
    createdAt,
  };

  const unassignedManagerActor: AuthenticatedUser = {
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

  const buildingId = '11111111-1111-4111-8111-111111111111';
  const roomId = '22222222-2222-4222-8222-222222222222';
  const readingId = '33333333-3333-4333-8333-333333333333';

  const ownedBuilding = {
    id: buildingId,
    ownerId: ownerActor.id,
    managers: [{ managerId: managerActor.id }],
  };

  const roomWithBuilding = {
    id: roomId,
    buildingId,
    building: ownedBuilding,
  };

  const roomSummary = {
    id: roomId,
    buildingId,
    code: 'P101',
    floor: 1,
    status: RoomStatus.OCCUPIED,
  };

  const sampleReading = {
    id: readingId,
    roomId,
    billingMonth: '2026-12',
    electricPrev: new Prisma.Decimal('100.00'),
    electricCurr: new Prisma.Decimal('150.00'),
    waterPrev: new Prisma.Decimal('10.00'),
    waterCurr: new Prisma.Decimal('14.00'),
    recordedBy: managerActor.id,
    recordedAt,
    room: roomSummary,
    recorder: managerActor,
  };

  const sampleReadingWithAccess = {
    ...sampleReading,
    room: {
      ...roomSummary,
      building: ownedBuilding,
      contracts: [{ id: 'contract-1' }],
    },
  };

  const validCreateDto: CreateMeterReadingDto = {
    roomId,
    billingMonth: '2026-12',
    electricPrev: 100,
    electricCurr: 150,
    waterPrev: 10,
    waterCurr: 14,
  };

  beforeEach(() => {
    prisma = {
      building: {
        findUnique: jest.fn(),
      },
      room: {
        findUnique: jest.fn(),
      },
      meterReading: {
        create: jest.fn(),
        findMany: jest.fn(),
        findUnique: jest.fn(),
      },
    };
    auditLogger = {
      log: jest.fn(),
    };

    service = new MeterReadingsService(
      prisma as unknown as PrismaService,
      auditLogger as unknown as AuditLoggerService,
    );
  });

  describe('create', () => {
    it('should allow MANAGER to record meter reading for assigned building and emit SUCCESS audit log', async () => {
      prisma.room.findUnique.mockResolvedValue(roomWithBuilding);
      prisma.meterReading.findUnique.mockResolvedValue(null);
      prisma.meterReading.create.mockResolvedValue(sampleReading);

      const result = await service.create(
        validCreateDto,
        managerActor,
        'req-1',
      );

      expect(result).toEqual(sampleReading);
      expect(prisma.meterReading.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: {
            roomId,
            billingMonth: '2026-12',
            electricPrev: 100,
            electricCurr: 150,
            waterPrev: 10,
            waterCurr: 14,
            recordedBy: managerActor.id,
          },
        }),
      );
      expect(auditLogger.log).toHaveBeenCalledWith({
        userId: managerActor.id,
        action: 'meter_readings.create',
        resource: `meter-readings/${readingId}`,
        requestId: 'req-1',
        status: 'SUCCESS',
        metadata: {
          buildingId,
          roomId,
          billingMonth: '2026-12',
          electricPrev: 100,
          electricCurr: 150,
          waterPrev: 10,
          waterCurr: 14,
        },
      });
    });

    it('should allow OWNER to record meter reading for owned building with equal prev and curr readings', async () => {
      const equalReadingDto: CreateMeterReadingDto = {
        ...validCreateDto,
        electricCurr: validCreateDto.electricPrev,
        waterCurr: validCreateDto.waterPrev,
      };
      prisma.room.findUnique.mockResolvedValue(roomWithBuilding);
      prisma.meterReading.findUnique.mockResolvedValue(null);
      prisma.meterReading.create.mockResolvedValue({
        ...sampleReading,
        recordedBy: ownerActor.id,
        recorder: ownerActor,
        electricCurr: new Prisma.Decimal('100.00'),
        waterCurr: new Prisma.Decimal('10.00'),
      });

      const result = await service.create(equalReadingDto, ownerActor, 'req-2');

      expect(result.recordedBy).toBe(ownerActor.id);
      expect(prisma.meterReading.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            recordedBy: ownerActor.id,
          }),
        }),
      );
    });

    it('should throw BadRequestException and log FAILURE when electricCurr < electricPrev', async () => {
      await expect(
        service.create(
          { ...validCreateDto, electricPrev: 150, electricCurr: 149 },
          managerActor,
          'req-3',
        ),
      ).rejects.toThrow(BadRequestException);

      expect(prisma.meterReading.create).not.toHaveBeenCalled();
      expect(auditLogger.log).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: managerActor.id,
          action: 'meter_readings.create',
          requestId: 'req-3',
          status: 'FAILURE',
          metadata: expect.objectContaining({
            reason: 'electric_curr_less_than_prev',
          }),
        }),
      );
    });

    it('should throw BadRequestException and log FAILURE when waterCurr < waterPrev', async () => {
      await expect(
        service.create(
          { ...validCreateDto, waterPrev: 20, waterCurr: 19.5 },
          ownerActor,
          'req-4',
        ),
      ).rejects.toThrow(BadRequestException);

      expect(prisma.meterReading.create).not.toHaveBeenCalled();
      expect(auditLogger.log).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: ownerActor.id,
          action: 'meter_readings.create',
          requestId: 'req-4',
          status: 'FAILURE',
          metadata: expect.objectContaining({
            reason: 'water_curr_less_than_prev',
          }),
        }),
      );
    });

    it('should throw NotFoundException and log FAILURE when room does not exist', async () => {
      prisma.room.findUnique.mockResolvedValue(null);

      await expect(
        service.create(validCreateDto, ownerActor, 'req-5'),
      ).rejects.toThrow(NotFoundException);

      expect(prisma.meterReading.create).not.toHaveBeenCalled();
      expect(auditLogger.log).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: ownerActor.id,
          action: 'meter_readings.create',
          requestId: 'req-5',
          status: 'FAILURE',
          metadata: expect.objectContaining({
            reason: 'room_not_found',
          }),
        }),
      );
    });

    it('should throw ForbiddenException and log DENIED when TENANT calls create', async () => {
      await expect(
        service.create(validCreateDto, tenantActor, 'req-6'),
      ).rejects.toThrow(ForbiddenException);

      expect(prisma.room.findUnique).not.toHaveBeenCalled();
      expect(auditLogger.log).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: tenantActor.id,
          action: 'meter_readings.create',
          requestId: 'req-6',
          status: 'DENIED',
          metadata: expect.objectContaining({
            reason: 'manager_or_owner_required',
          }),
        }),
      );
    });

    it('should throw ForbiddenException and log DENIED when OWNER does not own the building', async () => {
      prisma.room.findUnique.mockResolvedValue(roomWithBuilding);

      await expect(
        service.create(validCreateDto, otherOwnerActor, 'req-7'),
      ).rejects.toThrow(ForbiddenException);

      expect(prisma.meterReading.create).not.toHaveBeenCalled();
      expect(auditLogger.log).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: otherOwnerActor.id,
          action: 'meter_readings.create',
          requestId: 'req-7',
          status: 'DENIED',
          metadata: expect.objectContaining({
            reason: 'building_access_denied',
          }),
        }),
      );
    });

    it('should throw ForbiddenException and log DENIED when MANAGER is not assigned to the building', async () => {
      prisma.room.findUnique.mockResolvedValue(roomWithBuilding);

      await expect(
        service.create(validCreateDto, unassignedManagerActor, 'req-8'),
      ).rejects.toThrow(ForbiddenException);

      expect(prisma.meterReading.create).not.toHaveBeenCalled();
      expect(auditLogger.log).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: unassignedManagerActor.id,
          action: 'meter_readings.create',
          requestId: 'req-8',
          status: 'DENIED',
          metadata: expect.objectContaining({
            reason: 'building_access_denied',
          }),
        }),
      );
    });

    it('should throw ConflictException and log FAILURE when reading already exists for room and billingMonth', async () => {
      prisma.room.findUnique.mockResolvedValue(roomWithBuilding);
      prisma.meterReading.findUnique.mockResolvedValue({ id: readingId });

      await expect(
        service.create(validCreateDto, managerActor, 'req-9'),
      ).rejects.toThrow(ConflictException);

      expect(prisma.meterReading.create).not.toHaveBeenCalled();
      expect(auditLogger.log).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: managerActor.id,
          action: 'meter_readings.create',
          requestId: 'req-9',
          status: 'FAILURE',
          metadata: expect.objectContaining({
            reason: 'duplicate_meter_reading',
          }),
        }),
      );
    });

    it('should map Prisma P2002 unique constraint error to ConflictException and log FAILURE', async () => {
      prisma.room.findUnique.mockResolvedValue(roomWithBuilding);
      prisma.meterReading.findUnique.mockResolvedValue(null);
      prisma.meterReading.create.mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
          code: 'P2002',
          clientVersion: '6.19.3',
        }),
      );

      await expect(
        service.create(validCreateDto, ownerActor, 'req-10'),
      ).rejects.toThrow(ConflictException);

      expect(auditLogger.log).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: ownerActor.id,
          action: 'meter_readings.create',
          requestId: 'req-10',
          status: 'FAILURE',
          metadata: expect.objectContaining({
            reason: 'duplicate_meter_reading',
          }),
        }),
      );
    });
  });

  describe('findAll', () => {
    it('should scope OWNER results to owned buildings and apply filters', async () => {
      prisma.building.findUnique.mockResolvedValue(ownedBuilding);
      prisma.meterReading.findMany.mockResolvedValue([sampleReading]);

      const result = await service.findAll(
        { buildingId, billingMonth: '2026-12' },
        ownerActor,
        'req-11',
      );

      expect(result).toEqual([sampleReading]);
      expect(prisma.meterReading.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            billingMonth: '2026-12',
            room: {
              buildingId,
              building: { ownerId: ownerActor.id },
            },
          },
        }),
      );
    });

    it('should deny OWNER filtering by another owner buildingId', async () => {
      prisma.building.findUnique.mockResolvedValue(ownedBuilding);

      await expect(
        service.findAll({ buildingId }, otherOwnerActor, 'req-12'),
      ).rejects.toThrow(ForbiddenException);

      expect(prisma.meterReading.findMany).not.toHaveBeenCalled();
      expect(auditLogger.log).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: otherOwnerActor.id,
          action: 'meter_readings.list',
          status: 'DENIED',
        }),
      );
    });

    it('should deny OWNER filtering by a room in another owner building', async () => {
      prisma.room.findUnique.mockResolvedValue({
        ...roomWithBuilding,
        contracts: [],
      });

      await expect(
        service.findAll({ roomId }, otherOwnerActor, 'req-13'),
      ).rejects.toThrow(ForbiddenException);

      expect(prisma.meterReading.findMany).not.toHaveBeenCalled();
    });

    it('should scope MANAGER results to assigned buildings', async () => {
      prisma.meterReading.findMany.mockResolvedValue([sampleReading]);

      const result = await service.findAll({}, managerActor, 'req-14');

      expect(result).toEqual([sampleReading]);
      expect(prisma.meterReading.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            room: {
              building: {
                managers: {
                  some: {
                    managerId: managerActor.id,
                  },
                },
              },
            },
          },
        }),
      );
    });

    it('should deny MANAGER filtering by an unassigned buildingId', async () => {
      prisma.building.findUnique.mockResolvedValue(ownedBuilding);

      await expect(
        service.findAll({ buildingId }, unassignedManagerActor, 'req-15'),
      ).rejects.toThrow(ForbiddenException);

      expect(prisma.meterReading.findMany).not.toHaveBeenCalled();
      expect(auditLogger.log).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: unassignedManagerActor.id,
          action: 'meter_readings.list',
          status: 'DENIED',
        }),
      );
    });

    it('should scope TENANT results strictly to rooms with the tenant own contracts (current or past)', async () => {
      prisma.meterReading.findMany.mockResolvedValue([sampleReading]);

      const result = await service.findAll(
        { billingMonth: '2026-12' },
        tenantActor,
        'req-16',
      );

      expect(result).toEqual([sampleReading]);
      expect(prisma.meterReading.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            billingMonth: '2026-12',
            room: {
              contracts: {
                some: {
                  tenantId: tenantActor.id,
                },
              },
            },
          },
        }),
      );
    });

    it('should allow TENANT to filter by their own rented roomId', async () => {
      prisma.room.findUnique.mockResolvedValue({
        ...roomWithBuilding,
        contracts: [{ id: 'contract-1' }],
      });
      prisma.meterReading.findMany.mockResolvedValue([sampleReading]);

      const result = await service.findAll({ roomId }, tenantActor, 'req-17');

      expect(result).toEqual([sampleReading]);
    });

    it('should deny TENANT filtering by a room they have never rented', async () => {
      prisma.room.findUnique.mockResolvedValue({
        ...roomWithBuilding,
        contracts: [],
      });

      await expect(
        service.findAll({ roomId }, tenantActor, 'req-18'),
      ).rejects.toThrow(ForbiddenException);

      expect(prisma.meterReading.findMany).not.toHaveBeenCalled();
      expect(auditLogger.log).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: tenantActor.id,
          action: 'meter_readings.list',
          status: 'DENIED',
          metadata: expect.objectContaining({
            reason: 'room_access_denied',
          }),
        }),
      );
    });
  });

  describe('findOne', () => {
    it('should throw NotFoundException when reading does not exist', async () => {
      prisma.meterReading.findUnique.mockResolvedValue(null);

      await expect(
        service.findOne(readingId, ownerActor, 'req-19'),
      ).rejects.toThrow(NotFoundException);
    });

    it('should allow OWNER, assigned MANAGER, and renting TENANT to read detail without access metadata', async () => {
      prisma.meterReading.findUnique.mockResolvedValue(sampleReadingWithAccess);

      await expect(
        service.findOne(readingId, ownerActor, 'req-20'),
      ).resolves.toEqual(sampleReading);
      await expect(
        service.findOne(readingId, managerActor, 'req-21'),
      ).resolves.toEqual(sampleReading);
      await expect(
        service.findOne(readingId, tenantActor, 'req-22'),
      ).resolves.toEqual(sampleReading);
    });

    it('should deny other OWNER, unassigned MANAGER, and non-renting TENANT', async () => {
      prisma.meterReading.findUnique.mockResolvedValue({
        ...sampleReadingWithAccess,
        room: {
          ...sampleReadingWithAccess.room,
          contracts: [],
        },
      });

      await expect(
        service.findOne(readingId, otherOwnerActor, 'req-23'),
      ).rejects.toThrow(ForbiddenException);
      await expect(
        service.findOne(readingId, unassignedManagerActor, 'req-24'),
      ).rejects.toThrow(ForbiddenException);
      await expect(
        service.findOne(readingId, tenantActor, 'req-25'),
      ).rejects.toThrow(ForbiddenException);

      expect(auditLogger.log).toHaveBeenCalledTimes(3);
      expect(auditLogger.log).toHaveBeenLastCalledWith(
        expect.objectContaining({
          userId: tenantActor.id,
          action: 'meter_readings.read',
          resource: `meter-readings/${readingId}`,
          status: 'DENIED',
        }),
      );
    });
  });

  describe('DTO validation', () => {
    it('should accept valid CreateMeterReadingDto', async () => {
      const dto = Object.assign(new CreateMeterReadingDto(), validCreateDto);
      const errors = await validate(dto);
      expect(errors).toHaveLength(0);
    });

    it('should reject invalid billingMonth and negative values in CreateMeterReadingDto', async () => {
      const dto = Object.assign(new CreateMeterReadingDto(), {
        ...validCreateDto,
        roomId: 'not-a-uuid',
        billingMonth: '2026-13',
        electricPrev: -1,
        waterCurr: -5,
      });
      const errors = await validate(dto);
      const props = errors.map((err) => err.property);
      expect(props).toEqual(
        expect.arrayContaining([
          'roomId',
          'billingMonth',
          'electricPrev',
          'waterCurr',
        ]),
      );
    });

    it('should reject invalid billingMonth in QueryMeterReadingsDto', async () => {
      const dto = Object.assign(new QueryMeterReadingsDto(), {
        billingMonth: '2026-00',
      });
      const errors = await validate(dto);
      expect(errors.map((err) => err.property)).toEqual(['billingMonth']);
    });
  });
});
