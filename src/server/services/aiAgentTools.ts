import { Pool } from 'pg';
import { generateImage } from './imageGen';
import { publishAiFile, publishAiFileBuffer, readSharedFileBuffer } from './aiTools';
import { runAsr, runOcr } from './aiAddons';
import { searchWiki } from './aiWiki';
import { createMemoryProposal } from './aiMemoryApprovals';
import { ownerKey } from './aiConversations';
import { generatePresentation } from './presenter';
import { listWorkspace, readWorkspace, writeWorkspace, writeWorkspaceBuffer } from './aiWorkspace';
import { buildDocx, buildXlsx } from './aiDocs';
import { createHostAction } from './aiHostActions';
import { getSettings } from './aiSettings';

/**
 * Function-calling surface the chat model uses to drive the other local agents
 * (DeepPresenter for decks, MOSS-Image for pictures) through the shared
 * workspace.
 */
export const AGENT_TOOLS = [
  {
    type: 'function',
    function: {
      name: 'generate_image',
      description: '调用 MOSS-Image 子代理生成图片，保存到用户文件区与共享工作区。',
      parameters: {
        type: 'object',
        properties: {
          prompt: { type: 'string', description: '英文提示词：主体 + 细节 + 风格 + 光线 + 构图 + 画质' },
          width: { type: 'integer', description: '宽，默认 512' },
          height: { type: 'integer', description: '高，默认 512' },
          steps: { type: 'integer', description: '采样步数，默认 20，越大越慢' },
        },
        required: ['prompt'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'make_presentation',
      description: '调用 DeepPresenter 子代理生成 PPTX 演示文稿。',
      parameters: {
        type: 'object',
        properties: {
          prompt: { type: 'string', description: '主题、受众、页数和必须覆盖的要点' },
          pages: { type: 'string', description: '页数' },
          language: { type: 'string', enum: ['zh', 'en'] },
        },
        required: ['prompt'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'save_file',
      description: '把一段文本（Markdown/HTML/SVG/CSV/代码等）存成用户的文件，直接出现在对话里可预览/下载。',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: '文件名，带扩展名，如 report.md、chart.svg、page.html' },
          content: { type: 'string' },
        },
        required: ['name', 'content'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'search_memory',
      description: '检索长期记忆：公共知识库（管理员维护）和个人记忆（当前用户）。',
      parameters: {
        type: 'object',
        properties: { query: { type: 'string' } },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'propose_memory',
      description: '提议把一条记忆写入当前用户的个人知识库（需要用户在对话框中确认后才会保存）。',
      parameters: {
        type: 'object',
        properties: { title: { type: 'string' }, content: { type: 'string' } },
        required: ['title', 'content'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'ocr_image',
      description: '用 Unlimited-OCR 识别图片或扫描件里的文字（按需加载模型）。',
      parameters: {
        type: 'object',
        properties: { file_id: { type: 'string', description: '用户在文件列表里的图片文件 id' } },
        required: ['file_id'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'transcribe_audio',
      description: '用 Qwen3-ASR 把音频文件转成文字（按需加载模型）。',
      parameters: {
        type: 'object',
        properties: { file_id: { type: 'string', description: '音频文件的 id' } },
        required: ['file_id'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_workspace',
      description: '列出共享工作区里的文件。',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'read_workspace',
      description: '读取共享工作区里的一个文本文件。',
      parameters: {
        type: 'object',
        properties: { name: { type: 'string' } },
        required: ['name'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'write_workspace',
      description: '把文本写入共享工作区，其他子代理能读到。',
      parameters: {
        type: 'object',
        properties: { name: { type: 'string' }, content: { type: 'string' } },
        required: ['name', 'content'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'create_word_document',
      description: '生成 Word 文档（.docx），保存为用户文件并写入共享工作区。',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: '文件名，以 .docx 结尾' },
          title: { type: 'string' },
          subtitle: { type: 'string' },
          sections: {
            type: 'array',
            description: '章节列表：heading / paragraphs / bullets / table',
            items: {
              type: 'object',
              properties: {
                heading: { type: 'string' },
                paragraphs: { type: 'array', items: { type: 'string' } },
                bullets: { type: 'array', items: { type: 'string' } },
                table: {
                  type: 'object',
                  properties: {
                    headers: { type: 'array', items: { type: 'string' } },
                    rows: { type: 'array', items: { type: 'array', items: {} } },
                  },
                },
              },
            },
          },
        },
        required: ['name'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'create_spreadsheet',
      description: '生成 Excel 表格（.xlsx），保存为用户文件并写入共享工作区。',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: '文件名，以 .xlsx 结尾' },
          sheets: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                name: { type: 'string' },
                headers: { type: 'array', items: { type: 'string' } },
                rows: { type: 'array', items: { type: 'array', items: {} } },
              },
            },
          },
        },
        required: ['name', 'sheets'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_hosts',
      description: '列出用户可用的主机（id、名称、IP），用于后续 host_exec 操作。',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'host_exec',
      description:
        '在指定主机上执行一条 shell 命令。每次执行都必须先由用户在弹出的授权卡片上确认，未经允许不会执行；用户收起权限时会直接拒绝。',
      parameters: {
        type: 'object',
        properties: {
          host_id: { type: 'string', description: '主机 id（来自 list_hosts）' },
          command: { type: 'string', description: '要执行的 shell 命令' },
          purpose: { type: 'string', description: '一句话说明为什么要执行这条命令' },
        },
        required: ['host_id', 'command'],
      },
    },
  },
];

export interface AgentToolResult {
  text: string;
  file?: unknown;
  proposal?: { id: string; title: string; content: string };
  hostAction?: { id: string; hostName: string; hostIp: string; command: string; purpose: string };
}

export async function runAgentTool(pool: Pool, user: any, name: string, args: any): Promise<AgentToolResult> {
  switch (name) {
    case 'generate_image': {
      const result = await generateImage(pool, user, {
        prompt: String(args?.prompt || ''),
        width: args?.width,
        height: args?.height,
        steps: args?.steps,
      });
      const file = result.file as any;
      const saved = writeWorkspaceBuffer(String(file?.originalName || 'image.png'), result.buffer);
      return {
        text: JSON.stringify({ ok: true, file: file?.originalName, bytes: result.bytes, workspace: saved.name }),
        file,
      };
    }
    case 'make_presentation': {
      const result = await generatePresentation(pool, user, {
        prompt: String(args?.prompt || ''),
        pages: args?.pages ? String(args.pages) : undefined,
        language: args?.language === 'en' ? 'en' : 'zh',
      });
      const file = result.file as any;
      const saved = writeWorkspaceBuffer(String(file?.originalName || 'deck.pptx'), result.buffer);
      return {
        text: JSON.stringify({ ok: true, file: file?.originalName, bytes: result.bytes, workspace: saved.name }),
        file,
      };
    }
    case 'save_file': {
      const file = await publishAiFile(pool, user, {
        name: String(args?.name || 'output.txt'),
        content: String(args?.content ?? ''),
      });
      const name = (file as any)?.originalName || String(args?.name || 'output.txt');
      writeWorkspace(name, String(args?.content ?? ''));
      return { text: JSON.stringify({ ok: true, file: name }), file };
    }
    case 'search_memory': {
      const hits = await searchWiki(pool, ownerKey(user), String(args?.query || ''), { publicLimit: 5, personalLimit: 5 });
      return { text: JSON.stringify({ ok: true, hits }) };
    }
    case 'propose_memory': {
      const proposal = createMemoryProposal(ownerKey(user), String(args?.title || ''), String(args?.content || ''));
      return { text: JSON.stringify({ ok: true, status: 'pending_user_approval', id: proposal.id }), proposal };
    }
    case 'ocr_image': {
      const { buffer } = await readSharedFileBuffer(pool, user, String(args?.file_id || ''));
      return { text: JSON.stringify({ ok: true, text: await runOcr(buffer) }) };
    }
    case 'transcribe_audio': {
      const { name, buffer } = await readSharedFileBuffer(pool, user, String(args?.file_id || ''));
      return { text: JSON.stringify({ ok: true, text: await runAsr(buffer, name) }) };
    }
    case 'create_word_document': {
      const name = String(args?.name || 'document.docx');
      const buffer = await buildDocx({
        title: args?.title ? String(args.title) : undefined,
        subtitle: args?.subtitle ? String(args.subtitle) : undefined,
        sections: Array.isArray(args?.sections) ? args.sections : [],
      });
      const file = await publishAiFileBuffer(pool, user, { name, buffer });
      const saved = writeWorkspaceBuffer(name, buffer);
      return { text: JSON.stringify({ ok: true, file: name, bytes: buffer.length, workspace: saved.name }), file };
    }
    case 'create_spreadsheet': {
      const name = String(args?.name || 'sheet.xlsx');
      const buffer = buildXlsx(Array.isArray(args?.sheets) ? args.sheets : []);
      const file = await publishAiFileBuffer(pool, user, { name, buffer });
      const saved = writeWorkspaceBuffer(name, buffer);
      return { text: JSON.stringify({ ok: true, file: name, bytes: buffer.length, workspace: saved.name }), file };
    }
    case 'list_hosts': {
      const result = await pool.query(
        'SELECT id, name, ip, ssh_port, ssh_username FROM hosts WHERE deleted_at IS NULL ORDER BY name LIMIT 50',
      );
      return { text: JSON.stringify({ ok: true, hosts: result.rows }) };
    }
    case 'host_exec': {
      const settings = await getSettings(pool, ownerKey(user));
      if (settings.hostAccess && settings.hostAccess.enabled === false) {
        return { text: JSON.stringify({ ok: false, error: '用户已收回主机操作权限，请先在 AI 设置里重新开启' }) };
      }
      const hostResult = await pool.query(
        'SELECT id, name, ip FROM hosts WHERE id = $1 AND deleted_at IS NULL',
        [String(args?.host_id || '')],
      );
      if (hostResult.rows.length === 0) return { text: JSON.stringify({ ok: false, error: '找不到这台主机' }) };
      const action = createHostAction(
        ownerKey(user),
        hostResult.rows[0],
        String(args?.command || ''),
        String(args?.purpose || ''),
      );
      return {
        text: JSON.stringify({ ok: true, status: 'pending_user_approval', actionId: action.id }),
        hostAction: {
          id: action.id,
          hostName: action.hostName,
          hostIp: action.hostIp,
          command: action.command,
          purpose: action.purpose,
        },
      };
    }
    case 'list_workspace':
    case 'list_files':
      return { text: JSON.stringify(listWorkspace()) };
    case 'read_workspace':
    case 'read_file':
      return { text: readWorkspace(String(args?.name || args?.path || '')) };
    case 'write_workspace':
    case 'write_file': {
      const out = writeWorkspace(String(args?.name || args?.path || ''), String(args?.content ?? ''));
      return { text: JSON.stringify({ ok: true, ...out }) };
    }
    default:
      return { text: JSON.stringify({ ok: false, error: `未知工具 ${name}` }) };
  }
}
