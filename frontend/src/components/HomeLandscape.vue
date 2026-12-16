<script setup lang="ts">
import { useId } from 'vue';

defineProps<{ night: boolean; lit: boolean }>();
const id = useId();
</script>

<template>
  <svg viewBox="0 0 520 210" aria-hidden="true" preserveAspectRatio="xMaxYMax meet">
    <defs>
      <linearGradient :id="id + 'sky'" x2="0" y2="1">
        <stop :stop-color="night ? '#142334' : '#577e9e'" />
        <stop offset=".73" :stop-color="night ? '#465067' : '#ffc897'" />
      </linearGradient>
      <linearGradient :id="id + 'glass'" x2=".2" y2="1">
        <stop :stop-color="lit ? '#ffd595' : '#426173'" />
        <stop offset="1" :stop-color="lit ? '#ad653c' : '#243544'" />
      </linearGradient>
      <linearGradient :id="id + 'fade'">
        <stop stop-color="var(--horizon)" />
        <stop offset="0.42" stop-color="var(--horizon)" stop-opacity="0" />
      </linearGradient>
      <g :id="id + 'pine'">
        <path d="M0 0L-9 22H-5L-14 38H-8L-18 58H18L8 38H14L5 22H9Z" />
        <path d="M-2 55H2V69H-2Z" />
      </g>
    </defs>
    <rect width="520" height="210" :fill="'url(#'+id+'sky)'"/>
    <circle cx="394" cy="54" :r="night ? 15 : 23" :fill="night ? '#d2d6d8' : '#ffe2b3'"/>
    <path v-if="night" fill="#dde9ec" d="M231 20h2v2h-2zM305 43h2v2h-2zM478 33h2v2h-2zM170 69h2v2h-2zM429 13h2v2h-2z"/>
    <path d="M0 132Q63 103 111 112L217 68L272 95L346 78L382 102L493 53L520 62V210H0Z" fill="#415870" opacity=".68"/>
    <path d="M0 157L136 102L259 146L337 108L383 116L520 71V210H0Z" fill="#2f485d"/>
    <g fill="#213d48">
      <use v-for="x in [98,123,158,179,407,435,461,488,510]" :key="x"
        :href="'#'+id+'pine'" :transform="'translate('+x+' '+(87+x%33)+') scale(1.4)'" />
    </g>
    <path d="M0 170Q150 131 265 154T520 126V210H0Z" fill="#1a313a"/>
    <!-- Cantilevered roof and recessed glazing -->
    <path d="M225 129V77L331 60L416 83V128Z" fill="#182c36"/>
    <path d="M225 129V77L331 60V129Z" fill="#51616a"/>
    <path d="M209 77L332 54L430 81V87L332 63L209 84Z" fill="#102430"/>
    <path d="M244 119V86L319 75V119ZM346 84L398 96V120H346Z" :fill="'url(#'+id+'glass)'"/>
    <path d="M169 123H424V178H169Z" fill="#152832"/>
    <path d="M169 123H293V178H169Z" fill="#485967"/>
    <path d="M155 117L291 110L443 123V131L291 120L155 125Z" fill="#0f222a"/>
    <path d="M181 134L273 131V173H181ZM314 134L409 139V172H314Z" :fill="'url(#'+id+'glass)'"/>
    <path d="M269 81V119M295 79V116M372 87V121M210 131V175M242 130V174M347 135V174M378 135V174" stroke="#23353b" stroke-width="4"/>
    <path d="M161 176H428V184H161ZM193 166H229V173H193ZM363 166H399V172H363Z" fill="#101f28"/>
    <path d="M0 169L143 155L235 210H0ZM333 210L520 138V210Z" fill="#0e222a"/>
    <g fill="#10252b">
      <use :href="'#'+id+'pine'" transform="translate(143 72) scale(1.85)" />
      <use :href="'#'+id+'pine'" transform="translate(463 56) scale(2.1)" />
      <use :href="'#'+id+'pine'" transform="translate(499 92) scale(1.7)" />
    </g>
    <rect width="520" height="210" :fill="'url(#'+id+'fade)'"/>
  </svg>
</template>
