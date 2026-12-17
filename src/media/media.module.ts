import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { AuthModule } from '../auth/auth.module';
import { MediaPagesController } from '../media-pages.controller';
import { MediaCatalogService } from './media-catalog.service';
import { MediaStorageService } from './media-storage.service';

@Module({
  imports: [AuthModule, ConfigModule],
  controllers: [MediaPagesController],
  providers: [MediaCatalogService, MediaStorageService],
})
export class MediaModule {}
