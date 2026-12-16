<script setup lang="ts">
import { useId } from 'vue';
defineProps<{ night: boolean }>();
const id = useId();
</script>

<template>
  <svg viewBox="0 0 610 240" aria-hidden="true" preserveAspectRatio="xMaxYMid slice">
    <defs>
      <linearGradient :id="id+'sky'" x2="0" y2="1">
        <stop :stop-color="night ? '#10233b' : '#4787a1'" />
        <stop offset=".45" :stop-color="night ? '#486787' : '#ffcc97'" />
        <stop offset=".67" :stop-color="night ? '#9caaba' : '#fff1ba'" />
      </linearGradient>
      <linearGradient :id="id+'water'" x2="0" y2="1">
        <stop :stop-color="night ? '#718da5' : '#e9bc93'"/>
        <stop offset="1" :stop-color="night ? '#142e45' : '#25556a'"/>
      </linearGradient>
      <linearGradient :id="id+'veil'">
        <stop stop-color="var(--lake)" />
        <stop offset=".57" stop-color="var(--lake)" stop-opacity="0"/>
      </linearGradient>
      <radialGradient :id="id+'glow'">
        <stop stop-color="#fff6db" stop-opacity=".52"/><stop offset="1" stop-color="#fff1df" stop-opacity="0"/>
      </radialGradient>
      <path :id="id+'fir'" d="M0 0l-4 13 2-1-6 13 4-2-7 14 10-2v6h2v-6l10 2-7-14 4 2-6-13 2 1Z" />
    </defs>
    <rect width="610" height="165" :fill="'url(#'+id+'sky)'"/>
    <g v-if="night" fill="#fffae3">
      <circle v-for="n in 52" :key="n" :cx="n*179%610" :cy="n*n*37%103" :r=".4+n%4*.18" :opacity=".28+n%5*.14"/>
    </g>
    <circle cx="398" cy="76" r="83" :fill="'url(#'+id+'glow)'"/>
    <circle cx="398" cy="76" :r="night ? 17 : 27" fill="#fff3d8"/>
    <path d="M0 132L130 105L190 117L256 73L272 81L288 80L350 110L366 107L405 124L468 90L520 106L610 63V166H0Z" fill="#416481" opacity=".67"/>
    <path d="M0 80L112 76L210 112L245 109L266 119L320 128L358 144L455 122L520 82L610 108V165H0Z" fill="#31556b"/>
    <path d="M0 89Q166 100 239 132L355 159H0ZM610 79L571 83L510 122L477 132L410 156H610Z" fill="#1f4156"/>
    <rect y="155" width="610" height="85" :fill="'url(#'+id+'water)'"/>
    <g stroke="#fff2cb" stroke-linecap="round">
      <path v-for="n in 34" :key="n" :d="'M'+(394-n%7*2+Math.sin(n*12)*n*.6)+' '+(155+n*2.4)+'h'+(4+n%8*2)" :opacity=".7-n*.018"/>
    </g>
    <g fill="#132f40">
      <path d="M610 121L551 149L461 162L610 177ZM0 114L213 144L329 170L0 193Z"/>
      <use v-for="n in 36" :key="n" :href="'#'+id+'fir'" :transform="'translate('+(488+n*4)+' '+(158-n*.6)+') scale('+(n%5*.09+n*.019)+') translate(0 -40)'"/>
    </g>
    <g fill="#0a202e">
      <path d="M0 171L199 183L310 211L369 240H0ZM454 240L520 213L610 190V240Z"/>
      <use v-for="n in 11" :key="n" :href="'#'+id+'fir'" :transform="'translate('+(500+n*11)+' '+(232-n*2)+') scale('+(n%3*.55+n*.21)+') translate(0 -40)'"/>
    </g>
    <rect width="610" height="240" :fill="'url(#'+id+'veil)'"/>
  </svg>
</template>
