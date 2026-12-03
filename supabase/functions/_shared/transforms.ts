import type { RowRecord, TargetTableName, TransformedRowResult } from "./types.ts";
import {
  departmentEventTimestamp,
  stableHash,
  toBoolean,
  toDate,
  toInteger,
  toNullableText,
  toNumber,
  toNumberPreferText,
  toTextArray,
  toTimestamp,
} from "./utils.ts";

function withMeta(
  payload: Record<string, unknown>,
  rawRow: RowRecord,
): Record<string, unknown> {
  return {
    ...payload,
    raw_payload: rawRow,
  };
}

// source_record_hash ignores the Qlik envelope and the three production
// day-count measures. Those change every morning without a business change,
// and hashing them rewrote almost every row. external_row_key is unchanged:
// callers that pass stableHash(row) still hash the full row, including
// raw_payload, so existing keys stay put.
const HASH_EXCLUDED_COLUMNS = new Set([
  "raw_payload",
  "business_days_in_current_status",
  "business_days_since_pre_processing",
  "business_days_to_closing",
  "source_record_hash",
  "last_synced_at",
]);

export function businessColumnsForHash(
  row: Record<string, unknown>,
): Record<string, unknown> {
  const hashed: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(row)) {
    if (!HASH_EXCLUDED_COLUMNS.has(key)) hashed[key] = value;
  }
  return hashed;
}

function finalise(
  row: Record<string, unknown>,
  externalKey: string | null,
  useFallbackKey = true,
  skipReason?: string,
): TransformedRowResult {
  const normalized = { ...row };
  const sourceRecordHash = stableHash(businessColumnsForHash(normalized));
  return {
    external_row_key: externalKey ?? (useFallbackKey ? stableHash(normalized) : null),
    source_record_hash: sourceRecordHash,
    skip_reason: skipReason,
    row: {
      ...row,
      source_record_hash: sourceRecordHash,
      last_synced_at: new Date().toISOString(),
    },
  };
}

function getFirstText(rawRow: RowRecord, keys: string[]): string | null {
  for (const key of keys) {
    const value = toNullableText(rawRow[key]);
    if (value) return value;
  }
  return null;
}

function normalizedColumnKey(key: string): string {
  return key.toLowerCase().replace(/[^a-z0-9]+/g, "");
}

// Org ids arrive as Qlik cells. qText is the id, including a number stored as
// text. A blank qText falls back to qNum. A present qText wins so "039" is not
// rewritten from qNum 39.
function qlikIdentifierText(value: unknown): string | null {
  const text = toNullableText(value);
  if (text) return text;
  if (!value || typeof value !== "object") return null;

  const cell = value as { qIsNull?: unknown; qNum?: unknown };
  if (cell.qIsNull === true) return null;
  if (typeof cell.qNum !== "number" || !Number.isFinite(cell.qNum)) return null;
  if (
    Number.isInteger(cell.qNum) &&
    Math.abs(cell.qNum) <= Number.MAX_SAFE_INTEGER
  ) {
    return cell.qNum.toFixed(0);
  }
  return String(cell.qNum);
}

// ProcessingOrganizationId / UnderwritingOrganizationId replaced OrganizationId.
// Match either title, ignoring case and spacing. The id is not part of
// external_row_key, so a later sync fills the same row.
function getOrganizationId(rawRow: RowRecord, keys: string[]): string | null {
  const byNormalized = new Map<string, string>();
  for (const [key, value] of Object.entries(rawRow)) {
    const normalized = normalizedColumnKey(key);
    if (byNormalized.has(normalized)) continue;
    const text = qlikIdentifierText(value);
    if (text) byNormalized.set(normalized, text);
  }

  for (const key of keys) {
    const text = byNormalized.get(normalizedColumnKey(key));
    if (text) return text;
  }
  return null;
}

const PROCESSING_ORGANIZATION_ID_KEYS = [
  "ProcessingOrganizationId",
  "OrganizationId",
  "Organization ID",
  "Org ID",
];

const UNDERWRITING_ORGANIZATION_ID_KEYS = [
  "UnderwritingOrganizationId",
  "OrganizationId",
  "Organization ID",
  "Org ID",
];

function getFallbackText(
  rawRow: RowRecord,
  predicate: (normalizedKey: string) => boolean,
): string | null {
  for (const [key, value] of Object.entries(rawRow)) {
    const text = toNullableText(value);
    if (!text) continue;
    const normalizedKey = key.toLowerCase().replace(/[^a-z0-9]+/g, "");
    if (predicate(normalizedKey)) return text;
  }
  return null;
}

