import { act, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HaloFluxConsole } from "./HaloFluxConsole";
import { previewScene } from "./haloFluxScene";
import type { HaloFluxMusic } from "./useHaloFluxMusic";

const stage = vi.hoisted(() => ({ resize: vi.fn(), draw: vi.fn(), setEnergy: vi.fn(), setWords: vi.fn(), pulse: vi.fn() }));
const panels = vi.hoisted(() => ({ resize: vi.fn(), draw: vi.fn(), setData: vi.fn() }));
vi.mock("@/vendor/haloflux/stage.js", () => ({ createHaloFlux: () => stage }));
vi.mock("./haloFluxPanels", () => ({ createPanels: () => panels }));

const music = { on: false, unavailable: false, volume: 60, toggle: vi.fn(), setVolume: vi.fn() } as unknown as HaloFluxMusic;
let width = 700;
let resize: ResizeObserverCallback;
class TestResizeObserver {
  constructor(callback: ResizeObserverCallback) { resize = callback; }
  observe() {}
  disconnect() {}
  unobserve() {}
}

describe("research halo render scheduling", () => {
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });
  it("does not rebuild unchanged dimensions and redraws a paused scene when its work changes", async () => {
    for (const value of Object.values(stage)) value.mockClear();
    for (const value of Object.values(panels)) value.mockClear();
    width = 700;
    vi.stubGlobal("ResizeObserver", TestResizeObserver);
    vi.stubGlobal("IntersectionObserver", class { observe() {} disconnect() {} unobserve() {} });
    vi.spyOn(HTMLCanvasElement.prototype, "clientWidth", "get").mockImplementation(() => width);
    vi.spyOn(HTMLCanvasElement.prototype, "clientHeight", "get").mockReturnValue(300);
    vi.spyOn(HTMLCanvasElement.prototype, "getBoundingClientRect").mockImplementation(() => ({ width, height: 300, left: 0, right: width, top: 0, bottom: 300, x: 0, y: 0, toJSON() {} }));
    const scene = previewScene();
    const view = render(<HaloFluxConsole scene={scene} mode="inline" motion={false} music={music} />);
    await waitFor(() => expect(stage.resize).toHaveBeenCalledTimes(1));
    expect(stage.draw.mock.calls.filter(([step]) => step === 0.15)).toHaveLength(8);
    await act(async () => { resize([], {} as ResizeObserver); await new Promise(resolve => setTimeout(resolve, 150)); });
    expect(stage.resize).toHaveBeenCalledTimes(1);
    expect(stage.draw.mock.calls.filter(([step]) => step === 0.15)).toHaveLength(8);
    width = 720;
    await act(async () => { resize([], {} as ResizeObserver); await new Promise(resolve => setTimeout(resolve, 150)); });
    expect(stage.resize).toHaveBeenCalledTimes(2);
    expect(stage.draw.mock.calls.filter(([step]) => step === 0.15)).toHaveLength(16);
    const drawsBeforeChange = stage.draw.mock.calls.length;
    view.rerender(<HaloFluxConsole scene={{ ...scene, energy: 0.5 }} mode="inline" motion={false} music={music} />);
    await waitFor(() => expect(stage.setEnergy).toHaveBeenLastCalledWith(0.5));
    await waitFor(() => expect(stage.draw.mock.calls.length).toBeGreaterThan(drawsBeforeChange), { timeout: 1800 });
  });

  it("keeps stage motion responsive without repainting every instrument on each frame", async () => {
    for (const value of Object.values(stage)) value.mockClear();
    for (const value of Object.values(panels)) value.mockClear();
    width = 700;
    vi.stubGlobal("ResizeObserver", TestResizeObserver);
    vi.stubGlobal("IntersectionObserver", class { observe() {} disconnect() {} unobserve() {} });
    vi.spyOn(HTMLCanvasElement.prototype, "clientWidth", "get").mockReturnValue(700);
    vi.spyOn(HTMLCanvasElement.prototype, "clientHeight", "get").mockReturnValue(300);
    vi.spyOn(HTMLCanvasElement.prototype, "getBoundingClientRect").mockImplementation(() => ({ width: 700, height: 300, left: 0, right: 700, top: 0, bottom: 300, x: 0, y: 0, toJSON() {} }));
    let callback: FrameRequestCallback | undefined;
    vi.stubGlobal("requestAnimationFrame", (next: FrameRequestCallback) => { callback = next; return 1; });
    vi.stubGlobal("cancelAnimationFrame", () => { callback = undefined; });
    const scene = { ...previewScene(), preview: false, idle: false, live: true };
    render(<HaloFluxConsole scene={scene} mode="inline" motion music={music} />);
    await waitFor(() => expect(stage.resize).toHaveBeenCalledTimes(1));
    act(() => { for (let now = 100; now <= 500; now += 20) { const frame = callback; callback = undefined; frame?.(now); } });
    expect(stage.draw).toHaveBeenCalledTimes(21);
    expect(panels.draw).toHaveBeenCalledTimes(5);
    expect(panels.resize).toHaveBeenCalledWith(1);
  });
});
