#!/bin/bash
# start_tool.sh KILOBYTES. Reads a command from the standard input, each part with a zero byte behind it, and runs it.
# own_user.py starts this. It stays until the program has ended, to give back its exit code also when it was killed.
mapfile -d '' -t command
ulimit -d "$1" -f 2000000
"${command[@]}" < /dev/null
exit $?
