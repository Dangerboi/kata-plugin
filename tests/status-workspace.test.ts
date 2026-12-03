import { afterEach, expect, test } from "bun:test";
import { v2Fixture } from "./v2-fixture";

// What `/kata status` says of the workspace and the actor in a folder that holds a `.kata.toml`.
const { host } = v2Fixture();

const apps: ReturnType<typeof host>[] = [];
afterEach(async () => { for (const app of apps.splice(0)) await app.event("session_shutdown"); });
async function status(app: ReturnType<typeof host>) {
	await app.commands.get("kata").handler("status", app.ctx);
	return String(app.notices.filter((n: unknown[]) => n[1] === "info").at(-1)?.[0]);
}
const row = (text: string, label: string) => text.split("\n").find(line => line.startsWith(label))!;

test("the workspace row names the project of a bound folder before any plan exists", async () => {
	const app = host(); apps.push(app);
	Object.assign(app.ctx, { hasUI: true });
	await app.event("session_start");
	expect(row(await status(app), "workspace")).toMatch(/ \(project v2test\)$/);
});

test("the actor is unconfirmed until Kata has reported it, and says so briefly", async () => {
	const app = host(); apps.push(app);
	Object.assign(app.ctx, { hasUI: true });
	await app.event("session_start");
	expect(row(await status(app), "actor")).toBe("actor      v2-builder (not confirmed by Kata yet)");
	await app.init(["Confirm the actor"]);
	expect(row(await status(app), "actor")).toBe("actor      v2-builder");
});
