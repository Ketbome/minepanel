#!/bin/sh
set -eu
umask 077
if [ "${1:-}" = audit ]; then
    exec minepanel audit /source
fi
if [ "$#" -gt 0 ]; then
    echo "Use audit ou execute sem parâmetros para converter." >&2
    exit 1
fi
if [ -e /out/panel ] || [ -L /out/panel ]; then
    echo "O destino rust/panel já existe. Nenhum arquivo foi substituído." >&2
    exit 1
fi
test -f /source/data/minepanel.db
test -d /source/servers
snapshot=$(mktemp -d /snapshots/minepanel-XXXXXXXX)
echo "Cópia de segurança em snapshots/${snapshot##*/}"
cp -a /source/data /source/servers "$snapshot/"
diff --no-dereference -qr /source/data "$snapshot/data"
diff --no-dereference -qr /source/servers "$snapshot/servers"
echo "Cópia verificada. Convertendo para rust/panel."
exec minepanel migrate "$snapshot" /out/panel
