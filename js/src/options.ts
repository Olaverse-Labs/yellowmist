import type { Precision } from "./runtime.js";

export interface ModelOptions {
  precision?: Precision;
  /** your own model for this call: a Hub repo id ("you/your-model") or a base URL serving its files */
  model?: string;
  /** Hub revision (branch, tag or commit) of `model`; default "main" */
  revision?: string;
}
