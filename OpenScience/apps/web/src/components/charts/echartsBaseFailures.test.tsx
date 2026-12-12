import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useState } from "react";
import { useEChart } from "./echartsBase";

const fake = vi.hoisted(() => ({ init: vi.fn(), setOption: vi.fn(), on: vi.fn(), resize: vi.fn(), dispose: vi.fn() }));
vi.mock("echarts/core", async original => ({ ...await original<typeof import("echarts/core")>(), init: fake.init }));
const option = { series: [{ type: "gauge", data: [{ value: 72 }] }] };
function IsolatedChart() {
  const [failed, setFailed] = useState(false);
  const host = useEChart(failed ? null : option, { onError: () => setFailed(true) });
  return <><div ref={host} /><p>{failed ? "Chart data alternative" : "Chart loaded"}</p><p>Surrounding evidence remains readable</p></>;
}
beforeEach(() => {
  vi.clearAllMocks(); fake.init.mockReset().mockReturnValue({ setOption: fake.setOption, on: fake.on, resize: fake.resize, dispose: fake.dispose });
  fake.setOption.mockReset(); fake.resize.mockReset(); fake.dispose.mockReset();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({} as ReturnType<HTMLCanvasElement["getContext"]>);
});
afterEach(() => vi.restoreAllMocks());

it("isolates a setOption failure and disposes its partial chart instead of unmounting the page", () => {
  fake.setOption.mockImplementation(() => { throw new Error("Malformed chart options"); });
  render(<IsolatedChart />);
  expect(screen.getByText("Chart data alternative")).toBeInTheDocument();
  expect(screen.getByText("Surrounding evidence remains readable")).toBeInTheDocument();
  expect(fake.dispose).toHaveBeenCalledOnce();
});

it("isolates initialization failure without trying to dispose an instance that never existed", () => {
  fake.init.mockImplementation(() => { throw new Error("Renderer unavailable"); });
  render(<IsolatedChart />);
  expect(screen.getByText("Chart data alternative")).toBeInTheDocument();
  expect(fake.dispose).not.toHaveBeenCalled();
});

it("isolates resize failure and removes the failed listener", () => {
  fake.resize.mockImplementation(() => { throw new Error("Malformed resize"); });
  render(<IsolatedChart />);
  expect(screen.getByText("Chart loaded")).toBeInTheDocument();
  act(() => window.dispatchEvent(new Event("resize")));
  expect(screen.getByText("Chart data alternative")).toBeInTheDocument();
  act(() => window.dispatchEvent(new Event("resize")));
  expect(fake.resize).toHaveBeenCalledOnce();
  expect(fake.dispose).toHaveBeenCalledOnce();
});
