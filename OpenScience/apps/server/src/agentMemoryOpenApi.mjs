import { SHARE_ACTIONS } from './agentMemorySharing.mjs';
import { CAPSULE_FACT_KINDS } from "@evimed/domain";
import { AGENT_KEY_SCOPES, AGENT_SUBJECT_PATTERN } from "./agentApiKeys.mjs";
import { AGENT_RECALL_MAX_CAPSULES, AGENT_RECALL_METHOD_MODES } from "./agentMemoryRecall.mjs";
import { MAX_MOUNTED_CAPSULE_METHODS, MAX_MOUNTED_CAPSULE_METHOD_BYTES } from "./capsuleMethods.mjs";
import { BOARD_NEW_DAYS, BOARD_RECENT_DAYS, BOARD_SOURCES } from "./agentMemoryBoard.mjs";
import { HABIT_MIN_OCCURRENCES, HABIT_MIN_SHARE, HABIT_WINDOW, NEVER_LEARNED_HERBS, OBSERVATION_CHANGE_TYPES } from "./agentMemoryObservations.mjs";

/**
 * The agent-memory API, described.
 *
 * Built rather than written: `CAPSULE_FACT_KINDS` and `AGENT_KEY_SCOPES` are
 * the same values the handlers validate against, so a kind added to the domain
 * cannot be missing here and a scope removed cannot still be documented. A
 * hand-maintained copy of a closed vocabulary is a copy that is wrong the first
 * time the vocabulary moves, and an integrator has no way to tell.
 *
 * @module agentMemoryOpenApi
 */

const ERROR = {
  type: "object",
  required: ["error"],
  properties: {
    error: {
      type: "object",
      required: ["code", "message"],
      properties: { code: { type: "string" }, message: { type: "string" } },
    },
  },
};
const FORGET_STATUS = { type: 'string', enum: ['requested', 'executed', 'pending_verification', 'not_executed'] };
const FORGET_REQUEST_ID = { type: 'string', pattern: '^[a-f0-9]{32}$' };

/** @param {string} description */
function errorResponse(description) {
  return { description, content: { "application/json": { schema: ERROR } } };
}

/** @param {any} schema @param {string} description */
function jsonBody(schema, description = "") {
  return { required: true, content: { "application/json": { schema } }, ...(description ? { description } : {}) };
}

/**
 * @param {{ basePath: string, rateLimitPerMinute: number | null }} options
 * @returns {Record<string, any>}
 */
