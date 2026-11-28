import { useEffect, useRef } from "preact/hooks";
import type { PlayerCommand } from "../shared/messages";
import { createVolumeControl, volumeControlStyles } from "../shared/volume-control";

interface Props {
  volume: number;
  muted: boolean;
  send: (cmd: PlayerCommand, value?: number) => void;
}

export function Volume({ volume, muted, send }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const control = useRef<ReturnType<typeof createVolumeControl>>();
  const latestSend = useRef(send);
  latestSend.current = send;
  useEffect(() => {
    const instance = createVolumeControl((cmd, value) => latestSend.current(cmd, value));
    control.current = instance;
    host.current?.append(instance.element);
    instance.update(volume, muted);
    const flushWhenHidden = () => {
      if (document.visibilityState === "hidden") instance.flush();
    };
    window.addEventListener("pagehide", instance.flush);
    document.addEventListener("visibilitychange", flushWhenHidden);
    return () => {
      window.removeEventListener("pagehide", instance.flush);
      document.removeEventListener("visibilitychange", flushWhenHidden);
      instance.destroy();
      instance.element.remove();
      control.current = undefined;
    };
  }, []);
  useEffect(() => { control.current?.update(volume, muted); }, [volume, muted]);
  return <div class="volume-row"><style>{volumeControlStyles}</style><div ref={host} /></div>;
}
