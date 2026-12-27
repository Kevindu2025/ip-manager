#!/usr/bin/env bash
set -euo pipefail

# ──────────────────────────────────────────────
# IP-Manager Linux Installation Script
# ──────────────────────────────────────────────

# --- Config ---
APP_NAME="ip-manager"
INSTALL_DIR="${INSTALL_DIR:-/opt/$APP_NAME}"
DATA_DIR="${DATA_DIR:-/var/lib/$APP_NAME}"
SERVICE_USER="${SERVICE_USER:-$APP_NAME}"
SERVICE_GROUP="${SERVICE_GROUP:-$APP_NAME}"
DB_NAME="${DB_NAME:-ip_manager}"
DB_USER="${DB_USER:-ipmanager}"
DB_PASSWORD="${DB_PASSWORD:-ipmanager_secret}"
SERVER_PORT=""
CONSOLE_PORT=""
ADMIN_PASSWD=""
NODE_ENV="${NODE_ENV:-production}"

RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m'

log_info()  { echo -e "${BLUE}[INFO]${NC} $*"; }
log_ok()    { echo -e "${GREEN}[OK]${NC} $*"; }
log_warn()  { echo -e "${YELLOW}[WARN]${NC} $*"; }
log_error() { echo -e "${RED}[ERROR]${NC} $*"; }

fatal() { log_error "$*"; exit 1; }

# --- CLI argument parsing ---
while [ $# -gt 0 ]; do
  case "$1" in
    --passwd)
      shift; ADMIN_PASSWD="$1"; shift ;;
    --port)
      shift; SERVER_PORT="$1"; shift ;;
    --console-port)
      shift; CONSOLE_PORT="$1"; shift ;;
    -h|--help)
      echo "Usage: $0 [--passwd PASSWORD] [--port PORT] [--console-port PORT]"
      exit 0 ;;
    *)
      fatal "Unknown option: $1. Use --help for usage." ;;
  esac
done

# --- Port check function ---
check_port() {
  local port=$1 name=$2
  if ss -tlnp "sport = :$port" 2>/dev/null | grep -q LISTEN; then
    local line info
    line=$(ss -tlnp "sport = :$port" 2>/dev/null | grep LISTEN)
    info=$(echo "$line" | grep -oP 'users:\(\(".*?"\)\)' | head -1)
    log_error "端口 $port ($name) 已被占用 — $info"
    return 1
  fi
  if command -v lsof >/dev/null 2>&1; then
    if lsof -i :"$port" >/dev/null 2>&1; then
      local proc
      proc=$(lsof -i :"$port" 2>/dev/null | awk 'NR==2 {print $1, $2}')
      log_error "端口 $port ($name) 已被占用 — $proc"
      return 1
    fi
  fi
  return 0
}

# --- Interactive port prompt ---
prompt_port() {
  local var=$1 name=$2 default=$3
  local val
  while true; do
    read -r -p "  请输入 $name 端口 [$default]: " val
    val="${val:-$default}"
    if ! [[ "$val" =~ ^[0-9]+$ ]] || [ "$val" -lt 1 ] || [ "$val" -gt 65535 ]; then
      log_error "端口号必须是 1-65535 之间的数字"
      continue
    fi
    if check_port "$val" "$name"; then
      eval "$var=\$val"
      break
    fi
    echo ""
  done
}

