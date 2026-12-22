import { Module } from '@nestjs/common';

import { AdminImagesController } from './admin-images.controller.js';
import { ImageOrphansService } from './image-orphans.service.js';
import { ImageStorageService } from './image-storage.service.js';
import { ImageUploadsController } from './image-uploads.controller.js';

@Module({
  controllers: [AdminImagesController, ImageUploadsController],
  providers: [ImageStorageService, ImageOrphansService],
  exports: [ImageStorageService, ImageOrphansService],
})
export class ImagesModule {}
