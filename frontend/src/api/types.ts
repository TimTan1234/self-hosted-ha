export type DeviceType =
  | 'switch'
  | 'light'
  | 'climate'
  | 'cover'
  | 'fan'
  | 'sensor'
  | 'binary_sensor'
  | 'event'
  | 'media_player'
  | 'ev_charger'
  | 'vehicle'
  | (string & {});

export type DisplayAs =
  | 'light'
  | 'fan'
  | 'plug'
  | 'switch'
  | 'purifier'
  | 'heater'
  | 'tv'
  | 'speaker';

export interface Room {
  id: string;
  name: string;
  icon: string | null;
}

export interface DeviceBase {
  alias: string;
  name: string;
  default_name?: string;
  name_overridden?: boolean;
  room: string;
  default_room?: string;
  room_overridden?: boolean;
  type: DeviceType;
  display_as?: DisplayAs | null;
  default_display_as?: DisplayAs | null;
  display_overridden?: boolean;
  favorite: boolean;
  protect_power?: boolean;
  favorite_order?: number | null;
  discovered?: boolean;
  parent?: string | null;
  icon: string | null;
  options: Record<string, unknown>;
  actions: string[];
  available: boolean;
  last_changed: string | null;
  pending: boolean;
}

export interface SwitchDevice extends DeviceBase {
  type: 'switch';
  on: boolean;
}

export interface LightDevice extends DeviceBase {
  type: 'light';
  on: boolean;
  brightness: number | null;
  color_temp_k: number | null;
  rgb: [number, number, number] | null;
  min_color_temp_k: number | null;
  max_color_temp_k: number | null;
  color_modes: string[];
}

export interface ClimateDevice extends DeviceBase {
  type: 'climate';
  mode: string | null;
  current_temp: number | null;
  target_temp: number | null;
  target_temp_low: number | null;
  target_temp_high: number | null;
  fan_mode: string | null;
  hvac_action: string | null;
  modes: string[];
  fan_modes: string[];
  min_temp: number | null;
  max_temp: number | null;
}

export interface CoverDevice extends DeviceBase {
  type: 'cover';
  position: number | null;
  moving: boolean;
  state: string | null;
}

export interface FanDevice extends DeviceBase {
  type: 'fan';
  on: boolean;
  percentage: number | null;
  percentage_step: number | null;
  preset_mode: string | null;
  preset_modes: string[];
  oscillating: boolean | null;
  direction: 'forward' | 'reverse' | null;
}

export interface MediaPlayerDevice extends DeviceBase {
  type: 'media_player';
  state: string | null;
  playing: boolean;
  volume: number | null;
  title: string | null;
}

export interface SensorDevice extends DeviceBase {
  type: 'sensor';
  value: number | string | null;
  unit: string | null;
  device_class: string | null;
  filter_level?: number | null;
  filter_threshold?: number | null;
}

export interface BinarySensorDevice extends DeviceBase {
  type: 'binary_sensor';
  active: boolean;
  device_class: string | null;
  occupied?: boolean | null;
}

export interface EventDevice extends DeviceBase {
  type: 'event';
  last_event: string | null;
  last_event_at: string | null;
  event_types: string[];
  device_class: string | null;
}

export interface EVChargerSchedule {
  active?: boolean;
  start_at?: string | null;
  source?: string | null;
}

export interface EVChargerDevice extends DeviceBase {
  type: 'ev_charger';
  status: string | null;
  power_kw: number | null;
  current_a: number | null;
  current_limit_a: number | null;
  session_energy_kwh: number | null;
  charge_duration_s: number | null;
  duration_limit_hours: number | null;
  schedule: EVChargerSchedule | null;
  faults: string[];
}

export interface VehicleDevice extends DeviceBase {
  type: 'vehicle';
  soc: number | null;
  range_km: number | null;
  target_soc: number | null;
  charging: boolean | null;
}

export type Device =
  | SwitchDevice
  | LightDevice
  | ClimateDevice
  | CoverDevice
  | FanDevice
  | MediaPlayerDevice
  | SensorDevice
  | BinarySensorDevice
  | EventDevice
  | EVChargerDevice
  | VehicleDevice
  | DeviceBase;

