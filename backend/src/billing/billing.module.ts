import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { NotificationsModule } from '../notifications/notifications.module';
import { BillingController } from './billing.controller';
import { BillingProcessor } from './billing.processor';
import { BillingScheduler } from './billing.scheduler';
import { BILLING_QUEUE_NAME, BillingService } from './billing.service';

@Module({
  imports: [
    BullModule.registerQueue({ name: BILLING_QUEUE_NAME }),
    NotificationsModule,
  ],
  controllers: [BillingController],
  providers: [BillingService, BillingProcessor, BillingScheduler],
  exports: [BillingService],
})
export class BillingModule {}
