import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as request from 'supertest';
import { Readable } from 'stream';
import { AuthService } from '../auth/auth.service';
import { GtdApiController } from './gtd-api.controller';
import { GtdAuthGuard } from './gtd-auth.guard';
import { GtdService } from './gtd.service';
import { GtdAttachmentUploadsService } from './gtd-attachment-uploads.service';

describe('GTD upload HTTP routes', () => {
  let app: INestApplication;
  const uploads = { prepare: jest.fn(), complete: jest.fn() };
  const gtd = {
    downloadAttachment: jest.fn(),
    snoozeWithUndo: jest.fn(),
    undoSnooze: jest.fn(),
    restoreTask: jest.fn(),
  };
  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [GtdApiController],
      providers: [
        { provide: GtdAttachmentUploadsService, useValue: uploads },
        { provide: GtdService, useValue: gtd },
        { provide: AuthService, useValue: {} },
      ],
    })
      .overrideGuard(GtdAuthGuard)
      .useValue({
        canActivate(context) {
          const req = context.switchToHttp().getRequest();
          if (req.headers.authorization !== 'Bearer test-session') return false;
          req.gtdAuth = { workspaceId: 'session-workspace' };
          return true;
        },
      })
      .compile();
    app = module.createNestApplication();
    await app.init();
  });
  afterAll(async () => {
    await app.close();
  });
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('restores an archived task only in the authenticated workspace', async () => {
    gtd.restoreTask.mockResolvedValue({ id: 'task', status: 'ACTIVE' });
    await request(app.getHttpServer())
      .post('/gtd-api/tasks/task/restore')
      .set('Authorization', 'Bearer test-session')
      .send({ updatedAt: '2026-12-15T11:35:19.513Z', workspaceId: 'foreign' })
      .expect(201, { id: 'task', status: 'ACTIVE' });
    expect(gtd.restoreTask).toHaveBeenCalledWith(
      'session-workspace',
      'task',
      '2026-12-15T11:35:19.513Z',
    );
  });

  it('rejects unauthenticated restoration before calling the service', async () => {
    await request(app.getHttpServer())
      .post('/gtd-api/tasks/task/restore')
      .send({ updatedAt: '2026-12-15T11:35:19.513Z' })
      .expect(403);
    expect(gtd.restoreTask).not.toHaveBeenCalled();
  });

  it('scopes one-click snooze and undo to the authenticated workspace', async () => {
    gtd.snoozeWithUndo.mockResolvedValue({
      task: { id: 'task' },
      undo: { eventId: 'receipt' },
    });
    await request(app.getHttpServer())
      .post('/gtd-api/tasks/task/snooze')
      .set('Authorization', 'Bearer test-session')
      .send({ preset: 'SNOOZE_HOUR', workspaceId: 'foreign' })
      .expect(201);
    expect(gtd.snoozeWithUndo).toHaveBeenCalledWith(
      'session-workspace',
      'task',
      'SNOOZE_HOUR',
    );
    gtd.undoSnooze.mockResolvedValue({ id: 'task' });
    await request(app.getHttpServer())
      .post('/gtd-api/tasks/task/snooze/undo')
      .set('Authorization', 'Bearer test-session')
      .send({ eventId: 'receipt', workspaceId: 'foreign' })
      .expect(201);
    expect(gtd.undoSnooze).toHaveBeenCalledWith(
      'session-workspace',
      'task',
      'receipt',
    );
  });
  it('rejects unauthenticated snooze and undo before calling the service', async () => {
    await request(app.getHttpServer())
      .post('/gtd-api/tasks/task/snooze')
      .send({ preset: 'SNOOZE_HOUR' })
      .expect(403);
    await request(app.getHttpServer())
      .post('/gtd-api/tasks/task/snooze/undo')
      .send({ eventId: 'receipt' })
      .expect(403);
    expect(gtd.snoozeWithUndo).not.toHaveBeenCalled();
    expect(gtd.undoSnooze).not.toHaveBeenCalled();
  });

  it('routes preparation through the guarded workspace, ignoring supplied workspace ids', async () => {
    uploads.prepare.mockResolvedValue({ uploadId: 'ticket', method: 'PUT' });
    await request(app.getHttpServer())
      .post('/gtd-api/tasks/task/attachment-uploads')
      .set('Authorization', 'Bearer test-session')
      .send({
        name: 'a.mp3',
        mimeType: 'audio/mpeg',
        size: 834,
        workspaceId: 'foreign',
      })
      .expect(201);
    expect(uploads.prepare).toHaveBeenCalledWith(
      'session-workspace',
      'task',
      expect.objectContaining({ name: 'a.mp3' }),
    );
  });
  it('requires authentication for preparation and completion', async () => {
    await request(app.getHttpServer())
      .post('/gtd-api/tasks/task/attachment-uploads')
      .send({})
      .expect(403);
    await request(app.getHttpServer())
      .post('/gtd-api/attachment-uploads/ticket/complete')
      .expect(403);
    expect(uploads.prepare).not.toHaveBeenCalled();
    expect(uploads.complete).not.toHaveBeenCalled();
  });
  it('routes completion through the same authenticated workspace', async () => {
    uploads.complete.mockResolvedValue({ attachment: { id: 'a' } });
    await request(app.getHttpServer())
      .post('/gtd-api/attachment-uploads/ticket/complete')
      .set('Authorization', 'Bearer test-session')
      .expect(201, { attachment: { id: 'a' } });
    expect(uploads.complete).toHaveBeenCalledWith(
      'session-workspace',
      'ticket',
    );
  });
  it('streams audio with private headers and the original filename', async () => {
    gtd.downloadAttachment.mockResolvedValue({
      attachment: { originalName: 'Интервью.mp3', mimeType: 'audio/mpeg' },
      stream: Readable.from([Buffer.from('audio')]),
      size: 5,
    });
    const response = await request(app.getHttpServer())
      .get('/gtd-api/attachments/audio')
      .set('Authorization', 'Bearer test-session')
      .expect(200);
    expect(response.headers['content-length']).toBe('5');
    expect(response.headers['content-type']).toMatch(/^audio\/mpeg/);
    expect(response.headers['cache-control']).toBe('private, max-age=300');
    expect(response.headers['x-content-type-options']).toBe('nosniff');
    expect(response.headers['content-disposition']).toContain(
      encodeURIComponent('Интервью.mp3'),
    );
    expect(response.body).toEqual(Buffer.from('audio'));
  });
});