function mapOrgRow(
  rawRow: RowRecord,
  idKeys: string[],
  nameKeys: string[],
): TransformedRowResult {
  const orgId = getFirstText(rawRow, idKeys) ??
    getFallbackText(
      rawRow,
      (key) => key === "orgid" || key.endsWith("orgid") || key.endsWith("id"),
    );
  const orgName = getFirstText(rawRow, nameKeys) ??
    getFallbackText(
      rawRow,
      (key) => key === "orgname" || key.endsWith("orgname") || key.endsWith("name"),
    );

  const row = withMeta(
    {
      org_id: orgId,
      org_name: orgName,
    },
    rawRow,
  );

  return finalise(row, orgId ?? stableHash(row));
}

export function mapProductionDataRow(rawRow: RowRecord): TransformedRowResult {
  const row = withMeta(
    {
      loan_number: toNullableText(rawRow["Loan Number"]),
      branch_id: toNullableText(rawRow["Branch ID"]),
      borrower: toNullableText(rawRow["Borrower"]),
      prospect_date: toDate(rawRow["Prospect Date"]),
      application_date: toDate(rawRow["Application Date"]),
      pre_processing_date: toDate(rawRow["Pre-Processing"]),
      submitted_for_ir_date: toDate(rawRow["Submitted for IR"]),
      processing_date: toDate(rawRow["Processing"]),
      submitted_for_uw_date: toDate(rawRow["Submitted for UW"]),
      initial_conditions_submitted_date: toDate(
        rawRow["Initial Conditions Submitted"],
      ),
      initial_conditions_cleared_date: toDate(
        rawRow["Initial Conditions Cleared"],
      ),
      underwritten_date: toDate(rawRow["Underwritten"]),
      clear_to_close_date: toDate(rawRow["Clear to Close"]),
      final_conditions_submitted_date: toDate(
        rawRow["Final Conditions Submitted"],
      ),
      final_conditions_cleared_date: toDate(rawRow["Final Conditions Cleared"]),
      released_to_closer_date: toDate(rawRow["Released to Closer"]),
      closed_date: toDate(rawRow["Closed Date"]),
      funded_date: toDate(rawRow["Funded"]),
      last_status: toNullableText(rawRow["Last Status"]),
      last_status_date: toDate(rawRow["Last Status Date"]),
      loan_officer_id: toNullableText(rawRow["Loan Officer ID"]),
      loan_officer_assistant_id: toNullableText(
        rawRow["Loan Officer Assistant ID"],
      ),
      processor_id: toNullableText(rawRow["Processor ID"]),
      underwriter_id: toNullableText(rawRow["Underwriter ID"]),
      closer_id: toNullableText(rawRow["Closer ID"]),
      funder_id: toNullableText(rawRow["Funder ID"]),
      interest_rate: toNumber(rawRow["Interest Rate"]),
      locked_date: toDate(rawRow["Locked Date"]),
      lock_expiration_date: toDate(rawRow["Lock Expiration Date"]),
      estimated_closing_date: toDate(rawRow["Estimated Closing Date"]),
      loan_amount: toNumber(rawRow["Loan Amount"]),
      loan_type: toNullableText(rawRow["Loan Type"]),
      investor: toNullableText(rawRow["Investor"]),
      investor_loan_number: toNullableText(rawRow["Investor Loan Number"]),
      amortization_type: toNullableText(rawRow["Amortization Type"]),
      loan_purpose: toNullableText(rawRow["Loan Purpose"]),
      is_cash_out: toBoolean(rawRow["Is Cash Out"]),
      lien_position: toNullableText(rawRow["Lien Position"]),
      address: toNullableText(rawRow["Address"]),
      city: toNullableText(rawRow["City"]),
      state: toNullableText(rawRow["State"]),
      zip_code: toNullableText(rawRow["Zip Code"]),
      property_type: toNullableText(rawRow["Property Type"]),
      business_channel: toNullableText(rawRow["Business Channel"]),
      occupancy: toNullableText(rawRow["Occupancy"]),
      loan_term: toInteger(rawRow["Loan Term"]),
      processing_org_id: toNullableText(rawRow["Processing Org ID"]),
      pa_org_id: toNullableText(rawRow["PA Org ID"]),
      underwriting_org_id: toNullableText(rawRow["Underwriting Org ID"]),
      division_id: toNullableText(rawRow["Division ID"]),
      is_under_construction: toBoolean(rawRow["Is Under Construction"]),
      first_cd_completed_date: toDate(rawRow["First CD Completed"]),
      classification: toNullableText(rawRow["Classification"]),
      loan_product: toNullableText(rawRow["Loan Product"]),
      business_days_in_current_status: toNumber(
        rawRow["Business Days in Current Status"],
      ),
      business_days_since_pre_processing: toNumber(
        rawRow["Business Days Since Pre-Processing"],
      ),
      business_days_to_closing: toNumber(rawRow["Business Days to Closing"]),
    },
    rawRow,
  );

  return finalise(row, (row.loan_number as string | null) ?? null);
}

