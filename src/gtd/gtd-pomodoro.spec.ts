import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import type { PrismaService } from '../prisma/prisma.service';
import type { StorageService } from '../services/storage.service';
import { GTD_POMODORO_SECONDS, parsePomodoroRecord } from './gtd-pomodoro';
import { GtdService } from './gtd.service';

const clientId = 'dcb91f11-52d6-4aeb-a1d6-28c6db839411';

describe('GTD pomodoro records', () => {
  it('accepts a finished timer and a stopped timer', () => {
    expect(
      parsePomodoroRecord({
        clientId,
        outcome: 'completed',
        elapsedSeconds: GTD_POMODORO_SECONDS,
      }),
    ).toEqual({
      clientId,
      outcome: 'completed',
      elapsedSeconds: GTD_POMODORO_SECONDS,
    });
    expect(
      parsePomodoroRecord({
        clientId: clientId.toUpperCase(),
        outcome: 'stopped',
        elapsedSeconds: 90,
      }).clientId,
    ).toBe(clientId);
  });

  it('rejects a short completion and a full-length stop', () => {
    expect(() =>
      parsePomodoroRecord({
        clientId,
        outcome: 'completed',
        elapsedSeconds: 10,
      }),
    ).toThrow(BadRequestException);
    expect(() =>
      parsePomodoroRecord({
        clientId,
        outcome: 'stopped',
        elapsedSeconds: GTD_POMODORO_SECONDS,
      }),
    ).toThrow(BadRequestException);
  });

  function fixture(status = 'ACTIVE') {
    const sessions: Array<{
      clientId: string;
      outcome: 'COMPLETED' | 'STOPPED';
      elapsedSeconds: number;
    }> = [];
    const task = {
      id: 'task',
      workspaceId: 'owner',
      status,
      orderKey: 2n,
      pomodoroCompletedCount: 0,
      pomodoroIncompleteSeconds: 0,
      attachments: [],
      comments: [],
    };
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([{ id: 'task' }]),
      gtdPomodoroSession: {
        findUnique: jest.fn().mockImplementation(async ({ where }) => {
          return (
            sessions.find(
              (session) => session.clientId === where.taskId_clientId.clientId,
            ) ?? null
          );
        }),
        create: jest.fn().mockImplementation(async ({ data }) => {
          sessions.push(data);
          return data;
        }),
      },
      gtdTask: {
        findUniqueOrThrow: jest.fn().mockImplementation(async () => task),
        update: jest.fn().mockImplementation(async ({ data }) => {
          if (data.pomodoroCompletedCount?.increment) {
            task.pomodoroCompletedCount +=
              data.pomodoroCompletedCount.increment;
          }
          if (data.pomodoroIncompleteSeconds?.increment) {
            task.pomodoroIncompleteSeconds +=
              data.pomodoroIncompleteSeconds.increment;
          }
          return task;
        }),
      },
    };
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(tx)),
    };
    const service = new GtdService(
      prisma as unknown as PrismaService,
      {} as StorageService,
    );
    return { service, tx, task, sessions };
  }

  it('counts a completed timer and adds stopped seconds', async () => {
    const f = fixture();
    await f.service.recordPomodoro('owner', 'task', {
      clientId,
      outcome: 'completed',
      elapsedSeconds: GTD_POMODORO_SECONDS,
    });
    const stopped = await f.service.recordPomodoro('owner', 'task', {
      clientId: 'aaaaaaaa-52d6-4aeb-a1d6-28c6db839411',
      outcome: 'stopped',
      elapsedSeconds: 75,
    });
    expect(stopped.pomodoroCompletedCount).toBe(1);
    expect(stopped.pomodoroIncompleteSeconds).toBe(75);
  });

  it('retries the same clientId without counting twice', async () => {
    const f = fixture();
    const body = {
      clientId,
      outcome: 'stopped' as const,
      elapsedSeconds: 40,
    };
    await f.service.recordPomodoro('owner', 'task', body);
    const again = await f.service.recordPomodoro('owner', 'task', body);
    expect(again.pomodoroIncompleteSeconds).toBe(40);
    expect(f.tx.gtdPomodoroSession.create).toHaveBeenCalledTimes(1);
  });

  it('rejects a reused clientId with a different result', async () => {
    const f = fixture();
    await f.service.recordPomodoro('owner', 'task', {
      clientId,
      outcome: 'stopped',
      elapsedSeconds: 40,
    });
    await expect(
      f.service.recordPomodoro('owner', 'task', {
        clientId,
        outcome: 'stopped',
        elapsedSeconds: 41,
      }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('hides another workspace and refuses a closed task', async () => {
    const missing = fixture();
    missing.tx.$queryRaw.mockResolvedValue([]);
    await expect(
      missing.service.recordPomodoro('other', 'task', {
        clientId,
        outcome: 'stopped',
        elapsedSeconds: 12,
      }),
    ).rejects.toBeInstanceOf(NotFoundException);

    const closed = fixture('COMPLETED');
    await expect(
      closed.service.recordPomodoro('owner', 'task', {
        clientId,
        outcome: 'stopped',
        elapsedSeconds: 12,
      }),
    ).rejects.toBeInstanceOf(ConflictException);
  });
});
