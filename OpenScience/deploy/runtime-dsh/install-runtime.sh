#!/usr/bin/env bash
# The runtime image's install steps, one phase per image layer.
#
# Two Dockerfiles run this script and nothing else installs anything:
# `Dockerfile` (the Docker provider, on debian:bookworm-slim) and
# `Dockerfile.agentbay` (the AgentBay provider, on the CodeSpace system image
# `agentbay image init` hands out: code-space-debian-12 or aio-ubuntu-2404).
# Each Dockerfile keeps its own ARGs, COPYs, ENVs and LABELs — a Dockerfile
# cannot include another — and calls the phases below in the same order, which
# `deploy.test.mjs` holds equal, so the two images cannot drift apart in what
# they install.
#
#   install-runtime.sh <phase>
#
# Every version and digest arrives from the Dockerfile's ARGs, which the build
# exports to RUN as environment variables; this file writes none down. The
# kernel pin is `deps-version.json`'s, through each Dockerfile's
# `ARG DSH_VERSION`, and a test holds every copy equal to it.
#
# EVIMED_RUNTIME_TARGET is `docker` (default) or `agentbay`. Only the
# `session` phase and the AgentBay-only packages differ between the two; the
# Docker image is what it was before this script existed.
set -euo pipefail

phase="${1:?usage: install-runtime.sh <phase>}"
target="${EVIMED_RUNTIME_TARGET:-docker}"
case "${target}" in docker|agentbay) ;; *) echo "EVIMED_RUNTIME_TARGET must be docker or agentbay, got ${target}" >&2; exit 64 ;; esac

# Invalid requests are rejected before reading or changing host state.
case "${phase}" in
  system|renderer|toolchain|kernel|pnpm|python|browser|verify-tools|python-methods|analysis|curated-smoke|office-smoke|sider-cache|socket-client|preset-skills|preset-row|loopx|openviking-plugin|profile-seed|smoke|serve|session) ;;
  *) echo "unknown phase: ${phase}" >&2; exit 64 ;;
esac
if [ "${phase}" = session ] && [ "${target}" != agentbay ]; then
  echo "the session phase belongs to the AgentBay image" >&2; exit 64
fi

# The base's distribution: debian (bookworm) or ubuntu (noble). Anything else
# is refused rather than guessed at — a package name that differs between the
# two is a failed build here, not a missing tool in a run.
os_id="$(. /etc/os-release && echo "${ID}")"
case "${os_id}" in debian|ubuntu) ;; *) echo "unsupported base distribution: ${os_id}" >&2; exit 64 ;; esac