# --- Interactive password prompt ---
prompt_password() {
  local pwd1 pwd2
  while true; do
    echo ""
    read -r -s -p "  请输入 admin 密码 (至少 6 位): " pwd1
    echo ""
    if [ ${#pwd1} -lt 6 ]; then
      log_error "密码至少 6 位"
      continue
    fi
    read -r -s -p "  再次输入 admin 密码: " pwd2
    echo ""
    if [ "$pwd1" != "$pwd2" ]; then
      log_error "两次密码不一致"
      continue
    fi
    ADMIN_PASSWD="$pwd1"
    break
  done
}

# --- Self-extract if bundled ---
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PAYLOAD_LINE=$(awk '/^__PAYLOAD_BELOW__$/ { print NR + 1; exit 0; }' "$0")

if [ -n "$PAYLOAD_LINE" ]; then
    EXTRACT_DIR=$(mktemp -d)
    log_info "Extracting embedded archive..."
    tail -n +"$PAYLOAD_LINE" "$0" | tar -xzf - -C "$EXTRACT_DIR"
    SOURCE_DIR="$EXTRACT_DIR"
elif [ -f "$SCRIPT_DIR/IP-Manager-Source.tar.gz" ]; then
    EXTRACT_DIR=$(mktemp -d)
    log_info "Extracting IP-Manager-Source.tar.gz..."
    tar -xzf "$SCRIPT_DIR/IP-Manager-Source.tar.gz" -C "$EXTRACT_DIR"
    SOURCE_DIR="$EXTRACT_DIR"
elif [ -f "$SCRIPT_DIR/package.json" ]; then
    SOURCE_DIR="$SCRIPT_DIR"
else
    fatal "Cannot find source files. Place install.sh alongside: IP-Manager-Source.tar.gz or the extracted source tree."
fi

cleanup() {
    if [ -n "${EXTRACT_DIR:-}" ] && [ -d "$EXTRACT_DIR" ]; then
        rm -rf "$EXTRACT_DIR"
    fi
}
trap cleanup EXIT

# --- Dependency check ---
check_tool() {
  command -v "$1" >/dev/null 2>&1
}

check_node_version() {
  if ! check_tool node; then return 1; fi
  local ver
  ver=$(node -v | sed 's/v//' | cut -d. -f1)
  [ "$ver" -ge 18 ]
}

MISSING=""
check_dep() {
  local name=$1 check_func=$2 label=$3
  if ! $check_func; then
    MISSING="$MISSING  • $label\n"
    return 1
  fi
  return 0
}

echo ""
echo "========================================"
echo "  依赖检查"
echo "========================================"
echo ""

check_dep "node"    check_node_version "Node.js >= 18"
check_dep "npm"     check_tool npm      "npm"
check_dep "tar"     check_tool tar      "tar"
check_dep "docker"  check_tool docker   "Docker"
check_dep "psql"    check_tool psql     "PostgreSQL 客户端 (psql)"

if [ -n "$MISSING" ]; then
  echo -e "${YELLOW}以下工具未安装:${NC}"
  echo -e "$MISSING"
  echo ""
  read -r -p "是否安装缺失的依赖？(y/N): " INSTALL_DEPS
  if [[ "$INSTALL_DEPS" =~ ^[Yy]$ ]]; then
    if command -v apt-get >/dev/null 2>&1; then
      log_info "配置 GPG 密钥和软件源..."
      apt-get update -qq
      apt-get install -y -qq curl ca-certificates gnupg lsb-release sudo 2>/dev/null

      # Node.js
      if ! check_node_version; then
        log_info "安装 Node.js 20.x..."
        mkdir -p /usr/share/keyrings
        curl -fsSL https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key | gpg --dearmor -o /usr/share/keyrings/nodesource.gpg 2>/dev/null || true
        echo "deb [signed-by=/usr/share/keyrings/nodesource.gpg] https://deb.nodesource.com/node_20.x nodistro main" > /etc/apt/sources.list.d/nodesource.list
        apt-get update -qq
        apt-get install -y -qq nodejs 2>/dev/null || {
          log_warn "nodesource 安装失败，尝试系统源..."
          apt-get install -y -qq nodejs npm 2>/dev/null || true
        }
      fi
      # npm (usually comes with nodejs)
      if ! check_tool npm; then
        apt-get install -y -qq npm 2>/dev/null || true
      fi
      # tar
      if ! check_tool tar; then
        apt-get install -y -qq tar 2>/dev/null || true
      fi
      # PostgreSQL client
      if ! check_tool psql; then
        apt-get install -y -qq postgresql-client 2>/dev/null || true
      fi
      # Docker
      if ! check_tool docker; then
        log_info "安装 Docker..."
        curl -fsSL https://download.docker.com/linux/debian/gpg | gpg --dearmor -o /usr/share/keyrings/docker-archive-keyring.gpg 2>/dev/null || \
        curl -fsSL https://download.docker.com/linux/ubuntu/gpg | gpg --dearmor -o /usr/share/keyrings/docker-archive-keyring.gpg 2>/dev/null || true
        local DISTRO
        DISTRO=$(lsb_release -cs 2>/dev/null || echo "bookworm")
        echo "deb [arch=$(dpkg --print-architecture) signed-by=/usr/share/keyrings/docker-archive-keyring.gpg] https://download.docker.com/linux/debian $DISTRO stable" > /etc/apt/sources.list.d/docker.list 2>/dev/null || true
        apt-get update -qq
        apt-get install -y -qq docker-ce docker-ce-cli containerd.io docker-compose-plugin 2>/dev/null || {
          log_warn "Docker CE 安装失败，尝试安装 docker.io..."
          apt-get install -y -qq docker.io 2>/dev/null || true
        fi
        # Docker mirror prompt
        if check_tool docker; then
          log_ok "Docker 安装成功"
          echo ""
          read -r -p "是否配置 Docker 映像加速镜像站？(y/N): " SET_MIRROR
          if [[ "$SET_MIRROR" =~ ^[Yy]$ ]]; then
            echo "请选择镜像站:"
            echo "  1) 中国科技大学 (USTC) — https://docker.mirrors.ustc.edu.cn"
            echo "  2) 腾讯云 — https://mirror.ccs.tencentyun.com"
            echo "  3) Docker 中国 — https://registry.docker-cn.com"
            echo "  4) 阿里云 (需登录后获取专属加速地址)"
            echo "  5) 自定义"
            read -r -p "输入编号 (1-5): " MIRROR_CHOICE
            case "$MIRROR_CHOICE" in
              1) MIRROR_URL="https://docker.mirrors.ustc.edu.cn" ;;
              2) MIRROR_URL="https://mirror.ccs.tencentyun.com" ;;
              3) MIRROR_URL="https://registry.docker-cn.com" ;;
              4) read -r -p "输入阿里云加速地址: " MIRROR_URL ;;
              5) read -r -p "输入镜像站 URL: " MIRROR_URL ;;
              *) MIRROR_URL="" ;;
            esac
            if [ -n "$MIRROR_URL" ]; then
              mkdir -p /etc/docker
              cat > /etc/docker/daemon.json <<DOCKEREOF
{
  "registry-mirrors": ["$MIRROR_URL"]
}
DOCKEREOF
              log_ok "镜像站已配置: $MIRROR_URL"
            fi
          fi
          # Docker group prompt
          echo ""
          read -r -p "是否将当前用户加入 docker 组？(y/N): " ADD_DOCKER_GROUP
          if [[ "$ADD_DOCKER_GROUP" =~ ^[Yy]$ ]]; then
            usermod -aG docker "$SUDO_USER" 2>/dev/null || usermod -aG docker "$(whoami)" 2>/dev/null || true
            log_ok "用户已加入 docker 组（需重新登录生效）"
          fi
        fi
      fi
      apt-get install -y -qq build-essential 2>/dev/null || true
    elif command -v dnf >/dev/null 2>&1; then
      log_info "配置并安装依赖 (dnf)..."
      if ! check_tool node; then
        curl -fsSL https://rpm.nodesource.com/setup_20.x | bash - 2>/dev/null || true
      fi
      dnf install -y nodejs postgresql postgresql-server gcc-c++ make tar 2>/dev/null || true
      if ! check_tool docker; then
        dnf install -y dnf-plugins-core 2>/dev/null || true
        dnf config-manager --add-repo https://download.docker.com/linux/rhel/docker-ce.repo 2>/dev/null || true
        dnf install -y docker-ce docker-ce-cli containerd.io 2>/dev/null || true
        if check_tool docker; then
          log_ok "Docker 安装成功"
          echo ""
          read -r -p "是否将当前用户加入 docker 组？(y/N): " ADD_DOCKER_GROUP
          if [[ "$ADD_DOCKER_GROUP" =~ ^[Yy]$ ]]; then
            usermod -aG docker "$SUDO_USER" 2>/dev/null || usermod -aG docker "$(whoami)" 2>/dev/null || true
            log_ok "用户已加入 docker 组（需重新登录生效）"
          fi
        fi
      fi
    else
      log_warn "不支持的包管理器，请手动安装缺失的依赖。"
      echo -e "$MISSING"
    fi
    log_info "依赖安装完成"
  else
    log_warn "跳过依赖安装"
  fi
