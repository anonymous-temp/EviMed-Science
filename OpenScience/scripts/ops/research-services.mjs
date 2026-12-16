// Read-only release probe, executed over stdin inside the web container.
// Keep targets fixed to the serving Compose network. Never forward credentials
// or follow an adapter-supplied redirect. No research calls are made here.
const services = [
  ["meta-agent:8024", "META_ANALYSIS"],
  ["mr-agent:8025", "MR_ANALYSIS"],
  ["bibliometric-agent:8025", "BIBLIOMETRIC_ANALYSIS"],
  ["peer-review-agent:8025", "PEER_REVIEW"],
  ["research-topic-agent:8025", "RESEARCH_TOPIC_SELECTION"],
  ["drug-safety-agent:8025", "DRUG_SAFETY_ANALYSIS"],
  ["drug-evidence-adapter:8026", "PHARMACY_REFERENCE_SEARCH", "TERMINOLOGY_SEARCH",
    "ADR_CASE_QUERY", "ADR_SIGNAL_ANALYSIS", "OFFLABEL_EVIDENCE_PACKET",
    "COMPREHENSIVE_DRUG_EVALUATION", "DRUG_SELECTION_EVALUATION"],
];

export async function checkResearchServices(env, request = fetch, requiredSources = "") {
  return Promise.all(services.map(async ([address, ...connections]) => {
    const origin = "http://evimed-" + address;
    const service = address.split(":")[0];
    try {
      // A serving MR process can still have no usable remote source. The
      // deployment healthcheck deliberately accepts "serving" alone.
      for (const key of connections) {
        const target = new URL(env["EVIMED_" + key + "_URL"]);
        if (target.origin !== origin || target.username || target.password) throw Error();
      }
    } catch { return { service, status: "configuration" }; }
    try {
      const response = await request(origin + "/health", { redirect: "error", signal: AbortSignal.timeout(7000) });
      if (!response.ok) return { service, status: "http" };
      const body = await response.json();
      if (body?.ready !== true || body.serving === false) return { service, status: "not-ready" };
      if (service !== "mr-agent") return { service, status: "ready" };
      // Report only the access modes. The health body may contain other
      // deployment metadata that must not go into the qualification report.
      const sources = [
        Array.isArray(body.openDataSources) && body.openDataSources.includes("gwas_catalog") && "gwas_catalog",
        body.opengwas?.ready === true && "opengwas",
      ].filter(Boolean).join("+");
      return { service, sources, status: sources && (!requiredSources || requiredSources === sources)
        ? "ready" : "source-mismatch" };
    } catch { return { service, status: "unavailable" }; }
  }));
}

if (process.argv[1] === "-" && process.argv[2] === "--check-research-services") {
  const result = await checkResearchServices(process.env, fetch, process.argv[3]);
  console.log(JSON.stringify(result));
  if (!result.length || result.some(entry => entry.status !== "ready")) process.exitCode = 1;
}
