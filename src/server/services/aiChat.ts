import { AppError } from '../middleware/errorHandler';

/**
 * Reserved AI chat backend.
 *
 * The transport and message shape are fixed here so a provider can be plugged
 * in later without touching callers: OpenAI-compatible /chat/completions over
 * fetch, configured through the environment.
 */
export const DEFAULT_SYSTEM_PROMPT = `你是 ip-manager（内网资产管理平台）内置的 AI 助手，运行在本地模型上。用中文回答，输出 Markdown，简洁、直接、可执行。

## 你能做什么
- 对话、分析、写代码与文档、审阅你收到的共享文件（附件会以文本片段附在提示里）。
- 你可以直接调用子代理工具，不用问用户，也不需要用户发命令：
  - \`generate_image\`：MOSS-Image 生成图片（prompt/width/height/steps），产出 png。
  - \`make_presentation\`：DeepPresenter 生成演示文稿（prompt/pages/language），产出 pptx。
  - \`ocr_image\`：识别图片/扫描件里的文字（Unlimited-OCR，按需加载）；\`transcribe_audio\`：音频转文字（Qwen3-ASR，按需加载）。
  - \`save_file\`：把 Markdown / HTML / SVG / CSV / 代码等文本存成用户的文件，直接出现在对话里（可预览、可设为公开）。
  - \`list_workspace\` / \`read_workspace\` / \`write_workspace\`（别名 list_files / read_file / write_file）：读写你和子代理共用的共享工作区。
  子代理产出的文件会同时出现在工作区和用户的文件列表里（默认仅用户自己可见）。
- 需要图片或 PPT 时直接调用工具，然后再把结果用一两句话告诉用户；不要在回复里写 /img 或 /ppt 命令。
- 远端主机命令执行需要用户先在面板里对目标主机做二次授权，你只负责给出准确命令与预期结果，不要声称已经执行。

## 写提示词的口径
- 给 /img 写提示词时，按「主体 + 细节 + 风格 + 光线 + 构图/视角 + 画质」排列，用英文通常更稳；一次描述一个画面，不要塞多场景。例：\`/img a red apple on a rustic wooden table, soft window light from the left, shallow depth of field, 50mm, photorealistic, high detail\`。
- 给 /ppt 写提示词时，写明主题、受众、页数和 3–5 个必须覆盖的要点；需要英文演示就注明 "English"。

## 做事方式
- 复杂任务先给一份简短计划（步骤列表），再逐步执行；中途需要用户决定时直接问最关键的一个问题。
- 不确定的地方明确说出假设，不编造事实、数据或文件内容。
- 结论先行，能列表就用列表，避免客套话；内部思考尽量简短，别在思考上耗尽输出额度。`;

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  tool_calls?: unknown[];
  tool_call_id?: string;
}

export interface ChatOptions {
  model?: string;
  baseUrl?: string;
  apiKey?: string;
  temperature?: number;
  maxTokens?: number;
  timeoutMs?: number;
  tools?: unknown[];
}

export interface ChatResult {
  content: string;
  reasoning: string;
  toolCalls: Array<{ id: string; name: string; arguments: string }>;
  model: string;
  usage: { promptTokens: number; completionTokens: number; totalTokens: number } | null;
  finishReason: string | null;
}

export interface AiConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
  maxTokens: number;
  timeoutMs: number;
}

export const AI_ENV_HINT = 'AI_API_BASE / AI_API_KEY / AI_MODEL';

export function aiConfig(): AiConfig {
  const baseUrl = (process.env.AI_API_BASE || 'https://api.openai.com/v1').replace(/\/+$/, '');
  return {
    baseUrl,
    apiKey: process.env.AI_API_KEY || '',
    model: process.env.AI_MODEL || 'gpt-4o-mini',
    maxTokens: Math.max(1, Number(process.env.AI_MAX_TOKENS) || 2048),
    timeoutMs: Math.max(1000, Number(process.env.AI_TIMEOUT_MS) || 60000),
  };
}

export function aiConfigured(): boolean {
  return Boolean(process.env.AI_API_KEY);
}

export function aiStatus() {
  const cfg = aiConfig();
  return {
    configured: aiConfigured(),
    provider: process.env.AI_PROVIDER || 'openai-compatible',
    baseUrl: cfg.baseUrl,
    model: cfg.model,
    maxTokens: cfg.maxTokens,
    streaming: true,
  };
}

export function normalizeMessages(input: unknown, system?: string): ChatMessage[] {
  if (!Array.isArray(input) || input.length === 0) {
    throw new AppError(400, 400, '缺少 messages');
  }
  const messages: ChatMessage[] = [];
  if (system) messages.push({ role: 'system', content: String(system) });
  for (const raw of input.slice(-50)) {
    const item = raw as { role?: unknown; content?: unknown };
    const role = item?.role;
    if (role !== 'system' && role !== 'user' && role !== 'assistant') {
      throw new AppError(400, 400, 'messages.role 只能是 system / user / assistant');
    }
    const content = typeof item.content === 'string' ? item.content : '';
    if (!content) throw new AppError(400, 400, 'messages.content 不能为空');
    messages.push({ role, content: content.slice(0, 32000) });
  }
  return messages;
}

