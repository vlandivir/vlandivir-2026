import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { AuthModule } from '../auth/auth.module';
import { MediaPagesController } from '../media-pages.controller';
import { MediaStorageService } from './media-storage.service';

@Module({
  imports: [AuthModule, ConfigModule],
  controllers: [MediaPagesController],
  providers: [MediaStorageService],
})
export class MediaModule {}
