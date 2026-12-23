// An in-memory stand-in for the `kata` CLI, for tests that would otherwise spend their time starting processes. It covers
// only the verbs and flags the tests on it send. Anything else is a usage error and is listed in `unsupported`, which those
// tests expect to be empty: the core survives a failed call, so the error alone would pass unseen.
// `tests/core/delegates-untracked.test.ts` holds its answers equal to the real binary's. Not modelled: a look-alike is only
// an equal title and body (Kata scores similarity), and values Kata would refuse to store are stored.
import type { KataLaunch } from "./kata-fixture";

interface FakeComment { uid: string; body: string; teammate?: string; author: string; reply_to_uid?: string; key?: string; fingerprint?: string }
interface FakeIssue {
  id: number; uid: string; short_id: string; project_id: number; project: string; title: string; body: string; status: "open" | "closed";
  closed_reason?: string; closed_at?: string; owner?: string; assignment_expires_on?: string; author: string; metadata: Record<string, unknown>;
  revision: number; labels: Set<string>; parent?: number; comments: FakeComment[]; created_at: string; created: number; updated: number; key?: string; fingerprint?: string; close_key?: string;
}

const ALPHABET = "0123456789abcdefghjkmnpqrstvwxyz";
// The flags each verb takes; a trailing `=` marks one with a value. Every verb also takes `--json`, `--workspace` and `--project`.
const FLAGS: Record<string, string> = {
  version: "", daemon: "", init: "", whoami: "", projects: "", show: "", status: "", label: "",
  list: "status= sort= limit= meta= label=",
  create: "force-new idempotency-key= body= meta= label= parent=",
  claim: "if-unowned ttl=",
  unassign: "expect-owner=",
  comment: "body= teammate= reply= idempotency-key=",
  close: "done wontfix message= evidence= teammate= if-match= idempotency-key=",
  meta: "if-match= if-value= if-absent json-value",
  notify: "to= message= no-replace clear if-from=",
  inbox: "for=",
  events: "after= limit= all",
};
const flagsOf = (verb: string) => new Map(`json workspace= project= ${FLAGS[verb]}`.split(" ").filter(Boolean).map(f => [f.replace("=", ""), f.endsWith("=")] as const));

class Unsupported extends Error {}
class Refused extends Error {
  constructor(readonly exit: number, readonly kind: string, readonly code: string | undefined, message: string, readonly data?: Record<string, unknown>) { super(message); }
}
const notFound = () => new Refused(4, "not_found", "issue_not_found", "issue not found");

const inboxKey = (address: string) => `notify.${Buffer.from(address).toString("base64url")}`;

