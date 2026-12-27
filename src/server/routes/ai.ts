import { Router, Request, Response, NextFunction } from 'express';
import { Pool } from 'pg';
import { AppError } from '../middleware/errorHandler';
import { createLogService } from '../services/logService';
import {
  buildAttachmentPrompt,
  consumeGrant,
  createApproval,
  execOnHost,
  guardCommand,
  listApprovals,
  loadSharedSnippets,
  publishAiFile,
  resolveApproval,
} from '../services/aiTools';
import {
  chat,
  chatStream,
  aiStatus,
  normalizeMessages,
  DEFAULT_SYSTEM_PROMPT,
  type ChatOptions,
} from '../services/aiChat';
import { generatePresentation, presenterAvailable } from '../services/presenter';
import { generateImage, imageAgentAvailable } from '../services/imageGen';
import { addonsAvailable } from '../services/aiAddons';
import { AGENT_TOOLS, runAgentTool } from '../services/aiAgentTools';
import {
  appendMessage,
  autoTitle,
  createConversation,
  deleteConversation,
  listConversations,
  listMessages,
  ownConversation,
  ownerKey,
} from '../services/aiConversations';
import { listWorkspace, readWorkspace, workspacePrompt } from '../services/aiWorkspace';
import { decideHostAction, getHostAction, listHostActions, revokeHostActions } from '../services/aiHostActions';
import { getSettings, saveSettings } from '../services/aiSettings';
import { addPersonalMemory, addPublicKnowledge, listWiki, memoryPrompt, searchWiki } from '../services/aiWiki';
import { listMemoryProposals, takeMemoryProposal } from '../services/aiMemoryApprovals';
import type { ChatMessage } from '../services/aiChat';

/**
 * AI assistant surface. Mounted behind the global /api/v1 auth middleware.
 *
 *   GET  /api/v1/ai/status                 → provider/config state
 *   POST /api/v1/ai/chat                   → chat, optional shared files + SSE stream
 *   POST /api/v1/ai/hosts/:hostId/access   → request host access (needs human approval)
 *   GET  /api/v1/ai/approvals              → pending approvals for the caller
 *   POST /api/v1/ai/approvals/:id          → { approve: boolean } → one-time grant
 *   POST /api/v1/ai/hosts/:hostId/exec     → run one command with a grant, logged
 */
