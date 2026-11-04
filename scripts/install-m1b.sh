#!/usr/bin/env bash
# Lab Inventory M1B-A Installer
# Supports --dry-run (read-only) and --apply (with explicit confirmation)

set -euo pipefail

# Colors
if [[ -t 1 ]]; then
    RED='\033[0;31m'
    GREEN='\033[0;32m'
    YELLOW='\033[1;33m'
    BLUE='\033[0;34m'
    NC='\033[0m'
else
    RED=''
    GREEN=''
    YELLOW=''
    BLUE=''
    NC=''
fi

# Config
readonly INVENTORY_USER="inventory"
readonly INVENTORY_HOME="/opt/inventory"
readonly BACKEND_DIR="${INVENTORY_HOME}/backend"
readonly FRONTEND_DIST="${INVENTORY_HOME}/frontend/dist"
readonly SERVER_NAME="lab.azienda.it"
readonly BACKEND_PORT=8009

# Mode flags
DRY_RUN=false
APPLY=false

# Parse args
for arg in "$@"; do
    case $arg in
        --dry-run)
            DRY_RUN=true
            ;;
        --apply)
            APPLY=true
            ;;
        -h|--help)
            echo "Usage: $0 [--dry-run|--apply]"
            echo "  --dry-run  Read-only pre-flight checks (default)"
            echo "  --apply    Execute installation after checks pass"
            exit 0
            ;;
        *)
            echo "Unknown option: $arg"
            exit 1
            ;;
    esac
done

# Default to dry-run if neither specified
if [[ "$DRY_RUN" == "false" && "$APPLY" == "false" ]]; then
    DRY_RUN=true
fi

# Mutually exclusive
if [[ "$DRY_RUN" == "true" && "$APPLY" == "true" ]]; then
    echo -e "${RED}Error: --dry-run and --apply are mutually exclusive${NC}"
    exit 1
fi

log() {
    echo -e "[$(date '+%Y-%m-%d %H:%M:%S')] $*"
}

log_ok() {
    log "${GREEN}✓${NC} $*"
}

log_warn() {
    log "${YELLOW}⚠${NC} $*"
}

log_err() {
    log "${RED}✗${NC} $*"
}

log_info() {
    log "${BLUE}ℹ${NC} $*"
}

check_root_or_sudo() {
    if [[ $EUID -eq 0 ]]; then
        return 0
    fi
    if sudo -n true 2>/dev/null; then
        return 0
    fi
    if [[ "$DRY_RUN" == "true" ]]; then
        log_warn "Not running as root and no passwordless sudo (dry-run: assuming OK)"
        return 0
    fi
    log_err "Must run as root or with passwordless sudo"
    return 1
}

check_os() {
    if [[ ! -f /etc/os-release ]]; then
        log_err "Cannot determine OS"
        return 1
    fi
    source /etc/os-release
    if [[ "$ID" != "ubuntu" ]]; then
        log_err "Unsupported OS: $ID (requires Ubuntu 22.04 or 24.04)"
        return 1
    fi
    if [[ "$VERSION_ID" != "22.04" && "$VERSION_ID" != "24.04" ]]; then
        log_warn "Ubuntu $VERSION_ID (tested on 22.04/24.04)"
    fi
    log_ok "OS: Ubuntu $VERSION_ID"
    return 0
}

