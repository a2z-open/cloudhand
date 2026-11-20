#!/bin/bash
cd -- "$(dirname -- "$0")" || exit 1
for candidate in "$(command -v python3)" /opt/homebrew/bin/python3 /usr/local/bin/python3 \
    /Library/Frameworks/Python.framework/Versions/Current/bin/python3; do
    if [ -n "$candidate" ] && "$candidate" -c 'import sys; sys.exit(sys.version_info < (3, 10))' >/dev/null 2>&1; then
        python="$candidate"
        break
    fi
done
if [ -z "$python" ]; then
    echo "Install Python 3.10 or later from python.org, then reopen this launcher."
    read -r -p "Press Return to close. " _
    exit 1
fi
"$python" connector.py setup
if [ "$?" -ne 0 ]; then
    read -r -p "Press Return to close. " _
fi
