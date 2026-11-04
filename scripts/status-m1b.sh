#!/usr/bin/env bash
# Lab Inventory M1B-A status check script
# Checks all required services and local API endpoints

set -euo pipefail

# Colors for output (only if stdout is a terminal)
if [[ -t 1 ]]; then
    RED='\033[0;31m'
    GREEN='\033[0;32m'
    YELLOW='\033[1;33m'
    BLUE='\033[0;34m'
    NC='\033[0m' # No Color
else
    RED=''
    GREEN=''
    YELLOW=''
    BLUE=''
    NC=''
fi

# Service names
SERVICES=(
    "postgresql"
    "inventory-backend"
    "nginx"
    "certbot.timer"
)

# API endpoints (local only)
HEALTH_URL="http://127.0.0.1:8009/health"
READY_URL="http://127.0.0.1:8009/ready"

print_header() {
    echo -e "${BLUE}=== Lab Inventory M1B-A Status ===${NC}"
    echo "Timestamp: $(date '+%Y-%m-%d %H:%M:%S')"
    echo
}

check_service() {
    local service="$1"
    if systemctl is-active --quiet "$service"; then
        echo -e "  ${GREEN}✓${NC} $service: ${GREEN}active${NC}"
        return 0
    else
        local state
        state=$(systemctl is-active "$service" 2>/dev/null || echo "unknown")
        echo -e "  ${RED}✗${NC} $service: ${RED}$state${NC}"
        return 1
    fi
}

check_endpoint() {
    local url="$1"
    local name="$2"
    local response
    local http_code

    response=$(curl -s -w "\n%{http_code}" --max-time 5 "$url" 2>/dev/null || echo -e "\n000")
    http_code=$(echo "$response" | tail -n1)
    local body=$(echo "$response" | head -n -1)

    if [[ "$http_code" == "200" ]]; then
        echo -e "  ${GREEN}✓${NC} $name: ${GREEN}HTTP 200${NC}"
        if [[ -n "$body" ]]; then
            echo "       Response: $body"
        fi
        return 0
    else
        echo -e "  ${RED}✗${NC} $name: ${RED}HTTP $http_code${NC}"
        return 1
    fi
}

main() {
    print_header

    local failed=0

    echo -e "${BLUE}--- Systemd Services ---${NC}"
    for svc in "${SERVICES[@]}"; do
        check_service "$svc" || failed=$((failed + 1))
    done
    echo

    echo -e "${BLUE}--- Local API Endpoints ---${NC}"
    check_endpoint "$HEALTH_URL" "/health" || failed=$((failed + 1))
    check_endpoint "$READY_URL" "/ready" || failed=$((failed + 1))
    echo

    if [[ $failed -eq 0 ]]; then
        echo -e "${GREEN}All checks passed${NC}"
        exit 0
    else
        echo -e "${RED}$failed check(s) failed${NC}"
        exit 1
    fi
}

main "$@"