export function mapDivisionRow(rawRow: RowRecord): TransformedRowResult {
  const row = withMeta(
    {
      division_id: toNullableText(rawRow["Division ID"]),
      division_name: toNullableText(rawRow["Division Name"]),
    },
    rawRow,
  );
  return finalise(row, (row.division_id as string | null) ?? null);
}

export function mapBranchRow(rawRow: RowRecord): TransformedRowResult {
  const row = withMeta(
    {
      branch_id: toNullableText(rawRow["Branch ID"]),
      accounting_code: toNullableText(rawRow["Accounting Code"]),
      branch_name: toNullableText(rawRow["Branch Name"]),
      branch_address: toNullableText(rawRow["Branch Address"]),
      branch_city: toNullableText(rawRow["BranchCity"]),
      branch_state: toNullableText(rawRow["BranchState"]),
      branch_zip: toNullableText(rawRow["BranchZip"]),
    },
    rawRow,
  );
  return finalise(row, (row.branch_id as string | null) ?? null);
}

export function mapEmployeeRow(rawRow: RowRecord): TransformedRowResult {
  const row = withMeta(
    {
      user_id: toNullableText(rawRow["User ID"]),
      user_name: toNullableText(rawRow["User Name"]),
      user_email: toNullableText(rawRow["User Email"]),
      default_role: toNullableText(rawRow["Default Role"]),
      user_is_active: toBoolean(rawRow["User Is Active"]),
      associated_processing_orgs: toTextArray(
        rawRow["Associated Processing Orgs"],
      ),
      associated_underwriting_orgs: toTextArray(
        rawRow["Associated Underwriting Orgs"],
      ),
    },
    rawRow,
  );
  return finalise(row, (row.user_id as string | null) ?? null);
}

export function mapCorporateTurnTimeRow(
  rawRow: RowRecord,
): TransformedRowResult {
  const row = withMeta(
    {
      production_status_order: toInteger(rawRow["Production Status Order"]),
      production_status: toNullableText(rawRow["Production Status"]),
      production_status_type: toNullableText(rawRow["Production Status Type"]),
      files_in_progress: toNumber(rawRow["Files in Progress"]),
      workdays_for_files_in_progress: toNumber(
        rawRow["Workdays for Files in Progress"],
      ),
      workdays_to_complete_for_previous_month: toNumberPreferText(
        rawRow["Workdays to Complete for Previous Month"],
      ),
      workdays_for_lo_loa_statuses: toNumberPreferText(
        rawRow["Workdays for LO/LOA Statuses"],
      ),
      processing_rushes_last_7_days: toNumberPreferText(
        rawRow["Processing Rushes (Last 7 Days)"],
      ),
      underwriting_rushes_last_7_days: toNumberPreferText(
        rawRow["Underwriting Rushes (Last 7 Days)"],
      ),
      closing_funding_rushes_last_7_days: toNumberPreferText(
        rawRow["Closing/Funding Rushes (Last 7 Days)"],
      ),
      data_last_imported_from_nano: toTimestamp(
        rawRow["Data Last Imported from Nano"],
      ),
      workdays_to_complete_for_previous_week: toNumberPreferText(
        rawRow["Workdays to Complete for Previous Week"],
      ),
    },
    rawRow,
  );

  return finalise(row, stableHash(row));
}

export function mapFileQualityRow(rawRow: RowRecord): TransformedRowResult {
  const row = withMeta(
    {
      loan_number: toNullableText(rawRow["Loan Number"]),
      expected_touches: toNumber(rawRow["Expected Touches"]),
      branch_id: toNullableText(rawRow["Branch ID"]),
      division_id: toNullableText(rawRow["Division ID"]),
      loan_officer_id: toNullableText(rawRow["Loan Officer ID"]),
      processor_id: toNullableText(rawRow["Processor ID"]),
      touch_count: toNumber(rawRow["Touch Count"]),
      net_touches: toNumber(rawRow["Net Touches"]),
    },
    rawRow,
  );
  return finalise(row, (row.loan_number as string | null) ?? null);
}

