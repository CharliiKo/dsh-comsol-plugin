import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('package.json declares valid DSH bundle manifest and zero runtime dependencies', () => {
	const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
	assert.equal(pkg.name, '@local/dsh-comsol');
	assert.equal(pkg.type, 'module');
	assert.equal(pkg.dsh?.bundle?.patch, './cordis.patch.yml');
	assert.equal(pkg.dependencies, undefined);

	for (const rel of [
		pkg.main,
		pkg.icon,
		pkg.dsh.bundle.patch,
		pkg.exports['.'],
		pkg.exports['./icon'],
		pkg.exports['./cordis.patch.yml'],
	]) {
		assert.ok(fs.existsSync(path.join(ROOT, rel)), `Missing declared file: ${rel}`);
	}
});

test('cordis.patch.yml declares comsol plugin row and COMSOL Simulation preset', () => {
	const patch = fs.readFileSync(path.join(ROOT, 'cordis.patch.yml'), 'utf8');
	assert.match(patch, /- id:\s*comsol\b/);
	assert.match(patch, /name:\s*['"]@local\/dsh-comsol['"]/);
	assert.match(patch, /- id:\s*preset-comsol\b/);
	assert.match(patch, /name:\s*['"]@deepseek-ai\/dsh-agent-preset['"]/);
	assert.match(patch, /!!js process\.platform === 'win32'/);
	assert.match(patch, /!!js process\.platform !== 'win32'/);
});

test('locale metadata, detail docs, and self-contained SVGs satisfy DSH display rules', () => {
	for (const localeFile of ['locale/en.json', 'locale/zh.json']) {
		const fullLocale = path.join(ROOT, localeFile);
		assert.ok(fs.existsSync(fullLocale), `Missing ${localeFile}`);
		const json = JSON.parse(fs.readFileSync(fullLocale, 'utf8'));
		assert.ok(typeof json.meta?.title === 'string' && json.meta.title.length > 0);
		assert.ok(typeof json.meta?.description === 'string' && json.meta.description.length > 0);
		assert.ok(typeof json.meta?.detail === 'string' && /\.(md|markdown)$/.test(json.meta.detail));

		const detailPath = path.join(ROOT, json.meta.detail);
		assert.ok(fs.existsSync(detailPath), `Missing detail document: ${json.meta.detail}`);
		const detailText = fs.readFileSync(detailPath, 'utf8').trim();
		const imgMatch = detailText.match(/^!\[[^\]]+\]\(([^)]+)\)$/);
		assert.ok(imgMatch, `${json.meta.detail} must contain exactly one image markdown line`);
		const imgPath = path.resolve(path.dirname(detailPath), imgMatch[1]);
		assert.ok(fs.existsSync(imgPath), `Missing detail image: ${imgMatch[1]}`);
	}

	for (const [svgRel, expectedW, expectedH] of [
		['icon.svg', '36', '36'],
		['docs/preview.svg', '640', '300'],
	]) {
		const svgPath = path.join(ROOT, svgRel);
		const stat = fs.statSync(svgPath);
		assert.ok(stat.size <= 256 * 1024, `${svgRel} exceeds 256 KiB`);
		const svg = fs.readFileSync(svgPath, 'utf8');
		assert.match(svg, new RegExp(`width="${expectedW}"\\s+height="${expectedH}"\\s+viewBox="0 0 ${expectedW} ${expectedH}"`));
		assert.doesNotMatch(svg, /<script\b|<style\b|<text\b|<foreignObject\b|<image\b/i);
	}
});
