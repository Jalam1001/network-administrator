#!/usr/bin/env sh
# A throwaway SSH server for the Remote Administration tests (v0.8.0), so no
# test ever connects to a real machine. Needs root (sudo in CI).
#   sh scripts/ssh-fixture.sh start [DIR]   OpenSSH on port 2222, all addresses
#   sh scripts/ssh-fixture.sh stop  [DIR]
# Test user netadmin-test, password in $FIXTURE_PASSWORD (default below).
# The calling user's ~/.ssh/id_ed25519 (made if missing) is authorized too,
# for the "computer's own keys" login.
set -eu
cmd=${1:-start}
dir=${2:-/tmp/netadmin-ssh-fixture}
pw=${FIXTURE_PASSWORD:-fixture-Pass-2026}
user=netadmin-test
sudo_() { if [ "$(id -u)" = 0 ]; then "$@"; else sudo "$@"; fi; }
if [ "$cmd" = stop ]; then
  [ -f "$dir/sshd.pid" ] && sudo_ kill "$(cat "$dir/sshd.pid")" 2>/dev/null || true
  exit 0
fi
command -v /usr/sbin/sshd >/dev/null || { sudo_ apt-get install -y -q openssh-server >/dev/null; }
mkdir -p "$dir"
id "$user" >/dev/null 2>&1 || sudo_ useradd -m -s /bin/bash "$user"
echo "$user:$pw" | sudo_ chpasswd
home=$(getent passwd "$user" | cut -d: -f6)
[ -f "$HOME/.ssh/id_ed25519" ] || { mkdir -p "$HOME/.ssh"; ssh-keygen -q -t ed25519 -N "" -f "$HOME/.ssh/id_ed25519"; }
sudo_ mkdir -p "$home/.ssh" "$home/files/sub dir"
sudo_ cp "$HOME/.ssh/id_ed25519.pub" "$home/.ssh/authorized_keys"
[ -n "${EXTRA_KEY:-}" ] && echo "$EXTRA_KEY" | sudo_ tee -a "$home/.ssh/authorized_keys" >/dev/null
printf 'hello from the fixture\n' | sudo_ tee "$home/files/hello.txt" >/dev/null
sudo_ chown -R "$user:$user" "$home"
sudo_ chmod 700 "$home/.ssh"; sudo_ chmod 600 "$home/.ssh/authorized_keys"
[ -f "$dir/host_ed25519" ] || ssh-keygen -q -t ed25519 -N "" -f "$dir/host_ed25519"
[ -f "$dir/host_ecdsa" ] || ssh-keygen -q -t ecdsa -N "" -f "$dir/host_ecdsa"
cat > "$dir/sshd_config" <<CFG
Port 2222
ListenAddress 0.0.0.0
HostKey $dir/host_ed25519
HostKey $dir/host_ecdsa
PidFile $dir/sshd.pid
AllowUsers $user
PasswordAuthentication yes
KbdInteractiveAuthentication no
PubkeyAuthentication yes
UsePAM no
PermitRootLogin no
StrictModes no
Subsystem sftp internal-sftp
LogLevel VERBOSE
CFG
sudo_ mkdir -p /run/sshd
sudo_ chown root "$dir/host_ed25519" "$dir/host_ecdsa"
sudo_ chmod 600 "$dir/host_ed25519" "$dir/host_ecdsa"
sudo_ /usr/sbin/sshd -f "$dir/sshd_config" -E "$dir/sshd.log"
sleep 1
echo "SSH fixture on port 2222: user $user, host key $(ssh-keygen -lf "$dir/host_ed25519.pub" | cut -d' ' -f2)"