export default function aiRouter(pool: Pool): Router {
  const router = Router();
  const logService = createLogService(pool);

  const caller = (req: Request) => (req as any).user || {};
  const callerId = (req: Request): string => String(caller(req).user_id || '');
  const callerIp = (req: Request): string => String(req.ip || req.socket.remoteAddress || '');

  router.get('/status', async (_req: Request, res: Response) => {
    res.json({
      code: 200,
      message: 'success',
      data: {
        ...aiStatus(),
        subAgents: { presenter: presenterAvailable(), image: await imageAgentAvailable(), addons: await addonsAvailable() },
      },
    });
  });

  // POST /api/v1/ai/image — delegate an image to the MOSS-Image sub-agent
  router.post('/image', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const imageSettings = await getSettings(pool, ownerKey(caller(req))).catch(() => ({}) as any);
      const activeImage = (imageSettings?.providers || []).find(
        (p: any) => p.id === imageSettings?.active?.image && p.kind === 'image',
      );
      const imageCfg = activeImage || imageSettings?.image || {};
      const result = await generateImage(pool, caller(req), {
        prompt: String(req.body?.prompt || ''),
        width: req.body?.width,
        height: req.body?.height,
        steps: req.body?.steps ?? imageCfg.steps,
        seed: req.body?.seed,
        guidance_scale: req.body?.guidance_scale,
        provider: imageCfg.provider,
        baseUrl: imageCfg.baseUrl,
        apiKey: imageCfg.apiKey,
        model: imageCfg.model,
      });
      await logService
        .log(
          'file_upload',
          'file',
          String((result.file as any).id || ''),
          { source: 'ai', subAgent: 'moss-image', bytes: result.bytes },
          callerIp(req),
        )
        .catch(() => {});
      res.status(201).json({ code: 200, message: 'success', data: result.file });
    } catch (err) {
      next(err);
    }
  });

  // POST /api/v1/ai/present — delegate a deck to the DeepPresenter sub-agent
  router.post('/present', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const result = await generatePresentation(pool, caller(req), {
        prompt: String(req.body?.prompt || ''),
        pages: req.body?.pages ? String(req.body.pages) : undefined,
        language: req.body?.language === 'en' ? 'en' : 'zh',
      });
      await logService
        .log(
          'file_upload',
          'file',
          String((result.file as any).id || ''),
          { source: 'ai', subAgent: 'deeppresenter', bytes: result.bytes },
          callerIp(req),
        )
        .catch(() => {});
      res.status(201).json({ code: 200, message: 'success', data: result.file });
    } catch (err) {
      next(err);
    }
  });

  // ── long-term memory wiki ────────────────────────────────────────────────
  router.get('/wiki', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const owner = ownerKey(caller(req));
      const q = String(req.query.q || '').trim();
      if (q) {
        res.json({
          code: 200,
          message: 'success',
          data: { hits: await searchWiki(pool, owner, q, { publicLimit: 10, personalLimit: 10 }) },
        });
      } else {
        res.json({ code: 200, message: 'success', data: await listWiki(pool, owner) });
      }
    } catch (err) {
      next(err);
    }
  });

  router.post('/wiki/public', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const user = caller(req);
      if (user.role !== 'sudo') throw new AppError(403, 403, '只有管理员可以维护公共知识库');
      const row = await addPublicKnowledge(pool, String(user.username || user.user_id || 'admin'), {
        title: String(req.body?.title || ''),
        content: String(req.body?.content || ''),
        source: req.body?.source ? String(req.body.source) : undefined,
      });
      res.status(201).json({ code: 200, message: 'success', data: row });
    } catch (err) {
      next(err);
    }
  });

  router.post('/wiki/personal', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const row = await addPersonalMemory(pool, ownerKey(caller(req)), {
        title: String(req.body?.title || ''),
        content: String(req.body?.content || ''),
        source: req.body?.source ? String(req.body.source) : 'user',
      });
      res.status(201).json({ code: 200, message: 'success', data: row });
    } catch (err) {
      next(err);
    }
  });

  router.get('/memory/proposals', async (req: Request, res: Response, next: NextFunction) => {
    try {
      res.json({ code: 200, message: 'success', data: listMemoryProposals(ownerKey(caller(req))) });
    } catch (err) {
      next(err);
    }
  });

  router.post('/memory/proposals/:id', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const owner = ownerKey(caller(req));
      const proposal = takeMemoryProposal(String(req.params.id), owner);
      if (!proposal) throw new AppError(404, 404, '这条记忆提案不存在或已处理');
      if (req.body?.approve === false) {
        res.json({ code: 200, message: 'success', data: { id: proposal.id, saved: false } });
        return;
      }
      const row = await addPersonalMemory(pool, owner, {
        title: proposal.title,
        content: proposal.content,
        source: 'ai-proposal',
      });
      res.json({ code: 200, message: 'success', data: { id: proposal.id, saved: true, row } });
    } catch (err) {
      next(err);
    }
  });

  // ── per-user model selection / external API ───────────────────────────────
  router.get('/settings', async (req: Request, res: Response, next: NextFunction) => {
    try {
      res.json({ code: 200, message: 'success', data: await getSettings(pool, ownerKey(caller(req))) });
    } catch (err) {
      next(err);
    }
  });

  router.put('/settings', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const body = (req.body || {}) as { chat?: unknown; image?: unknown };
      const saved = await saveSettings(pool, ownerKey(caller(req)), body as any);
      res.json({ code: 200, message: 'success', data: saved });
    } catch (err) {
      next(err);
    }
  });

  // ── per-user chat sessions ────────────────────────────────────────────────
  router.get('/conversations', async (req: Request, res: Response, next: NextFunction) => {
    try {
      res.json({ code: 200, message: 'success', data: await listConversations(pool, ownerKey(caller(req))) });
    } catch (err) {
      next(err);
    }
  });

  router.post('/conversations', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const row = await createConversation(pool, ownerKey(caller(req)), req.body?.title);
      res.status(201).json({ code: 200, message: 'success', data: row });
    } catch (err) {
      next(err);
    }
  });

  router.get('/conversations/:id', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const owner = ownerKey(caller(req));
      const conv = await ownConversation(pool, owner, String(req.params.id));
      if (!conv) throw new AppError(404, 404, '会话不存在');
      res.json({ code: 200, message: 'success', data: { ...conv, messages: await listMessages(pool, conv.id) } });
    } catch (err) {
      next(err);
    }
  });

  router.delete('/conversations/:id', async (req: Request, res: Response, next: NextFunction) => {
    try {
      await deleteConversation(pool, ownerKey(caller(req)), String(req.params.id));
      res.json({ code: 200, message: 'success', data: null });
    } catch (err) {
      next(err);
    }
  });

  router.post('/conversations/:id/rewind', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const owner = ownerKey(caller(req));
      const conv = await ownConversation(pool, owner, String(req.params.id));
      if (!conv) throw new AppError(404, 404, '会话不存在');
      await pool.query(
        `DELETE FROM ai_messages WHERE conversation_id = $1 AND id >= (
           SELECT COALESCE(MAX(id), 0) FROM ai_messages WHERE conversation_id = $1 AND role = 'user'
         )`,
        [conv.id],
      );
      res.json({ code: 200, message: 'success', data: await listMessages(pool, conv.id) });
    } catch (err) {
      next(err);
    }
  });

  router.post('/chat', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const body = (req.body || {}) as {
        messages?: unknown;
        system?: string;
        stream?: boolean;
        model?: string;
        temperature?: number;
        maxTokens?: number;
        attachments?: string[];
        conversationId?: string;
        tools?: boolean;
      };
      const user = caller(req);
      const snippets = Array.isArray(body.attachments) ? await loadSharedSnippets(pool, user, body.attachments) : [];
      const attachmentPrompt = buildAttachmentPrompt(snippets);
      const incoming = (body.messages as Array<{ role?: string; content?: string }>) || [];
      const lastUserText = [...incoming].reverse().find((m) => m.role === 'user')?.content || '';
      let memoryCtx = '';
      if (lastUserText) {
        const hits = await searchWiki(pool, ownerKey(user), lastUserText).catch(() => []);
        memoryCtx = memoryPrompt(hits);
      }
      const systemPrompt =
        [DEFAULT_SYSTEM_PROMPT, body.system, workspacePrompt(), memoryCtx, attachmentPrompt]
          .filter(Boolean)
          .join('\n\n') || undefined;

      const conv = body.conversationId ? await ownConversation(pool, ownerKey(user), body.conversationId) : null;
      let messages = normalizeMessages(body.messages, systemPrompt);
      if (conv) {
        const history = await listMessages(pool, conv.id);
        const tail = (body.messages as Array<{ role?: string; content?: string }>) || [];
        messages = normalizeMessages(
          [...history.filter((h) => h.content).map((h) => ({ role: h.role, content: h.content })), ...tail],
          systemPrompt,
        );
        const lastUser = [...tail].reverse().find((m) => m.role === 'user');
        if (lastUser?.content) {
          await appendMessage(pool, conv.id, 'user', String(lastUser.content));
          await autoTitle(pool, conv.id, String(lastUser.content));
        }
      }

      const opts: ChatOptions = {};
      if (typeof body.model === 'string' && body.model) opts.model = body.model;
      if (typeof body.temperature === 'number' && Number.isFinite(body.temperature)) {
        opts.temperature = Math.min(2, Math.max(0, body.temperature));
      }
      if (typeof body.maxTokens === 'number' && Number.isFinite(body.maxTokens)) {
        opts.maxTokens = Math.max(1, Math.floor(body.maxTokens));
      }
      const settings = await getSettings(pool, ownerKey(user)).catch(() => ({}) as any);
      const activeChat = (settings?.providers || []).find(
        (p: any) => p.id === settings?.active?.chat && p.kind === 'chat',
      );
      const chatCfg = activeChat || settings?.chat || {};
      if (chatCfg.baseUrl) opts.baseUrl = chatCfg.baseUrl;
      if (chatCfg.apiKey) opts.apiKey = chatCfg.apiKey;
      if (chatCfg.model) opts.model = chatCfg.model;

      await logService
        .log(
          'ssh_command',
          'system',
          null,
          {
            source: 'ai',
            action: 'chat',
            conversationId: conv?.id || null,
            attachments: snippets.map((s) => ({ id: s.fileId, name: s.name, truncated: s.truncated })),
          },
          callerIp(req),
        )
        .catch(() => {});

      const toolsEnabled = body.tools !== false;

      if (!body.stream) {
        const result = await chat(messages, opts);
        if (conv) await appendMessage(pool, conv.id, 'assistant', result.content, result.reasoning);
        res.json({ code: 200, message: 'success', data: { ...result, attachments: snippets.map((s) => s.name) } });
        return;
      }

      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('X-Accel-Buffering', 'no');
      res.flushHeaders?.();
      let answer = '';
      let thought = '';
      const working: ChatMessage[] = [...messages];
      try {
        for (let round = 0; round < 4; round++) {
          let content = '';
          let reasoning = '';
          let toolCalls: Array<{ id: string; name: string; arguments: string }> = [];
          for await (const delta of chatStream(working, { ...opts, tools: toolsEnabled ? AGENT_TOOLS : undefined })) {
            if (delta.reasoning) {
              reasoning += delta.reasoning;
              res.write(`data: ${JSON.stringify({ reasoning: delta.reasoning })}\n\n`);
            }
            if (delta.content) {
              content += delta.content;
              res.write(`data: ${JSON.stringify({ content: delta.content })}\n\n`);
            }
            if (delta.toolCalls) toolCalls = delta.toolCalls;
          }
          if (!toolCalls.length) {
            answer = content;
            thought = reasoning;
            break;
          }
          working.push({
            role: 'assistant',
            content,
            tool_calls: toolCalls.map((call) => ({
              id: call.id,
              type: 'function',
              function: { name: call.name, arguments: call.arguments },
            })),
          });
          for (const call of toolCalls) {
            res.write(`data: ${JSON.stringify({ tool: call.name, status: 'running' })}\n\n`);
            let out: string;
            try {
              const parsed = JSON.parse(call.arguments || '{}');
              const result = await runAgentTool(pool, user, call.name, parsed);
              out = result.text;
              if (result.file) res.write(`data: ${JSON.stringify({ file: result.file })}

`);
              if (result.proposal) res.write(`data: ${JSON.stringify({ memory: result.proposal })}

`);
              if (result.hostAction) res.write(`data: ${JSON.stringify({ hostAction: result.hostAction })}

`);
            } catch (err) {
              out = JSON.stringify({ ok: false, error: (err as Error).message });
            }
            working.push({ role: 'tool', tool_call_id: call.id, content: out });
            res.write(`data: ${JSON.stringify({ tool: call.name, status: 'done' })}\n\n`);
          }
        }
        res.write('data: [DONE]\n\n');
        res.end();
        if (conv && answer) await appendMessage(pool, conv.id, 'assistant', answer, thought);
      } catch (err: unknown) {
        const message = err instanceof AppError ? err.message : (err as Error).message;
        res.write(`data: ${JSON.stringify({ error: message })}\n\n`);
        res.end();
      }
    } catch (err) {
      next(err);
    }
  });

  // POST /api/v1/ai/files — store model output as a private file (owner only)
  router.post('/files', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const file = await publishAiFile(pool, caller(req), {
        name: req.body?.name,
        content: String(req.body?.content || ''),
      });
      await logService
        .log(
          'file_upload',
          'file',
          String((file as any).id || ''),
          { source: 'ai', name: (file as any).originalName },
          callerIp(req),
        )
        .catch(() => {});
      res.status(201).json({ code: 200, message: 'success', data: file });
    } catch (err) {
      next(err);
    }
  });

  router.post('/hosts/:hostId/access', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const host = await pool.query('SELECT id, name, ip FROM hosts WHERE id = $1 AND deleted_at IS NULL', [
        req.params.hostId,
      ]);
      if (host.rows.length === 0) throw new AppError(404, 404, '主机不存在');
      const approval = createApproval(callerId(req), host.rows[0], String(req.body?.purpose || ''));
      res.json({ code: 200, message: 'success', data: approval });
    } catch (err) {
      next(err);
    }
  });

  router.get('/approvals', (req: Request, res: Response) => {
    res.json({ code: 200, message: 'success', data: listApprovals(callerId(req)) });
  });

  router.post('/approvals/:id', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const approve = !!req.body?.approve;
      const result = resolveApproval(req.params.id, callerId(req), approve);
      await logService
        .log(
          approve ? 'ssh_command' : 'ssh_blocked',
          'host',
          result.approval.hostId,
          {
            source: 'ai',
            action: approve ? 'host_access_approved' : 'host_access_denied',
            purpose: result.approval.purpose,
          },
          callerIp(req),
        )
        .catch(() => {});
      res.json({
        code: 200,
        message: 'success',
        data: {
          approval: result.approval,
          grant: result.grant,
        },
      });
    } catch (err) {
      next(err);
    }
  });

  router.post('/hosts/:hostId/exec', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const command = String(req.body?.command || '');
      const grantId = String(req.body?.grantId || '');
      guardCommand(command);
      consumeGrant(grantId, req.params.hostId, callerId(req));

      const hostResult = await pool.query(
        'SELECT id, name, ip, ssh_port, ssh_username, ssh_password FROM hosts WHERE id = $1 AND deleted_at IS NULL',
        [req.params.hostId],
      );
      if (hostResult.rows.length === 0) throw new AppError(404, 404, '主机不存在');
      const host = hostResult.rows[0];

      try {
        const result = await execOnHost(host, command);
        await logService
          .log('ssh_command', 'host', host.id, { source: 'ai', command, exitCode: result.code }, callerIp(req))
          .catch(() => {});
        res.json({ code: 200, message: 'success', data: result });
      } catch (err) {
        await logService
          .log('ssh_blocked', 'host', host.id, { source: 'ai', command, error: (err as Error).message }, callerIp(req))
          .catch(() => {});
        throw err;
      }
    } catch (err) {
      next(err);
    }
  });

  router.get('/host-actions', (req: Request, res: Response) => {
    res.json({ code: 200, message: 'success', data: listHostActions(ownerKey(caller(req))) });
  });

  router.get('/host-actions/:id', (req: Request, res: Response, next: NextFunction) => {
    const owner = ownerKey(caller(req));
    const action = getHostAction(owner, String(req.params.id));
    if (!action) return next(new AppError(404, 404, '这条主机操作不存在或已过期'));
    return res.json({ code: 200, message: 'success', data: action });
  });

  router.post('/host-actions/:id', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const owner = ownerKey(caller(req));
      const approve = !!req.body?.approve;
      const action = await decideHostAction(pool, owner, String(req.params.id), approve);
      await logService
        .log(
          approve ? 'ssh_command' : 'ssh_blocked',
          'host',
          action.hostId,
          {
            source: 'ai',
            action: approve ? 'host_exec_approved' : 'host_exec_denied',
            command: action.command,
            purpose: action.purpose,
            exitCode: action.result?.code ?? null,
          },
          callerIp(req),
        )
        .catch(() => {});
      res.json({ code: 200, message: 'success', data: action });
    } catch (err) {
      next(err);
    }
  });

  router.post('/host-access/revoke', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const owner = ownerKey(caller(req));
      const removed = revokeHostActions(owner);
      const current = await getSettings(pool, owner);
      await saveSettings(pool, owner, { ...current, hostAccess: { enabled: !!req.body?.enabled } });
      res.json({ code: 200, message: 'success', data: { removed, enabled: !!req.body?.enabled } });
    } catch (err) {
      next(err);
    }
  });

  router.get('/workspace', (req: Request, res: Response) => {
    res.json({ code: 200, message: 'success', data: listWorkspace() });
  });

  router.get('/workspace/:name', (req: Request, res: Response, next: NextFunction) => {
    try {
      const content = readWorkspace(decodeURIComponent(String(req.params.name)));
      res.json({ code: 200, message: 'success', data: { name: String(req.params.name), content } });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