system() {
  set -x
  if [ "${os_id}" = debian ]; then
    if [ -f /etc/apt/sources.list.d/debian.sources ]; then
      sed -ri "s|https?://deb.debian.org/debian-security|${DEBIAN_SECURITY_MIRROR}|g; s|https?://deb.debian.org/debian|${APT_MIRROR}|g" /etc/apt/sources.list.d/debian.sources
    fi
  elif [ -n "${UBUNTU_APT_MIRROR:-}" ]; then
    # Ubuntu's own mirror, only when one is named: a CodeSpace image arrives
    # with the sources its vendor chose, and they are left alone otherwise.
    for sources in /etc/apt/sources.list.d/ubuntu.sources /etc/apt/sources.list; do
      if [ -f "${sources}" ]; then
        sed -ri "s#https?://(archive|security)\.ubuntu\.com/ubuntu#${UBUNTU_APT_MIRROR}#g" "${sources}"
      fi
    done
  fi
  # Chromium comes from apt on Debian. On Ubuntu 24.04 the `chromium` package
  # is a transitional stub that installs the snap, and snapd does not run in a
  # container or a CodeSpace session — so there it comes from Playwright's own
  # build instead (the `browser` phase).
  local browser=chromium
  if [ "${os_id}" = ubuntu ]; then browser=""; fi
  # The AgentBay image also carries what its session launcher uses: the egress
  # firewall, and the process tools the launcher stops a previous kernel with.
  local session_packages=()
  if [ "${target}" = agentbay ]; then session_packages=(iptables procps); fi
  apt-get update
  apt-get install -y --no-install-recommends \
    bash \
    ca-certificates \
    ${browser} \
    curl \
    fonts-noto-cjk \
    fonts-texgyre-math \
    libgmp10 \
    git \
    gzip \
    python-is-python3 \
    python3 \
    python3-venv \
    r-base-core \
    r-recommended \
    ripgrep \
    socat \
    tar \
    util-linux \
    xz-utils \
    zlib1g \
    "${session_packages[@]}"
  rm -rf /var/lib/apt/lists/*
}

# The same tested Pandoc on Debian, Ubuntu and CI. Distribution packages vary
# by base (Ubuntu 22.04 carries 2.9), so verify the official release bytes before
# installing them, then verify the executable rather than trusting dpkg alone.
renderer() {
  set -x
  local arch="${TARGETARCH:-$(dpkg --print-architecture)}"
  local checksum
  case "${arch}" in
    amd64) checksum="${PANDOC_SHA256_AMD64:?missing amd64 Pandoc digest}" ;;
    arm64) checksum="${PANDOC_SHA256_ARM64:?missing arm64 Pandoc digest}" ;;
    *) echo "Unsupported Pandoc architecture=${arch}" >&2; exit 1 ;;
  esac
  test -n "${PANDOC_VERSION:?missing Pandoc version}"
  local temporary
  temporary="$(mktemp -d)"
  curl --http1.1 --fail --show-error --location --retry 5 --retry-all-errors \
    --connect-timeout 20 --max-time 600 \
    "${GITHUB_DOWNLOAD_PREFIX:-}https://github.com/jgm/pandoc/releases/download/${PANDOC_VERSION}/pandoc-${PANDOC_VERSION}-1-${arch}.deb" \
    -o "${temporary}/pandoc.deb"
  printf '%s  %s\n' "${checksum}" "${temporary}/pandoc.deb" | sha256sum -c -
  dpkg -i "${temporary}/pandoc.deb"
  rm -rf "${temporary}"
  test "$(pandoc --version | head -n 1)" = "pandoc ${PANDOC_VERSION}"
}

# Node and uv. Node is here because DSH is a Node program; the sandbox backend
# it will actually use inside a container is Landlock, which needs no package.
toolchain() {
  set -x
  case "${TARGETARCH}" in
    amd64) NODE_ARCH="x64"; NODE_SHA256="${NODE_SHA256_AMD64}"; UV_TRIPLE="x86_64-unknown-linux-gnu"; UV_SHA256="${UV_SHA256_AMD64}" ;;
    arm64) NODE_ARCH="arm64"; NODE_SHA256="${NODE_SHA256_ARM64}"; UV_TRIPLE="aarch64-unknown-linux-gnu"; UV_SHA256="${UV_SHA256_ARM64}" ;;
    *) echo "Unsupported TARGETARCH=${TARGETARCH}" >&2; exit 1 ;;
  esac
  tmp="$(mktemp -d)"
  curl_args=(--http1.1 --fail --show-error --location --retry 5 --retry-all-errors --retry-delay 2 --connect-timeout 20 --max-time 600 --speed-limit 1024 --speed-time 60 --continue-at -)
  curl "${curl_args[@]}" "${NODE_DIST_BASE}/v${NODE_VERSION}/node-v${NODE_VERSION}-linux-${NODE_ARCH}.tar.xz" -o "${tmp}/node.tar.xz"
  if [ -z "${NODE_SHA256}" ]; then echo "No Node sha256 pinned for TARGETARCH=${TARGETARCH}; refusing to install an unverified runtime." >&2; exit 1; fi
  printf '%s  %s\n' "${NODE_SHA256}" "${tmp}/node.tar.xz" | sha256sum -c -
  tar -xJf "${tmp}/node.tar.xz" -C /usr/local --strip-components=1 \
    --exclude=CHANGELOG.md --exclude=README.md
  curl "${curl_args[@]}" "${GITHUB_DOWNLOAD_PREFIX}https://github.com/astral-sh/uv/releases/download/${UV_VERSION}/uv-${UV_TRIPLE}.tar.gz" -o "${tmp}/uv.tar.gz"
  printf '%s  %s\n' "${UV_SHA256}" "${tmp}/uv.tar.gz" | sha256sum -c -
  tar -xzf "${tmp}/uv.tar.gz" -C "${tmp}"
  install -m 0755 "$(find "${tmp}" -type f -name uv | head -n 1)" /usr/local/bin/uv
  curl "${curl_args[@]}" "${GITHUB_DOWNLOAD_PREFIX}https://raw.githubusercontent.com/astral-sh/uv/${UV_VERSION}/LICENSE-MIT" -o "${tmp}/uv-LICENSE-MIT"
  printf '%s  %s\n' "${UV_LICENSE_MIT_SHA256}" "${tmp}/uv-LICENSE-MIT" | sha256sum -c -
  install -d -m 0755 /usr/share/licenses/uv
  install -m 0644 "${tmp}/uv-LICENSE-MIT" /usr/share/licenses/uv/LICENSE-MIT
  rm -rf "${tmp}"
  node --version
  uv --version
}

# The kernel, and its whole subpackage tree, at one version.
#
# The CLI declares prerelease ranges for its own subpackages. An exact root
# version can otherwise resolve a mixed tree after a later release appears.
#
# So the resolution is fixed by `--before` and then *verified across the whole
# tree*, because a date filter is a request and the assertion is the guarantee.
# The scan fails when it finds implausibly few packages, so a broken readdir
# reports a broken scan rather than a clean tree. It did, on the alpha.5 build:
# npm placed all 223 subpackages under the pin's own `node_modules` instead of
# hoisting them beside it, and a scan that knew only the hoisted layout found
# one package and said so. Both layouts are searched now, and the one in use is
# printed — a layout change should be visible in the log rather than inferred
# from a count.
kernel() {
  set -x
  npm config set registry "${NPM_REGISTRY}"
  npm install -g --no-fund --no-audit --before="${DSH_PUBLISHED_BEFORE}" "@deepseek-ai/dsh@${DSH_VERSION}"
  dsh --version
  installed="$(node -p "require('/usr/local/lib/node_modules/@deepseek-ai/dsh/package.json').version")"
  test "${installed}" = "${DSH_VERSION}" || { echo "installed dsh ${installed} != pinned ${DSH_VERSION}" >&2; exit 1; }
  node -e '
    const fs = require("fs"), path = require("path");
    const [pin] = process.argv.slice(1);
    const roots = ["/usr/local/lib/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai", "/usr/local/lib/node_modules/@deepseek-ai"];
    const dir = roots.find((candidate) => { try { return fs.readdirSync(candidate).filter((n) => n.startsWith("dsh")).length >= 50; } catch { return false; } });
    if (!dir) { console.error("no @deepseek-ai directory holds 50+ dsh* packages; looked in " + roots.join(" and ") + " — the scan, not the tree, is wrong"); process.exit(2); }
    console.log("scanning " + dir);
    const names = fs.readdirSync(dir).filter((n) => n.startsWith("dsh"));
    const drifted = names.map((n) => [n, JSON.parse(fs.readFileSync(path.join(dir, n, "package.json"), "utf8")).version]).filter(([, v]) => v !== pin);
    if (drifted.length) { console.error(drifted.length + " of " + names.length + " @deepseek-ai/dsh* packages are not " + pin + "; the registry resolved newer subpackages, which usually means NPM_REGISTRY is a mirror that does not honour --before (its packuments carry no publish times). Point NPM_REGISTRY at a registry that does, or vendor the tree."); for (const [n, v] of drifted.slice(0, 8)) console.error("  " + n + " = " + v); process.exit(1); }
    console.log("all " + names.length + " @deepseek-ai/dsh* packages are " + pin);
  ' "${DSH_VERSION}"
  cordis="$(node -p "require('/usr/local/lib/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/cordis/package.json').version" 2>/dev/null || node -p "require('@deepseek-ai/cordis/package.json').version")"
  test "${cordis}" = "${DSH_CORDIS_VERSION}" || { echo "resolved cordis ${cordis} != pinned ${DSH_CORDIS_VERSION}" >&2; exit 1; }
  # The LibreOffice Kit (WebAssembly LibreOffice, MPL-2.0) is part of the kernel's own closure at this pin: the Office skills convert,
  # recalculate and render through it, so the image carries no system LibreOffice. It gets its own name on PATH, which is also how
  # `verify-tools` proves it runs and how the skill-supply table learns the image has it.
  kit="/usr/local/lib/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/libreoffice-kit/lib/cli.js"
  test -f "${kit}" || kit="/usr/local/lib/node_modules/@deepseek-ai/libreoffice-kit/lib/cli.js"
  test -f "${kit}" || { echo "the kernel closure carries no @deepseek-ai/libreoffice-kit" >&2; exit 1; }
  chmod 0755 "${kit}"
  ln -sf "${kit}" /usr/local/bin/libreoffice-kit
}

# `dsh plugin add` manages a profile's plugin set with pnpm, so the image has
# to carry it before a profile can be pre-initialised. It is a real global
# package rather than a Corepack shim, which would reach the registry on every
# invocation from a runtime that has no route off the host by design. The
# version tracks DSH's own packageManager (deps-version.json keeps it next to
# the DSH pin), not the workspace's.
pnpm_tool() {
  set -x
  npm install -g --no-fund --no-audit "pnpm@${PNPM_VERSION}"
  pnpm config set registry "${NPM_REGISTRY}"
  installed="$(pnpm --version)"
  test "${installed}" = "${PNPM_VERSION}" || { echo "installed pnpm ${installed} != pinned ${PNPM_VERSION}" >&2; exit 1; }
  env -u COREPACK_NPM_REGISTRY npm_config_registry=http://127.0.0.1:1 pnpm --version > /dev/null
}

# The scientific stack every run executes in, pinned so a green image build is
# evidence that production has the same Python/R capabilities tested in CI.
# ipykernel and jupyterlab serve the runs, not a notebook page: the curated
# skills have a run execute its analysis as a notebook and deliver the .ipynb.
#
# python-docx, python-pptx, XlsxWriter and pdfplumber are the Office skills' libraries
# (runtime/skills/office): read, edit in place and create Word, PowerPoint, Excel and
# PDF files. Converting, recalculating and rendering them needs no system LibreOffice:
# the kernel's own closure carries `@deepseek-ai/libreoffice-kit` (WebAssembly), which
# `office_smoke` below exercises through `shared/office_kit.py`.
python_stack() {
  set -x
  uv venv "${VIRTUAL_ENV}" --python /usr/bin/python3
  uv pip install --python "${VIRTUAL_ENV}/bin/python" --index-url "${PIP_INDEX_URL}" --no-cache \
    ipykernel==6.29.5 \
    jupyterlab==4.4.3 \
    matplotlib==3.10.3 \
    numpy==2.2.6 \
    openpyxl==3.1.5 \
    xlrd==2.0.2 \
    pandas==2.2.3 \
    pyarrow==20.0.0 \
    pdfplumber==0.11.7 \
    Pillow==10.4.0 \
    playwright==1.58.0 \
    pypdf==6.7.0 \
    python-docx==1.2.0 \
    python-pptx==1.0.2 \
    scikit-learn==1.6.1 \
    scipy==1.15.3 \
    statsmodels==0.14.6 \
    XlsxWriter==3.2.9
  python - <<'PY'
import importlib

for package in ("ipykernel", "jupyterlab", "matplotlib", "numpy", "openpyxl", "xlrd", "pandas", "pyarrow", "pdfplumber", "PIL", "playwright", "pypdf", "docx", "pptx", "sklearn", "scipy", "statsmodels", "xlsxwriter"):
    importlib.import_module(package)

# A successful import alone does not establish the table format used by the analysis API.
import tempfile
from pathlib import Path
import pandas as pd
with tempfile.TemporaryDirectory() as directory:
    frame = pd.DataFrame({"subject": ["001", "002"], "value": [1.5, None]})
    target = Path(directory) / "roundtrip.parquet"
    frame.to_parquet(target, index=False)
    pd.testing.assert_frame_equal(pd.read_parquet(target), frame)
PY
  python /usr/local/lib/evimed/verify-legacy-spreadsheet.py
}

# The libraries the curated skills' full methods import and the stack above does
# not carry: RDKit (cheminformatics), Biopython (biosequence-analysis), gseapy
# (pathway-enrichment), Scanpy and AnnData (single-cell-analysis) and lifelines
# (statistical-power's survival route). Until this phase existed each of those
# skills was listed under `methodDependencies` in the curated inventory and its
# availability label said the image lacked the package.
#
# A phase of its own rather than more lines in `python_stack`, for two reasons:
#   - it sits after the stack and the browser and before the kernel and the
#     skill trees, so a kernel pin bump or a SKILL.md edit (each invalidates
#     what follows it) never reinstalls ~470 MB of wheels, and a pin moved here
#     leaves the stack and the browser above it cached. The Dockerfile copies
#     each phase's own cut of this script just before its RUN
#     (split-install-phases.awk), so editing another phase leaves it cached too.
#   - the install can be held to the one rule that matters here: it adds, and
#     moves nothing the stack pinned. The stack is frozen into a constraints
#     file first, so a library that wanted another numpy, pandas or matplotlib
#     fails the build instead of quietly replacing the pin the rest of the image
#     was tested against. `python_stack` stays the short list the CI renderer
#     job copies its Pillow, playwright and pypdf pins from.
#
# Wheels only. RDKit, numba's llvmlite, h5py and gseapy ship manylinux wheels for
# both architectures and for CPython 3.11 (Debian bookworm) and 3.12 (the
# AgentBay Ubuntu 24.04 base); a source build would need a compiler this image
# does not carry, so an sdist is a failed resolution, not a slow build. The six
# pins are the newest releases that resolve together with the stack on 3.11:
# Scanpy 1.12 and AnnData 0.13 need 3.12, and RDKit 2026.9.1 (published
# 2026-10-09) opens a new release line, so the last patch of the previous one,
# 2026.3.6, is the pin. Each library's own dependencies (numba, zarr, h5py,
# seaborn, networkx, umap-learn ...) float within what these pins allow.
#
# The check runs the compiled paths an import never touches: a SMILES parse,
# a translation, an enrichment test, Scanpy's PCA and neighbour graph (numba
# compiles on first use, and a broken llvmlite imports fine) and a survival fit.
# It also leaves the imported modules' bytecode in the layer: the runtime's
# root is read-only, so a module nobody compiled at build time is compiled again
# in every process.
python_methods() {
  set -x
  stack="$(mktemp)"
  uv pip freeze --python "${VIRTUAL_ENV}/bin/python" > "${stack}"
  uv pip install --python "${VIRTUAL_ENV}/bin/python" --index-url "${PIP_INDEX_URL}" --no-cache \
    --only-binary :all: --constraint "${stack}" \
    anndata==0.12.19 \
    biopython==1.88 \
    gseapy==1.3.1 \
    lifelines==0.30.3 \
    rdkit==2026.3.6 \
    scanpy==1.11.5
  uv pip check --python "${VIRTUAL_ENV}/bin/python"
  rm -f "${stack}"
  python - <<'PY'
import importlib

for package in ("anndata", "Bio", "gseapy", "lifelines", "rdkit", "scanpy"):
    importlib.import_module(package)

from rdkit import Chem, RDLogger

RDLogger.DisableLog("rdApp.*")
assert Chem.MolToSmiles(Chem.MolFromSmiles("OCC")) == "CCO"
assert Chem.MolFromSmiles("CC(C)(C)(C)C") is None

from Bio.Seq import Seq

assert str(Seq("ATGGCCTAA").translate()) == "MA*"

import gseapy

genes = ["G1", "G2", "G3", "G4"]
enriched = gseapy.enrich(gene_list=genes, gene_sets={"SET_A": genes + ["G5"], "SET_B": ["G6", "G7"]}, background=[f"G{i}" for i in range(1, 41)], outdir=None)
assert enriched.results["Term"].iloc[0] == "SET_A"

import numpy
import scanpy

adata = scanpy.AnnData(numpy.random.default_rng(0).poisson(1.0, (60, 40)).astype("float32"))
scanpy.pp.normalize_total(adata)
scanpy.pp.log1p(adata)
scanpy.pp.pca(adata, n_comps=5)
scanpy.pp.neighbors(adata, n_neighbors=5)

from lifelines import KaplanMeierFitter

assert KaplanMeierFitter().fit([5, 6, 6, 2, 4, 4, 8, 9], event_observed=[1, 0, 1, 1, 1, 0, 1, 1]).median_survival_time_ == 6
PY
}

# The libraries a data-analysis run reaches for that neither the stack nor the curated skills' methods
# carry. Benchmarks of real analyses (BixBench, 2026-10-29) found base R only: bix-13 and bix-31 ask for
# DESeq2 and its shrinkage, found neither it nor pydeseq2 (no network in the runtime), wrote the estimator
# by hand, and got 33 genes where the reference has 197; ResearchClawBench ran into `No module named
# 'shap'`. A run cannot install them, so the image does.
#
# R, from Debian's own packages (and Ubuntu's, which carry the same four names): built, signed and
# patched with the release and needing no compiler. DESeq2, edgeR and limma are the differential-expression
# trio; org.Hs.eg.db is the human gene-identifier map (symbol, Entrez, Ensembl) a run would otherwise fetch
# from Ensembl with no route to it. Not here because Debian has no package for them: apeglm, ashr (so
# `lfcShrink(type = "apeglm"|"ashr")`; `"normal"` works) and org.Mm.eg.db. pydeseq2 below shrinks too.
# The Debian closure also installs the C and C++ headers (libboost, libstdc++) that r-cran-bh asks for;
# there is still no compiler.
#
# The general statistics libraries a research round reaches for (2026-12-03, 主动科研 tools): metafor
# (meta-analysis, including bivariate diagnostic pooling), lme4 and geepack (mixed models and GEE for
# replicate and clustered designs), emmeans and multcomp (adjusted contrasts), mice (multiple
# imputation), glmnet (penalised regression), sandwich and lmtest (robust errors), cmprsk (competing
# risks), pwr, broom and readxl, plus lmerTest and pbkrtest so a mixed model's contrasts use
# Kenward-Roger or Satterthwaite degrees of freedom (three biological replicates make the asymptotic z
# anti-conservative). All fifteen are in Debian bookworm and Ubuntu noble; together they add about
# 130 MB. The apt packages float within the base image's Debian release like the system phase's
# (`BASE_REFRESH` rebuilds them monthly); the Python pins are exact.
#
# The packages the medical-statistics methods load (2026-12-07, the 书生·青囊-screened packs in
# runtime/skills/community): car, psych, haven, rstatix, performance, parameters, Hmisc, rms, pROC,
# survminer, survey, MatchIt, lavaan, pls, segmented, FactoMineR, factoextra, gplots, ggpubr, ggsci,
# tidyverse, lubridate, readr, forcats, flextable, knitr and rmarkdown, and the small ones a single method
# loads — vcd, vcdExtra, randomForest, pheatmap, patchwork, gmodels, GGally, mclust, rpact and optparse
# (about 21 MB together): the thirty-seven of the methods' packages Debian bookworm carries (tableone,
# DescTools, gtsummary, cobalt, PMCMRplus and the rest it does not; the methods say to use an installed
# package then). Measured on the live runtime image: about 220 MB, every one of them loading.
#
# Python, wheels only on top of the stack frozen as constraints, like python_methods. `xgboost-cpu` is the
# same `xgboost` module without the CUDA build: the plain `xgboost` wheel depends on nvidia-nccl-cu12
# (350 MB) that a container with no GPU never loads. Both libraries read numpy 2.2.6 as the stack pins it.
#
# The check runs a small differential expression end to end in both languages, because an import proves
# neither that DESeq2's compiled code loads nor that pydeseq2 fits.
analysis_libs() {
  set -x
  apt-get update
  apt-get install -y --no-install-recommends \
    r-bioc-deseq2 \
    r-bioc-edger \
    r-bioc-limma \
    r-bioc-org.hs.eg.db \
    r-cran-broom \
    r-cran-car \
    r-cran-cmprsk \
    r-cran-emmeans \
    r-cran-factoextra \
    r-cran-factominer \
    r-cran-flextable \
    r-cran-forcats \
    r-cran-geepack \
    r-cran-ggally \
    r-cran-ggpubr \
    r-cran-ggsci \
    r-cran-glmnet \
    r-cran-gmodels \
    r-cran-gplots \
    r-cran-haven \
    r-cran-hmisc \
    r-cran-knitr \
    r-cran-lavaan \
    r-cran-lme4 \
    r-cran-lmertest \
    r-cran-lmtest \
    r-cran-lubridate \
    r-cran-matchit \
    r-cran-mclust \
    r-cran-metafor \
    r-cran-mice \
    r-cran-multcomp \
    r-cran-optparse \
    r-cran-parameters \
    r-cran-patchwork \
    r-cran-pbkrtest \
    r-cran-performance \
    r-cran-pheatmap \
    r-cran-pls \
    r-cran-proc \
    r-cran-psych \
    r-cran-pwr \
    r-cran-randomforest \
    r-cran-readr \
    r-cran-readxl \
    r-cran-rmarkdown \
    r-cran-rms \
    r-cran-rpact \
    r-cran-rstatix \
    r-cran-sandwich \
    r-cran-segmented \
    r-cran-survey \
    r-cran-survminer \
    r-cran-tidyverse \
    r-cran-vcd \
    r-cran-vcdextra
  rm -rf /var/lib/apt/lists/*
  Rscript - <<'RSCRIPT'
suppressPackageStartupMessages({
  library(DESeq2)
  library(edgeR)
  library(limma)
  library(org.Hs.eg.db)
})
set.seed(1)
counts <- matrix(rnbinom(600, mu = 100, size = 10), 100, 6, dimnames = list(sprintf("g%03d", 1:100), paste0("s", 1:6)))
design <- data.frame(group = factor(rep(c("a", "b"), each = 3)), row.names = colnames(counts))
dds <- DESeq(DESeqDataSetFromMatrix(counts, design, ~group), quiet = TRUE)
stopifnot(nrow(results(dds)) == 100, nrow(lfcShrink(dds, coef = 2, type = "normal", quiet = TRUE)) == 100)
fit <- eBayes(lmFit(voom(DGEList(counts), model.matrix(~group, design)), model.matrix(~group, design)))
stopifnot(nrow(topTable(fit, coef = 2, number = Inf)) == 100)
ids <- mapIds(org.Hs.eg.db, c("TP53", "EGFR"), "ENTREZID", "SYMBOL")
stopifnot(identical(unname(ids), c("7157", "1956")))
suppressPackageStartupMessages({
  library(metafor); library(lme4); library(emmeans); library(multcomp); library(mice); library(glmnet)
  library(geepack); library(sandwich); library(lmtest); library(cmprsk); library(pwr); library(broom); library(readxl)
  library(lmerTest); library(pbkrtest)
})
pooled <- rma(yi = c(0.2, 0.35, 0.1, 0.4), vi = c(0.02, 0.03, 0.025, 0.04), method = "REML")
stopifnot(is.finite(coef(pooled)), nrow(tidy(pooled)) == 1)
cells <- data.frame(y = rnorm(36, rep(1:3, each = 12)), dose = factor(rep(1:3, each = 12)), rep = factor(rep(1:6, 6)))
mixed <- lmer(y ~ dose + (1 | rep), data = cells)
stopifnot(nrow(as.data.frame(pairs(emmeans(mixed, ~dose, lmer.df = "kenward-roger")))) == 3, nrow(anova(mixed)) == 1, length(coef(glht(lm(y ~ dose, cells), linfct = mcp(dose = "Tukey")))) == 3)
gee <- geeglm(y ~ dose, id = rep, data = cells[order(cells$rep), ], corstr = "exchangeable")
stopifnot(nrow(coeftest(lm(y ~ dose, cells), vcov. = vcovHC)) == 3, length(coef(gee)) == 3)
missing <- cells; missing$y[c(2, 9, 20)] <- NA
stopifnot(nrow(complete(mice(missing, m = 2, printFlag = FALSE))) == 36)
stopifnot(length(coef(cv.glmnet(matrix(rnorm(400), 100), rnorm(100), nfolds = 3))) == 5)
stopifnot(length(cuminc(rexp(50), sample(0:2, 50, TRUE))) > 0, pwr.t.test(d = 0.5, power = 0.8)$n > 60)
suppressPackageStartupMessages({
  library(car); library(psych); library(haven); library(rstatix); library(performance); library(parameters)
  library(Hmisc); library(rms); library(pROC); library(survminer); library(survey); library(MatchIt); library(lavaan)
  library(pls); library(segmented); library(FactoMineR); library(factoextra); library(gplots); library(ggpubr)
  library(ggsci); library(tidyverse); library(lubridate); library(readr); library(forcats); library(flextable)
  library(knitr); library(rmarkdown); library(vcd); library(vcdExtra); library(randomForest); library(pheatmap)
  library(patchwork); library(gmodels); library(GGally); library(mclust); library(rpact); library(optparse)
})
stopifnot(nrow(Anova(lm(y ~ dose, cells))) == 2, is.finite(auc(roc(rep(0:1, 18), cells$y, quiet = TRUE))))
cat("R analysis stack ok:", as.character(packageVersion("DESeq2")), as.character(packageVersion("metafor")), "\n")
RSCRIPT
  stack="$(mktemp)"
  uv pip freeze --python "${VIRTUAL_ENV}/bin/python" > "${stack}"
  uv pip install --python "${VIRTUAL_ENV}/bin/python" --index-url "${PIP_INDEX_URL}" --no-cache \
    --only-binary :all: --constraint "${stack}" \
    lightgbm==4.7.0 \
    pydeseq2==0.5.4 \
    shap==0.51.0 \
    xgboost-cpu==3.2.0
  uv pip check --python "${VIRTUAL_ENV}/bin/python"
  rm -f "${stack}"
  python - <<'PY'
import importlib

for package in ("lightgbm", "pydeseq2", "shap", "xgboost"):
    importlib.import_module(package)

import lightgbm
import numpy
import pandas
import shap
import xgboost
from pydeseq2.dds import DeseqDataSet
from pydeseq2.ds import DeseqStats

rng = numpy.random.default_rng(0)
counts = pandas.DataFrame(rng.negative_binomial(10, 0.1, size=(6, 60)), index=[f"s{i}" for i in range(6)], columns=[f"g{i}" for i in range(60)])
metadata = pandas.DataFrame({"group": ["a"] * 3 + ["b"] * 3}, index=counts.index)
dds = DeseqDataSet(counts=counts, metadata=metadata, design="~group", quiet=True)
dds.deseq2()
stats = DeseqStats(dds, contrast=["group", "b", "a"], quiet=True)
stats.summary()
assert stats.results_df.shape[0] == 60 and "log2FoldChange" in stats.results_df

features = rng.normal(size=(120, 5))
target = features[:, 0] + 0.1 * rng.normal(size=120)
for model in (xgboost.XGBRegressor(n_estimators=10, max_depth=2, n_jobs=1), lightgbm.LGBMRegressor(n_estimators=10, num_leaves=4, n_jobs=1, verbose=-1)):
    model.fit(features, target)
    assert numpy.asarray(shap.TreeExplainer(model).shap_values(features[:10])).shape == (10, 5)
PY
}

# A browser that is not a snap. Debian's apt package is already in place; on
# Ubuntu 24.04 Playwright's own Chromium build (the one the pinned `playwright`
# package drives) is installed into a fixed root with its system libraries, and
# linked where the Debian package puts its binary, so `/usr/bin/chromium` means
# the same thing on both bases. PLAYWRIGHT_DOWNLOAD_HOST names a mirror when
# the default CDN is slow from the build host.
browser() {
  set -x
  if [ "${os_id}" = debian ]; then
    test -x /usr/bin/chromium
    return 0
  fi
  export PLAYWRIGHT_BROWSERS_PATH=/opt/evimed/ms-playwright
  apt-get update
  python -m playwright install --with-deps chromium
  rm -rf /var/lib/apt/lists/*
  chrome="$(find "${PLAYWRIGHT_BROWSERS_PATH}" -path '*/chrome-linux*/chrome' -type f -perm -u+x | sort | head -n 1)"
  test -n "${chrome}"
  ln -sf "${chrome}" /usr/bin/chromium
  chmod -R a-w "${PLAYWRIGHT_BROWSERS_PATH}"
  /usr/bin/chromium --version
}

