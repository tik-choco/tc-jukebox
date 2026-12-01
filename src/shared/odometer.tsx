import { useLayoutEffect, useRef } from "preact/hooks";
import { setOdometer } from "./motion";

export function Odometer({ value, prefix = "", suffix = "", class: className = "" }: {
  value: number;
  prefix?: string;
  suffix?: string;
  class?: string;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    if (ref.current) setOdometer(ref.current, value, count => prefix + count + suffix);
  }, [value, prefix, suffix]);
  return <span class={`motion-count ${className}`} ref={ref} />;
}
