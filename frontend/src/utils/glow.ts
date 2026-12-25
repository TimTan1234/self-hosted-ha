export function glowChannel(index: number, layers: number) {
  return index < layers ? index : index - layers + 12;
}
