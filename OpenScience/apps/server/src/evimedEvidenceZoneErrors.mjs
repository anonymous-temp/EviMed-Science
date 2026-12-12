import { HttpError } from "./security.mjs";

/** A recognized legacy refusal, not a successful mutation; the caller must re-read the zone before resolving it. */
export class EvimedAlreadyFollowedError extends HttpError {
  constructor() { super(409, "evimed_evidence_zone_follow_conflict", "The evidence zone follow state needs to be refreshed."); }
}

/** Only this fixed operation's documented business response is eligible for an authoritative state check.
 * @param {string} path @param {Record<string, any>} answer */
export function evidenceZoneAlreadyFollowed(path, answer) {
  return path === "news-api/evidenceWindowController/topic/following"
    && String(answer.code) === "402"
    && [answer.msg, answer.message].some(value => typeof value === "string" && value.slice(0, 512).includes("请勿重复操作"));
}
