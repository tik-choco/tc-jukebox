import { useEffect, useRef, useState } from "preact/hooks";
import { isVisualizerMessage, type VisualizerFrame } from "../../shared/visualizer-protocol";

type Availability = "waiting" | "available" | "unavailable";
const signalTimeout = 1800;

export function useVisualizerSource(active: boolean, supported: boolean, sourceKey: string) {
  const frame = useRef<VisualizerFrame>();
  const [availability, setAvailability] = useState<Availability>("waiting");

  useEffect(() => {
    if (!active || !supported) return;
    setAvailability("waiting");
    let connected = true;
    let connection: chrome.runtime.Port | undefined;
    let stale: ReturnType<typeof setTimeout> | undefined;
    let reconnect: ReturnType<typeof setTimeout> | undefined;
    const unavailable = () => {
      clearTimeout(stale);
      frame.current = undefined;
      setAvailability("unavailable");
    };
    const armTimeout = () => {
      clearTimeout(stale);
      stale = setTimeout(unavailable, signalTimeout);
    };
    const connect = () => {
      if (!connected) return;
      try {
        const port = chrome.runtime.connect({ name: "visualizer" });
        connection = port;
        port.onMessage.addListener((message: unknown) => {
          if (connection !== port) return;
          if (!isVisualizerMessage(message)) return;
          if (message.type === "visualizer-frame") {
            frame.current = message.values;
            setAvailability("available");
            armTimeout();
          } else if (message.type === "visualizer-unavailable") unavailable();
        });
        port.onDisconnect.addListener(() => {
          void chrome.runtime.lastError;
          if (connection !== port) return;
          connection = undefined;
          unavailable();
          reconnect = setTimeout(connect, 1000);
        });
        armTimeout();
      } catch {
        unavailable();
        reconnect = setTimeout(connect, 1000);
      }
    };
    connect();
    return () => {
      connected = false;
      const port = connection;
      connection = undefined;
      port?.disconnect();
      clearTimeout(reconnect);
      clearTimeout(stale);
      frame.current = undefined;
    };
  }, [active, supported, sourceKey]);

  return { frame, availability: supported ? availability : "unavailable" } as const;
}
