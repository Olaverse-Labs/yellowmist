// The page's side of the worker: each call posts a message and returns a promise for the answer.
import type * as YM from "yellowmist";

type Remote<F extends (...args: any[]) => any> = (...args: Parameters<F>) => Promise<Awaited<ReturnType<F>>>;

export interface YellowMist {
  preload: Remote<typeof YM.preload>;
  check: Remote<typeof YM.check>;
  apply: Remote<typeof YM.apply>;
  ignore: Remote<typeof YM.ignore>;
  ignored: Remote<typeof YM.ignored>;
  loaded: Remote<typeof YM.loaded>;
}

function wrap(worker: Worker): YellowMist {
  let seq = 0;
  const pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
  worker.onmessage = (e) => {
    const { id, ok, result, error } = e.data;
    const p = pending.get(id);
    if (!p) return;
    pending.delete(id);
    if (ok) p.resolve(result);
    else p.reject(Object.assign(new Error(error.message), { name: error.name }));
  };
  worker.onerror = (e) => {
    // the worker failed to start (e.g. a bundling problem): fail every waiting call
    for (const p of pending.values()) p.reject(new Error(e.message || "the YellowMIST worker failed"));
    pending.clear();
  };
  const call = (op: string) => (...args: unknown[]) =>
    new Promise<any>((resolve, reject) => {
      const id = ++seq;
      pending.set(id, { resolve, reject });
      worker.postMessage({ id, op, args });
    });
  return {
    preload: call("preload"),
    check: call("check"),
    apply: call("apply"),
    ignore: call("ignore"),
    ignored: call("ignored"),
    loaded: call("loaded"),
  };
}

let client: YellowMist | null = null;

/** One worker for the whole page, started on first use. */
export function yellowmist(): YellowMist {
  if (!client) client = wrap(new Worker(new URL("./ym.worker.ts", import.meta.url), { type: "module" }));
  return client;
}
