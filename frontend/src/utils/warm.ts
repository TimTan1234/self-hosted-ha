type Car = Awaited<ReturnType<typeof import('@/spatial/garage')['load']>>;
let car: Promise<Car> | undefined;
/** Unpacks the car once. A failed attempt is forgotten, so the next visit can try again. */
export function loadCar() {
  return car ??= import('@/spatial/garage').then(m => m.load(new AbortController().signal))
    .catch(error => { car = undefined; throw error; });
}

/** Fetches the next pages while the 3D home page is idle, so that the first tap does not wait for them. */
export function warm(garage: boolean) {
  if ((navigator as { connection?: { saveData?: boolean } }).connection?.saveData) return;
  const fetch = () => {
    const parts: Promise<unknown>[] = [import('@/views/RoomView.vue'), import('@/components/RoomStage.vue')];
    if (garage) parts.push(import('@/components/details/GarageStage.vue'), import('@/components/details/GarageCanvas.vue'), loadCar());
    for (const part of parts) part.catch(() => undefined);
  };
  if ('requestIdleCallback' in window) requestIdleCallback(fetch, { timeout: 3000 });
  else setTimeout(fetch, 600);
}
