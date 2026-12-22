import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Req,
} from '@nestjs/common';
import { UserRole } from '@prisma/client';
import type { Request } from 'express';
import {
  AuthenticatedUser,
  CurrentUser,
} from '../common/decorators/current-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import {
  AssignManagerResponse,
  BuildingDetailResponse,
  BuildingResponse,
  BuildingsService,
  DeleteBuildingResponse,
  UnassignManagerResponse,
} from './buildings.service';
import { AssignManagerDto } from './dto/assign-manager.dto';
import { CreateBuildingDto } from './dto/create-building.dto';
import { UpdateBuildingDto } from './dto/update-building.dto';

type RequestWithId = Request & { id?: string | number | object };

function getRequestId(req: RequestWithId): string {
  return typeof req.id === 'string' && req.id.length > 0 ? req.id : 'unknown';
}

@Controller('buildings')
@Roles(UserRole.OWNER, UserRole.MANAGER)
export class BuildingsController {
  constructor(private readonly buildingsService: BuildingsService) {}

  @Post()
  @Roles(UserRole.OWNER)
  async create(
    @Body() dto: CreateBuildingDto,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: RequestWithId,
  ): Promise<BuildingResponse> {
    return this.buildingsService.create(dto, actor, getRequestId(req));
  }

  @Get()
  async findAll(
    @CurrentUser() actor: AuthenticatedUser,
  ): Promise<BuildingResponse[]> {
    return this.buildingsService.findAll(actor);
  }

  @Get(':id')
  async findOne(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: RequestWithId,
  ): Promise<BuildingDetailResponse> {
    return this.buildingsService.findOne(id, actor, getRequestId(req));
  }

  @Patch(':id')
  @Roles(UserRole.OWNER)
  async update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateBuildingDto,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: RequestWithId,
  ): Promise<BuildingResponse> {
    return this.buildingsService.update(id, dto, actor, getRequestId(req));
  }

  @Delete(':id')
  @Roles(UserRole.OWNER)
  async remove(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: RequestWithId,
  ): Promise<DeleteBuildingResponse> {
    return this.buildingsService.remove(id, actor, getRequestId(req));
  }

  @Post(':id/managers')
  @Roles(UserRole.OWNER)
  async assignManager(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: AssignManagerDto,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: RequestWithId,
  ): Promise<AssignManagerResponse> {
    return this.buildingsService.assignManager(
      id,
      dto,
      actor,
      getRequestId(req),
    );
  }

  @Delete(':id/managers/:managerId')
  @Roles(UserRole.OWNER)
  async unassignManager(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('managerId', ParseUUIDPipe) managerId: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: RequestWithId,
  ): Promise<UnassignManagerResponse> {
    return this.buildingsService.unassignManager(
      id,
      managerId,
      actor,
      getRequestId(req),
    );
  }

  @Get(':id/managers')
  async listManagers(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: RequestWithId,
  ): Promise<AuthenticatedUser[]> {
    return this.buildingsService.listManagers(id, actor, getRequestId(req));
  }
}
