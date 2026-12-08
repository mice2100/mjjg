#!/usr/bin/env bash
# Connects the Epson TM-T88VI to the website (Server Direct Print). Run it on a computer in the
# restaurant's network:   bash scripts/printer-setup.sh <printer IP>
# It asks for the printer address from /jadmin/ → Receipt Printer, and for the printer's own web
# password (user "epson"; at first its serial number). Neither is stored or shown.
# The printer's certificate is self-signed, hence curl -k: only use it inside the restaurant's network.
set -euo pipefail

IP="${1:-}"
[[ "$IP" =~ ^[0-9]+(\.[0-9]+){3}$ ]] || { echo "Usage: bash scripts/printer-setup.sh <printer IP, e.g. 172.16.1.73>"; exit 1; }
API="https://$IP/webconfig/api/v1"

while true; do
  read -rsp "Paste the printer address from the admin page (hidden), then Enter: " IN || exit 1; echo
  # Only the address itself counts: spaces or other text copied along with it are ignored.
  if [[ "$IN" =~ https://[a-z0-9.-]+/api/print/[0-9a-f]{48} ]]; then URL="${BASH_REMATCH[0]}"; echo "Address OK."; break; fi
  if [[ -z "$IN" ]]; then echo "Nothing was pasted."
  elif [[ "$IN" == *localhost* ]]; then echo "That address is from the local preview. Use the admin page on w2.mjjadegarden.com."
  elif [[ "$IN" == */api/print/* ]]; then echo "The address is incomplete. Copy it again with the Copy button."
  else echo "That is not the printer address (${#IN} characters; it starts with https:// and contains /api/print/)."; fi
  echo "Try again, or press Ctrl+C to stop."
done
read -rsp "Printer password (hidden), then Enter: " PASS; echo
[[ -n "$PASS" ]] || { echo "No password."; exit 1; }

# Password and settings go to curl through stdin (its config format), never the command line.
quote() { local v=${1//\\/\\\\}; printf '"%s"' "${v//\"/\\\"}"; }
call() { # method, path, [json]
  {
    printf 'user = %s\n' "$(quote "epson:$PASS")"
    if [[ -n "${3:-}" ]]; then printf 'header = "Content-Type: application/json"\ndata-binary = %s\n' "$(quote "$3")"; fi
  } | curl -sSk --digest --max-time 30 -K - -X "$1" -w '\n%{http_code}' "$API/$2"
}
check() { # result of call
  case "${1##*$'\n'}" in
    200|201|204) ;;
    401) echo "The printer refused the password."; exit 1 ;;
    503) echo "The printer is busy. Wait a minute and try again."; exit 1 ;;
    *) echo "The printer answered with an error (HTTP ${1##*$'\n'}):"; echo "${1%$'\n'*}" | head -c 600; exit 1 ;;
  esac
  if grep -Eqi '"(success|result)"[[:space:]]*:[[:space:]]*"?(false|error)' <<<"$1"; then echo "The printer did not accept it:"; echo "${1%$'\n'*}" | head -c 600; exit 1; fi
}

echo "Signing in to the printer..."
check "$(call GET 'webconfig.cgi?keyname=ServerDirectPrint')"
echo "Saving the settings..."
# In variables first: macOS bash 3.2 breaks up braces written directly inside "$(...)".
EPOS='{"Setting":{"ePOS-Print":{"Active":"ON"}}}'
printf -v DIRECT '{"Setting":{"ServerDirectPrint":{"Active":"ON","Url1":"%s","Interval1":"5","UseUrlEncode":"ON","UseServerAuthentication":"OFF","UseProxy":"OFF","Name":"","ID":""}}}' "$URL"
check "$(call PUT webconfig.cgi "$EPOS")"
check "$(call PUT webconfig.cgi "$DIRECT")"
echo "Restarting the printer's network (about 40 seconds)..."
call GET reset.cgi >/dev/null || true
sleep 40
OUT="$(call GET 'webconfig.cgi?keyname=ServerDirectPrint')"
check "$OUT"
if grep -qF "${URL##*/}" <<<"${OUT//\\/}"; then
  echo "Done. Open the admin page → Receipt Printer: the status changes to Connected within a minute. Then tap Print a test."
else
  echo "The printer did not keep the address. Nothing is connected yet."; exit 1
fi
