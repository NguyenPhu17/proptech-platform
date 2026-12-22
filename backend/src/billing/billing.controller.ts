import { Body, Controller, Post, Req } from '@nestjs/common';
import { UserRole } from '@prisma/client';
import type { Request } from 'express';
import {
  AuthenticatedUser,
  CurrentUser,
} from '../common/decorators/current-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { BillingService, RunBillingResponse } from './billing.service';
import { RunBillingDto } from './dto/run-billing.dto';

type RequestWithId = Request & { id?: string | number | object };

function getRequestId(req: RequestWithId): string {
  return typeof req.id === 'string' && req.id.length > 0 ? req.id : 'unknown';
}

@Controller('billing')
export class BillingController {
  constructor(private readonly billingService: BillingService) {}

  @Post('run')
  @Roles(UserRole.OWNER, UserRole.MANAGER)
  async run(
    @Body() dto: RunBillingDto,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: RequestWithId,
  ): Promise<RunBillingResponse> {
    return this.billingService.runBilling(dto, actor, getRequestId(req));
  }
}
