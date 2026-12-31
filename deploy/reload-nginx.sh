#!/bin/sh
# Certbot runs this deploy hook only after a successful renewal.
set -eu
/usr/sbin/nginx -t
/usr/bin/systemctl reload nginx
