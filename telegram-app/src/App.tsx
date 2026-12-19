import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  Accordion,
  AccordionButton,
  AccordionIcon,
  AccordionItem,
  AccordionPanel,
  Alert,
  AlertIcon,
  Badge,
  Box,
  Button,
  Divider,
  Flex,
  FormControl,
  FormLabel,
  Heading,
  IconButton,
  Input,
  Modal,
  ModalBody,
  ModalCloseButton,
  ModalContent,
  ModalFooter,
  ModalHeader,
  ModalOverlay,
  Select,
  Spinner,
  Stack,
  Text,
  Textarea,
  useColorMode,
  useDisclosure,
  useToast,
} from '@chakra-ui/react';
import { AttachmentAPIError, validateAttachment } from './attachment-upload';
import { useAttachmentUpload } from './useAttachmentUpload';
import { AttachmentUploadStatus } from './AttachmentUploadStatus';
import { applyAppTheme, subscribeToThemeChanges } from './theme';
import { SnoozeDialog, SnoozeUndoNotice } from './SnoozeDialog';
import type { SnoozePreset } from './snooze';
import { AttachmentsList } from './AttachmentsList';
import { finishStoredPomodoro, PomodoroPanel } from './PomodoroPanel';
import { PomodoroSessionTomato, PomodoroTomatoes } from './PomodoroTomatoes';
import {
  formatClock,
  readRun,
  remainingSeconds,
  type PomodoroRun,
} from './pomodoro';
import { ImageTaskSuggestion } from './ImageTaskSuggestion';
import type { Attachment } from './attachment-details';
import {
  TaskComments,
  type TaskComment,
  type CommentDraftMap,
  type CommentDraftStore,
} from './TaskComments';

type Provider = 'GOOGLE' | 'TELEGRAM';
type Project = {
  id: string;
  name: string;
  archivedAt: string | null;
  archived: boolean;
  availableCount: number;
};
type Task = {
  id: string;
  content: string;
  status: 'ACTIVE' | 'COMPLETED' | 'CANCELED';
  projectId: string | null;
  project: Project | null;
  dueDate: string | null;
  snoozedUntil: string | null;
  createdAt: string;
  updatedAt: string;
  attachments: Attachment[];
  comments?: TaskComment[];
  pomodoroCompletedCount?: number;
  pomodoroIncompleteSeconds?: number;
};
type Bootstrap = {
  identity: {
    provider: Provider;
    displayName: string | null;
    linked: boolean;
    providers: Provider[];
  };
  projects: Project[];
  currentTask: Task | null;
  counts: { available: number; active: number };
  nextWakeAt: string | null;
};
type TaskEvent = {
  id: string;
  type: string;
  metadata: Record<string, unknown>;
  createdAt: string;
};
type TaskDetails = Task & {
  events: TaskEvent[];
  stats: { snoozed: number; rotated: number };
};

const initData = window.Telegram?.WebApp?.initData || '';

async function api<T>(path: string, options: RequestInit = {}): Promise<T> {
  const headers = new Headers(options.headers);
  if (initData) headers.set('x-telegram-init-data', initData);
  if (options.body && !(options.body instanceof FormData)) {
    headers.set('content-type', 'application/json');
  }
  const response = await fetch(`/gtd-api${path}`, {
    ...options,
    headers,
    credentials: 'same-origin',
  });
  if (!response.ok) {
    const data = (await response.json().catch(() => null)) as {
      message?: string;
    } | null;
    throw new AttachmentAPIError(
      response.status,
      data?.message || `Ошибка ${response.status}`,
    );
  }
  return response.json() as Promise<T>;
}

function formatDate(value: string) {
  return (
    new Intl.DateTimeFormat('ru-RU', {
      dateStyle: 'medium',
      timeStyle: 'short',
      timeZone: 'UTC',
    }).format(new Date(value)) + ' UTC'
  );
}

function dueDateInputValue(value: string | null | undefined) {
  if (!value) return '';
  return value.slice(0, 10);
}

function formatDueDate(value: string) {
  return new Intl.DateTimeFormat('ru-RU', {
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  }).format(new Date(value));
}

function isDueOverdue(value: string, now = new Date()) {
  const endOfToday = Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate() + 1,
  );
  return new Date(value).getTime() < endOfToday - 86_400_000;
}

function isDueToday(value: string, now = new Date()) {
  const start = Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate(),
  );
  const end = start + 86_400_000;
  const time = new Date(value).getTime();
  return time >= start && time < end;
}

const ATTACH_ACCEPT =
  'image/*,video/*,.mp3,audio/mpeg,.pdf,.txt,.md,.doc,.docx,.xls,.xlsx,.ppt,.pptx';

function Icon({
  children,
  size = 18,
}: {
  children: React.ReactNode;
  size?: number;
}) {
  return (
    <Box
      as="span"
      display="inline-flex"
      alignItems="center"
      justifyContent="center"
      w={`${size}px`}
      h={`${size}px`}
      flexShrink={0}
      lineHeight={0}
      aria-hidden
    >
      <svg
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        {children}
      </svg>
    </Box>
  );
}

const IconCheck = () => (
  <Icon>
    <path d="M20 6 9 17l-5-5" />
  </Icon>
);
const IconComplete = () => (
  <Icon size={26}>
    <circle cx="12" cy="12" r="10" fill="currentColor" stroke="none" />
    <path d="m7.5 12 3 3 6-7" stroke="var(--app-success-foreground)" />
  </Icon>
);
const IconSnooze = () => (
  <Icon size={26}>
    <g transform="translate(0 5) scale(.75)">
      <path d="M20.9 13A9 9 0 0 1 11 3.1a9 9 0 1 0 9.9 9.9Z" />
    </g>
    <path d="M14 7h4l-4 4h4M18 1h4l-4 4h4" strokeWidth="1.5" />
  </Icon>
);
const IconRotate = () => (
  <Icon size={26}>
    <path d="m16 3 4 4-4 4M20 7H7a4 4 0 0 0-4 4v2M8 21l-4-4 4-4M4 17h13a4 4 0 0 0 4-4v-2" />
  </Icon>
);
const IconCancel = () => (
  <Icon size={26}>
    <circle cx="12" cy="12" r="10" />
    <path d="m8.5 8.5 7 7m0-7-7 7" />
  </Icon>
);
const IconX = () => (
  <Icon>
    <path d="M18 6 6 18" />
    <path d="m6 6 12 12" />
  </Icon>
);
const IconFolder = () => (
  <Icon>
    <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z" />
  </Icon>
);
const IconPlus = () => (
  <Icon>
    <path d="M12 5v14" />
    <path d="M5 12h14" />
  </Icon>
);
const IconArchive = () => (
  <Icon>
    <path d="M3 7h18v4H3z" />
    <path d="M5 11v8h14v-8" />
    <path d="M10 15h4" />
  </Icon>
);
const IconSettings = () => (
  <Icon>
    <path d="m9 3-.5 3-2 1-2.5-1-2 3 2.5 2v2L2 15l2 3 2.5-1 2 1 .5 3h4l.5-3 2-1 2.5 1 2-3-2.5-2v-2L20 9l-2-3-2.5 1-2-1L13 3Z" />
    <circle cx="11" cy="12" r="3" />
  </Icon>
);
const IconEdit = () => (
  <Icon size={16}>
    <path d="M12 20h9" />
    <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" />
  </Icon>
);
const IconHistory = () => (
  <Icon size={16}>
    <path d="M3 12a9 9 0 1 0 3-6.7" />
    <path d="M3 4v5h5" />
    <path d="M12 7v5l3 2" />
  </Icon>
);
const IconPaperclip = () => (
  <Icon size={16}>
    <path d="m21.4 11.6-8.8 8.8a5 5 0 0 1-7.1-7.1l9.2-9.2a3.2 3.2 0 0 1 4.5 4.5l-9.2 9.2a1.4 1.4 0 0 1-2-2l8.2-8.2" />
  </Icon>
);

