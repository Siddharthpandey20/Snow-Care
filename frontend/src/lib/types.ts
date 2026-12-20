// Types mirroring the SnowCare API (backend/src/snowcare). All values are simulated.

export type RoadClass = "NH" | "SH" | "MDR" | "ODR" | "VR";
export type Urgency = "critical" | "high" | "moderate";
export type RuntimeStatus = "open" | "blocked" | "in_progress" | "cleared" | "unknown" | "restricted";
export type AttributeSource = "verified" | "operator" | "mapped" | "reconstructed" | "synthetic" | "unknown";
export type GeometryStatus = "verified" | "mapped" | "reconstructed" | "synthetic";

export interface RoadNode {
  id: string;
  name: string;
  kind: "village" | "junction" | "facility_access" | "depot" | "endpoint";
  lon: number;
  lat: number;
}

export interface RoadSegment {
  id: string;
  name: string | null;
  from_node: string;
  to_node: string;
  geometry: [number, number][];
  road_class: RoadClass;
  width_m: number;
  snow_depth_m: number | null;
  snow_density_kg_m3?: number | null;
  status: "open" | "blocked" | "cleared" | "unknown" | "restricted";
  length_m: number | null;
  geometry_source: string;
  geometry_status?: GeometryStatus;
  attribute_sources?: Partial<Record<"road_class" | "width_m" | "snow_depth_m" | "snow_density_kg_m3" | "status" | "length_m", AttributeSource>>;
  /** From a digital elevation model (mapped scenario only); shown, not used in time estimates. */
  terrain?: SegmentTerrain | null;
}

export interface SegmentTerrain {
  elev_from_m: number;
  elev_to_m: number;
  elev_min_m: number;
  elev_max_m: number;
  climb_m: number;
  descent_m: number;
  max_grade_pct: number;
  profile_m: number[];
  source: string;
}

export interface Facility {
  id: string;
  name: string;
  kind: string;
  node_id: string;
}

export interface Village {
  id: string;
  name: string;
  node_id: string;
}

export interface Requirement {
  id: string;
  origin_node: string;
  urgency: Urgency;
  facility_id: string;
  deadline_min: number;
  journey_type: string;
  active: boolean;
  notes: string | null;
  synthetic: true;
}

export interface MachineSpec {
  id: string;
  name: string;
  depot_node: string;
  capacity_m3_per_h: number;
  travel_speed_kmh: number;
  setup_min: number;
  operating_time_min: number;
  available: boolean;
}

export interface Parameters {
  patient_travel_speed_kmh: number;
  urgency_weights: Record<Urgency, number>;
  late_access_value: number;
  road_class_priority: RoadClass[];
  score_tie_tolerance: number;
  observation_fresh_min: number;
  observation_stale_min: number;
  planning_mode?: "lookahead" | "greedy";
  restricted_speed_factor?: number;
  reference_snow_density_kg_m3?: number;
  snow_density_low_kg_m3?: number;
  snow_density_high_kg_m3?: number;
}

export interface Scenario {
  id: string;
  meta: {
    title: string;
    summary: string;
    historical_anchor: string | null;
    provenance: {
      road_data_source: string;
      geometry_status: string;
      licence: string;
      retrieval_date: string | null;
      transformations: string[];
      medical_data: string;
      disclaimer: string;
    };
  };
  nodes: RoadNode[];
  segments: RoadSegment[];
  villages: Village[];
  facilities: Facility[];
  requirements: Requirement[];
  machines: MachineSpec[];
  parameters: Parameters;
}

export interface ScenarioSummary {
  id: string;
  title: string;
  summary: string;
  geometry_status: string;
  machines: number;
  blocked_segments: number;
  requirements: number;
}

export interface MachineState {
  machine_id: string;
  node: string;
  clock_min: number;
  busy_min: number;
  travel_min: number;
  work_min: number;
  action_id: string | null;
  available: boolean;
}

