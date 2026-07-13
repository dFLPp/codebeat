import type { Snippet } from '../../core/types';
import { parseSnippet } from './loader';

interface SnippetModule {
  default: unknown;
}

export interface SnippetFilters {
  lang?: string;
  topic?: string;
  maxDifficulty?: Snippet['difficulty'];
}

const modules = import.meta.glob<SnippetModule>('./*.json', { eager: true });

export const ALL_SNIPPETS: Snippet[] = Object.values(modules).map((module) =>
  parseSnippet(module.default),
);

export function filterSnippets(filters: SnippetFilters): Snippet[] {
  return ALL_SNIPPETS.filter(
    (snippet) =>
      (filters.lang === undefined || snippet.lang === filters.lang) &&
      (filters.topic === undefined || snippet.topics.includes(filters.topic)) &&
      (filters.maxDifficulty === undefined || snippet.difficulty <= filters.maxDifficulty),
  );
}

export function snippetById(id: string): Snippet | undefined {
  return ALL_SNIPPETS.find((snippet) => snippet.id === id);
}
