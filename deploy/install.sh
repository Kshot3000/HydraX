#!/bin/bash
# Sets up a HydraX server on Cardano's preprod test network. Run it as root on a fresh Ubuntu 24.04 machine:
#   curl -fsSL https://raw.githubusercontent.com/Kshot3000/HydraX/main/deploy/install.sh | bash -s -- app.hydrax.kshot.tech
# Running it again is safe: it keeps the keys and the head.
set -euo pipefail
fail() { echo "✗ $1" >&2 && exit 1; }

main() {
  local domain=${1:-app.hydrax.kshot.tech} home=/opt/hydrax demeter=https://cardano-preprod.blockfrost-m1.dmtr.host url key
  [[ $EUID == 0 ]] || fail 'Run this as root, for example with sudo.'
  [[ $domain =~ ^[a-z0-9.-]+\.[a-z]+$ ]] || fail "“$domain” is not a web address like app.example.com."
  command -v apt-get >/dev/null || fail 'This needs Ubuntu or Debian.'
  (($(awk '/MemTotal/ {print $2}' /proc/meminfo) > 900000)) || fail 'This needs a server with at least 1 GB of memory.'

  # Building the app needs more memory than running it, so small servers borrow some disk.
  if (($(awk '/MemTotal|SwapTotal/ {n += $2} END {print n}' /proc/meminfo) < 3000000)) && [[ ! -e /swapfile ]]; then
    echo '→ Adding 2 GB of swap'
    fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile >/dev/null && swapon /swapfile
    echo '/swapfile none swap sw 0 0' >>/etc/fstab
  fi
  # Oracle's Ubuntu blocks web traffic until told otherwise.
  if iptables -C INPUT -j REJECT --reject-with icmp-host-prohibited 2>/dev/null; then
    for port in 80 443; do iptables -C INPUT -p tcp --dport $port -j ACCEPT 2>/dev/null || iptables -I INPUT -p tcp --dport $port -j ACCEPT; done
    ! command -v netfilter-persistent >/dev/null || netfilter-persistent save >/dev/null 2>&1
  fi

  echo '→ Installing Docker'
  export DEBIAN_FRONTEND=noninteractive
  if ! docker compose version >/dev/null 2>&1; then
    apt-get update -qq
    apt-get install -y -qq docker.io docker-compose-v2 docker-buildx >/dev/null
  fi
  command -v git >/dev/null || apt-get install -y -qq git >/dev/null
  systemctl enable --now docker >/dev/null 2>&1

  echo '→ Fetching HydraX'
  if [[ -d $home/.git ]]; then git -C "$home" pull -q --ff-only; else git clone -q https://github.com/Kshot3000/HydraX "$home"; fi
  cd "$home/deploy"
  ln -sf "$home/deploy/hydrax" /usr/local/bin/hydrax
  mkdir -p -m 700 keys

  if [[ ! -s .env || ! -s keys/cardano-service.key ]]; then
    echo
    echo 'In Demeter, open the Blockfrost port for preprod. It shows a web address and a key.'
    read -rp "Web address (press Enter for $demeter): " url </dev/tty
    url=${url:-$demeter}
    read -rsp 'Key (stays hidden while you paste it): ' key </dev/tty
    echo
    url=${url%/} && url=${url%/api/v0}
    [[ $url == https://* ]] || fail 'The web address should start with https://'
    # HydraX reads this without being root. The folder keeps everyone else on the server out.
    printf %s "$key" >keys/cardano-service.key && chmod 644 keys/cardano-service.key
  else
    url=$(sed -n 's/^CARDANO_SERVICE=//p' .env)
  fi
  printf 'DOMAIN=%s\nCARDANO_SERVICE=%s\n' "$domain" "$url" >.env

  echo '→ Building the app, which takes a few minutes'
  docker compose build -q
  # The keys stay on this machine. Never replace them: without them, a head and the money in it are stuck.
  wallet() { docker run --rm --user 0 -v "$PWD/keys:/keys" hydrax node --import tsx server/nodeWallet.ts "$@"; }
  address=$(wallet make /keys)
  if [[ ! -s keys/hydra.sk ]]; then
    docker run --rm -v "$PWD/keys:/keys" "$(docker compose config --images hydra-node | grep hydra-node)" gen-hydra-key --output-file /keys/hydra
    chmod 600 keys/hydra.sk
  fi

  echo '→ Checking the connection to Cardano'
  if ! wallet check /keys "$url"; then
    rm keys/cardano-service.key
    fail 'Run this again and check the web address and key.'
  fi

  echo '→ Starting'
  docker compose up -d --quiet-pull --remove-orphans

  cat <<END

✓ HydraX is running and restarts by itself. Two things are left:
  1. In the DNS of kshot.tech, or wherever $domain belongs, point $domain at this server's IP address with an A record.
  2. Get test ada at https://docs.cardano.org/cardano-testnets/tools/faucet (choose Preprod), sent to:

     $address

  The head opens by itself a few minutes after the ada arrives. Type “hydrax” at any time to see how it's going.
END
}
main "$@"
