#!/usr/bin/env bash
# Lab Inventory M1B-A Backup Script
# Creates PostgreSQL dump and verifies integrity

set -euo pipefail

# Config (read from backend .env if available)
BACKEND_DIR="/opt/inventory/backend"
ENV_FILE="${BACKEND_DIR}/.env"
ENV_DB_FILE="${BACKEND_DIR}/.env.db"

# Defaults
RETENTION_DAYS=7
BACKUP_DIR="/opt/inventory/backups"
DB_NAME="inventory"
DB_USER="inventory"
DB_HOST="127.0.0.1"
DB_PORT="5432"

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

# Load DB password from .env.db if exists
if [[ -f "$ENV_DB_FILE" ]]; then
    source "$ENV_DB_FILE"
    export PGPASSWORD="${POSTGRES_PASSWORD}"
elif [[ -f "$ENV_FILE" ]]; then
    # Try to extract from DATABASE_URL
    DB_URL=$(grep '^DATABASE_URL=' "$ENV_FILE" | cut -d'=' -f2-)
    if [[ "$DB_URL" =~ ://[^:]+:([^@]+)@ ]]; then
        export PGPASSWORD="${BASH_REMATCH[1]}"
    fi
fi

usage() {
    cat <<EOF
Usage: $0 [options]
Options:
  --retention DAYS    Retention period in days (default: 7)
  --backup-dir DIR    Backup directory (default: $BACKUP_DIR)
  --verify-only       Only verify latest backup, don't create new
  --list              List available backups
  -h, --help          Show this help
EOF
}

list_backups() {
    log_info "Available backups in $BACKUP_DIR:"
    if [[ -d "$BACKUP_DIR" ]]; then
        ls -lh "$BACKUP_DIR"/*.sql.gz 2>/dev/null | while read -r line; do
            echo "  $line"
        done
    else
        log_warn "Backup directory does not exist"
    fi
}

verify_backup() {
    local backup_file="$1"

    if [[ ! -f "$backup_file" ]]; then
        log_err "Backup file not found: $backup_file"
        return 1
    fi

    log_info "Verifying backup: $backup_file"

    # Check file size > 0
    local size
    size=$(stat -c%s "$backup_file" 2>/dev/null || stat -f%z "$backup_file" 2>/dev/null)
    if [[ $size -eq 0 ]]; then
        log_err "Backup file is empty"
        return 1
    fi
    log_ok "File size: $(numfmt --to=iec "$size")"

    # Test gzip integrity
    if gzip -t "$backup_file"; then
        log_ok "gzip integrity OK"
    else
        log_err "gzip integrity check failed"
        return 1
    fi

    # Test SQL content (first few lines)
    local first_line
    first_line=$(zcat "$backup_file" | head -1)
    if [[ "$first_line" == "--"* ]] || [[ "$first_line" == "SET "* ]] || [[ "$first_line" == "CREATE "* ]]; then
        log_ok "SQL content appears valid"
    else
        log_warn "Unexpected SQL content: $first_line"
    fi

    # Count objects
    local table_count
    table_count=$(zcat "$backup_file" | grep -c "CREATE TABLE" || true)
    log_info "Tables in dump: $table_count"

    return 0
}

create_backup() {
    mkdir -p "$BACKUP_DIR"

    local timestamp
    timestamp=$(date '+%Y%m%d-%H%M%S')
    local backup_file="${BACKUP_DIR}/${DB_NAME}-${timestamp}.sql.gz"

    log_info "Creating backup: $backup_file"

    # pg_dump with clean options
    if pg_dump \
        -h "$DB_HOST" \
        -p "$DB_PORT" \
        -U "$DB_USER" \
        -d "$DB_NAME" \
        --no-owner \
        --no-privileges \
        --no-security-labels \
        --no-tablespaces \
        --no-unlogged-table-data \
        --format=plain \
        | gzip > "$backup_file"; then

        log_ok "Backup created successfully"

        # Verify
        if verify_backup "$backup_file"; then
            log_ok "Backup verification passed"
        else
            log_err "Backup verification failed"
            rm -f "$backup_file"
            return 1
        fi
    else
        log_err "pg_dump failed"
        rm -f "$backup_file"
        return 1
    fi

    # Cleanup old backups
    log_info "Cleaning backups older than $RETENTION_DAYS days..."
    find "$BACKUP_DIR" -name "${DB_NAME}-*.sql.gz" -mtime +"$RETENTION_DAYS" -delete

    log_ok "Backup complete: $backup_file"
    return 0
}

main() {
    local verify_only=false
    local list_only=false

    while [[ $# -gt 0 ]]; do
        case $1 in
            --retention)
                RETENTION_DAYS="$2"
                shift 2
                ;;
            --backup-dir)
                BACKUP_DIR="$2"
                shift 2
                ;;
            --verify-only)
                verify_only=true
                shift
                ;;
            --list)
                list_only=true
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

    if [[ "$list_only" == "true" ]]; then
        list_backups
        exit 0
    fi

    if [[ "$verify_only" == "true" ]]; then
        local latest
        latest=$(ls -t "$BACKUP_DIR"/${DB_NAME}-*.sql.gz 2>/dev/null | head -1)
        if [[ -z "$latest" ]]; then
            log_err "No backups found"
            exit 1
        fi
        verify_backup "$latest"
        exit $?
    fi

    create_backup
}

main "$@"