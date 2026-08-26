import React, { useState, useEffect } from 'react';
import {
  makeStyles,
  Text,
  Button,
  Card,
  CardHeader,
  Spinner,
  MessageBar,
  MessageBarBody,
  ProgressBar,
} from '@fluentui/react-components';
import { ArrowUploadFilled, CheckmarkFilled } from '@fluentui/react-icons';
import { get } from '../api/client';
import { getAuthToken } from '../api/tokenSafe';

const useStyles = makeStyles({
  container: {
    display: 'flex',
    flexDirection: 'column',
    gap: '24px',
    maxWidth: '600px',
  },
  header: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  infoCard: {
    padding: '20px',
  },
  uploadArea: {
    padding: '20px',
  },
  statusCard: {
    padding: '20px',
    marginTop: '16px',
  },
});

interface VersionInfo {
  version: string;
}

type UpdateStatus = 'idle' | 'uploading' | 'extracting' | 'migrating' | 'copying' | 'restarting' | 'done' | 'error';

export function UpdatePage() {
  const styles = useStyles();
  const [version, setVersion] = useState('');
  const [status, setStatus] = useState<UpdateStatus>('idle');
  const [progress, setProgress] = useState(0);
  const [statusMsg, setStatusMsg] = useState('');

  useEffect(() => {
    get<VersionInfo>('/update/version').then(data => {
      if (data) setVersion(data.version);
    }).catch(() => {});
  }, []);

  const handleUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setStatus('uploading');
    setProgress(0);
    setStatusMsg('正在上传更新包...');

    const formData = new FormData();
    formData.append('update', file);

    try {
      const xhr = new XMLHttpRequest();
      xhr.upload.addEventListener('progress', (evt) => {
        if (evt.lengthComputable) {
          setProgress(Math.round((evt.loaded / evt.total) * 30));
        }
      });

      const result = await new Promise<{ version: string; changelog: string; restarting: boolean }>((resolve, reject) => {
        xhr.addEventListener('load', () => {
          try {
            const json = JSON.parse(xhr.responseText);
            if (xhr.status >= 200 && xhr.status < 300 && json.code === 200) {
              resolve(json.data);
            } else {
              reject(new Error(json.message || '更新失败'));
            }
          } catch {
            reject(new Error('解析响应失败'));
          }
        });
        xhr.addEventListener('error', () => reject(new Error('网络错误')));
        xhr.addEventListener('abort', () => reject(new Error('上传取消')));

        const token = (() => {
          try { return getAuthToken() || ''; } catch { return ''; }
        })();
        xhr.open('POST', '/api/v1/update/upload');
        if (token) xhr.setRequestHeader('Authorization', 'Bearer ' + token);
        xhr.send(formData);
      });

      setProgress(60);
      setStatus('extracting');
      setStatusMsg('更新包已上传，正在应用...');

      setProgress(80);
      setStatus(result.restarting ? 'restarting' : 'done');
      setStatusMsg(`更新到版本 ${result.version} 成功！系统将在 1 秒后重启。`);

      if (result.changelog) {
        setStatusMsg(prev => prev + `\n更新内容: ${result.changelog}`);
      }

      // The server will restart, so we wait and redirect
      setProgress(100);
      setTimeout(() => {
        window.location.href = '/';
      }, 3000);
    } catch (err: unknown) {
      setStatus('error');
      setStatusMsg(err instanceof Error ? err.message : '更新失败');
      setProgress(0);
    }
    e.target.value = '';
  };

  const statusLabels: Record<UpdateStatus, string> = {
    idle: '等待操作',
    uploading: '上传中',
    extracting: '解压中',
    migrating: '执行迁移',
    copying: '复制文件',
    restarting: '准备重启',
    done: '完成',
    error: '错误',
  };

  return (
    <div className={styles.container}>
      <div className={styles.header}>
        <Text size={500} weight="semibold">系统更新</Text>
      </div>

      <Card className={styles.infoCard}>
        <CardHeader
          header={
            <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
              <CheckmarkFilled style={{ color: '#107c10' }} />
              <Text weight="semibold">当前版本</Text>
            </div>
          }
        />
        <Text size={400} weight="bold">{version || '未知'}</Text>
      </Card>

      <Card className={styles.uploadArea}>
        <CardHeader
          header={
            <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
              <ArrowUploadFilled />
              <Text weight="semibold">上传更新</Text>
            </div>
          }
        />
        <input id="updateFileInput" type="file" accept=".tar.gz,.tgz" onChange={handleUpload}
          disabled={status === 'uploading' || status === 'restarting'} style={{ display: 'none' }} />
        <Button appearance="primary" icon={<ArrowUploadFilled />} disabled={status === 'uploading' || status === 'restarting'}
          onClick={() => document.getElementById('updateFileInput')?.click()}>
          {status === 'uploading' ? '上传中...' : '选择更新包'}
        </Button>
        <Text size={200} style={{ marginTop: '8px', color: '#888' }}>
          选择 update.tar.gz 更新包
        </Text>
      </Card>

      {status !== 'idle' && (
        <Card className={styles.statusCard}>
          <CardHeader header={<Text weight="semibold">更新状态</Text>} />
          <div style={{ marginTop: '12px' }}>
            <Text>{statusLabels[status]}</Text>
            {(status === 'uploading' || status === 'extracting' || status === 'restarting') && (
              <div style={{ marginTop: '12px' }}>
                <ProgressBar value={progress / 100} />
              </div>
            )}
            {status === 'restarting' && (
              <div style={{ marginTop: '12px' }}>
                <Spinner labelPosition="after" label="系统重启中，请稍候..." />
              </div>
            )}
            {statusMsg && (
              <MessageBar intent={status === 'error' ? 'error' : 'info'} style={{ marginTop: '12px' }}>
                <MessageBarBody>{statusMsg}</MessageBarBody>
              </MessageBar>
            )}
          </div>
        </Card>
      )}
    </div>
  );
}
