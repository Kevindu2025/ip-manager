import React from 'react';
import { makeStyles } from '@fluentui/react-components';
import type { FileItem } from '../../../shared/types';
import { FileCard } from './FileCard';

const useStyles = makeStyles({
  grid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fill, minmax(160px, 1fr))',
    gap: '12px',
  },
});

interface FileListProps {
  files: FileItem[];
  onDelete?: (id: string) => void;
  onInfo?: (file: FileItem) => void;
  onOpen?: (file: FileItem) => void;
  onDownloadFolder?: (file: FileItem) => void;
  onSetFolderPassword?: (file: FileItem) => void;
}

export function FileList({ files, onDelete, onInfo, onOpen, onDownloadFolder, onSetFolderPassword }: FileListProps) {
  const styles = useStyles();

  return (
    <div className={styles.grid}>
      {files.map((file) => (
        <FileCard
          key={file.id}
          file={file}
          onDelete={onDelete}
          onInfo={onInfo}
          onOpen={onOpen}
          onDownloadFolder={onDownloadFolder}
          onSetFolderPassword={onSetFolderPassword}
        />
      ))}
    </div>
  );
}
