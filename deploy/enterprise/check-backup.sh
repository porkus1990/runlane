#!/usr/bin/env bash
# Synthetic encrypted round-trip. No access to the operator's keyring or application data.
set -euo pipefail
umask 077
cd "$(dirname "$0")/../.."
work=$(mktemp -d)
export GNUPGHOME="$work/gnupg" WERKBANK_DATA="$work/data" RUNLANE_ARCHIVE="$work/archive" WERKBANK_MASTER_KEY RUNLANE_RECIPIENT
trap 'gpgconf --kill gpg-agent; rm -rf -- "$work"' EXIT
mkdir "$GNUPGHOME" "$RUNLANE_ARCHIVE" "$WERKBANK_DATA"
WERKBANK_MASTER_KEY=$(openssl rand -base64 32)
gpg --batch --passphrase '' --quick-generate-key 'Backup Test <test@example.org>' rsa2048 encr 1d
RUNLANE_RECIPIENT=$(gpg --with-colons --list-keys | awk -F: '$1=="fpr"{print $10; exit}')
(
cd apps/server
node --input-type=module <<'JS'
import {createRepositories,openDatabase} from '@werkbank/db';
import {seal} from './src/vault/vault.ts';
const db=openDatabase(process.env.WERKBANK_DATA+'/werkbank.db');
const key=Buffer.from(process.env.WERKBANK_MASTER_KEY,'base64');
createRepositories(db).secrets.create(seal('synthetic',{version:1,key}));
db.$client.close();
JS
)
for f in plugins attachments; do
 mkdir "$WERKBANK_DATA/$f"
 echo "sample-$f" > "$WERKBANK_DATA/$f/sample"
done
deploy/enterprise/backup.sh
archive=("$RUNLANE_ARCHIVE"/*.gpg)
if WERKBANK_MASTER_KEY=$(openssl rand -base64 32) deploy/enterprise/restore-check.sh "${archive[0]}" "$work/rejected"; then exit 1; fi
[[ ! -e "$work/rejected/werkbank.db" ]]
deploy/enterprise/restore-check.sh "${archive[0]}" "$work/recovered"
for f in plugins attachments; do cmp "$WERKBANK_DATA/$f/sample" "$work/recovered/$f/sample"; done
[[ ! -e "$work/recovered/master.key" ]]
echo 'Encrypted recovery check passed.'
