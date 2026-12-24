#!/bin/bash
# Goal 6 on the laptop (its Linux machine). One call lasts at most 170 s, so it works in steps:
#   $HOME/goal6/goal6.sh build COMMIT     a production build of a commit of main (once, about 1 minute)
#   $HOME/goal6/goal6.sh run COMMIT       measure; repeat it until it says DONE (about 12 times)
#   $HOME/goal6/goal6.sh table COMMIT     the numbers so far
#   $HOME/goal6/goal6.sh clean COMMIT     remove the build (the numbers stay)
# "run" takes both places for heavy work, and stops with code 75 if somebody works there: try again later.
. $HOME/env.sh; G=$HOME/goal6; C=$(git -C $HOME/w/datum rev-parse --short=8 "$2^{commit}" 2>/dev/null)
if [ -z "$C" ]; then git -C $HOME/w/datum fetch -q https://github.com/Leo-Zh9/compear "$2" 2>/dev/null; C=$(git -C $HOME/w/datum rev-parse --short=8 "$2^{commit}") || exit 1; fi
T=$G/tree-$C; R=$G/run-$C; mkdir -p $R $G/files
export CHROMIUM_EXECUTABLE_PATH=$(find $HOME/pw -type f -perm -u+x -name "*headless*shell" | head -1)
case $1 in
build)
  [ -f $T/site/out/index.html ] && { echo "already built"; exit 0; }
  rm -rf $T; git -C $HOME/w/datum worktree prune; git -C $HOME/w/datum worktree add -q --detach -f $T $C || exit 1
  cp -al $HOME/w/list/site/node_modules $T/site/ && cd $T/site && $HOME/heavy npm run build > $R/build.log 2>&1 || { tail -5 $R/build.log; exit 1; }
  rm -rf .next; echo "built $(git -C $T log --oneline -1)";;
run)
  exec 7>$HOME/.slot1 8>$HOME/.slot2; for i in $(seq ${WAIT:-90}); do flock -n 7 && { flock -n 8 && break; flock -u 7; }; [ $i = ${WAIT:-90} ] && { echo "somebody works here, try again"; exit 75; }; sleep 1; done; [ $SECONDS -gt 5 ] && export LIMIT=$((160 - SECONDS - 15))
  [ -f $G/cert.pem ] || openssl req -x509 -newkey rsa:2048 -nodes -days 3650 -subj /CN=127.0.0.1 -keyout $G/key.pem -out $G/cert.pem 2>/dev/null
  for f in cert.pem key.pem files sizes.json; do [ -e $G/$f ] || { [ $f = sizes.json ] && echo '{}' > $G/$f; }; ln -sfn $G/$f $R/$f; done
  uptime | sed 's/.*load/load/'; timeout 172 node $G/goal6.mjs $R $T/site 7>&- 8>&-;;
table) node $G/goal6.mjs $R $T/site table;;
clean) git -C $HOME/w/datum worktree remove --force $T;;
*) sed -n 2,8p $0;;
esac
