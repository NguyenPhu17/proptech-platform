import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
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
import { MarkPaidDto } from './dto/mark-paid.dto';
import { QueryInvoicesDto } from './dto/query-invoices.dto';
import { InvoiceResponse, InvoicesService } from './invoices.service';

type RequestWithId = Request & { id?: string | number | object };

function getRequestId(req: RequestWithId): string {
  return typeof req.id === 'string' && req.id.length > 0 ? req.id : 'unknown';
}

@Controller('invoices')
@Roles(UserRole.OWNER, UserRole.MANAGER, UserRole.TENANT)
export class InvoicesController {
  constructor(private readonly invoicesService: InvoicesService) {}

  @Get()
  async findAll(
    @Query() query: QueryInvoicesDto,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: RequestWithId,
  ): Promise<InvoiceResponse[]> {
    return this.invoicesService.findAll(query, actor, getRequestId(req));
  }

  @Get(':id')
  async findOne(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: RequestWithId,
  ): Promise<InvoiceResponse> {
    return this.invoicesService.findOne(id, actor, getRequestId(req));
  }

  @Patch(':id/mark-paid')
  @Roles(UserRole.OWNER, UserRole.MANAGER)
  async markPaid(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: MarkPaidDto,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: RequestWithId,
  ): Promise<InvoiceResponse> {
    return this.invoicesService.markPaid(id, dto, actor, getRequestId(req));
  }
}