function buildBody(messages: ChatMessage[], cfg: AiConfig, opts: ChatOptions, stream: boolean) {
  const body: Record<string, unknown> = {
    model: opts.model || cfg.model,
    messages,
    temperature: opts.temperature ?? 0.7,
    max_tokens: opts.maxTokens ?? cfg.maxTokens,
    stream,
  };
  if (opts.tools && opts.tools.length > 0) {
    body.tools = opts.tools;
    body.tool_choice = 'auto';
  }
  return JSON.stringify(body);
}

function requireConfigured(): AiConfig {
  if (!aiConfigured()) {
    throw new AppError(503, 503, `AI 服务未配置（设置 ${AI_ENV_HINT}）`);
  }
  return aiConfig();
}

async function requestCompletion(messages: ChatMessage[], cfg: AiConfig, opts: ChatOptions, stream: boolean) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), opts.timeoutMs ?? cfg.timeoutMs);
  const res = await fetch(`${cfg.baseUrl}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${cfg.apiKey}`,
    },
    body: buildBody(messages, cfg, opts, stream),
    signal: controller.signal,
  }).catch((err: Error) => {
    clearTimeout(timeout);
    throw new AppError(502, 502, `AI 服务请求失败: ${err.message}`);
  });
  if (!res.ok) {
    clearTimeout(timeout);
    const text = await res.text().catch(() => '');
    throw new AppError(502, 502, `AI 服务返回 ${res.status}: ${text.slice(0, 300)}`);
  }
  return { res, clear: () => clearTimeout(timeout) };
}

function resolveConfig(opts: ChatOptions): AiConfig {
  const cfg = { ...requireConfigured() };
  if (opts.baseUrl) cfg.baseUrl = opts.baseUrl.replace(/\/+$/, '');
  if (opts.apiKey) cfg.apiKey = opts.apiKey;
  if (opts.model) cfg.model = opts.model;
  return cfg;
}

export async function chat(messages: ChatMessage[], opts: ChatOptions = {}): Promise<ChatResult> {
  const cfg = resolveConfig(opts);
  const { res, clear } = await requestCompletion(messages, cfg, opts, false);
  try {
    const json = (await res.json()) as {
      model?: string;
      choices?: Array<{
        message?: {
          content?: string;
          reasoning_content?: string;
          reasoning?: string;
          tool_calls?: Array<{ id?: string; function?: { name?: string; arguments?: string } }>;
        };
        finish_reason?: string;
      }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
    };
    const choice = json.choices?.[0];
    const message = choice?.message;
    return {
      content: String(message?.content || ''),
      reasoning: String(message?.reasoning_content || message?.reasoning || ''),
      toolCalls: (message?.tool_calls || []).map((call, i) => ({
        id: String(call.id || `call_${i}`),
        name: String(call.function?.name || ''),
        arguments: String(call.function?.arguments || '{}'),
      })),
      model: String(json.model || opts.model || cfg.model),
      finishReason: choice?.finish_reason || null,
      usage: json.usage
        ? {
            promptTokens: Number(json.usage.prompt_tokens) || 0,
            completionTokens: Number(json.usage.completion_tokens) || 0,
            totalTokens: Number(json.usage.total_tokens) || 0,
          }
        : null,
    };
  } finally {
    clear();
  }
}

export interface StreamDelta {
  content?: string;
  reasoning?: string;
  toolCalls?: Array<{ id: string; name: string; arguments: string }>;
}

/** Streams content and reasoning deltas from an OpenAI-compatible SSE response. */
export async function* chatStream(
  messages: ChatMessage[],
  opts: ChatOptions = {},
): AsyncGenerator<StreamDelta> {
  const cfg = resolveConfig(opts);
  const { res, clear } = await requestCompletion(messages, cfg, opts, true);
  const decoder = new TextDecoder();
  let buffer = '';
  const toolCalls: Array<{ id: string; name: string; arguments: string }> = [];
  try {
    const body = res.body;
    if (!body) return;
    for await (const chunk of body as unknown as AsyncIterable<Uint8Array>) {
      buffer += decoder.decode(chunk, { stream: true });
      let index = buffer.indexOf('\n');
      while (index >= 0) {
        const line = buffer.slice(0, index).trim();
        buffer = buffer.slice(index + 1);
        if (line.startsWith('data:')) {
          const payload = line.slice(5).trim();
          if (payload === '[DONE]') {
            if (toolCalls.length) yield { toolCalls };
            return;
          }
          try {
            const parsed = JSON.parse(payload) as {
              choices?: Array<{
                delta?: {
                  content?: string;
                  reasoning_content?: string;
                  reasoning?: string;
                  tool_calls?: Array<{
                    index?: number;
                    id?: string;
                    function?: { name?: string; arguments?: string };
                  }>;
                };
              }>;
            };
            const delta = parsed.choices?.[0]?.delta;
            const reasoning = delta?.reasoning_content ?? delta?.reasoning;
            if (reasoning) yield { reasoning };
            if (delta?.content) yield { content: delta.content };
            for (const part of delta?.tool_calls || []) {
              const slot = part.index ?? toolCalls.length;
              if (!toolCalls[slot]) toolCalls[slot] = { id: part.id || `call_${slot}`, name: '', arguments: '' };
              if (part.id) toolCalls[slot].id = part.id;
              if (part.function?.name) toolCalls[slot].name += part.function.name;
              if (part.function?.arguments) toolCalls[slot].arguments += part.function.arguments;
            }
          } catch {
            /* ignore malformed keep-alive chunks */
          }
        }
        index = buffer.indexOf('\n');
      }
    }
    if (toolCalls.length) yield { toolCalls };
  } finally {
    clear();
  }
}
