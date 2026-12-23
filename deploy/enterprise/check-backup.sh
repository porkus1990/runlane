#!/usr/bin/env bash
# Synthetic encrypted round-trip. No access to the operator's keyring or application data.
set -euo pipefail
umask 077
cd "$(dirname "$0")/../.."
work=$(mktemp -d)
export GNUPGHOME="$work/gnupg" RUNLANE_DATA="$work/data" RUNLANE_ARCHIVE="$work/archive" RUNLANE_MASTER_KEY RUNLANE_RECIPIENT RUNLANE_SIGNING_KEY RUNLANE_VERIFY_KEY
trap 'gpgconf --kill gpg-agent; rm -rf -- "$work"' EXIT
mkdir "$GNUPGHOME" "$RUNLANE_ARCHIVE" "$RUNLANE_DATA"
RUNLANE_MASTER_KEY=$(openssl rand -base64 32)
gpg --batch --passphrase '' --quick-generate-key 'Backup Test <test@example.org>' rsa2048 encr 1d
RUNLANE_RECIPIENT=$(gpg --with-colons --list-keys | awk -F: '$1=="fpr"{print $10; exit}')
# A separate signing key and a stranger's key, only in the temporary keyring.
gpg --batch --passphrase '' --quick-generate-key 'Backup Signer <signer@example.org>' ed25519 sign 1d
RUNLANE_SIGNING_KEY=$(gpg --with-colons --list-keys signer@example.org | awk -F: '$1=="fpr"{print $10; exit}')
gpg --batch --passphrase '' --quick-generate-key 'Other <other@example.org>' ed25519 sign 1d
other=$(gpg --with-colons --list-keys other@example.org | awk -F: '$1=="fpr"{print $10; exit}')
RUNLANE_VERIFY_KEY=$RUNLANE_SIGNING_KEY
(
cd apps/server
node --input-type=module <<'JS'
import {createRepositories,openDatabase} from '@runlane/db';
import {seal} from './src/vault/vault.ts';
const db=openDatabase(process.env.RUNLANE_DATA+'/runlane.db');
const key=Buffer.from(process.env.RUNLANE_MASTER_KEY,'base64');
createRepositories(db).secrets.create(seal('synthetic',{version:1,key}));
db.$client.close();
JS
)
for f in plugins attachments; do
 mkdir "$RUNLANE_DATA/$f"
 echo "sample-$f" > "$RUNLANE_DATA/$f/sample"
done
deploy/enterprise/backup.sh
archive=("$RUNLANE_ARCHIVE"/*.gpg)
[[ -f ${archive[0]}.sig ]]
# Wrong expected signer, tampered archive and missing signature are refused before decryption.
if RUNLANE_VERIFY_KEY=$other deploy/enterprise/restore-check.sh "${archive[0]}" "$work/wrong-signer"; then exit 1; fi
cp "${archive[0]}" "$work/tampered.gpg"; cp "${archive[0]}.sig" "$work/tampered.gpg.sig"
printf 'x' >> "$work/tampered.gpg"
if deploy/enterprise/restore-check.sh "$work/tampered.gpg" "$work/tampered"; then exit 1; fi
cp "${archive[0]}" "$work/unsigned.gpg"
if deploy/enterprise/restore-check.sh "$work/unsigned.gpg" "$work/unsigned"; then exit 1; fi
[[ ! -e $work/wrong-signer && ! -e $work/tampered && ! -e $work/unsigned ]]
if RUNLANE_MASTER_KEY=$(openssl rand -base64 32) deploy/enterprise/restore-check.sh "${archive[0]}" "$work/rejected"; then exit 1; fi
[[ ! -e "$work/rejected/runlane.db" ]]
deploy/enterprise/restore-check.sh "${archive[0]}" "$work/recovered"
for f in plugins attachments; do cmp "$RUNLANE_DATA/$f/sample" "$work/recovered/$f/sample"; done
[[ ! -e "$work/recovered/master.key" ]]
echo 'Encrypted recovery check passed.'
