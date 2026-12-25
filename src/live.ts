// In-memory version numbers (section 3.1, step 7). For each chat, the highest message seq this app
// has saved or read. The chat page checks for new messages every 3 seconds; when it already has
// this seq, the answer comes from here and the database is not touched (rule 9).
//
// A seq only goes up. It may be noted before its transaction commits; a reader then sees it is
// behind, asks the database, and asks again on the next check until the row is there.

import { now } from './clock.ts';

const MAX_CHATS = 20_000;
const lastSeqs = new Map<string, number>();
// Who writes in the chat now, for the page's header. The engine notes it at every takeover, hand-back
// and close, so the page shows the change at its next check, also with no new message.
export type Writer = 'bot' | 'team';
const writers = new Map<string, Writer>();

export function noteSeq(conversationId: string, seq: number): void {
  const known = lastSeqs.get(conversationId);
  if (known !== undefined && known >= seq) return;
  lastSeqs.delete(conversationId);
  lastSeqs.set(conversationId, seq);
  if (lastSeqs.size > MAX_CHATS) lastSeqs.delete(lastSeqs.keys().next().value!);
}

// Undefined when this app has not seen the chat since it started.
export function lastSeq(conversationId: string): number | undefined {
  return lastSeqs.get(conversationId);
}

export function noteWriter(conversationId: string, writer: Writer): void {
  writers.delete(conversationId);
  writers.set(conversationId, writer);
  if (writers.size > MAX_CHATS) writers.delete(writers.keys().next().value!);
}

export function lastWriter(conversationId: string): Writer | undefined {
  return writers.get(conversationId);
}

// The console's version (section 9.7): any change in the database gives a new number, and an open
// console loads its data again only then. It starts at the time of the start, so a restart is a change too.
let version = 0;

export function noteChange(): void {
  version = currentVersion() + 1;
}

export function currentVersion(): number {
  version ||= now().getTime();
  return version;
}

// Reads something once per version and keeps the answer until the version changes, so a page that only
// waits never touches the database (rule 9). A failed read is tried again at the next call.
export function perVersion<T>(read: () => Promise<T>): () => Promise<T> {
  let kept: { version: number; answer: Promise<T> } | null = null;
  return () => {
    const current = currentVersion();
    if (kept?.version !== current) {
      const mine = { version: current, answer: read() };
      kept = mine;
      mine.answer.catch(() => {
        if (kept === mine) kept = null;
      });
    }
    return kept!.answer;
  };
}
