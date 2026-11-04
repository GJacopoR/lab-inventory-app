#!/usr/bin/env bash
# Certbot renewal hook for Lab Inventory
# Called by certbot after successful certificate renewal
# Validates nginx config and reloads nginx if valid

set -euo pipefail

# Log function
log() {
    echo "[$(date '+%Y-%m-%d %H:%M:%S')] $*"
}

# Main
log "Certbot renewal hook started"

# Test nginx configuration
log "Testing nginx configuration..."
if nginx -t; then
    log "nginx configuration test passed"

    # Reload nginx to pick up new certificates
    log "Reloading nginx..."
    if systemctl reload nginx; then
        log "nginx reloaded successfully"
    else
        log "ERROR: Failed to reload nginx"
        exit 1
    fi
else
    log "ERROR: nginx configuration test failed"
    exit 1
fi

log "Certbot renewal hook completed successfully"
exit 0