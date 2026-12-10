import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MembershipProfileDialog, membershipAvatarCrop } from "./MembershipProfileDialog";
import { normalizeMembershipProfile, type MembershipProfile, type MembershipPage, type MembershipInstitution } from "@/lib/evimedMembershipClient";
import { WebApiError } from "@/lib/apiClient";

const api = vi.hoisted(() => ({ profile: vi.fn(), update: vi.fn(), search: vi.fn(), provinces: vi.fn(), cities: vi.fn(), avatar: vi.fn() }));
vi.mock("@/lib/evimedMembershipClient", async original => ({ ...await original<typeof import("@/lib/evimedMembershipClient")>(), fetchMembershipProfile: api.profile, updateMembershipProfile: api.update,
  searchMembershipInstitutions: api.search, fetchMembershipProvinces: api.provinces, fetchMembershipCities: api.cities, uploadMembershipAvatar: api.avatar }));
const profile = (): MembershipProfile => normalizeMembershipProfile({ userName: "Researcher", accountName: "Wang", phonenumber: "13800000000", email: "person@example.test", title: "高级职称", office: "Cardiology", career: "Doctor", hospital: { id: 1, name: "Original Hospital", type: 1 }, birthday: "1990-01-01", weichatId: "researcher" });
const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve(); });
function mount() { const onClose = vi.fn(), onSaved = vi.fn(); return { ...render(<MembershipProfileDialog onClose={onClose} onSaved={onSaved} />), onClose, onSaved }; }
beforeEach(() => { Object.values(api).forEach(mock => mock.mockReset()); api.profile.mockResolvedValue(profile()); api.update.mockResolvedValue({ saved: true }); api.provinces.mockResolvedValue(["Province"]); api.cities.mockResolvedValue(["City"]); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); window.history.replaceState({}, "", "/"); });

it("loads real fields, keeps account bindings read-only and prevents saving before the read settles", async () => {
  let resolve!: (value: MembershipProfile) => void;
  api.profile.mockReturnValueOnce(new Promise<MembershipProfile>(done => { resolve = done; }));
  mount();
  expect(screen.getByRole("button", { name: "保存资料" })).toBeDisabled();
  await act(async () => { resolve(profile()); });
  expect(screen.getByLabelText("昵称")).toHaveValue("Researcher");
  expect(screen.getByLabelText("手机号")).toBeDisabled();
  expect(screen.getByLabelText("邮箱")).toBeDisabled();
  expect(api.update).not.toHaveBeenCalled();
});

it("falls back to the account initial if the protected avatar cannot be loaded", async () => {
  api.profile.mockResolvedValue({ ...profile(), avatar: "/api/evimed-membership/avatar/expired-reference" });
  mount(); await flush();
  fireEvent.error(screen.getByAltText("当前头像"));
  expect(screen.queryByAltText("当前头像")).not.toBeInTheDocument();
  expect(screen.getByText("R")).toBeInTheDocument();
});

it("offers reauthentication at the exact profile return address when the first read has expired", async () => {
  window.history.replaceState({}, "", "/app/membership?profile=edit&tab=membership");
  api.profile.mockRejectedValue(new WebApiError("Expired", { status: 403, code: "evimed_membership_login_required" }));
  mount(); await flush();
  expect(screen.getByRole("link", { name: "重新登录" })).toHaveAttribute("href", "/login?reauth=evimed&next=%2Fapp%2Fmembership%3Fprofile%3Dedit%26tab%3Dmembership");
  expect(screen.getByRole("button", { name: "保存资料" })).toBeDisabled();
});

it("retains a draft after validation failure and guards a dirty cancel", async () => {
  const view = mount(); await flush();
  fireEvent.change(screen.getByLabelText("姓名"), { target: { value: "" } });
  fireEvent.click(screen.getByRole("button", { name: "保存资料" }));
  expect(screen.getByText("请填写姓名。")).toBeInTheDocument();
  expect(api.update).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "取消" }));
  expect(view.onClose).not.toHaveBeenCalled();
  expect(screen.getByRole("alertdialog")).toBeInTheDocument();
  fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "取消" }));
  expect(screen.getByLabelText("姓名")).toHaveValue("");
});

