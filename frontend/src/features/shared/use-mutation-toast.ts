'use client';

import { useMutation, useQueryClient, type QueryKey } from '@tanstack/react-query';
import { useToast } from '@/components/ui/toast';
import { errorMessage } from '@/lib/api-error';

/**
 * Mutation that invalidates the given query roots on success and reports the outcome as a toast.
 * Errors are re-thrown to the caller (forms map field errors; dialogs stay open).
 */
export function useMutationToast<TVars, TResult>(opts: {
  mutationFn: (vars: TVars) => Promise<TResult>;
  invalidate: QueryKey[];
  success?: string | ((result: TResult) => string);
  errorTitle?: string;
  /** Forms show their own error banner; set false to skip the toast. */
  toastErrors?: boolean;
}) {
  const qc = useQueryClient();
  const toast = useToast();
  return useMutation({
    mutationFn: opts.mutationFn,
    onSuccess: async (result) => {
      await Promise.all(opts.invalidate.map((queryKey) => qc.invalidateQueries({ queryKey })));
      if (opts.success) toast.success(typeof opts.success === 'function' ? opts.success(result) : opts.success);
    },
    onError: (err) => {
      if (opts.toastErrors !== false) toast.error(opts.errorTitle ?? 'Action failed', errorMessage(err));
    },
  });
}
