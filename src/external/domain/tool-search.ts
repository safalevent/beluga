/**
 * BM25 over each tool's name, description and input schema: how beluga_find ranks by default. Plain code in this
 * process, built in a few milliseconds for every tool, with no dependency.
 */

import { bm25Term, idf, searchWords } from '../../shared/text-search.js';

/** What a tool is found by. */
export interface SearchableTool {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: unknown;
}

/** Ranks tool names for a query, best first; a tool that shares no word with it is left out. */
export type ToolRanking = (query: string) => readonly string[];

/** The name counts twice: `sentinel_remove` is about removing sentinels more than any word in its description. */
const NAME_WEIGHT = 2;
/** Schema keys that say how, not what: never words to find a tool by. */
const SCHEMA_SYNTAX = new Set(['type', 'pattern', 'format', '$schema', 'additionalProperties']);

/** Every property name and every string in a JSON schema (descriptions, enum values), in order. */
function schemaText(schema: unknown, key?: string): string[] {
  if (typeof schema === 'string') return key && SCHEMA_SYNTAX.has(key) ? [] : [schema];
  if (Array.isArray(schema)) return schema.flatMap((item) => schemaText(item));
  if (!schema || typeof schema !== 'object') return [];
  return Object.entries(schema).flatMap(([k, value]) => [...(key === 'properties' ? [k] : []), ...schemaText(value, k)]);
}

/** The text a tool is found by: its name split at `_`, its description and its schema's words. */
export function toolText(tool: SearchableTool): string {
  return [tool.name.replace(/_/g, ' '), tool.description, ...schemaText(tool.inputSchema)].join(' ');
}

export function bm25Ranking(tools: readonly SearchableTool[]): ToolRanking {
  const docs = tools.map((tool) => {
    const nameWords = searchWords(tool.name.replace(/_/g, ' '));
    const words = [...searchWords(toolText(tool)), ...Array.from({ length: NAME_WEIGHT - 1 }, () => nameWords).flat()];
    const counts = new Map<string, number>();
    for (const word of words) counts.set(word, (counts.get(word) ?? 0) + 1);
    return { name: tool.name, counts, length: words.length };
  });
  const average = docs.reduce((sum, doc) => sum + doc.length, 0) / Math.max(docs.length, 1);
  const holders = new Map<string, number>();
  for (const doc of docs) for (const word of doc.counts.keys()) holders.set(word, (holders.get(word) ?? 0) + 1);
  const idfOf = (word: string) => idf(holders.get(word) ?? 0, docs.length);
  return (query) => {
    const words = [...new Set(searchWords(query))];
    return docs
      .map((doc) => ({
        name: doc.name,
        score: words.reduce((sum, word) => sum + bm25Term(doc.counts.get(word) ?? 0, idfOf(word), doc.length, average), 0),
      }))
      .filter((hit) => hit.score > 0)
      .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name))
      .map((hit) => hit.name);
  };
}
