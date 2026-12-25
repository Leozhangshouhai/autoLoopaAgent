// 本机覆盖版 command 插件（与内置版行为一致，额外把 cli-wrap 写在 stderr 的 [autoloop-usage] {...}
// 解析成 Reading.usage，供内核记账 spending.tokens/cost）。
// 为什么放这里：~/.agent-autoloop/plugins/<use>/agent.ts 优先于安装包内置插件加载，
// 这样不用改 ~/.agent-autoloop/app 源码、也不用改 rules.json。
const PLACEHOLDER = /\{(prompt|model|effort|cwd|context)\}/g;
const USAGE_LINE = /\[autoloop-usage\]\s*(\{[^\n]*\})/g;

type Usage = { input?: number; output?: number; cached?: number; cost?: number };

const tail = (text: string, length = 300) => {
  const cut = text.trim().slice(-length);
  return /^[\udc00-\udfff]/.test(cut) ? cut.slice(1) : cut;
};

function readUsage(stderr: string): Usage | undefined {
  let found: Usage | undefined;
  for (const match of stderr.matchAll(USAGE_LINE)) {
    try {
      const raw = JSON.parse(match[1]);
      if (!raw || typeof raw !== "object") continue;
      const usage: Usage = {};
      for (const key of ["input", "output", "cached", "cost"] as const) {
        const val = (raw as Record<string, unknown>)[key];
        if (typeof val === "number" && Number.isFinite(val) && val >= 0) usage[key] = val;
      }
      if (Object.keys(usage).length) found = usage;
    } catch {
      // 不是合法 JSON 的标记行忽略，继续找下一条
    }
  }
  return found;
}

export default {
  command: (turn: {
    prompt: string;
    model?: string;
    effort?: string;
    cwd: string;
    contextFile: string;
    command?: string[];
  }) => {
    const values: Record<string, string> = {
      prompt: turn.prompt,
      model: turn.model ?? "",
      effort: turn.effort ?? "",
      cwd: turn.cwd,
      context: turn.contextFile,
    };
    return (turn.command ?? []).map((part) => part.replace(PLACEHOLDER, (_, name: string) => values[name]));
  },
  read(stdout: string, code: number | null, stderr: string) {
    if (code === null) return {};
    const usage = readUsage(stderr || "");
    if (code !== 0) return { error: `退出码 ${code}：${tail(stderr || stdout) || "没留下原因"}`, ...(usage ? { usage } : {}) };
    return { text: stdout, ...(usage ? { usage } : {}) };
  },
};
