// A person who writes "I will book Monday" has booked nothing: only an action changes the TMS. So the page
// says it at the reply box, and asks before that person leaves the chat with nothing changed.
import type { Detail } from './ops-api.ts';

type Held = Pick<Detail, 'mode' | 'held_by_me' | 'holder' | 'unchanged_since_takeover' | 'booking'>;

// Null: nothing to ask.
export function leaveQuestion(chat: Held, action: 'Hand back' | 'Close the chat'): string | null {
  if (chat.mode !== 'human' || !chat.unchanged_since_takeover) return null;
  return `Nothing has been changed in the TMS since ${chat.held_by_me ? 'you' : chat.holder} took over. ${action} anyway?`;
}

export const needsActionHint = (chat: Held): string | null =>
  chat.held_by_me && !chat.booking ? 'Your message does not book anything. Use the actions on the right.' : null;
