import {
  BadRequestException,
  Controller,
  Get,
  Header,
  Param,
  Post,
  Req,
  Res,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import { GtdAuthGuard } from './gtd-auth.guard';
import type { GtdRequest } from './gtd-auth.service';
import { GtdImagesService } from './gtd-images.service';
import { GTD_MAX_FILE_BYTES } from './gtd.service';

@UseGuards(GtdAuthGuard)
@Controller('gtd-api')
export class GtdImagesController {
  constructor(private readonly images: GtdImagesService) {}

  @Get('attachments/:id/thumbnail')
  @Header('Cache-Control', 'private, max-age=300')
  @Header('Vary', 'Authorization, Cookie, X-Telegram-Init-Data')
  async thumbnail(
    @Req() req: GtdRequest,
    @Param('id') id: string,
    @Res() res: Response,
  ) {
    const bytes = await this.images.thumbnail(req.gtdAuth.workspaceId, id);
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(bytes);
  }

  @Post('task-suggestions/image')
  @Header('Cache-Control', 'no-store')
  @UseInterceptors(
    FileInterceptor('file', { limits: { fileSize: GTD_MAX_FILE_BYTES } }),
  )
  suggest(
    @Req() req: GtdRequest,
    @UploadedFile() file?: { buffer: Buffer; mimetype: string; size: number },
  ) {
    if (!file) throw new BadRequestException('file is required');
    return this.images.suggest(req.gtdAuth.workspaceId, file);
  }
}
