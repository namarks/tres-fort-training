/** Shared wire types. Only the two participants see a pairing. */
export interface BuddySettings {
  missed: boolean;
  upcoming: boolean;
  finished: boolean;
  names: boolean;
  hour: number;
}

export const DEFAULT_BUDDY_SETTINGS: BuddySettings = {
  missed: true, upcoming: true, finished: false, names: true, hour: 8,
};
/** The hours a member can choose. A morning alert lasts only for its own day,
 * and quiet hours hold anything from 9 PM until the next one, so a later hour
 * would rarely reach anybody. A later hour saved before stays selectable. */
export const buddyHours = (saved: number): number[] =>
  Array.from({ length: 24 }, (_, hour) => hour).filter(hour => hour <= 20 || hour === saved);
export const BUDDY_NUDGES = ['You got this', 'Go do it today', 'Want company?'] as const;
export const BUDDY_REPLIES = ['On it', 'Not today'] as const;
export type BuddyNudge = typeof BUDDY_NUDGES[number];
export type BuddyReply = typeof BUDDY_REPLIES[number];
export type BuddyEventKind = 'request' | 'accepted' | 'declined' | 'ended' | 'ask' | 'nudge' | 'reply'
  | 'missed' | 'skipped' | 'upcoming' | 'missed_upcoming' | 'finished';

export interface BuddyDay {
  status: 'planned' | 'rest' | 'done' | 'skipped' | 'missed' | 'silent';
  name: string | null;
}
export interface BuddyCalendar {
  date: string;
  hour: number;
  planned: number;
  done: number;
  today: BuddyDay;
  yesterday: BuddyDay;
}

export interface BuddyCandidate {
  id: string;
  name: string;
  groups: string[];
}
export interface BuddyPair {
  id: string;
  /** Mutual requests have a shared ID on both directions after confirmation. */
  connection_id?: string | null;
  /** member = I asked them to support me. buddy = I support them. */
  role: 'member' | 'buddy';
  status: 'pending' | 'active';
  name: string;
  settings: BuddySettings;
  calendar: Omit<BuddyCalendar, 'hour'> | null;
  asked_today: boolean;
  nudges_today: number;
}
export interface BuddyUpdate {
  id: string;
  pair_id: string;
  name: string;
  day: string;
  kind: BuddyEventKind;
  created_at: number;
  message: BuddyNudge | BuddyReply | null;
  reply: BuddyReply | null;
}
export interface BuddyInvite {
  id: string;
  code: string;
  expires_at: number;
}
export interface BuddyState {
  /** Only this account's current one-use code. */
  invite?: BuddyInvite | null;
  candidates: BuddyCandidate[];
  pairs: BuddyPair[];
  /** Recent events received by this account, newest first. */
  updates: BuddyUpdate[];
}

/** The id is a fresh client UUID per intent, reused only for an exact retry. */
export type BuddyAction = { id: string } & (
  | { action: 'invite' }
  | { action: 'revoke_invite'; invite_id: string }
  | { action: 'connect'; code: string; settings: BuddySettings }
  | { action: 'confirm'; pair_id: string; settings: BuddySettings }
  | { action: 'request'; buddy_id: string; settings: BuddySettings }
  | { action: 'accept' | 'decline' | 'cancel' | 'end'; pair_id: string }
  | { action: 'settings'; pair_id: string; expected: BuddySettings; settings: BuddySettings }
  | { action: 'ask'; pair_id: string; day: string }
  | { action: 'nudge'; pair_id: string; day: string; message: BuddyNudge }
  | { action: 'reply'; pair_id: string; nudge_id: string; day: string; message: BuddyReply }
);

const uuid = (value: unknown) => typeof value === 'string'
  && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);

export const formatBuddyInviteCode = (code: string) => code.match(/.{1,4}/g)?.join('-') ?? '';

/** The link a member shares. The code follows the `#`, which browsers and link
 * previews never send, so it stays out of every server's logs. App Store
 * versions before 1.2 claim tresfort.app links but can't open an invite, so the
 * link uses the web app's host, where they open web/public/buddy.html instead.
 * That page, the web app and BuddyInvite in Swift read the same form. */
export const buddyInviteLink = (code: string) => 'https://app.tresfort.app/buddy#' + formatBuddyInviteCode(code);

export const isBuddyInviteCode = (value: unknown): value is string =>
  typeof value === 'string' && /^[0-9A-F]{16}$/.test(value);

export function isBuddySettings(input: unknown): input is BuddySettings {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return false;
  const values = input as Record<string, unknown>;
  return Object.keys(values).length === 5
    && ['missed', 'upcoming', 'finished', 'names'].every(key => typeof values[key] === 'boolean')
    && typeof values.hour === 'number' && Number.isInteger(values.hour) && values.hour >= 0 && values.hour <= 23;
}

/** Closed set of actions. Participant roles, recipients and dates come from the server. */
export function isBuddyAction(b: Record<string, unknown>): b is BuddyAction {
  if (!uuid(b.id)) return false;
  const only = (...keys: string[]) => Object.keys(b).every(key => ['id', 'action', ...keys].includes(key));
  if (b.action === 'invite') return only();
  if (b.action === 'revoke_invite') return only('invite_id') && uuid(b.invite_id);
  if (b.action === 'connect') return only('code', 'settings') && isBuddyInviteCode(b.code) && isBuddySettings(b.settings);
  if (b.action === 'request') {
    return only('buddy_id', 'settings') && typeof b.buddy_id === 'string' && /^[\w-]{1,128}$/.test(b.buddy_id)
      && isBuddySettings(b.settings);
  }
  if (!uuid(b.pair_id)) return false;
  switch (b.action) {
    case 'confirm': return only('pair_id', 'settings') && isBuddySettings(b.settings);
    case 'accept': case 'decline': case 'cancel': case 'end': return only('pair_id');
    case 'settings': return only('pair_id', 'settings', 'expected') && isBuddySettings(b.settings) && isBuddySettings(b.expected);
  }
  // The service checks the actual civil date against the member's time zone.
  if (typeof b.day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(b.day)) return false;
  switch (b.action) {
    case 'ask': return only('pair_id', 'day');
    case 'nudge': return only('pair_id', 'day', 'message') && BUDDY_NUDGES.some(text => text === b.message);
    case 'reply': return only('pair_id', 'day', 'nudge_id', 'message') && uuid(b.nudge_id)
      && BUDDY_REPLIES.some(text => text === b.message);
    default: return false;
  }
}
