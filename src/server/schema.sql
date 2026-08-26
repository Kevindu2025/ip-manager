CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

CREATE TABLE hosts (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    name VARCHAR(255) NOT NULL DEFAULT '',
    ip VARCHAR(45) NOT NULL,
    webuis JSONB DEFAULT '[]',
    vms JSONB DEFAULT '[]',
    has_vnc BOOLEAN DEFAULT FALSE,
    ssh_port INTEGER DEFAULT 22,
    ssh_username VARCHAR(255) DEFAULT 'root',
    ssh_password TEXT,
    tags JSONB DEFAULT '[]',
    status VARCHAR(20) DEFAULT 'unknown',
    last_checked_at TIMESTAMPTZ,
    deleted_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE files (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    original_name VARCHAR(512) NOT NULL,
    stored_path TEXT NOT NULL,
    sha256 VARCHAR(64) NOT NULL,
    size BIGINT NOT NULL DEFAULT 0,
    has_password BOOLEAN DEFAULT FALSE,
    encrypted_key TEXT,
    expires_at TIMESTAMPTZ,
    is_hidden BOOLEAN DEFAULT FALSE,
    hidden_at TIMESTAMPTZ,
    deleted_at TIMESTAMPTZ,
    description TEXT,
    images TEXT,
    download_count INTEGER DEFAULT 0,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    owner_id UUID REFERENCES users(id),
    visibility VARCHAR(20) NOT NULL DEFAULT 'everyone',
    visible_to JSONB NOT NULL DEFAULT '[]'::jsonb,
    parent_id UUID REFERENCES files(id),
    is_folder BOOLEAN NOT NULL DEFAULT FALSE,
    folder_password_hash TEXT
);

CREATE TABLE download_tokens (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    file_id UUID NOT NULL REFERENCES files(id) ON DELETE CASCADE,
    token VARCHAR(64) UNIQUE NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL,
    used BOOLEAN DEFAULT FALSE,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE activity_logs (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    action_type VARCHAR(50) NOT NULL,
    target_type VARCHAR(20),
    target_id UUID,
    details JSONB DEFAULT '{}',
    user_ip VARCHAR(45),
    created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX idx_logs_action_type ON activity_logs(action_type);
CREATE INDEX idx_logs_created_at ON activity_logs(created_at);
CREATE INDEX idx_logs_target ON activity_logs(target_type, target_id);
CREATE INDEX idx_hosts_ip ON hosts(ip);
CREATE INDEX idx_hosts_deleted ON hosts(deleted_at);
CREATE INDEX idx_files_hidden ON files(is_hidden);
CREATE INDEX idx_files_expires ON files(expires_at);
CREATE INDEX idx_download_tokens_token ON download_tokens(token);
