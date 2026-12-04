// `bun run check:rules`: every rule in scripts/required-rules.ts still matches in every text that carries it.

import { missingRules, REQUIRED_RULES } from "./required-rules";
import { ruleTexts } from "./wording-texts";

const texts = ruleTexts();
const failures: string[] = [];
let checks = 0;
for (const rule of REQUIRED_RULES) {
	for (const name of rule.in) {
		const text = texts[name];
		if (text === undefined) throw new Error(`Rule ${rule.id} names text "${name}", which scripts/wording-texts.ts does not build.`);
		checks++;
		for (const miss of missingRules(text, [rule.id])) failures.push(`${name} lost ${rule.id} (${rule.says}): ${miss.slice(rule.id.length + 2)} no longer matches`);
	}
}
if (failures.length) {
	for (const failure of failures) console.error(failure);
	console.error("Put the rule back in that text: wording may change, a rule may not disappear. A rule that is meant to go is removed from scripts/required-rules.ts in the same change.");
	process.exit(1);
}
console.log(`${REQUIRED_RULES.length} required rules hold in ${checks} checks over ${Object.keys(texts).length} texts.`);
