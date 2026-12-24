// Conversation states and every allowed move (sections 5.1 and 5.2). Any other move is a bug.

export const STATES = [
  'opening_sent', 'reminded', 'collecting', 'confirming', 'writing', 'write_pending',
  'offering_slot', 'resolved', 'needs_human', 'closed', 'opted_out',
] as const;
export type State = (typeof STATES)[number];
type From = State | 'none';

const MOVES: Record<From, State[]> = {
  none: ['opening_sent', 'opted_out', 'resolved'], // rows 1 to 3
  opening_sent: ['reminded', 'collecting', 'confirming'], // 4, 6, 7
  reminded: ['needs_human', 'collecting', 'confirming'], // 5, 6, 7
  collecting: ['collecting', 'confirming', 'needs_human'], // 8 to 13
  confirming: ['confirming', 'collecting', 'writing', 'needs_human'], // 12 to 17
  writing: ['resolved', 'offering_slot', 'write_pending', 'collecting', 'needs_human'], // 18 to 22
  write_pending: ['resolved', 'offering_slot', 'needs_human'], // 22 to 24
  offering_slot: ['confirming', 'collecting', 'resolved'], // 25, 26
  resolved: ['resolved', 'confirming', 'collecting', 'needs_human'], // 27 to 29
  needs_human: ['collecting', 'confirming', 'needs_human', 'writing', 'closed', 'offering_slot', 'resolved'], // 30 to 34
  closed: ['collecting', 'confirming', 'closed'], // 36, 37
  opted_out: [], // final
};

// Rows 35 and 38: abuse or a request for a person, from almost any state.
const NOT_FROM_WRITING: State[] = ['opted_out', 'writing', 'write_pending'];

export function canMove(from: From, to: State, reason?: string): boolean {
  if (from === 'opted_out') return false;
  if (to === 'opted_out') return from !== 'none' || MOVES.none.includes(to); // row 39
  if (from === 'none') return MOVES.none.includes(to);
  // Rows 32 and 33. A person can take over a chat in any state, so both start from any state.
  if (reason === 'ops_action') return to === 'writing' && !NOT_FROM_WRITING.includes(from);
  if (reason === 'hand_back') return to === 'collecting' || to === 'write_pending' || to === 'resolved';
  if (to === 'closed' && reason === 'superseded') return true; // row 40
  if (to === 'closed' && !NOT_FROM_WRITING.includes(from)) return true; // row 35
  if (to === 'needs_human') return true; // rows 22, 24, 38
  return MOVES[from].includes(to);
}

export function assertMove(from: From, to: State, reason?: string): void {
  if (!canMove(from, to, reason)) throw new Error(`conversation move ${from} -> ${to} is not allowed`);
}
