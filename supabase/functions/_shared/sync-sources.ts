export const LIGHT_SOURCE_KEYS = [
  "branches",
  "corporate_turn_times",
  "divisions",
  "employees",
  "processing_assistant_orgs",
  "underwriting_orgs",
] as const;

const LIGHT_SOURCE_KEY_SET = new Set<string>(LIGHT_SOURCE_KEYS);

export const HEAVY_PRIORITY_KEYS = [
  "production_data",
  "processing_events",
  "underwriting_events",
] as const;

const HEAVY_PRIORITY_RANK = new Map<string, number>(
  HEAVY_PRIORITY_KEYS.map((key, index) => [key, index]),
);

export interface SyncSource {
  id: string;
  source_key: string;
}

export function isLightSource(sourceKey: string): boolean {
  return LIGHT_SOURCE_KEY_SET.has(sourceKey);
}

export function isHeavySource(sourceKey: string): boolean {
  return !isLightSource(sourceKey);
}

export function compareHeavySourceKeys(a: string, b: string): number {
  const rankA = HEAVY_PRIORITY_RANK.get(a);
  const rankB = HEAVY_PRIORITY_RANK.get(b);
  if (rankA !== undefined && rankB !== undefined) return rankA - rankB;
  if (rankA !== undefined) return -1;
  if (rankB !== undefined) return 1;
  return a.localeCompare(b);
}

export function partitionSources<T extends SyncSource>(sources: T[]): {
  light: T[];
  heavy: T[];
} {
  const light: T[] = [];
  const heavy: T[] = [];
  for (const source of sources) {
    if (isLightSource(source.source_key)) light.push(source);
    else heavy.push(source);
  }
  light.sort((a, b) => a.source_key.localeCompare(b.source_key));
  heavy.sort((a, b) => compareHeavySourceKeys(a.source_key, b.source_key));
  return { light, heavy };
}

export function orderWatchdogSources<T extends SyncSource>(sources: T[]): T[] {
  return [...sources].sort((a, b) => compareHeavySourceKeys(a.source_key, b.source_key));
}
