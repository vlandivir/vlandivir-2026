import { Controller, Get, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import { readFile } from 'fs/promises';
import * as path from 'path';
import { MediaOwnerGuard } from './auth/media-owner.guard';

@UseGuards(MediaOwnerGuard)
@Controller('media')
export class MediaPagesController {
  @Get()
  async page(@Res() res: Response) {
    const html = await readFile(
      path.join(process.cwd(), 'web', 'media', 'index.html'),
      'utf8',
    );
    res.type('html').send(html);
  }
}
