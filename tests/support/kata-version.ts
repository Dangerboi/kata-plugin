import { meetsMinimum } from "../../core/kata-cli";

// The release of the Kata the tests run against (KATA_TEST_EXECUTABLE): the suite runs the machine's own, and the compatibility job the oldest release the plugins support.
export const testKataVersion = (() => {
	try { return JSON.parse(new TextDecoder().decode(Bun.spawnSync([process.env.KATA_TEST_EXECUTABLE!, "version", "--json"]).stdout)).version as string; }
	catch { return ""; }
})();
// Whether that Kata is `minimum` or later, for an assertion on behaviour a newer Kata adds.
export const testKataMeets = (minimum: string): boolean => meetsMinimum(testKataVersion, minimum) === true;
