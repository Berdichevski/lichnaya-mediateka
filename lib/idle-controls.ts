export const CONTROLS_IDLE_MS = 3000;

export function createIdleControls({ onVisible, canHide, delay = CONTROLS_IDLE_MS, schedule = setTimeout, cancel = clearTimeout }: {
  onVisible: (visible: boolean) => void;
  canHide: () => boolean;
  delay?: number;
  schedule?: typeof setTimeout;
  cancel?: typeof clearTimeout;
}) {
  let enabled = false;
  let disposed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const clear = () => { if (timer !== undefined) cancel(timer); timer = undefined; };
  const activity = () => {
    if (disposed) return;
    clear(); onVisible(true);
    if (enabled) timer = schedule(() => {
      timer = undefined;
      if (!enabled || disposed) return;
      if (canHide()) onVisible(false);
      else activity();
    }, delay);
  };
  return {
    activity,
    setEnabled(value: boolean) { enabled = value; activity(); },
    dispose() { disposed = true; clear(); },
  };
}
