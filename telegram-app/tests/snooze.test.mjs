import assert from 'node:assert/strict';
import test from 'node:test';
import { snoozeGroups, snoozeDate } from '../src/snooze.ts';
test('all 16 presets have stable unique ids and future return dates', () => {
  const presets = snoozeGroups.flatMap(g => g.options.map(o => o[0]));
  assert.equal(presets.length, 16); assert.equal(new Set(presets).size, 16);
  for (const time of ['2026-12-14T23:59:59Z', '2026-03-28T22:00:00Z', '2026-10-24T22:00:00Z']) {
    for (const preset of presets) assert.ok(snoozeDate(preset, new Date(time)) > new Date(time), preset);
  }
});
test('elapsed hours keep elapsed duration across DST and midnight', () => {
  const now = new Date('2026-03-29T00:30:00Z');
  for (const [preset, hours] of [['SNOOZE_HOUR', 1], ['SNOOZE_HOURS_2', 2], ['SNOOZE_HOURS_4', 4]])
    assert.equal(snoozeDate(preset, now).getTime() - now.getTime(), hours * 3600000);
});
test('day presets match the API at 09:00 UTC', () => {
  const now = new Date('2026-07-31T20:15:00Z');
  for (const [preset, day] of [['SNOOZE_TOMORROW', '2026-08-01'], ['SNOOZE_DAYS_2', '2026-08-02'], ['SNOOZE_DAYS_7', '2026-08-07'], ['SNOOZE_DAYS_14', '2026-08-14'], ['SNOOZE_DAYS_30', '2026-08-30']])
    assert.equal(snoozeDate(preset, now).toISOString(), `${day}T09:00:00.000Z`);
});
test('weekday can be today before the morning, otherwise the next week', () => {
  assert.equal(snoozeDate('SNOOZE_MONDAY', new Date('2026-08-03T08:15:00Z')).toISOString(), '2026-08-03T09:00:00.000Z');
  assert.equal(snoozeDate('SNOOZE_MONDAY', new Date('2026-08-03T09:00:00Z')).toISOString(), '2026-08-10T09:00:00.000Z');
});
test('evenings follow Berlin summer/winter time including the next-day DST boundary', () => {
  for (const [now, expected] of [
    ['2026-08-06T10:00:00Z', '2026-08-06T18:00:00.000Z'], ['2026-08-06T18:30:00Z', '2026-08-07T18:00:00.000Z'],
    ['2026-01-15T10:00:00Z', '2026-01-15T19:00:00.000Z'], ['2026-03-28T22:00:00Z', '2026-03-29T18:00:00.000Z'],
    ['2026-10-24T22:00:00Z', '2026-10-25T19:00:00.000Z'],
  ]) assert.equal(snoozeDate('SNOOZE_EVENING', new Date(now)).toISOString(), expected);
});
