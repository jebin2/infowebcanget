#!/usr/bin/env bash
set -euo pipefail

APP_NAME="infowebcanget"
APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PREFERRED_PORT=7864
PORT_REQUESTED="${PORT:-}"
DOMAIN="${DOMAIN:-infowebcanget.jebin.dev}"
PROGRAM="$APP_DIR/$APP_NAME"

# ── Colors ────────────────────────────────────────────────────────────────────
RED='\033[0;31m'; GREEN='\033[0;32m'; YELLOW='\033[1;33m'; BLUE='\033[0;34m'; NC='\033[0m'
info()  { echo -e "${GREEN}[✓]${NC} $*"; }
warn()  { echo -e "${YELLOW}[!]${NC} $*"; }
error() { echo -e "${RED}[✗]${NC} $*"; exit 1; }
step()  { echo -e "\n${BLUE}──${NC} $*"; }

echo ""
echo "  infowebcanget — VPS deploy (Go, Cloudflare Tunnel)"
echo "  ──────────────────────────────────────────────"

# ── Port and route safety ─────────────────────────────────────────────────────

find_cf_config() {
  local candidate
  for candidate in /etc/cloudflared/config.yml /root/.cloudflared/config.yml "$HOME/.cloudflared/config.yml"; do
    [ -f "$candidate" ] && { printf '%s' "$candidate"; return; }
  done
}

tunnel_rules() {
  [ -f "${1:-}" ] || return 0
  python3 - "$1" <<'PYEOF'
import re, sys
text = open(sys.argv[1]).read()
for host, svc in re.findall(r"-\s*hostname:\s*(\S+)\s*\n\s*service:\s*(\S+)", text):
    m = re.search(r":(\d+)\s*$", svc)
    print(host, m.group(1) if m else "")
PYEOF
}

check_tunnel_route() {
  local config="$1" domain="$2" port="$3"
  local host rule_port routed="" clash=""

  while read -r host rule_port; do
    [ -z "$rule_port" ] && continue
    if [ "$host" = "$domain" ]; then
      routed="$rule_port"
    elif [ "$rule_port" = "$port" ]; then
      clash="$host"
    fi
  done < <(tunnel_rules "$config")

  if [ -n "$routed" ]; then
    [ "$routed" = "$port" ] && { printf 'OK'; return; }
    printf 'WRONGPORT %s' "$routed"
    return
  fi

  [ -n "$clash" ] && { printf 'CLASH %s' "$clash"; return; }
  printf 'MISSING'
}

port_holder() {
  ss -ltnp 2>/dev/null | awk -v p=":$1\$" '$4 ~ p {print $NF; exit}'
}

wait_for_port() {
  local timeout="${1:-30}" port="$2" waited=0 appname="${3:-}"
  while [ "$waited" -lt "$timeout" ]; do
    [ -n "$(port_holder "$port")" ] && return 0
    if [ -n "$appname" ] && [ "$(systemctl is-active "$appname.service" 2>/dev/null)" != active ]; then
      warn "$appname exited before binding port $port."
      return 1
    fi
    sleep 1; waited=$((waited + 1))
  done
  return 1
}

port_is_ours_or_free() {
  local port="$1" me="$2" holder
  holder=$(port_holder "$port")
  [ -z "$holder" ] && return 0
  [ "$(unit_of "$holder")" = "$me.service" ]
}

assert_port_available() {
  local port="$1" me="$2" holder
  port_is_ours_or_free "$port" "$me" && return 0
  holder=$(port_holder "$port")
  error "Port $port is already in use by: $holder
  Starting '$me' here would crash-loop on EADDRINUSE, so this stops now.
  Owning service: $(unit_of "$holder" || true)
  Free the port, or pick another:  PORT=<free-port> bash deploy.sh"
}

# The systemd unit of the process in an ss "users:(...)" field, if any.
unit_of() {
  local pid
  pid=$(printf '%s' "$1" | grep -o 'pid=[0-9]*' | head -1 | cut -d= -f2)
  [ -n "$pid" ] && ps -o unit= -p "$pid" 2>/dev/null
}