verify_tools() {
  set -x
  pandoc --version
  test -x /usr/bin/chromium
  rg --version
  python -m playwright --version
  Rscript -e 'stopifnot(getRversion() >= "4.0.0", abs(mean(c(1, 2, 3)) - 2) < 1e-12)'
  # Last, and only where the kernel is: the kit ships in the kernel's closure. In the image `kernel`
  # has already failed the build when the closure lacks it, and the line below proves it runs; a CI
  # runner that installs just the renderer and the browser has no kernel and nothing to prove. The
  # guard is written with `[` so the skill table, which reads this phase's commands, still lists
  # exactly the tools the image verifies.
  [ -d /usr/local/lib/node_modules/@deepseek-ai/dsh ] || return 0
  libreoffice-kit capabilities --json > /dev/null
}

# Smoke every shared curated-skill implementation in the production dependency
# image. The skills with entrypoints of their own (today matplotlib and
# statistical-power) are exercised in the next phase.
curated_smoke() {
  python3 - <<'PY'
import importlib.util
import json
import pathlib
import subprocess
import sys
import tempfile

root = pathlib.Path("/usr/local/share/evimed/skills/curated-scientific")
inventory = json.loads((root / "inventory.json").read_text(encoding="utf-8"))
contracts = inventory["policy"]["delivery"]["executable"]
listed = {skill["name"] for skill in inventory["skills"]}
shared = {
    name: contract
    for name, contract in contracts.items()
    if "../_runtime/execute_skill.py" in contract["entrypoints"]
}
# The inventory is the one list: every skill it names has a contract and no contract names a skill it does not. The
# skills with entrypoints of their own are the ones `office_smoke` runs by name (skillPacks.test.mjs holds the two lists equal).
if not listed or set(contracts) != listed:
    raise SystemExit("curated delivery inventory is incomplete")
for name in sorted(set(contracts) - set(shared)):
    for entrypoint in contracts[name]["entrypoints"]:
        if not (root / name / entrypoint).is_file():
            raise SystemExit(f"curated entrypoint missing: {name}/{entrypoint}")

spec = importlib.util.spec_from_file_location("evimed_curated_executor", root / "_runtime/execute_skill.py")
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
with tempfile.TemporaryDirectory() as temporary:
    output_root = pathlib.Path(temporary)
    for name, contract in sorted(shared.items()):
        output_dir = output_root / name
        output_dir.mkdir()
        receipt = module.execute(name, module.smoke_request(name), output_dir, None)
        (output_dir / "execution-receipt.json").write_text(
            json.dumps(receipt, sort_keys=True) + "\n",
            encoding="utf-8",
        )
        if receipt["skill"] != name or receipt["status"] not in {"success", "warning"}:
            raise SystemExit(f"curated smoke failed: {name}")
        for artifact in contract["artifacts"]:
            path = output_dir / artifact
            if not path.is_file() or path.stat().st_size == 0:
                raise SystemExit(f"curated smoke artifact missing: {name}/{artifact}")
subprocess.run([sys.executable, str(root / "_runtime/smoke_native_methods.py"), "--root", str(root)], check=True)
print(f"smoked {len(shared)} shared curated skill implementations and adopted native methods; {len(contracts) - len(shared)} with their own entrypoints are smoked next")
PY
}

