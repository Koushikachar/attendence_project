// npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import { windows, workDate, dayStatus, outAbs } from './rules.ts';
const times = { in_from: '09:00', in_to: '10:00', out_from: '18:00', out_to: '19:00' };
const day = windows(null, times), night = windows({ start_time: '22:00', end_time: '06:00' }, times);
const at = (s: string) => new Date(s), D = '2026-12-14', st = (check_in: string | null, check_out: string | null, w = day, now = '2026-12-16T12:00', x: { early_status?: string } = {}) => dayStatus({ check_in, check_out, ...x }, D, at(now), w);

test('day: windows decide full or half', () => {
  assert.equal(st('09:00', '18:00'), 'present'); assert.equal(st('10:00', '19:00'), 'present'); assert.equal(st('08:40', '21:00'), 'present');
  assert.equal(st('10:01', '18:30'), 'half'); assert.equal(st('09:30', '17:59'), 'half'); assert.equal(st('09:30', null), 'half');
  assert.equal(st('09:30', '15:00', day, undefined, { early_status: 'approved' }), 'present');
  assert.equal(st('09:30', '15:00', day, undefined, { early_status: 'rejected' }), 'half');
});
test('today: pending, then absent, present while working', () => {
  assert.equal(dayStatus(null, D, at(D + 'T10:00'), day), 'pending'); assert.equal(dayStatus(null, D, at(D + 'T10:01'), day), 'absent');
  assert.equal(st('09:30', null, day, D + 'T15:00'), 'present');
});
test('night shift belongs to the day it starts', () => {
  assert.equal(workDate(at('2026-12-15T06:10'), night), D); assert.equal(workDate(at('2026-12-14T21:50'), night), D); assert.equal(workDate(at('2026-12-15T06:10'), day), '2026-12-15');
  assert.equal(st('22:10', '06:10', night), 'present'); assert.equal(st('00:30', '06:10', night), 'half'); assert.equal(st('22:10', '05:00', night), 'half');
  assert.equal(st('22:10', null, night, '2026-12-15T03:00'), 'present');
  assert.equal(outAbs('22:10', '07:30', night) - night.outTo, 30); // overtime minutes
});