export type ErrorCode =
  | 'unconfirmed'
  | 'superseded'
  | 'power_confirmation_required'
  | 'unknown_device'
  | 'unknown_scene'
  | 'unknown_action'
  | 'invalid_params'
  | 'forbidden'
  | 'ha_unavailable'
  | 'ha_error'
  | 'driver_unavailable'
  | 'driver_error'
  | 'rate_limited'
  | 'timeout'
  | 'internal';

export interface ActionResult {
  ok: boolean;
  alias: string | null;
  action: string | null;
  error: ErrorCode | null;
  message: string | null;
  context_id: string | null;
  superseded: boolean;
}

export type HistoryPoint = { t: number; v: number } | { t: number; s: string };

export interface History {
  alias: string;
  hours: number;
  points: HistoryPoint[];
}

export interface AttachedEntity {
  entity_id: string;
  domain: string;
  name: string;
  state: string;
  unit: string | null;
  device_class: string | null;
  entity_category: string | null;
  last_changed: string | null;
  alias: string | null;
}

export interface DeviceEntitiesResponse {
  alias: string;
  device_id: string | null;
  entities: AttachedEntity[];
}

export interface SceneAction {
  device: string;
  action: string;
  params: Record<string, unknown>;
}

export interface SceneAutoStateTrigger {
  device: string;
  kind: 'state';
  to: boolean | string;
  attr?: string | null;
  for_minutes?: number;
}

export interface SceneAutoNumericTrigger {
  device: string;
  kind: 'above' | 'below';
  value: number;
  attr?: string | null;
  for_minutes?: number;
}

export interface SceneAutoEventTrigger {
  device: string;
  kind: 'event';
  event_type?: string | null;
}

export type SceneAutoTrigger =
  | SceneAutoStateTrigger
  | SceneAutoNumericTrigger
  | SceneAutoEventTrigger;

export type SceneAutoDeviceCondition =
  | {
      device: string;
      kind: 'state';
      to: boolean | string;
      attr?: string | null;
    }
  | {
      device: string;
      kind: 'above' | 'below';
      value: number;
      attr?: string | null;
    };

export interface SceneAutoBetween {
  from: string;
  to: string;
}

export interface SceneAutoConditions {
  between?: SceneAutoBetween | null;
  days?: number[] | null;
  devices?: SceneAutoDeviceCondition[] | null;
}

export interface SceneAutoConfig {
  enabled: boolean;
  triggers: SceneAutoTrigger[];
  conditions?: SceneAutoConditions;
  cooldown_minutes?: number;
  vacancy_room?: string;
}

export interface SceneAutoStatus {
  last_fired: string | null;
  last_result: 'ok' | 'error' | null;
  last_error: string | null;
}

export interface Scene {
  version?: string;
  last_run?: { id: number; at: string; ok: boolean; reviewed?: string[]; failures: Array<Pick<ActionResult, 'alias' | 'action' | 'error'>> };
  id: string;
  name: string;
  icon: string | null;
  actions: SceneAction[];
  order?: number;
  auto?: SceneAutoConfig | null;
  auto_status?: SceneAutoStatus | null;
}

export interface SceneUpsertPayload {
  id?: string | null;
  name: string;
  icon: string | null;
  actions: SceneAction[];
  order?: number | null;
  auto?: SceneAutoConfig | null;
}

export interface KioskReading {
  device: string;
  attr?: string | null;
}

export type KioskScreensaverMode = 'clock' | 'wallpaper';

export interface KioskScreensaverConfig {
  mode: KioskScreensaverMode;
  wallpapers: string[];
  interval_s: number;
  night_dim: boolean;
  idle_s: number;
}

export interface KioskLayout {
  room: string;
  tiles: string[];
  readings: KioskReading[];
  scenes: string[];
  screensaver: KioskScreensaverConfig;
  customized: boolean;
}

export interface KioskLayoutPayload {
  tiles: string[];
  readings: KioskReading[];
  scenes: string[];
  screensaver: KioskScreensaverConfig;
}

export interface WallpaperItem {
  id: string;
  name: string;
  content_type: string;
  size: number;
  width: number | null;
  height: number | null;
  created_at: string;
  url: string;
}

export interface ScheduleSceneTarget {
  scene: string;
}

export interface ScheduleDeviceTarget {
  device: string;
  action: string;
  params: Record<string, unknown>;
}

export type ScheduleTarget = ScheduleSceneTarget | ScheduleDeviceTarget;

export interface ScheduleUntil {
  at: string;
  then: ScheduleTarget;
}