office_smoke() {
  install -d -m 0755 /opt/evimed/export
  install -m 0644 /usr/local/share/evimed/skills/office/shared/render_document.py /opt/evimed/export/render_document.py
  set -x
  export MPLBACKEND=Agg
  tmp="$(mktemp -d)"
  python3 /usr/local/share/evimed/skills/curated-scientific/matplotlib/scripts/plot_template.py --plot-type line --output "${tmp}/figure.png" --no-show
  python3 /usr/local/share/evimed/skills/curated-scientific/matplotlib/scripts/plot_template.py --plot-type line --output "${tmp}/figure.svg" --no-show
  test -s "${tmp}/figure.png"
  test -s "${tmp}/figure.svg"
  python3 /usr/local/share/evimed/skills/curated-scientific/statistical-power/scripts/export_power_analysis.py --output-dir "${tmp}/power"
  test -s "${tmp}/power/power-analysis.md"
  test -s "${tmp}/power/power-curve.csv"
  test -s "${tmp}/power/power-curve.png"
  python3 /usr/local/share/evimed/skills/office/docx/scripts/create_docx.py --text "# 循证研究 EviMed

中文结论 95% CI；缺失值：未计算。

| 指标 | 结果 |
| --- | --- |
| 示例 | 12.5 |" --output "${tmp}/document.docx"
  python3 /usr/local/share/evimed/skills/office/pdf/scripts/create_pdf.py --text "# 循证研究 EviMed

中文结论 95% CI；缺失值：未计算。

| 指标 | 结果 |
| --- | --- |
| 示例 | 12.5 |" --output "${tmp}/document.pdf"
  python3 /usr/local/share/evimed/skills/office/shared/test_render_document.py
  python3 /usr/local/share/evimed/skills/office/pptx/scripts/create_pptx.py --title "EviMed" --body "Evidence" --output "${tmp}/presentation.pptx"
  printf 'name,value\ncontrol,1\n' > "${tmp}/input.csv"
  python3 /usr/local/share/evimed/skills/office/xlsx/scripts/create_xlsx.py --input "${tmp}/input.csv" --output "${tmp}/workbook.xlsx"
  python3 -c 'import pathlib,sys,zipfile; files=[pathlib.Path(sys.argv[1])/name for name in ("document.docx","presentation.pptx","workbook.xlsx")]; [zipfile.ZipFile(file).testzip() for file in files]' "${tmp}"
  # The flows people ask for, on real files and with the real kit: change one clause, add formulas and recalculate them,
  # split a slide and switch the palette, pull a table out of a PDF. A missing kit fails the build instead of skipping.
  EVIMED_OFFICE_REQUIRE_KIT=1 python3 /usr/local/share/evimed/skills/office/shared/test_office_flows.py
  rm -rf "${tmp}"
}

