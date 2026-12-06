#!/bin/sh
# Keeps the Bigscreen Bridge build of VacuumTube up to date, for this user only (no sudo):
#
#   curl -fsSL https://raw.githubusercontent.com/Plasma-Bigscreen-Suite/VacuumTube/main/bigscreen/update/install.sh | sh
#   sh bigscreen/update/install.sh             the same, from a checkout
#   sh bigscreen/update/install.sh --remove    take it all away again
#
# It installs ~/.local/bin/vacuumtube-bridge-update and a systemd user timer that runs it once a
# day. Next to a checkout's copy of the updater it installs that copy; piped from curl it
# downloads the updater of the latest release and checks it against the release's SHA256SUMS.
#
# --remove disables the timer, removes the updater and its state, uninstalls the user build of
# VacuumTube and its local Flatpak remote: Flathub's VacuumTube (system-wide) runs again, with
# the same app data.
set -eu

main() {
    app=rocks.shy.VacuumTube
    repo=${VACUUMTUBE_BRIDGE_REPO:-Plasma-Bigscreen-Suite/VacuumTube}
    bin="$HOME/.local/bin/vacuumtube-bridge-update"
    units="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
    state="${XDG_STATE_HOME:-$HOME/.local/state}/vacuumtube-bridge"

    if [ "${1:-}" = "--remove" ]; then
        systemctl --user disable --now vacuumtube-bridge-update.timer 2>/dev/null || true
        rm -f "$bin" "$units/vacuumtube-bridge-update.service" "$units/vacuumtube-bridge-update.timer"
        rm -rf "$state" "$HOME/.cache/vacuumtube-bridge-build"
        systemctl --user daemon-reload 2>/dev/null || true
        if [ "$(flatpak info --user --show-origin "$app" 2>/dev/null)" = bigscreen-vacuumtube ]; then
            flatpak uninstall --user -y --noninteractive "$app//stable"
        fi
        flatpak remote-delete --user --force bigscreen-vacuumtube 2>/dev/null || true
        echo "Bigscreen Bridge auto-update removed; Flathub's VacuumTube runs again."
        return 0
    fi

    for tool in flatpak curl systemctl sha256sum; do
        command -v "$tool" >/dev/null 2>&1 || { echo "install.sh needs $tool." >&2; exit 1; }
    done
    flatpak info --system "$app" >/dev/null 2>&1 ||
        { echo "Install VacuumTube from Flathub for the whole system first: flatpak install --system flathub $app" >&2; exit 1; }

    mkdir -p "$(dirname "$bin")" "$units"
    # Piped into sh, $0 is the shell, not this file: then there is no copy next to it.
    case "$0" in */install.sh | install.sh) here=$(dirname "$0") ;; *) here=/nonexistent ;; esac
    if [ -f "$here/vacuumtube-bridge-update" ]; then
        cp "$here/vacuumtube-bridge-update" "$bin.new"
    else
        page=$(curl -fsSL -o /dev/null -w '%{url_effective}' "https://github.com/$repo/releases/latest") || page=
        case "$page" in
            */releases/tag/v[0-9]*) tag=${page##*/} ;;
            *) echo "Cannot find the latest release of $repo. Is this computer online?" >&2; exit 1 ;;
        esac
        work=$(mktemp -d "${TMPDIR:-/tmp}/vacuumtube-bridge.XXXXXX")
        trap 'rm -rf "$work"' EXIT
        for file in vacuumtube-bridge-update SHA256SUMS; do
            curl -fsSL --retry 3 -o "$work/$file" "https://github.com/$repo/releases/download/$tag/$file" ||
                { echo "Cannot download $file of release $tag." >&2; exit 1; }
        done
        (cd "$work" && grep ' \*\{0,1\}vacuumtube-bridge-update$' SHA256SUMS | sha256sum -c -) >/dev/null 2>&1 ||
            { echo "The updater does not match the release's SHA256SUMS; not installing it." >&2; exit 1; }
        cp "$work/vacuumtube-bridge-update" "$bin.new"
    fi
    chmod 755 "$bin.new"
    mv "$bin.new" "$bin"

    cat > "$units/vacuumtube-bridge-update.service" <<UNIT
[Unit]
Description=VacuumTube: rebuild the Bigscreen Bridge build when the fork or Flathub has a new release
Wants=network-online.target
After=network-online.target
# Right after start-up or waking the network may not be up yet: retry, up to four times an hour.
StartLimitIntervalSec=1h
StartLimitBurst=4

[Service]
Type=oneshot
ExecStart=$bin
Restart=on-failure
RestartSec=5min
UNIT

    cat > "$units/vacuumtube-bridge-update.timer" <<'UNIT'
[Unit]
Description=VacuumTube: look for a new Bigscreen Bridge or Flathub release once a day

[Timer]
OnCalendar=*-*-* 04:45:00
RandomizedDelaySec=30min
# A computer that was off or asleep at that hour looks when it is next on.
Persistent=true

[Install]
WantedBy=timers.target
UNIT

    systemctl --user daemon-reload
    systemctl --user enable --now vacuumtube-bridge-update.timer
    echo "Bigscreen Bridge auto-update installed: it checks once a day."
    echo "Update now: $bin    Log: journalctl --user -u vacuumtube-bridge-update"
}

main "$@"
