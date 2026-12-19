import { useEffect, useState } from "react";
import type { Fix } from "yellowmist";
import { yellowmist } from "./yellowmist";

export type ModelState = { state: "loading" } | { state: "ready" } | { state: "error"; message: string };

/** Download and load the autocorrect model for `lang` in the worker. */
export function useAutocorrectModel(lang: string): ModelState {
  const [s, setS] = useState<ModelState>({ state: "loading" });
  useEffect(() => {
    let live = true;
    setS({ state: "loading" });
    yellowmist().preload("mend", { lang }).then(
      () => live && setS({ state: "ready" }),
      (e: Error) => live && setS({ state: "error", message: e.message }),
    );
    return () => { live = false; };
  }, [lang]);
  return s;
}

/** The fixes for `text`, checked in the worker once typing stops for `delay` ms. `again` re-checks when it changes. */
export function useFixes(text: string, lang: string, ready: boolean, again = 0, delay = 500) {
  const [fixes, setFixes] = useState<Fix[]>([]);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!ready || !text.trim()) { setFixes([]); return; }
    let live = true;                       // an answer for older text is dropped
    const t = setTimeout(() => {
      yellowmist().check(text, lang).then(
        (f) => { if (live) { setFixes(f); setError(null); } },
        (e: Error) => { if (live) setError(e.message); },
      );
    }, delay);
    return () => { live = false; clearTimeout(t); };
  }, [text, lang, ready, again, delay]);
  return { fixes, error };
}