check_packages() {
    local required=("nginx" "postgresql" "certbot" "python3-certbot-dns-cloudflare" "curl" "dig" "jq")
    local missing=()

    for pkg in "${required[@]}"; do
        if ! dpkg -l | grep -q "^ii  $pkg "; then
            missing+=("$pkg")
        fi
    done

    if [[ ${#missing[@]} -gt 0 ]]; then
        log_err "Missing packages: ${missing[*]}"
        return 1
    fi
    log_ok "Required packages installed"
    return 0
}

check_postgresql() {
    if ! systemctl is-active --quiet postgresql; then
        if [[ "$DRY_RUN" == "true" ]]; then
            log_info "PostgreSQL not currently running (will be started during --apply)"
            return 0
        else
            log_err "PostgreSQL not running"
            return 1
        fi
    fi
    log_ok "PostgreSQL active and accessible"
    return 0
}

check_nginx() {
    if ! command -v nginx &>/dev/null; then
        log_err "nginx not found"
        return 1
    fi

    # Test config syntax (read-only)
    if nginx -t 2>/dev/null; then
        log_ok "nginx installed and syntax OK"
    else
        log_err "nginx syntax test failed"
        return 1
    fi
    return 0
}

check_certbot() {
    if ! command -v certbot &>/dev/null; then
        log_err "certbot not found"
        return 1
    fi

    # Check Cloudflare plugin (package only, don't run certbot)
    if ! dpkg -l | grep -q "^ii  python3-certbot-dns-cloudflare "; then
        log_err "python3-certbot-dns-cloudflare package not installed"
        return 1
    fi
    log_ok "certbot and dns-cloudflare plugin packages installed"
    return 0
}

check_dns_resolution() {
    # Get router IP from default gateway
    local router_ip
    router_ip=$(ip route | grep '^default' | awk '{print $3}' | head -1)

    if [[ -z "$router_ip" ]]; then
        log_warn "Could not determine router IP (dry-run: skipping DNS check)"
        return 0
    fi

    log_info "Checking DNS resolution via router ($router_ip)..."

    local resolved_ip
    resolved_ip=$(dig +short "@$router_ip" "$SERVER_NAME" 2>/dev/null | head -1)

    if [[ -z "$resolved_ip" ]]; then
        log_err "DNS resolution failed for $SERVER_NAME via router $router_ip"
        log_info "Ensure router has DNS override: $SERVER_NAME -> server LAN IP"
        return 1
    fi

    # Get server LAN IP
    local server_ip
    server_ip=$(ip -4 addr show scope global | grep inet | awk '{print $2}' | cut -d/ -f1 | head -1)

    if [[ "$resolved_ip" == "$server_ip" ]]; then
        log_ok "DNS resolves to server LAN IP: $resolved_ip"
    else
        log_warn "DNS resolves to $resolved_ip, server IP is $server_ip"
        log_info "Verify this is correct for your network"
    fi
    return 0
}

check_port_443() {
    if ss -ltn | grep -q ':443 '; then
        log_warn "Port 443 already in use"
        if [[ "$DRY_RUN" == "false" ]]; then
            return 1
        fi
    else
        log_ok "Port 443 available"
    fi
    return 0
}

check_certificate() {
    local cert_path="/etc/letsencrypt/live/$SERVER_NAME/fullchain.pem"
    local key_path="/etc/letsencrypt/live/$SERVER_NAME/privkey.pem"

    if [[ -f "$cert_path" && -f "$key_path" ]]; then
        log_ok "Certificate files present"
        # Check expiry
        if openssl x509 -in "$cert_path" -noout -checkend 2592000 &>/dev/null; then
            log_ok "Certificate valid for >30 days"
        else
            log_warn "Certificate expires within 30 days"
        fi
    else
        log_info "Certificate not yet present at $cert_path (will be obtained during --apply via Certbot DNS-01)"
        if [[ "$DRY_RUN" == "false" ]]; then
            return 1
        fi
    fi
    return 0
}

check_paths() {
    local paths=(
        "$BACKEND_DIR/.venv/bin/uvicorn"
        "$FRONTEND_DIST/index.html"
        "$BACKEND_DIR/.env"
        "$BACKEND_DIR/.env.db"
        "/etc/nginx/sites-available/inventory"
        "/etc/nginx/nginx.d/inventory-limits.conf"
        "/etc/systemd/system/inventory-backend.service"
    )

    local missing=()
    for path in "${paths[@]}"; do
        if [[ ! -e "$path" ]]; then
            missing+=("$path")
        fi
    done

    if [[ ${#missing[@]} -gt 0 ]]; then
        if [[ "$DRY_RUN" == "true" ]]; then
            log_info "Missing paths (will be created during --apply):"
            for p in "${missing[@]}"; do
                log_info "  $p"
            done
        else
            log_err "Missing required paths:"
            for p in "${missing[@]}"; do
                log_err "  $p"
            done
            return 1
        fi
    else
        log_ok "All required paths exist"
    fi
    return 0
}

check_systemd_units() {
    local units=("inventory-backend.service")
    local missing=()

    for unit in "${units[@]}"; do
        if [[ ! -f "/etc/systemd/system/$unit" ]]; then
            missing+=("$unit")
        fi
    done

    if [[ ${#missing[@]} -gt 0 ]]; then
        if [[ "$DRY_RUN" == "true" ]]; then
            log_info "Systemd unit templates present in repository (will be installed during --apply): ${missing[*]}"
        else
            log_err "Missing systemd units: ${missing[*]}"
            return 1
        fi
    else
        log_ok "Systemd units present"
    fi
    return 0
}

run_checks() {
    log_info "=== Pre-flight Checks ==="

    local failed=0

    check_root_or_sudo || failed=$((failed + 1))
    check_os || failed=$((failed + 1))
    check_packages || failed=$((failed + 1))
    check_postgresql || failed=$((failed + 1))
    check_nginx || failed=$((failed + 1))
    check_certbot || failed=$((failed + 1))
    check_dns_resolution || failed=$((failed + 1))
    check_port_443 || failed=$((failed + 1))
    check_certificate || failed=$((failed + 1))
    check_paths || failed=$((failed + 1))
    check_systemd_units || failed=$((failed + 1))

    echo
    if [[ $failed -eq 0 ]]; then
        log_ok "All pre-flight checks passed"
        return 0
    else
        log_err "$failed pre-flight check(s) failed"
        return 1
    fi
}

show_plan() {
    if [[ "$DRY_RUN" == "true" ]]; then
        log_info "=== Installation Plan (--apply will execute) ==="
        echo "[PLAN] 1. Create inventory user and directories"
        echo "[PLAN] 2. Copy backend to $BACKEND_DIR"
        echo "[PLAN] 3. Create Python venv and install dependencies"
        echo "[PLAN] 4. Generate JWT_SECRET and POSTGRES_PASSWORD"
        echo "[PLAN] 5. Write .env and .env.db (chmod 600)"
        echo "[PLAN] 6. Run PostgreSQL user/db creation"
        echo "[PLAN] 7. Run alembic migrations"
        echo "[PLAN] 8. Create admin user (password via hidden input)"
        echo "[PLAN] 9. Build frontend to $FRONTEND_DIST"
        echo "[PLAN] 10. Install nginx configs (inventory.conf, limits.conf)"
        echo "[PLAN] 11. Install systemd units (inventory-backend, certbot-renewal)"
        echo "[PLAN] 12. Configure certbot Cloudflare credentials (chmod 600)"
        echo "[PLAN] 13. Obtain Let's Encrypt certificate via DNS-01 (creates temporary TXT record via Cloudflare API)"
        echo "[PLAN] 14. Enable and start services (postgresql, inventory-backend, nginx, certbot.timer)"
        echo "[PLAN] 15. Run status-m1b.sh verification"
        echo
        log_info "No changes to: router DNS, firewall, OCR, application APIs, business data"
    else
        log_info "=== Installation Plan ==="
        echo "1. Create inventory user and directories"
        echo "2. Copy backend to $BACKEND_DIR"
        echo "3. Create Python venv and install dependencies"
        echo "4. Generate JWT_SECRET and POSTGRES_PASSWORD"
        echo "5. Write .env and .env.db (chmod 600)"
        echo "6. Run PostgreSQL user/db creation"
        echo "7. Run alembic migrations"
        echo "8. Create admin user (password via hidden input)"
        echo "9. Build frontend to $FRONTEND_DIST"
        echo "10. Install nginx configs"
        echo "11. Install systemd units"
        echo "12. Configure certbot Cloudflare credentials (chmod 600)"
        echo "13. Obtain Let's Encrypt certificate via DNS-01"
        echo "14. Enable and start services"
        echo "15. Run status-m1b.sh verification"
        echo
        log_info "No changes to: router DNS, firewall, OCR, application APIs, business data"
    fi
}

apply_installation() {
    log_info "=== Applying Installation ==="

    # Confirm
    echo -e "${YELLOW}This will make changes to the system. Continue? (yes/no)${NC}"
    read -r confirm
    if [[ "$confirm" != "yes" ]]; then
        log_info "Aborted by user"
        exit 1
    fi

    # Step 1: User and directories
    log_info "Creating user and directories..."
    if ! id "$INVENTORY_USER" &>/dev/null; then
        useradd -r -s /bin/false -d "$INVENTORY_HOME" -m "$INVENTORY_USER"
        usermod -aG ssl-cert "$INVENTORY_USER"
    fi
    mkdir -p "$BACKEND_DIR" "$FRONTEND_DIST"
    chown -R "$INVENTORY_USER:$INVENTORY_USER" "$INVENTORY_HOME"

    # Step 2-3: Backend setup
    log_info "Setting up backend..."
    cd "$BACKEND_DIR"
    sudo -u "$INVENTORY_USER" python3 -m venv .venv
    sudo -u "$INVENTORY_USER" .venv/bin/pip install --upgrade pip
    sudo -u "$INVENTORY_USER" .venv/bin/pip install -r requirements.txt

    # Step 4-5: Secrets
    log_info "Generating secrets..."
    local jwt_secret
    jwt_secret=$(openssl rand -base64 48 | tr -d '\n')
    local pg_password
    pg_password=$(openssl rand -base64 32 | tr -d '\n')

    # Write .env
    cat > "$BACKEND_DIR/.env" <<EOF
APP_HOST=127.0.0.1
APP_PORT=$BACKEND_PORT
ENVIRONMENT=production
DATABASE_URL=postgresql+asyncpg://inventory:\${POSTGRES_PASSWORD}@127.0.0.1:5432/inventory
JWT_SECRET=$jwt_secret
JWT_ALGORITHM=HS256
ACCESS_TOKEN_EXPIRE_MINUTES=15
REFRESH_TOKEN_EXPIRE_DAYS=7
BCRYPT_ROUNDS=12
COOKIE_SECURE=true
COOKIE_SAMESITE=lax
COOKIE_DOMAIN=
OCR_SERVICE_URL=http://127.0.0.1:8001
OCR_TIMEOUT_SECONDS=5.0
TRUSTED_HOSTS=$SERVER_NAME,localhost,127.0.0.1
CORS_ORIGINS=https://$SERVER_NAME
EOF
    chmod 600 "$BACKEND_DIR/.env"
    chown "$INVENTORY_USER:$INVENTORY_USER" "$BACKEND_DIR/.env"

    # Write .env.db
    echo "POSTGRES_PASSWORD=$pg_password" > "$BACKEND_DIR/.env.db"
    chmod 600 "$BACKEND_DIR/.env.db"
    chown "$INVENTORY_USER:$INVENTORY_USER" "$BACKEND_DIR/.env.db"

    # Step 6: PostgreSQL
    log_info "Configuring PostgreSQL..."
    sudo -u postgres psql -c "CREATE USER inventory WITH PASSWORD '$pg_password';" 2>/dev/null || true
    sudo -u postgres psql -c "CREATE DATABASE inventory OWNER inventory;" 2>/dev/null || true
    sudo -u postgres psql -c "GRANT ALL PRIVILEGES ON DATABASE inventory TO inventory;" 2>/dev/null || true

    # Step 7: Migrations
    log_info "Running migrations..."
    sudo -u "$INVENTORY_USER" .venv/bin/alembic upgrade head

    # Step 8: Admin user
    log_info "Creating admin user..."
    read -s -p "Admin password: " admin_pass
    echo
    read -s -p "Confirm admin password: " admin_pass2
    echo
    if [[ "$admin_pass" != "$admin_pass2" ]]; then
        log_err "Passwords do not match"
        exit 1
    fi
    if [[ ${#admin_pass} -lt 12 ]]; then
        log_err "Password must be at least 12 characters"
        exit 1
    fi

    sudo -u "$INVENTORY_USER" .venv/bin/python3 <<PYEOF
import asyncio
from app.database import AsyncSessionLocal
from app.models import User, RoleEnum
from app.auth.security import hash_password

async def create_admin():
    async with AsyncSessionLocal() as db:
        from sqlalchemy import select
        result = await db.execute(select(User).where(User.username == "admin"))
        if result.scalar_one_or_none():
            print("Admin already exists")
            return
        admin = User(
            username="admin",
            email="admin@azienda.it",
            password_hash=hash_password("$admin_pass"),
            role=RoleEnum.ADMIN,
            is_active=True,
        )
        db.add(admin)
        await db.commit()
        print("Admin created")

asyncio.run(create_admin())
PYEOF

    # Step 9: Frontend build
    log_info "Building frontend..."
    cd "${INVENTORY_HOME}/frontend"
    sudo -u "$INVENTORY_USER" npm ci
    sudo -u "$INVENTORY_USER" npm run build

    # Step 10: nginx configs
    log_info "Installing nginx configs..."
    cp /opt/inventory/nginx/inventory-limits.conf /etc/nginx/nginx.d/
    cp /opt/inventory/nginx/inventory.conf /etc/nginx/sites-available/
    ln -sf /etc/nginx/sites-available/inventory /etc/nginx/sites-enabled/
    rm -f /etc/nginx/sites-enabled/default
    nginx -t

    # Allow nginx to bind port 443
    setcap 'cap_net_bind_service=+ep' /usr/sbin/nginx

    # Step 11: systemd units
    log_info "Installing systemd units..."
    cp /opt/inventory/systemd/inventory-backend.service /etc/systemd/system/
    cp /opt/inventory/systemd/certbot-renewal-hook.sh /usr/local/bin/
    chmod +x /usr/local/bin/certbot-renewal-hook.sh
    systemctl daemon-reload

    # Step 12: Certbot Cloudflare config
    log_info "Configuring certbot Cloudflare credentials..."
    echo "Enter Cloudflare API Token (Zone:DNS:Edit, Zone:Zone:Read):"
    read -s cf_token
    echo
    mkdir -p /opt/inventory/.certbot
    cat > /opt/inventory/.certbot/cloudflare.ini <<EOF
dns_cloudflare_api_token = $cf_token
EOF
    chmod 600 /opt/inventory/.certbot/cloudflare.ini
    chown -R "$INVENTORY_USER:$INVENTORY_USER" /opt/inventory/.certbot

    # Step 13: Obtain certificate
    log_info "Obtaining Let's Encrypt certificate via DNS-01..."
    sudo -u "$INVENTORY_USER" certbot certonly \
        --dns-cloudflare \
        --dns-cloudflare-credentials /opt/inventory/.certbot/cloudflare.ini \
        -d "$SERVER_NAME" \
        --non-interactive \
        --agree-tos \
        --email admin@azienda.it \
        --preferred-challenges dns-01

    # Step 14: Start services
    log_info "Starting services..."
    systemctl enable --now postgresql
    systemctl enable --now inventory-backend
    systemctl enable --now nginx
    systemctl enable --now certbot.timer

    # Step 15: Verification
    log_info "Running verification..."
    sleep 3
    /opt/inventory/scripts/status-m1b.sh

    log_ok "Installation complete!"
    log_info "Next steps:"
    log_info "  - Test from LAN devices: https://$SERVER_NAME"
    log_info "  - Change admin password on first login"
    log_info "  - Configure router DNS override for $SERVER_NAME"
}

main() {
    log_info "Lab Inventory M1B-A Installer"
    log_info "Mode: $( [[ "$DRY_RUN" == "true" ]] && echo "DRY-RUN (read-only)" || echo "APPLY" )"
    echo

    if run_checks; then
        show_plan
        if [[ "$DRY_RUN" == "true" ]]; then
            log_ok "Dry-run complete (read-only). No changes made."
            log_info "Run with --apply to execute the plan above (requires explicit confirmation)."
        else
            apply_installation
        fi
    else
        log_err "Pre-flight checks failed. Fix issues before applying."
        exit 1
    fi
}

main "$@"