import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Badge,
  Button,
  Dropdown,
  MessageBar,
  MessageBarBody,
  Option,
  Spinner,
  Text,
  Textarea,
  makeStyles,
  tokens,
} from '@fluentui/react-components';
import {
  ChevronLeftRegular,
  DocumentAddRegular,
  EyeRegular,
  LockClosedRegular,
  LockOpenRegular,
  SendRegular,
  ShieldKeyholeRegular,
} from '@fluentui/react-icons';
import { del, get, post, postStream, put, uploadFile, type StreamDelta } from '../../api/client';
import { PreviewModal } from '../File/PreviewModal';
import { renderMarkdown } from '../../lib/markdown';
import type { FileItem } from '../../../shared/types';

interface HostActionCard {
  id: string;
  hostName: string;
  hostIp: string;
  command: string;
  purpose?: string;
  status?: string;
  error?: string;
  result?: { stdout: string; stderr: string; code: number | null };
}

interface WorkspaceFile {
  name: string;
  size: number;
  modifiedAt: string;
}

interface ChatItem {
  role: 'user' | 'assistant';
  content: string;
  reasoning?: string;
  artifacts?: FileItem[];
  steps?: string[];
}

interface Conversation {
  id: string;
  title: string;
}

interface ModelProvider {
  id: string;
  label: string;
  kind: 'chat' | 'image';
  baseUrl?: string;
  apiKey?: string;
  model?: string;
  provider?: 'local' | 'openai';
}

interface AiSettings {
  hostAccess?: { enabled: boolean };
  chat?: { baseUrl?: string; apiKey?: string; model?: string };
  image?: { provider?: 'local' | 'openai'; baseUrl?: string; apiKey?: string; model?: string; steps?: number };
  providers?: ModelProvider[];
  active?: { chat?: string; image?: string };
}

interface StoredMessage {
  id: number;
  role: 'user' | 'assistant';
  content: string;
  reasoning?: string | null;
}

interface FileOption {
  id: string;
  originalName: string;
}

interface HostOption {
  id: string;
  name: string;
  ip: string;
}

interface Approval {
  id: string;
  hostId: string;
  hostName: string;
  hostIp: string;
  purpose: string;
}

