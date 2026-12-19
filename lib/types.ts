// Shapes shared by the server (lib/api.ts) and the screens (components/App.tsx).
export type Role = 'admin' | 'manager' | 'worker';
export type Priority = 'urgent' | 'very_important' | 'important' | 'less_important' | 'optional';
export type TaskStatus = 'open' | 'submitted' | 'done' | 'not_done';
export type DayStatus = 'present' | 'half' | 'leave' | 'absent' | 'pending';
export type Decision = 'pending' | 'approved' | 'rejected';
export type Freq = 'daily' | 'weekly' | 'monthly';

export interface Department { id: number; name: string }
export interface Shift { id: number; name: string; start_time: string; end_time: string }
export interface SessionUser { department?:string; hr: boolean; remote: boolean; id: number; name: string; username: string; role: Role; dept_id: number | null }
/** Check-in and check-out windows, "HH:MM". */
export interface Times { in_from: string; in_to: string; out_from: string; out_to: string }
export interface Me extends SessionUser { finance:boolean; marketing:boolean; technology:boolean; config: Times & { reportDue:string;focusMinutes:number;priorityLimit:number;locationRequired:boolean;strict: boolean; gps: boolean } }
export interface UserInfo extends SessionUser { salary: number; shift_id: number | null; phone: string | null }
export interface Meta { departments: Department[]; shifts: Shift[]; users: UserInfo[] }

/** A saved GPS point: accuracy and distance from the office in metres. */
export interface Place { lat: number; lng: number; acc: number | null; dist: number | null }
export interface Places { in_loc?: Place | null; out_loc?: Place | null }
export interface TodayRow extends Places {
  id: number; date: string; name: string; dept_id: number | null; phone?: string | null;
  check_in: string | null; check_out: string | null; selfie: boolean; online: boolean;
  early: { status: Decision; reason: string | null } | null; status: DayStatus | 'holiday';
}
export interface DayRow extends Places {
  date: string; check_in: string | null; check_out: string | null; selfie: boolean; status: DayStatus | 'holiday'; no_checkout: boolean;
}

/** Attendance counted over a period. */
export interface Summary { present: number; half: number; leave: number; absent: number; holidays: number; working: number; no_checkout: number; ot_hours: number; payable: number }
export interface ReportRow extends Summary { id: number; name: string; dept_id: number | null; salary?: number; ot_pay?: number; pay?: number }
export interface Report { from: string; to: string; days: number; rows: ReportRow[] }
export interface OverviewRow extends Pick<Summary, 'present' | 'half' | 'leave' | 'absent' | 'working' | 'ot_hours' | 'payable'> {
  id: number; name: string; dept_id: number | null; tasks: Record<TaskStatus | 'overdue', number>;
}
export type Period = 'day' | 'week' | 'month';
export interface Overview { period: Period; from: string; to: string; rows: OverviewRow[] }
export interface PerformanceRow { id: number; name: string; dept_id: number | null; att: number | null; tasks: number | null; task_total: number; task_done: number; score: number | null; rank: number | null }
export interface Performance { from: string; to: string; rows: PerformanceRow[] }

export interface AssignmentResource {output?:boolean;author?:string;id:number;name:string;url:string|null;mime:string|null;size:number}
export interface Goal { priority:Priority;canShare?:boolean; resources?:AssignmentResource[]; project:string|null; instructions:string; names:string[]; project_id: number | null; id: number; dept_id: number; title: string; start_date: string; end_date: string; dept: string; total: number; done: number; submitted: number; not_done: number }
export interface Task { canShare?:boolean; resources?:AssignmentResource[]; instructions:string; project_id:number|null; business_id:number|null; vertical_id:number|null; company:string|null; area:string|null; project:string|null; team:string[]; id: number; dept_id: number; goal_id: number | null; title: string; assignee_id: number; priority: Priority; due: string | null; status: TaskStatus; note: string | null; updated: string | null; has_proof: boolean; assignee: string; dept: string; goal: string | null }
export interface Recurring { goal_id:number|null; instructions:string; id: number; dept_id: number; title: string; assignee_id: number; priority: Priority; freq: Freq; dow: number | null; dom: number | null; created_by: number | null; assignee: string; dept: string }

export interface LeaveRequest { id: number; user_id: number; person: string; dept_id: number | null; from_date: string; to_date: string; days: number; type: 'paid' | 'unpaid'; reason: string | null; status: Decision | 'cancelled'; used: number }
export interface Leaves { allowance: number; left: number; rows: LeaveRequest[] }
export interface Adjustment { id: number; user_id: number; person: string; month: string; amount: number; kind: 'advance' | 'deduction'; note: string | null }
export interface Payslip extends Summary {
  month: string; name: string; role: Role; hr: boolean; dept?: string; salary: number; monthWork: number;
  base: number; ot_pay: number; gross: number; pf: number; esi: number; tds: number; pt: number;
  adj: Pick<Adjustment, 'id' | 'kind' | 'amount' | 'note'>[]; net: number; partial: boolean;
}

export interface Notice { created_by:number|null; id: number; text: string; pinned: number; author: string | null; created: string }
export interface Notifications { unread: number; rows: { id: number; text: string; is_read: boolean; ts: number }[] }
export interface DbInfo { engine: string; size_mb: number; counts: Record<string, number>; where: string }

export type ItemKind = 'plan' | 'invoice' | 'leave' | 'notification' | 'task' | 'goal' | 'recurring' | 'notice' | 'shift' | 'adjustment' | 'department' | 'user';
export interface Trashed { trash_id: number; label: string }
