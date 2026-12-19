export const POMODORO_SECONDS = 25 * 60;
const STORAGE_KEY = 'gtd.pomodoro.run';

export type PomodoroRun = {
  taskId: string;
  clientId: string;
  startedAt: number;
};

export function elapsedSeconds(startedAt: number, now = Date.now()) {
  return Math.max(0, Math.floor((now - startedAt) / 1000));
}

export function remainingSeconds(startedAt: number, now = Date.now()) {
  return Math.max(0, POMODORO_SECONDS - elapsedSeconds(startedAt, now));
}

export function formatClock(seconds: number) {
  const clamped = Math.max(0, seconds);
  return `${Math.floor(clamped / 60)}:${String(clamped % 60).padStart(2, '0')}`;
}

export function formatSpent(seconds: number) {
  const clamped = Math.max(0, seconds);
  if (clamped < 60) return `${clamped} с`;
  const minutes = Math.floor(clamped / 60);
  const rest = clamped % 60;
  return rest ? `${minutes} мин ${rest} с` : `${minutes} мин`;
}

export function readRun(): PomodoroRun | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as PomodoroRun;
    if (!parsed?.taskId || !parsed.clientId || !parsed.startedAt) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function writeRun(run: PomodoroRun | null) {
  if (!run) localStorage.removeItem(STORAGE_KEY);
  else localStorage.setItem(STORAGE_KEY, JSON.stringify(run));
}

export function startRun(taskId: string): PomodoroRun {
  const run = {
    taskId,
    clientId: crypto.randomUUID(),
    startedAt: Date.now(),
  };
  writeRun(run);
  return run;
}
