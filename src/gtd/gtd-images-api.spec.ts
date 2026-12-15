import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as request from 'supertest';
import { GtdAuthGuard } from './gtd-auth.guard';
import { GtdImagesController } from './gtd-images.controller';
import { GtdImagesService } from './gtd-images.service';

describe('GTD image HTTP endpoints', () => {
  let app: INestApplication;
  const images = { thumbnail: jest.fn(), suggest: jest.fn() };
  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [GtdImagesController],
      providers: [{ provide: GtdImagesService, useValue: images }],
    })
      .overrideGuard(GtdAuthGuard)
      .useValue({
        canActivate(context) {
          const req = context.switchToHttp().getRequest();
          if (req.headers.authorization !== 'Bearer session') return false;
          req.gtdAuth = { workspaceId: 'own' };
          return true;
        },
      })
      .compile();
    app = module.createNestApplication();
    await app.init();
  });
  afterAll(async () => app.close());
  beforeEach(() => jest.clearAllMocks());
  it('authenticates thumbnail reads and keeps responses private and credential-specific', async () => {
    images.thumbnail.mockResolvedValue(Buffer.from('png'));
    const response = await request(app.getHttpServer())
      .get('/gtd-api/attachments/image/thumbnail')
      .set('Authorization', 'Bearer session')
      .expect(200);
    expect(images.thumbnail).toHaveBeenCalledWith('own', 'image');
    expect(response.headers['content-type']).toContain('image/png');
    expect(response.headers['cache-control']).toBe('private, max-age=300');
    expect(response.headers.vary).toContain('Authorization');
    expect(response.headers['x-content-type-options']).toBe('nosniff');
  });
  it('accepts an image as a draft request, ignoring a supplied workspace', async () => {
    images.suggest.mockResolvedValue({
      content: 'Do this',
      context: 'Details',
    });
    await request(app.getHttpServer())
      .post('/gtd-api/task-suggestions/image')
      .set('Authorization', 'Bearer session')
      .field('workspaceId', 'foreign')
      .attach('file', Buffer.from('image'), {
        filename: 'image.png',
        contentType: 'image/png',
      })
      .expect('Cache-Control', 'no-store')
      .expect(201, { content: 'Do this', context: 'Details' });
    expect(images.suggest).toHaveBeenCalledWith(
      'own',
      expect.objectContaining({ mimetype: 'image/png', size: 5 }),
    );
  });
  it('requires an image file', async () => {
    await request(app.getHttpServer())
      .post('/gtd-api/task-suggestions/image')
      .set('Authorization', 'Bearer session')
      .send({})
      .expect(400);
    expect(images.suggest).not.toHaveBeenCalled();
  });
  it('rejects anonymous requests before any file or model work', async () => {
    await request(app.getHttpServer())
      .get('/gtd-api/attachments/image/thumbnail')
      .expect(403);
    await request(app.getHttpServer())
      .post('/gtd-api/task-suggestions/image')
      .attach('file', Buffer.from('image'), 'image.png')
      .expect(403);
    expect(images.thumbnail).not.toHaveBeenCalled();
    expect(images.suggest).not.toHaveBeenCalled();
  });
});
