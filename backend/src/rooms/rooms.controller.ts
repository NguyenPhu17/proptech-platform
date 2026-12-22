import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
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
import { CreateRoomDto } from './dto/create-room.dto';
import { QueryRoomsDto } from './dto/query-rooms.dto';
import { UpdateRoomDto } from './dto/update-room.dto';
import {
  DeleteRoomResponse,
  RoomResponse,
  RoomsService,
} from './rooms.service';

type RequestWithId = Request & { id?: string | number | object };

function getRequestId(req: RequestWithId): string {
  return typeof req.id === 'string' && req.id.length > 0 ? req.id : 'unknown';
}

@Controller('rooms')
@Roles(UserRole.OWNER, UserRole.MANAGER, UserRole.TENANT)
export class RoomsController {
  constructor(private readonly roomsService: RoomsService) {}

  @Post()
  @Roles(UserRole.OWNER, UserRole.MANAGER)
  async create(
    @Body() dto: CreateRoomDto,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: RequestWithId,
  ): Promise<RoomResponse> {
    return this.roomsService.create(dto, actor, getRequestId(req));
  }

  @Get()
  async findAll(
    @Query() query: QueryRoomsDto,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: RequestWithId,
  ): Promise<RoomResponse[]> {
    return this.roomsService.findAll(query, actor, getRequestId(req));
  }

  @Get(':id')
  async findOne(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: RequestWithId,
  ): Promise<RoomResponse> {
    return this.roomsService.findOne(id, actor, getRequestId(req));
  }

  @Patch(':id')
  @Roles(UserRole.OWNER, UserRole.MANAGER)
  async update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateRoomDto,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: RequestWithId,
  ): Promise<RoomResponse> {
    return this.roomsService.update(id, dto, actor, getRequestId(req));
  }

  @Delete(':id')
  @Roles(UserRole.OWNER, UserRole.MANAGER)
  async remove(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: RequestWithId,
  ): Promise<DeleteRoomResponse> {
    return this.roomsService.remove(id, actor, getRequestId(req));
  }
}
