import type { DayStats } from './media-calendar';

const MONTHS = [
  'Январь',
  'Февраль',
  'Март',
  'Апрель',
  'Май',
  'Июнь',
  'Июль',
  'Август',
  'Сентябрь',
  'Октябрь',
  'Ноябрь',
  'Декабрь',
];
const WEEKDAYS = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'];
const two = (number: number) => String(number).padStart(2, '0');
const units = ['Б', 'КиБ', 'МиБ', 'ГиБ', 'ТиБ'];
const formatNumber = new Intl.NumberFormat('ru-RU', {
  maximumFractionDigits: 1,
});
const formatDate = new Intl.DateTimeFormat('ru-RU', {
  day: 'numeric',
  month: 'long',
  timeZone: 'UTC',
});

export function dayLabel(day: string) {
  return formatDate.format(new Date(`2000-${day}T00:00:00Z`));
}

function formatBytes(bytes: number) {
  let unit = 0;
  while (bytes >= 1024 && unit < units.length - 1) {
    bytes /= 1024;
    unit++;
  }
  return `${formatNumber.format(bytes)} ${units[unit]}`;
}

export function renderCalendar(
  days: ReadonlyMap<string, DayStats>,
  month: number,
  today: Date,
) {
  const prefix = `${two(month)}-`;
  const year = today.getFullYear();
  const firstDay = new Date(year, month - 1, 1);
  const daysInMonth = new Date(year, month, 0).getDate();
  const offset = (firstDay.getDay() + 6) % 7;
  const peak = Math.max(
    1,
    ...[...days]
      .filter(([day]) => day.startsWith(prefix))
      .map(([, stats]) => stats.bytes),
  );
  const link = (
    day: string,
    label: string,
    stats: DayStats,
    current = false,
  ) => {
    const heat = Math.round(Math.sqrt(stats.bytes / peak) * 28);
    return `<a class="media-day" href="/media?day=${day}" style="--media-heat:${heat}%"${current ? ' aria-current="date"' : ''}>
      <strong>${label}</strong><small>${formatNumber.format(stats.count)} шт. · ${formatBytes(stats.bytes)}</small></a>`;
  };
  const months = MONTHS.map(
    (name, i) =>
      `<a class="media-month" href="/media/calendar?month=${i + 1}"${i + 1 === month ? ' aria-current="page"' : ''}>${name}</a>`,
  ).join('');
  const calendarDays = Array.from({ length: daysInMonth }, (_, i) => {
    const number = i + 1;
    const day = `${prefix}${two(number)}`;
    const stats = days.get(day);
    const current =
      month === today.getMonth() + 1 && number === today.getDate();
    return stats
      ? link(day, String(number), stats, current)
      : `<div class="media-day empty"${current ? ' aria-current="date"' : ''}>${number}</div>`;
  }).join('');
  const leapDay =
    month === 2 && daysInMonth === 28 ? days.get('02-29') : undefined;
  return `<section class="editor-card" aria-label="Календарь медиа">
    <nav class="media-filters media-months" aria-label="Месяцы">${months}</nav>
    <div class="media-filters media-calendar-nav">
      <a class="ghost-btn icon-btn" href="/media/calendar?month=${month === 1 ? 12 : month - 1}" aria-label="Предыдущий месяц">←</a>
      <h2 class="media-section-title">${MONTHS[month - 1]}</h2>
      <a class="ghost-btn icon-btn" href="/media/calendar?month=${month === 12 ? 1 : month + 1}" aria-label="Следующий месяц">→</a>
    </div>
    <p>В каждой ячейке — файлы за этот день по всем годам. Цвет показывает объём за день.</p>
    <div class="media-calendar-grid">
      ${WEEKDAYS.map((day) => `<span class="media-weekday">${day}</span>`).join('')}
      ${'<div aria-hidden="true"></div>'.repeat(offset)}
      ${calendarDays}
    </div>
    ${leapDay ? `<div class="media-leap-day">${link('02-29', '29 февраля', leapDay)}</div>` : ''}
  </section>`;
}