const useStyles = makeStyles({
  edge: {
    position: 'fixed',
    right: 0,
    top: '42%',
    transform: 'translateY(-50%)',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: '22px',
    height: '64px',
    padding: 0,
    border: `1px solid ${tokens.colorNeutralStroke1}`,
    borderRight: 'none',
    borderRadius: '8px 0 0 8px',
    backgroundColor: tokens.colorNeutralBackground1,
    color: tokens.colorNeutralForeground2,
    cursor: 'pointer',
    zIndex: 940,
    boxShadow: tokens.shadow4,
  },
  panel: {
    position: 'fixed',
    top: 0,
    right: 0,
    bottom: 0,
    width: '400px',
    maxWidth: '92vw',
    display: 'flex',
    flexDirection: 'column',
    backgroundColor: tokens.colorNeutralBackground1,
    borderLeft: `1px solid ${tokens.colorNeutralStroke1}`,
    boxShadow: tokens.shadow64,
    zIndex: 950,
    transform: 'translateX(100%)',
    transition: 'transform 240ms cubic-bezier(0.2, 0, 0, 1)',
    pointerEvents: 'none',
  },
  panelOpen: {
    transform: 'translateX(0)',
    pointerEvents: 'auto',
  },
  head: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: '10px 12px',
    borderBottom: `1px solid ${tokens.colorNeutralStroke2}`,
    gap: '8px',
  },
  body: {
    flex: 1,
    overflowY: 'auto',
    padding: '12px',
    display: 'flex',
    flexDirection: 'column',
    gap: '10px',
    fontSize: '13px',
    lineHeight: 1.55,
  },
  msg: {
    padding: '8px 10px',
    borderRadius: '8px',
    whiteSpace: 'pre-wrap',
    wordBreak: 'break-word',
    overflowWrap: 'anywhere',
    minWidth: 0,
    maxWidth: '100%',
    boxSizing: 'border-box',
    display: 'flex',
    flexDirection: 'column',
    gap: '6px',
  },
  user: {
    alignSelf: 'flex-end',
    maxWidth: '88%',
    backgroundColor: tokens.colorBrandBackground,
    color: tokens.colorNeutralForegroundOnBrand,
  },
  bot: { alignSelf: 'flex-start', maxWidth: '96%', backgroundColor: tokens.colorNeutralBackground3 },
  tools: {
    padding: '10px 12px',
    display: 'flex',
    flexDirection: 'column',
    gap: '8px',
    borderTop: `1px solid ${tokens.colorNeutralStroke2}`,
  },
  row: { display: 'flex', gap: '6px', alignItems: 'center', flexWrap: 'wrap' },
  grow: { flex: 1, minWidth: 0 },
  approval: {
    padding: '8px',
    borderRadius: '6px',
    border: `1px solid ${tokens.colorPaletteDarkOrangeBorder1}`,
    backgroundColor: tokens.colorPaletteYellowBackground1,
    display: 'flex',
    flexDirection: 'column',
    gap: '6px',
  },
  composer: {
    display: 'flex',
    gap: '8px',
    padding: '10px 12px',
    borderTop: `1px solid ${tokens.colorNeutralStroke2}`,
    alignItems: 'flex-end',
  },
  hint: { color: tokens.colorNeutralForeground3, fontSize: '12px' },
  md: {
    '& p': { margin: '0 0 6px' },
    '& pre': {
      margin: '6px 0',
      padding: '8px',
      borderRadius: '6px',
      backgroundColor: tokens.colorNeutralBackground3,
      overflowX: 'auto',
      fontSize: '12px',
    },
    '& code': { fontSize: '12px' },
    '& ul, & ol': { margin: '4px 0', paddingLeft: '20px' },
    '& h1, & h2, & h3, & h4': { margin: '8px 0 4px', fontSize: '14px' },
    '& blockquote': { margin: '6px 0', paddingLeft: '8px', borderLeft: `2px solid ${tokens.colorNeutralStroke2}` },
    '& a': { color: tokens.colorBrandForeground1 },
    '& table': { borderCollapse: 'collapse', margin: '6px 0', fontSize: '12px' },
    '& th, & td': { border: `1px solid ${tokens.colorNeutralStroke2}`, padding: '2px 6px', textAlign: 'left' },
  },
  reasoning: {
    fontSize: '12px',
    color: tokens.colorNeutralForeground3,
    borderLeft: `2px solid ${tokens.colorNeutralStroke2}`,
    paddingLeft: '8px',
    whiteSpace: 'pre-wrap',
  },
  reasoningBody: { marginTop: '4px' },
  field: {
    padding: '4px 6px',
    borderRadius: '4px',
    border: `1px solid ${tokens.colorNeutralStroke1}`,
    fontSize: '12px',
    width: '100%',
    boxSizing: 'border-box',
    background: tokens.colorNeutralBackground1,
    color: tokens.colorNeutralForeground1,
  },
  convDrop: {
    '& button': { whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' },
    '& button span': { whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' },
  },
  settings: {
    display: 'flex',
    flexDirection: 'column',
    gap: '6px',
    padding: '8px',
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    borderRadius: '6px',
    fontSize: '12px',
  },
  summary: { cursor: 'pointer', userSelect: 'none' },
  artifact: {
    display: 'flex',
    gap: '6px',
    alignItems: 'center',
    flexWrap: 'wrap',
    minWidth: 0,
    maxWidth: '100%',
    paddingTop: '4px',
    borderTop: `1px dashed ${tokens.colorNeutralStroke2}`,
  },
});

export function AIChatPanel() {
  const s = useStyles();
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<ChatItem[]>([]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [files, setFiles] = useState<FileOption[]>([]);
  const [attachments, setAttachments] = useState<FileOption[]>([]);
  const [hosts, setHosts] = useState<HostOption[]>([]);
  const [host, setHost] = useState<HostOption | null>(null);
  const [approval, setApproval] = useState<Approval | null>(null);
  const [grantId, setGrantId] = useState('');
  const [command, setCommand] = useState('');
  const [preview, setPreview] = useState<FileItem | null>(null);
  const [convos, setConvos] = useState<Conversation[]>([]);
  const [convId, setConvId] = useState('');
  const [toolNote, setToolNote] = useState('');
  const [showSettings, setShowSettings] = useState(false);
  const [settings, setSettings] = useState<AiSettings>({});
  const [newProvider, setNewProvider] = useState<{
    label: string;
    kind: 'chat' | 'image';
    baseUrl: string;
    model: string;
    apiKey: string;
  }>({ label: '', kind: 'chat', baseUrl: '', model: '', apiKey: '' });
  const [proposals, setProposals] = useState<{ id: string; title: string; content: string }[]>([]);
  const [hostActions, setHostActions] = useState<HostActionCard[]>([]);
  const [workspaceOpen, setWorkspaceOpen] = useState(false);
  const [workspaceFiles, setWorkspaceFiles] = useState<WorkspaceFile[]>([]);
  const [workspacePreview, setWorkspacePreview] = useState<{ name: string; content: string } | null>(null);
  const [hostAccessOn, setHostAccessOn] = useState(true);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    document.body.classList.toggle('ai-open', open);
    return () => document.body.classList.remove('ai-open');
  }, [open]);

  useEffect(() => {
    if (!open) return;
    get<FileOption[]>('/files')
      .then((d) => setFiles((d || []).slice(0, 200)))
      .catch(() => {});
    get<HostOption[]>('/hosts')
      .then((d) => setHosts((d || []).slice(0, 200)))
      .catch(() => {});
    get<Conversation[]>('/ai/conversations')
      .then((d) => setConvos(d || []))
      .catch(() => {});
    get<AiSettings>('/ai/settings')
      .then((d) => {
        setSettings(d || {});
        setHostAccessOn(d?.hostAccess?.enabled !== false);
      })
      .catch(() => {});
    get<HostActionCard[]>('/ai/host-actions')
      .then((d) => setHostActions((d || []).filter((a) => a.status === 'pending')))
      .catch(() => {});
  }, [open]);

  const saveSettings = async () => {
    try {
      const saved = await put<AiSettings>('/ai/settings', settings);
      setSettings(saved || settings);
      setError('');
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存设置失败');
    }
  };

  const decideMemory = async (id: string, approve: boolean) => {
    try {
      await post(`/ai/memory/proposals/${id}`, { approve });
      setProposals((prev) => prev.filter((p) => p.id !== id));
      if (approve) {
        setItems((prev) => [...prev, { role: 'assistant', content: '已记住这条记忆。' }]);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '处理记忆提案失败');
    }
  };

  const loadWorkspace = async () => {
    try {
      setWorkspaceFiles((await get<WorkspaceFile[]>('/ai/workspace')) || []);
    } catch (err) {
      setError(err instanceof Error ? err.message : '读取工作区失败');
    }
  };

  const openWorkspaceFile = async (name: string) => {
    try {
      setWorkspacePreview(await get<{ name: string; content: string }>(`/ai/workspace/${encodeURIComponent(name)}`));
    } catch (err) {
      setError(err instanceof Error ? err.message : '读取文件失败');
    }
  };

  const decideHostAction = async (id: string, approve: boolean) => {
    try {
      const result = await post<HostActionCard>(`/ai/host-actions/${id}`, { approve });
      setHostActions((prev) => prev.filter((a) => a.id !== id));
      if (!approve) {
        setItems((prev) => [...prev, { role: 'assistant', content: '已拒绝这条主机命令。' }]);
        return;
      }
      const out = result.result;
      const tail = out ? (out.stdout || '') + (out.stderr ? '\n[stderr] ' + out.stderr : '') : result.error || '执行失败';
      const body = '$ ' + result.command + '\n退出码 ' + (out?.code ?? '?') + '\n' + tail;
      setItems((prev) => [...prev, { role: 'assistant', content: body.slice(0, 4000) }]);
    } catch (err) {
      setError(err instanceof Error ? err.message : '处理主机操作失败');
    }
  };

  const setHostAccess = async (enabled: boolean) => {
    try {
      await post('/ai/host-access/revoke', { enabled });
      setHostAccessOn(enabled);
      if (!enabled) setHostActions([]);
    } catch (err) {
      setError(err instanceof Error ? err.message : '更新主机权限失败');
    }
  };

  const rewind = async () => {
    if (!convId) return;
    try {
      const messages = await post<StoredMessage[]>(`/ai/conversations/${convId}/rewind`, {});
      setItems((messages || []).map((m) => ({ role: m.role, content: m.content, reasoning: m.reasoning || '' })));
    } catch (err) {
      setError(err instanceof Error ? err.message : '撤回失败');
    }
  };

  const openConversation = async (id: string) => {
    if (!id) return;
    setConvId(id);
    setError('');
    try {
      const data = await get<{ id: string; messages: StoredMessage[] }>(`/ai/conversations/${id}`);
      setItems(
        (data.messages || []).map((m) => ({
          role: m.role,
          content: m.content,
          reasoning: m.reasoning || '',
        })),
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载会话失败');
    }
  };

  const newConversation = async () => {
    setError('');
    try {
      const row = await post<Conversation>('/ai/conversations', {});
      setConvos((prev) => [row, ...prev]);
      setConvId(row.id);
      setItems([]);
    } catch (err) {
      setError(err instanceof Error ? err.message : '新建会话失败');
    }
  };

  const removeConversation = async (id: string) => {
    try {
      await del(`/ai/conversations/${id}`);
      setConvos((prev) => prev.filter((c) => c.id !== id));
      if (convId === id) {
        setConvId('');
        setItems([]);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '删除会话失败');
    }
  };

  useEffect(() => {
    if (listRef.current) listRef.current.scrollTop = listRef.current.scrollHeight;
  }, [items]);

  const selectedNames = useMemo(() => attachments.map((a) => a.originalName).join('、'), [attachments]);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const uploadAttachments = async (picked: FileList | null) => {
    if (!picked || picked.length === 0) return;
    setError('');
    for (const file of Array.from(picked).slice(0, 5)) {
      try {
        const row = await uploadFile(file);
        setAttachments((prev) => [...prev, { id: row.id, originalName: row.originalName }]);
        setFiles((prev) => [{ id: row.id, originalName: row.originalName }, ...prev]);
      } catch (err) {
        setError(err instanceof Error ? err.message : '上传失败');
      }
    }
  };

  const present = async (prompt: string) => {
    setBusy(true);
    setError('');
    try {
      const file = await post<FileItem>('/ai/present', { prompt, language: 'zh' });
      setItems((prev) => [
        ...prev,
        {
          role: 'assistant',
          content: `DeepPresenter 子代理已生成演示文稿：${file.originalName}（默认仅自己可见）`,
          artifacts: [file],
        },
      ]);
    } catch (err) {
      setError(err instanceof Error ? err.message : '生成失败');
    } finally {
      setBusy(false);
    }
  };

  const draw = async (prompt: string) => {
    setBusy(true);
    setError('');
    try {
      const file = await post<FileItem>('/ai/image', { prompt });
      setItems((prev) => [
        ...prev,
        {
          role: 'assistant',
          content: `MOSS-Image 子代理已生成图片：${file.originalName}（默认仅自己可见）`,
          artifacts: [file],
        },
      ]);
    } catch (err) {
      setError(err instanceof Error ? err.message : '生成失败');
    } finally {
      setBusy(false);
    }
  };

  const send = async () => {
    const text = input.trim();
    if (!text || busy) return;
    if (/^\/(ppt|present)\s+/i.test(text)) {
      setItems((prev) => [...prev, { role: 'user', content: text }]);
      setInput('');
      await present(text.replace(/^\/(ppt|present)\s+/i, '').trim());
      return;
    }
    if (/^\/(img|image|draw)\s+/i.test(text)) {
      setItems((prev) => [...prev, { role: 'user', content: text }]);
      setInput('');
      await draw(text.replace(/^\/(img|image|draw)\s+/i, '').trim());
      return;
    }
    const next: ChatItem[] = [...items, { role: 'user', content: text }];
    setItems([...next, { role: 'assistant', content: '', reasoning: '' }]);
    setInput('');
    setBusy(true);
    setError('');
    let activeConv = convId;
    if (!activeConv) {
      try {
        const row = await post<Conversation>('/ai/conversations', {});
        activeConv = row.id;
        setConvId(row.id);
        setConvos((prev) => [row, ...prev]);
      } catch {
        activeConv = '';
      }
    }
    const patch = (fn: (msg: ChatItem) => ChatItem) =>
      setItems((prev) => prev.map((m, i) => (i === prev.length - 1 ? fn(m) : m)));
    try {
      for await (const delta of postStream<StreamDelta>('/ai/chat', {
        messages: [{ role: 'user', content: text }],
        attachments: attachments.map((a) => a.id),
        conversationId: activeConv || undefined,
        stream: true,
      })) {
        if (delta.reasoning) patch((m) => ({ ...m, reasoning: (m.reasoning || '') + delta.reasoning }));
        if (delta.content) patch((m) => ({ ...m, content: m.content + delta.content }));
        if (delta.tool) {
          setToolNote(delta.status === 'done' ? '' : `正在调用 ${delta.tool}…`);
          if (delta.status === 'done') {
            patch((m) => ({ ...m, steps: [...(m.steps || []), delta.tool as string] }));
          }
        }
        if (delta.file) {
          patch((m) => ({ ...m, artifacts: [...(m.artifacts || []), delta.file as FileItem] }));
        }
        if (delta.memory) setProposals((prev) => [...prev, delta.memory as { id: string; title: string; content: string }]);
        if (delta.hostAction) setHostActions((prev) => [...prev, delta.hostAction as HostActionCard]);
      }
      patch((m) =>
        m.content ? m : { ...m, content: m.reasoning ? '（只输出了思考内容，回复被截断，请重试）' : '（空回复）' },
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : '请求失败');
      setItems((prev) => (prev.length && prev[prev.length - 1].content === '' ? prev.slice(0, -1) : prev));
    } finally {
      setBusy(false);
      setToolNote('');
    }
  };

  const toggleVisibility = async (msgIndex: number, file: FileItem) => {
    const nextVis = file.visibility === 'everyone' ? 'self' : 'everyone';
    try {
      await put(`/files/${file.id}/visibility`, { visibility: nextVis, visibleTo: [] });
      setItems((prev) =>
        prev.map((m, i) =>
          i === msgIndex
            ? {
                ...m,
                artifacts: (m.artifacts || []).map((f) =>
                  f.id === file.id ? { ...f, visibility: nextVis as FileItem['visibility'] } : f,
                ),
              }
            : m,
        ),
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : '修改可见性失败');
    }
  };

  const requestAccess = async () => {
    if (!host) return;
    setError('');
    try {
      const ap = await post<Approval>(`/ai/hosts/${host.id}/access`, { purpose: 'AI 助手执行远程命令' });
      if (ap) setApproval(ap);
    } catch (err) {
      setError(err instanceof Error ? err.message : '申请失败');
    }
  };

  const resolve = async (approve: boolean) => {
    if (!approval) return;
    try {
      const r = await post<{ grant: { id: string } | null }>(`/ai/approvals/${approval.id}`, { approve });
      if (approve && r?.grant) {
        setGrantId(r.grant.id);
        setItems((prev) => [
          ...prev,
          {
            role: 'assistant',
            content: `已授权访问主机 ${approval.hostName}（${approval.hostIp}），授权 5 分钟内有效且只能执行一条命令。`,
          },
        ]);
      } else {
        setItems((prev) => [...prev, { role: 'assistant', content: `已拒绝访问主机 ${approval.hostName}。` }]);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '处理失败');
    }
    setApproval(null);
  };

  const runCommand = async () => {
    if (!command.trim() || !host || !grantId) return;
    setBusy(true);
    setError('');
    try {
      const r = await post<{ stdout: string; stderr: string; code: number | null }>(`/ai/hosts/${host.id}/exec`, {
        command,
        grantId,
      });
      const out = (r?.stdout || '') + (r?.stderr ? '\n[stderr] ' + r.stderr : '');
      setItems((prev) => [
        ...prev,
        { role: 'user', content: `$ ${command}` },
        { role: 'assistant', content: `退出码 ${r?.code ?? '?'}\n${out.slice(0, 4000)}` },
      ]);
      setGrantId('');
      setCommand('');
    } catch (err) {
      setError(err instanceof Error ? err.message : '执行失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      {!open && (
        <button type="button" className={s.edge} onClick={() => setOpen(true)} title="展开面板">
          <ChevronLeftRegular />
        </button>
      )}
      <aside className={`${s.panel} ${open ? s.panelOpen : ''}`} aria-hidden={!open}>
        <div className={s.head}>
          <Dropdown
            className={`${s.grow} ${s.convDrop}`}
            size="small"
            placeholder="选择会话…"
            value={convos.find((c) => c.id === convId)?.title || '新会话'}
            selectedOptions={convId ? [convId] : []}
            onOptionSelect={(_, data) => {
              if (data.optionValue) openConversation(data.optionValue);
            }}
          >
            {convos.map((c) => (
              <Option key={c.id} value={c.id} text={c.title}>
                {c.title}
              </Option>
            ))}
          </Dropdown>
          <Button size="small" appearance="subtle" onClick={newConversation}>
            新会话
          </Button>
          {convId && (
            <Button size="small" appearance="subtle" onClick={() => removeConversation(convId)}>
              删除
            </Button>
          )}
          <Button size="small" appearance="subtle" onClick={() => setShowSettings((v) => !v)}>
            模型
          </Button>
          <Button
            size="small"
            appearance="subtle"
            onClick={() => {
              setWorkspaceOpen((v) => !v);
              if (!workspaceOpen) void loadWorkspace();
            }}
          >
            工作区
          </Button>
          <Button size="small" appearance="subtle" icon={<ChevronLeftRegular />} onClick={() => setOpen(false)} />
        </div>
        {showSettings && (
          <div className={s.settings}>
            <div className={s.row}>
              <Text size={200} className={s.grow}>
                允许 AI 在主机上执行命令（每次仍需你点允许）
              </Text>
              <Button
                size="small"
                appearance={hostAccessOn ? 'outline' : 'primary'}
                onClick={() => void setHostAccess(!hostAccessOn)}
              >
                {hostAccessOn ? '收回权限' : '重新开启'}
              </Button>
            </div>
            <Text size={200}>对话模型</Text>
            <select
              className={s.field}
              value={settings.active?.chat || ''}
              onChange={(e) => setSettings({ ...settings, active: { ...settings.active, chat: e.target.value } })}
            >
              <option value="">本地 qwen4-35b-a3b（默认）</option>
              {(settings.providers || [])
                .filter((p) => p.kind === 'chat')
                .map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
            </select>

            <Text size={200}>生图模型</Text>
            <select
              className={s.field}
              value={settings.active?.image || ''}
              onChange={(e) => setSettings({ ...settings, active: { ...settings.active, image: e.target.value } })}
            >
              <option value="">MOSS-Image（本地）</option>
              {(settings.providers || [])
                .filter((p) => p.kind === 'image')
                .map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
            </select>

            <Text size={200}>已添加的模型源</Text>
            {(settings.providers || []).length === 0 && <Text size={200}>（还没有）</Text>}
            {(settings.providers || []).map((p) => (
              <div key={p.id} className={s.row}>
                <span className={s.grow} style={{ fontSize: '12px' }}>
                  {p.label} · {p.kind === 'chat' ? '对话' : '生图'} · {p.model || '默认模型'}
                </span>
                <Button
                  size="small"
                  appearance="subtle"
                  onClick={() =>
                    setSettings({
                      ...settings,
                      providers: (settings.providers || []).filter((x) => x.id !== p.id),
                      active:
                        settings.active?.chat === p.id || settings.active?.image === p.id ? {} : settings.active,
                    })
                  }
                >
                  删除
                </Button>
              </div>
            ))}

            <Text size={200}>新增模型源</Text>
            <input
              className={s.field}
              placeholder="名称（显示在下拉里）"
              value={newProvider.label}
              onChange={(e) => setNewProvider({ ...newProvider, label: e.target.value })}
            />
            <select
              className={s.field}
              value={newProvider.kind}
              onChange={(e) => setNewProvider({ ...newProvider, kind: e.target.value as 'chat' | 'image' })}
            >
              <option value="chat">对话模型（OpenAI 兼容 /chat/completions）</option>
              <option value="image">生图模型（OpenAI 兼容 /images/generations）</option>
            </select>
            <input
              className={s.field}
              placeholder="Base URL（例如 https://api.openai.com/v1）"
              value={newProvider.baseUrl}
              onChange={(e) => setNewProvider({ ...newProvider, baseUrl: e.target.value })}
            />
            <input
              className={s.field}
              placeholder="模型名（例如 gpt-4o-mini / dall-e-3）"
              value={newProvider.model}
              onChange={(e) => setNewProvider({ ...newProvider, model: e.target.value })}
            />
            <input
              className={s.field}
              placeholder="API Key"
              type="password"
              value={newProvider.apiKey}
              onChange={(e) => setNewProvider({ ...newProvider, apiKey: e.target.value })}
            />
            <Button
              size="small"
              onClick={() => {
                if (!newProvider.label.trim() || !newProvider.baseUrl.trim()) {
                  setError('模型源需要名称和 Base URL');
                  return;
                }
                const id = `p_${Date.now().toString(36)}`;
                setSettings({
                  ...settings,
                  providers: [
                    ...(settings.providers || []),
                    {
                      id,
                      label: newProvider.label.trim(),
                      kind: newProvider.kind,
                      baseUrl: newProvider.baseUrl.trim(),
                      model: newProvider.model.trim() || undefined,
                      apiKey: newProvider.apiKey.trim() || undefined,
                    },
                  ],
                  active: { ...settings.active, [newProvider.kind]: id },
                });
                setNewProvider({ label: '', kind: 'chat', baseUrl: '', model: '', apiKey: '' });
              }}
            >
              添加到列表
            </Button>

            <Button size="small" appearance="primary" onClick={saveSettings}>
              保存模型设置
            </Button>
          </div>
        )}

        <div className={s.body} ref={listRef}>
          {items.length === 0 && (
            <div className={s.hint}>
              可以提问，或挂上共享文件给它读。需要操作主机时先点「申请主机授权」，批准后才能执行一条命令。AI
              产出的文件默认仅自己可见，需要你手动设为公开。
            </div>
          )}
          {items.map((m, i) => (
            <div key={i} className={`${s.msg} ${m.role === 'user' ? s.user : s.bot}`}>
              {m.reasoning ? (
                <details className={s.reasoning}>
                  <summary className={s.summary}>思考过程</summary>
                  <div className={s.reasoningBody}>{m.reasoning}</div>
                </details>
              ) : null}
              {m.steps && m.steps.length > 0 && (
                <div className={s.reasoning}>
                  子代理：{m.steps.join(' · ')}
                </div>
              )}
              {m.role === 'assistant' ? (
                <div className={s.md} dangerouslySetInnerHTML={{ __html: renderMarkdown(m.content) }} />
              ) : (
                <div>{m.content}</div>
              )}
              {m.role === 'user' && i === items.length - 1 && convId && (
                <Button size="small" appearance="subtle" onClick={rewind}>
                  撤回
                </Button>
              )}
              {m.role === 'assistant' && (
                <div className={s.artifact}>
                  {(m.artifacts || []).map((f) => (
                    <span key={f.id} className={s.row} style={{ maxWidth: '100%', minWidth: 0 }}>
                      <Badge
                        appearance="outline"
                        color={f.visibility === 'everyone' ? 'success' : 'subtle'}
                        style={{
                          color: tokens.colorNeutralForeground1,
                          backgroundColor: tokens.colorNeutralBackground1,
                          maxWidth: '100%',
                          whiteSpace: 'normal',
                          wordBreak: 'break-all',
                        }}
                      >
                        {f.originalName}
                      </Badge>
                      <Button size="small" icon={<EyeRegular />} onClick={() => setPreview(f)}>
                        预览
                      </Button>
                      <Button
                        size="small"
                        icon={f.visibility === 'everyone' ? <LockClosedRegular /> : <LockOpenRegular />}
                        onClick={() => toggleVisibility(i, f)}
                      >
                        {f.visibility === 'everyone' ? '设为私密' : '设为公开'}
                      </Button>
                    </span>
                  ))}
                </div>
              )}
            </div>
          ))}
          {hostActions.map((a) => (
            <div key={a.id} className={s.approval}>
              <Text size={200} weight="semibold">
                AI 想在 {a.hostName}（{a.hostIp}）执行命令
              </Text>
              {a.purpose && <div style={{ fontSize: '12px' }}>{a.purpose}</div>}
              <pre
                style={{
                  margin: '6px 0',
                  padding: '8px',
                  borderRadius: '6px',
                  background: tokens.colorNeutralBackground3,
                  fontSize: '12px',
                  whiteSpace: 'pre-wrap',
                  wordBreak: 'break-all',
                }}
              >
                {a.command}
              </pre>
              <div className={s.row}>
                <Button size="small" appearance="primary" onClick={() => decideHostAction(a.id, true)}>
                  允许执行
                </Button>
                <Button size="small" onClick={() => decideHostAction(a.id, false)}>
                  拒绝
                </Button>
              </div>
            </div>
          ))}
          {proposals.map((p) => (
            <div key={p.id} className={s.approval}>
              <Text size={200} weight="semibold">
                AI 想记住：{p.title}
              </Text>
              <div style={{ fontSize: '12px' }}>{p.content}</div>
              <div className={s.row}>
                <Button size="small" appearance="primary" onClick={() => decideMemory(p.id, true)}>
                  允许写入
                </Button>
                <Button size="small" onClick={() => decideMemory(p.id, false)}>
                  拒绝
                </Button>
              </div>
            </div>
          ))}
          {busy && <Spinner size="tiny" label={toolNote || '思考中...'} />}
          {error && (
            <MessageBar intent="error">
              <MessageBarBody>{error}</MessageBarBody>
            </MessageBar>
          )}
        </div>

        {workspaceOpen && (
          <div className={s.settings}>
            <div className={s.row}>
              <Text size={200} weight="semibold" className={s.grow}>
                当前工作区（{workspaceFiles.length} 个文件）
              </Text>
              <Button size="small" appearance="subtle" onClick={() => void loadWorkspace()}>
                刷新
              </Button>
            </div>
            {workspaceFiles.length === 0 && <Text size={200}>（工作区里还没有文件）</Text>}
            {workspaceFiles.map((f) => (
              <div key={f.name} className={s.row}>
                <span className={s.grow} style={{ fontSize: '12px', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  {f.name} · {(f.size / 1024).toFixed(1)} KB · {new Date(f.modifiedAt).toLocaleString()}
                </span>
                <Button size="small" appearance="subtle" onClick={() => void openWorkspaceFile(f.name)}>
                  查看
                </Button>
              </div>
            ))}
            {workspacePreview && (
              <pre
                style={{
                  maxHeight: '220px',
                  overflow: 'auto',
                  fontSize: '12px',
                  whiteSpace: 'pre-wrap',
                  background: tokens.colorNeutralBackground3,
                  padding: '8px',
                  borderRadius: '6px',
                }}
              >
                {workspacePreview.name}
                {'\n\n'}
                {workspacePreview.content}
              </pre>
            )}
          </div>
        )}
        <div className={s.tools}>
          <div className={s.row}>
            <input
              ref={fileInputRef}
              type="file"
              multiple
              style={{ display: 'none' }}
              onChange={(e) => {
                void uploadAttachments(e.target.files);
                e.target.value = '';
              }}
            />
            <Dropdown
              className={s.grow}
              size="small"
              multiselect
              placeholder="共享文件给 AI 阅读…"
              value={selectedNames || '共享文件'}
              selectedOptions={attachments.map((a) => a.id)}
              onOptionSelect={(_, data) => {
                const picked = files.filter((f) => data.selectedOptions.includes(f.id));
                setAttachments(picked);
              }}
            >
              {files.map((f) => (
                <Option key={f.id} value={f.id} text={f.originalName}>
                  {f.originalName}
                </Option>
              ))}
            </Dropdown>
            <Button size="small" onClick={() => fileInputRef.current?.click()} title="从浏览器上传文件给 AI 阅读">
              上传
            </Button>
          </div>

          <div className={s.row}>
            <Dropdown
              className={s.grow}
              size="small"
              placeholder="选择主机…"
              value={host ? `${host.name} (${host.ip})` : '选择主机'}
              selectedOptions={host ? [host.id] : []}
              onOptionSelect={(_, data) => setHost(hosts.find((h) => h.id === data.optionValue) || null)}
            >
              {hosts.map((h) => (
                <Option key={h.id} value={h.id} text={`${h.name} (${h.ip})`}>
                  {`${h.name} (${h.ip})`}
                </Option>
              ))}
            </Dropdown>
            <Button size="small" icon={<ShieldKeyholeRegular />} onClick={requestAccess} disabled={!host || !!approval}>
              申请授权
            </Button>
          </div>

          {approval && (
            <div className={s.approval}>
              <Text size={200}>
                允许 AI 以已保存的凭据登录 <b>{approval.hostName}</b>（{approval.hostIp}）执行一条命令？授权 5
                分钟有效、仅一次。
              </Text>
              <div className={s.row}>
                <Button size="small" appearance="primary" onClick={() => resolve(true)}>
                  批准
                </Button>
                <Button size="small" onClick={() => resolve(false)}>
                  拒绝
                </Button>
              </div>
            </div>
          )}

          {grantId && (
            <div className={s.row}>
              <Textarea
                className={s.grow}
                size="small"
                resize="vertical"
                placeholder="输入要在该主机执行的命令…"
                value={command}
                onChange={(_, d) => setCommand(d.value)}
              />
              <Button size="small" appearance="primary" onClick={runCommand} disabled={busy || !command.trim()}>
                执行
              </Button>
            </div>
          )}
        </div>

        <div className={s.composer}>
          <Textarea
            className={s.grow}
            size="small"
            resize="vertical"
            placeholder="问点什么…（Enter 发送，Shift+Enter 换行）"
            value={input}
            onChange={(_, d) => setInput(d.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                send();
              }
            }}
          />
          <Button appearance="primary" icon={<SendRegular />} onClick={send} disabled={busy || !input.trim()}>
            发送
          </Button>
        </div>
      </aside>
      {preview && <PreviewModal file={preview} onClose={() => setPreview(null)} />}
    </>
  );
}
