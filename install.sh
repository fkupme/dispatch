#!/bin/sh
# Установка Dispatch без Homebrew:
#   curl -fsSL https://raw.githubusercontent.com/fkupme/dispatch/main/install.sh | sh
# Исходники кладёт в ~/.local/share/dispatch, команду — в ~/.local/bin.
# Повторный запуск обновляет до последней версии. Настройки и данные хаба не трогает.
set -eu

REPO="fkupme/dispatch"
REF="${DISPATCH_REF:-main}"
DEST="${DISPATCH_PREFIX:-$HOME/.local/share/dispatch}"
BIN="${DISPATCH_BIN:-$HOME/.local/bin}"

for tool in curl tar python3; do
  command -v "$tool" >/dev/null 2>&1 || { echo "Нужна программа $tool." >&2; exit 1; }
done

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

echo "Скачиваю Dispatch ($REF)."
curl -fsSL "https://github.com/$REPO/archive/$REF.tar.gz" | tar -xz -C "$tmp"
src=$(find "$tmp" -mindepth 1 -maxdepth 1 -type d | head -n 1)
[ -f "$src/bin/dispatch" ] || { echo "В архиве нет bin/dispatch." >&2; exit 1; }

mkdir -p "$(dirname "$DEST")" "$BIN"
rm -rf "$DEST"
mv "$src" "$DEST"
chmod +x "$DEST/bin/dispatch"
ln -sf "$DEST/bin/dispatch" "$BIN/dispatch"

echo "Dispatch $("$DEST/bin/dispatch" version) установлен: $BIN/dispatch"
case ":$PATH:" in
  *":$BIN:"*) ;;
  *) echo "Добавьте $BIN в PATH, например в ~/.zshrc: export PATH=\"$BIN:\$PATH\"" ;;
esac
command -v docker >/dev/null 2>&1 || echo "Для хаба нужен Docker: https://docs.docker.com/get-docker/"
echo "Дальше: dispatch up"