# Generated assets are absent from a clean Git context. Verify pinned upstream
# bytes and execute offline queries before sealing the runtime filesystem.
sider_cache() {
  set -x
  python3 /opt/evimed/mcp/evimed-research/build_sider_cache.py
}

socket_client() {
  set -x
  node /opt/evimed/socket/scripts/build-client.mjs
  test -s /opt/evimed/socket/dist/client.js
}

# The preset ships inside the bundle as a *system*-trusted root, so a copy a
# user made into their own root cannot shadow it: the first root wins on a name
# collision, and system roots come first.
preset_skills() {
  set -x
  install -d -m 0755 /opt/evimed/socket/presets/evimed-universal/skills
  cp -a /opt/evimed/skills/core /opt/evimed/socket/presets/evimed-universal/skills/core
  cp -a /opt/evimed/skills/evimed /opt/evimed/socket/presets/evimed-universal/skills/evimed
  cp -a /usr/local/share/evimed/skills/curated-scientific /opt/evimed/socket/presets/evimed-universal/skills/curated-scientific
  cp -a /usr/local/share/evimed/skills/office /opt/evimed/socket/presets/evimed-universal/skills/office
  cp -a /opt/evimed/skills/community /opt/evimed/socket/presets/evimed-universal/skills/community
  cp -a /opt/evimed/skills/geo-private /opt/evimed/socket/presets/evimed-universal/skills/geo-private
  chmod -R a-w /opt/evimed/socket /opt/evimed/capabilities /opt/evimed/capability-skills /opt/evimed/mcp
}