export interface AccessView {
  requirement_id: string;
  accessible: boolean;
  initially_accessible: boolean;
  access_time_min: number | null;
  patient_travel_min: number | null;
  arrival_min: number | null;
  meets_deadline: boolean | null;
  route_segment_ids: string[];
  restored_by_action: string | null;
  urgency: Urgency;
  facility_id: string;
  deadline_min: number;
  origin_node: string;
  journey_type: string;
}

/** Why a patient has no passable route now, and what would reconnect them (backend domain/cutoff.py). */
export interface CutOff {
  requirement_id: string;
  kind: "blocked" | "being_cleared" | "unknown" | "no_road";
  blocked: string[];
  no_depth: string[];
  work_min: number | null;
  being_cleared: string[];
  opens_at_min: number | null;
  unknown: string[];
  unknown_shortcut: string[];
  shortcut_work_min: number | null;
  route_segment_ids: string[];
}

export interface Beneficiary {
  requirement_id: string;
  urgency: Urgency;
  facility_id: string;
  deadline_min: number;
  restores_now: boolean;
  remaining_clearances: string[];
  access_clearances?: string[];
  est_access_time_min: number;
  est_arrival_min: number;
  meets_deadline: boolean;
  value: number;
  rate_per_hour: number;
  only_restoring_option: boolean;
  origin_node: string;
  facility_node: string;
  route_segment_ids: string[];
  patient_travel_min: number;
}

export interface Estimate {
  length_m: number;
  width_m: number;
  snow_depth_m: number;
  snow_density_kg_m3?: number;
  density_assumed?: boolean;
  effective_capacity_m3_per_h?: number;
  capacity_t_per_h?: number;
  density_low_kg_m3?: number;
  density_high_kg_m3?: number;
  clear_min_low?: number;
  clear_min_high?: number;
  total_min_low?: number;
  total_min_high?: number;
  volume_m3: number;
  capacity_m3_per_h: number;
  travel_distance_m: number;
  travel_min: number;
  setup_min: number;
  clear_min: number;
  total_min: number;
}

export interface ClearanceAction {
  id: string | null;
  candidate_id: string;
  policy: "baseline" | "snowcare" | "lookahead";
  machine_id: string;
  segment_id: string;
  start_node: string;
  approach_node: string;
  end_node: string;
  route_node_ids: string[];
  route_segment_ids: string[];
  estimate: Estimate;
  start_time_min: number;
  finish_time_min: number;
  beneficiaries: Beneficiary[];
  score: number;
  rank: number | null;
  fallback: boolean;
  explanation: string;
  status: string;
  override_reason: string | null;
  recommended_candidate_id: string | null;
  actual_total_min: number | null;
  reason_codes?: string[];
  not_selected?: string | null;
  review_segments?: string[];
  input_confidence?: { segment_id: string; confidence: Confidence; category: string; explanation: string }[];
}

export interface Metrics {
  requirements_total: number;
  initially_accessible: number;
  restored_access: number;
  restored_before_deadline: number;
  time_critical_total: number;
  time_critical_before_deadline: number;
  still_unreachable: number;
  weighted_access_restored: number;
  cleared_links: number;
  total_clearance_min: number;
  total_travel_min: number;
  total_operational_min: number;
  machine_utilisation: number;
  makespan_min: number;
}

/** A decision made since a given operation version (from GET /version?since=). */
export interface VersionChange {
  type: string;
  segment_id: string | null;
  machine_id: string | null;
  state_version: number;
}

export interface HistoryEvent {
  seq: number;
  type: string;
  at: string;
  sim_time_min: number;
  machine_id: string | null;
  segment_id: string | null;
  action_id: string | null;
  reason: string | null;
  detail: string | null;
  changes?: { field: string; before: unknown; after: unknown }[];
  restored?: string[];
  lost?: string[];
  actor?: string | null;
  actor_verified?: boolean;
  state_version?: number | null;
}

