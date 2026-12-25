// When two document names count as the same. No Node imports: the web app uses this too.

/**
 * Ignores letter case, Polish diacritics, spaces and punctuation, so that "Zdjęcie  szkody",
 * "zdjecie-szkody" and "ZDJĘCIE SZKODY" are one document.
 */
export const documentNameKey = (name: string) =>
  name
    .toLocaleLowerCase('pl')
    .normalize('NFD')
    // "ł" has no decomposed form, so it is replaced by hand.
    .replaceAll('ł', 'l')
    .replace(/[^\p{L}\p{N}]/gu, '');
