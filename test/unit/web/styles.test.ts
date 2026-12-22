/**
 * `web/styles/app.css` against C4.9 and itself: every colour and size is a token, every token
 * it reads exists, and every class the app's markup names has a rule, so a misspelt class shows
 * up here instead of as an unstyled corner of the page.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = join(import.meta.dirname, '../../..');
const app =
  readFileSync(join(root, 'web/styles/app.css'), 'utf8') +
  '\n' +
  readFileSync(join(root, 'web/styles/organization.css'), 'utf8');
const tokens = readFileSync(join(root, 'web/styles/tokens.css'), 'utf8');
const withoutComments = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, '');
const css = withoutComments(app);

/** Every source file of the web app. */
function sources(dir = join(root, 'web')): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sources(path);
    return /\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

/** The text of each `class={…}` expression, matched brace for brace. */
function classExpressions(text: string): string[] {
  const found: string[] = [];
  for (let at = text.indexOf('class={'); at !== -1; at = text.indexOf('class={', at + 1)) {
    let depth = 0;
    for (let end = at + 6; end < text.length; end++) {
      if (text[end] === '{') depth++;
      else if (text[end] === '}' && --depth === 0) {
        found.push(text.slice(at + 7, end));
        break;
      }
    }
  }
  return found;
}

/** A template literal's text with each `${…}` taken out, brace for brace. */
function staticParts(template: string): string {
  let out = '';
  for (let at = 0; at < template.length; at++) {
    if (template.startsWith('${', at)) {
      let depth = 0;
      for (; at < template.length; at++) {
        if (template[at] === '{') depth++;
        else if (template[at] === '}' && --depth === 0) break;
      }
      out += ' ';
    } else out += template[at];
  }
  return out;
}

/** The class names the markup spells out in full; `mark-${size}` and the like are left out. */
function usedClasses(): Map<string, string> {
  const used = new Map<string, string>();
  const add = (list: string, file: string) => {
    for (const name of list.split(/\s+/)) {
      if (/^[a-z][a-z0-9-]*[a-z0-9]$/.test(name)) used.set(name, file);
    }
  };
  for (const file of sources()) {
    const text = readFileSync(file, 'utf8');
    const name = file.slice(root.length + 1);
    for (const match of text.matchAll(/class="([^"]+)"/g)) add(match[1] as string, name);
    for (const expression of classExpressions(text)) {
      // A template's static text, then the quoted strings inside and outside its `${…}`.
      const template = /^\s*`([\s\S]*)`\s*$/.exec(expression)?.[1];
      if (template !== undefined) add(staticParts(template).replace(/\S+-(?=\s|$)/g, ' '), name);
      // A string compared against is a value, not a class: `grouping === 'none'`.
      for (const literal of expression.matchAll(/([=!]==\s*)?'([^']*)'/g)) {
        if (literal[1] === undefined) add(literal[2] as string, name);
      }
    }
    for (const match of text.matchAll(
      /(?:classList\.(?:add|remove|toggle)|\b(?:classes|slot)\.push)\(([^)]*)\)/g,
    )) {
      for (const literal of (match[1] as string).matchAll(/'([^']*)'/g)) {
        add(literal[1] as string, name);
      }
    }
  }
  return used;
}

describe('app.css', () => {
  it('names no colour of its own; every colour is a token', () => {
    expect(css.match(/#[0-9a-f]{3,8}\b/gi) ?? []).toEqual([]);
    expect(css.match(/\b(?:rgba?|hsla?|oklch|lab|lch)\(/gi) ?? []).toEqual([]);
  });

  it('sizes nothing in pixels but one-pixel lines and the breakpoints', () => {
    const rules = css.replace(/@media[^{]*\{/g, '');
    const sizes = [...rules.matchAll(/(?<![\w.-])(\d*\.?\d+)px\b/g)].map((m) => m[1]);
    expect(sizes.filter((size) => size !== '1')).toEqual([]);
  });

  it('reads only tokens that exist', () => {
    const defined = new Set(
      [...withoutComments(tokens + app).matchAll(/(--clara-[\w-]+)\s*:/g)].map((m) => m[1]),
    );
    const read = new Set([...css.matchAll(/var\((--clara-[\w-]+)/g)].map((m) => m[1]));
    expect([...read].filter((token) => !defined.has(token))).toEqual([]);
  });

  it('has a rule for every class the markup names', () => {
    const styled = new Set([...css.matchAll(/\.([a-z][a-z0-9-]*)/g)].map((m) => m[1]));
    const missing = [...usedClasses()]
      .filter(([name]) => !styled.has(name))
      .map(([name, file]) => `${name} (${file})`);
    expect(missing).toEqual([]);
  });

  it('sets no motion after the reduced-motion block, which would override it', () => {
    const at = css.indexOf('@media (prefers-reduced-motion: reduce)');
    expect(at).toBeGreaterThan(0);
    const after = css.slice(at);
    const motion = [...after.matchAll(/\b(animation|transition)(?:-[a-z-]+)?\s*:\s*([^;]+);/g)];
    expect(motion.filter((m) => m[2]?.trim() !== 'none').map((m) => m[0])).toEqual([]);
  });

  it('finds the board’s classes, so the check above is looking at something', () => {
    const used = usedClasses();
    for (const name of ['card', 'card-blocked', 'card-slot-agent', 'card-ghost', 'column-target']) {
      expect(used.has(name), name).toBe(true);
    }
  });
});
