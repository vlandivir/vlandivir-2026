import { BadRequestException } from '@nestjs/common';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { GtdTaskStatus } from '../generated/prisma-client';
import type { GtdAttachmentUploadsService } from '../gtd/gtd-attachment-uploads.service';
import type { GtdService } from '../gtd/gtd.service';
import type { PrismaService } from '../prisma/prisma.service';
import { McpToolsService } from './mcp-tools.service';

describe('McpToolsService GTD tools', () => {
  const connect = async (
    gtd: Partial<GtdService>,
    uploads: Partial<GtdAttachmentUploadsService> = {},
    workspace: string | null = 'ws',
  ) => {
    const prisma = {
      gtdIdentity: {
        findFirst: jest
          .fn()
          .mockResolvedValue({ id: 'identity-1', workspaceId: 'ws' }),
      },
    } as unknown as PrismaService;
    const service = new McpToolsService(
      prisma,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      gtd as GtdService,
      uploads as GtdAttachmentUploadsService,
    );
    const server = service.createServer(
      { authorized: false, gtdWorkspaceId: workspace, chatId: null },
      'https://example.test',
    );
    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'test', version: '1.0.0' });
    await Promise.all([
      server.connect(serverTransport),
      client.connect(clientTransport),
    ]);
    return client;
  };

  it('exposes gtd_complete and mentions it in the instructions', async () => {
    const client = await connect({});

    const { tools } = await client.listTools();

    expect(tools.map((tool) => tool.name)).toContain('gtd_complete');
    expect(client.getInstructions()).toContain('gtd_complete');
    await client.close();
  });

  it('completes the task through GtdService.act', async () => {
    const act = jest.fn().mockResolvedValue({
      id: 'task-1',
      content: 'Ship gtd_complete',
      status: GtdTaskStatus.COMPLETED,
      completedAt: '2026-10-28T10:00:00.000Z',
      orderKey: '42',
    });
    const client = await connect({ act } as Partial<GtdService>);

    const result = await client.callTool({
      name: 'gtd_complete',
      arguments: { taskId: 'task-1' },
    });

    expect(act).toHaveBeenCalledWith('ws', 'task-1', 'COMPLETE');
    expect(result.isError).toBeFalsy();
    const [content] = result.content as { type: 'text'; text: string }[];
    expect(JSON.parse(content.text)).toEqual({
      id: 'task-1',
      content: 'Ship gtd_complete',
      status: GtdTaskStatus.COMPLETED,
      completedAt: '2026-10-28T10:00:00.000Z',
    });
    await client.close();
  });

  it('returns a tool error for a task that is already closed', async () => {
    const act = jest
      .fn()
      .mockRejectedValue(new BadRequestException('Task is not active'));
    const client = await connect({ act } as Partial<GtdService>);

    const result = await client.callTool({
      name: 'gtd_complete',
      arguments: { taskId: 'task-1' },
    });

    expect(result.isError).toBe(true);
    expect(result.content).toEqual([
      { type: 'text', text: 'Task is not active' },
    ]);
    await client.close();
  });

  it('snoozes and cancels through GtdService.act', async () => {
    const act = jest.fn().mockResolvedValue({
      id: 'task-1',
      content: 'Ship gtd_act',
      status: GtdTaskStatus.ACTIVE,
      snoozedUntil: '2026-11-17T09:00:00.000Z',
      canceledAt: null,
      orderKey: '42',
    });
    const client = await connect({ act } as Partial<GtdService>);

    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name)).toContain('gtd_act');
    expect(client.getInstructions()).toContain('gtd_act');

    const result = await client.callTool({
      name: 'gtd_act',
      arguments: { taskId: 'task-1', action: 'SNOOZE_TOMORROW' },
    });

    expect(act).toHaveBeenCalledWith('ws', 'task-1', 'SNOOZE_TOMORROW');
    const [content] = result.content as { type: 'text'; text: string }[];
    expect(JSON.parse(content.text)).toEqual({
      id: 'task-1',
      content: 'Ship gtd_act',
      status: GtdTaskStatus.ACTIVE,
      snoozedUntil: '2026-11-17T09:00:00.000Z',
      canceledAt: null,
    });
    await client.close();
  });

  it('rejects COMPLETE in gtd_act', async () => {
    const act = jest.fn();
    const client = await connect({ act } as Partial<GtdService>);

    const result = await client.callTool({
      name: 'gtd_act',
      arguments: { taskId: 'task-1', action: 'COMPLETE' },
    });

    expect(result.isError).toBe(true);
    expect(act).not.toHaveBeenCalled();
    await client.close();
  });
  it('prepares and completes MP3 uploads through the authenticated workspace', async () => {
    const uploadId = '437c54ed-5a08-4b36-93ae-44268e922f6e';
    const prepare = jest.fn().mockResolvedValue({
      uploadId,
      uploadUrl: 'https://storage.invalid/signed',
      method: 'PUT',
      headers: { 'Content-Type': 'audio/mpeg' },
    });
    const complete = jest
      .fn()
      .mockResolvedValue({ attachment: { id: uploadId, taskId: 'task-1' } });
    const client = await connect({}, { prepare, complete });
    const prepared = await client.callTool({
      name: 'gtd_prepare_attachment_upload',
      arguments: { taskId: 'task-1', name: 'interview.mp3', size: 104857600 },
    });
    expect(prepared.isError).toBeFalsy();
    expect(prepare).toHaveBeenCalledWith('ws', 'task-1', {
      name: 'interview.mp3',
      mimeType: 'audio/mpeg',
      size: 104857600,
    });
    const finished = await client.callTool({
      name: 'gtd_complete_attachment_upload',
      arguments: { uploadId },
    });
    expect(finished.isError).toBeFalsy();
    expect(complete).toHaveBeenCalledWith('ws', uploadId);
    expect(client.getInstructions()).toContain('HTTP PUT');
    await client.close();
  });

  it('rejects oversized audio before calling the upload service', async () => {
    const prepare = jest.fn();
    const client = await connect({}, { prepare });
    const result = await client.callTool({
      name: 'gtd_prepare_attachment_upload',
      arguments: { taskId: 'task-1', name: 'large.mp3', size: 104857601 },
    });
    expect(result.isError).toBe(true);
    expect(prepare).not.toHaveBeenCalled();
    await client.close();
  });

  it('does not expose upload tools without a workspace key', async () => {
    const client = await connect({}, {}, null);
    const { tools } = await client.listTools();
    expect(tools.some((tool) => tool.name.startsWith('gtd_'))).toBe(false);
    await client.close();
  });
});