# Write /etc/systemd/system/$APP_NAME.service and (re)start it, so systemd runs
# the app at boot and restarts it if it dies. Args: working dir, then the
# command. Environment comes from the SERVICE_ENV array, plus this script's PATH.
# The app is public and needs nothing from this machine, so the unit takes away
# sudo, writing to disk and the home directory's secrets.
install_service() {
  local workdir="$1" unit="/etc/systemd/system/$APP_NAME.service" var
  shift
  {
    printf '[Unit]\nDescription=%s (%s)\nAfter=network-online.target\nWants=network-online.target\n\n' "$APP_NAME" "$DOMAIN"
    printf '[Service]\nUser=%s\nGroup=%s\nWorkingDirectory=%s\n' "$(id -un)" "$(id -gn)" "$workdir"
    for var in "PATH=$PATH" "${SERVICE_ENV[@]}"; do
      var=${var//\\/\\\\}; var=${var//\"/\\\"}; var=${var//%/%%}
      printf 'Environment="%s"\n' "$var"
    done
    printf 'NoNewPrivileges=yes\nProtectSystem=strict\nProtectHome=tmpfs\nBindReadOnlyPaths=%s\n' "$workdir"
    printf 'PrivateTmp=yes\nPrivateDevices=yes\nMemoryMax=150M\nTasksMax=100\n'
    printf 'CapabilityBoundingSet=\nRestrictAddressFamilies=AF_INET AF_INET6\n'
    printf 'SystemCallFilter=@system-service\nSystemCallArchitectures=native\n'
    printf 'MemoryDenyWriteExecute=yes\nLockPersonality=yes\nProtectKernelTunables=yes\n'
    printf 'ProtectKernelModules=yes\nProtectControlGroups=yes\nRestrictNamespaces=yes\nRestrictRealtime=yes\n'
    printf 'ExecStart=%s\nRestart=always\nRestartSec=3\n\n[Install]\nWantedBy=multi-user.target\n' "$*"
  } | sudo install -m 600 /dev/stdin "$unit"
  sudo systemctl daemon-reload
  sudo systemctl enable --quiet "$APP_NAME.service"
  sudo systemctl restart "$APP_NAME.service"
}

resolve_port() {
  local preferred="$1" domain="$2" me="$3" config="$4"
  local routed="" taken=" " host rule_port candidate

  while read -r host rule_port; do
    [ -z "$rule_port" ] && continue
    [ "$host" = "$domain" ] && routed="$rule_port"
    taken="$taken$rule_port "
  done < <(tunnel_rules "$config")

  if [ -n "${PORT_REQUESTED:-}" ]; then
    PORT="$PORT_REQUESTED"
    assert_port_available "$PORT" "$me"
    info "Port $PORT (set explicitly)"
    return
  fi

  if [ -n "$routed" ]; then
    PORT="$routed"
    assert_port_available "$PORT" "$me"
    info "Port $PORT (from the existing $domain tunnel rule)"
    return
  fi

  for candidate in $(seq "$preferred" $((preferred + 60))); do
    case "$taken" in *" $candidate "*) continue ;; esac
    port_is_ours_or_free "$candidate" "$me" || continue
    PORT="$candidate"
    [ "$candidate" = "$preferred" ] && info "Port $PORT" \
      || info "Port $preferred is taken — using $PORT instead"
    return
  done
  error "No free port in $preferred..$((preferred + 60)). Check: ss -ltnp"
}

