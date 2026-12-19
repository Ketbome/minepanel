#!/bin/sh
# Run on the Linux host. Only inspect public port mappings, state and capacity.
set -eu
base=${BASE_DIR:-/srv/minepanel}
printf 'Memória em MiB\n'
awk '/^(MemTotal|MemAvailable|SwapFree):/ {print $1, int($2/1024)}' /proc/meminfo
if [ -d "$base" ]; then
    df -Ph "$base" | awk 'NR==2 {print "Disco livre", $4, "· uso", $5}'
    for path in data/minepanel.db servers; do
        if [ -r "$base/$path" ]; then echo "$path presente"; else echo "$path ausente ou sem acesso"; fi
    done
else
    echo "Confira BASE_DIR. Pasta ausente ou sem acesso."
fi
ids=$(docker ps -aq --no-trunc)
found=0
for id in $ids; do
    image=$(docker inspect --format '{{.Config.Image}}' "$id") || continue
    case "$image" in
        *itzg/minecraft-server:*|*itzg/minecraft-server) label=Java ;;
        *itzg/minecraft-bedrock-server*) label=Bedrock ;;
        *mc-router*|*velocity*) label=Proxy ;;
        *) continue ;;
    esac
    found=$((found+1))
    echo "Jogo ou proxy $found ($label)"
    docker inspect --format 'estado={{.State.Status}} saúde={{if .State.Health}}{{.State.Health.Status}}{{else}}sem teste{{end}} saída={{.State.ExitCode}} OOM={{.State.OOMKilled}} rede={{.HostConfig.NetworkMode}}' "$id"
    docker inspect --format '{{range $target, $bindings := .NetworkSettings.Ports}}{{range $bindings}}{{println $target .HostIp .HostPort}}{{end}}{{end}}' "$id" |
        awk 'NF==3 {kind=($2 ~ /^127\./ || $2=="::1") ? "local" : "interface do host"; print $1, "->", $3, kind; n++}
          END {if (!n) print "Sem portas mapeadas. Confira a rede e o proxy."}'
done
if [ "$found" -eq 0 ]; then echo "Nenhum jogo ou proxy reconhecido pelas imagens Docker."; fi
