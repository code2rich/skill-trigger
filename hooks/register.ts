import type { EngineInterface, Register } from 'claude-code';

async function lint($: EngineInterface, file: string) {
  if (!/(^|[\\/])SKILL\.md$/.test(file)) return;
  try {
    const { stdout, exitCode } = await $.process.run(
      ['node', `${$.plugin.root}/hooks/lint-file.mjs`, file], { timeoutMs: 3000 });
    if (exitCode !== 0) $.ui.toast('skill-trigger: Could not check SKILL.md.');
    else if (stdout.trim()) $.ui.toast(stdout.trim());
  } catch {
    $.ui.toast('skill-trigger: Check failed or timed out. Make sure Node.js 20+ is available.');
  }
}

export const register: Register = on => {
  on('tool.call', { tool: 'Edit' }, async ($, e, next) => {
    const result = await next(e);
    if (!result.deny && !result.isError) await lint($, e.file_path);
    return result;
  });
  on('tool.call', { tool: 'Write' }, async ($, e, next) => {
    const result = await next(e);
    if (!result.deny && !result.isError) await lint($, e.file_path);
    return result;
  });
};
