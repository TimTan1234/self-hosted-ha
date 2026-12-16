<script setup lang="ts">
import { computed, useId } from 'vue';
import type { Device } from '@/api/types';
import { effectiveDisplayType, isAirPurifierDevice, isControllableActive } from '@/utils/deviceMeta';
import { kelvinToRgb } from '@/utils/colorTemp';
import { useDevicesStore } from '@/stores/devices';
import { useUiStore } from '@/stores/ui';

const props = defineProps<{ room: string; devices: Device[] }>();
const devices = useDevicesStore();
const ui = useUiStore();
const id = useId();
const paint = (name: string) => 'url(#' + id + name + ')';
const studio = computed(() => props.room === 'gaming_room');
const bedroom = computed(() => props.room.startsWith('bedroom'));
const living = computed(() => props.room === 'living_room');
const active = computed(() => props.devices.filter(d => !devices.isDeviceOffline(d.alias) &&
  !devices.isDevicePending(d.alias) && isControllableActive(d)));
const lights = computed(() => active.value.filter(d => effectiveDisplayType(d) === 'light'));
const strip = computed(() => lights.value.find(d => d.alias === 'gaming_room.light_strip'));
const monitor = computed(() => lights.value.find(d => d.alias === 'gaming_room.monitor_light'));
const tint = computed(() => lights.value.find(d => 'rgb' in d && d.rgb) ?? lights.value[0]);
const fan = computed(() => active.value.find(d => effectiveDisplayType(d) === 'fan' && !isAirPurifierDevice(d)));
const clean = computed(() => active.value.some(isAirPurifierDevice));
const hasPurifier = computed(() => props.devices.some(isAirPurifierDevice));
const hasFan = computed(() => props.devices.some(d => effectiveDisplayType(d) === 'fan' && !isAirPurifierDevice(d)));
function hue(d?: Device) {
  if (!d || !('rgb' in d)) return '#ffd394';
  if (d.rgb) return 'rgb(' + d.rgb.join(',') + ')';
  if (!d.color_temp_k) return '#ffd394';
  const c = kelvinToRgb(d.color_temp_k);
  return 'rgb(' + [c.r, c.g, c.b].join(',') + ')';
}
function power(d?: Device) {
  if (!d) return 0;
  return 'brightness' in d && d.brightness != null ? .18 + .82 * d.brightness / 100 : 1;
}
</script>

