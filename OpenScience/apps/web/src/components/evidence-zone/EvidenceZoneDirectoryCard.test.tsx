import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, useLocation } from "react-router";
import { expect, it, vi } from "vitest";
import { Button } from "@/components/ui/Button";
import { EvidenceZoneDirectoryCard, EvidenceZoneDirectoryGrid } from "./EvidenceZoneDirectoryCard";

it("keeps the complete title and keyboard follow target independent while preserving reader return context", async () => {
  const title = "冠心病合并慢性肾病患者的长期用药与高质量临床证据持续追踪专区";
  const from = { to: "/app/frontier?view=zones&scope=mine&q=heart", label: "证据专区" };
  const follow = vi.fn(), open = vi.fn();
  function Where() { const location = useLocation(); return <output aria-label="当前地址">{JSON.stringify({ path: location.pathname, state: location.state })}</output>; }
  render(<MemoryRouter initialEntries={[from.to]}>
    <EvidenceZoneDirectoryGrid label="我关注的证据专区">
      <EvidenceZoneDirectoryCard title={title} to="/app/evidence-zone" state={{ evidenceFrom: from }}
        logo="/api/evimed-evidence-zone/logo/safe-logo" description="完整描述保留在专区详情里。" meta="8 条证据"
        onOpen={open} actions={<Button onClick={follow}>取消关注</Button>} />
    </EvidenceZoneDirectoryGrid>
    <Where />
  </MemoryRouter>);
  const card = within(screen.getByRole("list", { name: "我关注的证据专区" })).getByRole("listitem");
  const link = within(card).getByRole("link", { name: title });
  const action = within(card).getByRole("button", { name: "取消关注" });
  expect(link).toHaveTextContent(title);
  expect(link).not.toContainElement(action);
  const image = card.querySelector("img[width='64']")!;
  const avatar = image.parentElement;
  expect(image).toHaveAttribute("width", "64");
  expect(image).toHaveAttribute("height", "64");
  fireEvent.error(image);
  expect(avatar?.querySelector("svg")).toHaveAttribute("aria-label", "EviMed Science");
  expect(avatar).toHaveClass("h-16", "w-16", "rounded");

  await userEvent.tab();
  expect(link).toHaveFocus();
  await userEvent.tab();
  expect(action).toHaveFocus();
  await userEvent.keyboard("{Enter}");
  expect(follow).toHaveBeenCalledOnce();
  expect(open).not.toHaveBeenCalled();
  expect(JSON.parse(screen.getByLabelText("当前地址").textContent ?? "{}").path).toBe("/app/frontier");
  await userEvent.tab({ shift: true });
  await userEvent.keyboard("{Enter}");
  expect(open).toHaveBeenCalledOnce();
  expect(JSON.parse(screen.getByLabelText("当前地址").textContent ?? "{}")).toEqual({ path: "/app/evidence-zone", state: { evidenceFrom: from } });
});