else
  log_ok "所有依赖已满足"
fi

# --- Hard checks ---
command -v node >/dev/null 2>&1 || fatal "Node.js is not installed. Install Node.js 18+ first."
NODE_VER=$(node -v | sed 's/v//' | cut -d. -f1)
[ "$NODE_VER" -ge 18 ] || fatal "Node.js 18+ required, found v$NODE_VER"
command -v npm >/dev/null 2>&1 || fatal "npm is not installed."
command -v tar >/dev/null 2>&1 || fatal "tar is required."

log_ok "Prerequisites satisfied (Node $(node -v), npm $(npm -v))"

# --- Interactive config (if not set via CLI) ---
echo ""
echo "========================================"
echo "  IP-Manager 安装配置"
echo "========================================"
echo ""

if [ -z "$SERVER_PORT" ]; then
  prompt_port SERVER_PORT "Web UI 主端口" 3000
fi
if [ -z "$CONSOLE_PORT" ]; then
  prompt_port CONSOLE_PORT "管理控制台端口" 3001
fi
if [ -z "$ADMIN_PASSWD" ]; then
  prompt_password
fi

echo ""
log_ok "配置确认:"
echo "  Web UI 端口       : $SERVER_PORT"
echo "  管理控制台端口    : $CONSOLE_PORT"
echo ""

