import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import { UserRole } from '@prisma/client';
import type { Request } from 'express';
import {
  AuthenticatedUser,
  CurrentUser,
} from '../common/decorators/current-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { CreateMeterReadingDto } from './dto/create-meter-reading.dto';
import { QueryMeterReadingsDto } from './dto/query-meter-readings.dto';
import {
  MeterReadingResponse,
  MeterReadingsService,
} from './meter-readings.service';

type RequestWithId = Request & { id?: string | number | object };

function getRequestId(req: RequestWithId): string {
  return typeof req.id === 'string' && req.id.length > 0 ? req.id : 'unknown';
}

@Controller('meter-readings')
@Roles(UserRole.OWNER, UserRole.MANAGER, UserRole.TENANT)
export class MeterReadingsController {
  constructor(private readonly meterReadingsService: MeterReadingsService) {}

  @Post()
  @Roles(UserRole.OWNER, UserRole.MANAGER)
  async create(
    @Body() dto: CreateMeterReadingDto,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: RequestWithId,
  ): Promise<MeterReadingResponse> {
    return this.meterReadingsService.create(dto, actor, getRequestId(req));
  }

  @Get()
  async findAll(
    @Query() query: QueryMeterReadingsDto,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: RequestWithId,
  ): Promise<MeterReadingResponse[]> {
    return this.meterReadingsService.findAll(query, actor, getRequestId(req));
  }

  @Get(':id')
  async findOne(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: RequestWithId,
  ): Promise<MeterReadingResponse> {
    return this.meterReadingsService.findOne(id, actor, getRequestId(req));
  }
}
