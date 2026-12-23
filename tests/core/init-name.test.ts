import { expect, test } from "bun:test";
import { createKata, NO_JOB } from "../../core/kata-cli";
import { nodePlatform } from "../../core/node-host";

// Kata 0.27.0's `gitInitName`: the last segment after `/` or `:`, the path without the host, the whole remote; a name is only checked for being non-blank and printable, and keeps its case.
function client(projects: { id: number; name: string; aliases?: string[]; metadata?: Record<string, string> }[] | "unreadable") {
  const exec = async (_file: string, args: string[]) => {
    if (args[0] === "version") return { code: 0, stdout: JSON.stringify({ kata_api_version: 1, name: "kata", version: "v0.27.0" }) };
    if (args[0] === "projects" && args[1] === "list") return projects === "unreadable" ? { code: 1, stdout: "", stderr: "boom" } : { code: 0, stdout: JSON.stringify({ projects: projects.map(({ id, name, metadata }) => ({ id, name, metadata })) }) };
    if (args[0] === "projects" && args[1] === "show") return { code: 0, stdout: JSON.stringify({ aliases: (projects === "unreadable" ? [] : projects.find(p => String(p.id) === args[2])?.aliases ?? []).map(alias_identity => ({ alias_identity })) }) };
    return { code: 0, stdout: "{}" };
  };
  return createKata({ path: nodePlatform.path, exec: exec as any, executable: "/fixture/kata", teammate: () => "lead", ctx: () => "event", session: () => "session", debug() {} });
}
// Kata's version is learned by the first call, as in a session that has already probed its folder.
async function name(projects: Parameters<typeof client>[0], identity: string) {
  const kata = client(projects);
  await kata.run(NO_JOB, ["list"], "/fixture");
  return kata.initName(NO_JOB, "/fixture", identity);
}

test("an uppercase remote keeps its case, and a project holding the name with an alias moves on to the next candidate", async () => {
  expect(await name([], "github.com/Work-Co/API")).toBe("API");
  expect(await name([{ id: 1, name: "API", aliases: ["github.com/other/API"] }], "github.com/Work-Co/API")).toBe("Work-Co-API");
  expect(await name([{ id: 1, name: "api", aliases: ["x"] }], "github.com/Work-Co/API")).toBe("API");
});

test("a project marked for a folder without a remote is taken", async () => {
  expect(await name([{ id: 1, name: "api", metadata: { "kata-plugin.folder": "/work/api" } }], "github.com/work-co/api")).toBe("work-co-api");
});

test("a host:owner/repo remote splits its last segment on the colon too, and joins the path as written", async () => {
  expect(await name([], "host:owner/repo")).toBe("repo");
  expect(await name([{ id: 1, name: "repo", aliases: ["a"] }], "host:owner/repo")).toBe("host:owner-repo");
  expect(await name([], "git.example.com:2222")).toBe("2222");
});

test("a name Kata would take is taken whether or not it is a slug: a dot name, a long name, spaces", async () => {
  expect(await name([], "github.com/work-co/.github")).toBe(".github");
  const long = "r".repeat(80);
  expect(await name([], `github.com/work-co/${long}`)).toBe(long);
});

test("a candidate with a non-printable character or no text is not offered", async () => {
  expect(await name([], "github.com/work-co/bad\u0007name")).toBeUndefined();
  expect(await name([], "github.com/work-co/ ")).toBeUndefined();
});

test("no name when the project list cannot be read, or when every candidate is held by a project with an alias", async () => {
  expect(await name("unreadable", "github.com/work-co/api")).toBeUndefined();
  const held = (n: string) => ({ id: n.length, name: n, aliases: ["x"] });
  expect(await name([held("api"), held("work-co-api"), held("github.com-work-co-api")], "github.com/work-co/api")).toBeUndefined();
});
