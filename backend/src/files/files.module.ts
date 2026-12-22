import { Module } from '@nestjs/common';
import { FilesController } from './files.controller';
import { FilesService } from './files.service';
import { MinioService } from './minio.service';

@Module({
  controllers: [FilesController],
  providers: [MinioService, FilesService],
  exports: [MinioService, FilesService],
})
export class FilesModule {}
