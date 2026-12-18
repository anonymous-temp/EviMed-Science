import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import { HttpError } from "./security.mjs";

const ADAPTER_FILES = Object.freeze([
  "./personalSkillGenerationService.mjs",
  "./personalSkillGenerationWorker.mjs",
  "./personalSkillMount.mjs",
  "./runtimeControllerClient.mjs",
]);
const PERMISSION_PROFILE_FILES = Object.freeze([
  "./dshProfilePatch.mjs",
  "./runtimeManager.mjs",
]);

/** @type {Promise<{ adapterRevision: string, permissionProfileRevision: string }> | null} */
let cachedStaticRevisions = null;

/** @param {readonly string[]} names */
async function closureDigest(names) {
  const hash = createHash("sha256");
  for (const name of names) {
    const bytes = await fs.readFile(new URL(name, import.meta.url));
    hash.update(name).update("\0").update(String(bytes.length)).update("\0").update(bytes);
  }
  return `sha256:${hash.digest("hex")}`;
}

/** Deployment-owned module bytes are immutable for the life of this process. */
function staticRevisions() {
  if (!cachedStaticRevisions) {
    cachedStaticRevisions = Promise.all([
      closureDigest(ADAPTER_FILES),
      closureDigest(PERMISSION_PROFILE_FILES),
    ]).then(([adapterRevision, permissionProfileRevision]) => ({
      adapterRevision,
      permissionProfileRevision,
    })).catch((error) => {
      cachedStaticRevisions = null;
      throw error;
    });
  }
  return cachedStaticRevisions;
}

/** Deployment-owned bytes identify the adapter and permission policy. Caller
 * metadata can never supply these identities or imply a qualification proof.
 * @param {any} runtime */
export async function personalSkillRuntimeIdentity(runtime) {
  const [image, revisions] = await Promise.all([
    runtime.generationImageIdentity ? runtime.generationImageIdentity() : runtime.inspectRuntimeImage(),
    staticRevisions(),
  ]);
  if (!/^sha256:[a-f0-9]{64}$/.test(image?.imageId ?? "")) {
    throw new HttpError(503, "runtime_image_unavailable", "The personal skill runtime image is unavailable.");
  }
  return {
    baseRuntimeImageDigest: image.imageId,
    ...revisions,
  };
}
