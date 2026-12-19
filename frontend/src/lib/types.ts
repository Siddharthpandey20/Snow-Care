// Types mirroring the SnowCare API (backend/src/snowcare). All values are simulated.

export type RoadClass = "NH" | "SH" | "MDR" | "ODR" | "VR";
export type Urgency = "critical" | "high" | "moderate";
export type RuntimeStatus = "open" | "blocked" | "in_progress" | "cleared";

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
  status: "open" | "blocked" | "cleared";
  length_m: number | null;
  geometry_source: string;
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

export interface Beneficiary {
  requirement_id: string;
  urgency: Urgency;
  facility_id: string;
  deadline_min: number;
  restores_now: boolean;
  remaining_clearances: string[];
  est_access_time_min: number;
  est_arrival_min: number;
  meets_deadline: boolean;
  value: number;
  rate_per_hour: number;
  only_restoring_option: boolean;
}

export interface Estimate {
  length_m: number;
  width_m: number;
  snow_depth_m: number;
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
  policy: "baseline" | "snowcare";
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
  actions: ClearanceAction[];
  rejected: Record<string, string[]>;
  metrics: Metrics;
  history: HistoryEvent[];
  simulated: true;
}

export interface Recommendations {
  machine_id: string | null;
  clock_min?: number;
  recommendation: ClearanceAction | null;
  alternatives: ClearanceAction[];
  infeasible: { segment_id: string; reason: string }[];
  message: string | null;
  state_version: number;
}

export interface TimelinePoint {
  time_min: number;
  accessible: number;
  accessible_on_time: number;
  event: string;
}

export interface SimulationResult {
  scenario_id: string;
  policy: "baseline" | "snowcare";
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
  summary: { metric: string; label: string; better: "higher" | "lower" | "neutral"; baseline: number; snowcare: number }[];
  verdict: string;
  disclaimer: string;
}

export interface SessionEdits {
  segment_overrides?: { segment_id: string; status?: "open" | "blocked"; snow_depth_m?: number }[];
  machine_overrides?: { machine_id: string; available?: boolean; capacity_m3_per_h?: number; operating_time_min?: number }[];
  requirement_overrides?: { requirement_id: string; deadline_min?: number; active?: boolean }[];
  added_requirements?: Omit<Requirement, "synthetic" | "active" | "notes">[];
}

export type Selection =
  | { type: "segment"; id: string }
  | { type: "node"; id: string }
  | { type: "machine"; id: string }
  | null;
