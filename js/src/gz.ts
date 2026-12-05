// Read a gzipped UTF-8 text file (word lists, bigram tables) with the platform's DecompressionStream
// (browsers, Node 18+). Returns the lines.
export async function gunzipLines(bytes: Uint8Array): Promise<string[]> {
  const ds = new (globalThis as any).DecompressionStream("gzip");
  const stream = new Blob([bytes as any]).stream().pipeThrough(ds);
  const text = await new Response(stream).text();
  return text.split("\n").filter(l => l.length);
}
