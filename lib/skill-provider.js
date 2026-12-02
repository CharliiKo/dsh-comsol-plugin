import { readFile } from 'node:fs/promises';
import path from 'node:path';

const BUNDLED_SKILL_RANK = 600;
const PROVIDER_NAME = 'comsol';

const SKILL_DESCRIPTION =
	'Compiles and runs package-free Java against an already running COMSOL Multiphysics server (mphserver). Use when inspecting or modifying a live COMSOL model, setting parameters, running a study, building geometry from a model card, or when the user mentions mphserver, the COMSOL Java API, comsol-api, or COMSOL modeling.';

const SKILL_WHEN_TO_USE =
	'Use whenever inspecting/modifying a live COMSOL model, building geometry from a model card, or checking mphserver connectivity.';

/**
 * Strip optional YAML frontmatter from SKILL.md while preserving the markdown body.
 */
export function stripSkillFrontmatter(markdown) {
	const normalized = String(markdown).replace(/\r\n/g, '\n');
	if (!normalized.startsWith('---\n')) return normalized;
	const endIdx = normalized.indexOf('\n---\n', 4);
	if (endIdx === -1) return normalized;
	return normalized.slice(endIdx + 5).replace(/^\n+/, '');
}

/**
 * Build a DSH SkillProvider serving the bundled `comsol` skill and its directory resources.
 */
export function createComsolSkillProvider({ skillDir }) {
	const resolvedDir = path.resolve(skillDir);
	const skillFile = path.join(resolvedDir, 'SKILL.md');
	const resourceBase = {
		kind: 'directory',
		path: resolvedDir,
	};

	const candidate = {
		name: 'comsol',
		description: SKILL_DESCRIPTION,
		whenToUse: SKILL_WHEN_TO_USE,
		invocation: {
			modelInvocable: true,
			userInvocable: true,
		},
		provider: PROVIDER_NAME,
		source: 'bundled',
		resourceBase,
		rank: BUNDLED_SKILL_RANK,
		locator: skillFile,
	};

	return {
		name: PROVIDER_NAME,
		list: () => Promise.resolve([candidate]),
		async get() {
			const raw = await readFile(skillFile, 'utf8');
			return {
				name: candidate.name,
				description: candidate.description,
				whenToUse: candidate.whenToUse,
				invocation: candidate.invocation,
				provider: candidate.provider,
				source: candidate.source,
				resourceBase,
				content: stripSkillFrontmatter(raw),
			};
		},
	};
}

export { BUNDLED_SKILL_RANK, PROVIDER_NAME };