export function fakeKata() {
  const unsupported: string[] = [];
  // The project each workspace folder was initialised for.
  const workspaces = new Map<string, string>();
  const projects: { id: number; uid: string; name: string }[] = [];
  const issues: FakeIssue[] = [];
  const events: { event_id: number; type: string; project_name: string; issue_short_id?: string; payload: Record<string, unknown> }[] = [];
  let sequence = 0, clock = Date.now();

  const stamp = () => new Date(clock = Math.max(clock + 1, Date.now())).toISOString();
  // A 26-character ULID whose last four characters, the short id, differ for every call.
  function newUid(): string {
    let n = (++sequence * 7919) % (32 ** 4), tail = "";
    for (let i = 0; i < 4; i++) { tail = ALPHABET[n % 32] + tail; n = Math.floor(n / 32); }
    return `01FAKE${"0".repeat(16)}${tail}`.toUpperCase();
  }
  function project(name: string) {
    const found = projects.find(p => p.name === name);
    if (found) return found;
    throw new Refused(4, "not_found", "project_not_initialized", `project ${name} is not registered`, { project: name });
  }
  function addProject(name: string) {
    let found = projects.find(p => p.name === name);
    if (!found) {
      projects.push(found = { id: projects.length + 2, uid: newUid(), name });
      emit("project.created", found.name, found.id, "lead-actor", { name });
    }
    return found;
  }
  function emit(type: string, projectName: string, projectId: number, actor: string, payload: Record<string, unknown>, issue?: FakeIssue) {
    const event = { event_id: events.length + 1, type, project_id: projectId, project_name: projectName, actor, payload, ...(issue ? { issue_id: issue.id, issue_uid: issue.uid, issue_short_id: issue.short_id } : {}) };
    events.push(event);
    return event;
  }
  /** One write: bumps the revision and records an event. */
  function wrote(issue: FakeIssue, type: string, actor: string, payload: Record<string, unknown> = {}) {
    issue.revision++;
    issue.updated = ++sequence;
    return emit(type, issue.project, issue.project_id, actor, payload, issue);
  }

  function lookUp(ref: string, scope?: string): FakeIssue {
    const hash = ref.lastIndexOf("#");
    const name = hash < 0 ? scope : ref.slice(0, hash), id = ref.slice(hash + 1).toLowerCase();
    if (name === undefined) throw new Refused(3, "validation", undefined, "no project bound to this workspace; use a qualified ref (e.g. kata#abc4)");
    project(name);
    if (!/^[0-9a-hjkmnp-tv-z]{4,26}$/.test(id)) throw new Refused(3, "validation", undefined, `"${ref}" is not a valid issue ref: shortid: invalid ref`);
    const issue = issues.find(i => i.project === name && (i.short_id === id || i.uid.toLowerCase() === id));
    if (!issue) throw notFound();
    return issue;
  }

  const qualified = (i: FakeIssue) => `${i.project}#${i.short_id}`;
  const brief = (i: FakeIssue) => ({ uid: i.uid, short_id: i.short_id, qualified_id: qualified(i), title: i.title, status: i.status, project: i.project });
  const view = (i: FakeIssue) => ({
    id: i.id, uid: i.uid, short_id: i.short_id, project_id: i.project_id, title: i.title, body: i.body, status: i.status,
    ...(i.closed_reason ? { closed_reason: i.closed_reason, closed_at: i.closed_at } : {}),
    ...(i.owner ? { owner: i.owner } : {}), ...(i.assignment_expires_on ? { assignment_expires_on: i.assignment_expires_on } : {}),
    author: i.author, metadata: structuredClone(i.metadata), revision: i.revision, created_at: i.created_at,
    ...(typeof i.metadata.teammate === "string" ? { teammate: i.metadata.teammate } : {}),
  });
  const listed = (i: FakeIssue) => ({ ...view(i), qualified_id: qualified(i), ...(i.labels.size ? { labels: [...i.labels].sort() } : {}) });
  const commentView = (c: FakeComment) => ({ uid: c.uid, handle: `c:${c.uid.slice(-6).toLowerCase()}`, author: c.author, body: c.body, ...(c.teammate ? { teammate: c.teammate } : {}), ...(c.reply_to_uid ? { reply_to_uid: c.reply_to_uid, reply_kind: "reply" } : {}) });
  const written = (issue: FakeIssue, event: object | null, extra: Record<string, unknown> = {}) => ({ issue: view(issue), ...extra, event, changed: event !== null });

  function execute(verb: string, rest: string[], flags: Map<string, string[]>, after: string[], env: NodeJS.ProcessEnv, cwd: string): unknown {
    const one = (name: string) => flags.get(name)?.at(-1), has = (name: string) => flags.has(name), all = (name: string) => flags.get(name) ?? [];
    const actor = env.KATA_AUTHOR ?? "lead-actor", teammate = one("teammate");
    const folder = one("workspace") ?? cwd, scope = one("project") ?? workspaces.get(folder);
    const find = (ref: string) => lookUp(ref, scope);
    // The project a call without a ref works in.
    const scoped = () => {
      if (scope === undefined) throw new Refused(4, "not_found", "project_not_initialized", "no .kata.toml ancestor and no git ancestor");
      return project(scope);
    };
    switch (verb) {
      case "version": return { version: "v0.27.0" };
      case "daemon":
        if (rest[0] === "start" || rest[0] === "stop") return {};
        break;
      case "init": addProject(one("project")!); workspaces.set(folder, one("project")!); return {};
      case "whoami": return { actor, source: "env" };
      case "projects":
        if (rest[0] === "create") return { project: addProject(rest[1]!) };
        if (rest[0] === "list") return { projects: projects.map(p => ({ ...p })) };
        break;
      case "show": {
        const issue = find(rest[0]!);
        const parent = issues.find(i => i.id === issue.parent);
        // Kata lists children, and by default every list, most recently updated first.
        const children = issues.filter(i => i.parent === issue.id).sort((a, b) => b.updated - a.updated || b.id - a.id);
        return {
          issue: { ...view(issue), ...(issue.labels.size ? { labels: [...issue.labels].sort() } : {}) },
          comments: issue.comments.map(commentView), comments_truncated: false,
          labels: [...issue.labels].sort().map(label => ({ label })),
          children: children.length ? children.map(listed) : undefined,
          parent: parent && brief(parent),
        };
      }
      case "status": {
        const issue = find(rest[0]!);
        return { issue: issue.short_id, project: issue.project, issue_status: issue.status, revision: issue.revision, actor, actor_source: "env", ...(issue.owner ? { owner: issue.owner } : {}) };
      }
      case "list": {
        const status = one("status") ?? "open", key = one("sort") === "created" ? "created" : "updated";
        const inProject = scoped().name;
        const found = issues.filter(i => i.project === inProject
          && (status === "all" || i.status === status)
          && all("meta").every(pair => { const at = pair.indexOf("="); return String(i.metadata[pair.slice(0, at)]) === pair.slice(at + 1); })
          && all("label").every(label => i.labels.has(label)))
          .sort((a, b) => b[key] - a[key] || b.id - a.id);
        return { complete: true, truncated: false, issues: found.slice(0, Number(one("limit") ?? found.length)).map(listed) };
      }
      case "create": {
        const title = after[0] ?? rest[0]!, key = one("idempotency-key");
        // A repeated idempotency key answers with the issue it made, unless the request differs.
        const fingerprint = JSON.stringify([title, one("body"), one("parent"), all("meta"), all("label")]);
        const replay = key !== undefined && issues.find(i => i.key === key);
        if (replay) {
          if (replay.fingerprint !== fingerprint) throw new Refused(5, "conflict", "idempotency_mismatch", `idempotency key ${key} was used for a different request`);
          return written(replay, null);
        }
        const parent = one("parent") === undefined ? undefined : find(one("parent")!);
        const inProject = one("project") === undefined && parent ? project(parent.project) : scoped();
        if (!has("force-new")) {
          const twins = issues.filter(i => i.project === inProject.name && i.status === "open" && i.title.trim().toLowerCase() === title.trim().toLowerCase() && i.body === (one("body") ?? ""));
          if (twins.length) throw new Refused(5, "conflict", "duplicate_candidates", "an existing issue matches this title", { candidates: twins.map(t => ({ uid: t.uid, short_id: t.short_id, qualified_id: qualified(t), title: t.title, score: 1 })) });
        }
        const uid = newUid();
        const metadata = Object.fromEntries(all("meta").map(pair => { const at = pair.indexOf("="); return [pair.slice(0, at), pair.slice(at + 1)]; }));
        const issue: FakeIssue = { id: issues.length + 1, uid, short_id: uid.slice(-4).toLowerCase(), project_id: inProject.id, project: inProject.name, title, body: one("body") ?? "", status: "open", author: actor, metadata, revision: 0, labels: new Set(all("label")), parent: parent?.id, comments: [], created_at: stamp(), created: ++sequence, updated: 0, key, fingerprint };
        issues.push(issue);
        const event = wrote(issue, "issue.created", actor);
        // Linking a child is a write to its parent, at the same moment.
        if (parent) { parent.revision++; parent.updated = issue.updated; }
        return written(issue, event);
      }
      case "claim": {
        const issue = find(rest[0]!);
        if (issue.owner && (has("if-unowned") || issue.owner !== actor)) throw new Refused(5, "conflict", "already_claimed", `issue is already assigned to ${issue.owner}`, { current_owner: issue.owner });
        const ttl = one("ttl"), seconds = /^(\d+)s$/.exec(ttl ?? "")?.[1];
        if (ttl !== undefined && !seconds) break;
        if (issue.owner && !seconds) return { issue: view(issue), events: [], changed: false };
        const renewed = !!issue.owner && !!issue.assignment_expires_on;
        issue.owner = actor;
        if (seconds) issue.assignment_expires_on = new Date(Date.now() + Number(seconds) * 1000).toISOString();
        const event = wrote(issue, renewed ? "issue.assignment_renewed" : "issue.assigned", actor, { owner: actor });
        return written(issue, event, { events: [event] });
      }
      case "unassign": {
        const issue = find(rest[0]!), expected = one("expect-owner");
        if (expected !== undefined && issue.owner !== expected) throw new Refused(5, "conflict", "owner_mismatch", "issue owner does not match expected owner", { expected_owner: expected, current_owner: issue.owner ?? null });
        if (!issue.owner) return written(issue, null);
        delete issue.owner;
        delete issue.assignment_expires_on;
        return written(issue, wrote(issue, "issue.unassigned", actor));
      }
      case "comment": {
        const issue = find(rest[0]!), key = one("idempotency-key");
        const fingerprint = JSON.stringify([one("body"), teammate, one("reply")?.split(":").pop()]);
        const replay = key !== undefined && issue.comments.find(c => c.key === key);
        if (replay) {
          if (replay.fingerprint !== fingerprint) throw new Refused(5, "conflict", "idempotency_mismatch", "idempotency key matched a prior comment with a different fingerprint");
          return written(issue, null, { comment: commentView(replay) });
        }
        const reply = one("reply");
        let target: FakeComment | undefined;
        if (reply !== undefined) {
          if (issue.status === "closed") throw new Refused(5, "conflict", "issue_closed", "reopen the reply issue before adding a typed reply");
          const handle = reply.slice(reply.lastIndexOf(":") + 1);
          target = issue.comments.find(c => c.uid.toLowerCase().endsWith(handle));
          if (!target) throw new Refused(4, "not_found", "comment_not_found", "comment not found");
        }
        const comment: FakeComment = { uid: newUid(), body: one("body")!, teammate, author: actor, reply_to_uid: target?.uid, key, fingerprint };
        issue.comments.push(comment);
        issue.updated = ++sequence;
        const event = emit("issue.commented", issue.project, issue.project_id, actor, { comment_uid: comment.uid, body: comment.body }, issue);
        // A reply asks the author of the comment it answers, unless that is the replier. A comment alone leaves the revision as it was.
        if (target && (target.author !== actor || target.teammate !== teammate)) {
          const address = inboxKey(target.teammate ? `${target.author}/${target.teammate}` : target.author);
          issue.metadata[address] = { from: actor, ...(teammate ? { teammate } : {}), message: `latest: reply c:${comment.uid.slice(-6).toLowerCase()} by ${teammate ? `${actor}/${teammate}` : actor}`, re: comment.uid, kind: "reply" };
          wrote(issue, "issue.metadata_updated", actor, { key: address });
        }
        return written(issue, event, { comment: commentView(comment) });
      }
      case "close": {
        const issue = find(rest[0]!), key = one("idempotency-key");
        if (has("done") === has("wontfix")) throw new Refused(2, "usage", undefined, has("done") ? "flag conflict: multiple reason sugar flags set: done, wontfix" : "close needs a reason");
        // Kata's order: the close this key already made, the revision, an issue already closed, the proof, the open children.
        if (key !== undefined && key === issue.close_key) return written(issue, null);
        const match = one("if-match");
        if (match !== undefined && Number(match) !== issue.revision) throw new Refused(6, "confirm", "revision_conflict", `issue revision is ${issue.revision}`);
        if (issue.status === "closed") {
          if (key !== undefined) throw new Refused(5, "conflict", "issue_already_closed", "issue was already closed by another request");
          return written(issue, null);
        }
        const reason = has("wontfix") ? "wontfix" : "done", least = has("wontfix") ? 60 : 40;
        const invalid = (message: string) => new Refused(3, "validation", "validation", message);
        const length = (one("message") ?? "").trim().replace(/\s+/g, " ").replace(/[.?!]+$/, "").length;
        if (length < least) throw invalid(`message too short for reason=${reason} (need >=${least} chars after normalization, got ${length})`);
        const accepted = has("wontfix") ? ["refuted"] : ["commit", "pr", "test", "reviewed-paths", "external", "confirmed", "attachment", "file"];
        const refused = all("evidence").map(e => e.split(":")[0]!).find(type => !accepted.includes(type));
        if (refused) throw invalid(`evidence type "${refused}" not allowed for reason=${reason}`);
        if (has("done") && !has("evidence")) throw invalid("evidence required for reason=done");
        const open = issues.filter(i => i.parent === issue.id && i.status === "open");
        if (open.length) throw new Refused(5, "conflict", "parent_has_open_children", `refusing — issue has ${open.length} open children`);
        issue.status = "closed";
        issue.closed_reason = reason;
        issue.closed_at = stamp();
        issue.close_key = key;
        delete issue.assignment_expires_on;
        const event = wrote(issue, "issue.closed", actor, { reason: issue.closed_reason, message: one("message"), evidence: all("evidence"), closed_at: issue.closed_at });
        // A close takes the review label off, without another revision.
        if (issue.labels.delete("needs-review")) emit("issue.unlabeled", issue.project, issue.project_id, actor, { label: "needs-review" }, issue);
        return written(issue, event);
      }
      case "meta": {
        const [op, ref] = rest;
        if (op !== "set" && op !== "unset") break;
        const key = rest[2]!, issue = find(ref!);
        const json = has("json-value");
        const parse = (value: string) => json ? JSON.parse(value) : value;
        const exists = Object.hasOwn(issue.metadata, key), current = issue.metadata[key];
        const match = one("if-match");
        if (match !== undefined && Number(match) !== issue.revision) throw new Refused(6, "confirm", "revision_conflict", `revision_conflict: revision conflict: issue revision is ${issue.revision}`);
        const guard = one("if-value");
        if ((guard !== undefined && !(exists && Bun.deepEquals(current, parse(guard)))) || (has("if-absent") && exists)) throw new Refused(5, "conflict", "metadata_guard_failed", `metadata_guard_failed: metadata guard failed for key "${key}"`);
        if (op === "unset") {
          if (!exists) return { issue: view(issue), changed: false };
          delete issue.metadata[key];
        } else {
          const value = parse(rest[3] ?? after[0]!);
          if (exists && Bun.deepEquals(current, value)) return { issue: view(issue), changed: false };
          issue.metadata[key] = value;
        }
        return written(issue, wrote(issue, "issue.metadata_updated", actor, { key }));
      }
      case "label": {
        const [op, ref, label] = rest;
        if (op !== "add" && op !== "rm") break;
        const issue = find(ref!);
        if (issue.labels.has(label!) === (op === "add")) return written(issue, null);
        op === "add" ? issue.labels.add(label!) : issue.labels.delete(label!);
        return written(issue, wrote(issue, op === "add" ? "issue.labeled" : "issue.unlabeled", actor, { label }));
      }
      case "notify": {
        const issue = find(rest[0]!), key = inboxKey(one("to")!);
        if (issue.status === "closed" && !has("clear")) throw new Refused(3, "validation", "validation", "cannot notify on a closed issue");
        const pending = issue.metadata[key] as { from?: string } | undefined;
        if (has("clear")) {
          if (!pending || (one("if-from") !== undefined && pending.from !== one("if-from"))) return { issue: view(issue), changed: false };
          delete issue.metadata[key];
        } else {
          if (pending && has("no-replace")) throw new Refused(5, "conflict", "notification_held", "recipient already has an unanswered request on this issue", { ...pending });
          issue.metadata[key] = { from: actor, message: one("message") };
        }
        return written(issue, wrote(issue, "issue.metadata_updated", actor, { key }));
      }
      case "inbox": {
        const to = one("for")!, key = inboxKey(to), inProject = scoped().name;
        return { recipient: to, requests: issues.filter(i => i.project === inProject && i.status === "open" && i.metadata[key]).map(i => ({ ref: i.short_id, title: i.title, ...i.metadata[key] as object })) };
      }
      case "events": {
        const from = Number(one("after") ?? 0), limit = Number(one("limit") ?? 100);
        const inProject = has("all") ? undefined : scoped().name;
        const page = events.filter(e => e.event_id > from && (inProject === undefined || e.project_name === inProject)).slice(0, limit);
        return { reset_required: false, events: page, next_after_id: page.at(-1)?.event_id ?? from };
      }
    }
    throw new Unsupported(`the fake Kata has no ${verb} ${rest.join(" ")}`);
  }

  const launch: KataLaunch = async (args, { env, cwd }) => {
    const flags = new Map<string, string[]>(), words: string[] = [], after: string[] = [];
    try {
      const known = Object.hasOwn(FLAGS, args[0]!) ? flagsOf(args[0]!) : undefined;
      if (!known) throw new Unsupported(`the fake Kata has no ${args[0]}`);
      for (let i = 0; i < args.length; i++) {
        const word = args[i]!;
        if (word === "--") { after.push(...args.slice(i + 1)); break; }
        if (!word.startsWith("--")) { words.push(word); continue; }
        const name = word.slice(2);
        if (!known.has(name)) throw new Unsupported(`the fake Kata has no ${args[0]} ${word}`);
        (flags.get(name) ?? flags.set(name, []).get(name)!).push(known.get(name) ? args[++i]! : "");
      }
      const out = execute(words[0]!, words.slice(1), flags, after, env, cwd);
      return { code: 0, stdout: JSON.stringify({ kata_api_version: 1, ...out as object }) + "\n", stderr: "", killed: false };
    } catch (cause) {
      if (cause instanceof Unsupported) unsupported.push(`${cause.message} (kata ${args.join(" ")})`);
      const error = cause instanceof Unsupported ? new Refused(2, "usage", undefined, cause.message) : cause;
      if (!(error instanceof Refused)) throw error;
      const { exit, kind, code, message, data } = error;
      return { code: exit, stdout: "", stderr: JSON.stringify({ error: { kind, code, message, exit_code: exit, data } }) + "\n", killed: false };
    }
  };
  return { launch, unsupported };
}
