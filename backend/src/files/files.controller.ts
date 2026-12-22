import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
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
import { ConfirmUploadDto } from './dto/confirm-upload.dto';
import { PresignUploadDto } from './dto/presign-upload.dto';
import { QueryFilesDto } from './dto/query-files.dto';
import {
  AttachmentResponse,
  FilesService,
  PresignDownloadResponse,
  PresignUploadResponse,
} from './files.service';

type RequestWithId = Request & { id?: string | number | object };

function getRequestId(req: RequestWithId): string {
  return typeof req.id === 'string' && req.id.length > 0 ? req.id : 'unknown';
}

@Controller('files')
@Roles(UserRole.OWNER, UserRole.MANAGER, UserRole.TENANT)
export class FilesController {
  constructor(private readonly filesService: FilesService) {}

  @Post('presign-upload')
  @HttpCode(HttpStatus.OK)
  async presignUpload(
    @Body() dto: PresignUploadDto,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: RequestWithId,
  ): Promise<PresignUploadResponse> {
    return this.filesService.presignUpload(dto, actor, getRequestId(req));
  }

  @Post('confirm')
  @HttpCode(HttpStatus.CREATED)
  async confirmUpload(
    @Body() dto: ConfirmUploadDto,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: RequestWithId,
  ): Promise<AttachmentResponse> {
    return this.filesService.confirmUpload(dto, actor, getRequestId(req));
  }

  @Get(':id/presign-download')
  async presignDownload(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: RequestWithId,
  ): Promise<PresignDownloadResponse> {
    return this.filesService.presignDownload(id, actor, getRequestId(req));
  }

  @Get()
  async findAll(
    @Query() query: QueryFilesDto,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: RequestWithId,
  ): Promise<AttachmentResponse[]> {
    return this.filesService.findAll(query, actor, getRequestId(req));
  }
}
