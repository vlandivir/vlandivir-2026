import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { AuthModule } from '../auth/auth.module';
import { ServicesModule } from '../services/services.module';
import { TelegramBotModule } from '../telegram-bot/telegram-bot.module';
import { MediaPagesController } from '../media-pages.controller';
import { MediaCatalogService } from './media-catalog.service';
import { MediaFavoritesService } from './media-favorites.service';
import { MediaMusicService } from './media-music.service';
import { MediaNoteService } from './media-note.service';
import { MediaPreviewService } from './media-preview.service';
import { MediaRotationService } from './media-rotation.service';
import { MediaTrashService } from './media-trash.service';
import { MediaSlideshowService } from './media-slideshow.service';
import { MediaStorageService } from './media-storage.service';

@Module({
  imports: [AuthModule, ConfigModule, ServicesModule, TelegramBotModule],
  controllers: [MediaPagesController],
  providers: [
    MediaCatalogService,
    MediaFavoritesService,
    MediaMusicService,
    MediaNoteService,
    MediaPreviewService,
    MediaRotationService,
    MediaSlideshowService,
    MediaTrashService,
    MediaStorageService,
  ],
})
export class MediaModule {}
