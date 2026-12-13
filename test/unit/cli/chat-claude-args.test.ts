/**
 * The command line `clara start` gives Claude Code for a chat. A chat loads the repository's
 * own settings and MCP servers only once a person trusted them; until then it starts without
 * them, as a headless run does (D-180).
 */
import { describe, expect, it } from 'vitest';
import { claudeArgs } from '../../../cli/chat.js';
import { CHAT_FILES, claudeAdapter } from '../../../library/conductor/adapters/claude.js';

const base = {
  model: undefined,
  effort: undefined,
  title: 'CLA-1 Title',
  session: { start: 'SESSION' },
  folder: '/home/me/.clara/chats/CHAT',
  mcp: true,
};

describe('claudeArgs for a chat', () => {
  it('loads the project files when they were trusted', () => {
    const args = claudeArgs({ ...base, isolated: false });
    expect(args).not.toContain('--setting-sources');
    expect(args).not.toContain('--strict-mcp-config');
  });

  it('leaves out the project files, and its MCP servers, until they were trusted', () => {
    const args = claudeArgs({ ...base, isolated: true });
    const at = args.indexOf('--setting-sources');
    expect(args[at + 1]).toBe('user');
    expect(args).toContain('--strict-mcp-config');
    expect(args.indexOf('--setting-sources')).toBeLessThan(args.indexOf('--settings'));
  });

  it("still passes Clara's own MCP config and settings", () => {
    const args = claudeArgs({ ...base, isolated: true });
    expect(args).toContain('--mcp-config');
    expect(args).toContain('--settings');
  });
});

describe('the files Claude Code loads by itself', () => {
  it('names the project settings and MCP file the adapter keeps out of runs', () => {
    expect(CHAT_FILES).toEqual([
      '.claude/settings.json',
      '.claude/settings.local.json',
      '.mcp.json',
    ]);
    expect(claudeAdapter().chatFiles).toBe(CHAT_FILES);
  });
});
