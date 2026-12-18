import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { AuthModule } from '../auth/auth.module';
import { MediaPagesController } from '../media-pages.controller';
import { MediaCatalogService } from './media-catalog.service';
import { MediaFavoritesService } from './media-favorites.service';
import { MediaPreviewService } from './media-preview.service';
import { MediaRotationService } from './media-rotation.service';
import { MediaStorageService } from './media-storage.service';

@Module({
  imports: [AuthModule, ConfigModule],
  controllers: [MediaPagesController],
  providers: [
    MediaCatalogService,
    MediaFavoritesService,
    MediaPreviewService,
    MediaRotationService,
    MediaStorageService,
  ],
})
export class MediaModule {}
