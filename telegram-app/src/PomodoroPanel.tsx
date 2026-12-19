import { Box, Flex, IconButton, Text } from '@chakra-ui/react';
import { useEffect, useState } from 'react';
import {
  PlayIcon,
  PomodoroSessionTomato,
  PomodoroTomatoes,
  StopIcon,
} from './PomodoroTomatoes';
import {
  elapsedSeconds,
  formatClock,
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
  const liveElapsed = active ? elapsedSeconds(active.startedAt, now) : 0;
  const clock = active
    ? formatClock(remainingSeconds(active.startedAt, now))
    : formatClock(POMODORO_SECONDS);

  return (
    <Box mb={5}>
      <Flex align="center" gap={2} minH="32px">
        <PomodoroSessionTomato liveElapsed={liveElapsed} />
        <Text
          fontSize="md"
          fontWeight="semibold"
          sx={{ fontVariantNumeric: 'tabular-nums' }}
          aria-label={active ? `Осталось ${clock}` : 'Помодоро 25 минут'}
        >
          {clock}
        </Text>
        {active ? (
          <IconButton
            aria-label="Остановить помодоро"
            icon={<StopIcon />}
            size="xs"
            h="32px"
            minW="32px"
            variant="outline"
            isDisabled={props.disabled}
            onClick={() => void finish(active)}
          />
        ) : (
          <IconButton
            aria-label="Запустить помодоро на 25 мин"
            icon={<PlayIcon />}
            size="xs"
            h="32px"
            minW="32px"
            isDisabled={props.disabled || Boolean(run)}
            onClick={() => setRun(startRun(props.task.id))}
          />
        )}
      </Flex>
      {(done > 0 || spent > 0) && (
        <Box mt={2}>
          <PomodoroTomatoes done={done} incompleteSeconds={spent} />
        </Box>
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
