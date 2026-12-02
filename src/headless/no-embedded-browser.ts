export function loadedCosBrowser(): null { return null; }
export async function loadCosBrowser(): Promise<never> {
  throw new Error('The Node daemon requires an external browser with the companion extension.');
}