export interface Countdown {
  id: string;
  device: string;
  source: string;
  due: string;
  status: 'active' | 'sending' | 'review';
  reason: string | null;
}

export interface WeeklySchedule {
  skip?: { at: string; until?: string };
  version?: string;
  missed?: Partial<Record<'at' | 'until', string>>;
  missed_targets?: Partial<Record<'at' | 'until', ScheduleTarget>>;
  next_phases?: Partial<Record<'at' | 'until', string>>;
  blocked_by_power?: boolean;
  id: string;
  name: string;
  enabled: boolean;
  days: number[];
  at: string;
  then: ScheduleTarget;
  until: ScheduleUntil | null;
  next_run: string | null;
  last_run: string | null;
  last_result: 'ok' | 'error' | null;
  last_error: string | null;
}

export interface ScheduleUpsertPayload {
  id?: string | null;
  name: string;
  enabled: boolean;
  days: number[];
  at: string;
  then: ScheduleTarget;
  until: ScheduleUntil | null;
}

export interface ScheduleRunScope {
  rooms: Record<string, string | null>;
  scene_version?: string;
}

export interface ScheduleRunResponse {
  ok: boolean;
  schedule: string;
  phase: string;
  error: string | null;
}

export interface SceneRunResponse {
  ok: boolean;
  scene: string;
  results: ActionResult[];
}

export interface ActivityItem {
  id: number;
  ts: string;
  kind: 'action' | 'scene' | string;
  source: string;
  alias: string | null;
  action: string;
  params: Record<string, unknown>;
  ok: boolean;
  error: string | null;
  message: string | null;
  context_id: string | null;
  latency_ms: number | null;
}

export interface HealthResponse {
  status: 'ok' | 'degraded' | string;
  ha_connected: boolean;
  ha_auth_failed: boolean;
  ha_version: string | null;
  last_ha_event: string | null;
  ha_reconnects: number;
  ha_disconnects: number;
  ha_last_error: string | null;
  calls_total: number;
  calls_failed: number;
  devices: number;
  uptime_s: number;
}

export interface DiscoveryCandidate {
  entity_id: string;
  type: DeviceType;
  alias: string;
  name: string;
  room: string | null;
  area: string | null;
  device_id: string | null;
  device_name: string | null;
  manufacturer: string | null;
  model: string | null;
  first_seen: string | null;
  state: string | null;
  primary: boolean;
  parent_alias: string | null;
}

export interface DiscoveryIgnored {
  entity_id: string;
  name: string | null;
}

export interface DiscoveryResponse {
  candidates: DiscoveryCandidate[];
  ignored: DiscoveryIgnored[];
  last_scan_at: string | null;
  scan_mode: 'event' | 'poll';
  scan_error: string | null;
}

export interface DiscoveryAddPayload {
  alias?: string;
  name?: string;
  room?: string | null;
  type?: string;
}

export interface DeviceRemoveConflictDetail {
  message?: string;
  scenes?: string[];
  schedules?: string[];
  kiosk?: string[];
}

export interface WsSnapshotMessage {
  type: 'snapshot';
  devices: Record<string, Device>;
  rooms: Room[];
  ha_connected: boolean;
  scenes?: Scene[];
  schedules?: WeeklySchedule[];
  countdowns?: Countdown[];
  kiosk_layouts?: Record<string, KioskLayout>;
  discovery?: {
    count: number;
    total?: number;
    candidates: DiscoveryCandidate[];
  };
}

export interface WsDeviceUpdateMessage {
  type: 'device_update';
  alias: string;
  state: Device;
}

export interface WsDeviceAddedMessage {
  type: 'device_added';
  alias: string;
  state: Device;
}

export interface WsDeviceRemovedMessage {
  type: 'device_removed';
  alias: string;
}

export interface WsDiscoveryMessage {
  type: 'discovery';
  count: number;
  total?: number;
  candidates: DiscoveryCandidate[];
}

export interface WsConnectionMessage {
  type: 'connection';
  ha_connected: boolean;
}

export interface WsActivityMessage {
  type: 'activity';
  item: ActivityItem;
}

export interface WsActionResultMessage {
  type: 'action_result';
  request_id: string | null;
  ok: boolean;
  error: ErrorCode | null;
  message: string | null;
  superseded?: boolean;
}

export interface WsPongMessage {
  type: 'pong';
}

