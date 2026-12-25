// Imported before createWebHistory() runs: the router navigates inside the same popstate event,
// and window listeners are called in the order of registration, also with `capture`.
export const swipe = { native: false };
window.addEventListener('popstate', event => {
  swipe.native = !!(event as PopStateEvent & { hasUAVisualTransition?: boolean }).hasUAVisualTransition;
});
