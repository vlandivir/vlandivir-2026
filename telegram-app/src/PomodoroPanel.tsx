import { Box, Button, Flex, Text } from '@chakra-ui/react';
import { useEffect, useState } from 'react';
import {
  elapsedSeconds,
  formatClock,
  formatSpent,
  POMODORO_SECONDS,
  readRun,
  remainingSeconds,
  startRun,
  writeRun,
  type PomodoroRun,
} from './pomodoro';

type TaskTimers = {
  id: string;
  pomodoroCompletedCount?: number;
  pomodoroIncompleteSeconds?: number;
};

export function PomodoroPanel(props: {
  task: TaskTimers;
  disabled: boolean;
  record: (
    taskId: string,
    body: { clientId: string; outcome: 'completed' | 'stopped'; elapsedSeconds: number },
  ) => Promise<void>;
}) {
  const [run, setRun] = useState<PomodoroRun | null>(() => readRun());
  const [now, setNow] = useState(() => Date.now());
  const active = run?.taskId === props.task.id ? run : null;

  useEffect(() => {
    if (!active) return;
    const timer = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(timer);
  }, [active]);

  const finish = async (current: PomodoroRun) => {
    const elapsed = elapsedSeconds(current.startedAt);
    writeRun(null);
    setRun(null);
    if (elapsed >= POMODORO_SECONDS) {
      await props.record(current.taskId, {
        clientId: current.clientId,
        outcome: 'completed',
        elapsedSeconds: Math.max(elapsed, POMODORO_SECONDS),
      });
      return;
    }
    if (elapsed < 1) return;
    await props.record(current.taskId, {
      clientId: current.clientId,
      outcome: 'stopped',
      elapsedSeconds: elapsed,
    });
  };

  useEffect(() => {
    if (!active) return;
    if (remainingSeconds(active.startedAt, now) === 0) void finish(active);
    // Finish once when the countdown reaches zero.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, now]);

  useEffect(() => {
    const saved = readRun();
    if (saved && saved.taskId !== props.task.id) {
      void finish(saved);
    }
    // Stop a timer that belongs to a task that is no longer current.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.task.id]);

  const done = props.task.pomodoroCompletedCount ?? 0;
  const spent = props.task.pomodoroIncompleteSeconds ?? 0;
  const summary =
    done === 0 && spent === 0
      ? 'Помодоро'
      : spent === 0
        ? `Помодоро · ${done}`
        : `Помодоро · ${done} · ${formatSpent(spent)} не до конца`;

  return (
    <Box mb={5}>
      <Flex align="center" justify="space-between" gap={3} wrap="wrap">
        <Text fontSize="sm" color="shadcn.mutedForeground">
          {summary}
        </Text>
        {active && (
          <Text fontSize="xl" fontWeight="semibold" sx={{ fontVariantNumeric: 'tabular-nums' }}>
            {formatClock(remainingSeconds(active.startedAt, now))}
          </Text>
        )}
      </Flex>
      {active ? (
        <Button
          mt={2}
          size="sm"
          variant="outline"
          isDisabled={props.disabled}
          onClick={() => void finish(active)}
        >
          Остановить
        </Button>
      ) : (
        <Button
          mt={2}
          size="sm"
          isDisabled={props.disabled || Boolean(run)}
          onClick={() => setRun(startRun(props.task.id))}
        >
          Запустить 25 мин
        </Button>
      )}
    </Box>
  );
}

export async function finishStoredPomodoro(
  record: (
    taskId: string,
    body: { clientId: string; outcome: 'completed' | 'stopped'; elapsedSeconds: number },
  ) => Promise<void>,
) {
  const current = readRun();
  if (!current) return;
  const elapsed = elapsedSeconds(current.startedAt);
  writeRun(null);
  if (elapsed >= POMODORO_SECONDS) {
    await record(current.taskId, {
      clientId: current.clientId,
      outcome: 'completed',
      elapsedSeconds: Math.max(elapsed, POMODORO_SECONDS),
    });
    return;
  }
  if (elapsed < 1) return;
  await record(current.taskId, {
    clientId: current.clientId,
    outcome: 'stopped',
    elapsedSeconds: elapsed,
  });
}
