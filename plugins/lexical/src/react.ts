/**
 * yellowmist-lexical/react: the YellowMIST plugin for `@lexical/react`. Put `<YellowMistPlugin lang="yor_Latn" />`
 * inside your `<LexicalComposer>`.
 *
 * Commands and types come from `yellowmist-lexical`.
 *
 * @packageDocumentation
 * @module yellowmist-lexical/react
 */
import { useLexicalComposerContext } from "@lexical/react/LexicalComposerContext";
import { useEffect, useRef } from "react";
import { registerYellowMist, type YellowMistOptions } from "./core.js";

/**
 * Props of {@link YellowMistPlugin}: the same settings as {@link registerYellowMist}.
 *
 * @category React
 */
export type YellowMistPluginProps = YellowMistOptions;

/**
 * Turns on YellowMIST (ghost text, autocorrect underlines and the YellowMIST commands) in the surrounding
 * `<LexicalComposer>`. Props can change at any time: new values are used on the next suggestion or check.
 * Changing `ghostText` or `autocorrect` restarts the plugin.
 *
 * @param props - the settings; see {@link YellowMistOptions}
 * @returns nothing (it draws outside the editor's content)
 *
 * @example
 * ```jsx
 * <LexicalComposer initialConfig={config}>
 *   <RichTextPlugin contentEditable={<ContentEditable />} ErrorBoundary={LexicalErrorBoundary} />
 *   <YellowMistPlugin lang="yor_Latn" />
 * </LexicalComposer>
 * ```
 *
 * @category React
 */
export function YellowMistPlugin(props: YellowMistPluginProps): null {
  const [editor] = useLexicalComposerContext();
  const live = useRef(props);
  live.current = props;
  useEffect(() => {
    // read the latest props on every use, so changing lang, client or a callback needs no restart
    const opts = new Proxy({} as YellowMistOptions, {
      get: (_, k) => (live.current as Record<string | symbol, unknown>)[k],
      has: (_, k) => k in live.current,
    });
    return registerYellowMist(editor, opts);
  }, [editor, props.ghostText, props.autocorrect]);
  return null;
}
