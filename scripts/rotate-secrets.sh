#!/usr/bin/env bash
# Lab Inventory M1B-A Secret Rotation Script
# Rotates JWT_SECRET and optionally POSTGRES_PASSWORD

set -euo pipefail

# Config
BACKEND_DIR="/opt/inventory/backend"
ENV_FILE="${BACKEND_DIR}/.env"
ENV_DB_FILE="${BACKEND_DIR}/.env.db"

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

usage() {
    cat <<EOF
Usage: $0 [options]
Options:
  --jwt-only          Rotate only JWT_SECRET
  --pg-only           Rotate only POSTGRES_PASSWORD (requires confirmation)
  --both              Rotate both secrets
  --restart-after     Restart backend service after rotation (requires confirmation)
  -h, --help          Show this help

Notes:
  - JWT_SECRET rotation invalidates ALL active sessions (users must re-login)
  - POSTGRES_PASSWORD rotation requires PostgreSQL ALTER USER and backend restart
  - No secret values are printed to output
  - Files are updated atomically with chmod 600
EOF
}

check_files() {
    if [[ ! -f "$ENV_FILE" ]]; then
        log_err "Environment file not found: $ENV_FILE"
        return 1
    fi
    if [[ ! -f "$ENV_DB_FILE" ]]; then
        log_warn "DB env file not found: $ENV_DB_FILE (will be created)"
    fi
    return 0
}

rotate_jwt() {
    log_info "Rotating JWT_SECRET..."

    local new_secret
    new_secret=$(openssl rand -base64 48 | tr -d '\n')

    # Atomic update using temp file
    local temp_file
    temp_file=$(mktemp)

    # Read current .env, replace JWT_SECRET line
    sed "s/^JWT_SECRET=.*/JWT_SECRET=$new_secret/" "$ENV_FILE" > "$temp_file"

    # Verify the change was made
    if ! grep -q "^JWT_SECRET=$new_secret$" "$temp_file"; then
        log_err "Failed to update JWT_SECRET in temp file"
        rm -f "$temp_file"
        return 1
    fi

    # Atomic move
    mv "$temp_file" "$ENV_FILE"
    chmod 600 "$ENV_FILE"
    chown inventory:inventory "$ENV_FILE" 2>/dev/null || true

    log_ok "JWT_SECRET rotated (all sessions invalidated)"
    return 0
}

rotate_pg_password() {
    log_warn "POSTGRES_PASSWORD rotation will:"
    echo "  1. Generate new password"
    echo "  2. Update PostgreSQL user password"
    echo "  3. Update .env.db file"
    echo "  4. Require backend restart"
    echo
    echo -e "${YELLOW}Continue? (yes/no)${NC}"
    read -r confirm
    if [[ "$confirm" != "yes" ]]; then
        log_info "PostgreSQL password rotation cancelled"
        return 1
    fi

    log_info "Rotating POSTGRES_PASSWORD..."

    local new_password
    new_password=$(openssl rand -base64 32 | tr -d '\n')

    # Update PostgreSQL
    log_info "Updating PostgreSQL user..."
    if ! sudo -u postgres psql -c "ALTER USER inventory WITH PASSWORD '$new_password';"; then
        log_err "Failed to update PostgreSQL password"
        return 1
    fi

    # Update .env.db
    echo "POSTGRES_PASSWORD=$new_password" > "$ENV_DB_FILE"
    chmod 600 "$ENV_DB_FILE"
    chown inventory:inventory "$ENV_DB_FILE" 2>/dev/null || true

    log_ok "POSTGRES_PASSWORD rotated"
    return 0
}

restart_backend() {
    log_info "Restarting backend service..."
    if systemctl is-active --quiet inventory-backend; then
        systemctl restart inventory-backend
        sleep 3
        if systemctl is-active --quiet inventory-backend; then
            log_ok "Backend restarted successfully"
        else
            log_err "Backend failed to restart"
            systemctl status inventory-backend --no-pager
            return 1
        fi
    else
        log_warn "Backend service not running, starting..."
        systemctl start inventory-backend
        sleep 3
        if systemctl is-active --quiet inventory-backend; then
            log_ok "Backend started successfully"
        else
            log_err "Backend failed to start"
            return 1
        fi
    fi
    return 0
}

main() {
    local do_jwt=false
    local do_pg=false
    local restart_after=false

    if [[ $# -eq 0 ]]; then
        usage
        exit 1
    fi

    while [[ $# -gt 0 ]]; do
        case $1 in
            --jwt-only)
                do_jwt=true
                shift
                ;;
            --pg-only)
                do_pg=true
                shift
                ;;
            --both)
                do_jwt=true
                do_pg=true
                shift
                ;;
            --restart-after)
                restart_after=true
                shift
                ;;
            -h|--help)
                usage
                exit 0
                ;;
            *)
                log_err "Unknown option: $1"
                usage
                exit 1
                ;;
        esac
    done

    # Validate at least one operation
    if [[ "$do_jwt" == "false" && "$do_pg" == "false" ]]; then
        log_err "No operation specified. Use --jwt-only, --pg-only, or --both"
        exit 1
    fi

    log_info "Secret rotation starting..."

    check_files || exit 1

    local any_rotated=false

    if [[ "$do_jwt" == "true" ]]; then
        rotate_jwt || exit 1
        any_rotated=true
    fi

    if [[ "$do_pg" == "true" ]]; then
        rotate_pg_password || exit 1
        any_rotated=true
    fi

    if [[ "$any_rotated" == "false" ]]; then
        log_warn "No secrets were rotated"
        exit 0
    fi

    if [[ "$restart_after" == "true" ]]; then
        echo -e "${YELLOW}Restart backend service now? (yes/no)${NC}"
        read -r confirm
        if [[ "$confirm" == "yes" ]]; then
            restart_backend || exit 1
        else
            log_info "Backend restart skipped. Remember to restart manually for changes to take effect."
        fi
    else
        log_info "Backend restart required for changes to take effect. Run with --restart-after or manually:"
        log_info "  systemctl restart inventory-backend"
    fi

    log_ok "Secret rotation complete"
}

main "$@"