import { useMutation, useQuery, useQueryClient, type QueryKey } from "@tanstack/react-query";
import { toast } from "@/lib/notes";
import { supabase } from "@/integrations/supabase/client";

/** Run a Supabase query builder and unwrap { data, error }. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function run<T = any>(q: PromiseLike<{ data: T | null; error: { message: string } | null }>): Promise<T> {
  const { data, error } = await q;
  if (error) throw new Error(error.message);
  return data as T;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function useRows<T = any>(key: QueryKey, fn: () => PromiseLike<{ data: T | null; error: { message: string } | null }>, enabled = true) {
  return useQuery({ queryKey: key, queryFn: () => run<T>(fn()), enabled });
}

/** Mutation that toasts errors and invalidates the given query prefixes on success. */
export function useSave<V>(fn: (v: V) => Promise<unknown>, invalidate: string[], success?: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: () => {
      invalidate.forEach((k) => qc.invalidateQueries({ queryKey: [k] }));
      if (success) toast.success(success);
    },
    onError: (e: Error) => toast.error(e.message),
  });
}

export { supabase };
