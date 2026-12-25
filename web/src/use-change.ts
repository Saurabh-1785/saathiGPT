// Everything a user can do in one chat goes through here. While one change runs, every other button of
// the chat is disabled; afterwards, also after a refusal, the chat is loaded again.
import { useIsMutating, useMutation, useQueryClient } from '@tanstack/react-query';

const keyOf = (chatId: string) => ['change', chatId];

export function useChange<Input, Output>(chatId: string, work: (input: Input) => Promise<Output>, onSuccess?: (output: Output) => void) {
  const queries = useQueryClient();
  return useMutation({
    mutationKey: keyOf(chatId),
    mutationFn: work,
    onSuccess: (output) => onSuccess?.(output),
    onSettled: () => Promise.all([queries.invalidateQueries({ queryKey: ['chat', chatId] }), queries.invalidateQueries({ queryKey: ['timeline'] })]),
  });
}

export const useChanging = (chatId: string): boolean => useIsMutating({ mutationKey: keyOf(chatId) }) > 0;
