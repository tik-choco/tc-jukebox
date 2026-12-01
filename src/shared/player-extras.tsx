import { useEffect, useRef } from "preact/hooks";
import { Moon } from "lucide";
import { createIcon } from "./icons";
import type { PlayerView } from "./messages";
import { createPlaybackModes, createSleepControl } from "./player-controls";
import type { PlayerControlCommand } from "./player-controls";
import type { SleepTimerValue } from "./sleep-timer";

export function PlayerExtras({ state, command, sleep }: { state: PlayerView; command: PlayerControlCommand; sleep: (value: SleepTimerValue) => void }) {
  const host = useRef<HTMLDivElement>(null);
  const callbacks = useRef({ command, sleep });
  callbacks.current = { command, sleep };
  const controls = useRef<{ modes: ReturnType<typeof createPlaybackModes>; timer: ReturnType<typeof createSleepControl> }>();
  useEffect(() => {
    const modes = createPlaybackModes((cmd, value) => callbacks.current.command(cmd, value));
    const timer = createSleepControl(value => callbacks.current.sleep(value));
    timer.element.querySelector("label")?.prepend(createIcon(Moon, { className: "sleep-control-icon" }));
    controls.current = { modes, timer };
    host.current?.append(modes.element, timer.element);
    modes.update(state);
    timer.update(state);
    return () => { timer.destroy(); modes.element.remove(); timer.element.remove(); controls.current = undefined; };
  }, []);
  useEffect(() => { controls.current?.modes.update(state); controls.current?.timer.update(state); }, [state]);
  return <div class="player-extras" ref={host} />;
}
