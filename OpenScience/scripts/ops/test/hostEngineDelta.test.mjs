// host-engine-delta.sh run against a fake docker whose images are directories: the Dockerfile each delta generates is
// interpreted (FROM / RUN rm -rf / COPY / RUN test -f), so what the image holds after the build is what is asserted, not
// the text of the Dockerfile. Covers R-DEAD "Step 0" (a file deleted from the source stays in the image) and the
// admissibility of a delta (a requirements.txt that changed while the lock did not).
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { chmod, cp, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const script = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../host-engine-delta.sh");
const NEW = "ab12cd34ef56";

const FAKE_DOCKER = String.raw`#!/usr/bin/env node
const fs = require("fs"), path = require("path");
const args = process.argv.slice(2);
const images = process.env.FAKE_IMAGES;
fs.appendFileSync(process.env.FAKE_LOG, args.join(" ") + "\n");
const dirOf = (name) => path.join(images, name.replace(/[:/]/g, "_"));
const flag = (name) => { const at = args.indexOf(name); return at >= 0 ? args[at + 1] : undefined; };
if (args[0] === "image" && args[1] === "inspect") {
  const name = args[args.length - 1];
  if (!fs.existsSync(dirOf(name))) { process.stderr.write("No such image"); process.exit(1); }
  if (args.includes("-f")) process.stdout.write("sha256:" + Buffer.from(name).toString("hex").padEnd(64, "0") + "\n");
  process.exit(0);
}
if (args[0] === "run") {
  const at = args.indexOf("cat");
  const file = path.join(dirOf(args[at + 1]), args[at + 2]);
  if (!fs.existsSync(file)) process.exit(1);
  process.stdout.write(fs.readFileSync(file)); process.exit(0);
}
if (args[0] === "build") {
  const dockerfile = flag("-f"), tag = flag("-t"), context = args[args.length - 1];
  const lines = fs.readFileSync(dockerfile, "utf8").split("\n").filter((line) => line.trim());
  let root = null;
  const sh = (command) => {
    for (const part of command.split("&&").map((x) => x.trim())) {
      let m;
      if ((m = /^rm -rf (.+)$/.exec(part))) for (const target of m[1].split(/\s+/)) fs.rmSync(path.join(root, target), { recursive: true, force: true });
      else if ((m = /^test -f (\S+)$/.exec(part))) { if (!fs.existsSync(path.join(root, m[1]))) { process.stderr.write("test -f " + m[1] + " failed\n"); process.exit(1); } }
      // A package the delta installs leaves the file the real package ships (only the ones a delta installs are known here).
      else if ((m = /^apt-get install -y --no-install-recommends (.+)$/.exec(part))) {
        for (const pkg of m[1].split(/\s+/)) {
          const file = { "fonts-wqy-microhei": "usr/share/fonts/truetype/wqy/wqy-microhei.ttc" }[pkg];
          if (file) { fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true }); fs.writeFileSync(path.join(root, file), "font"); }
        }
      }
    }
  };
  for (const line of lines) {
    let m;
    if ((m = /^FROM (\S+)$/.exec(line))) { root = dirOf(tag) + ".building"; fs.rmSync(root, { recursive: true, force: true }); fs.cpSync(dirOf(m[1]), root, { recursive: true }); }
    else if ((m = /^RUN (.+)$/.exec(line))) sh(m[1]);
    else if ((m = /^COPY (.+)$/.exec(line))) {
      const parts = m[1].split(/\s+/), dst = parts.pop();
      for (const src of parts) {
        const from = path.join(context, src), to = path.join(root, dst);
        if (!fs.existsSync(from)) { process.stderr.write("COPY failed: " + src + " not in context\n"); process.exit(1); }
        const isDir = fs.statSync(from).isDirectory();
        const target = (dst.endsWith("/") && !isDir) ? path.join(to, path.basename(from)) : to;
        fs.mkdirSync(isDir ? target : path.dirname(target), { recursive: true });
        fs.cpSync(from, target, { recursive: true });
      }
    } else { process.stderr.write("fake docker: unsupported Dockerfile line: " + line + "\n"); process.exit(1); }
  }
  fs.rmSync(dirOf(tag), { recursive: true, force: true }); fs.renameSync(root, dirOf(tag));
  process.exit(0);
}
process.stderr.write("fake docker: unhandled " + args.join(" ") + "\n"); process.exit(2);
`;

const ENGINES = [
  { image: "evimed-mr-agent:1.0.0", dir: "项目代码/孟德尔随机化" },
  { image: "evimed-bibliometric-agent:1.0.0", dir: "项目代码/文献剂量分析" },
  { image: "evimed-research-topic-agent:1.0.0", dir: "项目代码/科研选题" },
  { image: "evimed-peer-review-agent:1.0.0", dir: "项目代码/论文审稿" },
  { image: "evimed-drug-safety-agent:1.0.0", dir: "项目代码/药物安全分析agent" },
];
const write = async (file, text) => { await mkdir(path.dirname(file), { recursive: true }); await writeFile(file, text); };

/**
 * A host: a seeded release tree (the SOURCE the delta ships: it has no stale file) and images that hold the previous
 * build (they still have the file the source deleted).
 * @param {{ source?: { txt?: string, lock?: string | null }, image?: { txt?: string, lock?: string | null } }} options
 */
async function host({ source = {}, image = {} } = {}) {
  const root = await mkdtemp(path.join(tmpdir(), "engine-delta-"));
  const rel = path.join(root, "release"), images = path.join(root, "images"), work = path.join(root, "work");
  await mkdir(work, { recursive: true });
  const src = { txt: "pkg==1\n", lock: "pkg==1.0\n", ...source };
  const old = { txt: "pkg==1\n", lock: "pkg==1.0\n", ...image };
  const spec = path.join(rel, "OpenScience/deploy/specialist-adapter");
  await write(path.join(rel, "OpenScience/deploy/web/.env"), "OPEN_SCIENCE_RELEASE_ID=evimed-old-1\n");
  await write(path.join(rel, "OpenScience/deploy/web/docker-compose.yml"), "services: {}\n");
  await write(path.join(spec, "requirements.txt"), "adapter==1\n");
  await write(path.join(spec, "requirements.lock"), "adapter==1.0\n");
  await write(path.join(spec, "Dockerfile"), "ARG MR_PLINK_VERSION=1.90~b6.26-201301-1\n");
  await write(path.join(spec, "Dockerfile.evidence"), "FROM x\n");
  await write(path.join(spec, "evimed_specialist_adapter/__init__.py"), "NEW = 1\n");
  await write(path.join(spec, "evimed_specialist_adapter/audit_receipt.py"), "NEW = 1\n");
  await write(path.join(rel, "项目代码/evimed_judge.py"), "judge = 1\n");
  await write(path.join(rel, "OpenScience/runtime/mcp/evimed-research/server.py"), "NEW = 1\n");
  const imageFs = async (name, files) => { for (const [file, text] of Object.entries(files)) await write(path.join(images, name.replace(/[:/]/g, "_"), file), text); };
  const adapterOld = { "adapter/requirements.txt": "adapter==1\n", "adapter/requirements.lock": "adapter==1.0\n", "adapter/evimed_specialist_adapter/__init__.py": "OLD = 1\n", "adapter/evimed_specialist_adapter/removed_adapter_module.py": "OLD = 1\n" };
  for (const { image: name, dir } of ENGINES) {
    await write(path.join(rel, dir, "evimed_runner.py"), "NEW = 1\n");
    await write(path.join(rel, dir, "kept.py"), "NEW = 1\n");
    await write(path.join(rel, dir, "requirements.txt"), src.txt);
    if (src.lock !== null) await write(path.join(rel, dir, "requirements.lock"), src.lock);
    await imageFs(name, { ...adapterOld, "agent/evimed_runner.py": "OLD = 1\n", "agent/kept.py": "OLD = 1\n", "agent/removed_engine_module.py": "OLD = 1\n",
      "agent/requirements.txt": old.txt, ...(old.lock === null ? {} : { "agent/requirements.lock": old.lock }) });
  }
  // The drug-evidence adapter: its inputs are the adapter's own.
  await imageFs("evimed-drug-evidence-adapter:1.0.0", { ...adapterOld, "mcp/server.py": "OLD = 1\n", "mcp/removed_tool.py": "OLD = 1\n" });
  // The MetaAgent.
  await write(path.join(rel, "项目代码/meta/new_meta/kept.py"), "NEW = 1\n");
  await write(path.join(rel, "项目代码/meta/requirements.txt"), src.txt);
  if (src.lock !== null) await write(path.join(rel, "项目代码/meta/requirements.lock"), src.lock);
  await imageFs("evimed-meta-agent:0.9.0", { "app/new_meta/kept.py": "OLD = 1\n", "app/new_meta/removed_meta_module.py": "OLD = 1\n", "app/requirements.txt": old.txt, ...(old.lock === null ? {} : { "app/requirements.lock": old.lock }) });
  const bin = path.join(root, "bin");
  await mkdir(bin);
  await writeFile(path.join(bin, "docker"), FAKE_DOCKER); await chmod(path.join(bin, "docker"), 0o755);
  await writeFile(path.join(bin, "sleep"), "#!/bin/sh\nexit 0\n"); await chmod(path.join(bin, "sleep"), 0o755);
  return { root, rel, images, work, bin };
}

function run(h) {
  return new Promise((resolve) => execFile("bash", [script, h.rel, NEW], {
    env: { PATH: `${h.bin}:${process.env.PATH}`, FAKE_IMAGES: h.images, FAKE_LOG: path.join(h.root, "docker.log"), EVIMED_BUILD_LOG_DIR: h.work, EVIMED_DOCKER_SHORT_TIMEOUT: "20", EVIMED_DOCKER_BUILD_TIMEOUT: "60" },
    timeout: 60_000,
  }, (error, stdout, stderr) => resolve({ code: error ? error.code : 0, stdout, stderr })));
}
const exists = (file) => stat(file).then(() => true, () => false);
const imageFile = (h, name, file) => path.join(h.images, `${name.replace(/[:/]/g, "_").replace(/:[^-]*-?/, "")}`, file);
const built = (h, name) => path.join(h.images, name.replace(/[:/]/g, "_"));
const retag = (name) => name.replace(/:([^-]+)$/, `:$1-${NEW}`);

test("R-DEAD Step 0: a file deleted from an engine's source, from the adapter package and from the MCP source is gone from every delta image", async (t) => {
  const h = await host();
  t.after(() => rm(h.root, { recursive: true, force: true }));
  const result = await run(h);
  assert.equal(result.code, 0, result.stdout + result.stderr);
  for (const { image } of ENGINES) {
    const out = built(h, retag(image));
    assert.equal(await exists(path.join(out, "agent/removed_engine_module.py")), false, `${image}: the deleted engine file is gone`);
    assert.equal(await readFile(path.join(out, "agent/kept.py"), "utf8"), "NEW = 1\n", `${image}: the kept file is the new one`);
    assert.equal(await exists(path.join(out, "adapter/evimed_specialist_adapter/removed_adapter_module.py")), false, `${image}: the deleted adapter module is gone`);
    assert.equal(await readFile(path.join(out, "adapter/evimed_specialist_adapter/__init__.py"), "utf8"), "NEW = 1\n");
    assert.equal(await readFile(path.join(out, "agent/evimed_judge.py"), "utf8"), "judge = 1\n");
  }
  const evidence = built(h, retag("evimed-drug-evidence-adapter:1.0.0"));
  assert.equal(await exists(path.join(evidence, "mcp/removed_tool.py")), false);
  assert.equal(await readFile(path.join(evidence, "mcp/server.py"), "utf8"), "NEW = 1\n");
  const meta = built(h, retag("evimed-meta-agent:0.9.0"));
  assert.equal(await exists(path.join(meta, "app/new_meta/removed_meta_module.py")), false);
  assert.equal(await readFile(path.join(meta, "app/new_meta/kept.py"), "utf8"), "NEW = 1\n");
  // The previous images are untouched (a delta never edits the running image).
  assert.equal(await exists(path.join(built(h, "evimed-mr-agent:1.0.0"), "agent/removed_engine_module.py")), true);
  // The Dockerfiles went where asked, not to /tmp.
  assert.ok((await readdir(h.work)).filter((name) => name.endsWith(".Dockerfile")).length >= 6);
});

test("R-DEAD Step 0: a delta that omits the engine runner is refused by the build's own check", async (t) => {
  const h = await host();
  t.after(() => rm(h.root, { recursive: true, force: true }));
  await rm(path.join(h.rel, "项目代码/孟德尔随机化/evimed_runner.py"));
  const result = await run(h);
  assert.notEqual(result.code, 0);
  assert.match(result.stderr + result.stdout, /test -f \/agent\/evimed_runner\.py failed/);
});

test("3b: requirements.txt changed, requirements.lock identical to the image's: admissible, and the script says which case it took", async (t) => {
  const h = await host({ source: { txt: "pkg==1\nnew-looking==2\n" } });
  t.after(() => rm(h.root, { recursive: true, force: true }));
  const result = await run(h);
  assert.equal(result.code, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /evimed-mr-agent: inputs: requirements\.txt differs, requirements\.lock is the image's/);
  assert.match(result.stdout, /evimed-meta-agent: inputs: requirements\.txt differs, requirements\.lock is the image's/);
  assert.doesNotMatch(await readFile(path.join(h.work, "engine-delta-evimed-mr-agent.Dockerfile"), "utf8"), /pip install[^\n]*requirements\.lock/, "an identical lock installs nothing");
});

test("3b: a lock that differs is installed in the delta, whatever requirements.txt did", async (t) => {
  const h = await host({ source: { txt: "pkg==2\n", lock: "pkg==2.0\n" } });
  t.after(() => rm(h.root, { recursive: true, force: true }));
  const result = await run(h);
  assert.equal(result.code, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /evimed-bibliometric-agent: inputs: requirements\.lock differs from the image's: its differences are installed in the delta/);
  assert.match(await readFile(path.join(h.work, "engine-delta-evimed-bibliometric-agent.Dockerfile"), "utf8"), /RUN pip install --index-url \S+ --no-cache-dir -r \/agent\/requirements\.lock/);
  assert.match(result.stdout, /lock installed/);
});

test("3b: an engine without a lock keeps the old refusal when requirements.txt differs, and is admitted when it does not", async (t) => {
  const refused = await host({ source: { txt: "pkg==2\n", lock: null }, image: { lock: null } });
  t.after(() => rm(refused.root, { recursive: true, force: true }));
  const result = await run(refused);
  assert.notEqual(result.code, 0);
  assert.match(result.stdout, /requirements\.txt differs from the running image's and the engine has no requirements\.lock; build it in full/);
  const same = await host({ source: { lock: null }, image: { lock: null } });
  t.after(() => rm(same.root, { recursive: true, force: true }));
  const ok = await run(same);
  assert.equal(ok.code, 0, ok.stdout + ok.stderr);
  assert.match(ok.stdout, /inputs: requirements\.txt is the image's \(the engine has no requirements\.lock\)/);
});

test("RELEASE-vcr-delta-user: the VCR engine delta replaces its tree as root and runs its self-check as the engine's user", async () => {
  // The engine image ends `USER vcr` and /opt/vcr-engine is root's, so a delta run as the image's user could not remove
  // the old tree (the first delta on the Aliyun host failed there, 2026-12-11).
  const { readFile } = await import("node:fs/promises");
  const script = await readFile(new URL("../host-engine-delta.sh", import.meta.url), "utf8");
  const block = script.slice(script.indexOf("vcr_target=$(next_tag"), script.indexOf('} > "${WORK}/engine-delta-evimed-vcr-engine.Dockerfile"'));
  assert.ok(block.length > 100, "the VCR delta recipe was found");
  const at = (needle) => { const index = block.indexOf(needle); assert.ok(index >= 0, `the recipe writes ${needle}`); return index; };
  assert.ok(at("printf 'USER root") < at("replace_dir '/opt/vcr-engine"), "root before the old tree is removed");
  assert.ok(at("COPY README.md /opt/vcr-engine/") < at("printf 'USER vcr"), "the engine's user again after the copy");
  assert.ok(at("printf 'USER vcr") < at("printf 'RUN Rscript"), "and the self-check runs as that user");
});

test("a meta image built before the CJK TrueType font gets it in the delta; one that has it is left alone (2026-12-13)", async (t) => {
  // Counterexample: the 1b' delta of 2026-12-13 copied the new PDF exporter into a meta image without
  // fonts-wqy-microhei, so Chinese fell back to a non-embedded face although the full build installs the font.
  const lacking = await host();
  t.after(() => rm(lacking.root, { recursive: true, force: true }));
  const first = await run(lacking);
  assert.equal(first.code, 0, first.stdout + first.stderr);
  const dockerfile = await readFile(path.join(lacking.work, "engine-delta-evimed-meta-agent.Dockerfile"), "utf8");
  assert.match(dockerfile, /apt-get install -y --no-install-recommends fonts-wqy-microhei && test -f \/usr\/share\/fonts\/truetype\/wqy\/wqy-microhei\.ttc/);
  assert.equal(await exists(path.join(built(lacking, retag("evimed-meta-agent:0.9.0")), "usr/share/fonts/truetype/wqy/wqy-microhei.ttc")), true);
  assert.match(first.stdout, /evimed-meta-agent: .* lacks \/usr\/share\/fonts\/truetype\/wqy\/wqy-microhei\.ttc/);
  // Control: an image that already carries the font gets no package step.
  const having = await host();
  t.after(() => rm(having.root, { recursive: true, force: true }));
  await write(path.join(having.images, "evimed-meta-agent_0.9.0", "usr/share/fonts/truetype/wqy/wqy-microhei.ttc"), "font");
  const second = await run(having);
  assert.equal(second.code, 0, second.stdout + second.stderr);
  assert.doesNotMatch(await readFile(path.join(having.work, "engine-delta-evimed-meta-agent.Dockerfile"), "utf8"), /fonts-wqy-microhei/);
});