it("saves a snapshot once and distinguishes a successful write from a failed refresh", async () => {
  api.profile.mockResolvedValueOnce(profile()).mockRejectedValueOnce(new Error("Read unavailable")).mockResolvedValueOnce(profile());
  const view = mount(); await flush();
  fireEvent.change(screen.getByLabelText("昵称"), { target: { value: "Changed" } });
  const save = screen.getByRole("button", { name: "保存资料" });
  act(() => { fireEvent.click(save); fireEvent.click(save); });
  await flush();
  expect(api.update).toHaveBeenCalledOnce();
  expect(api.update.mock.calls[0][0]).toMatchObject({ userName: "Changed" });
  expect(screen.getByText(/资料已保存，但最新状态暂未读取成功/)).toBeInTheDocument();
  expect(view.onSaved).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "刷新已保存资料" }));
  await flush();
  expect(api.update).toHaveBeenCalledOnce();
  expect(view.onSaved).toHaveBeenCalledOnce();
  expect(view.onClose).toHaveBeenCalledOnce();
});

it.each([true, false])("reads back an uncertain save before permitting another write; matching=%s", async matching => {
  api.profile.mockResolvedValueOnce(profile()).mockResolvedValueOnce(matching ? { ...profile(), userName: "Changed" } : profile());
  api.update.mockRejectedValue(new WebApiError("Unknown write", { status: 409, code: "evimed_membership_profile_update_unknown" }));
  const view = mount(); await flush();
  fireEvent.change(screen.getByLabelText("昵称"), { target: { value: "Changed" } });
  fireEvent.click(screen.getByRole("button", { name: "保存资料" })); await flush();
  expect(screen.getByLabelText("昵称")).toBeDisabled();
  expect(view.onSaved).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "核对保存结果" })); await flush();
  expect(api.update).toHaveBeenCalledOnce();
  expect(api.profile).toHaveBeenCalledTimes(2);
  if (matching) { expect(view.onSaved).toHaveBeenCalledOnce(); expect(view.onClose).toHaveBeenCalledOnce(); }
  else {
    expect(view.onSaved).not.toHaveBeenCalled();
    expect(screen.getByLabelText("昵称")).toHaveValue("Changed");
    expect(screen.getByRole("button", { name: "保存资料" })).toBeEnabled();
    expect(screen.getByText(/改动尚未全部保存/)).toBeInTheDocument();
  }
});

it("ignores a previous institution type's response and preserves the profile until selection is confirmed", async () => {
  let resolve!: (value: MembershipPage<MembershipInstitution>) => void;
  api.search.mockReturnValueOnce(new Promise<MembershipPage<MembershipInstitution>>(done => { resolve = done; }));
  mount(); await flush();
  fireEvent.click(screen.getByRole("button", { name: "选择机构或学校" }));
  const picker = screen.getByRole("dialog", { name: "选择机构或学校" });
  fireEvent.change(within(picker).getByLabelText("机构名称"), { target: { value: "Hospital" } });
  fireEvent.click(within(picker).getByRole("button", { name: "搜索" }));
  const signal = api.search.mock.calls[0][1] as AbortSignal;
  fireEvent.change(within(picker).getByLabelText("机构类型"), { target: { value: "2" } });
  expect(signal.aborted).toBe(true);
  await act(async () => { resolve({ items: [{ id: "old", name: "Stale Hospital", type: 1, province: "", city: "" }], total: 1, page: 1, pageSize: 20, hasMore: false }); });
  expect(screen.queryByText("Stale Hospital")).not.toBeInTheDocument();
  expect(within(picker).getByRole("button", { name: "确认选择" })).toBeDisabled();
  expect(screen.getByText("Original Hospital")).toBeInTheDocument();
});

it("supports manual hospital entry with required province and city and keeps the complete structured institution", async () => {
  mount(); await flush();
  fireEvent.click(screen.getByRole("button", { name: "选择机构或学校" }));
  const picker = screen.getByRole("dialog", { name: "选择机构或学校" });
  fireEvent.click(within(picker).getByRole("button", { name: "未找到机构？手动填写" })); await flush();
  fireEvent.change(within(picker).getByLabelText("机构全称"), { target: { value: "New Hospital" } });
  fireEvent.change(within(picker).getByLabelText("省份"), { target: { value: "Province" } }); await flush();
  expect(within(picker).getByRole("button", { name: "确认选择" })).toBeDisabled();
  fireEvent.change(within(picker).getByLabelText("城市"), { target: { value: "City" } });
  fireEvent.click(within(picker).getByRole("button", { name: "确认选择" }));
  fireEvent.click(screen.getByRole("button", { name: "保存资料" })); await flush();
  expect(api.update.mock.calls[0][0].hospital).toEqual({ id: "", type: 1, name: "New Hospital", province: "Province", city: "City" });
});