# --- PostgreSQL check ---
log_info "Checking PostgreSQL connection..."
DB_READY=false
if command -v psql >/dev/null 2>&1; then
    if psql -h "${DB_HOST:-localhost}" -p "${DB_PORT:-5432}" -U postgres -c "SELECT 1" >/dev/null 2>&1; then
        DB_READY=true
        log_ok "PostgreSQL is accessible"
    else
        log_warn "Cannot connect to PostgreSQL as postgres user. Database init will be skipped."
        log_warn "Run the following manually after installation:"
        log_warn "  cd $INSTALL_DIR && npx tsx scripts/init-db.ts"
    fi
else
    log_warn "psql not available. Install postgresql-client or run init manually."
fi

# --- Create user ---
log_info "Setting up system user..."
if id "$SERVICE_USER" >/dev/null 2>&1; then
    log_ok "User $SERVICE_USER already exists"
else
    useradd --system --no-create-home --shell /usr/sbin/nologin "$SERVICE_USER" 2>/dev/null || \
    useradd --system --no-create-home "$SERVICE_USER"
    log_ok "Created system user $SERVICE_USER"
fi

# --- Install application ---
log_info "Installing $APP_NAME to $INSTALL_DIR..."
if [ -d "$INSTALL_DIR" ]; then
    log_warn "$INSTALL_DIR already exists. Files will be overwritten."
fi

