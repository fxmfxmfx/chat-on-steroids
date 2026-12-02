/** A missing desktop confirmation UI must never silently grant an action. */
export async function askBeforeDesktopStep(): Promise<string> {
  return 'DESKTOP_UNAVAILABLE: native desktop input is not supported by the Node daemon.';
}
export function desktopStepEnded(): void {}
