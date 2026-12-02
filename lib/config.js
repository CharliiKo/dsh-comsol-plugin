/**
 * Configuration resolution for @local/dsh-comsol.
 * Merges cordis.patch.yml config with environment variables and defaults.
 */

const DEFAULT_HOST = 'localhost';
const DEFAULT_PORT = 2036;
const DEFAULT_RUNS_DIR = 'comsol-api-runs';
const DEFAULT_TIMEOUT_MS = 300_000;
const DEFAULT_TCP_TIMEOUT_MS = 2_500;

function nonEmptyString(value) {
	return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;
}

function parsePort(value, fallback) {
	if (typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 65535) {
		return value;
	}
	if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
		const n = Number(value.trim());
		if (n >= 1 && n <= 65535) return n;
	}
	return fallback;
}

function parsePositiveInt(value, fallback) {
	if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
		return Math.floor(value);
	}
	if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
		const n = Number(value.trim());
		if (n > 0) return n;
	}
	return fallback;
}

export function resolveConfig(rawConfig = {}, env = process.env) {
	const cfg = rawConfig && typeof rawConfig === 'object' ? rawConfig : {};
	const host = nonEmptyString(cfg.host) ?? nonEmptyString(env.COMSOL_HOST) ?? DEFAULT_HOST;
	const port = parsePort(cfg.port ?? env.COMSOL_PORT, DEFAULT_PORT);
	const user = nonEmptyString(cfg.user) ?? nonEmptyString(env.COMSOL_USER);
	const password = nonEmptyString(cfg.password) ?? nonEmptyString(env.COMSOL_PASSWORD);
	const comsolRoot = nonEmptyString(cfg.comsolRoot) ?? nonEmptyString(env.COMSOL_ROOT);
	const runsDir = nonEmptyString(cfg.runsDir) ?? nonEmptyString(env.COMSOL_API_RUNS) ?? DEFAULT_RUNS_DIR;
	const timeoutMs = parsePositiveInt(cfg.timeoutMs, DEFAULT_TIMEOUT_MS);
	const tcpTimeoutMs = parsePositiveInt(cfg.tcpTimeoutMs, DEFAULT_TCP_TIMEOUT_MS);

	return {
		host,
		port,
		user,
		password,
		comsolRoot,
		runsDir,
		timeoutMs,
		tcpTimeoutMs,
	};
}

export {
	DEFAULT_HOST,
	DEFAULT_PORT,
	DEFAULT_RUNS_DIR,
	DEFAULT_TIMEOUT_MS,
	DEFAULT_TCP_TIMEOUT_MS,
};
