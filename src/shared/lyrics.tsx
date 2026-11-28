import { useEffect, useRef } from "preact/hooks";
import type { PlayerView } from "./messages";
import { createLyrics } from "./lyrics-controller";

export function Lyrics({ state, onSeek }: { state: PlayerView; onSeek: (time: number) => void }) {
  const host = useRef<HTMLDivElement>(null);
  const control = useRef<ReturnType<typeof createLyrics>>();
  const seek = useRef(onSeek);
  seek.current = onSeek;
  useEffect(() => {
    control.current = createLyrics(time => seek.current(time));
    host.current?.append(control.current.element);
    control.current.update(state);
    return () => { control.current?.destroy(); control.current = undefined; };
  }, []);
  useEffect(() => { control.current?.update(state); }, [state]);
  return <div ref={host} />;
}