export function mapSpecialistPointsOldRow(
  rawRow: RowRecord,
): TransformedRowResult {
  const row = withMeta(
    {
      app_id: toNullableText(rawRow["AppId"]),
      pa_org_id: toNullableText(rawRow["PA Org ID"]),
      record_id: toNullableText(rawRow["RecordId"]),
      event: toNullableText(rawRow["Event"]),
      event_date: toDate(rawRow["Date"]),
      user_id: toNullableText(rawRow["User ID"]),
      points: toNumber(rawRow["Points"]),
      month_date: toDate(rawRow["Month"]),
    },
    rawRow,
  );
  return finalise(row, stableHash(row));
}

interface SpecialistPointsIdentity {
  app_id: string | null;
  pa_org_id: string | null;
  record_id: string | null;
  event: string | null;
  event_date: string | null;
  user_id: string | null;
}

function specialistPointsIdentity(rawRow: RowRecord): SpecialistPointsIdentity {
  return {
    app_id: toNullableText(rawRow["AppId"]),
    pa_org_id: toNullableText(rawRow["PA Org ID"]),
    record_id: toNullableText(rawRow["RecordId"]),
    event: toNullableText(rawRow["Event"]),
    event_date: toDate(rawRow["Date"]),
    user_id: toNullableText(rawRow["User ID"]),
  };
}