export interface WsErrorMessage {
  type: 'error';
  error: 'invalid_message' | 'unknown_message_type' | string;
  request_id?: string | null;
}

export interface WsAutomationMessage {
  type: 'automation';
  change?: 'run' | 'enabled' | string;
  rule: string;
  trigger?: string;
  ok?: boolean;
  error?: string | null;
  duration_ms?: number | null;
  run_count?: number;
  last_run?: string | null;
  next_run?: string | null;
  enabled?: boolean;
  [key: string]: unknown;
}

export interface WsScenesMessage {
  type: 'scenes';
  scenes: Scene[];
}

export interface WsCountdownsMessage {
  type: 'countdowns';
  countdowns: Countdown[];
}

export interface WsSchedulesMessage {
  type: 'schedules';
  schedules: WeeklySchedule[];
}

export interface WsKioskMessage {
  type: 'kiosk';
  room: string;
  layout: KioskLayout;
}

export interface AutomationRule {
  target_aliases?: string[];
  target_scenes?: string[];
  references?: string[];
  next_run?: string | null;
  name: string;
  description: string | null;
  module: string;
  triggers: string[];
  enabled: boolean;
  last_run: string | null;
  last_result: 'ok' | 'error' | string | null;
  last_error: string | null;
  last_duration_ms: number | null;
  run_count: number;
  error_count: number;
  skipped_count: number;
  load_error: string | null;
}

export interface AutomationRunResponse {
  ok: boolean;
  rule: string;
  trigger: string;
  error: string | null;
  duration_ms: number | null;
}

export interface HubDiagnostics {
  synced: boolean;
  has_power_conflict: boolean;
  power_conflicts?: string[];
  backup?: {
    status: 'unknown' | 'passed' | 'failed';
    checked_at: string | null;
    last_success_at: string | null;
  };
}

export interface TerminalProfile {
  name: string;
  person: string | null;
  admin: boolean;
}

export interface DeviceTokenInfo {
  person?: string | null;
  id: number;
  name: string;
  created_at: string;
  last_used_at: string | null;
  revoked: boolean;
}

export interface IssuedDeviceToken extends DeviceTokenInfo {
  token: string;
}

export interface AdminRuleDuration {
  rule: string;
  count: number;
  average_ms: number;
  max_ms: number;
}

export interface AdminMetrics {
  ha_disconnects: number;
  calls_total: number;
  calls_failed: number;
  call_failure_rate: number;
  rule_durations: AdminRuleDuration[];
}

export interface AssistantSuggestionsRefreshInfo {
  at: string;
  returned: number;
  valid: number;
  dropped: number;
  repaired: number;
  reasons: string[];
}

export interface AssistantStatus {
  enabled: boolean;
  wakeword_enabled?: boolean;
  live_quota_available?: boolean;
  name: string;
  requests_today: number;
  daily_limit: number;
  speaker_playback: boolean;
  suggestions_last_refresh?: AssistantSuggestionsRefreshInfo | null;
}

export interface AssistantActionDone {
  alias?: string;
  action?: string;
  params?: Record<string, unknown>;
  scene?: string;
  name?: string;
  ok: boolean;
  message?: string | null;
}

export type AssistantPendingStatus =
  | 'pending'
  | 'executing'
  | 'confirmed'
  | 'rejected'
  | 'expired'
  | 'failed'
  | 'interrupted';

export interface AssistantPendingItem {
  id: string;
  kind: string;
  summary: string;
  status: AssistantPendingStatus;
  created_at: string;
  expires_at: string;
}

export interface AssistantInlineError {
  code: string;
  message: string;
}

export interface AssistantChatResponse {
  conversation_id: string;
  reply_text: string;
  actions_done: AssistantActionDone[];
  pending: AssistantPendingItem[];
  audio_url?: string;
  played_on?: string;
  audio_error?: AssistantInlineError;
  error?: AssistantInlineError;
}

export interface AssistantVoiceResponse extends AssistantChatResponse {
  transcript: string | null;
}

export interface AssistantPendingConfirmResponse {
  ok: boolean;
  pending: AssistantPendingItem;
  result?: unknown;
}

export interface AssistantPendingRejectResponse {
  ok: boolean;
  pending: AssistantPendingItem;
}

export interface AssistantSuggestion {
  id: string;
  kind: 'scene' | 'schedule' | 'auto' | string;
  title: string;
  reason: string;
  payload: Record<string, unknown>;
  created_at: string;
}