# The preset the control plane asks for, as the kernel reads it since DSH 0.1.7:
# one `@deepseek-ai/dsh-agent-preset` row in the socket's own bundle patch, which
# the bundle's manifest lists among its patches. There is no preset root; the
# assertions check the name on both sides, because the control plane asks for
# this exact string.
preset_row() {
  set -x
  grep -q "^        id: evimed-universal$" /opt/evimed/socket/presets/evimed-universal.patch.yml
  node -e 'const m=require("/opt/evimed/socket/package.json"); if(!m.dsh.bundle.patch.includes("./presets/evimed-universal.patch.yml")) throw new Error("the socket bundle does not list its preset patch")'
}

# The profile, pre-initialized at build time outside `/runtime` (which a
# container mounts per project), so a container never installs its own plugins
# over the network while serving. The boot helper projects the managed package
# roots from this immutable seed into each profile and reconciles them by
# digest on an image change.
#
# Every bundle carries an exact version: the harness's own at the kernel pin,
# and each community bundle at the version recorded in
# runtime/skills/community/plugin-support.json and deps-version.json (tests hold
# the three equal). The socket is added as `file:` rather than as a bare path,
# so pnpm copies it into the profile's own store and the seed stays
# relocatable. The seed then proves itself four ways: a loadable native binding,
# a non-empty --dump-config equal to the committed baseline, a relocated copy
# that still composes, and `build-smoke.sh` booting it (the `smoke` phase).
#
# The kernel closure is pinned into the profile before the add (pnpm resolves
# the profile independently of npm's --before), and so is each community
# bundle's own peer outside that closure (DSH_COMMUNITY_PEER_PINS), which pnpm
# would otherwise install at whatever its range resolves to on the build day.
loopx() {
  node /usr/local/lib/evimed/install-loopx.mjs
  chmod -R a-w /opt/evimed/loopx
}

