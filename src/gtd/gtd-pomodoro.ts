import { BadRequestException } from '@nestjs/common';

export const GTD_POMODORO_SECONDS = 25 * 60;

export type GtdPomodoroOutcome = 'completed' | 'stopped';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function parsePomodoroClientId(value: unknown): string {
  if (typeof value !== 'string' || !UUID.test(value)) {
    throw new BadRequestException('clientId must be a UUID');
  }
  return value.toLowerCase();
}

export function parsePomodoroRecord(body: {
  clientId?: unknown;
  outcome?: unknown;
  elapsedSeconds?: unknown;
}): {
  clientId: string;
  outcome: GtdPomodoroOutcome;
  elapsedSeconds: number;
} {
  const clientId = parsePomodoroClientId(body.clientId);
  if (body.outcome !== 'completed' && body.outcome !== 'stopped') {
    throw new BadRequestException('outcome must be completed or stopped');
  }
  if (
    typeof body.elapsedSeconds !== 'number' ||
    !Number.isInteger(body.elapsedSeconds)
  ) {
    throw new BadRequestException('elapsedSeconds must be an integer');
  }
  if (body.outcome === 'completed') {
    if (body.elapsedSeconds < GTD_POMODORO_SECONDS) {
      throw new BadRequestException(
        `completed pomodoro must last at least ${GTD_POMODORO_SECONDS} seconds`,
      );
    }
  } else if (
    body.elapsedSeconds < 1 ||
    body.elapsedSeconds >= GTD_POMODORO_SECONDS
  ) {
    throw new BadRequestException(
      `stopped pomodoro must last 1-${GTD_POMODORO_SECONDS - 1} seconds`,
    );
  }
  return {
    clientId,
    outcome: body.outcome,
    elapsedSeconds: body.elapsedSeconds,
  };
}