print_routes() {
  local config="$1" domain="$2"
  if [ -z "$config" ] || [ ! -f "$config" ]; then
    warn "No cloudflared config found — cannot list the routes."
    return
  fi
  UNITS="$(ps -eo pid=,unit= 2>/dev/null || true)" \
  LISTENERS="$(ss -ltnp 2>/dev/null || true)" \
  python3 - "$config" "$domain" <<'PYEOF'
import os, re, sys

config, current = sys.argv[1], sys.argv[2]
GREEN, YELLOW, DIM, BOLD, NC = "\033[0;32m", "\033[1;33m", "\033[2m", "\033[1m", "\033[0m"

rules = []
for host, svc in re.findall(r"-\s*hostname:\s*(\S+)\s*\n\s*service:\s*(\S+)",
                            open(config).read()):
    m = re.search(r":(\d+)\s*$", svc)
    rules.append((host, m.group(1) if m else "?"))

listening = {}
for line in os.environ.get("LISTENERS", "").splitlines():
    addr = re.search(r"\s(\S+):(\d+)\s", line)
    pid = re.search(r"pid=(\d+)", line)
    if addr:
        listening[addr.group(2)] = pid.group(1) if pid else ""

by_pid = {}
for line in os.environ.get("UNITS", "").splitlines():
    parts = line.split()
    if len(parts) == 2 and parts[1].endswith(".service"):
        by_pid[parts[0]] = parts[1][:-len(".service")]

rows = []
for host, port in rules:
    pid = listening.get(port)
    if pid is None:
        state, app = "not running", "—"
    else:
        state, app = "online", by_pid.get(pid) or "(not a service)"
    rows.append((host, port, state, app, host == current))

if not rows:
    print("  (no hostname rules in the tunnel config)")
    sys.exit()

w_host = max(6, max(len(r[0]) for r in rows))
w_app = max(7, max(len(r[3]) for r in rows))
w_state = max(6, max(len(r[2]) for r in rows))
line = "  " + "─" * (w_host + w_app + w_state + 17)

print()
print(f"  {BOLD}Cloudflare Tunnel routes{NC}  {DIM}({config}){NC}")
print(line)
print(f"  {BOLD}{'DOMAIN'.ljust(w_host)}  {'PORT'.rjust(5)}  {'STATUS'.ljust(w_state + 2)}  {'SERVICE'.ljust(w_app)}{NC}")
print(line)
for host, port, state, app, is_me in rows:
    dot = f"{GREEN}●{NC}" if state == "online" else f"{YELLOW}○{NC}"
    here = f"  {GREEN}← this app{NC}" if is_me else ""
    print(f"  {host.ljust(w_host)}  {port.rjust(5)}  {dot} {state.ljust(w_state)}  {app.ljust(w_app)}{here}")
print(line)
PYEOF
}

ensure_dns_route() {
  # The tunnel's login on the server is for voidall.com only. For another domain cloudflared
  # would make a wrong record there, such as paper.jebin.dev.voidall.com.
  case "$1" in
    *.voidall.com) ;;
    *) info "DNS for $1 is made by hand in Cloudflare"; return 0 ;;
  esac
  local domain="$1" config="$2" tunnel
  tunnel=$(grep -E '^tunnel:' "$config" 2>/dev/null | awk '{print $2}' | tr -d '"' || true)
  [ -z "$tunnel" ] && tunnel="${domain%%.*}"
  if command -v cloudflared >/dev/null 2>&1 && cloudflared tunnel list 2>/dev/null | grep -qw "$tunnel"; then
    cloudflared tunnel route dns --overwrite-dns "$tunnel" "$domain" \
      && info "DNS route ensured: $domain → tunnel '$tunnel'" \
      || warn "Failed to add DNS route — add manually: cloudflared tunnel route dns $tunnel $domain"
  else
    warn "Tunnel '$tunnel' not found — add DNS manually: cloudflared tunnel route dns <TUNNEL_NAME> $domain"
  fi
}

step "Port"
command -v ss >/dev/null 2>&1 || warn "'ss' not found (install iproute2) — cannot verify a port is free."
CF_CONFIG="$(find_cf_config)"
resolve_port "$PREFERRED_PORT" "$DOMAIN" "$APP_NAME" "$CF_CONFIG"

# ── 1. systemd ────────────────────────────────────────────────────────────────────────
step "systemd"
command -v systemctl >/dev/null 2>&1 || error "systemd not found — the app runs as a systemd service."
sudo -n true 2>/dev/null || warn "sudo will ask for your password (to install the service)"
info "$(systemctl --version | head -1)"

# ── 2. Build and test ──────────────────────────────────────────────────────────────────
step "Build and test"
export PATH="$HOME/.local/go/bin:/usr/local/go/bin:$PATH"
go version >/dev/null 2>&1 || error "Go not found — install Go 1.22 or newer (sudo apt install golang-go)."
(cd "$APP_DIR" && go test -count=1 .) \
  || error "Tests failed — nothing was deployed."
# Built beside the running program, then swapped in, so a failed build changes nothing.
(cd "$APP_DIR" && CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o "$PROGRAM.new" .) \
  || error "Build failed — nothing was deployed."
mv "$PROGRAM.new" "$PROGRAM"
info "$(go version | awk '{print $3}'), tests passed, built $PROGRAM"

