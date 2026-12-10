import { readFileSync, statfsSync } from "node:fs";
import { join } from "node:path";
import { HttpError } from "./security.mjs";

export const RUNTIME_CGROUP_PARENT = "evimed-runtimes.slice";
const MIB = 1024 ** 2;
const probe = "/run/open-science-host";
const startupWindowMs = 60_000;

function positiveBytes(raw) {
  const bytes = Number(raw);
  if (!Number.isSafeInteger(bytes) || bytes <= 0) throw new Error("invalid byte measure");
  return bytes;
}

export function adaptiveCapacitySettings(overrides, env = process.env) {
  const setting = (key, variable, fallback) => {
    const mib = Number(overrides[key] ?? env[variable] ?? fallback);
    if (!Number.isSafeInteger(mib) || mib <= 0 || !Number.isSafeInteger(mib * MIB)) {
      throw new Error(`${variable} must be a positive integer in MiB.`);
    }
    return mib;
  };
  return {
    runtimeHostMemoryReserveMiB: setting("runtimeHostMemoryReserveMiB", "OPEN_SCIENCE_RUNTIME_HOST_MEMORY_RESERVE_MIB", 1024),
    runtimeHostDiskReserveMiB: setting("runtimeHostDiskReserveMiB", "OPEN_SCIENCE_RUNTIME_HOST_DISK_RESERVE_MIB", 2048),
    runtimeStartMemoryMiB: setting("runtimeStartMemoryMiB", "OPEN_SCIENCE_RUNTIME_START_MEMORY_MIB", 512),
    runtimeStartDiskMiB: setting("runtimeStartDiskMiB", "OPEN_SCIENCE_RUNTIME_START_DISK_MIB", 64),
  };
}

function filesystemAvailable(directory, statfs) {
  const { bavail, bsize } = statfs(directory);
  if (!Number.isSafeInteger(bavail) || bavail < 0) throw new Error("invalid available blocks");
  const bytes = bavail * positiveBytes(bsize);
  if (!Number.isSafeInteger(bytes)) throw new Error("invalid available bytes");
  return bytes;
}

// Synchronous probe and reservation in one controller turn. Concurrent starts cannot spend the
// same headroom before Docker accounts for their working sets. Docker enforces the slice's hard
// limit even after startup reservations expire or a running kernel subsequently grows.
export function createHostCapacity(config, { read = readFileSync, statfs = statfsSync, now = Date.now } = {}) {
  const reservations = new Map();
  function snapshot() {
    const instant = now();
    for (const [key, until] of reservations) if (until <= instant) reservations.delete(key);
    const settings = {
      memoryReserveBytes: config.runtimeHostMemoryReserveMiB * MIB,
      diskReserveBytes: config.runtimeHostDiskReserveMiB * MIB,
      startMemoryBytes: config.runtimeStartMemoryMiB * MIB,
      startDiskBytes: config.runtimeStartDiskMiB * MIB,
      reservedStarts: reservations.size,
      cgroupParent: RUNTIME_CGROUP_PARENT,
    };
    try {
      // A typo mounting another cgroup could report finite limits while the slice Docker
      // actually uses stays unbounded. Verify the kernel's mount root as well as the files.
      const mountinfo = read("/proc/self/mountinfo", "utf8");
      const sliceMounted = mountinfo.split("\n").some(line => {
        const columns = line.split(" ");
        // With a private cgroup namespace, the kernel prefixes the sibling mount root
        // with /.. components relative to the controller's own cgroup.
        return /^(?:\/\.\.)*\/evimed\.slice\/evimed-runtimes\.slice$/.test(columns[3]) &&
          columns[4] === probe + "/runtime-cgroup" && columns[columns.indexOf("-") + 1] === "cgroup2";
      });
      if (!sliceMounted) throw new Error("missing runtime slice mount");
      const meminfo = read(join(probe, "meminfo"), "utf8");
      const available = /^MemAvailable:\s*(\d+)\s+kB$/m.exec(meminfo)?.[1];
      if (available === undefined) throw new Error("missing MemAvailable");
      const memoryAvailableBytes = Number(available) * 1024;
      const sliceBytes = name => String(read(join(probe, "runtime-cgroup", name), "utf8")).trim();
      const cgroupHighBytes = positiveBytes(sliceBytes("memory.high"));
      const cgroupMaxBytes = positiveBytes(sliceBytes("memory.max"));
      const current = sliceBytes("memory.current");
      const cgroupCurrentBytes = Number(current);
      if (!/^\d+$/.test(current) || !Number.isSafeInteger(cgroupCurrentBytes) || !Number.isSafeInteger(memoryAvailableBytes)
          || cgroupHighBytes > cgroupMaxBytes) throw new Error("invalid host or slice memory");
      const dockerDiskAvailableBytes = filesystemAvailable(join(probe, "docker-storage"), statfs);
      const containerDiskAvailableBytes = filesystemAvailable(join(probe, "container-storage"), statfs);
      const dataDiskAvailableBytes = filesystemAvailable(config.dataDir, statfs);
      const starts = reservations.size + 1;
      const memoryNeeded = starts * settings.startMemoryBytes;
      const diskNeeded = settings.diskReserveBytes + starts * settings.startDiskBytes;
      const reasons = [];
      if (memoryAvailableBytes < settings.memoryReserveBytes + memoryNeeded) reasons.push("host_memory");
      if (cgroupHighBytes - cgroupCurrentBytes < memoryNeeded) reasons.push("runtime_slice_memory");
      if (dockerDiskAvailableBytes < diskNeeded) reasons.push("docker_storage");
      if (containerDiskAvailableBytes < diskNeeded) reasons.push("container_storage");
      if (dataDiskAvailableBytes < diskNeeded) reasons.push("project_storage");
      return { ...settings, status: reasons.length ? "pressure" : "available", reasons, memoryAvailableBytes,
        cgroupCurrentBytes, cgroupHighBytes, cgroupMaxBytes, dockerDiskAvailableBytes, containerDiskAvailableBytes, dataDiskAvailableBytes };
    } catch {
      return { ...settings, status: "unavailable", reasons: ["host_probe_unavailable"] };
    }
  }
  return {
    snapshot,
    reserve(key) {
      const state = snapshot();
      if (state.status === "unavailable") {
        throw new HttpError(503, "runtime_controller_limits_invalid", "Host capacity measurements or the runtime cgroup limits are unavailable.");
      }
      if (state.status === "pressure") {
        throw new HttpError(429, "runtime_capacity_full", `Insufficient host resources: ${state.reasons.join(", ")}.`, { retryAfterSeconds: 5 });
      }
      reservations.set(key, Infinity);
    },
    launched(key) { if (reservations.has(key)) reservations.set(key, now() + startupWindowMs); },
    release(key) { reservations.delete(key); },
  };
}
