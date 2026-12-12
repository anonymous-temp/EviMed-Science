import { useState } from "react";
import type { FrontierMedia } from "@/lib/frontierClient";

/** Use API images once per candidate set or refreshed content version; an error alone never starts a retry. */
export function useFrontierImage(thumb?: FrontierMedia | null, media: readonly FrontierMedia[] = [], version?: string | null) {
  const candidates = [thumb, ...media].filter((image): image is FrontierMedia => Boolean(image));
  const scope = JSON.stringify([version ?? null, candidates.map((image) => image.url)]);
  const [failures, setFailures] = useState<{ scope: string; urls: string[] }>({ scope, urls: [] });
  const failed = failures.scope === scope ? failures.urls : [];
  const picture = candidates.find((image) => !failed.includes(image.url)) ?? null;
  const onError = () => {
    if (picture) setFailures((previous) => {
      const urls = previous.scope === scope ? previous.urls : [];
      return { scope, urls: urls.includes(picture.url) ? urls : [...urls, picture.url] };
    });
  };
  return { picture, onError };
}
