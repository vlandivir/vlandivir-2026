import { Module, forwardRef } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { PrismaModule } from '../prisma/prisma.module';
import { ServicesModule } from '../services/services.module';
import { EmailToGtdService } from './email-to-gtd.service';
import { GtdAttachmentUploadsService } from './gtd-attachment-uploads.service';
import { GtdApiController } from './gtd-api.controller';
import { GtdAuthGuard } from './gtd-auth.guard';
import { GtdAuthService } from './gtd-auth.service';
import { GtdPagesController } from './gtd-pages.controller';
import { GtdSearchService } from './gtd-search.service';
import { GtdService } from './gtd.service';
import { GtdImagesController } from './gtd-images.controller';
import { GtdImagesService } from './gtd-images.service';

@Module({
  imports: [AuthModule, PrismaModule, forwardRef(() => ServicesModule)],
  controllers: [GtdApiController, GtdPagesController, GtdImagesController],
  providers: [
    GtdAuthService,
    GtdAuthGuard,
    GtdService,
    GtdImagesService,
    GtdAttachmentUploadsService,
    GtdSearchService,
    EmailToGtdService,
  ],
  exports: [
    GtdAuthService,
    GtdService,
    GtdAttachmentUploadsService,
    GtdSearchService,
    EmailToGtdService,
  ],
})
export class GtdModule {}