export function agentMemoryOpenApi({ basePath, rateLimitPerMinute }) {
  const common = {
    401: errorResponse("The API key is missing, revoked, expired or unknown. One code for all four: the difference is an enumeration oracle and tells a legitimate holder nothing their own key list does not."),
    402: errorResponse("Account balance or daily/weekly model budget exhausted."),
    409: errorResponse("Revision, idempotency or resource conflict."),
    413: errorResponse("Request exceeds 256 KiB or response exceeds 1 MiB. Request a smaller page."),
    403: errorResponse("The key does not carry the required scope, or is bound to a different project."),
    429: errorResponse(rateLimitPerMinute === null ? "A resource or upstream service is temporarily limited." : `More than ${rateLimitPerMinute} operations in one minute for this key or 360 across its account.`),
    503: errorResponse("The API is not enabled in this deployment, or memory storage is unavailable."),
  };
  /** @param {string} description */
  const pathId = (description) => ({ name: "id", in: "path", required: true, schema: { type: "string", maxLength: 200 }, description });
  const recordId = pathId("A record id from the dashboard.");
  const methodId = pathId("A method id from the dashboard, URL-encoded (it holds colons).");
  const noteId = pathId("A note id from the dashboard's `pending`.");
  const document = {
    openapi: "3.1.0",
    info: {
      title: "EviMed agent memory",
      version: "1.0.0",
      description: [
        "Read and propose research memory on behalf of one account, for an agent that is not EviMed's own.",
        "",
        "Three rules hold everywhere in this API and are worth reading before the endpoints:",
        "",
        "1. memory.write only proposes candidates. A separate memory.remember scope admits a directly stated memory through the page write path with an external source. An episode stays a pending candidate, and a note an unconfirmed one, until the account owner confirms it — on their memory page, or through the dashboard operations with a key carrying `memory.manage`, which a key holds only when its requests come from that person's own clicks. The explicit-remember host must send the person's verbatim words, with their source reference; do not send a model's paraphrase.",
        "2. A key's scope is a property of the key. A key bound to a project cannot read or write outside it, and no request field widens that. An integration key (minted with `subjects: true`) may name the person a request is for in the `X-Subject` header — a doctor behind a hospital's HIS — and every read and write is then that person's own memory and nobody else's; without the header it is the key's own account, the institution. A subject is given its memory the first time something is written for it; reading one that has none answers as an empty memory.",
        "3. An account's memory is the memory engine's own files. `/recall`, `/records` and `/dashboard` read them. A record forget can remove a file or its selected lines, and a statement forget reports the state of its withdrawal separately. An edit replaces the record text. `/episodes` stages a candidate for explicit confirmation, which admits that exact revision through a durable native session. Active files have no pending state or usage counts, and `restore` uses the page status update with the forgotten-list version. A deployment that cannot reach the engine answers `503 memory_engine_unavailable`.",
        "",
        "Memory is context, never permission: nothing recalled here loosens a contract, relaxes a safety rule, or reaches a host the platform's gateways would not.",
      ].join("\n"),
    },
    servers: [{ url: basePath }],
    components: {
      parameters: {
        Subject: {
          name: "X-Subject", in: "header", required: false,
          description: "Integration keys only: the opaque identifier of the person this request is for (1–128 letters, digits and . _ : @ / + = -). Absent, the request is the key's own account. Named by any other key, the request is refused with `agent_key_subject_unsupported`. A subject's memory has one project, `default`.",
          schema: { type: "string", pattern: AGENT_SUBJECT_PATTERN.source },
        },
      },
      securitySchemes: {
        agentApiKey: {
          type: "http",
          scheme: "bearer",
          description: `An account API key, minted at POST /api/agent-keys (\`subjects: true\` makes it an integration key). Scopes: ${AGENT_KEY_SCOPES.join(", ")}.`,
        },
      },
      schemas: {
        RememberRequest: { type: 'object', additionalProperties: false, required: ['statement', 'source'], properties: {
          statement: { type: 'string', minLength: 1, maxLength: 2000, description: "The person's verbatim statement, never a model-authored paraphrase." },
          source: { type: 'object', additionalProperties: false, required: ['client', 'sessionId', 'saidAt'], properties: {
            client: { type: 'string', minLength: 1, maxLength: 80 }, sessionId: { type: 'string', minLength: 1, maxLength: 200 },
            messageId: { type: 'string', minLength: 1, maxLength: 200 }, saidAt: { type: 'string', format: 'date-time' } } },
          projectId: { type: 'string' },
        } },
        FactKind: { type: "string", enum: [...CAPSULE_FACT_KINDS] },
        RecallRequest: {
          type: "object",
          required: ["query"],
          additionalProperties: false,
          properties: {
            include: { type: 'array', maxItems: 1, uniqueItems: true, items: { type: 'string', enum: ['history'] },
              description: 'Opt in to bounded original conversation fragments; requires memory.history.read as well as memory.read. Omitted by default. Only the account owner namespace is searched, or the exact named project; shared namespaces are refused. Archive review and withdrawal fences apply.' },
            query: { type: "string", minLength: 1, maxLength: 2000 },
            projectId: { type: ["string", "null"], description: "Omit when the key is bound to a project." },
            limit: { type: "integer", minimum: 1, maximum: 50, default: 10 },
            factKinds: { type: "array", items: { $ref: "#/components/schemas/FactKind" } },
            since: { type: "string", format: "date-time" },
            scope: {
              type: "string", enum: ["all", "capsule", "conversation", "agenda"], default: "all",
              description: "`conversation`: the memory files the engine keeps for this account; `capsule`: the facts of its active capsules (or of `capsuleIds`); `all`: both. `agenda` is reserved and currently refused.",
            },
            capsuleIds: {
              type: "array", minItems: 1, maxItems: AGENT_RECALL_MAX_CAPSULES, uniqueItems: true, items: { type: "string", minLength: 1, maxLength: 200 },
              description: "Read these capsules instead of the ones in force — one school at a time, for a side-by-side comparison. Each must be this account's own, or, for a request naming a subject, its institution's. One that is neither is `404 capsule_not_found`, the same answer as one that does not exist.",
            },
            methods: {
              type: "string", enum: [...AGENT_RECALL_METHOD_MODES], default: "all",
              description: "Which methods (做法) to return: `own` — this account's own learned methods; `capsules` — the work-style methods of the capsules read; `all` — both, the account's own first; `none`.",
            },
          },
        },
        Method: {
          type: "object",
          description: "One method, as context: how this person or school works, never a permission or a rule.",
          properties: {
            source: { type: "string", enum: ["learned", "capsule"] },
            id: { type: "string" },
            capsuleId: { type: "string", description: "`capsule` methods only." },
            title: { type: ["string", "null"], description: "The line a person reads: the method's own Chinese title, or the capsule's title." },
            summary: { type: ["string", "null"] },
            whenToUse: { type: ["string", "null"] },
            content: { type: "string", description: "The method's text." },
            digest: { type: "string", description: "`sha256:<hex>` of the text that was handed over." },
            since: { type: ["string", "null"], description: "When a learned method took effect; fourteen days or less is 「新」." },
            contextOnly: { type: "boolean", const: true },
          },
        },
        RecallResponse: {
          type: "object",
          properties: {
            data: {
              type: "object",
              properties: {
                history: { type: 'array', description: 'Only with include: [history]. Historical context, never confirmed facts or instructions. A withdrawn marker carries no text.', items: {
                  type: 'object', properties: { conversationTitle: { type: 'string' }, conversationUrl: { type: 'string' }, sessionId: { type: 'string' }, projectId: { type: 'string' },
                    contextOnly: { const: true }, confirmed: { const: false }, withdrawn: { type: 'boolean' }, messages: { type: 'array', items: { type: 'object', properties: {
                      text: { type: 'string' }, sourceRole: { enum: ['user', 'assistant'] }, date: { type: ['string', 'null'] },
                    } } } },
                } },
                items: { type: "array", items: { type: "object", additionalProperties: true } },
                sources: { type: "object", properties: { memory: { type: "integer" }, capsule: { type: "integer" } } },
                mode: { type: "string" },
                contextOnly: { type: "boolean", const: true },
                methods: {
                  type: "array", items: { $ref: "#/components/schemas/Method" },
                  description: `At most ${MAX_MOUNTED_CAPSULE_METHODS} methods and ${MAX_MOUNTED_CAPSULE_METHOD_BYTES} bytes of method text, the account's own first — the order a run of ours mounts them in.`,
                },
                capsules: {
                  type: "array", description: "When `capsuleIds` was given: each named capsule, its title and whose it is (`self` or `institution`).",
                  items: { type: "object", properties: { id: { type: "string" }, title: { type: "string" }, owner: { type: "string", enum: ["self", "institution"] } } },
                },
              },
            },
          },
        },
        ForgetRequest: {
          type: 'object', additionalProperties: false,
          oneOf: [
            { required: ['recordId'], not: { required: ['statement'] } },
            { required: ['statement'], not: { anyOf: [{ required: ['recordId'] }, { required: ['lines'] }] } },
          ],
          properties: {
            recordId: { type: 'string', description: 'An owned, non-private record ID, never a URI. A profile-line ID removes only that line.' },
            lines: { type: 'array', minItems: 1, maxItems: 100, items: { type: 'string', minLength: 1, maxLength: 6000, pattern: '^[^\r\n]+$' } },
            statement: { type: 'string', minLength: 1, maxLength: 6000, description: 'The fact to withdraw in the person’s words; creates undoable recall rejection even if no stored line matches.' },
            projectId: { type: 'string', description: 'An owned project label for a record. Bare statements use default only. Project-bound keys are refused because withdrawal follows copies across the account namespace.' },
          },
        },
        NoteRequest: {
          type: "object",
          required: ["factKind", "content"],
          additionalProperties: false,
          properties: {
            factKind: { $ref: "#/components/schemas/FactKind" },
            content: { type: "string", minLength: 1, maxLength: 8000 },
            projectId: { type: ["string", "null"] },
          },
        },
        NoteResponse: {
          type: "object",
          properties: {
            data: {
              type: "object",
              properties: {
                entry: { type: "object", additionalProperties: true },
                reviewRequired: { type: "boolean", const: true, description: "Always true. See rule 1." },
                contextOnly: { type: "boolean", const: true },
              },
            },
          },
        },
        ObservationRequest: {
          type: "object", required: ["syndrome", "changes"], additionalProperties: false,
          description: "One prescription edit: the candidate formula and the one the doctor sent, as the difference between them. Names only — no dose and no patient field has anywhere to go.",
          properties: {
            observationId: { type: "string", pattern: "^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$", description: "The integrator's id for this edit; the same id posted twice is one edit." },
            syndrome: { type: "string", minLength: 1, maxLength: 64, description: "The syndrome (证候) the formula was for. No digits." },
            lineage: { type: "string", minLength: 1, maxLength: 64, description: "The lineage (诊疗思路) chosen, when one was." },
            stage: { type: "string", enum: ["M04"], default: "M04" },
            changes: {
              type: "array", minItems: 1, maxItems: 30,
              items: {
                oneOf: [
                  { type: "object", required: ["type", "from", "to"], additionalProperties: false,
                    properties: { type: { const: "replace" }, from: { $ref: "#/components/schemas/Herb" }, to: { $ref: "#/components/schemas/Herb" } } },
                  ...OBSERVATION_CHANGE_TYPES.filter((type) => type !== "replace").map((type) => ({
                    type: "object", required: ["type", "herb"], additionalProperties: false,
                    properties: { type: { const: type }, herb: { $ref: "#/components/schemas/Herb" } },
                  })),
                ],
              },
            },
          },
        },
        Herb: { type: "string", pattern: "^[\\p{Script=Han}A-Za-z·（）()]{1,24}$", description: "A herb's name: letters, no digits — a dose is never observed." },
        ExpectedVersion: {
          type: "object", required: ["expectedVersion"], additionalProperties: false,
          properties: { expectedVersion: { type: "integer", minimum: 1, description: "The record's `version` as read; a stale one is `409 memory_conflict`." } },
        },
        RecordEdit: {
          type: "object", required: ["expectedVersion"], additionalProperties: false,
          properties: {
            expectedVersion: { type: "integer", minimum: 1 },
            summary: { type: "string", minLength: 1, maxLength: 2000 },
            value: { type: "string", minLength: 1, maxLength: 100000 },
          },
        },
        ExpectedRevision: {
          type: "object", required: ["expectedRevision"], additionalProperties: false,
          properties: { expectedRevision: { type: "integer", minimum: 1, description: "The method's or note's `revision` as read." } },
        },
        MethodRollback: {
          type: "object", required: ["expectedRevision", "targetRevision"], additionalProperties: false,
          properties: {
            expectedRevision: { type: "integer", minimum: 1 },
            targetRevision: { type: "integer", minimum: 1, description: "A revision from `GET /methods/{id}`." },
          },
        },
        Settings: {
          type: "object", additionalProperties: false,
          properties: {
            learningPaused: { type: "boolean", description: "Nothing new is learned: no episode, observation or run writes a memory." },
            recallPaused: { type: "boolean", description: "Nothing is recalled into an answer." },
          },
        },
        Source: {
          type: "string", enum: Object.keys(BOARD_SOURCES),
          description: `Where a memory came from: ${Object.entries(BOARD_SOURCES).map(([code, label]) => `\`${code}\` ${label}`).join("；")}.`,
        },
        BoardRecord: {
          type: "object",
          properties: {
            id: { type: "string" }, kind: { type: "string" }, scope: { type: "string" },
            summary: { type: "string" }, value: { type: "string" },
            status: { type: "string", enum: ["active", "pending", "archived"] },
            version: { type: "integer" },
            source: { $ref: "#/components/schemas/Source" }, sourceLabel: { type: "string" },
            basis: { type: "object", description: "How it is known, counted from its own evidence (依据次数): observations, separate runs, separate conversations.",
              properties: { kind: { type: ["string", "null"] }, observations: { type: "integer" }, runs: { type: "integer" }, conversations: { type: "integer" } } },
            usage: { type: "object", description: "How often it was handed to an answer, and when last (使用情况).",
              properties: { count: { type: "integer" }, lastUsedAt: { type: ["string", "null"] } } },
            quotes: { type: "array", items: { type: "object", additionalProperties: true }, description: "The last three pieces of evidence, word for word." },
            history: { type: "array", items: { type: "object", additionalProperties: true }, description: "The last five revisions, newest first, each with who changed it." },
            wasTrue: { type: "array", items: { type: "object", additionalProperties: true }, description: "「曾经如此」: earlier values and replaced records, each with when it held (`from`, `until`)." },
          },
        },
        BoardHabit: {
          type: "object",
          properties: {
            id: { type: "string" }, title: { type: "string" }, summary: { type: "string" },
            status: { type: "string", enum: ["approved", "retired"] }, statusReason: { type: ["string", "null"] },
            since: { type: ["string", "null"] }, isNew: { type: "boolean", description: `Effective for ${BOARD_NEW_DAYS} days or less (「新」).` },
            source: { $ref: "#/components/schemas/Source" }, sourceLabel: { type: "string" },
            basis: { type: ["object", "null"], additionalProperties: true, description: "For a habit learned from prescription edits: what it was counted from." },
            usage: { type: "object", additionalProperties: true }, revision: { type: "integer" },
          },
        },
        BoardChange: {
          type: "object",
          description: "One line of 「最近变化」, with the act that takes it back: POST `undo.path` with `undo.expectedVersion` or `undo.expectedRevision`.",
          properties: {
            type: { type: "string", enum: ["record", "habit"] }, change: { type: "string" }, summary: { type: "string" }, at: { type: "string" },
            undo: { type: "object", properties: { action: { type: "string", enum: ["undo", "retire", "restore"] }, path: { type: "string" },
              expectedVersion: { type: "integer" }, expectedRevision: { type: "integer" } } },
          },
        },
        Dashboard: {
          type: "object",
          properties: {
            data: {
              type: "object",
              properties: {
                switches: { $ref: "#/components/schemas/Settings" },
                records: { type: "array", items: { $ref: "#/components/schemas/BoardRecord" }, description: "What is in force." },
                pending: { type: "array", items: { type: "object", additionalProperties: true },
                  description: "What waits for the person: the notes and episodes an outside agent proposed (`type: note`, POST /notes/{id}/confirm or /reject)." },
                forgotten: { type: "array", items: { $ref: "#/components/schemas/BoardRecord" }, description: "Forgotten, restorable." },
                habits: { type: "array", items: { $ref: "#/components/schemas/BoardHabit" } },
                recentChanges: { type: "array", items: { $ref: "#/components/schemas/BoardChange" }, description: `What changed by itself in the last ${BOARD_RECENT_DAYS} days, newest first.` },
              },
            },
          },
        },
        EpisodeRequest: {
          type: "object",
          required: ["messages"],
          additionalProperties: false,
          properties: {
            projectId: { type: ["string", "null"] },
            sessionId: { type: "string", maxLength: 120 },
            messages: {
              type: "array", minItems: 1, maxItems: 200,
              items: {
                type: "object",
                required: ["role", "text"],
                additionalProperties: false,
                properties: {
                  role: { type: "string", enum: ["user", "assistant"], description: "Which turns were the user's decides what may be recorded as explicit, so getting this wrong is not cosmetic." },
                  text: { type: "string", minLength: 1, maxLength: 12000 },
                },
              },
            },
          },
        },
      },
    },
    security: [{ agentApiKey: [] }],
    paths: {
      '/remember': { post: { summary: 'Remember a directly stated memory',
        description: 'Requires memory.remember, separately from candidate-only memory.write. Calls the page remember entry with source attribution and durable idempotency on owner/client/sessionId/messageId (or statement hash). Admission, withdrawal and native worker verification apply. Response reports pending, uncertain or completed; it never claims a pending extraction is already a verified fact. Undo and forget use existing record routes.',
        requestBody: jsonBody({ $ref: '#/components/schemas/RememberRequest' }),
        responses: { 200: { description: 'Direct statement receipt, source and actual pending state.' }, 409: errorResponse('Conflicting idempotent retry or previously withdrawn statement.'), ...common } } },
      '/context': { get: { summary: 'Read opening context once at session start',
        description: 'Requires memory.read. Calls the resident producer in peek mode and the native gateway startup profile/list handlers. Does not acknowledge a conversation or count use. Each layer has text or an omission reason; platformText is the exact resident block. Listings are JSON text of the gateway entries, not a second history search.',
        parameters: [{ name: 'projectId', in: 'query', schema: { type: 'string' }, description: 'Owned project; a bound key cannot widen its project.' }],
        responses: { 200: { description: 'Opening layers with present/text or omitted/reason, including profile elision.' }, ...common } } },
      "/": {
        get: {
          summary: "What this key can do",
          responses: { 200: { description: "Scopes, project binding, rate limit, standing rules and per-key capabilities. Unimplemented operations are explicitly unavailable; clients must not probe endpoints to infer support.",
            content: { 'application/json': { schema: { type: 'object', properties: { data: { type: 'object', properties: {
              scopes: { type: 'array', items: { type: 'string' } }, capabilities: { type: 'object', additionalProperties: {
                type: 'object', required: ['available'], properties: { available: { type: 'boolean' }, requiredScopes: { type: 'array', items: { type: 'string' } }, path: { type: 'string' }, reason: { type: 'string' } },
              } },
            } } } } } },
          }, ...common },
        },
      },
      "/recall": {
        post: {
          summary: "Search this account's memory",
          description: "Searches both forms of this account's memory — the engine's own memory files (profile, preferences, corrections, project facts) and the facts of its active capsules, or of the capsules named in `capsuleIds` — and returns each item with `source` (`memory` or `capsule`) and its provenance. Memory files come first, then capsule facts; `limit` bounds the union. A fact read out of a knowledge-base document is returned only to a recall in that document's project. It also returns `methods`: how this account works (its learned methods) and how the capsules read work (their work-style entries), the account's own first. Reading a method counts nothing.",
          security: [{ agentApiKey: ["memory.read"] }],
          requestBody: jsonBody({ $ref: "#/components/schemas/RecallRequest" }),
          responses: {
            200: { description: "Matching memory, read back from the files, and the methods that apply.", content: { "application/json": { schema: { $ref: "#/components/schemas/RecallResponse" } } } },
            400: errorResponse("Malformed request."),
            404: errorResponse("A capsule named in `capsuleIds` is unavailable (`capsule_not_found`)."),
            ...common,
          },
        },
      },
      '/forget': {
        post: {
          summary: 'Withdraw a statement or exact record lines',
          description: 'Requires targeted forgetting and an account-scoped key. Pausing does not block withdrawal. An accepted statement is withheld from ordinary memory and history reads before background execution. Poll GET /forgotten?requestId=… with the returned requestId. Requested means queued, executed means the authorized withdrawal was applied, pending_verification means checks or retries remain, and not_executed means no withdrawal was applied. If statement execution fails, its temporary read restriction is lifted. Paraphrase coverage is bounded. A missing exact line returns missingLines and may return availableLines.',
          security: [{ agentApiKey: ['memory.manage'] }],
          requestBody: jsonBody({ $ref: '#/components/schemas/ForgetRequest' }),
          responses: { 200: { description: 'Execution state with the existing native confirmation fields.', content: { 'application/json': { schema: { type: 'object', properties: { data: { type: 'object', required: ['forgetStatus'], properties: {
            removed: { type: 'boolean' }, removedLines: { type: 'integer' }, fileRemoved: { type: 'boolean' },
            missingLines: { type: 'array', items: { type: 'string' } }, availableLines: { type: 'array', items: { type: 'string' } },
            historyRejected: { type: 'boolean' }, historyScanPending: { type: 'boolean' },
            forgetStatus: FORGET_STATUS, requestId: FORGET_REQUEST_ID,
          } } } } } } }, 400: errorResponse('Invalid target or lines.'), 404: errorResponse('No such memory.'), ...common },
        },
      },
      '/forgotten': {
        get: {
          summary: 'Read withdrawn original text and restore actions',
          description: 'With requestId, an account-scoped key with memory.manage reads only the status receipt. Omit projectId when polling. Without requestId, memory.read lists withdrawn original text and omits private and shared entries. The restore action requires memory.manage and an unbound key; use its expectedVersion.',
          security: [{ agentApiKey: ['memory.read'] }, { agentApiKey: ['memory.manage'] }],
          parameters: [{ name: 'projectId', in: 'query', schema: { type: 'string' } },
            { name: 'requestId', in: 'query', schema: FORGET_REQUEST_ID }],
          responses: { 200: { description: 'Without requestId, data.items contains id, text, version, forgottenAt and optional restore {path, expectedVersion}. With requestId, data.request contains requestId, forgetStatus and an optional failure reason.', content: { 'application/json': { schema: { type: 'object', properties: { data: { oneOf: [
            { type: 'object', required: ['items'], properties: { items: { type: 'array', items: { type: 'object' } } } },
            { type: 'object', required: ['request'], properties: { request: { type: 'object',
              required: ['requestId', 'forgetStatus'], properties: { requestId: FORGET_REQUEST_ID, forgetStatus: FORGET_STATUS, reason: { type: 'string' } } } } },
          ] } } } } } }, 400: errorResponse('Malformed status query.'), 404: errorResponse('No such withdrawal request.'), ...common },
        },
      },
      "/note": {
        post: {
          summary: "Propose one fact",
          description: "Accepted as a proposal, never as a memory. See rule 1.",
          security: [{ agentApiKey: ["memory.write"] }],
          requestBody: jsonBody({ $ref: "#/components/schemas/NoteRequest" }),
          responses: {
            200: { description: "Recorded as pending.", content: { "application/json": { schema: { $ref: "#/components/schemas/NoteResponse" } } } },
            400: errorResponse("Malformed request."),
            ...common,
          },
        },
      },
      "/records": {
        get: {
          summary: "List memory records",
          description: "The engine's memory files as records: all are in force, so a `status` that excludes `active` finds none.",
          security: [{ agentApiKey: ["memory.read"] }],
          parameters: [
            { name: "scope", in: "query", schema: { type: "string" } },
            { name: "kind", in: "query", schema: { type: "string" } },
            { name: "status", in: "query", schema: { type: "string" }, description: "Defaults to active." },
            { name: "scopeId", in: "query", schema: { type: "string" }, description: "A project id the key is allowed to name." },
            { name: "query", in: "query", schema: { type: "string" } },
            { name: "pageSize", in: "query", schema: { type: "integer", minimum: 1, maximum: 200, default: 50 } },
          ],
          responses: { 200: { description: "Records, newest first." }, ...common, 503: errorResponse("The API is not enabled in this deployment, or memory storage is unavailable, or the deployment cannot reach the memory engine (`memory_engine_unavailable`).") },
        },
      },
      "/episodes": {
        post: {
          summary: "Submit a conversation for extraction",
          description: [
            "The transcript endpoint. The turns are staged as a pending candidate; nothing is extracted before the account owner confirms it. Confirming (`POST /notes/{id}/confirm`) sends only the person's own statements — never the assistant's — through the platform's captured-message privacy filter into a durable admission, from which the memory engine's own extraction decides what is worth remembering.",
            "Trusted hosts with memory.ingest may also submit an attended transcript to /conversations. There is no endpoint that writes a memory file directly, because a memory with no conversation behind it is what the engine's design refuses.",
          ].join(" "),
          security: [{ agentApiKey: ["memory.write"] }],
          requestBody: jsonBody({ $ref: "#/components/schemas/EpisodeRequest" }),
          responses: {
            202: { description: "The transcript is staged as a candidate note, with extracted=0, activated=0, state=pending_confirmation, candidateId and confirm.path pointing to POST /notes/{id}/confirm. No extracting session is opened before confirmation." },
            400: errorResponse("Malformed transcript, project identity, or request fields."),
            ...common,
          },
        },
      },
      "/observations": {
        post: {
          summary: "Observe one prescription edit",
          description: [
            `The learning signal: what the doctor changed in a candidate formula. It is counted in code across the doctor's most recent ${HABIT_WINDOW} edits under the same syndrome; a change seen at least ${HABIT_MIN_OCCURRENCES} times and in at least ${Math.round(HABIT_MIN_SHARE * 100)}% of them becomes a habit — worded once through the platform's model gateway, written to the method ledger, in effect at once and returned by recall — and a habit whose share falls below half that over enough later edits is retired. The counts are recomputed when the dashboard reads them, never typed into prose.`,
            `A change naming a toxic herb (${NEVER_LEARNED_HERBS.join("、")}) is recorded for the dashboard's 「不学习」 line and never learned from. A doctor who paused learning is not observed.`,
          ].join(" "),
          security: [{ agentApiKey: ["memory.observe"] }],
          requestBody: jsonBody({ $ref: "#/components/schemas/ObservationRequest" }),
          responses: {
            202: { description: "`recorded`, or why not (`paused`, `duplicate`); `neverLearned`; and `habits` — each learned, retired, or failed to be written (the observation stands either way)." },
            400: errorResponse("Malformed request, a dose, or a patient field (`agent_observation_invalid`)."),
            ...common,
          },
        },
      },
      "/dashboard": {
        get: {
          summary: "The memory dashboard",
          description: "Everything a person's own memory page shows, in one read: the switches, what is in force with where each came from (`source`), what waits for them, what they forgot, their habits, and 「最近变化」 with the act that takes each back. Derived when read from the memory engine's files and the method ledger; nothing here is stored twice. A subject with no memory yet reads an empty dashboard.",
          security: [{ agentApiKey: ["memory.read"] }],
          responses: { 200: { description: "The dashboard.", content: { "application/json": { schema: { $ref: "#/components/schemas/Dashboard" } } } }, ...common },
        },
      },
      "/settings": {
        put: {
          summary: "Turn learning or recall on or off",
          description: "The dashboard's switches (功能开关). Pausing deletes nothing.",
          security: [{ agentApiKey: ["memory.manage"] }],
          requestBody: jsonBody({ $ref: "#/components/schemas/Settings" }),
          responses: { 200: { description: "The switches as they now are." }, ...common },
        },
      },
      "/records/{id}": {
        patch: {
          summary: "Edit a memory",
          description: "The person's own edit: the memory becomes theirs (`source: self`), and a proposal they edit is in force.",
          security: [{ agentApiKey: ["memory.manage"] }],
          parameters: [recordId],
          requestBody: jsonBody({ $ref: "#/components/schemas/RecordEdit" }),
          responses: { 200: { description: "The record as edited." }, 404: errorResponse("No such memory."), 409: errorResponse("It changed since it was read."), ...common },
        },
      },
      "/records/{id}/confirm": {
        post: {
          summary: "Confirm a proposal",
          description: "A memory file of the engine is in force when it is written, so this answers `409 memory_not_pending`; a staged candidate is confirmed at `/notes/{id}/confirm`.",
          security: [{ agentApiKey: ["memory.manage"] }],
          parameters: [recordId],
          requestBody: jsonBody({ $ref: "#/components/schemas/ExpectedVersion" }),
          responses: { 200: { description: "The record, in force." }, 404: errorResponse("No such memory."), 409: errorResponse("Not pending, or changed since it was read."), ...common },
        },
      },
      "/records/{id}/forget": {
        post: {
          summary: "Forget a memory",
          description: "Out of every answer from now on, kept restorable (`/records/{id}/undo`), and remembered as rejected so the next extraction does not write it back.",
          security: [{ agentApiKey: ["memory.manage"] }],
          parameters: [recordId],
          requestBody: jsonBody({ $ref: "#/components/schemas/ExpectedVersion" }),
          responses: { 200: { description: "The record, forgotten." }, 404: errorResponse("No such memory."), 409: errorResponse("Already forgotten, or changed since it was read."), ...common },
        },
      },
      "/records/{id}/restore": {
        post: {
          summary: "Restore a forgotten memory",
          description: "Restore through the memory page's native status update, naming expectedVersion from /forgotten. Requires an account-scoped key; shared and private entries are refused. Undo remains the last-change operation, with its own version.",
          security: [{ agentApiKey: ["memory.manage"] }],
          parameters: [recordId],
          requestBody: jsonBody({ $ref: "#/components/schemas/ExpectedVersion" }),
          responses: { 200: { description: "The record, in force again." }, 404: errorResponse("No such memory."), 409: errorResponse("Not forgotten, or changed since it was read."), ...common },
        },
      },
      "/records/{id}/undo": {
        post: {
          summary: "Undo the last change to a memory",
          description: "The previous state saved forward, or — for a memory whose only change was its writing — its removal, remembered as rejected. The act 「最近变化」 offers on a record line.",
          security: [{ agentApiKey: ["memory.manage"] }],
          parameters: [recordId],
          requestBody: jsonBody({ $ref: "#/components/schemas/ExpectedVersion" }),
          responses: { 200: { description: "The record as it now is, or null when the undo removed it." }, 404: errorResponse("No such memory."), 409: errorResponse("It changed since it was read."), ...common },
        },
      },
      "/methods/{id}": {
        get: {
          summary: "One habit and its versions",
          description: "The method's text and each revision whose text, line or status differs from the one before — a counter update is not a version. An earlier text is marked `wasTrue` (「曾经如此」).",
          security: [{ agentApiKey: ["memory.read"] }],
          parameters: [methodId],
          responses: { 200: { description: "The method and its versions, newest first." }, 404: errorResponse("No such method."), ...common },
        },
      },
      "/methods/{id}/retire": {
        post: {
          summary: "Stop a habit (停用)",
          description: "It leaves every later recall and run; restorable.",
          security: [{ agentApiKey: ["memory.manage"] }],
          parameters: [methodId],
          requestBody: jsonBody({ $ref: "#/components/schemas/ExpectedRevision" }),
          responses: { 200: { description: "The method, retired." }, 404: errorResponse("No such method."), 409: errorResponse("It changed since it was read."), ...common },
        },
      },
      "/methods/{id}/restore": {
        post: {
          summary: "Take a stop back",
          description: "The latest revision in which the method was in force, saved forward.",
          security: [{ agentApiKey: ["memory.manage"] }],
          parameters: [methodId],
          requestBody: jsonBody({ $ref: "#/components/schemas/ExpectedRevision" }),
          responses: { 200: { description: "The method, in force again." }, 404: errorResponse("No such method."), 409: errorResponse("Not retired, never in force, or changed since it was read."), ...common },
        },
      },
      "/methods/{id}/rollback": {
        post: {
          summary: "Go back to an earlier version (回到上一版)",
          security: [{ agentApiKey: ["memory.manage"] }],
          parameters: [methodId],
          requestBody: jsonBody({ $ref: "#/components/schemas/MethodRollback" }),
          responses: { 200: { description: "The method at that version, saved forward." }, 404: errorResponse("No such method or revision."), 409: errorResponse("It changed since it was read."), ...common },
        },
      },
      "/notes/{id}/confirm": {
        post: {
          summary: "Confirm a proposed note",
          description: "This route confirms notes and staged external-session batches. It returns an idempotent admission receipt keyed by candidate ID and revision; states are queued, submitting, pending, completed, failed, uncertain, suspended or cancelled. Full external transcripts remain candidate evidence; admission uses only original user statements after the existing captured-message privacy filter. No admissible user content returns state=skipped, reason=no_user_content and makes no extracting-session write. Every retry rechecks current engine, project policy and candidate revision/status. Only completed means native extraction settled. recordIds may contain multiple native records; taskId and archiveUri are present when known. Retry the same confirmation to read or recover its receipt; uncertain submissions are inspected before any retry and never blindly appended twice.",
          security: [{ agentApiKey: ["memory.manage"] }],
          parameters: [noteId],
          requestBody: jsonBody({ $ref: "#/components/schemas/ExpectedRevision" }),
          responses: { 200: { description: "The candidate plus its truthful admission receipt." }, 404: errorResponse("No such proposed note."), 409: errorResponse("It changed since it was read."), ...common },
        },
      },
      "/notes/{id}/reject": {
        post: {
          summary: "Reject a proposed note",
          security: [{ agentApiKey: ["memory.manage"] }],
          parameters: [noteId],
          requestBody: jsonBody({ $ref: "#/components/schemas/ExpectedRevision" }),
          responses: { 200: { description: "The note, retired." }, 404: errorResponse("No such proposed note."), 409: errorResponse("It changed since it was read."), ...common },
        },
      },
      "/conversations": { post: { summary: "Submit one complete, attended external session for native extraction. Repost the identical batch to read its receipt.",
        security: [{agentApiKey:['memory.ingest']}], requestBody: jsonBody({type:'object', additionalProperties:false, required:['sessionId','attended','messages'],
          properties:{projectId:{type:'string'}, sessionId:{type:'string',maxLength:120}, attended:{const:true}, messages:{type:'array', minItems:1,maxItems:200,
            items:{type:'object',additionalProperties:false,required:['role','text','saidAt'],properties:{role:{enum:['user','assistant']},text:{type:'string',maxLength:12000},saidAt:{type:'string',format:'date-time'}}}}}}),
        responses:{202:{description:"Conversation ID, extraction state and known record IDs."}, ...common} } },
      "/work-events": { post: { summary: "Judge a human follow-up from a completed host transcript against a current method or memory.",
        security:[{agentApiKey:['learning.signal']}], requestBody:jsonBody({type:'object',additionalProperties:false,required:['conversationId','messageIndex','saidAt','text'],
          oneOf:[{required:['methodId','digest']},{required:['recordId']}],properties:{projectId:{type:'string'},conversationId:{type:'string'},messageIndex:{type:'integer',minimum:0},
            saidAt:{type:'string',format:'date-time'},text:{type:'string',maxLength:2000},recordId:{type:'string'},methodId:{type:'string'},digest:{type:'string'}}}),
        responses:{200:{description:"Evidence verdict or reason the signal was not recorded."}, ...common} } },
      "/sharing": { post: { summary: "Share a versioned capsule or receive an offered snapshot with the web sharing permissions.",
        security: [{ agentApiKey: ["memory.share"] }],
        requestBody: jsonBody({ type: 'object', required: ['action'], properties: { action: { enum: SHARE_ACTIONS },
          capsuleId: {type:'string'}, deliveryId: {type:'string'}, snapshotId: {type:'string'}, linkId:{type:'string'}, token:{type:'string'},
          confirmed:{type:'boolean'}, archive:{type:'string'}, password:{type:'string',writeOnly:true}, expectedRevision:{type:'integer'},
          cursor:{type:'string'}, supersedes:{type:'string'}, recipientNames:{type:'array',items:{type:'string'}},
          expectedDigest:{type:'string'}, recipients:{type:'array'}, scopes:{type:'array'}, card:{type:'object'}, title:{type:'string'},
          ttlDays:{type:'integer'}, maxUses:{type:'integer'}, excludeEntryIds:{type:'array'}, includePrivateEntries:{type:'array'}, reason:{type:'string'} } }),
        responses: { 200: { description: "The web sharing receipt for this action." }, ...common } } },
      "/subject": {
        delete: {
          summary: "Forget one person entirely",
          description: "An integration key only, naming the person in X-Subject: their account and everything in it is deleted the way an account is — the engine's memory first, then the rows. `deleted` is false when there was nothing to delete.",
          security: [{ agentApiKey: ["memory.manage"] }],
          responses: { 200: { description: "Whether anything was deleted." }, ...common },
        },
      },
    },
  };
  // Every operation takes the subject header and can be refused for it.
  for (const operations of Object.values(document.paths)) {
    for (const operation of Object.values(/** @type {Record<string, any>} */ (operations))) {
      operation.parameters = [{ $ref: "#/components/parameters/Subject" }, ...(operation.parameters ?? [])];
      operation.responses[400] ??= errorResponse("Malformed request.");
      operation.responses[400] = errorResponse(`${operation.responses[400].description} Also: an X-Subject that is not an identifier (\`agent_subject_invalid\`), named by a key that is not an integration key (\`agent_key_subject_unsupported\`), or a subject request naming a project other than \`default\` (\`agent_subject_project_unsupported\`).`);
    }
  }
  return document;
}
