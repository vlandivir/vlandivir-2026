import { GtdTaskStatus } from '../generated/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import type { StorageService } from '../services/storage.service';
import { GtdService } from './gtd.service';

describe('GTD archive restore', () => {
  const version = '2026-12-15T11:35:19.513Z';
  function fixture(status: GtdTaskStatus = GtdTaskStatus.CANCELED) {
    const current = {
      id: 'task',
      workspaceId: 'owner',
      content: 'Keep my notes',
      status,
      orderKey: 10n,
      updatedAt: new Date(version),
      createdAt: new Date('2026-01-01T00:00:00Z'),
      canceledAt: new Date(version),
      completedAt: null,
      snoozedUntil: new Date('2026-12-22T09:00:00Z'),
      dueDate: new Date('2026-12-20T00:00:00Z'),
      projectId: 'archived-project',
      project: { id: 'archived-project', archivedAt: new Date(version) },
      attachments: [
        { id: 'notes', originalName: 'notes.md' },
        { id: 'audio', originalName: 'interview.mp3' },
      ],
    };
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([{ id: 'task' }]),
      gtdWorkspace: { update: jest.fn().mockResolvedValue({ nextOrder: 1n }) },
      gtdTask: {
        findUniqueOrThrow: jest.fn().mockResolvedValue(current),
        aggregate: jest.fn().mockResolvedValue({ _min: { orderKey: -5n } }),
        update: jest.fn().mockImplementation(async ({ data }) => ({
          ...current,
          ...data,
          updatedAt: new Date('2026-12-15T12:00:00Z'),
        })),
      },
    };
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(tx)),
    } as unknown as PrismaService;
    return {
      current,
      tx,
      prisma,
      service: new GtdService(prisma, {} as StorageService),
    };
  }

  it.each([GtdTaskStatus.CANCELED, GtdTaskStatus.COMPLETED])(
    'restores %s to the front, retaining project/deadline/files/history',
    async (status) => {
      const f = fixture(status);
      const restored = await f.service.restoreTask('owner', 'task', version);
      expect(restored.status).toBe('ACTIVE');
      expect(restored.orderKey).toBe('-6');
      expect(restored.canceledAt).toBeNull();
      expect(restored.completedAt).toBeNull();
      expect(restored.snoozedUntil).toBeNull();
      expect(restored.attachments).toEqual(f.current.attachments);
      expect(restored.project).toEqual(f.current.project);
      expect(restored.dueDate).toBe('2026-12-20T00:00:00.000Z');
      expect(f.tx.gtdTask.update).toHaveBeenCalledWith({
        where: { id: 'task' },
        data: {
          status: 'ACTIVE',
          canceledAt: null,
          completedAt: null,
          snoozedUntil: null,
          orderKey: -6n,
          events: {
            create: {
              type: 'UPDATED',
              metadata: {
                action: 'RESTORED',
                previousStatus: status,
                previousUpdatedAt: version,
                previousSnoozedUntil: '2026-12-22T09:00:00.000Z',
              },
            },
          },
        },
        include: {
          project: true,
          attachments: { orderBy: { createdAt: 'asc' } },
          comments: { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] },
        },
      });
      expect(() => JSON.stringify(restored)).not.toThrow();
      // Never clear or replace the existing attachment/history relations.
      expect(f.tx.gtdTask.update.mock.calls[0][0].data).not.toHaveProperty(
        'attachments',
      );
      expect(f.tx.$queryRaw.mock.calls[0].slice(1)).toEqual(['owner']);
      expect(f.tx.$queryRaw.mock.calls[1].slice(1)).toEqual(['task', 'owner']);
    },
  );

  it('rejects a foreign/missing task before any write or queue reordering', async () => {
    const f = fixture();
    f.tx.$queryRaw
      .mockResolvedValueOnce([{ id: 'owner' }])
      .mockResolvedValueOnce([]);
    await expect(
      f.service.restoreTask('owner', 'foreign-task', version),
    ).rejects.toMatchObject({ status: 404 });
    expect(f.tx.gtdTask.update).not.toHaveBeenCalled();
    expect(f.tx.gtdWorkspace.update).not.toHaveBeenCalled();
  });

  it('refuses a stale archive version, including a task canceled again after restore', async () => {
    const f = fixture();
    f.current.updatedAt = new Date('2026-12-15T12:00:00Z');
    await expect(
      f.service.restoreTask('owner', 'task', version),
    ).rejects.toMatchObject({ status: 409 });
    expect(f.tx.gtdTask.update).not.toHaveBeenCalled();
  });

  it('is a no-op for an already active task, even if its snooze/queue changed since restore', async () => {
    const f = fixture(GtdTaskStatus.ACTIVE);
    const restored = await f.service.restoreTask('owner', 'task', version);
    expect(restored.orderKey).toBe('10');
    expect(restored.snoozedUntil).toBe('2026-12-22T09:00:00.000Z');
    expect(f.tx.gtdTask.update).not.toHaveBeenCalled();
    expect(f.tx.gtdTask.aggregate).not.toHaveBeenCalled();
  });

  it('handles an empty queue without using an invalid order key', async () => {
    const f = fixture();
    f.tx.gtdTask.aggregate.mockResolvedValue({ _min: { orderKey: null } });
    const restored = await f.service.restoreTask('owner', 'task', version);
    expect(restored.orderKey).toBe('1');
  });

  it.each([undefined, null, '', 'invalid', 123])(
    'rejects invalid version %p',
    async (version) => {
      const f = fixture();
      await expect(
        f.service.restoreTask('owner', 'task', version),
      ).rejects.toMatchObject({ status: 400 });
      expect(f.prisma.$transaction).not.toHaveBeenCalled();
    },
  );
});