export default function App() {
  const isLinkPage = location.pathname === '/gtd/link';
  return (
    <ThemeSync>{isLinkPage ? <LinkConfirmation /> : <GtdApp />}</ThemeSync>
  );
}

function ThemeSync({ children }: { children: React.ReactNode }) {
  const { setColorMode } = useColorMode();
  useEffect(() => {
    setColorMode(applyAppTheme());
    return subscribeToThemeChanges(setColorMode);
  }, [setColorMode]);
  return <>{children}</>;
}

function LinkConfirmation() {
  const token = new URLSearchParams(location.search).get('token') || '';
  const [preview, setPreview] = useState<{
    google: string;
    telegram: string;
    expiresAt: string;
  } | null>(null);
  const [error, setError] = useState('');
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<{ google: string; telegram: string; expiresAt: string }>(
      `/link/preview?token=${encodeURIComponent(token)}`,
    )
      .then(setPreview)
      .catch((reason: unknown) =>
        setError(String(reason instanceof Error ? reason.message : reason)),
      );
  }, [token]);

  const confirm = async () => {
    setBusy(true);
    setError('');
    try {
      await api('/link/confirm', {
        method: 'POST',
        body: JSON.stringify({ token }),
      });
      setDone(true);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  };

  return (
    <PageShell>
      <Box maxW="560px" mx="auto" mt={{ base: 8, md: 20 }}>
        <Heading size="lg" mb={2}>
          Привязка GTD
        </Heading>
        <Text color="shadcn.mutedForeground" mb={6}>
          Подтвердите объединение Google и Telegram.
        </Text>
        <Panel>
          {error && (
            <Alert status="error" mb={4}>
              <AlertIcon />
              {error}
            </Alert>
          )}
          {!preview && !error && (
            <Flex justify="center" py={8}>
              <Spinner />
            </Flex>
          )}
          {preview && !done && (
            <Stack spacing={4}>
              <IdentityRow label="Google" value={preview.google} />
              <IdentityRow label="Telegram" value={preview.telegram} />
              <Text fontSize="sm" color="shadcn.mutedForeground">
                Проекты, задачи, вложения и история с обеих сторон будут
                сохранены.
              </Text>
              <Button variant="primary" onClick={confirm} isLoading={busy}>
                Объединить пространства
              </Button>
            </Stack>
          )}
          {done && (
            <Stack spacing={3}>
              <Heading size="md">Готово</Heading>
              <Text>
                Аккаунты связаны. Вернитесь в Telegram Mini App — данные
                обновятся автоматически.
              </Text>
            </Stack>
          )}
        </Panel>
      </Box>
    </PageShell>
  );
}