mkdir -p "$INSTALL_DIR"
cp -r "$SOURCE_DIR"/* "$INSTALL_DIR/"
chown -R "$SERVICE_USER:$SERVICE_GROUP" "$INSTALL_DIR"

# --- Create data directories ---
mkdir -p "$DATA_DIR"/{uploads,plugins}
chown -R "$SERVICE_USER:$SERVICE_GROUP" "$DATA_DIR"

# --- Create .env ---
if [ -f "$INSTALL_DIR/.env" ]; then
    log_warn ".env already exists, skipping"
else
    cat > "$INSTALL_DIR/.env" <<ENVEOF
# Database
DB_HOST=${DB_HOST:-localhost}
DB_PORT=${DB_PORT:-5432}
DB_NAME=$DB_NAME
DB_USER=$DB_USER
DB_PASSWORD=$DB_PASSWORD

# Server
SERVER_PORT=$SERVER_PORT
CONSOLE_PORT=$CONSOLE_PORT

# File upload
UPLOAD_DIR=$DATA_DIR/uploads
MAX_FILE_SIZE_MB=500
ENVEOF
    log_ok "Created .env at $INSTALL_DIR/.env"
fi

# --- Install all dependencies ---
log_info "Installing npm dependencies..."
cd "$INSTALL_DIR"
npm install --no-audit --no-fund 2>&1 | tail -3
log_ok "npm dependencies installed"

# --- Build frontend ---
log_info "Building frontend..."
npm run build 2>&1 | tail -5
log_ok "Frontend built"

# --- Prune dev dependencies ---
log_info "Removing dev dependencies..."
npm prune --omit=dev --no-audit --no-fund 2>&1 | tail -1
log_ok "Dev dependencies pruned"

# --- Init database ---
if [ "$DB_READY" = true ]; then
    log_info "Initializing database..."
    cd "$INSTALL_DIR"
    if npx tsx scripts/init-db.ts 2>&1; then
        log_ok "Database initialized"
    else
        log_warn "Database init had issues. Check PostgreSQL configuration."
    fi
fi

# --- Seed admin user ---
if [ "$DB_READY" = true ] && [ -n "$ADMIN_PASSWD" ]; then
    log_info "Creating admin user..."
    cd "$INSTALL_DIR"
    node -e "
      const bcrypt = require('bcryptjs');
      const { Pool } = require('pg');
      const pool = new Pool({
        host: '${DB_HOST:-localhost}',
        port: ${DB_PORT:-5432},
        database: '$DB_NAME',
        user: '$DB_USER',
        password: '$DB_PASSWORD'
      });
      bcrypt.hash('$ADMIN_PASSWD', 12).then(hash => {
        return pool.query(
          'INSERT INTO users (username, password_hash, role, display_name) VALUES (\$1, \$2, \$3, \$4) ON CONFLICT (username) DO UPDATE SET password_hash = \$2',
          ['admin', hash, 'sudo', 'Administrator']
        );
      }).then(() => {
        console.log('Admin user created');
        process.exit(0);
      }).catch(e => {
        console.error(e);
        process.exit(1);
      });
    " 2>&1 && log_ok "Admin user created" || log_warn "Failed to create admin user (may already exist)"
fi

# --- Create systemd service ---
log_info "Creating systemd service..."
cat > /etc/systemd/system/$APP_NAME.service <<SERVICEEOF
[Unit]
Description=IP-Manager - Host Management Platform
After=network.target postgresql.service
Wants=postgresql.service

[Service]
Type=simple
User=$SERVICE_USER
Group=$SERVICE_GROUP
WorkingDirectory=$INSTALL_DIR
ExecStart=$(which node) $INSTALL_DIR/dist/server/server.js
Restart=on-failure
RestartSec=5
Environment=NODE_ENV=$NODE_ENV
Environment=SERVER_PORT=$SERVER_PORT
Environment=CONSOLE_PORT=$CONSOLE_PORT
Environment=UPLOAD_DIR=$DATA_DIR/uploads

# Security hardening
NoNewPrivileges=true
ProtectSystem=full
ProtectHome=true
PrivateTmp=true
PrivateDevices=true
ReadWritePaths=$INSTALL_DIR $DATA_DIR

[Install]
WantedBy=multi-user.target
SERVICEEOF

systemctl daemon-reload
log_ok "Created systemd service: $APP_NAME.service"

# --- Enable and start ---
log_info "Starting $APP_NAME service..."
systemctl enable "$APP_NAME.service" 2>/dev/null || true
systemctl start "$APP_NAME.service" 2>/dev/null || true

# --- Wait for ready ---
log_info "Waiting for service to be ready..."
for i in $(seq 1 15); do
    sleep 1
    if curl -sf "http://127.0.0.1:$SERVER_PORT/api/v1/hosts" >/dev/null 2>&1; then
        log_ok "Service is running on http://127.0.0.1:$SERVER_PORT"
        break
    fi
    if [ "$i" -eq 15 ]; then
        log_warn "Service may not have started. Check with: systemctl status $APP_NAME"
    fi
done

# --- Finish ---
cat <<EOF

${GREEN}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${NC}
${GREEN}  IP-Manager installation complete!${NC}
${GREEN}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${NC}

  Installation: $INSTALL_DIR
  Data:         $DATA_DIR
  Service:      $APP_NAME.service
  Web UI:       http://<server-ip>:$SERVER_PORT
  Console:      http://127.0.0.1:$CONSOLE_PORT  (本机专用)

  ${YELLOW}Useful commands:${NC}
    systemctl status $APP_NAME      # Check service status
    journalctl -u $APP_NAME -f      # Follow logs
    systemctl restart $APP_NAME     # Restart service

  ${YELLOW}After login, reset password via:${NC}
    http://127.0.0.1:$CONSOLE_PORT

EOF
