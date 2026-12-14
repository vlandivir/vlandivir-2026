import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { GtdTaskEventType, GtdTaskStatus } from '../generated/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import type { StorageService } from '../services/storage.service';
import { GtdService } from './gtd.service';

function fixture() {
  const task = {
    id: 'task',
    workspaceId: 'ws',
    content: 'Read',
    status: GtdTaskStatus.ACTIVE as GtdTaskStatus,
    orderKey: 3n,
    snoozedUntil: new Date('2026-12-13T09:00:00Z') as Date | null,
    updatedAt: new Date(),
    project: null,
    attachments: [],
  };
  const events: Array<{
    id: string;
    type: GtdTaskEventType;
    metadata: Record<string, unknown>;
    createdAt: Date;
  }> = [];
  const tx = {
    $queryRaw: jest.fn().mockResolvedValue([{ id: 'task' }]),
    gtdTask: {
      findUniqueOrThrow: jest.fn(async () => ({ ...task })),
      update: jest.fn(
        async ({ data }: { data: { snoozedUntil: Date | null } }) => {
          Object.assign(task, data, { updatedAt: new Date() });
          return { ...task };
        },
      ),
    },
    gtdTaskEvent: {
      create: jest.fn(
        async ({
          data,
        }: {
          data: { type: GtdTaskEventType; metadata: Record<string, unknown> };
        }) => {
          const event = {
            ...data,
            id: `event-${events.length}`,
            createdAt: new Date(),
          };
          events.push(event);
          return event;
        },
      ),
      findFirst: jest.fn(async () => events.at(-1) ?? null),
    },
  };
  const prisma = {
    $transaction: jest.fn(async (fn: (client: typeof tx) => Promise<unknown>) =>
      fn(tx),
    ),
  };
  const service = new GtdService(
    prisma as unknown as PrismaService,
    {} as StorageService,
  );
  return { task, events, tx, service, prisma };
}
describe('Snooze undo', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-12-14T12:00:00Z'));
  });
  afterEach(() => jest.useRealTimers());
  it('saves immediately, records the previous date and returns a bounded receipt', async () => {
    const f = fixture();
    const result = await f.service.snoozeWithUndo('ws', 'task', 'SNOOZE_HOUR');
    expect(result.task.snoozedUntil).toBe('2026-12-14T13:00:00.000Z');
    expect(result.task.orderKey).toBe('3');
    expect(result.undo.remainingMs).toBe(10_000);
    expect(result.undo.expiresAt).toBe('2026-12-14T12:00:10.000Z');
    expect(f.events[0].metadata.previousUntil).toBe('2026-12-13T09:00:00.000Z');
    expect(f.tx.$queryRaw.mock.calls[0].slice(1)).toEqual(['task', 'ws']);
  });
  it('restores exactly the previous date and keeps queue order', async () => {
    const f = fixture();
    const { undo } = await f.service.snoozeWithUndo(
      'ws',
      'task',
      'SNOOZE_DAYS_7',
    );
    jest.advanceTimersByTime(8_000);
    const result = await f.service.undoSnooze('ws', 'task', undo.eventId);
    expect(result.snoozedUntil).toBe('2026-12-13T09:00:00.000Z');
    expect(result.orderKey).toBe('3');
    expect(f.events[1].metadata).toEqual({
      action: 'SNOOZE_UNDONE',
      undoneEventId: undo.eventId,
    });
  });
  it('restores a null previous date and safely retries a lost response', async () => {
    const f = fixture();
    f.task.snoozedUntil = null;
    const { undo } = await f.service.snoozeWithUndo(
      'ws',
      'task',
      'SNOOZE_TOMORROW',
    );
    await f.service.undoSnooze('ws', 'task', undo.eventId);
    jest.advanceTimersByTime(30_000);
    expect(
      (await f.service.undoSnooze('ws', 'task', undo.eventId)).snoozedUntil,
    ).toBeNull();
    expect(f.events).toHaveLength(2);
  });
  it('rejects an expired receipt without changing the task', async () => {
    const f = fixture();
    const { undo } = await f.service.snoozeWithUndo(
      'ws',
      'task',
      'SNOOZE_HOUR',
    );
    jest.advanceTimersByTime(10_001);
    await expect(
      f.service.undoSnooze('ws', 'task', undo.eventId),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(f.task.snoozedUntil?.toISOString()).toBe('2026-12-14T13:00:00.000Z');
    expect(f.events).toHaveLength(1);
  });
  it('rejects a newer edit even if its event clock sorts before the snooze', async () => {
    const f = fixture();
    const { undo } = await f.service.snoozeWithUndo(
      'ws',
      'task',
      'SNOOZE_HOUR',
    );
    f.task.updatedAt = new Date('2026-12-14T12:00:01Z');
    await expect(
      f.service.undoSnooze('ws', 'task', undo.eventId),
    ).rejects.toBeInstanceOf(ConflictException);
  });
  it('never undoes a different or subsequent snooze', async () => {
    const f = fixture();
    const first = await f.service.snoozeWithUndo('ws', 'task', 'SNOOZE_HOUR');
    const second = await f.service.snoozeWithUndo(
      'ws',
      'task',
      'SNOOZE_DAYS_7',
    );
    await expect(
      f.service.undoSnooze('ws', 'task', first.undo.eventId),
    ).rejects.toBeInstanceOf(ConflictException);
    await f.service.undoSnooze('ws', 'task', second.undo.eventId);
    expect(f.task.snoozedUntil?.toISOString()).toBe('2026-12-14T13:00:00.000Z');
  });
  it('refuses undo after a later event even in the same millisecond', async () => {
    const f = fixture();
    const { undo } = await f.service.snoozeWithUndo(
      'ws',
      'task',
      'SNOOZE_HOUR',
    );
    f.events.push({
      id: 'later',
      type: GtdTaskEventType.ROTATED,
      metadata: {},
      createdAt: new Date(),
    });
    await expect(
      f.service.undoSnooze('ws', 'task', undo.eventId),
    ).rejects.toBeInstanceOf(ConflictException);
  });
  it('does not undo completed tasks', async () => {
    const f = fixture();
    const { undo } = await f.service.snoozeWithUndo(
      'ws',
      'task',
      'SNOOZE_HOUR',
    );
    f.task.status = GtdTaskStatus.COMPLETED;
    await expect(
      f.service.undoSnooze('ws', 'task', undo.eventId),
    ).rejects.toBeInstanceOf(ConflictException);
  });
  it('does not snooze inactive tasks', async () => {
    const f = fixture();
    f.task.status = GtdTaskStatus.CANCELED;
    await expect(
      f.service.snoozeWithUndo('ws', 'task', 'SNOOZE_HOUR'),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(f.events).toHaveLength(0);
  });
  it.each(['snoozeWithUndo', 'undoSnooze'] as const)(
    'scopes the row lock to the authenticated workspace (%s)',
    async (method) => {
      const f = fixture();
      f.tx.$queryRaw.mockResolvedValue([]);
      await expect(
        f.service[method](
          'foreign',
          'task',
          method === 'snoozeWithUndo' ? 'SNOOZE_HOUR' : 'receipt',
        ),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(f.tx.gtdTask.findUniqueOrThrow).not.toHaveBeenCalled();
    },
  );
  it.each(['COMPLETE', 'ROTATE', 'invalid', null])(
    'rejects non-snooze preset %s',
    async (preset) => {
      const f = fixture();
      await expect(
        f.service.snoozeWithUndo('ws', 'task', preset),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(f.prisma.$transaction).not.toHaveBeenCalled();
    },
  );
  it('validates the receipt id', async () => {
    const f = fixture();
    await expect(f.service.undoSnooze('ws', 'task', {})).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });
});
