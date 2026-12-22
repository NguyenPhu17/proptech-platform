import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { NotificationsProcessor } from './notifications.processor';
import { NotificationsScheduler } from './notifications.scheduler';
import {
  NOTIFICATIONS_QUEUE_NAME,
  NotificationsService,
} from './notifications.service';
import { TelegramProvider } from './providers/telegram.provider';

@Module({
  imports: [BullModule.registerQueue({ name: NOTIFICATIONS_QUEUE_NAME })],
  providers: [
    NotificationsService,
    NotificationsProcessor,
    NotificationsScheduler,
    TelegramProvider,
  ],
  exports: [NotificationsService],
})
export class NotificationsModule {}
