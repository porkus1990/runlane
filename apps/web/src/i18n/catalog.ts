function flatten(value: unknown, path = '', result = new Map<string, unknown>()) {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    for (const [key, child] of Object.entries(value)) {
      flatten(child, path ? `${path}.${key}` : key, result);
    }
  } else {
    result.set(path, value);
  }
  return result;
}

function placeholders(value: string) {
  return [...new Set([...value.matchAll(/{{\s*-?\s*([^},\s]+)[^}]*}}/g)].map((match) => match[1]))]
    .sort()
    .join(',');
}

export function catalogProblems(source: unknown, translation: unknown): string[] {
  const german = flatten(source);
  const english = flatten(translation);
  const problems: string[] = [];
  for (const [key, original] of german) {
    if (!english.has(key)) {
      problems.push(`Missing: ${key}`);
      continue;
    }
    const translated = english.get(key);
    if (
      typeof original !== 'string' ||
      typeof translated !== 'string' ||
      !original.trim() ||
      !translated.trim()
    ) {
      problems.push(`Invalid text: ${key}`);
    } else if (placeholders(original) !== placeholders(translated)) {
      problems.push(`Placeholders differ: ${key}`);
    }
  }
  for (const key of english.keys()) {
    if (!german.has(key)) problems.push(`Unexpected: ${key}`);
  }
  return problems;
}