<template>
  <svg viewBox="0 0 600 260" aria-hidden="true" :class="{ lit: lights.length > 0 }">
    <defs>
      <linearGradient :id="id+'sky'" x2="0" y2="1">
        <stop :stop-color="ui.isNight ? '#142346' : '#638db6'"/>
        <stop offset=".57" :stop-color="ui.isNight ? '#42487d' : '#ecb0a2'"/>
        <stop offset="1" :stop-color="ui.isNight ? '#cd827e' : '#ffeaba'"/>
      </linearGradient>
      <linearGradient :id="id+'fabric'" x2=".17" y2="1">
        <stop :stop-color="bedroom ? '#b99482' : '#87a59e'"/>
        <stop offset="1" :stop-color="bedroom ? '#59445b' : '#36505a'"/>
      </linearGradient>
      <linearGradient :id="id+'metal'">
        <stop stop-color="#788fa2"/><stop offset=".38" stop-color="#d4dedb"/><stop offset="1" stop-color="#708495"/>
      </linearGradient>
      <radialGradient v-for="(source, key) in { light: tint, strip, monitor }" :id="id+key" :key="key">
        <stop :stop-color="hue(source)" stop-opacity=".72"/>
        <stop offset="1" :stop-color="hue(source)" stop-opacity="0"/>
      </radialGradient>
      <g :id="id+'view'">
        <rect width="360" height="190" :fill="paint('sky')"/>
        <g v-if="ui.isNight" fill="#d2e3ff">
          <circle v-for="i in 39" :key="i" :cx="i*91%355" :cy="i*i*7%97" :r="i%3 ? .7 : 1.3"/>
          <path d="M257 31A21 21 0 1 0 284 57A23 23 0 0 1 257 31" fill="#fff0cd"/>
        </g>
        <g v-else fill="#fff2c9">
          <circle cx="248" cy="67" r="25"/>
          <path d="M31 54h116l-39-4-21-6-17 5zM177 79h146l-44-4-26 2-54-3z" opacity=".45"/>
        </g>
        <path d="M0 111L60 81L95 98L139 67L212 118L282 93L360 123V190H0Z" fill="#776a89"/>
        <path d="M0 122L45 97L105 129L201 93L253 113L325 74L360 89V190H0Z" fill="#415575"/>
        <path d="M0 136Q117 104 195 136T360 99V190H0Z" fill="#293e59"/>
        <path d="M0 147H360V190H0Z" fill="#7388a6"/>
        <path d="M80 151h97m14 7h98m-157 6h113m-18 7h40" stroke="#ffc795" stroke-width="2" opacity=".6"/>
        <path d="M0 137L186 190H0M360 129L217 190H360" fill="#172d40"/>
        <path v-for="i in 14" :key="i" d="M0 0l-7 24h4l-6 13H9L3 24H7Z" fill="#193348"
          :transform="'translate('+(i%2 ? i*6 : 360-i*6)+' '+(103+i*4)+')'"/>
      </g>
      <g :id="id+'plant'" fill="#284645">
        <path d="M0 0Q-82-58-49-87Q-15-73 0 0M0 0Q-24-121 6-135Q29-99 0 0M0 0Q12-105 52-97Q60-53 0 0"/>
        <path d="M0 0Q-66-11-69-45Q-28-53 0 0M0 0Q22-50 60-48Q45-9 0 0" fill="#4b786b"/>
        <path d="M0 5L-44-76M0 5L5-117M0 5L45-85" fill="none" stroke="#799181" stroke-width="2"/>
        <path d="M-33-6H33L25 54H-25Z" fill="#172736"/>
        <path d="M-34-6H34V3H-34Z" fill="#586474"/>
      </g>
      <g :id="id+'fan'">
        <path d="M0 0V98M-28 98H28" stroke="#a2b2bb" stroke-width="7" stroke-linecap="round"/>
        <circle r="42" fill="#213344" stroke="#829bac" stroke-width="3"/>
        <g :class="{ turning: fan }" :style="{ animationDirection: fan && 'direction' in fan && fan.direction === 'reverse' ? 'reverse' : 'normal' }">
          <path v-for="i in 5" :key="i" :transform="'rotate('+i*72+')'" d="M0 0Q-9-40 12-35Q29-29 5 0Z" fill="#9dbac6"/>
        </g>
        <circle v-for="i in 4" :key="i" :r="i*9" fill="none" stroke="#294155" stroke-width="1.6"/>
        <circle r="9" fill="#cad6da"/>
      </g>
    </defs>
    <ellipse class="light-pool" cx="275" cy="154" rx="270" ry="220" :fill="paint('light')" :opacity="power(tint)*.56"/>
    <g v-if="studio">
      <g stroke="#111e30" stroke-width="6" opacity=".36">
        <path v-for="i in 19" :key="i" :d="'M'+(375+i*12)+' 0v260'"/>
      </g>
      <ellipse cx="249" cy="100" rx="231" ry="160" :fill="paint('monitor')" :opacity="power(monitor)"/>
      <path d="M249 159v44m-49 3h98" stroke="#0d1928" stroke-width="14"/>
      <rect x="93" y="28" width="312" height="152" rx="9" fill="#0b1625" stroke="#566577" stroke-width="2"/>
      <use :href="'#'+id+'view'" transform="translate(101 36) scale(.822 .71)"/>
      <rect x="151" y="27" width="196" height="8" rx="4" fill="#19232d"/>
      <path class="monitor-bar" d="M157 34H341" stroke-width="4" stroke-linecap="round" :stroke="hue(monitor)" :opacity="power(monitor)"/>
      <g v-for="x in [41,414]" :key="x" :transform="'translate('+x+' 139)'">
        <rect width="39" height="70" rx="5" fill="#101c2b"/>
        <circle cx="19" cy="19" r="8" fill="#304457"/>
        <circle cx="19" cy="47" r="14" fill="#0b121e" stroke="#395064" stroke-width="3"/>
        <circle cx="19" cy="47" r="7" fill="#233749"/>
      </g>
      <rect x="475" y="64" width="92" height="144" rx="6" fill="#111d2b" stroke="#405164" stroke-width="2"/>
      <rect x="485" y="73" width="59" height="126" rx="6" fill="#1e2a3b"/>
      <g v-for="y in [106,166]" :key="y">
        <circle cx="514" :cy="y" r="23" stroke="#405166" stroke-width="4" fill="#111e30"/>
        <circle cx="514" :cy="y" r="23" :stroke="hue(strip)" :opacity="power(strip)" stroke-width="3" fill="none"/>
      </g>
      <path d="M555 76V196" stroke="#314459" stroke-width="3"/>
      <ellipse cx="286" cy="219" rx="320" ry="69" :fill="paint('strip')" :opacity="power(strip)"/>
      <path d="M12 209H584V224H12Z" fill="#19273a"/>
      <path d="M24 224H42V260H24ZM548 224H566V260H548Z" fill="#101a2a"/>
      <path class="desk-strip" d="M13 210H583" :stroke="hue(strip)" :opacity="power(strip)" stroke-width="5"/>
      <path d="M153 260L166 212Q170 194 189 194H307Q327 194 330 212L345 260" fill="#101c2d" stroke="#354457" stroke-width="3"/>
      <path d="M183 260L195 210H300L313 260" fill="#243245"/>
      <path d="M223 209H272L267 219H228Z" fill="#0f1c2a"/>
    </g>
    <g v-else>
      <g :transform="bedroom ? 'translate(114 0)' : 'translate(91 0)'">
        <use :href="'#'+id+'view'"/>
        <path d="M-20 0H380V9H-20Z" fill="#1c3041"/>
        <path d="M0 0V190H360V0M90 0V190M270 0V190" fill="none" stroke="#1c3041" stroke-width="8"/>
        <path d="M-19 0H42L19 119L32 212H-19ZM379 0H316L343 119L326 212H379Z" fill="#bcc3bd" opacity=".74"/>
        <path d="M-8 0L1 119L-8 212M367 0L355 119L369 212" stroke="#637883" stroke-width="10" fill="none" opacity=".54"/>
      </g>
      <g v-if="living">
        <use :href="'#'+id+'plant'" transform="translate(65 202) scale(.95)"/>
        <path d="M131 239V260M400 239V260" stroke="#172636" stroke-width="12"/>
        <rect x="117" y="136" width="302" height="113" rx="21" fill="#213744"/>
        <rect v-for="x in [132,269]" :key="x" :x="x" y="129" width="134" height="78" rx="17" :fill="paint('fabric')"/>
        <path d="M161 160l55-10 10 48-58 11Z" fill="#e1af7e"/>
        <path d="M174 163l39 26m-32-30 34 22" stroke="#f0d3a5" stroke-width="3"/>
        <rect x="128" y="201" width="280" height="30" rx="12" fill="#73938e"/>
        <rect v-for="x in [101,393]" :key="x" :x="x" y="177" width="41" height="73" rx="13" fill="#394f59"/>
        <path d="M201 260l9-29m106 0 9 29" stroke="#162737" stroke-width="7"/>
        <ellipse cx="263" cy="231" rx="81" ry="8" fill="#b88c69"/>
        <path d="M243 229l-3-17h25l-3 17Z" fill="#ebd5b3"/>
        <use v-if="hasFan" :href="'#'+id+'fan'" transform="translate(465 145) scale(1.04)"/>
        <g v-if="hasPurifier" transform="translate(518 146) scale(.9 1)">
          <rect width="79" height="112" rx="11" :fill="paint('metal')"/>
          <ellipse cx="39" cy="6" rx="35" ry="7" fill="#2c4557"/>
          <circle cx="39" cy="32" r="11" fill="#213748" :stroke="clean ? '#79edce' : '#84969a'" stroke-width="3"/>
          <path v-for="i in 10" :key="i" :d="'M8 '+(52+i*5)+'h63'" stroke="#536877" stroke-dasharray="2 3" stroke-width="2"/>
          <g v-if="clean" class="air" stroke="#c3fff6" stroke-width="2" fill="none" stroke-linecap="round">
            <path d="M28-8q-10-10 0-24M43-13q-10-10 0-28M58-9q-10-10 0-21"/>
          </g>
        </g>
      </g>
      <g v-else-if="bedroom">
        <rect x="124" y="129" width="342" height="122" rx="24" fill="#453b4d"/>
        <rect v-for="x in [137,224,311,398]" :key="x" :x="x" y="138" width="55" height="76" rx="21" fill="#645060"/>
        <rect v-for="x in [156,297]" :key="x" :x="x" y="155" width="134" height="48" rx="16" fill="#e6d5c8"/>
        <path d="M116 187H471L491 243H97Z" :fill="paint('fabric')"/>
        <path d="M115 187H472L477 199H110Z" fill="#d2b4a3"/>
        <rect x="97" y="228" width="394" height="28" rx="8" fill="#35404f"/>
        <path d="M335 198H435L455 251H346Z" :fill="room === 'bedroom_pooyee' ? '#66918d' : '#8b7698'"/>
        <path d="M337 211h104m-102 7h104" stroke="#eadfd7" stroke-width="2" opacity=".6"/>
        <path d="M36 208H113V260H36Z" fill="#4f4144"/>
        <path d="M33 208H117M73 208V150" stroke="#c99c79" stroke-width="6"/>
        <ellipse cx="73" cy="146" rx="75" ry="122" :fill="paint('light')" :opacity="power(tint)"/>
        <path d="M48 105H99L117 156H30Z" :fill="tint ? hue(tint) : '#8e8990'"/>
        <use v-if="hasFan" :href="'#'+id+'fan'" transform="translate(538 146) scale(1.03)"/>
        <use v-else :href="'#'+id+'plant'" transform="translate(532 206)"/>
      </g>
      <use v-else :href="'#'+id+'plant'" transform="translate(461 196) scale(1.2)"/>
    </g>
  </svg>
</template>

<style scoped>
svg { display: block; width: 100%; height: 100%; }
.light-pool, .monitor-bar, .desk-strip { transition: opacity 200ms; }
.turning { animation: spin 3.2s linear infinite; }
.air { animation: rise 2.8s ease-in-out infinite; }
@keyframes spin { to { transform: rotate(360deg); } }
@keyframes rise { 50% { transform: translateY(-6px); opacity: .45; } }
@media (prefers-reduced-motion: reduce) {
  .turning, .air { animation: none; }
  .light-pool, .monitor-bar, .desk-strip { transition: none; }
}
</style>
