import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { DownloadProgress } from "./DownloadProgress";

describe("DownloadProgress", () => {
  it("reports measured bytes and a percentage without rounding incomplete bytes to completion", () => {
    const { rerender } = render(<DownloadProgress filename="paper.pdf" status="正在下载文件" receivedBytes={1024} totalBytes={2048} />);
    const progress = screen.getByRole("progressbar", { name: "文件下载进度" });
    expect(progress).toHaveAttribute("aria-valuenow", "50");
    expect(progress).toHaveAttribute("aria-valuetext", "正在下载文件，50%，1 KB / 2 KB");
    expect(screen.getByText("1 KB / 2 KB")).toBeInTheDocument();

    rerender(<DownloadProgress filename="paper.pdf" status="正在下载文件" receivedBytes={2047} totalBytes={2048} />);
    expect(progress).toHaveAttribute("aria-valuenow", "99");
    expect(screen.queryByText("100%")).not.toBeInTheDocument();
  });

  it("keeps an unknown total unbounded while retaining the observed byte count", () => {
    const { rerender } = render(<DownloadProgress filename="paper.pdf" status="正在连接文件源" />);
    const progress = screen.getByRole("progressbar", { name: "文件下载进度" });
    expect(progress).not.toHaveAttribute("aria-valuenow");
    expect(screen.getByRole("status")).toHaveTextContent("正在连接文件源");
    expect(screen.queryByText(/\d+%/)).not.toBeInTheDocument();
    expect(screen.queryByText("0 B")).not.toBeInTheDocument();

    rerender(<DownloadProgress filename="paper.pdf" status="正在下载文件" receivedBytes={1536} />);
    expect(progress).not.toHaveAttribute("aria-valuenow");
    expect(screen.getByText("已接收 1.5 KB")).toBeInTheDocument();
    expect(progress).toHaveAttribute("aria-valuetext", "正在下载文件，已接收 1.5 KB");
  });

  it.each([
    { receivedBytes: -1, totalBytes: 10 },
    { receivedBytes: Number.NaN, totalBytes: 10 },
    { receivedBytes: 1, totalBytes: 0 },
    { receivedBytes: 1, totalBytes: Number.POSITIVE_INFINITY },
    { receivedBytes: 11, totalBytes: 10 },
    { receivedBytes: 1.5, totalBytes: 10 },
  ])("does not invent a bounded percentage for invalid or inconsistent measurements: %j", measurements => {
    render(<DownloadProgress filename="paper.pdf" status="正在下载文件" {...measurements} />);
    expect(screen.getByRole("progressbar", { name: "文件下载进度" })).not.toHaveAttribute("aria-valuenow");
    expect(screen.queryByText(/\d+%/)).not.toBeInTheDocument();
  });

  it("announces browser handoff without asserting a disk save or manufacturing a denominator", () => {
    const { rerender } = render(<DownloadProgress filename="paper.pdf" status="已交给浏览器保存" receivedBytes={1048576} complete />);
    expect(screen.getByRole("status")).toHaveTextContent("已交给浏览器保存");
    expect(screen.getByRole("progressbar")).not.toHaveAttribute("aria-valuenow");
    expect(screen.getByText("已接收 1 MB")).toBeInTheDocument();
    expect(screen.queryByText("100%")).not.toBeInTheDocument();

    rerender(<DownloadProgress filename="paper.pdf" status="已交给浏览器保存" receivedBytes={1048576} totalBytes={1048576} complete />);
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "100");
    expect(screen.getByText("100%")).toBeInTheDocument();
  });

  it("preserves a complete long filename and its association with the progress feedback", () => {
    const filename = `${"clinical-evidence-".repeat(12)}2026.pdf`;
    render(<DownloadProgress filename={filename} status="正在下载文件" receivedBytes={0} totalBytes={10} />);
    expect(screen.getByText(filename)).toBeVisible();
    expect(screen.getByRole("progressbar")).toHaveAccessibleDescription(filename);
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "0");
  });
});
