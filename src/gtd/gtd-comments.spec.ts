import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as request from 'supertest';
import { AuthService } from '../auth/auth.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { StorageService } from '../services/storage.service';
import { GtdApiController } from './gtd-api.controller';
import { GtdAttachmentUploadsService } from './gtd-attachment-uploads.service';
import { GtdAuthGuard } from './gtd-auth.guard';
import { GtdService } from './gtd.service';

const clientId = 'dcb91f11-52d6-4aeb-a1d6-28c6db839411';
const comment = {
  id: 'comment',
  taskId: 'task',
  clientId,
  text: 'Первая мысль\nИ ещё одна',
  createdAt: new Date('2026-12-16T18:00:00Z'),
};

describe('GTD separate comments', () => {
  function fixture() {
    let saved: typeof comment | null = null;
    const task = {
      id: 'task',
      workspaceId: 'owner',
      content: 'Keep task title',
      status: 'CANCELED',
      orderKey: 2n,
      attachments: [{ id: 'file' }],
      comments: [comment],
      events: [],
    };
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([{ id: 'task' }]),
      gtdTaskComment: {
        findUnique: jest.fn().mockImplementation(async () => saved),
        create: jest.fn().mockImplementation(async ({ data }) => {
          saved = { ...comment, ...data };
          return saved;
        }),
      },
      gtdTask: { update: jest.fn().mockResolvedValue(task) },
    };
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(tx)),
      gtdTask: { findFirst: jest.fn().mockResolvedValue(task) },
    };
    const service = new GtdService(
      prisma as unknown as PrismaService,
      {} as StorageService,
    );
    return { service, prisma, tx, task };
  }

  it('stores multiline text without touching attachments, title, queue or status, including archived tasks', async () => {
    const f = fixture();
    const result = await f.service.addComment('owner', 'task', {
      text: '  Первая мысль\nИ ещё одна  ',
      clientId,
    });
    expect(result.text).toBe(comment.text);
    expect(f.tx.gtdTask.update).toHaveBeenCalledWith({
      where: { id: 'task' },
      data: { updatedAt: expect.any(Date) },
    });
    expect(f.tx.$queryRaw.mock.calls[0].slice(1)).toEqual(['task', 'owner']);
    expect(f.tx.gtdTaskComment.create).toHaveBeenCalledWith({
      data: { taskId: 'task', clientId, text: comment.text },
    });
  });

  it('retries a lost successful response without duplicating the note or changing task.updatedAt again', async () => {
    const f = fixture();
    const first = await f.service.addComment('owner', 'task', {
      text: comment.text,
      clientId: clientId.toUpperCase(),
    });
    const second = await f.service.addComment('owner', 'task', {
      text: comment.text,
      clientId,
    });
    expect(second).toEqual(first);
    expect(f.tx.gtdTaskComment.create).toHaveBeenCalledTimes(1);
    expect(f.tx.gtdTask.update).toHaveBeenCalledTimes(1);
  });

  it('rejects reuse of an id with different text', async () => {
    const f = fixture();
    await f.service.addComment('owner', 'task', {
      text: comment.text,
      clientId,
    });
    await expect(
      f.service.addComment('owner', 'task', { text: 'Different', clientId }),
    ).rejects.toMatchObject({ status: 409 });
    expect(f.tx.gtdTaskComment.create).toHaveBeenCalledTimes(1);
  });

  it('checks task ownership before reading an existing comment or writing anything', async () => {
    const f = fixture();
    f.tx.$queryRaw.mockResolvedValue([]);
    await expect(
      f.service.addComment('foreign', 'task', { text: comment.text, clientId }),
    ).rejects.toMatchObject({ status: 404 });
    expect(f.tx.gtdTaskComment.findUnique).not.toHaveBeenCalled();
    expect(f.tx.gtdTaskComment.create).not.toHaveBeenCalled();
    expect(f.tx.gtdTask.update).not.toHaveBeenCalled();
  });

  it.each([
    undefined,
    null,
    '',
    ' \n ',
    12,
    {},
    'x'.repeat(10_001),
    'a\u0000b',
  ])('rejects invalid text %p before opening a transaction', async (text) => {
    const f = fixture();
    await expect(
      f.service.addComment('owner', 'task', { text }),
    ).rejects.toMatchObject({ status: 400 });
    expect(f.prisma.$transaction).not.toHaveBeenCalled();
  });

  it.each(['', 'not-an-id', 1, {}])(
    'rejects invalid clientId %p',
    async (clientId) => {
      await expect(
        fixture().service.addComment('owner', 'task', {
          text: 'Note',
          clientId,
        }),
      ).rejects.toMatchObject({ status: 400 });
    },
  );

  it('includes ordered comments in task details while keeping files separate', async () => {
    const f = fixture();
    const result = await f.service.taskDetails('owner', 'task');
    expect(result.comments).toEqual([comment]);
    expect(result.attachments).toEqual([{ id: 'file' }]);
    expect(f.prisma.gtdTask.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'task', workspaceId: 'owner' },
        include: expect.objectContaining({
          comments: { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] },
          pomodoroSessions: { orderBy: { createdAt: 'asc' } },
        }),
      }),
    );
  });
});

describe('GTD comments HTTP', () => {
  let app: INestApplication;
  const gtd = { addComment: jest.fn() };
  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [GtdApiController],
      providers: [
        { provide: GtdService, useValue: gtd },
        { provide: AuthService, useValue: {} },
        { provide: GtdAttachmentUploadsService, useValue: {} },
      ],
    })
      .overrideGuard(GtdAuthGuard)
      .useValue({
        canActivate(context) {
          const req = context.switchToHttp().getRequest();
          if (req.headers.authorization !== 'Bearer session') return false;
          req.gtdAuth = { workspaceId: 'owner' };
          return true;
        },
      })
      .compile();
    app = module.createNestApplication();
    await app.init();
  });
  afterAll(async () => app.close());
  beforeEach(() => jest.clearAllMocks());
  it('uses the authenticated workspace and prevents caching', async () => {
    gtd.addComment.mockResolvedValue(comment);
    const response = await request(app.getHttpServer())
      .post('/gtd-api/tasks/task/comments')
      .set('Authorization', 'Bearer session')
      .send({ text: comment.text, clientId, workspaceId: 'foreign' })
      .expect(201)
      .expect('Cache-Control', 'no-store');
    expect(response.body.createdAt).toBe(comment.createdAt.toISOString());
    expect(gtd.addComment).toHaveBeenCalledWith(
      'owner',
      'task',
      expect.objectContaining({ text: comment.text, clientId }),
    );
  });
  it('rejects anonymous requests before any mutation', async () => {
    await request(app.getHttpServer())
      .post('/gtd-api/tasks/task/comments')
      .send({ text: 'Note', clientId })
      .expect(403);
    expect(gtd.addComment).not.toHaveBeenCalled();
  });
});
