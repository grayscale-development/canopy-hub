import {
  compareHeavySourceKeys,
  isHeavySource,
  isLightSource,
  orderWatchdogSources,
  partitionSources,
} from "./sync-sources.ts";

function assertEquals(actual: unknown, expected: unknown) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(
      `Expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`,
    );
  }
}

Deno.test("unknown source keys default to heavy", () => {
  assertEquals(isLightSource("branches"), true);
  assertEquals(isLightSource("employees"), true);
  assertEquals(isHeavySource("production_data"), true);
  assertEquals(isHeavySource("future_report"), true);
  assertEquals(isLightSource("future_report"), false);
});

Deno.test("heavy sources put production, processing, then underwriting first", () => {
  const keys = [
    "specialist_points_old",
    "underwriting_events",
    "file_quality_data",
    "production_data",
    "processing_events",
    "specialist_points_new",
  ];
  keys.sort(compareHeavySourceKeys);
  assertEquals(keys, [
    "production_data",
    "processing_events",
    "underwriting_events",
    "file_quality_data",
    "specialist_points_new",
    "specialist_points_old",
  ]);
});

Deno.test("partitionSources splits light concurrent work from ordered heavies", () => {
  const { light, heavy } = partitionSources([
    { id: "h-file", source_key: "file_quality_data" },
    { id: "l-emp", source_key: "employees" },
    { id: "h-prod", source_key: "production_data" },
    { id: "l-br", source_key: "branches" },
    { id: "h-uw", source_key: "underwriting_events" },
    { id: "h-new", source_key: "brand_new_source" },
  ]);
  assertEquals(light.map((s) => s.source_key), ["branches", "employees"]);
  assertEquals(heavy.map((s) => s.source_key), [
    "production_data",
    "underwriting_events",
    "brand_new_source",
    "file_quality_data",
  ]);
});

Deno.test("watchdog order is heavy-priority then alphabetical, including lights", () => {
  const ordered = orderWatchdogSources([
    { id: "1", source_key: "employees" },
    { id: "2", source_key: "file_quality_data" },
    { id: "3", source_key: "processing_events" },
    { id: "4", source_key: "branches" },
  ]);
  assertEquals(ordered.map((s) => s.source_key), [
    "processing_events",
    "branches",
    "employees",
    "file_quality_data",
  ]);
});