export interface SessionView {
  id: string;
  scenario_id: string;
  version: number;
  created_at: string;
  scenario: Scenario;
  segment_status: Record<string, RuntimeStatus>;
  machines: MachineState[];
  access: AccessView[];
  /** Operators only; absent in a field link view. */
  cutoff?: Record<string, CutOff>;
  actions: ClearanceAction[];
  rejected: Record<string, string[]>;
  metrics: Metrics;
  history: HistoryEvent[];
  conditions?: Record<string, SegmentCondition>;
  observation_overview?: { total: number; observed_segments: number; stale: number; conflicting: number; needs_review: number; unknown: number };
  resolutions?: Record<string, Resolution>;
  latest_update?: string;
  network_quality?: {
    components: number;
    isolated_nodes: string[];
    possible_duplicates: string[][];
    unservable_requirements: string[];
    unknown_dependent_requirements: string[];
    warnings: string[];
  };
  field_links?: FieldLinkInfo[];
  /** Present only on the road-only view opened from a field link. */
  field_link?: { id: string; label: string; expires_at: string; segments?: string[] };
  simulated: true;
}

export interface FieldLinkInfo {
  id: string;
  label: string;
  created_at: string;
  expires_at: string;
  revoked_at: string | null;
  state: "active" | "expired" | "revoked";
  reports: number;
  created_by: string | null;
  created_by_verified: boolean;
  segments?: string[];
}

export type Confidence = "high" | "medium" | "low" | "none";
export type RoadCondition = "blocked" | "partially_passable" | "passable" | "unknown";
export type DepthRange = "0-15" | "15-30" | "30-60" | "60-100" | "100+";
export type MachinePassable = "yes" | "no" | "unknown";

/** One-tap hazards a crew can mark (the API's Hazard). Evidence for the operator, never a plan change by itself. */
export const HAZARDS = ["drift", "ice", "avalanche_risk", "rock_or_tree_fall", "vehicle_stuck", "water_on_road"] as const;
export type Hazard = (typeof HAZARDS)[number];

export interface ObservationBrief {
  id: string;
  condition: RoadCondition;
  implied: string;
  observed_at: string;
  age_min: number;
  freshness: "fresh" | "aging" | "stale";
  reporter_id: string;
  snow_depth_range: DepthRange | null;
  machine_passable: MachinePassable;
  note: string | null;
  hazards?: Hazard[];
}

export interface Resolution {
  segment_id: string;
  status: string;
  snow_depth_m: number | null;
  reason: string;
  observation_ids: string[];
  resolved_at: string;
}

export interface SegmentCondition {
  segment_id: string;
  planning_status: string;
  observations: number;
  latest: ObservationBrief | null;
  conflicting: ObservationBrief[];
  conflict: boolean;
  contradicts_plan: boolean;
  needs_review: boolean;
  stale: boolean;
  confidence: Confidence;
  category: string;
  explanation: string;
  resolved: Resolution | null;
}

/** An observation as submitted by a device (the API's ObservationIn). */
export interface ObservationPayload {
  id: string;
  segment_id: string;
  condition: RoadCondition;
  snow_depth_range: DepthRange | null;
  machine_passable: MachinePassable;
  note: string | null;
  /** Omitted when empty, so a report without hazards is byte-for-byte what it was before the field existed. */
  hazards?: Hazard[];
  reporter_id: string;
  observed_at: string;
  created_at: string;
  source_type: "field_device";
}

export type SyncState = "pending" | "synced" | "failed";

/** The local record kept in IndexedDB until (and after) it syncs. */
export interface LocalObservation extends ObservationPayload {
  session_id: string | null;
  sync_state: SyncState;
  attempts: number;
  last_error: string | null;
  synced_at: string | null;
  failure_code?: string | null; // "session_missing" or the server's refusal code
  previous_session_ids?: string[]; // operations this record was moved away from (audit)
}

export interface SyncResult {
  id: string | null;
  status: "created" | "duplicate" | "rejected";
  code?: string;
  message?: string;
}

