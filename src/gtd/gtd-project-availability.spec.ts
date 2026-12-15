import { GtdIdentityProvider, GtdTaskStatus } from '../generated/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import type { StorageService } from '../services/storage.service';
import type { GtdAuthContext } from './gtd-auth.service';
import { GtdService } from './gtd.service';

describe('GTD project shortcuts', () => {
  const now = new Date('2026-12-15T10:00:00Z');
  beforeEach(() => {
    jest.useFakeTimers().setSystemTime(now);
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it.each(['all', 'inbox', 'today', 'project'] as const)(
    'counts available projects independently of the %s scope, keeping the full catalog',
    async (kind) => {
      const projects = [
        {
          id: 'available',
          name: 'Available',
          archivedAt: null,
          _count: { tasks: 2 },
        },
        {
          id: 'snoozed',
          name: 'Snoozed',
          archivedAt: null,
          _count: { tasks: 0 },
        },
        { id: 'empty', name: 'Empty', archivedAt: null, _count: { tasks: 0 } },
        {
          id: 'archived',
          name: 'Archived',
          archivedAt: now,
          _count: { tasks: 1 },
        },
      ];
      const findProjects = jest.fn().mockResolvedValue(projects);
      const findTask = jest
        .fn()
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({
          snoozedUntil: new Date('2026-12-15T11:00:00Z'),
        });
      const prisma = {
        gtdWorkspace: {
          findUniqueOrThrow: jest
            .fn()
            .mockResolvedValue({
              identities: [{ provider: GtdIdentityProvider.GOOGLE }],
            }),
        },
        gtdProject: {
          findMany: findProjects,
          findFirst: jest.fn().mockResolvedValue(projects[0]),
        },
        gtdTask: { findFirst: findTask, count: jest.fn().mockResolvedValue(0) },
      } as unknown as PrismaService;
      const service = new GtdService(prisma, {} as StorageService);
      const auth = {
        workspaceId: 'owner',
        identity: {
          provider: GtdIdentityProvider.GOOGLE,
          displayName: 'Owner',
        },
      } as GtdAuthContext;
      const result = await service.bootstrap(auth, {
        kind,
        projectId: 'available',
      });

      expect(findProjects).toHaveBeenCalledWith({
        where: { workspaceId: 'owner' },
        orderBy: [{ archivedAt: 'asc' }, { name: 'asc' }],
        include: {
          _count: {
            select: {
              tasks: {
                where: {
                  workspaceId: 'owner',
                  status: GtdTaskStatus.ACTIVE,
                  OR: [{ snoozedUntil: null }, { snoozedUntil: { lte: now } }],
                },
              },
            },
          },
        },
      });
      expect(
        result.projects.map((p) => [p.id, p.availableCount, p.archived]),
      ).toEqual([
        ['available', 2, false],
        ['snoozed', 0, false],
        ['empty', 0, false],
        ['archived', 1, true],
      ]);
      expect(result.projects[0]).not.toHaveProperty('_count');
      // Wake hidden project shortcuts even while a different scope is selected.
      expect(findTask).toHaveBeenLastCalledWith({
        where: {
          workspaceId: 'owner',
          status: GtdTaskStatus.ACTIVE,
          snoozedUntil: { gt: now },
        },
        orderBy: { snoozedUntil: 'asc' },
        select: { snoozedUntil: true },
      });
      expect(result.nextWakeAt).toBe('2026-12-15T11:00:00.000Z');
    },
  );
});