it("supports manual school entry without inventing a mandatory hospital city", async () => {
  mount(); await flush();
  fireEvent.click(screen.getByRole("button", { name: "选择机构或学校" }));
  const picker = screen.getByRole("dialog", { name: "选择机构或学校" });
  fireEvent.change(within(picker).getByLabelText("机构类型"), { target: { value: "2" } });
  fireEvent.click(within(picker).getByRole("button", { name: "未找到机构？手动填写" })); await flush();
  fireEvent.change(within(picker).getByLabelText("机构全称"), { target: { value: "University" } });
  fireEvent.change(within(picker).getByLabelText("省份"), { target: { value: "Province" } }); await flush();
  expect(within(picker).queryByLabelText("城市")).not.toBeInTheDocument();
  expect(within(picker).getByRole("button", { name: "确认选择" })).toBeEnabled();
});

it("does not update a closed profile editor from an ignored aborted read", async () => {
  let resolve!: (value: MembershipProfile) => void;
  api.profile.mockReturnValue(new Promise<MembershipProfile>(done => { resolve = done; }));
  const view = mount();
  const signal = api.profile.mock.calls[0][0] as AbortSignal;
  view.unmount(); expect(signal.aborted).toBe(true);
  await act(async () => { resolve(profile()); });
  expect(view.onSaved).not.toHaveBeenCalled();
});

it("rejects unsupported avatar files without uploading and confines square crops to the source pixels", async () => {
  mount(); await flush();
  fireEvent.click(screen.getByRole("button", { name: "更换头像" }));
  fireEvent.change(screen.getByLabelText("头像图片文件"), { target: { files: [new File(["<svg/>"], "avatar.svg", { type: "image/svg+xml" })] } });
  expect(screen.getByText("请选择不超过 5 MB 的 JPG、JPEG 或 PNG 图片。")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "保存头像" })).toBeDisabled();
  expect(api.avatar).not.toHaveBeenCalled();
  expect(membershipAvatarCrop(800, 400, 1, 50, 50)).toEqual({ size: 400, left: 200, top: 0 });
  expect(membershipAvatarCrop(800, 400, 2, 100, 100)).toEqual({ size: 200, left: 600, top: 200 });
  expect(membershipAvatarCrop(300, 900, 1, -1, 200)).toEqual({ size: 300, left: 0, top: 600 });
});

it.each([true, false, undefined])("crops raster bytes and requires an explicit saved receipt (%s) before reporting success", async saved => {
  class LoadedImage {
    naturalWidth = 800; naturalHeight = 400; onload: (() => void) | null = null;
    set src(_value: string) { queueMicrotask(() => this.onload?.()); }
  }
  class ImageURL extends URL { static createObjectURL = vi.fn(() => "blob:avatar-preview"); static revokeObjectURL = vi.fn(); }
  vi.stubGlobal("Image", LoadedImage); vi.stubGlobal("URL", ImageURL);
  const drawImage = vi.fn();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ clearRect: vi.fn(), drawImage } as unknown as ReturnType<HTMLCanvasElement["getContext"]>);
  vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue("data:image/png;base64,Y3JvcHBlZA==");
  api.avatar.mockResolvedValue({ saved, avatarRef: "new-avatar-ref" });
  const view = mount(); await flush();
  fireEvent.click(screen.getByRole("button", { name: "更换头像" }));
  fireEvent.change(screen.getByLabelText("头像图片文件"), { target: { files: [new File(["raster"], "avatar.jpg", { type: "image/jpeg" })] } });
  await flush();
  expect(ImageURL.revokeObjectURL).toHaveBeenCalledWith("blob:avatar-preview");
  expect(drawImage).toHaveBeenLastCalledWith(expect.any(LoadedImage), 200, 0, 400, 400, 0, 0, 200, 200);
  fireEvent.change(screen.getByLabelText("缩放"), { target: { value: "2" } });
  expect(drawImage).toHaveBeenLastCalledWith(expect.any(LoadedImage), 300, 100, 200, 200, 0, 0, 200, 200);
  fireEvent.click(screen.getByRole("button", { name: "保存头像" })); await flush();
  expect(api.avatar).toHaveBeenCalledWith({ type: "image/png", base64: "Y3JvcHBlZA==" }, expect.any(AbortSignal));
  if (saved) {
    expect(screen.getByAltText("当前头像")).toHaveAttribute("src", "/api/evimed-membership/avatar/new-avatar-ref");
    expect(view.onSaved).toHaveBeenCalledOnce();
  } else {
    expect(view.onSaved).not.toHaveBeenCalled();
    expect(screen.getByText("头像保存结果暂未确认，请重新打开个人资料查看后再操作。")).toBeInTheDocument();
    expect(screen.getByRole("dialog", { name: "更换头像" })).toBeInTheDocument();
  }
  expect(view.onClose).not.toHaveBeenCalled();
});
