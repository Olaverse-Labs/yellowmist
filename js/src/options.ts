import type { Precision } from "./runtime.js";

/**
 * Options every task takes (except {@link translate}, which has its own). All are optional.
 *
 * @category Option types
 */
export interface ModelOptions {
  /**
   * Which model file to run: `"auto"` (the file the model recommends), `"int8"` or `"fp32"`.
   *
   * @defaultValue `"auto"`
   */
  precision?: Precision;
  /**
   * Your own model for this call: a Hub repo id (`"you/your-model"`) or a base URL serving its files.
   *
   * @defaultValue the built-in model for `lang`
   */
  model?: string;
  /**
   * Hub revision (branch, tag or commit) of `model`.
   *
   * @defaultValue `"main"`
   */
  revision?: string;
  /**
   * A region code (e.g. `"WA"`) whose model should serve this call, instead of the language's default region (see
   * {@link prefer}). Ignored when `model` is set.
   *
   * @defaultValue the language's default region, or the one chosen with `prefer()`
   */
  region?: string;
}
