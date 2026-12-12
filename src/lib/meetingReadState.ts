export type MeetingUpdateKind = 'minutes' | 'materials' | 'summary';

export interface MeetingUpdate {
  kind: MeetingUpdateKind;
  detectedAt: string;
  revision: string;
}

export interface ReadTrackableMeeting {
  id: string;
  latestUpdate?: MeetingUpdate | null;
}

export interface MeetingReadState {
  ids: Set<string>;
  revisions: Record<string, string>;
}

export const READ_KEY = 'aramashi:reads:v1';
export const LEGACY_READ_KEY = 'mitooshi:reads:v1';
export const READ_REV_KEY = 'aramashi:read-revs:v1';
// Legacy read entries (saved before revision tracking) only resurface for meaningful updates detected on/after this date.
export const REV_TRACKING_SINCE = '2026-12-12';

const UPDATE_KIND_LABELS: Record<MeetingUpdateKind, string> = {
  minutes: '議事録追加',
  materials: '資料更新',
  summary: '要点更新',
};

export function getMeetingRevision(m: ReadTrackableMeeting | null | undefined): string {
  return m?.latestUpdate?.revision || '';
}

export function loadReadState(): MeetingReadState {
  let rawIds: string[] = [];
  let rawRevs: Record<string, string> = {};
  try {
    let s = localStorage.getItem(READ_KEY);
    if (s === null) {
      s = localStorage.getItem(LEGACY_READ_KEY);
      if (s !== null) {
        localStorage.setItem(READ_KEY, s);
        localStorage.removeItem(LEGACY_READ_KEY);
      }
    }
    const parsed = s ? JSON.parse(s) : [];
    if (Array.isArray(parsed)) rawIds = parsed.filter((x): x is string => typeof x === 'string');
  } catch {
    rawIds = [];
  }
  try {
    const rs = localStorage.getItem(READ_REV_KEY);
    const parsed = rs ? JSON.parse(rs) : {};
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      rawRevs = parsed as Record<string, string>;
    }
  } catch {
    rawRevs = {};
  }
  return {
    ids: new Set<string>(rawIds),
    revisions: rawRevs,
  };
}

export function saveReadState(state: MeetingReadState): void {
  try {
    localStorage.setItem(READ_KEY, JSON.stringify(Array.from(state.ids)));
    localStorage.setItem(READ_REV_KEY, JSON.stringify(state.revisions));
  } catch {
    // Ignore storage quota/privacy errors
  }
}

export function hasUnseenUpdateAfterRead(m: ReadTrackableMeeting, state: MeetingReadState): boolean {
  if (!state.ids.has(m.id)) return false;
  const upd = m.latestUpdate;
  if (!upd || !upd.revision) return false;

  if (Object.prototype.hasOwnProperty.call(state.revisions, m.id)) {
    return state.revisions[m.id] !== upd.revision;
  }

  // Legacy read record: only resurface for updates detected on/after rollout date
  const detectedDay = (upd.detectedAt || '').slice(0, 10);
  return Boolean(detectedDay && detectedDay >= REV_TRACKING_SINCE);
}

export function isMeetingRead(m: ReadTrackableMeeting, state: MeetingReadState): boolean {
  if (!state.ids.has(m.id)) return false;
  return !hasUnseenUpdateAfterRead(m, state);
}

export function getMeetingReupdateLabel(m: ReadTrackableMeeting, state: MeetingReadState): string | null {
  if (!hasUnseenUpdateAfterRead(m, state)) return null;
  const kind = m.latestUpdate?.kind;
  return kind ? UPDATE_KIND_LABELS[kind] || null : null;
}

export function markMeetingRead(m: ReadTrackableMeeting, state: MeetingReadState): void {
  state.ids.add(m.id);
  state.revisions[m.id] = getMeetingRevision(m);
  saveReadState(state);
}

export function unmarkMeetingRead(meetingId: string, state: MeetingReadState): void {
  state.ids.delete(meetingId);
  delete state.revisions[meetingId];
  saveReadState(state);
}

export function buildEffectiveReadSet(meetings: ReadTrackableMeeting[], state: MeetingReadState): Set<string> {
  const effective = new Set<string>(state.ids);
  for (const m of meetings) {
    if (hasUnseenUpdateAfterRead(m, state)) {
      effective.delete(m.id);
    }
  }
  return effective;
}
