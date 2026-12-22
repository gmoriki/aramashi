export function parsePrefs(raw: string | null | undefined): Record<string, any> {
  if (!raw) return {};
  try {
    const value = JSON.parse(raw);
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : {};
  } catch {
    return {};
  }
}
