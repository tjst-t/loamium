#!/bin/sh
# 作ったイメージを動かして、画面・API・書き込みが使えるかを確かめる (CI が使う)
#   sh scripts/docker-smoke.sh <イメージ> [pdf]
set -eu
image=$1
vault=$(mktemp -d)
name=loamium-smoke-$$
cleanup() {
  status=$?
  [ "$status" -eq 0 ] || docker logs "$name" || true
  docker rm -f "$name" >/dev/null 2>&1 || true
  rm -rf "$vault"
  exit "$status"
}
trap cleanup EXIT

docker run -d --init --name "$name" --user "$(id -u):$(id -g)" -p 127.0.0.1::3000 -v "$vault:/vault" "$image" >/dev/null
url=http://$(docker port "$name" 3000/tcp | head -n 1)
for _ in $(seq 30); do
  curl -fs "$url/api/health" >/dev/null 2>&1 && break
  sleep 1
done
curl -fsS "$url/api/health"; echo
curl -fsS "$url/" | grep -q '<div id="root">'
docker exec "$name" loamium health
docker exec "$name" loamium new 確認.md '# コンテナから'
grep -q 'コンテナから' "$vault/確認.md"
[ "$(stat -c %u "$vault/確認.md")" = "$(id -u)" ]
docker exec "$name" git --version
if [ "${2:-}" = pdf ]; then
  docker exec "$name" loamium export 確認.md --format pdf --out /tmp/out.pdf
  docker exec "$name" head -c 5 /tmp/out.pdf | grep -q '%PDF-'
fi
echo "ok: $image"
