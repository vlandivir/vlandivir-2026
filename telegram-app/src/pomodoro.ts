import doneSound from './assets/pomodoro-done.mp3';

export const POMODORO_SECONDS = 25 * 60;
const STORAGE_KEY = 'gtd.pomodoro.run';

export type PomodoroRun = {
  taskId: string;
  clientId: string;
  startedAt: number;
  title?: string;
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

export type TomatoMark = {
  fill: number;
  unfinished: boolean;
};

export function tomatoMarks(
  done: number,
  incompleteSeconds: number,
  liveElapsed = 0,
): TomatoMark[] {
  const marks = progressMarks(done, incompleteSeconds);
  if (liveElapsed > 0) marks.push(sessionMark(liveElapsed));
  return marks;
}

export function progressMarks(
  done: number,
  incompleteSeconds: number,
): TomatoMark[] {
  const marks: TomatoMark[] = Array.from({ length: Math.max(0, done) }, () => ({
    fill: 1,
    unfinished: false,
  }));
  let left = Math.max(0, incompleteSeconds);
  while (left >= POMODORO_SECONDS) {
    marks.push({ fill: 1, unfinished: true });
    left -= POMODORO_SECONDS;
  }
  if (left > 0) marks.push({ fill: left / POMODORO_SECONDS, unfinished: true });
  return marks;
}

export function sessionMark(liveElapsed: number): TomatoMark {
  return {
    fill: Math.min(1, Math.max(0, liveElapsed) / POMODORO_SECONDS),
    unfinished: true,
  };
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

export function startRun(taskId: string, title?: string): PomodoroRun {
  const run = {
    taskId,
    clientId: crypto.randomUUID(),
    startedAt: Date.now(),
    title,
  };
  writeRun(run);
  return run;
}

let doneAudio: HTMLAudioElement | null = null;

export function playPomodoroDone() {
  if (typeof Audio === 'undefined') return;
  doneAudio = new Audio(doneSound);
  void doneAudio.play().catch(() => undefined);
}
