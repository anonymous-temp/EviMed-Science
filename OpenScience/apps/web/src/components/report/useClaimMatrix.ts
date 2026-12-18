import { useCallback, useEffect, useMemo, useState } from "react";
import type { ResultVersion } from "@/lib/resultProvenance";
import type { FileRoot } from "@ai4s/shared";
import { readArtifact, readClaimVerification } from "@/lib/artifactFile";
import {
  claimMatrixPathFor,
  isClaimMatrixPath,
  parseClaimMatrixDocument,
  type ClaimCheckState,
  type ClaimMatrixDocument,
  type ClaimVerification,
} from "@/lib/claimCitations";
import type { VerifiedClaim } from "@/components/markdown-viewer/ClaimCitation";

/**
 * A clinical evidence report's matrix, read beside it, and what the control
 * plane found when it looked each quotation up in its preserved source
 * (`claim_verification`, the domain's `claimVerification`).
 *
 * Best effort on both counts: without the matrix the report still reads, and
 * a report nobody checked shows no marks rather than wrong ones.
 *
 * `verificationState` says which of four things an empty `verified` means:
 * the checks are still being read (`loading`), they were read (`ready` — a
 * claim missing from them was not checked), the read failed (`failed` — and
 * `retry` asks again), or there are none (`unavailable`: this report was never
 * checked, or it has no matrix to check).
 */
export type MatrixRead = "loading" | "read" | "absent" | "empty" | "failed";

export function useClaimMatrix(path: string, root: FileRoot | undefined, enabled = true, immutableVersion?: ResultVersion): {
  matrixPath: string | null;
  document: ClaimMatrixDocument | null;
  verification: ClaimVerification | null;
  verified: Map<string, VerifiedClaim>;
  verificationState: ClaimCheckState;
  /**
   * What reading the matrix itself came to: still going (`loading`), read (`read`), there is none (`absent` — no file, or a 404),
   * it has no claims in it (`empty`), or the read failed in a way that may pass (`failed`). `verificationState` is silent about
   * these — a report without a matrix and one whose matrix could not be read are both `unavailable` there.
   */
  matrixState: MatrixRead;
  /** Reads the matrix and its checks again; for the 「重试」 of a failed read. */
  retry: () => void;
} {
  const matrixPath = enabled ? (isClaimMatrixPath(path) ? path : claimMatrixPathFor(path)) : null;
  const [document, setDocument] = useState<ClaimMatrixDocument | null>(null);
  const [verification, setVerification] = useState<ClaimVerification | null>(null);
  const [readState, setReadState] = useState<ClaimCheckState>("loading");
  const [matrixRead, setMatrixRead] = useState<MatrixRead>("loading");
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt((value) => value + 1), []);

  useEffect(() => {
    setDocument(null);
    setVerification(null);
    setReadState("loading");
    setMatrixRead("loading");
    if (!matrixPath) {
      setReadState("unavailable");
      setMatrixRead("absent");
      return;
    }
    let cancelled = false;
    readArtifact(matrixPath, root)
      .then((file) => {
        if (cancelled) return;
        const parsed = file && file.encoding === "utf8" ? parseClaimMatrixDocument(file.data) : null;
        if (!parsed || parsed.claims.size === 0) {
          setReadState("unavailable");
          // A file that parsed and has no claims is empty; one that is missing or is not a matrix is absent.
          setMatrixRead(parsed ? "empty" : "absent");
          return;
        }
        setMatrixRead("read");
        setDocument(parsed);
        readClaimVerification(matrixPath, root)
          .then((found) => {
            if (cancelled) return;
            setVerification(found);
            setReadState(found ? "ready" : "unavailable");
          })
          // The citations still open; the matrix says the checks could not be read, and offers to read them again.
          .catch(() => { if (!cancelled) setReadState("failed"); });
      })
      // No matrix, no citations; the report itself is unaffected.
      .catch((error: unknown) => {
        if (cancelled) return;
        setReadState("unavailable");
        // A missing file is absent; any other refusal or a dropped read may pass, so it is said as unreadable, not as nothing.
        setMatrixRead((error as { status?: unknown } | null)?.status === 404 ? "absent" : "failed");
      });
    return () => { cancelled = true; };
  }, [matrixPath, root, attempt]);

  const frozenDocument = useMemo(() => {
    if (!immutableVersion?.review?.matrixText || immutableVersion.review.status !== "available") return null;
    const parsed = parseClaimMatrixDocument(immutableVersion.review.matrixText);
    const bindSource = (source: import("@/lib/claimCitations").ClaimSource) => {
      const input = immutableVersion.inputs.find((value) => value.path === source.artifactPath && value.versionId && value.digest);
      // A historical source must never fall through to current workspace bytes.
      return { ...source, artifactPath: input ? source.artifactPath : undefined,
        resultVersionId: input?.versionId, resultDigest: input?.digest };
    };
    return { ...parsed, claims: new Map([...parsed.claims].map(([id, claim]) => [id,
      { ...claim, ...bindSource(claim), supportingSources: claim.supportingSources?.map(bindSource) }])) };
  }, [immutableVersion]);
  const selectedVerification = immutableVersion ? (immutableVersion.review?.status === "available" ? immutableVersion.review.verification ?? null : null) : verification;
  const verified = useMemo(
    () => new Map((selectedVerification?.claims ?? []).map((claim) => [claim.claimId, claim] as const)),
    [selectedVerification],
  );
  const verificationState: ClaimCheckState = immutableVersion
    ? (selectedVerification ? "ready" : "unavailable")
    : readState;
  return { matrixPath, document: immutableVersion ? frozenDocument : document, verification: selectedVerification, verified, verificationState, matrixState: matrixRead, retry };
}