export interface AssistantAcceptSuggestionResponse {
  ok: boolean;
  kind: 'scene' | 'schedule' | 'auto' | string;
  created: Scene | WeeklySchedule;
}

export interface WsAssistantPendingMessage {
  type: 'assistant_pending';
  event: string;
  pending: AssistantPendingItem;
}

export interface WsAssistantSuggestionsMessage {
  type: 'assistant_suggestions';
  count: number;
}

export interface WsAssistantWakeMessage {
  type: 'assistant.wake';
  room: string | null;
  terminal: string | null;
}

export type LiveEndReason =
  | 'idle'
  | 'farewell'
  | 'replaced'
  | 'max_duration'
  | 'quota'
  | 'busy'
  | 'unavailable'
  | 'upstream_error'
  | 'client';

export interface LiveClientStartMessage {
  type: 'start';
  conversation_id?: string;
  room?: string;
  client_id?: string;
}

export interface LiveClientTextMessage {
  type: 'text';
  text: string;
}

export interface LiveClientEndMessage {
  type: 'end';
}

export type LiveClientMessage =
  | LiveClientStartMessage
  | LiveClientTextMessage
  | LiveClientEndMessage;

export type LiveServerMessage =
  | { type: 'ready'; model: string; conversation_id: string }
  | { type: 'transcript'; role: 'user' | 'assistant'; text: string; final: boolean }
  | { type: 'interrupted' }
  | { type: 'turn_complete' }
  | { type: 'action'; action: AssistantActionDone }
  | { type: 'pending'; pending: AssistantPendingItem }
  | { type: 'warning'; code: 'max_duration' | 'quota' | string; seconds_left: number }
  | { type: 'error'; code: string; message: string }
  | { type: 'ended'; reason: LiveEndReason | string };

export type WsServerMessage =
  | WsSnapshotMessage
  | WsDeviceUpdateMessage
  | WsDeviceAddedMessage
  | WsDeviceRemovedMessage
  | WsDiscoveryMessage
  | WsConnectionMessage
  | WsActivityMessage
  | WsActionResultMessage
  | WsPongMessage
  | WsErrorMessage
  | WsAutomationMessage
  | WsScenesMessage
  | WsCountdownsMessage
  | WsSchedulesMessage
  | WsKioskMessage
  | WsAssistantPendingMessage
  | WsAssistantSuggestionsMessage
  | WsAssistantWakeMessage;

export interface WsActionRequest {
  type: 'action';
  request_id: string;
  alias: string;
  action: string;
  params: Record<string, unknown>;
}

export interface WsPingRequest {
  type: 'ping';
}

export type WsClientMessage = WsActionRequest | WsPingRequest;

export const ERROR_MESSAGES: Record<ErrorCode, string> = {
  unconfirmed: '已发送，设备状态尚未确认',
  superseded: '已被后续操作替代',
  power_confirmation_required: '设备受断电保护，请更新页面并手动确认关闭',
  unknown_device: '设备不存在，请刷新',
  unknown_scene: '设备不存在，请刷新',
  unknown_action: '操作无效',
  invalid_params: '操作无效',
  forbidden: '该操作不允许在场景或定时中执行',
  ha_unavailable: '智能家居中枢未连接',
  ha_error: '设备没有执行',
  driver_unavailable: '充电桩服务未连接',
  driver_error: '充电桩执行失败',
  rate_limited: '充电桩正在保护继电器，请稍后再试',
  timeout: '设备没有响应',
  internal: '系统错误',
};

export function chineseDetail(detail?: string | null): string {
  if (!detail || !/[一-鿿]/u.test(detail)) return '';
  return detail.replace(/[a-zA-Z_][a-zA-Z0-9_.:/-]*/g, '').replace(/[（(]\s*[）)]/g, '')
    .replace(/^[\s，,：:]+|[\s，,：:]+$/g, '');
}

export function formatErrorMessage(
  error: ErrorCode | string | null | undefined,
  detail?: string | null,
): string {
  const base = error && Object.hasOwn(ERROR_MESSAGES, error) ? ERROR_MESSAGES[error as ErrorCode] :
    chineseDetail(error) || '设备没有执行';
  const extra = chineseDetail(detail);
  return extra && extra !== base ? base + '，' + extra : base;
}