function compareNullableNumber(
  left: number | null,
  right: number | null,
): number {
  if (left === null && right === null) return 0;
  if (left === null) return 1;
  if (right === null) return -1;
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

function compareNullableText(
  left: string | null,
  right: string | null,
): number {
  if (left === null && right === null) return 0;
  if (left === null) return 1;
  if (right === null) return -1;
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

// Identity excludes raw_payload on purpose. Qlik cells carry qElemNumber and
// qState, and the hypercube can include columns that change on every app
// reload. Hashing those made external_row_key miss the upsert and insert a
// full copy each sync. Occurrence keeps legitimate repeats of the same
// AppId / PA Org ID / RecordId / Event / Date / User ID. data-sync transforms
// one chunk at a time (QLIK_MAX_ROWS_PER_RUN), so this rank is only unique
// inside that chunk.
function specialistPointsOccurrences(rows: RowRecord[]): number[] {
  const groups = new Map<string, number[]>();

  rows.forEach((row, index) => {
    const groupKey = stableHash(specialistPointsIdentity(row));
    const indexes = groups.get(groupKey);
    if (indexes) {
      indexes.push(index);
    } else {
      groups.set(groupKey, [index]);
    }
  });

  const occurrence = new Array<number>(rows.length).fill(0);
  for (const indexes of groups.values()) {
    const ordered = [...indexes].sort((left, right) => {
      const leftRow = rows[left];
      const rightRow = rows[right];
      if (!leftRow || !rightRow) return left - right;

      const byPoints = compareNullableNumber(
        toNumber(leftRow["Points"]),
        toNumber(rightRow["Points"]),
      );
      if (byPoints !== 0) return byPoints;

      const byMonth = compareNullableText(
        toDate(leftRow["Month"]),
        toDate(rightRow["Month"]),
      );
      if (byMonth !== 0) return byMonth;

      return left - right;
    });

    ordered.forEach((rowIndex, index) => {
      occurrence[rowIndex] = index;
    });
  }

  return occurrence;
}

// Do not pass this to Array.map. map supplies the index as the second
// argument, and that index is not a stable identity.
export function mapSpecialistPointsNewRow(
  rawRow: RowRecord,
  occurrence = 0,
): TransformedRowResult {
  const identity = specialistPointsIdentity(rawRow);
  const row = withMeta(
    {
      ...identity,
      points: toNumber(rawRow["Points"]),
      month_date: toDate(rawRow["Month"]),
    },
    rawRow,
  );
  return finalise(row, stableHash({ ...identity, occurrence }));
}

function mapSpecialistPointsNewRows(rows: RowRecord[]): TransformedRowResult[] {
  const occurrences = specialistPointsOccurrences(rows);
  return rows.map((row, index) => mapSpecialistPointsNewRow(row, occurrences[index] ?? 0));
}

export function mapProcessingAssistantOrgRow(
  rawRow: RowRecord,
): TransformedRowResult {
  return mapOrgRow(
    rawRow,
    ["PA Org ID", "Processing Assistant Org ID", "Org ID", "ID"],
    [
      "PA Org Name",
      "Processing Assistant Org Name",
      "Org Name",
      "Name",
      "PA Org",
    ],
  );
}

export function mapUnderwritingOrgRow(rawRow: RowRecord): TransformedRowResult {
  return mapOrgRow(
    rawRow,
    ["Underwriting Org ID", "UW Org ID", "Org ID", "ID"],
    [
      "Underwriting Org Name",
      "UW Org Name",
      "Org Name",
      "Name",
      "Underwriting Org",
    ],
  );
}

// Stable across resyncs. A hash of the whole row changes when any measure
// changes and would insert a second copy of the same event. The key excludes
// the timestamp hour because Qlik can shift every displayed timestamp at DST
// boundaries.
const DEPARTMENT_EVENT_KEY_SEPARATOR = "\u001f";

export function departmentEventKey(parts: {
  appId: string | null;
  event: string | null;
  employeeId: string | null;
  eventDate: string | null;
  eventMinuteSecond: string | null;
}): string | null {
  const identity = [
    parts.appId,
    parts.event,
    parts.employeeId,
    parts.eventDate,
    parts.eventMinuteSecond,
  ];
  if (identity.some((part) => !part)) return null;
  return identity.join(DEPARTMENT_EVENT_KEY_SEPARATOR);
}

function eventInstantFrom(rawRow: RowRecord): {
  eventAt: string | null;
  eventDate: string | null;
} {
  const value = rawRow.Date !== undefined && rawRow.Date !== null ? rawRow.Date : rawRow["Event Date"];
  const instant = departmentEventTimestamp(value);
  return {
    eventAt: instant?.eventAt ?? null,
    eventDate: instant?.eventDate ?? null,
  };
}

interface DepartmentEventIdentity {
  appId: string | null;
  event: string | null;
  employeeId: string | null;
  eventAt: string | null;
  eventDate: string | null;
  eventMinuteSecond: string | null;
}

function minuteSecondFrom(eventAt: string | null): string | null {
  const match = eventAt?.match(/T\d{2}:(\d{2}):(\d{2})(?:\.\d{3})?Z$/);
  return match ? `${match[1]}${match[2]}` : null;
}

function departmentEventIdentity(rawRow: RowRecord): DepartmentEventIdentity {
  const { eventAt, eventDate } = eventInstantFrom(rawRow);
  return {
    appId: getFirstText(rawRow, ["AppId", "App ID", "Loan Number"]),
    event: getFirstText(rawRow, ["Event"]),
    employeeId: getFirstText(rawRow, ["EmployeeId", "Employee ID", "User ID"]),
    eventAt,
    eventDate,
    eventMinuteSecond: minuteSecondFrom(eventAt),
  };
}

function missingDepartmentIdentityParts(
  identity: DepartmentEventIdentity,
): string[] {
  return [
    ["AppId", identity.appId],
    ["Event", identity.event],
    ["EmployeeId", identity.employeeId],
    ["Date", identity.eventDate],
    ["Date time", identity.eventMinuteSecond],
  ].flatMap(([name, value]) => (value ? [] : [name]));
}

export function mapProcessingEventRow(rawRow: RowRecord): TransformedRowResult {
  const { appId, event, employeeId, eventAt, eventDate, eventMinuteSecond } = departmentEventIdentity(rawRow);
  const row = withMeta(
    {
      app_id: appId,
      organization_name: getFirstText(rawRow, [
        "Processing Organization",
        "Organization",
      ]),
      organization_id: getOrganizationId(
        rawRow,
        PROCESSING_ORGANIZATION_ID_KEYS,
      ),
      loan_program_code: getFirstText(rawRow, ["Loan Program Code"]),
      employee_id: employeeId,
      employee_name: getFirstText(rawRow, ["Employee", "Employee Name"]),
      event,
      event_at: eventAt,
      event_date: eventDate,
      points: toNumber(rawRow.Points),
      processing_net_workdays: toNumber(rawRow["Processing Net Workdays"]),
      released_to_closer: toDate(rawRow["Released to Closer"]),
      closing_deadline: toDate(rawRow["Closing Deadline"]),
      docs_to_closing: toNumber(rawRow["Docs to Closing"]),
      is_closing_funding_rush: toBoolean(rawRow["Is Closing/Funding Rush"]),
      rush_percent_raw: toNumber(rawRow["Rush %"]),
    },
    rawRow,
  );

  const missing = missingDepartmentIdentityParts({
    appId,
    event,
    employeeId,
    eventAt,
    eventDate,
    eventMinuteSecond,
  });
  return finalise(
    row,
    departmentEventKey({ appId, event, employeeId, eventDate, eventMinuteSecond }),
    false,
    missing.length ? `Missing department event identity component(s): ${missing.join(", ")}.` : undefined,
  );
}

export function mapUnderwritingEventRow(rawRow: RowRecord): TransformedRowResult {
  const { appId, event, employeeId, eventAt, eventDate, eventMinuteSecond } = departmentEventIdentity(rawRow);
  const row = withMeta(
    {
      app_id: appId,
      organization_name: getFirstText(rawRow, [
        "Underwriting Organization",
        "Organization",
      ]),
      organization_id: getOrganizationId(
        rawRow,
        UNDERWRITING_ORGANIZATION_ID_KEYS,
      ),
      loan_program_code: getFirstText(rawRow, ["Loan Program Code"]),
      employee_id: employeeId,
      employee_name: getFirstText(rawRow, ["Employee", "Employee Name"]),
      event,
      event_at: eventAt,
      event_date: eventDate,
      points: toNumber(rawRow.Points),
      submitted_for_initial_review: toDate(
        rawRow["Submitted for Initial Review"],
      ),
      initial_review_complete: toDate(rawRow["Initial Review Complete"]),
      workdays_in_initial_review: toNumber(
        rawRow["Workdays in Initial Review"],
      ),
      workdays_in_underwriting: toNumber(rawRow["Workdays in Underwriting"]),
      workdays_in_conditions: toNumber(rawRow["Workdays in Conditions"]),
      qc_count: toNumber(rawRow["# of QCs"]),
      avg_qc_score: toNumber(rawRow["Avg QC Score"]),
      is_bad_loan: toBoolean(rawRow.IsBadLoan ?? rawRow["Is Bad Loan"]),
      bad_loan_percent_raw: toNumber(rawRow["Bad Loan %"]),
    },
    rawRow,
  );

  const missing = missingDepartmentIdentityParts({
    appId,
    event,
    employeeId,
    eventAt,
    eventDate,
    eventMinuteSecond,
  });
  return finalise(
    row,
    departmentEventKey({ appId, event, employeeId, eventDate, eventMinuteSecond }),
    false,
    missing.length ? `Missing department event identity component(s): ${missing.join(", ")}.` : undefined,
  );
}

function mapProcessingEventRows(rows: RowRecord[]): TransformedRowResult[] {
  return rows.map(mapProcessingEventRow);
}

function mapUnderwritingEventRows(rows: RowRecord[]): TransformedRowResult[] {
  return rows.map(mapUnderwritingEventRow);
}

export function transformByTargetTable(
  targetTableName: TargetTableName,
  rows: RowRecord[],
): TransformedRowResult[] {
  switch (targetTableName) {
    case "production_data":
      return rows.map(mapProductionDataRow);
    case "divisions":
      return rows.map(mapDivisionRow);
    case "branches":
      return rows.map(mapBranchRow);
    case "employees":
      return rows.map(mapEmployeeRow);
    case "corporate_turn_times":
      return rows.map(mapCorporateTurnTimeRow);
    case "file_quality_data":
      return rows.map(mapFileQualityRow);
    case "specialist_points_old":
      return rows.map(mapSpecialistPointsOldRow);
    case "specialist_points_new":
      return mapSpecialistPointsNewRows(rows);
    case "processing_assistant_orgs":
      return rows.map(mapProcessingAssistantOrgRow);
    case "underwriting_orgs":
      return rows.map(mapUnderwritingOrgRow);
    case "processing_events":
      return mapProcessingEventRows(rows);
    case "underwriting_events":
      return mapUnderwritingEventRows(rows);
    default:
      return [];
  }
}

export function isSupportedTargetTable(
  value: string | null,
): value is TargetTableName {
  return (
    value === "production_data" ||
    value === "divisions" ||
    value === "branches" ||
    value === "employees" ||
    value === "corporate_turn_times" ||
    value === "file_quality_data" ||
    value === "specialist_points_old" ||
    value === "specialist_points_new" ||
    value === "processing_assistant_orgs" ||
    value === "underwriting_orgs" ||
    value === "processing_events" ||
    value === "underwriting_events"
  );
}
