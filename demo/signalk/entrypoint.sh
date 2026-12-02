#!/usr/bin/env sh
# Signal K demo container (docker-compose.dev.yml, profile "demo"): installs the Tellwind Logger
# plugin into the config volume on first start, then runs Signal K with recorded sample data.
set -e
cd /home/node/.signalk
# Plugins are npm packages in the config dir. `npm init` cannot be used: ".signalk" is not a valid package name.
[ -f package.json ] || echo '{ "name": "signalk-config", "private": true }' > package.json
if [ ! -d node_modules/signalk-tellwind ]; then
  # 0.2.0 = upload contract 2.0.0 (schemaVersion 2), the only one this server accepts
  echo "installing plugin: ${TELLWIND_PLUGIN:-signalk-tellwind@>=0.2.0}"
  npm install --omit=dev --no-audit --no-fund "${TELLWIND_PLUGIN:-signalk-tellwind@>=0.2.0}"
fi
exec /home/node/signalk/startup.sh --sample-n2k-data "$@"
