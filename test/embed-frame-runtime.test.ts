// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const player = vi.hoisted(() => ({ load: vi.fn(), command: vi.fn(), stop: vi.fn(), dispose: vi.fn() }));
vi.mock("../src/panel/embed", () => ({ createPanelEmbed: () => player }));
vi.mock("../src/panel/visibility", () => ({ guardPanelVisibility: () => ({ ...player, observe: vi.fn() }) }));
import { connectOverlayFrame } from "../src/embed-frame/main";

describe("extension overlay frame connection", () => {
  let receive: (message: unknown) => void;
  let disconnect: () => void;
  let container: HTMLElement;
  let cleanup: (() => void) | undefined;
  let hidden: boolean;
  const port = {
    postMessage: vi.fn(), disconnect: vi.fn(),
    onMessage: { addListener: vi.fn((listener) => { receive = listener; }) },
    onDisconnect: { addListener: vi.fn((listener) => { disconnect = listener; }) },
  };
  const connect = vi.fn(() => port);
  beforeEach(() => {
    vi.clearAllMocks();
    hidden = false;
    vi.spyOn(document, "hidden", "get").mockImplementation(() => hidden);
    vi.stubGlobal("chrome", { runtime: { connect } });
    container = document.createElement("div");
    document.body.append(container);
    cleanup = connectOverlayFrame(container, "example-playback");
  });
  afterEach(() => {
    cleanup?.();
    document.body.replaceChildren();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });
  it("connects solely over an extension port with the playback identity", () => {
    expect(connect).toHaveBeenCalledWith({ name: "overlay-frame:example-playback" });
    expect(port.postMessage).toHaveBeenCalledWith({ type: "panel-ready" });
    window.dispatchEvent(new MessageEvent("message", {
      origin: "https://example.org", data: { type: "embed-load", generation: 1, videoId: "dummyVid001", position: 9 },
    }));
    expect(player.load).not.toHaveBeenCalled();
    receive({ type: "embed-load", generation: 1, videoId: "dummyVid001", position: 9, playing: true });
    expect(player.load).toHaveBeenCalledWith(1, "dummyVid001", 9, true, undefined, undefined);
  });
  it("ignores stale commands and acknowledges stop after destroying the media", () => {
    receive({ type: "embed-load", generation: 2, videoId: "dummyVid001", position: 9 });
    receive({ type: "embed-command", generation: 1, cmd: "play" });
    expect(player.command).not.toHaveBeenCalled();
    receive({ type: "embed-command", generation: 2, cmd: "seek", value: 12 });
    expect(player.command).toHaveBeenCalledWith("seek", 12);
    receive({ type: "embed-stop", generation: 3 });
    expect(player.stop).toHaveBeenCalled();
    expect(port.postMessage).toHaveBeenLastCalledWith({ type: "panel-stopped", generation: 3 });
    receive({ type: "embed-load", generation: 2, videoId: "dummyVid002", position: 0 });
    expect(player.load).toHaveBeenCalledTimes(1);
  });
  it("forwards audio settings on frame handoff and explicit changes", () => {
    receive({ type: "embed-load", generation: 2, videoId: "dummyVid001", position: 9, playing: false, volume: 40, muted: true });
    expect(player.load).toHaveBeenCalledWith(2, "dummyVid001", 9, false, 40, true);
    receive({ type: "embed-command", generation: 2, cmd: "volume", value: 65 });
    receive({ type: "embed-command", generation: 2, cmd: "mute", value: 0 });
    expect(player.command).toHaveBeenCalledWith("volume", 65);
    expect(player.command).toHaveBeenCalledWith("mute", 0);
  });
  it("unloads media synchronously on runtime disconnect", () => {
    disconnect();
    expect(player.stop).toHaveBeenCalled();
    expect(player.dispose).toHaveBeenCalled();
    expect(port.disconnect).toHaveBeenCalled();
  });
  it("defers hidden playback until the background grants its fallback or the tab becomes visible", () => {
    hidden = true;
    receive({ type: "embed-load", generation: 1, videoId: "dummyVid001", position: 9, playing: true });
    expect(player.load).toHaveBeenLastCalledWith(1, "dummyVid001", 9, false, undefined, undefined);
    receive({ type: "embed-command", generation: 1, cmd: "play" });
    expect(player.command).not.toHaveBeenCalled();
    receive({ type: "embed-command", generation: 1, cmd: "play", allowHidden: true });
    expect(player.command).toHaveBeenLastCalledWith("play", undefined);
    player.command.mockClear();
    receive({ type: "embed-command", generation: 1, cmd: "play" });
    hidden = false;
    document.dispatchEvent(new Event("visibilitychange"));
    expect(player.command).toHaveBeenLastCalledWith("play");
  });
  it("cancels deferred playback when the owner pauses or stops", () => {
    hidden = true;
    receive({ type: "embed-load", generation: 1, videoId: "dummyVid001", position: 9, playing: true });
    receive({ type: "embed-command", generation: 1, cmd: "pause" });
    player.command.mockClear();
    hidden = false;
    document.dispatchEvent(new Event("visibilitychange"));
    expect(player.command).not.toHaveBeenCalled();
  });
  it("unloads media and disconnects on pagehide", () => {
    window.dispatchEvent(new Event("pagehide"));
    expect(player.stop).toHaveBeenCalled();
    expect(player.dispose).toHaveBeenCalled();
    expect(port.disconnect).toHaveBeenCalled();
  });
});