function GtdApp() {
  const toast = useToast();
  const [data, setData] = useState<Bootstrap | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [scope, setScope] = useState('all');
  const [focusedTaskId, setFocusedTaskId] = useState<string | null>(null);
  const [focusedTask, setFocusedTask] = useState<Task | null>(null);
  const [activeRun, setActiveRun] = useState<PomodoroRun | null>(() => readRun());
  const [clockNow, setClockNow] = useState(() => Date.now());
  const commentDrafts = useState<CommentDraftMap>({});
  const [snoozeUndos, setSnoozeUndos] = useState<
    Array<{
      eventId: string;
      taskId: string;
      content: string;
      until: string;
      deadline: number;
    }>
  >([]);
  const mutation = useRef(false);
  const refreshSequence = useRef(0);
  const create = useDisclosure();
  const projects = useDisclosure();
  const archive = useDisclosure();
  const history = useDisclosure();
  const settings = useDisclosure();
  const edit = useDisclosure();

  const scopeQuery = useMemo(() => {
    if (scope === 'inbox') return '?scope=inbox';
    if (scope === 'today') return '?scope=today';
    if (scope.startsWith('project:'))
      return `?scope=project&projectId=${encodeURIComponent(scope.slice(8))}`;
    return '?scope=all';
  }, [scope]);

  const refresh = useCallback(
    async (quiet = false) => {
      const sequence = ++refreshSequence.current;
      setRefreshing(true);
      if (!quiet) setBusy(true);
      try {
        const next = await api<Bootstrap>(`/bootstrap${scopeQuery}`);
        if (sequence === refreshSequence.current) {
          setData(next);
          if (
            scope.startsWith('project:') &&
            !next.projects.some(
              (project) =>
                project.id === scope.slice(8) &&
                !project.archived &&
                project.availableCount > 0,
            )
          )
            setScope('all');
          setError('');
        }
      } catch (reason) {
        if (sequence === refreshSequence.current)
          setError(reason instanceof Error ? reason.message : String(reason));
      } finally {
        if (sequence === refreshSequence.current) {
          setRefreshing(false);
          if (!mutation.current) setBusy(false);
        }
      }
    },
    [scopeQuery, scope],
  );

  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;
  useEffect(() => {
    void refresh();
  }, [refresh]);
  useEffect(() => {
    if (!snoozeUndos.length) return;
    const firstExpiry = Math.min(...snoozeUndos.map((undo) => undo.deadline));
    const timer = window.setTimeout(
      () =>
        setSnoozeUndos((current) =>
          current.filter((undo) => undo.deadline > Date.now()),
        ),
      Math.max(0, firstExpiry - Date.now()),
    );
    return () => window.clearTimeout(timer);
  }, [snoozeUndos]);
  useEffect(() => {
    window.Telegram?.WebApp?.ready?.();
    window.Telegram?.WebApp?.expand?.();
  }, []);
  useEffect(() => {
    if (!data?.nextWakeAt) return;
    const delay = Math.max(
      250,
      new Date(data.nextWakeAt).getTime() - Date.now() + 250,
    );
    const timer = window.setTimeout(
      () => void refresh(true),
      Math.min(delay, 2_147_000_000),
    );
    return () => window.clearTimeout(timer);
  }, [data?.nextWakeAt, refresh]);
  useEffect(() => {
    const onVisible = () => {
      if (!document.hidden) void refresh(true);
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [refresh]);

  const recordPomodoro = async (
    taskId: string,
    body: {
      clientId: string;
      outcome: 'completed' | 'stopped';
      elapsedSeconds: number;
    },
  ) => {
    await api(`/tasks/${taskId}/pomodoro`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
    await refreshRef.current(true);
  };
  const recordPomodoroRef = useRef(recordPomodoro);
  recordPomodoroRef.current = recordPomodoro;
  const finishingPomodoro = useRef(false);

  const displayedTask =
    focusedTaskId && focusedTask?.id === focusedTaskId
      ? focusedTask
      : (data?.currentTask ?? null);
  const displayedTaskRef = useRef(displayedTask);
  displayedTaskRef.current = displayedTask;
  const focusedTaskIdRef = useRef(focusedTaskId);
  focusedTaskIdRef.current = focusedTaskId;

  useEffect(() => {
    const timer = window.setInterval(() => {
      const run = readRun();
      setActiveRun(run);
      setClockNow(Date.now());
      if (!run || finishingPomodoro.current) return;
      if (remainingSeconds(run.startedAt) > 0) return;
      finishingPomodoro.current = true;
      void finishStoredPomodoro(recordPomodoroRef.current)
        .catch((reason: unknown) => {
          toast({
            status: 'error',
            title: reason instanceof Error ? reason.message : String(reason),
          });
        })
        .finally(() => {
          finishingPomodoro.current = false;
          setActiveRun(readRun());
        });
    }, 500);
    return () => window.clearInterval(timer);
  }, [toast]);

  useEffect(() => {
    if (!focusedTaskId) {
      setFocusedTask(null);
      return;
    }
    if (data?.currentTask?.id === focusedTaskId) {
      setFocusedTask(null);
      setFocusedTaskId(null);
      return;
    }
    let cancelled = false;
    void api<TaskDetails>(`/tasks/${focusedTaskId}`)
      .then((task) => {
        if (cancelled) return;
        if (task.status !== 'ACTIVE') {
          setFocusedTaskId(null);
          setFocusedTask(null);
          return;
        }
        setFocusedTask(task);
      })
      .catch(() => {
        if (cancelled) return;
        setFocusedTaskId(null);
        setFocusedTask(null);
      });
    return () => {
      cancelled = true;
    };
  }, [focusedTaskId, data?.currentTask]);

  const finishPomodoroIfTimed = async (taskId: string) => {
    if (readRun()?.taskId === taskId) await finishStoredPomodoro(recordPomodoro);
  };

  const action = async (value: string) => {
    const task = displayedTaskRef.current;
    if (!task || mutation.current) return;
    mutation.current = true;
    setBusy(true);
    try {
      await finishPomodoroIfTimed(task.id);
      await api(`/tasks/${task.id}/actions`, {
        method: 'POST',
        body: JSON.stringify({ action: value }),
      });
      if (focusedTaskIdRef.current === task.id) {
        setFocusedTaskId(null);
        setFocusedTask(null);
      }
      await refreshRef.current(true);
    } catch (reason) {
      toast({
        status: 'error',
        title: reason instanceof Error ? reason.message : String(reason),
      });
    } finally {
      mutation.current = false;
      setBusy(false);
    }
  };

  const snooze = async (preset: SnoozePreset) => {
    const task = displayedTaskRef.current;
    if (!task || mutation.current) return;
    mutation.current = true;
    setBusy(true);
    try {
      await finishPomodoroIfTimed(task.id);
    } catch (reason) {
      mutation.current = false;
      setBusy(false);
      toast({
        status: 'error',
        title: reason instanceof Error ? reason.message : String(reason),
      });
      return;
    }
    const started = performance.now();
    try {
      const result = await api<{
        task: Task;
        undo: { eventId: string; remainingMs: number };
      }>(`/tasks/${task.id}/snooze`, {
        method: 'POST',
        body: JSON.stringify({ preset }),
      });
      // Subtract the entire request duration: conservative even with clock skew.
      const duration = Math.max(
        0,
        Math.min(10_000, result.undo.remainingMs) -
          (performance.now() - started),
      );
      if (duration > 0)
        setSnoozeUndos((current) => [
          ...current,
          {
            eventId: result.undo.eventId,
            taskId: task.id,
            content: task.content,
            until: result.task.snoozedUntil!,
            deadline: Date.now() + duration,
          },
        ]);
      if (focusedTaskIdRef.current === task.id) {
        setFocusedTaskId(null);
        setFocusedTask(null);
      }
      await refreshRef.current(true);
    } catch (reason) {
      toast({
        status: 'error',
        title: reason instanceof Error ? reason.message : String(reason),
      });
    } finally {
      mutation.current = false;
      setBusy(false);
    }
  };
  const undoSnooze = async (undo: (typeof snoozeUndos)[number]) => {
    if (mutation.current || undo.deadline <= Date.now()) return;
    mutation.current = true;
    setBusy(true);
    try {
      await api(`/tasks/${undo.taskId}/snooze/undo`, {
        method: 'POST',
        body: JSON.stringify({ eventId: undo.eventId }),
      });
      setSnoozeUndos((current) =>
        current.filter((item) => item.eventId !== undo.eventId),
      );
      await refreshRef.current(true);
    } catch (reason) {
      const unavailable =
        reason instanceof AttachmentAPIError &&
        [404, 409].includes(reason.status);
      if (unavailable)
        setSnoozeUndos((current) =>
          current.filter((item) => item.eventId !== undo.eventId),
        );
      toast({
        status: 'error',
        title: unavailable
          ? 'Не удалось вернуть задачу'
          : reason instanceof Error
            ? reason.message
            : String(reason),
        description: unavailable
          ? 'Время отмены истекло или задача уже изменилась.'
          : undefined,
      });
      await refreshRef.current(true);
    } finally {
      mutation.current = false;
      setBusy(false);
    }
  };

  return (
    <PageShell>
      <Flex mb={4} align="center" justify="space-between" gap={3}>
        <Box minW={0}>
          <Heading size="lg">GTD</Heading>
          <Flex
            role="status"
            aria-live="polite"
            align="center"
            gap={1.5}
            fontSize="sm"
            color="shadcn.mutedForeground"
          >
            {busy || refreshing ? (
              <Spinner size="xs" />
            ) : error ? (
              <IconX />
            ) : data ? (
              <IconCheck />
            ) : null}
            <Text>
              {busy || refreshing
                ? 'Обновление…'
                : error
                  ? 'Не удалось обновить данные'
                  : data
                    ? 'Данные обновлены'
                    : 'Загрузка…'}
            </Text>
          </Flex>
        </Box>
        <IconButton
          aria-label="Настройки"
          title="Настройки"
          variant="ghost"
          icon={<IconSettings />}
          onClick={settings.onOpen}
        />
      </Flex>

      <Flex
        as="nav"
        aria-label="Основные действия"
        gap={2}
        p={2}
        mb={3}
        border="1px solid"
        borderColor="shadcn.border"
        borderRadius="lg"
        bg="shadcn.card"
        shadow="sm"
      >
        {[
          { label: 'Новая задача', icon: <IconPlus />, onClick: create.onOpen },
          { label: 'Проекты', icon: <IconFolder />, onClick: projects.onOpen },
          { label: 'Архив', icon: <IconArchive />, onClick: archive.onOpen },
        ].map(({ label, icon, onClick }) => (
          <Button
            key={label}
            variant="ghost"
            flex="1"
            minW={0}
            height="auto"
            minH="64px"
            py={2}
            px={1}
            color="shadcn.primary"
            onClick={onClick}
          >
            <Stack align="center" spacing={1.5}>
              {icon}
              <Text fontSize="xs" whiteSpace="normal">
                {label}
              </Text>
            </Stack>
          </Button>
        ))}
      </Flex>

      <Flex
        aria-label="Фильтр задач"
        gap={2}
        mb={4}
        overflowX="auto"
        pb={1}
        role="toolbar"
      >
        {(
          [
            { value: 'all', label: 'Все задачи', outlined: false },
            { value: 'today', label: 'Сегодня', outlined: false },
            {
              value: 'inbox',
              label: 'Входящие',
              outlined: Boolean(displayedTask && !displayedTask.project),
            },
            ...(data?.projects
              .filter((project) => !project.archived && project.availableCount > 0)
              .map((project) => ({
                value: `project:${project.id}`,
                label: project.name,
                outlined: displayedTask?.project?.id === project.id,
              })) ?? []),
          ] as Array<{ value: string; label: string; outlined: boolean }>
        ).map((chip) => {
          const selected = scope === chip.value;
          return (
            <Button
              key={chip.value}
              size="sm"
              flexShrink={0}
              borderRadius="full"
              variant={selected ? 'solid' : 'outline'}
              bg={selected ? 'shadcn.primary' : 'shadcn.muted'}
              color={selected ? 'shadcn.primaryForeground' : 'shadcn.foreground'}
              borderWidth="2px"
              borderColor={chip.outlined ? 'shadcn.primary' : 'transparent'}
              onClick={() => {
                setFocusedTaskId(null);
                setFocusedTask(null);
                setScope(chip.value);
              }}
              aria-pressed={selected}
              aria-label={
                chip.outlined
                  ? `${chip.label}, проект текущей задачи`
                  : chip.label
              }
            >
              {chip.label}
            </Button>
          );
        })}
      </Flex>

      {activeRun && displayedTask?.id !== activeRun.taskId && (
        <Button
          variant="outline"
          width="100%"
          justifyContent="flex-start"
          height="auto"
          py={3}
          mb={4}
          whiteSpace="normal"
          textAlign="left"
          onClick={() => setFocusedTaskId(activeRun.taskId)}
          aria-label="Открыть задачу с таймером"
        >
          <Flex align="center" gap={3} width="100%">
            <PomodoroSessionTomato
              liveElapsed={Math.max(
                0,
                Math.floor((clockNow - activeRun.startedAt) / 1000),
              )}
            />
            <Box minW={0} flex="1">
              <Text fontWeight="semibold" noOfLines={2}>
                {activeRun.title || 'Задача с таймером'}
              </Text>
              <Text fontSize="sm" color="shadcn.mutedForeground">
                {formatClock(remainingSeconds(activeRun.startedAt, clockNow))}
              </Text>
            </Box>
          </Flex>
        </Button>
      )}

      {error && (
        <Alert status="error" mb={4}>
          <AlertIcon />
          {error}
        </Alert>
      )}

      {error && !data ? (
        <Panel>
          <Stack spacing={3} align="start">
            <Heading size="md">Не удалось загрузить задачи</Heading>
            <Text color="shadcn.mutedForeground">
              Проверьте подключение и попробуйте ещё раз.
            </Text>
            <Button
              variant="outline"
              onClick={() => void refresh()}
              isLoading={refreshing}
            >
              Повторить
            </Button>
          </Stack>
        </Panel>
      ) : busy && !data ? (
        <Flex justify="center" py={24}>
          <Spinner />
        </Flex>
      ) : (
        <TaskCard
          commentDrafts={commentDrafts}
          onCommentAdded={(taskId, comment) => {
            setData((current) =>
              current?.currentTask?.id === taskId
                ? {
                    ...current,
                    currentTask: {
                      ...current.currentTask,
                      comments: [
                        ...(current.currentTask.comments ?? []).filter(
                          (item) => item.clientId !== comment.clientId,
                        ),
                        comment,
                      ],
                    },
                  }
                : current,
            );
            setFocusedTask((current) =>
              current?.id === taskId
                ? {
                    ...current,
                    comments: [
                      ...(current.comments ?? []).filter(
                        (item) => item.clientId !== comment.clientId,
                      ),
                      comment,
                    ],
                  }
                : current,
            );
            void refreshRef.current(true);
          }}
          task={displayedTask}
          busy={busy}
          onAction={action}
          onSnooze={snooze}
          onEdit={edit.onOpen}
          onHistory={history.onOpen}
          onRefresh={() => refresh(true)}
          onPomodoro={recordPomodoro}
        />
      )}

      {snoozeUndos.length > 0 && (
        <SnoozeUndoNotice
          undo={snoozeUndos[snoozeUndos.length - 1]!}
          busy={busy}
          onUndo={() => void undoSnooze(snoozeUndos[snoozeUndos.length - 1]!)}
        />
      )}
      <CreateTaskModal
        disclosure={create}
        projects={data?.projects || []}
        onCreated={() => refresh(true)}
      />
      <EditTaskModal
        disclosure={edit}
        task={displayedTask}
        projects={data?.projects || []}
        onSaved={() => refresh(true)}
      />
      <ProjectsModal
        disclosure={projects}
        projects={data?.projects || []}
        onChanged={() => {
          if (scope === 'all') void refresh(true);
          else setScope('all');
        }}
      />
      <ArchiveModal
        disclosure={archive}
        onRestored={() => {
          if (scope !== 'all') setScope('all');
          else void refreshRef.current(true);
        }}
      />
      <HistoryModal disclosure={history} task={displayedTask} />
      <SettingsModal
        disclosure={settings}
        identity={data?.identity || null}
        onLinked={() => refresh(true)}
      />
    </PageShell>
  );
}

function TaskCard(props: {
  commentDrafts: CommentDraftStore;
  onCommentAdded: (taskId: string, comment: TaskComment) => void;
  task: Task | null;
  busy: boolean;
  onAction: (action: string) => void;
  onSnooze: (preset: SnoozePreset) => void;
  onEdit: () => void;
  onHistory: () => void;
  onRefresh: () => Promise<void> | void;
  onPomodoro: (
    taskId: string,
    body: {
      clientId: string;
      outcome: 'completed' | 'stopped';
      elapsedSeconds: number;
    },
  ) => Promise<void>;
}) {
  const fileInput = useRef<HTMLInputElement>(null);
  const [snoozeOpen, setSnoozeOpen] = useState(false);
  const task = props.task;
  const attachmentUpload = useAttachmentUpload(api, task?.id ?? null);
  const uploading = attachmentUpload.busy;

  useEffect(() => {
    setSnoozeOpen(false);
  }, [task?.id]);

  const runAction = (value: string) => {
    setSnoozeOpen(false);
    props.onAction(value);
  };

  const upload = async (files: FileList | null) => {
    if (!files || !task) return;
    await attachmentUpload.start(task.id, Array.from(files));
    await props.onRefresh();
    if (fileInput.current) fileInput.current.value = '';
  };

  if (!task) {
    return (
      <Panel>
        <Stack
          align="center"
          textAlign="center"
          py={{ base: 12, md: 20 }}
          spacing={3}
        >
          <Text fontSize="3xl">✓</Text>
          <Heading size="md">Сейчас ничего нет</Heading>
          <Text color="shadcn.mutedForeground">
            Все доступные задачи обработаны или отложены.
          </Text>
        </Stack>
      </Panel>
    );
  }

  return (
    <Panel>
      <Box mb={6}>
        {task.dueDate && (
          <Text
            mb={3}
            fontSize="xs"
            color={
              isDueOverdue(task.dueDate)
                ? 'shadcn.destructive'
                : 'shadcn.mutedForeground'
            }
            opacity={isDueOverdue(task.dueDate) ? 0.85 : 0.75}
          >
            {isDueOverdue(task.dueDate)
              ? `просрочено · ${formatDueDate(task.dueDate)}`
              : isDueToday(task.dueDate)
                ? `сегодня · ${formatDueDate(task.dueDate)}`
                : `до ${formatDueDate(task.dueDate)}`}
          </Text>
        )}
        <Text
          fontSize={{ base: '2xl', md: '3xl' }}
          fontWeight="semibold"
          whiteSpace="pre-wrap"
          overflowWrap="anywhere"
          lineHeight="short"
        >
          {task.content}
        </Text>
      </Box>

      {task.attachments.length > 0 && (
        <Box mb={5}>
          <AttachmentsList attachments={task.attachments} />
        </Box>
      )}

      <Flex wrap="wrap" gap={2} mb={5}>
        <IconButton
          aria-label="Редактировать"
          title="Редактировать"
          size="sm"
          variant="ghost"
          icon={<IconEdit />}
          onClick={props.onEdit}
        />
        <IconButton
          aria-label="История"
          title="История"
          size="sm"
          variant="ghost"
          icon={<IconHistory />}
          onClick={props.onHistory}
        />
        <IconButton
          aria-label="Прикрепить"
          title="Прикрепить"
          size="sm"
          variant="ghost"
          icon={<IconPaperclip />}
          onClick={() => fileInput.current?.click()}
          isLoading={uploading}
          isDisabled={uploading}
        />
        <input
          ref={fileInput}
          hidden
          type="file"
          multiple
          accept={ATTACH_ACCEPT}
          onChange={(event) => void upload(event.target.files)}
        />
      </Flex>

      {attachmentUpload.state.status !== 'idle' && (
        <Box mb={5}>
          <AttachmentUploadStatus
            upload={attachmentUpload}
            onRetry={() => {
              void attachmentUpload.retry().then(() => props.onRefresh());
            }}
          />
        </Box>
      )}
      <PomodoroPanel
        task={task}
        disabled={props.busy}
        record={props.onPomodoro}
      />
      <Box mb={5}>
        <TaskComments
          taskId={task.id}
          comments={task.comments}
          composer={{
            disabled: props.busy,
            drafts: props.commentDrafts,
            add: (taskId, text, clientId) =>
              api<TaskComment>(`/tasks/${taskId}/comments`, {
                method: 'POST',
                body: JSON.stringify({ text, clientId }),
              }),
            onAdded: props.onCommentAdded,
          }}
        />
      </Box>
      <Divider mb={5} />
      <Stack spacing={2}>
        <Flex gap={2} width="100%" role="group" aria-label="Действия с задачей">
          {[
            {
              label: 'Выполнить',
              icon: <IconComplete />,
              color: 'shadcn.success',
              onClick: () => runAction('COMPLETE'),
            },
            {
              label: 'Отложить',
              icon: <IconSnooze />,
              color: 'shadcn.warning',
              onClick: () => setSnoozeOpen((open) => !open),
              snooze: true,
            },
            {
              label: 'В конец',
              title: 'В конец очереди',
              icon: <IconRotate />,
              color: 'shadcn.info',
              onClick: () => runAction('ROTATE'),
            },
            {
              label: 'Отменить',
              icon: <IconCancel />,
              color: 'shadcn.destructive',
              onClick: () => runAction('CANCEL'),
            },
          ].map(({ label, title, icon, color, onClick, snooze }) => (
            <Button
              key={label}
              flex="1"
              minW={0}
              minH="68px"
              height="auto"
              px={0}
              py={2}
              variant="ghost"
              color={color}
              title={title ?? label}
              bg={snooze && snoozeOpen ? 'shadcn.muted' : undefined}
              onClick={onClick}
              isDisabled={props.busy}
              aria-expanded={snooze ? snoozeOpen : undefined}
              aria-haspopup={snooze ? 'dialog' : undefined}
            >
              <Stack align="center" spacing={1.5}>
                {icon}
                <Text fontSize={{ base: '11px', sm: 'xs' }} fontWeight="medium">
                  {label}
                </Text>
              </Stack>
            </Button>
          ))}
        </Flex>
        <SnoozeDialog
          isOpen={snoozeOpen}
          onClose={() => setSnoozeOpen(false)}
          task={task.content}
          busy={props.busy}
          onSelect={(preset) => {
            setSnoozeOpen(false);
            props.onSnooze(preset);
          }}
        />
      </Stack>
    </Panel>
  );
}

function CreateTaskModal({
  disclosure,
  projects,
  onCreated,
}: {
  disclosure: ReturnType<typeof useDisclosure>;
  projects: Project[];
  onCreated: () => void;
}) {
  const [content, setContent] = useState('');
  const [projectId, setProjectId] = useState('');
  const [dueDate, setDueDate] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  const [creating, setCreating] = useState(false);
  const submitting = useRef(false);
  const [createdTask, setCreatedTask] = useState<Task | null>(null);
  const [imageContext, setImageContext] = useState('');
  const [suggestingImage, setSuggestingImage] = useState(false);
  const attachmentUpload = useAttachmentUpload(
    api,
    disclosure.isOpen ? 'create' : null,
  );
  const busy = creating || attachmentUpload.busy || suggestingImage;
  const fileInput = useRef<HTMLInputElement>(null);
  const toast = useToast();
  const clear = () => {
    setContent('');
    setProjectId('');
    setDueDate('');
    setFiles([]);
    setCreatedTask(null);
    setImageContext('');
    attachmentUpload.reset();
    if (fileInput.current) fileInput.current.value = '';
  };
  const close = () => {
    if (!busy) {
      clear();
      disclosure.onClose();
    }
  };
  const submit = async () => {
    if (submitting.current) return;
    submitting.current = true;
    setCreating(true);
    try {
      for (const file of files) validateAttachment(file);
      let task = createdTask;
      if (!task) {
        task = await api<Task>('/tasks', {
          method: 'POST',
          body: JSON.stringify({
            content,
            projectId: projectId || null,
            dueDate: dueDate || null,
            context: imageContext || undefined,
            contextName: imageContext ? 'image-context.md' : undefined,
          }),
        });
        setCreatedTask(task);
        if (files.length > 0) onCreated();
      }
      setCreating(false);
      const uploaded =
        files.length === 0 ||
        (createdTask
          ? await attachmentUpload.retry()
          : await attachmentUpload.start(task.id, files));
      if (!uploaded) return;
      clear();
      disclosure.onClose();
      onCreated();
    } catch (reason) {
      toast({
        status: 'error',
        title: reason instanceof Error ? reason.message : String(reason),
      });
    } finally {
      submitting.current = false;
      setCreating(false);
    }
  };

  return (
    <Modal
      isOpen={disclosure.isOpen}
      onClose={close}
      closeOnOverlayClick={!busy}
      closeOnEsc={!busy}
      size="lg"
    >
      <ModalOverlay />
      <ModalContent>
        <ModalHeader>Новая задача</ModalHeader>
        <ModalCloseButton isDisabled={busy} />
        <ModalBody>
          <Stack spacing={4}>
            {createdTask && (
              <Text fontSize="sm" color="shadcn.mutedForeground">
                Задача уже создана. Осталось прикрепить выбранные файлы.
              </Text>
            )}
            <FormControl>
              <FormLabel>Что нужно сделать?</FormLabel>
              <Textarea
                value={content}
                onChange={(event) => setContent(event.target.value)}
                autoFocus
                isDisabled={busy || createdTask !== null}
              />
            </FormControl>
            {imageContext && (
              <FormControl>
                <FormLabel>Детали из картинки</FormLabel>
                <Textarea
                  value={imageContext}
                  onChange={(event) => setImageContext(event.target.value)}
                  isDisabled={busy || createdTask !== null}
                />
              </FormControl>
            )}
            <FormControl>
              <FormLabel>Проект</FormLabel>
              <Select
                isDisabled={busy || createdTask !== null}
                value={projectId}
                onChange={(event) => setProjectId(event.target.value)}
              >
                <option value="">Входящие</option>
                {projects
                  .filter((project) => !project.archived)
                  .map((project) => (
                    <option key={project.id} value={project.id}>
                      {project.name}
                    </option>
                  ))}
              </Select>
            </FormControl>
            <FormControl>
              <FormLabel>Дедлайн</FormLabel>
              <Input
                isDisabled={busy || createdTask !== null}
                type="date"
                value={dueDate}
                onChange={(event) => setDueDate(event.target.value)}
              />
            </FormControl>
            <FormControl>
              <FormLabel>Вложения</FormLabel>
              <Stack spacing={2}>
                <Flex gap={2} align="center" wrap="wrap">
                  <Button
                    variant="outline"
                    onClick={() => fileInput.current?.click()}
                    isDisabled={busy || createdTask !== null}
                  >
                    Выбрать файлы
                  </Button>
                  {files.length > 0 && (
                    <Button
                      variant="ghost"
                      size="sm"
                      isDisabled={busy || createdTask !== null}
                      onClick={() => {
                        setFiles([]);
                        if (fileInput.current) fileInput.current.value = '';
                      }}
                    >
                      Очистить
                    </Button>
                  )}
                </Flex>
                <input
                  ref={fileInput}
                  hidden
                  type="file"
                  multiple
                  accept={ATTACH_ACCEPT}
                  disabled={busy || createdTask !== null}
                  onChange={(event) =>
                    setFiles(Array.from(event.target.files || []).slice(0, 10))
                  }
                />
                <Text fontSize="sm" color="shadcn.mutedForeground">
                  {files.length === 0
                    ? 'Файлы не выбраны'
                    : files.length === 1
                      ? files[0]?.name || '1 файл'
                      : `Выбрано файлов: ${files.length}`}
                </Text>
                <Text fontSize="xs" color="shadcn.mutedForeground">
                  MP3 — до 100 МиБ, остальные файлы — до 20 МиБ
                </Text>
                <AttachmentUploadStatus upload={attachmentUpload} />
                {!createdTask && (
                  <ImageTaskSuggestion
                    files={files}
                    disabled={creating || attachmentUpload.busy}
                    onBusy={setSuggestingImage}
                    onSuggested={(suggestion) => {
                      setContent(suggestion.content);
                      setImageContext(suggestion.context);
                    }}
                  />
                )}
              </Stack>
            </FormControl>
          </Stack>
        </ModalBody>
        <ModalFooter>
          <Button variant="ghost" mr={2} onClick={close} isDisabled={busy}>
            Закрыть
          </Button>
          <Button
            variant="primary"
            onClick={submit}
            isLoading={busy}
            isDisabled={!content.trim() || busy}
          >
            {createdTask ? 'Повторить загрузку' : 'Создать'}
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}

function EditTaskModal({
  disclosure,
  task,
  projects,
  onSaved,
}: {
  disclosure: ReturnType<typeof useDisclosure>;
  task: Task | null;
  projects: Project[];
  onSaved: () => void;
}) {
  const [content, setContent] = useState('');
  const [projectId, setProjectId] = useState('');
  const [dueDate, setDueDate] = useState('');
  const toast = useToast();
  useEffect(() => {
    if (disclosure.isOpen && task) {
      setContent(task.content);
      setProjectId(task.projectId || '');
      setDueDate(dueDateInputValue(task.dueDate));
    }
  }, [disclosure.isOpen, task]);
  const save = async () => {
    if (!task) return;
    try {
      await api(`/tasks/${task.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          content,
          projectId: projectId || null,
          dueDate: dueDate || null,
        }),
      });
      disclosure.onClose();
      onSaved();
    } catch (reason) {
      toast({
        status: 'error',
        title: reason instanceof Error ? reason.message : String(reason),
      });
    }
  };
  return (
    <Modal isOpen={disclosure.isOpen} onClose={disclosure.onClose}>
      <ModalOverlay />
      <ModalContent>
        <ModalHeader>Редактировать задачу</ModalHeader>
        <ModalCloseButton />
        <ModalBody>
          <Stack spacing={4}>
            <Textarea
              value={content}
              onChange={(event) => setContent(event.target.value)}
            />
            <Select
              value={projectId}
              onChange={(event) => setProjectId(event.target.value)}
            >
              <option value="">Входящие</option>
              {projects
                .filter(
                  (project) =>
                    !project.archived || project.id === task?.projectId,
                )
                .map((project) => (
                  <option
                    key={project.id}
                    value={project.id}
                    disabled={project.archived}
                  >
                    {project.name}
                    {project.archived ? ' — архив' : ''}
                  </option>
                ))}
            </Select>
            <FormControl>
              <FormLabel>Дедлайн</FormLabel>
              <Flex gap={2}>
                <Input
                  type="date"
                  value={dueDate}
                  onChange={(event) => setDueDate(event.target.value)}
                />
                {dueDate && (
                  <Button
                    variant="ghost"
                    onClick={() => setDueDate('')}
                    flexShrink={0}
                  >
                    Сбросить
                  </Button>
                )}
              </Flex>
            </FormControl>
          </Stack>
        </ModalBody>
        <ModalFooter>
          <Button onClick={save} variant="primary">
            Сохранить
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}

function ProjectsModal({
  disclosure,
  projects,
  onChanged,
}: {
  disclosure: ReturnType<typeof useDisclosure>;
  projects: Project[];
  onChanged: () => void;
}) {
  const [name, setName] = useState('');
  const [renameTarget, setRenameTarget] = useState<Project | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const toast = useToast();
  const create = async () => {
    try {
      await api('/projects', {
        method: 'POST',
        body: JSON.stringify({ name }),
      });
      setName('');
      onChanged();
    } catch (reason) {
      toast({
        status: 'error',
        title: reason instanceof Error ? reason.message : String(reason),
      });
    }
  };
  const update = async (project: Project, patch: Record<string, unknown>) => {
    try {
      await api(`/projects/${project.id}`, {
        method: 'PATCH',
        body: JSON.stringify(patch),
      });
      onChanged();
    } catch (reason) {
      toast({
        status: 'error',
        title: reason instanceof Error ? reason.message : String(reason),
      });
    }
  };
  const openRename = (project: Project) => {
    setRenameTarget(project);
    setRenameValue(project.name);
  };
  const closeRename = () => {
    setRenameTarget(null);
    setRenameValue('');
  };
  const saveRename = async () => {
    if (!renameTarget) return;
    const next = renameValue.trim();
    if (!next || next === renameTarget.name) {
      closeRename();
      return;
    }
    await update(renameTarget, { name: next });
    closeRename();
  };
  return (
    <>
      <Modal isOpen={disclosure.isOpen} onClose={disclosure.onClose}>
        <ModalOverlay />
        <ModalContent>
          <ModalHeader>Проекты</ModalHeader>
          <ModalCloseButton />
          <ModalBody>
            <Stack spacing={3}>
              <Flex gap={2}>
                <Input
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  placeholder="Новый проект"
                />
                <Button onClick={create} isDisabled={!name.trim()}>
                  Создать
                </Button>
              </Flex>
              <Divider />
              {projects.map((project) => (
                <Flex key={project.id} align="center" gap={2}>
                  <Text
                    flex="1"
                    color={
                      project.archived ? 'shadcn.mutedForeground' : undefined
                    }
                  >
                    {project.name}
                  </Text>
                  <Button
                    size="xs"
                    variant="ghost"
                    onClick={() => openRename(project)}
                  >
                    Переименовать
                  </Button>
                  <Button
                    size="xs"
                    variant="ghost"
                    onClick={() =>
                      void update(project, { archived: !project.archived })
                    }
                  >
                    {project.archived ? 'Вернуть' : 'В архив'}
                  </Button>
                </Flex>
              ))}
            </Stack>
          </ModalBody>
          <ModalFooter>
            <Button onClick={disclosure.onClose}>Готово</Button>
          </ModalFooter>
        </ModalContent>
      </Modal>
      <Modal isOpen={Boolean(renameTarget)} onClose={closeRename}>
        <ModalOverlay />
        <ModalContent>
          <ModalHeader>Название проекта</ModalHeader>
          <ModalCloseButton />
          <ModalBody>
            <Input
              value={renameValue}
              onChange={(event) => setRenameValue(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  void saveRename();
                }
              }}
              autoFocus
            />
          </ModalBody>
          <ModalFooter gap={2}>
            <Button variant="ghost" onClick={closeRename}>
              Отмена
            </Button>
            <Button
              variant="primary"
              onClick={() => void saveRename()}
              isDisabled={!renameValue.trim()}
            >
              OK
            </Button>
          </ModalFooter>
        </ModalContent>
      </Modal>
    </>
  );
}

function ArchiveModal({
  disclosure,
  onRestored,
}: {
  disclosure: ReturnType<typeof useDisclosure>;
  onRestored: () => void;
}) {
  const toast = useToast();
  const [tasks, setTasks] = useState<Task[]>([]);
  const [status, setStatus] = useState('all');
  const [loading, setLoading] = useState(false);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [detailsById, setDetailsById] = useState<Record<string, TaskDetails>>(
    {},
  );
  const [historyLoadingId, setHistoryLoadingId] = useState<string | null>(null);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [restoringId, setRestoringId] = useState<string | null>(null);
  const restoring = useRef(false);
  const requestSequence = useRef(0);
  const open = useRef(disclosure.isOpen);
  open.current = disclosure.isOpen;

  const loadArchive = useCallback(
    async (cursor?: string) => {
      const sequence = ++requestSequence.current;
      setLoading(true);
      setError('');
      const query = new URLSearchParams();
      if (status !== 'all') query.set('status', status);
      if (cursor) query.set('cursor', cursor);
      try {
        const result = await api<{ tasks: Task[]; nextCursor: string | null }>(
          `/archive?${query}`,
        );
        if (sequence !== requestSequence.current || !open.current) return;
        setTasks((current) =>
          cursor
            ? [
                ...current,
                ...result.tasks.filter(
                  (task) => !current.some((item) => item.id === task.id),
                ),
              ]
            : result.tasks,
        );
        setNextCursor(result.nextCursor);
      } catch {
        if (sequence === requestSequence.current && open.current)
          setError('Не удалось загрузить архив. Попробуйте ещё раз.');
      } finally {
        if (sequence === requestSequence.current) setLoading(false);
      }
    },
    [status],
  );

  useEffect(() => {
    setExpandedId(null);
    if (disclosure.isOpen) {
      setTasks([]);
      setNextCursor(null);
      setDetailsById({});
      void loadArchive();
    }
    return () => {
      requestSequence.current += 1;
    };
  }, [disclosure.isOpen, loadArchive]);

  const restore = async (task: Task) => {
    if (restoring.current) return;
    restoring.current = true;
    setRestoringId(task.id);
    try {
      await api(`/tasks/${task.id}/restore`, {
        method: 'POST',
        body: JSON.stringify({ updatedAt: task.updatedAt }),
      });
      setTasks((current) => current.filter((item) => item.id !== task.id));
      setExpandedId(null);
      onRestored();
      toast({
        status: 'success',
        title: 'Задача восстановлена',
        description: 'Возвращена в начало очереди с вложениями и историей.',
      });
      if (open.current) await loadArchive();
    } catch (reason) {
      const conflict =
        reason instanceof AttachmentAPIError && reason.status === 409;
      toast({
        status: 'error',
        title: 'Не удалось восстановить задачу',
        description: conflict
          ? 'Задача уже изменилась. Архив обновлён — попробуйте ещё раз.'
          : 'Проверьте соединение и повторите попытку.',
      });
      if (conflict && open.current) {
        setExpandedId(null);
        setDetailsById({});
        await loadArchive();
      }
    } finally {
      restoring.current = false;
      setRestoringId(null);
    }
  };

  const loadHistory = (taskId: string) => {
    if (detailsById[taskId] || historyLoadingId === taskId) return;
    setHistoryLoadingId(taskId);
    void api<TaskDetails>(`/tasks/${taskId}`)
      .then((details) =>
        setDetailsById((prev) => ({ ...prev, [taskId]: details })),
      )
      .catch(() =>
        toast({ status: 'error', title: 'Не удалось загрузить историю' }),
      )
      .finally(() =>
        setHistoryLoadingId((current) => (current === taskId ? null : current)),
      );
  };

  const expandedIndex = expandedId
    ? tasks.findIndex((task) => task.id === expandedId)
    : -1;

  return (
    <Modal
      isOpen={disclosure.isOpen}
      onClose={disclosure.onClose}
      size="xl"
      scrollBehavior="inside"
    >
      <ModalOverlay />
      <ModalContent>
        <ModalHeader>Архив</ModalHeader>
        <ModalCloseButton aria-label="Закрыть архив" minW="44px" minH="44px" />
        <ModalBody>
          <Select
            aria-label="Статус задач в архиве"
            value={status}
            onChange={(event) => setStatus(event.target.value)}
            isDisabled={Boolean(restoringId)}
            mb={4}
          >
            <option value="all">Все</option>
            <option value="COMPLETED">Выполненные</option>
            <option value="CANCELED">Отменённые</option>
          </Select>
          {error && (
            <Alert status="error" mb={3}>
              <AlertIcon />
              <Box flex="1">{error}</Box>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => void loadArchive()}
              >
                Повторить
              </Button>
            </Alert>
          )}
          {loading && !tasks.length ? (
            <Spinner />
          ) : tasks.length === 0 && !error ? (
            <Text color="shadcn.mutedForeground">Архив пуст</Text>
          ) : (
            <Accordion
              allowToggle
              index={expandedIndex}
              onChange={(index) => {
                const nextIndex = typeof index === 'number' ? index : -1;
                if (nextIndex < 0) {
                  setExpandedId(null);
                  return;
                }
                const task = tasks[nextIndex];
                if (!task) {
                  setExpandedId(null);
                  return;
                }
                setExpandedId(task.id);
                loadHistory(task.id);
              }}
            >
              {tasks.map((task) => {
                const details = detailsById[task.id];
                const isExpanded = expandedId === task.id;
                const historyLoading = historyLoadingId === task.id;
                let historyContent: React.ReactNode = null;
                if (isExpanded) {
                  if (historyLoading && !details) {
                    historyContent = <Spinner size="sm" />;
                  } else if (details) {
                    historyContent = <TaskHistoryPanel details={details} />;
                  } else {
                    historyContent = (
                      <Text fontSize="sm" color="shadcn.mutedForeground">
                        Не удалось загрузить историю
                      </Text>
                    );
                  }
                }
                return (
                  <AccordionItem key={task.id} borderColor="shadcn.border">
                    <AccordionButton
                      px={0}
                      py={3}
                      _hover={{ bg: 'transparent' }}
                      alignItems="flex-start"
                    >
                      <Box flex="1" textAlign="left" minW={0} pr={2}>
                        <Badge
                          mb={1}
                          variant={
                            task.status === 'COMPLETED'
                              ? 'success'
                              : 'destructive'
                          }
                        >
                          {task.status === 'COMPLETED'
                            ? 'Выполнено'
                            : 'Отменено'}
                        </Badge>
                        <Text whiteSpace="pre-wrap">{task.content}</Text>
                        <Text
                          fontSize="xs"
                          color="shadcn.mutedForeground"
                          mt={2}
                        >
                          {formatDate(task.updatedAt)}
                        </Text>
                      </Box>
                      <AccordionIcon mt={1} flexShrink={0} />
                    </AccordionButton>
                    <Button
                      size="sm"
                      variant="outline"
                      mb={3}
                      onClick={() => void restore(task)}
                      isLoading={restoringId === task.id}
                      isDisabled={Boolean(restoringId)}
                      aria-label={`Восстановить задачу «${task.content}»`}
                      leftIcon={
                        <Icon>
                          <path d="M3 10h11a6 6 0 0 1 0 12" />
                          <path d="m7 6-4 4 4 4" />
                        </Icon>
                      }
                    >
                      Восстановить
                    </Button>
                    {task.attachments.length > 0 && (
                      <Box px={0} pb={3}>
                        <AttachmentsList
                          attachments={task.attachments}
                          compact
                        />
                      </Box>
                    )}
                    <AccordionPanel px={0} pb={4} pt={0}>
                      {historyContent}
                    </AccordionPanel>
                  </AccordionItem>
                );
              })}
            </Accordion>
          )}
          {nextCursor && (
            <Button
              width="100%"
              mt={3}
              isLoading={loading}
              isDisabled={Boolean(restoringId)}
              onClick={() => void loadArchive(nextCursor)}
            >
              Показать ещё
            </Button>
          )}
        </ModalBody>
        <ModalFooter>
          <Button onClick={disclosure.onClose}>Закрыть</Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}

function TaskHistoryPanel({ details }: { details: TaskDetails }) {
  return (
    <Stack spacing={4}>
      {(details.comments?.length ?? 0) > 0 && (
        <TaskComments taskId={details.id} comments={details.comments} />
      )}
      <Flex gap={2} wrap="wrap">
        <Badge>Отложено: {details.stats.snoozed}</Badge>
        <Badge>Не сейчас: {details.stats.rotated}</Badge>
        <PomodoroTomatoes
          done={details.pomodoroCompletedCount ?? 0}
          incompleteSeconds={details.pomodoroIncompleteSeconds ?? 0}
        />
      </Flex>
      {details.events.map((event) => (
        <Box
          key={event.id}
          borderLeft="2px solid"
          borderColor="shadcn.border"
          pl={3}
        >
          <Text fontWeight="semibold">
            {event.metadata.action === 'RESTORED'
              ? 'Задача восстановлена'
              : event.metadata.action === 'SNOOZE_UNDONE'
                ? 'Отмена откладывания'
                : eventName(event.type)}
          </Text>
          <Text fontSize="sm" color="shadcn.mutedForeground">
            {formatDate(event.createdAt)}
          </Text>
        </Box>
      ))}
    </Stack>
  );
}

function HistoryModal({
  disclosure,
  task,
}: {
  disclosure: ReturnType<typeof useDisclosure>;
  task: Task | null;
}) {
  const [details, setDetails] = useState<TaskDetails | null>(null);
  useEffect(() => {
    if (disclosure.isOpen && task)
      void api<TaskDetails>(`/tasks/${task.id}`).then(setDetails);
    else setDetails(null);
  }, [disclosure.isOpen, task]);
  return (
    <Modal isOpen={disclosure.isOpen} onClose={disclosure.onClose} size="lg">
      <ModalOverlay />
      <ModalContent>
        <ModalHeader>История задачи</ModalHeader>
        <ModalCloseButton />
        <ModalBody>
          {!details ? <Spinner /> : <TaskHistoryPanel details={details} />}
        </ModalBody>
        <ModalFooter>
          <Button onClick={disclosure.onClose}>Закрыть</Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}

function SettingsModal({
  disclosure,
  identity,
  onLinked,
}: {
  disclosure: ReturnType<typeof useDisclosure>;
  identity: Bootstrap['identity'] | null;
  onLinked: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [mcpBusy, setMcpBusy] = useState(false);
  const [mcp, setMcp] = useState<{ token: string; url: string } | null>(null);
  const toast = useToast();

  useEffect(() => {
    if (!disclosure.isOpen) return;
    let cancelled = false;
    api<{ token: string; url: string }>('/mcp-token')
      .then((result) => {
        if (!cancelled) setMcp(result);
      })
      .catch((reason) => {
        if (!cancelled) {
          toast({
            status: 'error',
            title: reason instanceof Error ? reason.message : String(reason),
          });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [disclosure.isOpen]);

  const copyMcp = async () => {
    if (!mcp?.token) return;
    try {
      await navigator.clipboard.writeText(mcp.token);
      toast({ status: 'success', title: 'Ключ скопирован' });
    } catch {
      toast({ status: 'error', title: 'Не удалось скопировать' });
    }
  };

  const rotateMcp = async () => {
    if (
      !window.confirm(
        'Старый ключ перестанет работать у всех клиентов. Выпустить новый?',
      )
    ) {
      return;
    }
    setMcpBusy(true);
    try {
      const result = await api<{ token: string; url: string }>(
        '/mcp-token/regenerate',
        { method: 'POST' },
      );
      setMcp(result);
      toast({ status: 'success', title: 'Новый ключ выпущен' });
    } catch (reason) {
      toast({
        status: 'error',
        title: reason instanceof Error ? reason.message : String(reason),
      });
    } finally {
      setMcpBusy(false);
    }
  };

  const link = async () => {
    setBusy(true);
    try {
      const result = await api<{ linked: boolean; authUrl: string | null }>(
        '/link/start',
        { method: 'POST' },
      );
      if (result.linked) {
        onLinked();
        return;
      }
      if (result.authUrl) {
        if (window.Telegram?.WebApp?.openLink)
          window.Telegram.WebApp.openLink(result.authUrl);
        else window.open(result.authUrl, '_blank', 'noopener');
      }
    } catch (reason) {
      toast({
        status: 'error',
        title: reason instanceof Error ? reason.message : String(reason),
      });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal isOpen={disclosure.isOpen} onClose={disclosure.onClose}>
      <ModalOverlay />
      <ModalContent>
        <ModalHeader>Настройки</ModalHeader>
        <ModalCloseButton />
        <ModalBody>
          <Stack spacing={4}>
            <IdentityRow
              label="Текущий вход"
              value={identity?.provider === 'TELEGRAM' ? 'Telegram' : 'Google'}
            />
            <IdentityRow label="Аккаунт" value={identity?.displayName || '—'} />
            <IdentityRow
              label="Связь"
              value={
                identity?.linked
                  ? 'Google и Telegram связаны'
                  : 'Независимое пространство'
              }
            />
            {identity?.provider === 'TELEGRAM' && !identity.linked && (
              <Button onClick={link} isLoading={busy} variant="primary">
                Привязать Google
              </Button>
            )}
            <Text fontSize="sm" color="shadcn.mutedForeground">
              Привязка опциональна. Без неё приложение продолжает работать
              самостоятельно.
            </Text>
            <Divider />
            <Box>
              <Text fontWeight="semibold" mb={1}>
                MCP-ключ
              </Text>
              <Text fontSize="sm" color="shadcn.mutedForeground" mb={3}>
                Для Cursor и других агентов: Authorization Bearer на{' '}
                {mcp?.url || '/mcp'}. Заголовок X-Chat-Id не нужен.
              </Text>
              <Box
                fontFamily="mono"
                fontSize="xs"
                wordBreak="break-all"
                p={3}
                mb={3}
                bg="shadcn.muted"
                borderRadius="md"
              >
                {mcp?.token || 'Загрузка…'}
              </Box>
              <Flex gap={2} wrap="wrap">
                <Button
                  size="sm"
                  onClick={copyMcp}
                  isDisabled={!mcp?.token}
                  variant="primary"
                >
                  Копировать
                </Button>
                <Button
                  size="sm"
                  onClick={rotateMcp}
                  isLoading={mcpBusy}
                  isDisabled={!mcp?.token}
                >
                  Новый ключ
                </Button>
              </Flex>
            </Box>
          </Stack>
        </ModalBody>
        <ModalFooter>
          <Button onClick={disclosure.onClose}>Закрыть</Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}

function IdentityRow({ label, value }: { label: string; value: string }) {
  return (
    <Flex justify="space-between" gap={4}>
      <Text color="shadcn.mutedForeground">{label}</Text>
      <Text fontWeight="semibold" textAlign="right">
        {value}
      </Text>
    </Flex>
  );
}

function eventName(type: string) {
  return (
    (
      {
        CREATED: 'Задача создана',
        UPDATED: 'Текст изменён',
        PROJECT_CHANGED: 'Проект изменён',
        SNOOZED: 'Задача отложена',
        ROTATED: 'Перемещена в конец',
        COMPLETED: 'Выполнена',
        CANCELED: 'Отменена',
        ATTACHMENT_ADDED: 'Добавлено вложение',
      } as Record<string, string>
    )[type] || type
  );
}

function PageShell({ children }: { children: React.ReactNode }) {
  return (
    <Box
      minH="100vh"
      bg="shadcn.background"
      color="shadcn.foreground"
      px={{ base: 4, md: 8 }}
      pt={{ base: 'max(20px, env(safe-area-inset-top))', md: 8 }}
      pb={{ base: 'max(24px, env(safe-area-inset-bottom))', md: 8 }}
    >
      <Box maxW="760px" mx="auto">
        {children}
      </Box>
    </Box>
  );
}

function Panel({ children }: { children: React.ReactNode }) {
  return (
    <Box
      border="1px solid"
      borderColor="shadcn.border"
      borderRadius="lg"
      bg="shadcn.card"
      color="shadcn.cardForeground"
      p={{ base: 5, md: 7 }}
      shadow="sm"
    >
      {children}
    </Box>
  );
}
