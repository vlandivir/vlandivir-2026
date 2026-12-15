export const snoozeGroups = [
  {
    title: 'В ближайшее время',
    kind: 'hours',
    options: [
      ['SNOOZE_HOUR', '1 час'],
      ['SNOOZE_HOURS_2', '2 часа'],
      ['SNOOZE_HOURS_4', '4 часа'],
      ['SNOOZE_EVENING', 'Вечером'],
    ],
  },
  {
    title: 'На другой день',
    kind: 'days',
    options: [
      ['SNOOZE_TOMORROW', 'Завтра'],
      ['SNOOZE_DAYS_2', 'Через 2 дня'],
      ['SNOOZE_DAYS_7', 'Неделя'],
      ['SNOOZE_DAYS_14', '2 недели'],
      ['SNOOZE_DAYS_30', '30 дней'],
    ],
  },
  {
    title: 'Ближайшие 7 дней',
    kind: 'weekdays',
    options: [
      ['SNOOZE_MONDAY', 'Пн'],
      ['SNOOZE_TUESDAY', 'Вт'],
      ['SNOOZE_WEDNESDAY', 'Ср'],
      ['SNOOZE_THURSDAY', 'Чт'],
      ['SNOOZE_FRIDAY', 'Пт'],
      ['SNOOZE_SATURDAY', 'Сб'],
      ['SNOOZE_SUNDAY', 'Вс'],
    ],
  },
] as const;
export type SnoozePreset = (typeof snoozeGroups)[number]['options'][number][0];

/** Sort by the same return instants sent to the API, without mutating presets. */
export function chronologicalWeekdays(now = new Date()) {
  return [...snoozeGroups[2].options].sort(
    ([left], [right]) =>
      snoozeDate(left, now).getTime() - snoozeDate(right, now).getTime(),
  );
}
const hours: Partial<Record<SnoozePreset, number>> = {
  SNOOZE_HOUR: 1,
  SNOOZE_HOURS_2: 2,
  SNOOZE_HOURS_4: 4,
};
const days: Partial<Record<SnoozePreset, number>> = {
  SNOOZE_TOMORROW: 1,
  SNOOZE_DAYS_2: 2,
  SNOOZE_DAYS_7: 7,
  SNOOZE_DAYS_14: 14,
  SNOOZE_DAYS_30: 30,
};
const weekdays: Partial<Record<SnoozePreset, number>> = {
  SNOOZE_SUNDAY: 0,
  SNOOZE_MONDAY: 1,
  SNOOZE_TUESDAY: 2,
  SNOOZE_WEDNESDAY: 3,
  SNOOZE_THURSDAY: 4,
  SNOOZE_FRIDAY: 5,
  SNOOZE_SATURDAY: 6,
};
const berlin = new Intl.DateTimeFormat('en-US', {
  timeZone: 'Europe/Berlin',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});
function parts(date: Date) {
  return Object.fromEntries(
    berlin
      .formatToParts(date)
      .filter((p) => p.type !== 'literal')
      .map((p) => [p.type, Number(p.value)]),
  ) as Record<string, number>;
}
function evening(year: number, month: number, day: number) {
  const desired = Date.UTC(year, month - 1, day, 20);
  let guess = desired;
  for (let i = 0; i < 3; i++) {
    const p = parts(new Date(guess));
    guess -=
      Date.UTC(p.year!, p.month! - 1, p.day!, p.hour!, p.minute!, p.second!) -
      desired;
  }
  return new Date(guess);
}
/** Same schedule as the API and iOS: elapsed hours, 09:00 UTC, 20:00 Berlin. */
export function snoozeDate(preset: SnoozePreset, now = new Date()): Date {
  const h = hours[preset];
  if (h != null) return new Date(now.getTime() + h * 3_600_000);
  if (preset === 'SNOOZE_EVENING') {
    const p = parts(now);
    let result = evening(p.year!, p.month!, p.day!);
    if (result <= now) {
      const next = new Date(Date.UTC(p.year!, p.month! - 1, p.day! + 1));
      result = evening(
        next.getUTCFullYear(),
        next.getUTCMonth() + 1,
        next.getUTCDate(),
      );
    }
    return result;
  }
  const result = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 9),
  );
  const d = days[preset];
  if (d != null) {
    result.setUTCDate(result.getUTCDate() + d);
    return result;
  }
  const weekday = weekdays[preset];
  if (weekday == null) throw new Error('Unknown snooze preset');
  result.setUTCDate(
    result.getUTCDate() + ((weekday - result.getUTCDay() + 7) % 7),
  );
  if (result <= now) result.setUTCDate(result.getUTCDate() + 7);
  return result;
}
export function snoozePreview(date: Date) {
  return {
    weekday: new Intl.DateTimeFormat('ru-RU', { weekday: 'short' }).format(
      date,
    ),
    dayNumber: new Intl.DateTimeFormat('ru-RU', { day: 'numeric' }).format(
      date,
    ),
    month: new Intl.DateTimeFormat('ru-RU', { month: 'short' }).format(date),
    day: new Intl.DateTimeFormat('ru-RU', {
      day: 'numeric',
      month: 'short',
    }).format(date),
    time: new Intl.DateTimeFormat('ru-RU', {
      hour: '2-digit',
      minute: '2-digit',
    }).format(date),
    full: new Intl.DateTimeFormat('ru-RU', {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
      hour: '2-digit',
      minute: '2-digit',
    }).format(date),
  };
}
