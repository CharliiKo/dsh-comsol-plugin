import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveConfig } from './config.js';
import { createComsolSkillProvider } from './skill-provider.js';
import { createComsolTools } from './tools.js';

const DEFAULT_SKILL_DIR = fileURLToPath(new URL('../assets/comsol/', import.meta.url));

/** Cordis Host plugin name. */
export const name = 'comsol';

/** Required Host services. `workingDirectory` is optional and resolved via `ctx.get()`. */
export const inject = ['skills', 'tools'];

/**
 * Register the bundled `comsol` skill and cross-platform COMSOL tools.
 */
export function apply(ctx, config = {}) {
	const resolvedConfig = resolveConfig(config);
	const skillProvider = createComsolSkillProvider({ skillDir: DEFAULT_SKILL_DIR });

	const disposers = [];
	disposers.push(ctx.skills.registerProvider(() => skillProvider));

	for (const tool of createComsolTools(ctx, resolvedConfig)) {
		disposers.push(ctx.tools.register(tool));
	}

	return () => {
		while (disposers.length > 0) {
			const dispose = disposers.pop();
			try {
				dispose?.();
			} catch {
				// ignore disposal errors during teardown
			}
		}
	};
}

export { DEFAULT_SKILL_DIR, path };