# ── 3. Start / restart the service ────────────────────────────────────────────
step "Service"
info "Starting '$APP_NAME' on 127.0.0.1:$PORT..."
# Bound to 127.0.0.1, so every request arrives through the Cloudflare Tunnel:
# CF-Connecting-IP (set by Cloudflare, not the visitor) is the real client IP
# used for per-client limits.
SERVICE_ENV=("GOMEMLIMIT=120MiB")
install_service "$APP_DIR" "$PROGRAM" -port "$PORT"

if ! wait_for_port 30 "$PORT" "$APP_NAME"; then
  error "'$APP_NAME' did not bind port $PORT within 30s.
  Check its logs:  journalctl -u $APP_NAME -n 50"
fi
info "'$APP_NAME' up — answering on 127.0.0.1:$PORT"

# ── 4. Cloudflare Tunnel ──────────────────────────────────────────────────────
step "Cloudflare Tunnel"
if [ -z "$CF_CONFIG" ]; then
  warn "cloudflared config not found. Ensure this ingress rule exists:"
  echo "    - hostname: $DOMAIN"
  echo "      service: http://localhost:$PORT"
else
  ROUTE=$(check_tunnel_route "$CF_CONFIG" "$DOMAIN" "$PORT")
  case "$ROUTE" in
    OK)
      info "$DOMAIN → localhost:$PORT already routed — no change needed"
      ensure_dns_route "$DOMAIN" "$CF_CONFIG" ;;
    CLASH*)
      error "Port $PORT is already routed to ${ROUTE#CLASH } in $CF_CONFIG.
  Adding $DOMAIN on the same port would give two hostnames one app.
  Pick a free port:  PORT=<free-port> bash deploy.sh" ;;
    WRONGPORT*)
      error "$DOMAIN is routed to ${ROUTE#WRONGPORT } in $CF_CONFIG, not port $PORT.
  This deploy would look successful while the tunnel kept serving the old app.
  Fix the rule by hand, or deploy on that port:  PORT=<that-port> bash deploy.sh" ;;
    MISSING)
      sudo cp "$CF_CONFIG" "${CF_CONFIG}.bak"
      sudo python3 - "$CF_CONFIG" "$DOMAIN" "$PORT" <<'PYEOF'
import sys, re
config_path, domain, port = sys.argv[1], sys.argv[2], sys.argv[3]
new_rule = f"  - hostname: {domain}\n    service: http://localhost:{port}\n"
content = open(config_path).read()
m = re.search(r'^(\s*- service:\s*http_status:\d+\s*)$', content, re.MULTILINE)
content = (content[:m.start()] + new_rule + content[m.start():]) if m else (content.rstrip() + "\n" + new_rule)
open(config_path, 'w').write(content)
print("Config updated.")
PYEOF
      info "Added $DOMAIN → localhost:$PORT (existing rules untouched; backup at ${CF_CONFIG}.bak)"
      ensure_dns_route "$DOMAIN" "$CF_CONFIG"
      systemctl is-active --quiet cloudflared 2>/dev/null && sudo systemctl restart cloudflared && info "cloudflared restarted" \
        || warn "Restart cloudflared manually: sudo systemctl restart cloudflared" ;;
  esac
fi

# ── 5. Verify it actually came up ─────────────────────────────────────────────
step "Health"
sleep 2
if curl -fsS -o /dev/null "http://127.0.0.1:$PORT/" 2>/dev/null; then
  info "Responding on 127.0.0.1:$PORT"
else
  warn "No response yet on 127.0.0.1:$PORT — check: journalctl -u $APP_NAME -n 50"
fi

# ── Done ──────────────────────────────────────────────────────────────────────
echo ""
print_routes "$CF_CONFIG" "$DOMAIN"

echo ""
echo "  ─────────────────────────────────────────"
info "Done!"
echo ""
echo "  Go server on 127.0.0.1:$PORT"
echo "  Tunnel:  https://$DOMAIN"
echo ""
echo "  Useful commands:"
echo "    journalctl -u $APP_NAME -f          — live logs"
echo "    sudo systemctl restart $APP_NAME    — restart"
echo "    systemctl status $APP_NAME          — process status"
echo "    (or Cockpit → Services → $APP_NAME)"
echo ""
echo "  To update: git pull && bash deploy.sh"
echo ""
