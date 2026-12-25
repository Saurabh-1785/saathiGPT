// The chat and the timeline run oldest first, so the newest line is at the end. Goes there when the
// column is first seen and when a line is added.
import { useEffect, useRef } from 'react';

export function useScrolledToEnd<E extends HTMLElement>(lines: number, visible: boolean) {
  const box = useRef<E>(null);
  useEffect(() => {
    if (visible && lines) box.current?.scrollTo({ top: box.current.scrollHeight });
  }, [lines, visible]);
  return box;
}