export interface SensitivityReport {
  machine_id: string;
  spread: number;
  configurations: { name: string; factors: Record<string, number>; top_segment_id: string | null; top_score: number | null; top3: string[] }[];
  executed: number;
  base_top_segment_id: string | null;
  rank1_counts: Record<string, number>;
  base_top_first_in: number;
  preferred_action_changes: boolean;
  largest_effect: string | null;
  effects: { parameter: string; label: string; configurations: number; top_changed: number }[];
  label: "robust" | "sensitive" | "insufficient_data";
  label_reason: string;
  statement: string;
  note: string;
  unknown_roads?: string[];
  unknown_if_passable_top?: string | null;
  unknown_changes_top?: boolean;
}

export interface WhatIfOption {
  segment_id: string;
  recommended: boolean;
  first_finish_min: number;
  sequence: { machine_id: string; segment_id: string; start_min: number; finish_min: number }[];
  metrics: { restored_access: number; time_critical_before_deadline: number; weighted_access_restored: number; still_unreachable: number; restored_before_deadline: number };
  outcomes: { requirement_id: string; urgency: string; accessible: boolean; access_time_min: number | null; meets_deadline: boolean | null }[];
  changes: { requirement_id: string; urgency: string; change: string; text: string }[];
}

export interface WhatIfReport {
  machine_id: string;
  clock_min: number;
  recommended_segment_id: string;
  options: WhatIfOption[];
  best_over_shift: string;
  greedy_differs: boolean;
  statement: string;
  method: string;
}

export interface Recommendations {
  machine_id: string | null;
  clock_min?: number;
  recommendation: ClearanceAction | null;
  alternatives: ClearanceAction[];
  infeasible: { segment_id: string; reason: string; code?: string | null; prerequisites?: string[]; finish_min?: number | null; shift_end_min?: number | null }[];
  medical_benefit_available?: boolean;
  data_gaps?: { segment_id: string; requirement_ids: string[]; reason: string }[];
  reason_text?: Record<string, string>;
  selection?: LookaheadSelection | null;
  message: string | null;
  state_version: number;
  computed_at?: string;
  observations_as_of?: string | null;
  observation_count?: number;
}

export interface LookaheadSelection {
  method: string;
  greedy_top: string;
  chosen: string;
  options: { segment_id: string; greedy_rank: number; weighted_access: number; time_critical_on_time: number; restored: number }[];
}

export interface TimelinePoint {
  time_min: number;
  accessible: number;
  accessible_on_time: number;
  event: string;
}

export interface SimulationResult {
  scenario_id: string;
  policy: "baseline" | "snowcare" | "lookahead";
  actions: ClearanceAction[];
  access: Omit<AccessView, "urgency" | "facility_id" | "deadline_min" | "origin_node" | "journey_type">[];
  timeline: TimelinePoint[];
  metrics: Metrics;
  disclaimer: string;
}

export interface Comparison {
  scenario_id: string;
  baseline: SimulationResult;
  snowcare: SimulationResult;
  greedy?: SimulationResult | null;
  lookahead_note?: string | null;
  summary: { metric: string; label: string; better: "higher" | "lower" | "neutral"; baseline: number; snowcare: number; greedy?: number }[];
  verdict: string;
  disclaimer: string;
}

export interface SessionEdits {
  segment_overrides?: { segment_id: string; status?: "open" | "blocked" | "unknown" | "restricted"; snow_depth_m?: number; snow_density_kg_m3?: number }[];
  machine_overrides?: { machine_id: string; available?: boolean; capacity_m3_per_h?: number; operating_time_min?: number }[];
  requirement_overrides?: { requirement_id: string; deadline_min?: number; active?: boolean }[];
  added_requirements?: Omit<Requirement, "synthetic" | "active" | "notes">[];
}

export type Selection =
  | { type: "segment"; id: string }
  | { type: "route"; requirementId: string; segments: string[]; origin: string; facility: string; bottleneck: string[]; cutoff?: boolean }
  | { type: "node"; id: string }
  | { type: "machine"; id: string }
  | null;