# --- OpenViking memory plugin (WP-OVMEM-R) ---------------------------------
# The official `@openviking/dsh-memory-plugin`, the way LoopX's plugin is built
# in: the archive deps-version.json `openviking.plugin` pins, fetched and
# checked against its sha256 here, added to the seed by `profile_seed` below,
# never installed during a turn. Unlike LoopX's it is not adapted: `profile_seed`
# checks the installed files byte for byte against the archive. Whether a
# session uses it is the socket's patch, from the launch plan's
# EVIMED_MEMORY_GATEWAY_URL; off, nothing of it is mounted.
openviking_plugin() {
  set -x
  node /usr/local/lib/evimed/install-openviking-plugin.mjs fetch
  chmod -R a-w /opt/evimed/openviking-plugin
}
# ---------------------------------------------------------------------------

profile_seed() {
  set -x
  install -d -m 0755 "${DSH_HOME_SEED}/profiles/evimed-runtime"
  cp /opt/evimed/profile-pnpm-workspace.yaml "${DSH_HOME_SEED}/profiles/evimed-runtime/pnpm-workspace.yaml"
  DSH_HOME="${DSH_HOME_SEED}" dsh plugin --profile evimed-runtime list --depth 0
  # shellcheck disable=SC2086
  node /usr/local/bin/evimed-profile-kernel-pins.mjs /usr/local/lib/node_modules/@deepseek-ai/dsh/package.json "${DSH_HOME_SEED}/profiles/evimed-runtime" /opt/evimed/profile-pnpm-workspace.yaml "${DSH_VERSION}" "${DSH_CORDIS_VERSION}" ${DSH_COMMUNITY_PEER_PINS}
  loopx_archive="$(node -p '"/opt/evimed/loopx/" + JSON.parse(require("node:fs").readFileSync("/opt/evimed/runtime-deps-version.json", "utf8")).loopx.plugin.filename')"
  openviking_archive="$(node -p '"/opt/evimed/openviking-plugin/" + JSON.parse(require("node:fs").readFileSync("/opt/evimed/runtime-deps-version.json", "utf8")).openviking.plugin.filename')"
  # The pinned LoopX plugin declares a DSH range that ends below this kernel, and the kernel skips a bundle outside its
  # range at install and at every start. The kernel's own exact-version exemption, for the one pair recorded as reviewed
  # (deps-version.json loopx.compatibility.dshVersionExemption) and only for the archive whose digest is the pin.
  node /usr/local/lib/evimed/loopx-compat.mjs --grant-exemption "${DSH_HOME_SEED}" "${loopx_archive}"
  DSH_HOME="${DSH_HOME_SEED}" dsh plugin --profile evimed-runtime add --save-prod --save-exact "@deepseek-ai/dsh-base@${DSH_VERSION}" "@deepseek-ai/dsh-web-app@${DSH_VERSION}" "${DSH_CITE_BUNDLE}" "${DSH_ANNOTATION_BUNDLE}" "${DSH_MERMAID_BUNDLE}" "${loopx_archive}" "${openviking_archive}" file:/opt/evimed/socket file:/opt/evimed/search-topics
  # Official package installation is image-build-only. Every package remains
  # disabled by the socket until a verified project generation selects it.
  node /usr/local/bin/evimed-research-bundles.mjs install
  node -e 'const fs=require("node:fs");const name="@evimed/dsh-search-topics";const source=JSON.parse(fs.readFileSync("/opt/evimed/search-topics/package.json","utf8"));const installed=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));if(installed.name!==name||installed.version!==source.version)throw Error("Search topics bundle identity mismatch")' "${DSH_HOME_SEED}/profiles/evimed-runtime/node_modules/@evimed/dsh-search-topics/package.json"
  # Reconciliation follows pnpm's package-name order; our patch must run after LoopX's and the OpenViking plugin's, whose rows it configures.
  node /usr/local/lib/evimed/loopx-compat.mjs --order-profile "${DSH_HOME_SEED}/profiles/evimed-runtime/package.json"
  node /usr/local/lib/evimed/install-openviking-plugin.mjs order "${DSH_HOME_SEED}/profiles/evimed-runtime/package.json"
  node /usr/local/bin/evimed-research-bundles.mjs order
  # Keep this independent host bundle last in both a fresh build and an offline delta.
  node -e 'const fs=require("node:fs");const file=process.argv[1],profile=JSON.parse(fs.readFileSync(file,"utf8")),name="@evimed/dsh-search-topics",bundles=profile.dsh.profile.bundles;if(bundles.filter(value=>value===name).length!==1)throw Error("Search topics bundle is not selected exactly once");profile.dsh.profile.bundles=[...bundles.filter(value=>value!==name),name];fs.writeFileSync(file,JSON.stringify(profile,null,2)+"\n")' "${DSH_HOME_SEED}/profiles/evimed-runtime/package.json"
  node /usr/local/lib/evimed/install-openviking-plugin.mjs verify "${DSH_HOME_SEED}/profiles/evimed-runtime/node_modules/@openviking/dsh-memory-plugin"
  node -e 'const fs=require("node:fs"); const pin=JSON.parse(fs.readFileSync("/opt/evimed/runtime-deps-version.json")).loopx.plugin; const pkg=JSON.parse(fs.readFileSync(process.argv[1])); if(pkg.version!==pin.version)throw Error("LoopX profile pin mismatch");' "${DSH_HOME_SEED}/profiles/evimed-runtime/node_modules/dsh-loopx-plugin/package.json"
  node /usr/local/lib/evimed/loopx-compat.mjs "${DSH_HOME_SEED}/profiles/evimed-runtime/node_modules/dsh-loopx-plugin"
  # The annotation bundle reads the product's locale id (zh-x-evimed) as an unknown language and turns English; one
  # byte-verified edit makes it choose by the primary language subtag (deps-version.json dsh.annotationCompatibility).
  node /usr/local/lib/evimed/annotation-compat.mjs "${DSH_HOME_SEED}/profiles/evimed-runtime/node_modules/@changfenhuang/dsh-annotation"
  node -e 'const fs=require("node:fs"),path=require("node:path"); const [root,want]=process.argv.slice(1),seen=new Set(); for(const entry of fs.readdirSync(root,{recursive:true})){const match=entry.match(/(?:^|\/)@deepseek-ai\/(dsh(?:-[^/]+)?)\/package\.json$/); if(!match)continue; const pkg=JSON.parse(fs.readFileSync(path.join(root,entry),"utf8")); if(pkg.name!=="@deepseek-ai/"+match[1]||pkg.version!==want)throw Error("Profile kernel package differs from the pinned CLI: "+pkg.name); seen.add(pkg.name);} if(seen.size<100)throw Error("Profile kernel inventory is incomplete"); console.log("Verified profile kernel packages:",seen.size,want);' "${DSH_HOME_SEED}/profiles/evimed-runtime/node_modules" "${DSH_VERSION}"
  # Each community bundle at exactly its recorded version, read back from what
  # pnpm installed rather than from what was asked for.
  node -e 'const fs=require("node:fs"),path=require("node:path"); const [root,...specs]=process.argv.slice(1); for(const spec of specs){const at=spec.lastIndexOf("@"); const name=spec.slice(0,at),want=spec.slice(at+1); const pkg=JSON.parse(fs.readFileSync(path.join(root,name,"package.json"),"utf8")); if(pkg.name!==name||pkg.version!==want)throw Error("Community bundle "+name+" is "+pkg.version+", not the recorded "+want); console.log("Verified community bundle",spec);}' "${DSH_HOME_SEED}/profiles/evimed-runtime/node_modules" "${DSH_CITE_BUNDLE}" "${DSH_ANNOTATION_BUNDLE}" "${DSH_MERMAID_BUNDLE}"
  pty_platform="$(node -p 'process.platform + "-" + process.arch')"
  pty_binding="$(find "${DSH_HOME_SEED}/profiles/evimed-runtime/node_modules" -path "*/node-pty/prebuilds/${pty_platform}/pty.node" -print -quit)"
  test -n "${pty_binding}"
  node -e 'require(process.argv[1])' "${pty_binding}"
  DSH_HOME="${DSH_HOME_SEED}" dsh --profile evimed-runtime --dump-config > /opt/evimed/dump-config.baseline.json 2> /opt/evimed/dump-config.stderr
  cat /opt/evimed/dump-config.stderr >&2
  test -s /opt/evimed/dump-config.baseline.json
  # A bundle patch row whose target an earlier bundle did not make is dropped
  # with this one line, and a serving kernel does not even print it: the row
  # then runs on its own defaults (the OpenViking plugin enabled for every
  # account, measured 2026-10-13). The order above is what prevents it; this is
  # what refuses an image in which it did not.
  if grep -E "patch( insert)?: entry .* not found" /opt/evimed/dump-config.stderr; then
    echo "profile_seed: a bundle patch names a row no earlier bundle makes; check the bundle order" >&2
    exit 1
  fi
  rm -f /opt/evimed/dump-config.stderr
  diff -u /opt/evimed/committed-dump-config.baseline.json /opt/evimed/dump-config.baseline.json
  relocated="$(mktemp -d)"
  cp -a "${DSH_HOME_SEED}/." "${relocated}/"
  # Office Kit uses a runtime-relative output directory. The seed must
  # preserve the expression, never a build machine's resolved home.
  DSH_HOME="${relocated}" dsh --profile evimed-runtime --dump-config > "${relocated}/relocated-dump.yml"
  diff -u /opt/evimed/dump-config.baseline.json "${relocated}/relocated-dump.yml"
  rm -rf "${relocated}"
  # The plugin manager writes this image-owned manifest with mode 0600.
  # Runtime users must be able to read it before the seed becomes read-only.
  chmod 0644 "${DSH_HOME_SEED}/profiles/evimed-runtime/package.json"
  # pnpm's file: installation hardlinks these source bytes into its profile store.
  # The catalogue deliberately exports only single-link files; detach the trusted
  # source tree after installation without weakening that runtime guard.
  skill_source=/opt/evimed/socket/presets/evimed-universal/skills
  detached_skills="$(mktemp -d /opt/evimed/socket/presets/evimed-universal/.skills-detached.XXXXXX)"
  cp -a --no-preserve=links "${skill_source}/." "${detached_skills}/"
  chmod -R a+rX,a-w "${detached_skills}"
  rm -rf "${skill_source}"
  mv "${detached_skills}" "${skill_source}"
  node /usr/local/bin/evimed-profile-seed.mjs seal "${DSH_HOME_SEED}" evimed-runtime
  chmod -R a-w "${DSH_HOME_SEED}"
}

