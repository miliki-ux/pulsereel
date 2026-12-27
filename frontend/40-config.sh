#!/bin/sh
API_URL="${API_BASE_URL:-http://localhost:3000}"
cat <<EOF > /usr/share/nginx/html/config.js
window.PULSEREEL_CONFIG = {
  API_BASE_URL: "${API_URL}"
};
EOF
