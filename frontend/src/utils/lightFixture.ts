import type { LightDevice } from '@/api/types';

export type LightFixture = 'ceiling' | 'monitor_bar' | 'strip' | 'bedside' | 'pendant' | 'floor';

export interface LightFixtureMeta {
  id: LightFixture;
  label: string;
  caption: string;
}

export const LIGHT_FIXTURES: ReadonlyArray<LightFixtureMeta> = [
  { id: 'ceiling', label: '吸顶灯', caption: '吸顶灯盘' },
  { id: 'monitor_bar', label: '屏幕挂灯', caption: '屏幕挂灯' },
  { id: 'strip', label: '灯带', caption: '氛围灯带' },
  { id: 'bedside', label: '台灯', caption: '床头台灯' },
  { id: 'pendant', label: '吊灯', caption: '餐桌吊灯' },
  { id: 'floor', label: '落地灯', caption: '落地灯' },
];

const FIXTURE_ALIASES: Record<string, LightFixture> = {
  ceiling: 'ceiling',
  ceiling_light: 'ceiling',
  monitor_bar: 'monitor_bar',
  monitor: 'monitor_bar',
  monitor_light: 'monitor_bar',
  monitor_lamp: 'monitor_bar',
  screenbar: 'monitor_bar',
  screen_bar: 'monitor_bar',
  screen_light: 'monitor_bar',
  light_bar: 'monitor_bar',
  lightbar: 'monitor_bar',
  strip: 'strip',
  led_strip: 'strip',
  light_strip: 'strip',
  lightstrip: 'strip',
  cove: 'strip',
  backlight: 'strip',
  bedside: 'bedside',
  bed_light: 'bedside',
  table_lamp: 'bedside',
  desk_lamp: 'bedside',
  pendant: 'pendant',
  chandelier: 'pendant',
  floor: 'floor',
  floor_lamp: 'floor',
  floor_light: 'floor',
};

const ICON_FIXTURE_MAP: Array<[string, LightFixture]> = [
  ['mdi:led-strip', 'strip'],
  ['mdi:floor-lamp', 'floor'],
  ['mdi:desk-lamp', 'bedside'],
  ['mdi:lamp', 'bedside'],
  ['mdi:chandelier', 'pendant'],
  ['mdi:ceiling-light', 'ceiling'],
];

const MONITOR_BAR_RE =
  /挂灯|屏幕灯|显示器|显示屏|screen.?bar|monitor.?(bar|light|lamp)|light.?bar/i;
const STRIP_RE =
  /灯带|灯条|氛围带|背光|背景灯|灯槽|led.?strip|light.?strip|strip|backlight|cove/i;
const FLOOR_RE = /落地灯|立灯|floor.?(lamp|light)/i;
const PENDANT_RE = /吊灯|餐吊|吧台灯|pendant|chandelier/i;
const BEDSIDE_RE =
  /床头|台灯|桌灯|书桌灯|小夜灯|bed.?light|bedside|table.?lamp|desk.?lamp|night.?light/i;

export function normalizeLightFixture(raw: unknown): LightFixture | null {
  if (typeof raw !== 'string') return null;
  const key = raw.trim().toLowerCase().replace(/[\s-]+/g, '_');
  return FIXTURE_ALIASES[key] ?? null;
}

export function inferLightFixture(
  device: Pick<LightDevice, 'alias' | 'name' | 'icon' | 'options'>,
): LightFixture {
  const fromOption = normalizeLightFixture(device.options?.fixture);
  if (fromOption) return fromOption;

  const icon = device.icon?.trim().toLowerCase() ?? '';
  if (icon) {
    for (const [prefix, fixture] of ICON_FIXTURE_MAP) {
      if (icon.startsWith(prefix)) return fixture;
    }
  }

  const hay = `${device.name ?? ''} ${device.alias ?? ''}`;
  if (MONITOR_BAR_RE.test(hay)) return 'monitor_bar';
  if (STRIP_RE.test(hay)) return 'strip';
  if (FLOOR_RE.test(hay)) return 'floor';
  if (PENDANT_RE.test(hay)) return 'pendant';
  if (BEDSIDE_RE.test(hay)) return 'bedside';
  return 'ceiling';
}

export function resolveLightFixture(
  device: Pick<LightDevice, 'alias' | 'name' | 'icon' | 'options'>,
  localOverride?: LightFixture | null,
): LightFixture {
  return localOverride ?? inferLightFixture(device);
}

export function getLightFixtureMeta(fixture: LightFixture): LightFixtureMeta {
  return LIGHT_FIXTURES.find((item) => item.id === fixture) ?? LIGHT_FIXTURES[0]!;
}
