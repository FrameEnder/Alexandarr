#!/usr/bin/env bash
# Makes the key that signs the Android app, and stores it in the repository's secrets.
#
# Android installs an update only if it is signed with the same key as the installed app, so do this
# once, before installing the APK, and keep the folder it makes somewhere safe. Use the same folder
# again if you move to another repository.
#
#   bash scripts/android-signing.sh [owner/repository]
set -euo pipefail
repo="${1:-FrameEnder/Alexandarr}"
dir=android-signing
mkdir -p "$dir" && chmod 700 "$dir"
if [ ! -f "$dir/alexandarr.p12" ]; then
  (umask 077
    openssl rand -hex 24 > "$dir/password.txt"
    openssl req -x509 -newkey rsa:4096 -sha256 -days 12000 -nodes -subj "/CN=Alexandarr" -keyout "$dir/key.pem" -out "$dir/cert.pem" 2>/dev/null
    openssl pkcs12 -export -name alexandarr -inkey "$dir/key.pem" -in "$dir/cert.pem" -out "$dir/alexandarr.p12" -passout "file:$dir/password.txt"
    base64 < "$dir/alexandarr.p12" | tr -d '\n' > "$dir/keystore.base64.txt"
    rm "$dir/key.pem" "$dir/cert.pem")
  echo "Made a new signing key in $dir/. Back this folder up."
fi
if command -v gh >/dev/null && gh auth status >/dev/null 2>&1; then
  gh secret set ANDROID_KEYSTORE_B64 -R "$repo" < "$dir/keystore.base64.txt"
  tr -d '\n' < "$dir/password.txt" | gh secret set ANDROID_KEYSTORE_PASSWORD -R "$repo"
  echo "Saved both secrets to $repo. The next push builds an APK that can update itself."
else
  echo "Now add two secrets at https://github.com/$repo/settings/secrets/actions"
  echo "  ANDROID_KEYSTORE_B64       the contents of $dir/keystore.base64.txt"
  echo "  ANDROID_KEYSTORE_PASSWORD  the contents of $dir/password.txt"
fi
