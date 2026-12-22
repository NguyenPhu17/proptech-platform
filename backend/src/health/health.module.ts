import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { BILLING_QUEUE_NAME } from '../billing/billing.service';
import { HealthController } from './health.controller';

@Module({
  imports: [BullModule.registerQueue({ name: BILLING_QUEUE_NAME })],
  controllers: [HealthController],
})
export class HealthModule {}
