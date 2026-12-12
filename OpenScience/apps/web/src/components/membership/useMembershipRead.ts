import { useEffect, useState } from "react";
import { webErrorMessage } from "@/lib/apiClient";

/** A refresh keeps the last verified value; a failed first read never becomes zero. */
export function useMembershipRead<T>(load: (signal: AbortSignal) => Promise<T>, revision: number) {
  const [state, setState] = useState<{ data: T | null; loading: boolean; error: string | null; failure: unknown }>({ data: null, loading: true, error: null, failure: null });
  useEffect(() => {
    const controller = new AbortController();
    setState(previous => ({ ...previous, loading: true, error: null, failure: null }));
    void load(controller.signal).then(data => {
      if (!controller.signal.aborted) setState({ data, loading: false, error: null, failure: null });
    }, error => {
      if (!controller.signal.aborted) setState(previous => ({ ...previous, loading: false, error: webErrorMessage(error), failure: error }));
    });
    return () => controller.abort();
  }, [load, revision]);
  return state;
}