# The boot proof: the sealed seed, relocated the way startup relocates it,
# boots with every entry applied and mounts an evimed-universal session.
smoke() {
  set -x
  chmod 0755 /usr/local/bin/evimed-build-smoke /usr/local/lib/evimed/evimed-landlock-run
  SOCKET_VERSION="${SOCKET_VERSION}" /usr/local/bin/evimed-build-smoke
}

# The launcher, and the three small files that make the model's shell commands work inside the sandbox
# the kernel puts them in (deploy/runtime-dsh/open-science-dsh-serve.sh says why each exists). They are
# plain files, so Dockerfile.delta carries an edit to any of them without a full build.
serve() {
  set -x
  chmod 0755 /usr/local/bin/open-science-dsh-serve /usr/local/bin/evimed-oom-guard /usr/local/lib/evimed/tool-bin/timeout
  chmod 0644 /usr/local/lib/evimed/evimed-tool-env.sh
}

# What only an AgentBay session needs (plan §3.1 #3, #6): its launcher and the
# session bridge in front of the kernel, and the unprivileged user the kernel
# runs as. A CodeSpace session is a VM whose root filesystem is writable, so
# what `--read-only` gives a Docker runtime is given here by ownership: every
# installed tree is root's and not writable by the runtime user, which the
# last lines check rather than assume. The user's home, the kernel's DSH_HOME
# and the workspace are created and handed over by `evimed-session start`.
session() {
  set -x
  [ "${target}" = agentbay ] || { echo "the session phase belongs to the AgentBay image" >&2; exit 64; }
  chmod 0755 /usr/local/bin/evimed-session /usr/local/bin/evimed-session-bridge.mjs
  command -v iptables >/dev/null
  command -v runuser >/dev/null && command -v setsid >/dev/null && command -v pkill >/dev/null
  if ! id -u "${EVIMED_RUNTIME_USER}" >/dev/null 2>&1; then
    useradd --system --uid "${EVIMED_RUNTIME_UID}" --user-group --home-dir /runtime/home --no-create-home \
      --shell /usr/sbin/nologin "${EVIMED_RUNTIME_USER}"
  fi
  # /run is a tmpfs in a running session, so the launcher makes /run/evimed
  # itself; /runtime is on the image's disk and stays root's.
  install -d -o root -g root -m 0755 /runtime
  for tree in /opt/evimed /usr/local/share/evimed /usr/local/lib/node_modules /usr/local/bin; do
    chown -R root:root "${tree}"
    chmod -R go-w "${tree}"
  done
  writable="$(runuser -u "${EVIMED_RUNTIME_USER}" -- find /opt/evimed /usr/local/share/evimed /usr/local/lib/node_modules /usr/local/bin -writable -print -quit 2>/dev/null || true)"
  test -z "${writable}" || { echo "the runtime user can write ${writable}" >&2; exit 1; }
}

case "${phase}" in
  system) system ;;
  renderer) renderer ;;
  toolchain) toolchain ;;
  kernel) kernel ;;
  pnpm) pnpm_tool ;;
  python) python_stack ;;
  browser) browser ;;
  verify-tools) verify_tools ;;
  python-methods) python_methods ;;
  analysis) analysis_libs ;;
  curated-smoke) curated_smoke ;;
  office-smoke) office_smoke ;;
  sider-cache) sider_cache ;;
  socket-client) socket_client ;;
  preset-skills) preset_skills ;;
  preset-row) preset_row ;;
  profile-seed) profile_seed ;;
  loopx) loopx ;;
  openviking-plugin) openviking_plugin ;;
  smoke) smoke ;;
  serve) serve ;;
  session) session ;;
  *) echo "unknown phase: ${phase}" >&2; exit 64 ;;
esac
