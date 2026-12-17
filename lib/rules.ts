// Attendance rules, pure functions (tested in rules.test.mts).
import type { DayStatus, Shift, Times } from './types.ts';

/** Minutes from midnight of the day the shift starts, so after midnight is 1440+. */
export interface Windows { inFrom: number; inTo: number; outFrom: number; outTo: number }
/** The parts of an attendance row the rules look at. */
export interface AttendanceTimes { manual?: DayStatus | null; check_in: string | null; check_out: string | null; leave?: string | null; early_status?: string | null }

export const pad = (n: number) => String(n).padStart(2, '0');
export const ymd = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const hm = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
export const mins = (t: string) => +t.slice(0, 2) * 60 + +t.slice(3, 5);
export const hhmm = (m: number) => `${pad(Math.floor(m / 60) % 24)}:${pad(m % 60)}`;

// Full day = check in by the end of the check-in window AND check out inside or after the check-out window.
// `times` are the company defaults (Setup). A shift moves both windows: start → +1h, end → +1h.
export function windows(shift: Pick<Shift, 'start_time' | 'end_time'> | null | undefined, times: Times): Windows {
  if (!shift) return { inFrom: mins(times.in_from), inTo: mins(times.in_to), outFrom: mins(times.out_from), outTo: mins(times.out_to) };
  const st = mins(shift.start_time), en = mins(shift.end_time) + (mins(shift.end_time) <= mins(shift.start_time) ? 1440 : 0);
  return { inFrom: st, inTo: st + 60, outFrom: en, outTo: en + 60 };
}

// A night shift still belongs to yesterday until 4 hours after its check-out window (never past its next start).
const tail = (w: Windows) => w.outTo > 1440 ? Math.min(w.outTo - 1440 + 240, w.inFrom - 60) : -1;
export function workDate(now: Date, w: Windows) {
  if (mins(hm(now)) > tail(w)) return ymd(now);
  const y = new Date(now); y.setDate(y.getDate() - 1); return ymd(y);
}
const inAbs = (checkIn: string, w: Windows) => { const m = mins(checkIn); return m <= tail(w) ? m + 1440 : m; };
export const outAbs = (checkIn: string, checkOut: string, w: Windows) => { const o = mins(checkOut); return o < inAbs(checkIn, w) ? o + 1440 : o; };

// Absent is derived, never stored.
export function dayStatus(rec: AttendanceTimes | null | undefined, date: string, now: Date, w: Windows): DayStatus {
  if (rec?.manual && !rec.leave) return rec.manual;
  if (rec?.leave) return rec.leave === 'paid' ? 'leave' : 'absent';
  const today = workDate(now, w);
  if (rec?.check_in) {
    if (inAbs(rec.check_in, w) > w.inTo) return 'half';                                                                             // came after the check-in window
    if (rec.check_out) return outAbs(rec.check_in, rec.check_out, w) < w.outFrom && rec.early_status !== 'approved' ? 'half' : 'present'; // left early without permission
    return date < today ? 'half' : 'present';                                                                                       // never checked out
  }
  const nowAbs = mins(hm(now)) + (today < ymd(now) ? 1440 : 0);
  return date < today || (date === today && nowAbs > w.inTo) ? 'absent' : 'pending';
}
